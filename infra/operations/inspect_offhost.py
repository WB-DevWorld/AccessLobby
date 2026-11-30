#!/usr/bin/env python3
"""Read-only opaque backup-object observations; never a legacy restore reader."""
from __future__ import annotations

import argparse
import datetime as dt
from email.utils import parsedate_to_datetime
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
from urllib.parse import quote

from ops_core import OpsError, absolute_timeout, atomic_json, exact, integer, read_private, secure_path, timestamp
from s3_store import EMPTY_HASH, S3Store, xml_document

CONTRACT = 'accesslobby.offhost-object-inspection.v1'
ROLES = {'iam', 'identity', 'configuration'}
CRITICAL_HEADERS = {'content-length', 'etag', 'last-modified', 'x-amz-version-id', 'content-encoding', 'transfer-encoding'}


class ObservationRefused(OpsError):
    def __init__(self, code, observed):
        super().__init__(code)
        self.observed = observed


def private_json(path):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise OpsError('duplicate_configuration_key')
            value[key] = item
        return value
    try:
        return json.loads(read_private(path), object_pairs_hook=unique,
                          parse_constant=lambda _: (_ for _ in ()).throw(OpsError('invalid_configuration')))
    except (ValueError, UnicodeError) as error:
        raise OpsError('invalid_protected_json') from error


def text(value, maximum=1024):
    if not isinstance(value, str) or not 1 <= len(value.encode('utf-8')) <= maximum or re.search(r'[\x00-\x1f\x7f]', value):
        raise OpsError('invalid_object_selection')
    return value


def object_key(value):
    value = text(value)
    if value.startswith('/') or '\\' in value or any(part in {'.', '..'} for part in value.split('/')):
        raise OpsError('invalid_object_selection')
    return value


def entity_tag(value):
    # Opaque conditional-read validator, not an MD5 or capture checksum.
    if not isinstance(value, str) or not re.fullmatch(r'"[\x21\x23-\x7e]{1,1022}"', value):
        raise OpsError('strong_object_etag_required')
    return value


def utc(value, *, http=False):
    try:
        parsed = parsedate_to_datetime(value) if http else dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            raise ValueError('timezone')
        return timestamp(parsed.astimezone(dt.timezone.utc))
    except (TypeError, ValueError, OverflowError, AttributeError) as error:
        raise OpsError('invalid_object_timestamp') from error


def xml_scalar(parent, name, *, required=True):
    values = parent.findall(name)
    if not values and not required:
        return None
    if len(values) != 1 or len(values[0]) or values[0].text is None:
        raise OpsError('invalid_storage_response')
    return values[0].text


def validate(config, mode):
    exact(config, ['contract', 'approved_read_only', 'storage', 'roles', 'limits', 'output_dir'])
    if config['contract'] != CONTRACT or config['approved_read_only'] is not True or mode not in {'list', 'inspect'}:
        raise OpsError('invalid_configuration')
    exact(config['storage'], ['endpoint', 'region', 'bucket', 'credentials_file'], ['ca_file'])
    limits = exact(config['limits'], ['max_objects_per_role', 'max_pages_per_role', 'max_object_bytes',
                                     'max_total_bytes', 'request_timeout_seconds', 'total_timeout_seconds'])
    for field, low, high in [('max_objects_per_role', 1, 1000), ('max_pages_per_role', 1, 20),
                              ('max_object_bytes', 1, 20 * 1024 ** 3), ('max_total_bytes', 1, 20 * 1024 ** 3),
                              ('request_timeout_seconds', 1, 120), ('total_timeout_seconds', 1, 1800)]:
        integer(limits[field], low, high)
    if limits['total_timeout_seconds'] < limits['request_timeout_seconds']:
        raise OpsError('invalid_configuration')
    if not isinstance(config['roles'], list) or not 1 <= len(config['roles']) <= 3:
        raise OpsError('invalid_role_scope')
    seen, selections = set(), set()
    for item in config['roles']:
        exact(item, ['role', 'prefix'], ['selection'])
        if item['role'] not in ROLES or item['role'] in seen:
            raise OpsError('invalid_role_scope')
        seen.add(item['role'])
        object_key(item['prefix'])
        if mode == 'inspect' and 'selection' not in item:
            raise OpsError('selected_object_required')
        if 'selection' in item:
            selection = exact(item['selection'], ['key', 'expected_etag'],
                              ['version_id', 'trusted_capture_sha256', 'trusted_capture_reference'])
            key = object_key(selection['key'])
            if not key.startswith(item['prefix']):
                raise OpsError('object_outside_approved_prefix')
            entity_tag(selection['expected_etag'])
            if 'version_id' in selection:
                text(selection['version_id'])
            identity = (key, selection.get('version_id'))
            if identity in selections:
                raise OpsError('duplicate_selected_object')
            selections.add(identity)
            supplied = 'trusted_capture_sha256' in selection
            if supplied != ('trusted_capture_reference' in selection):
                raise OpsError('capture_checksum_reference_required')
            if supplied:
                if not re.fullmatch(r'[0-9a-f]{64}', selection['trusted_capture_sha256']):
                    raise OpsError('invalid_capture_checksum')
                text(selection['trusted_capture_reference'], 256)
    output = Path(config['output_dir'])
    if not output.is_absolute() or '..' in output.parts or not output.name or output.exists() or output.is_symlink():
        raise OpsError('new_private_output_required')
    secure_path(output.parent, directory=True)
    # Reuse the established endpoint/credential/CA checks, never its write API.
    storage = S3Store({**config['storage'], 'prefix': 'inspection', 'retention_days': 1, 'minimum_copies': 2})
    try:
        if not 1 <= (storage.endpoint.port or 443) <= 65535:
            raise ValueError('port')
    except ValueError as error:
        raise OpsError('invalid_storage_origin') from error
    return ReadOnlyStore(storage, limits), output


