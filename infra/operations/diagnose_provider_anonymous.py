#!/usr/bin/env python3
"""Prepare or run two current-key, headers-only observations using native curl.

No signing, listing, version retry, object body, retention, restore or SMTP.
Diagnostic observations never replace the original inspector's privacy result.
Default mode prepares only; --probe-current-keys is a separate explicit action.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import selectors
import signal
import socket
import ssl
import subprocess
import time
from urllib.parse import quote, urlsplit

from inspect_offhost import CONTRACT as INSPECTION, entity_tag, object_key, text, utc
from ops_core import OpsError, absolute_timeout, exact, integer, read_json, read_private, secure_path, timestamp

CONTRACT = 'accesslobby.independent-anonymous-provider-diagnostic.v1'
HEADER_LIMIT = 16384
OUTPUT_LIMIT = HEADER_LIMIT + 256
MARKER = b'\nAL_DIAGNOSTIC '
CORRELATION = {'x-amz-request-id', 'x-amz-id-2', 'x-bz-request-id', 'x-request-id', 'cf-ray'}
CRITICAL = CORRELATION | {'content-length', 'content-type', 'content-encoding', 'transfer-encoding',
                          'etag', 'last-modified', 'x-amz-version-id', 'server'}


def endpoint(config):
    value = urlsplit(config['endpoint'])
    if (value.scheme != 'https' or not value.hostname or value.username or value.password
            or value.path not in {'', '/'} or value.query or value.fragment
            or not value.netloc.isascii() or re.search(r'[\x00-\x20\x7f%\\@]', value.netloc)
            or value.netloc.endswith(':')):
        raise OpsError('https_storage_origin_required')
    try:
        port = value.port
    except ValueError as error:
        raise OpsError('invalid_storage_origin') from error
    if port is not None and not 1 <= port <= 65535:
        raise OpsError('invalid_storage_origin')
    try:
        address = ipaddress.ip_address(value.hostname)
        address = address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped else address
    except ValueError:
        address = None
        try:
            socket.getaddrinfo(value.hostname, value.port or 443, type=socket.SOCK_STREAM, flags=socket.AI_NUMERICHOST)
        except socket.gaierror:
            pass
        else:
            raise OpsError('canonical_storage_host_required')
    host = value.hostname.rstrip('.').lower()
    if address is None and (len(host) > 253 or re.fullmatch(r'[0-9.]+', host)
            or any(not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in host.split('.'))):
        raise OpsError('canonical_storage_host_required')
    if host == 'localhost' or host.endswith('.localhost') or address and (address.is_loopback or address.is_unspecified or address.is_link_local):
        raise OpsError('offhost_storage_required')
    if not re.fullmatch(r'[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]', config['bucket']) or not re.fullmatch(r'[a-z0-9-]{1,40}', config['region']):
        raise OpsError('invalid_storage_scope')
    if 'ca_file' in config:
        ssl.create_default_context(cafile=secure_path(config['ca_file'], private=False))
    return value


def selected_inputs(config_path, approved_config_sha256, *, probe):
    raw = read_private(config_path)
    if approved_config_sha256 is None:
        if probe:
            raise OpsError('independent_approved_config_digest_required')
    elif (not isinstance(approved_config_sha256, str) or not re.fullmatch(r'[0-9a-f]{64}', approved_config_sha256)
          or not hmac.compare_digest(hashlib.sha256(raw).hexdigest(), approved_config_sha256)):
        raise OpsError('approved_config_digest_mismatch')
    def unique(pairs):
        value = dict(pairs)
        if len(value) != len(pairs):
            raise OpsError('invalid_protected_json')
        return value
    try:
        parsed = json.loads(raw, object_pairs_hook=unique,
                            parse_constant=lambda _: (_ for _ in ()).throw(OpsError('invalid_protected_json')))
    except (ValueError, UnicodeError) as error:
        raise OpsError('invalid_protected_json') from error
    config = exact(parsed, ['contract', 'approved_read_only', 'storage', 'roles', 'limits', 'output_dir'])
    if config['contract'] != INSPECTION or config['approved_read_only'] is not True:
        raise OpsError('approved_inspection_config_required')
    storage = exact(config['storage'], ['endpoint', 'region', 'bucket', 'credentials_file'], ['ca_file'])
    credentials = storage['credentials_file']
    if not isinstance(credentials, str) or not Path(credentials).is_absolute() or '..' in Path(credentials).parts:
        raise OpsError('protected_credential_reference_required')
    target = endpoint(storage)  # credentials_file is deliberately never opened.
    limits = exact(config['limits'], ['max_objects_per_role', 'max_pages_per_role', 'max_object_bytes',
                                     'max_total_bytes', 'request_timeout_seconds', 'total_timeout_seconds'])
    for name, maximum in [('max_objects_per_role', 1000), ('max_pages_per_role', 20),
                           ('max_object_bytes', 20 * 1024 ** 3), ('max_total_bytes', 20 * 1024 ** 3),
                           ('request_timeout_seconds', 120), ('total_timeout_seconds', 1800)]:
        integer(limits[name], 1, maximum)
    if limits['total_timeout_seconds'] < limits['request_timeout_seconds']:
        raise OpsError('invalid_configuration')
    if (not isinstance(config['roles'], list) or len(config['roles']) != 2
            or {item.get('role') for item in config['roles'] if isinstance(item, dict)} != {'iam', 'identity'}):
        raise OpsError('exact_two_database_roles_required')
    directory = secure_path(config['output_dir'], directory=True)
    report = read_json(directory / 'report.json', 1024 * 1024)
    inventory = read_json(directory / 'inventory.private.json', 1024 * 1024)
    if (not isinstance(report, dict) or report.get('contract') != INSPECTION or report.get('mode') != 'inspect'
            or report.get('readOnly') is not True or report.get('liveChanges') is not False
            or not isinstance(report.get('roles'), list) or len(report['roles']) != 2
            or not isinstance(inventory, dict) or inventory.get('contract') != INSPECTION + '.private-inventory'
            or not isinstance(inventory.get('roles'), list) or len(inventory['roles']) != 2):
        raise OpsError('matching_inspection_metadata_required')
    observed_at = utc(report.get('completedAt'))
    selections, keys = [], set()
    for item in sorted(config['roles'], key=lambda row: row['role']):
        exact(item, ['role', 'prefix', 'selection'])
        prefix = object_key(item['prefix'])
        selection = exact(item['selection'], ['key', 'expected_etag'],
                          ['version_id', 'trusted_capture_sha256', 'trusted_capture_reference'])
        key = object_key(selection['key'])
        if not key.startswith(prefix) or key in keys:
            raise OpsError('existing_distinct_selection_required')
        keys.add(key)
        entity_tag(selection['expected_etag'])
        checksum = 'trusted_capture_sha256' in selection
        if checksum != ('trusted_capture_reference' in selection):
            raise OpsError('capture_checksum_reference_required')
        if checksum:
            if not isinstance(selection['trusted_capture_sha256'], str) or not re.fullmatch(r'[0-9a-f]{64}', selection['trusted_capture_sha256']):
                raise OpsError('invalid_capture_checksum')
            text(selection['trusted_capture_reference'], 256)
        selected_version = text(selection['version_id']) if 'version_id' in selection else None
        rows = [row for row in inventory['roles'] if isinstance(row, dict) and row.get('role') == item['role']]
        observed = [row for row in report['roles'] if isinstance(row, dict) and row.get('role') == item['role']]
        if len(rows) != 1 or len(observed) != 1:
            raise OpsError('unique_matching_role_metadata_required')
        row, public = rows[0], observed[0]
        if row.get('prefix') != prefix or row.get('selection') != selection:
            raise OpsError('selection_metadata_changed')
        snapshot = exact(row.get('snapshot'), ['size', 'etag', 'last_modified', 'version_id'])
        version = text(snapshot['version_id'])
        integer(snapshot['size'], 1, limits['max_object_bytes'])
        entity_tag(snapshot['etag'])
        objects = row.get('objects')
        if not isinstance(objects, list) or not 1 <= len(objects) <= limits['max_objects_per_role']:
            raise OpsError('matching_current_listing_required')
        listed = [obj for obj in objects if isinstance(obj, dict) and obj.get('key') == key]
        if len(listed) != 1:
            raise OpsError('unique_current_object_required')
        listed = listed[0]
        if (snapshot['etag'] != selection['expected_etag'] or (selected_version is not None and selected_version != version)
                or utc(snapshot['last_modified']) != snapshot['last_modified']
                or any(listed.get(name) != snapshot[name] for name in ['size', 'etag', 'last_modified'])
                or public.get('listingComplete') is not True or public.get('selectedVersionMatchedCurrentListing') is not True
                or public.get('versionIdObserved') is not True
                or type(public.get('objectBytes')) is not int or public['objectBytes'] != snapshot['size']
                or public.get('observedModifiedAt') != snapshot['last_modified']
                or public.get('versionIdSha256') != hashlib.sha256(version.encode()).hexdigest()
                or not isinstance(listed.get('handle'), str) or not re.fullmatch(r'[0-9a-f]{64}', listed['handle'])
                or public.get('objectHandle') != listed['handle']):
            raise OpsError('current_snapshot_metadata_mismatch')
        path = '/' + quote(storage['bucket'], safe='') + '/' + quote(key, safe='/')
        selections.append({'role': item['role'], 'url': 'https://' + target.netloc + path,
                           'handle': listed['handle'], 'snapshot': snapshot, 'recordedAt': observed_at})
    if sum(item['snapshot']['size'] for item in selections) > limits['max_total_bytes']:
        raise OpsError('selected_snapshot_limit_exceeded')
    return config, selections


def run_process(arguments, *, seconds, limit):
    selector = None
    process = subprocess.Popen(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                               env={'PATH': '/usr/bin:/bin', 'LANG': 'C'}, cwd='/', start_new_session=True)
    try:
        selector = selectors.DefaultSelector()
        selector.register(process.stdout, selectors.EVENT_READ)
        deadline, output = time.monotonic() + seconds, bytearray()
        while selector.get_map():
            if time.monotonic() >= deadline:
                raise OpsError('native_client_deadline_exceeded')
            for key, _ in selector.select(min(0.1, max(0, deadline - time.monotonic()))):
                block = os.read(key.fd, min(4096, limit - len(output) + 1))
                if not block:
                    selector.unregister(key.fd)
                else:
                    output.extend(block)
                    if len(output) > limit:
                        raise OpsError('native_client_output_limit_exceeded')
        code = process.wait(timeout=max(0.01, deadline - time.monotonic()))
        return code, bytes(output)
    finally:
        try:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.wait()
        finally:
            try:
                if selector is not None:
                    selector.close()
            finally:
                process.stdout.close()


def curl_preflight(path):
    try:
        path = secure_path(path, private=False)
    except (OSError, OpsError) as error:
        raise OpsError('native_curl_unavailable') from error
    if not os.access(path, os.X_OK):
        raise OpsError('native_curl_unavailable')
    code, output = run_process([str(path), '--disable', '--version'], seconds=5, limit=4096)
    version = re.match(rb'curl (8\.[0-9]{1,3}\.[0-9]{1,3})(?: |\n)', output)
    if code or not version or b'https' not in output or b'SSL' not in output:
        raise OpsError('native_curl_version_not_qualified')
    return str(path), version[1].decode('ascii')


def curl_command(curl, selection, storage, seconds):
    command = [curl, '--disable', '--silent', '--head', '--request', 'GET', '--http1.1', '--tlsv1.2',
               '--proxy', '', '--noproxy', '*', '--no-location', '--max-redirs', '0', '--retry', '0',
               '--connect-timeout', str(min(5, seconds)), '--max-time', str(seconds),
               '--globoff', '--path-as-is', '--proto', '=https', '--user-agent', '',
               '--header', 'Accept:', '--header', 'Accept-Encoding: identity', '--header', 'Connection: close',
               '--output', '/dev/null', '--dump-header', '-', '--write-out',
               '\nAL_DIAGNOSTIC %{http_code} %{num_redirects} %{num_connects} %{size_download} %{size_header}\n']
    if 'ca_file' in storage:
        command.extend(['--cacert', storage['ca_file']])
    return command + ['--url', selection['url']]


def response_metadata(raw, snapshot):
    header, marker, statistics = raw.rpartition(MARKER)
    if not marker or len(header) > HEADER_LIMIT or not re.fullmatch(rb'[0-9]{3} 0 1 0 [0-9]{1,6}\n', statistics):
        raise OpsError('native_response_statistics_refused')
    reported_status = int(statistics.split()[0])
    if int(statistics.split()[-1]) != len(header):
        raise OpsError('native_header_framing_refused')
    blocks = header.split(b'\r\n\r\n')
    if blocks[-1] != b'' or not 1 <= len(blocks) - 1 <= 4:
        raise OpsError('native_header_framing_refused')
    fields, status = {}, None
    for index, block in enumerate(blocks[:-1]):
        lines = block.split(b'\r\n')
        matched = re.fullmatch(rb'HTTP/1\.[01] ([0-9]{3})(?: [\x20-\x7e]{0,100})?', lines[0])
        if not matched or len(lines) > 100:
            raise OpsError('native_header_framing_refused')
        status = int(matched[1])
        if index < len(blocks) - 2 and not 100 <= status < 200:
            raise OpsError('unexpected_additional_response_refused')
        fields = {}
        for line in lines[1:]:
            name, separator, value = line.partition(b':')
            if not separator or not re.fullmatch(rb'[!#$%&\'*+.^_`|~0-9A-Za-z-]+', name) or re.search(rb'[\x00-\x08\x0a-\x1f\x7f]', value):
                raise OpsError('native_header_framing_refused')
            name = name.decode('ascii').lower()
            if name in fields and name in CRITICAL:
                raise OpsError('ambiguous_diagnostic_headers')
            fields[name] = value.strip()
    if status != reported_status or not 200 <= status <= 599:
        raise OpsError('native_response_status_refused')
    if 'transfer-encoding' in fields and ('content-length' in fields or fields['transfer-encoding'].lower() != b'chunked'):
        raise OpsError('ambiguous_diagnostic_headers')
    ids = {}
    for name in sorted(CORRELATION & fields.keys()):
        value = fields[name]
        if not re.fullmatch(rb'[0-9A-Za-z+/=_-]{1,128}', value):
            raise OpsError('diagnostic_correlation_id_refused')
        ids[name] = {'sha256': hashlib.sha256(value).hexdigest(), 'bytes': len(value)}
    content_type = fields.get('content-type', b'').split(b';', 1)[0].strip().lower()
    kind = {b'application/xml': 'xml', b'text/xml': 'xml', b'application/json': 'json', b'text/html': 'html'}.get(content_type, 'other' if content_type else 'absent')
    server = fields.get('server', b'').lower()
    server_hint = next((label for prefix, label in [(b'amazons3', 's3_header'), (b'cloudflare', 'edge_header'),
                        (b'nginx', 'nginx_header'), (b'envoy', 'envoy_header')] if server.startswith(prefix)), 'other' if server else 'absent')
    size = fields.get('content-length')
    try:
        modified = utc(fields.get('last-modified', b'').decode('ascii'), http=True)
    except (OpsError, UnicodeError):
        modified = None
    metadata_match = (size == str(snapshot['size']).encode() and fields.get('etag') == snapshot['etag'].encode()
                      and fields.get('x-amz-version-id') == snapshot['version_id'].encode()
                      and modified == snapshot['last_modified'])
    interpretation = ('anonymous_success_headers_observed' if status in {200, 206} else
                      'current_key_denial_observed' if status in {401, 403} else 'privacy_unconfirmed')
    return {'httpStatus': status, 'interpretation': interpretation, 'contentTypeCategory': kind,
            'serverHeaderHint': server_hint, 'correlationIdDigests': ids, 'responseMetadataMatchesSnapshot': metadata_match,
            'redirectsFollowed': 0, 'responseBodyBytesConsumed': 0}


def diagnose(config_path, curl_path='/usr/bin/curl', *, probe=False, approved_config_sha256=None):
    result = {'contract': CONTRACT, 'mode': 'probe' if probe else 'prepare', 'startedAt': timestamp(),
              'preflightPassed': False, 'diagnosticComplete': False, 'requestsAttempted': 0, 'observations': [],
              'originalInspectorResultChanged': False, 'privacyAccepted': False, 'bodiesRetained': False,
              'downloadsRetained': False, 'captureProvenanceVerified': False, 'recoverabilityAccepted': False,
              'backupReady': False, 'productionReady': False, 'liveChanges': False,
              'approvedConfigDigestMatched': False, 'destinationProvenanceVerified': False,
              'historicalDestinationRevalidated': False}
    try:
        with absolute_timeout(60):
            config, selections = selected_inputs(config_path, approved_config_sha256, probe=probe)
            result['approvedConfigDigestMatched'] = approved_config_sha256 is not None
            with absolute_timeout(min(60, config['limits']['total_timeout_seconds'])):
                curl, version = curl_preflight(curl_path)
                result.update(preflightPassed=True, client='native_curl', clientVersion=version,
                              recordedCurrentListingSnapshotMatched=True, currentSnapshotRevalidated=False,
                              recordedInspectionAt=selections[0]['recordedAt'], upstreamRecordAuthenticityEstablished=False)
                if probe:
                    for selection in selections:
                        row = {'role': selection['role'], 'selectionHandle': selection['handle'], 'transport': 'not_completed'}
                        result['observations'].append(row)
                        result['requestsAttempted'] += 1
                        seconds = min(15, config['limits']['request_timeout_seconds'])
                        try:
                            code, raw = run_process(curl_command(curl, selection, config['storage'], seconds), seconds=seconds + 1, limit=OUTPUT_LIMIT)
                            if code:
                                category = {6: 'dns_resolution_failed', 7: 'connection_failed', 8: 'response_invalid',
                                            28: 'request_timed_out', 35: 'tls_handshake_failed', 60: 'tls_verification_failed',
                                            77: 'tls_trust_input_refused', 52: 'response_unavailable', 56: 'response_transport_failed'}.get(code, 'native_request_failed')
                                raise OpsError(category)
                            row.update(response_metadata(raw, selection['snapshot']), transport='completed')
                        except OpsError as error:
                            row['error'] = error.code
                            if error.code == 'operation_timed_out':
                                raise
                    result['diagnosticComplete'] = all(row['transport'] == 'completed' for row in result['observations'])
    except (Exception, KeyboardInterrupt) as error:
        result['error'] = error.code if isinstance(error, OpsError) else 'independent_diagnostic_unavailable'
    result['completedAt'] = timestamp()
    return result


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        raise OpsError('invalid_arguments')


def main(argv=None):
    try:
        parser = SafeParser(description=__doc__)
        parser.add_argument('--config', required=True)
        parser.add_argument('--curl', default='/usr/bin/curl')
        parser.add_argument('--probe-current-keys', action='store_true')
        parser.add_argument('--approved-config-sha256')
        args = parser.parse_args(argv)
        result = diagnose(args.config, args.curl, probe=args.probe_current_keys,
                          approved_config_sha256=args.approved_config_sha256)
    except (Exception, KeyboardInterrupt) as error:
        result = {'contract': CONTRACT, 'preflightPassed': False, 'diagnosticComplete': False,
                  'requestsAttempted': 0, 'privacyAccepted': False, 'originalInspectorResultChanged': False,
                  'error': error.code if isinstance(error, OpsError) else 'independent_diagnostic_unavailable'}
    print(json.dumps(result, sort_keys=True))
    return 0 if result['preflightPassed'] and (result.get('mode') == 'prepare' or result['diagnosticComplete']) else 1


if __name__ == '__main__':
    raise SystemExit(main())