class ReadOnlyStore:
    """Only list/HEAD/conditional full GET/anonymous one-byte GET are exposed."""
    def __init__(self, validated, limits):
        self.endpoint = validated.endpoint
        self.context = validated.context
        self.credentials = validated.credentials
        self.config = validated.config
        self.limits = limits

    def _signed_headers(self, method, path, query, headers):
        now = dt.datetime.now(dt.timezone.utc)
        stamp, day = now.strftime('%Y%m%dT%H%M%SZ'), now.strftime('%Y%m%d')
        signed = {'host': self.endpoint.netloc, 'x-amz-date': stamp,
                  'x-amz-content-sha256': EMPTY_HASH, **headers}
        if self.credentials.get('session_token'):
            signed['x-amz-security-token'] = self.credentials['session_token']
        names = ';'.join(sorted(signed))
        canonical_headers = ''.join(name + ':' + signed[name].strip() + '\n' for name in sorted(signed))
        canonical = '\n'.join([method, path, query, canonical_headers, names, EMPTY_HASH])
        scope = f'{day}/{self.config["region"]}/s3/aws4_request'
        to_sign = '\n'.join(['AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        key = ('AWS4' + self.credentials['secret_key']).encode()
        for part in scope.split('/'):
            key = hmac.new(key, part.encode(), hashlib.sha256).digest()
        signature = hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()
        signed['authorization'] = ('AWS4-HMAC-SHA256 Credential=' + self.credentials['access_key'] + '/' + scope +
                                   ', SignedHeaders=' + names + ', Signature=' + signature)
        return signed

    def _request(self, method, key='', *, query=None, headers=None, limit=1024 ** 2, sink=None, anonymous=False):
        if method not in {'GET', 'HEAD'} or anonymous and method != 'GET':
            raise OpsError('read_only_method_required')
        path = '/' + quote(self.config['bucket'], safe='') + ('/' + quote(key, safe='/') if key else '')
        query = '&'.join(quote(str(k), safe='~') + '=' + quote(str(v), safe='~') for k, v in sorted((query or {}).items()))
        outgoing = {'host': self.endpoint.netloc, **(headers or {})}
        if not anonymous:
            outgoing = self._signed_headers(method, path, query, outgoing)
        connection = http.client.HTTPSConnection(self.endpoint.hostname, self.endpoint.port or 443,
                                                 timeout=min(15, self.limits['request_timeout_seconds']), context=self.context)
        try:
            with absolute_timeout(self.limits['request_timeout_seconds']):
                connection.request(method, path + ('?' + query if query else ''), headers=outgoing)
                response = connection.getresponse()
                counts = {}
                for name, _ in response.getheaders():
                    name = name.lower()
                    counts[name] = counts.get(name, 0) + 1
                if any(counts.get(name, 0) > 1 for name in CRITICAL_HEADERS):
                    raise OpsError('ambiguous_storage_headers')
                meta = {'status': response.status, **{name: response.getheader(name) for name in CRITICAL_HEADERS}}
                if anonymous:
                    # Close without consuming a possibly public full response, even when Range is ignored.
                    return b'', meta, None, 0
                if response.status != 200:
                    raise OpsError('storage_precondition_failed' if response.status == 412 else 'storage_request_failed')
                if meta['content-encoding'] not in {None, 'identity'}:
                    raise OpsError('encoded_object_response_refused')
                if meta['transfer-encoding'] is not None and (meta['transfer-encoding'].lower() != 'chunked' or meta['content-length'] is not None):
                    raise OpsError('ambiguous_storage_headers')
                if method == 'HEAD':
                    return b'', meta, None, 0
                declared = meta['content-length']
                if declared is not None and (not declared.isdigit() or int(declared) > limit):
                    raise OpsError('storage_response_limit_exceeded')
                count, digest, body = 0, hashlib.sha256(), bytearray()
                while block := response.read1(65536):
                    count += len(block)
                    if count > limit:
                        raise OpsError('storage_response_limit_exceeded')
                    digest.update(block)
                    if sink is None:
                        body.extend(block)
                    else:
                        sink.write(block)
                if declared is not None and count != int(declared):
                    raise OpsError('storage_response_truncated')
                return bytes(body), meta, digest.hexdigest(), count
        except (OSError, http.client.HTTPException, ValueError) as error:
            raise OpsError('storage_transport_failed') from error
        finally:
            connection.close()

    def list_prefix(self, prefix):
        objects, seen, token = [], set(), None
        for _ in range(self.limits['max_pages_per_role']):
            query = {'list-type': '2', 'prefix': prefix, 'max-keys': str(min(1000, self.limits['max_objects_per_role']))}
            if token:
                query['continuation-token'] = token
            body, _, _, _ = self._request('GET', query=query)
            root = xml_document(body)
            if root.tag != 'ListBucketResult':
                raise OpsError('invalid_storage_response')
            truncated = xml_scalar(root, 'IsTruncated')
            next_token = xml_scalar(root, 'NextContinuationToken', required=False)
            if xml_scalar(root, 'Prefix') != prefix or truncated not in {'true', 'false'}:
                raise OpsError('invalid_storage_response')
            for item in root.findall('Contents'):
                key = object_key(xml_scalar(item, 'Key'))
                if not key.startswith(prefix):
                    raise OpsError('object_outside_approved_prefix')
                if key in seen:
                    raise OpsError('duplicate_storage_object')
                seen.add(key)
                size = xml_scalar(item, 'Size')
                if not size.isdigit() or int(size) > 20 * 1024 ** 3:
                    raise OpsError('invalid_storage_response')
                objects.append({'key': key, 'etag': entity_tag(xml_scalar(item, 'ETag')),
                                'size': int(size), 'last_modified': utc(xml_scalar(item, 'LastModified'))})
                if len(objects) > self.limits['max_objects_per_role']:
                    raise OpsError('object_listing_limit_exceeded')
            if truncated == 'false':
                if not objects:
                    raise OpsError('approved_prefix_empty')
                return objects
            token = text(next_token, 4096)
        raise OpsError('object_listing_incomplete')

    def head(self, selection):
        query = {'versionId': selection['version_id']} if selection.get('version_id') is not None else {}
        _, meta, _, _ = self._request('HEAD', selection['key'], query=query,
                                      headers={'if-match': selection['expected_etag']})
        size = meta['content-length']
        if not isinstance(size, str) or not size.isdigit() or not 1 <= int(size) <= self.limits['max_object_bytes']:
            raise OpsError('object_size_refused')
        result = {'size': int(size), 'etag': entity_tag(meta['etag']),
                  'last_modified': utc(meta['last-modified'], http=True), 'version_id': meta['x-amz-version-id']}
        if result['version_id'] is not None:
            text(result['version_id'])
        if result['etag'] != selection['expected_etag'] or selection.get('version_id') is not None and result['version_id'] != selection['version_id']:
            raise OpsError('object_snapshot_changed')
        return result

    def inspect_object(self, selection, snapshot, sink):
        # Pin a returned version when supported; otherwise If-Match + all metadata + final HEAD remain required.
        query = {'versionId': snapshot['version_id']} if snapshot['version_id'] is not None else {}
        headers = {'if-match': snapshot['etag']}
        _, meta, digest, count = self._request('GET', selection['key'], query=query, headers=headers,
                                               limit=snapshot['size'], sink=sink)
        if count != snapshot['size'] or entity_tag(meta['etag']) != snapshot['etag'] or \
                utc(meta['last-modified'], http=True) != snapshot['last_modified'] or meta['x-amz-version-id'] != snapshot['version_id']:
            raise OpsError('object_snapshot_changed')
        # GetObjectVersion and current-key GetObject can have different policies.
        # Probe both request forms; the current-key probe must not inherit a
        # historical version's If-Match condition and hide a public current read.
        _, anonymous, _, _ = self._request('GET', selection['key'], query=query,
                                            headers={'range': 'bytes=0-0'}, anonymous=True)
        if query:
            _, current, _, _ = self._request('GET', selection['key'], headers={'range': 'bytes=0-0'}, anonymous=True)
        else:
            current = anonymous
        status = anonymous['status']
        current_status = current['status']
        expected = selection.get('trusted_capture_sha256')
        observed = {'bytesRead': count, 'downloadedObjectSha256': digest, 'anonymousGetStatus': status,
                    'anonymousCurrentKeyGetStatus': current_status,
                    'anonymousCurrentKeyAccessDeniedObserved': current_status in {401, 403},
                    'anonymousAccessDeniedObserved': status in {401, 403} and current_status in {401, 403},
                    'universalPrivateAclVerified': False,
                    'suppliedCaptureChecksumPresent': expected is not None,
                    'suppliedCaptureChecksumMatched': hmac.compare_digest(digest, expected) if expected is not None else None,
                    'captureChecksumProvenanceVerified': False}
        if not observed['anonymousAccessDeniedObserved']:
            allowed = status in {200, 206} or current_status in {200, 206}
            raise ObservationRefused('anonymous_object_read_allowed' if allowed else 'anonymous_access_unconfirmed', observed)
        final_selection = {**selection, **({'version_id': snapshot['version_id']} if snapshot['version_id'] is not None else {})}
        if self.head(final_selection) != snapshot:
            raise OpsError('object_snapshot_changed')
        if expected is not None and not hmac.compare_digest(digest, expected):
            raise ObservationRefused('supplied_capture_checksum_mismatch', observed)
        return observed


class DiscardSink:
    def write(self, block):
        return len(block)


class PrivateDownloadSink:
    def __init__(self, stream, directory):
        self.stream, self.directory = stream, directory

    def write(self, block):
        space = os.statvfs(self.directory)
        if space.f_bavail * space.f_frsize < len(block) + 16 * 1024 ** 2:
            raise OpsError('insufficient_private_output_space')
        return self.stream.write(block)


def inspect(config, *, mode='list', download=False):
    """Return a shareable report; exact selections are retained only in the private inventory."""
    if download and mode != 'inspect':
        raise OpsError('download_requires_inspect')
    store, output = validate(config, mode)
    os.mkdir(output, 0o700)
    os.chmod(output, 0o700)
    nonce = os.urandom(32)
    report = {'contract': CONTRACT, 'mode': mode, 'passed': False, 'readOnly': True, 'startedAt': timestamp(),
              'roles': [], 'errors': [], 'privateInventoryWritten': False, 'downloadsRequested': download,
              'archiveFormatVerified': False, 'decryptionTested': False, 'scheduledExecutionVerified': False,
              'correspondingStoresAtomic': False, 'recoverabilityVerified': False, 'backupReady': False,
              'liveChanges': False}
    inventory = {'contract': CONTRACT + '.private-inventory', 'roles': []}
    heads, public = {}, {}
    try:
        with absolute_timeout(config['limits']['total_timeout_seconds']):
            for item in config['roles']:
                role = item['role']
                row = {'role': role, 'listingComplete': False, 'inspectionComplete': False, 'passed': False}
                report['roles'].append(row)
                public[role] = row
                private_row = {'role': role, 'prefix': item['prefix'], 'objects': [],
                               **({'selection': item['selection']} if 'selection' in item else {})}
                inventory['roles'].append(private_row)
                try:
                    objects = store.list_prefix(item['prefix'])
                    for obj in objects:
                        obj['handle'] = hmac.new(nonce, (role + '\x00' + obj['key']).encode(), hashlib.sha256).hexdigest()
                    private_row['objects'] = objects
                    row.update(listingComplete=True, listedObjectCount=len(objects), listedBytes=sum(v['size'] for v in objects),
                               latestListedAt=max(v['last_modified'] for v in objects))
                    if mode == 'list':
                        row['passed'] = True
                        continue
                    selection = item['selection']
                    selected = next((v for v in objects if v['key'] == selection['key']), None)
                    if selected is None:
                        raise OpsError('selected_object_not_in_listing')
                    snapshot = store.head(selection)
                    listed_matches = (snapshot['etag'] == selected['etag'] and snapshot['size'] == selected['size'] and
                                      snapshot['last_modified'] == selected['last_modified'])
                    if 'version_id' not in selection and not listed_matches:
                        raise OpsError('object_snapshot_changed')
                    heads[role] = snapshot
                    row.update(objectHandle=selected['handle'], objectBytes=snapshot['size'], observedModifiedAt=snapshot['last_modified'],
                               selectedVersionMatchedCurrentListing=listed_matches, versionIdObserved=snapshot['version_id'] is not None,
                               versionIdSha256=hashlib.sha256(snapshot['version_id'].encode()).hexdigest() if snapshot['version_id'] is not None else None)
                    private_row['snapshot'] = snapshot
                except OpsError as error:
                    if error.code == 'operation_timed_out':
                        raise
                    row['error'] = error.code
                    report['errors'].append(error.code)
            if mode == 'inspect':
                total = sum(v['size'] for v in heads.values())
                if total > config['limits']['max_total_bytes']:
                    raise OpsError('total_download_limit_exceeded')
                if download:
                    space = os.statvfs(output)
                    if space.f_bavail * space.f_frsize < total + 16 * 1024 ** 2:
                        raise OpsError('insufficient_private_output_space')
                for item in config['roles']:
                    role, pending = item['role'], output / ('.pending-' + item['role'])
                    if role not in heads:
                        continue
                    try:
                        if download:
                            descriptor = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
                            os.fchmod(descriptor, 0o600)
                            with os.fdopen(descriptor, 'wb') as sink:
                                observed = store.inspect_object(item['selection'], heads[role], PrivateDownloadSink(sink, output))
                                sink.flush()
                                os.fsync(sink.fileno())
                            destination = output / (role + '.object')
                            # link() fails on any existing destination, unlike rename().
                            os.link(pending, destination, follow_symlinks=False)
                            pending.unlink()
                            directory = os.open(output, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
                            try:
                                os.fsync(directory)
                            finally:
                                os.close(directory)
                        else:
                            observed = store.inspect_object(item['selection'], heads[role], DiscardSink())
                        public[role].update(**observed, inspectionComplete=True, privateDownloadRetained=download, passed=True)
                    except OpsError as error:
                        if error.code == 'operation_timed_out':
                            raise
                        if isinstance(error, ObservationRefused):
                            public[role].update(error.observed)
                        public[role]['error'] = error.code
                        report['errors'].append(error.code)
                    finally:
                        pending.unlink(missing_ok=True)
            report['passed'] = not report['errors'] and all(v['passed'] for v in report['roles'])
    except OpsError as error:
        report['errors'].append(error.code)
    except (Exception, KeyboardInterrupt):
        report['errors'].append('inspection_unavailable')
    report['completedAt'] = timestamp()
    atomic_json(output / 'inventory.private.json', inventory)
    report['privateInventoryWritten'] = True
    atomic_json(output / 'report.json', report)
    return report


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        raise OpsError('invalid_arguments')


def main(argv=None):
    os.umask(0o077)
    try:
        parser = SafeParser(description=__doc__)
        parser.add_argument('mode', choices=['list', 'inspect'])
        parser.add_argument('--config', required=True)
        parser.add_argument('--download', action='store_true')
        args = parser.parse_args(argv)
        result = inspect(private_json(args.config), mode=args.mode, download=args.download)
    except OpsError as error:
        result = {'contract': CONTRACT, 'passed': False, 'readOnly': True, 'errors': [error.code],
                  'backupReady': False, 'liveChanges': False}
    except Exception:
        result = {'contract': CONTRACT, 'passed': False, 'readOnly': True, 'errors': ['inspection_unavailable'],
                  'backupReady': False, 'liveChanges': False}
    print(json.dumps(result, sort_keys=True))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
