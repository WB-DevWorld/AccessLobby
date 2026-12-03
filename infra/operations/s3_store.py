"""Minimal bounded S3 SigV4 HTTPS client; private objects and full readback."""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import http.client
import ipaddress
import re
import ssl
import socket
import time
from urllib.parse import quote, urlsplit
import xml.etree.ElementTree as ET

from ops_core import OpsError, bounded, exact, integer, read_json, secure_path

EMPTY_HASH = hashlib.sha256(b'').hexdigest()
CRITICAL_RESPONSE_HEADERS = {'content-length', 'transfer-encoding', 'content-encoding'}


class _StorageTreeBuilder(ET.TreeBuilder):
    def doctype(self, _name, _pubid, _system):
        # Expat decodes the document before invoking this hook, so encoded
        # declarations cannot evade the inexpensive raw-byte check below.
        raise OpsError('invalid_storage_response')


def xml_document(data):
    if b'<!' in data:
        raise OpsError('invalid_storage_response')
    try:
        root = ET.fromstring(data, parser=ET.XMLParser(target=_StorageTreeBuilder()))
    except (ET.ParseError, LookupError, ValueError) as error:
        raise OpsError('invalid_storage_response') from error
    for element in root.iter():
        element.tag = element.tag.rsplit('}', 1)[-1]
    return root


def xml_element(parent, name, *, required=True):
    values = parent.findall(name)
    if not values and not required:
        return None
    if len(values) != 1:
        raise OpsError('invalid_storage_response')
    return values[0]


def xml_scalar(parent, name, *, required=True):
    value = xml_element(parent, name, required=required)
    if value is None:
        return None
    if len(value) or value.text is None:
        raise OpsError('invalid_storage_response')
    return value.text


class DeadlineReader:
    def __init__(self, stream, deadline):
        self.stream, self.deadline = stream, deadline

    def read(self, size=-1):
        if time.monotonic() > self.deadline:
            raise OpsError('storage_timed_out')
        return self.stream.read(size)


class S3Store:
    def __init__(self, config):
        exact(config, ['endpoint', 'region', 'bucket', 'prefix', 'credentials_file', 'retention_days', 'minimum_copies'], ['ca_file'])
        endpoint = urlsplit(config['endpoint'])
        if endpoint.scheme != 'https' or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.path not in {'', '/'} or endpoint.query or endpoint.fragment:
            raise OpsError('https_storage_origin_required')
        try:
            address = ipaddress.ip_address(endpoint.hostname)
            address = address.ipv4_mapped if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped else address
        except ValueError:
            address = None
            # libc accepts legacy numeric aliases (127.1, integer/octal/hex IPv4)
            # that ipaddress deliberately rejects. AI_NUMERICHOST performs no DNS.
            try:
                socket.getaddrinfo(endpoint.hostname, endpoint.port or 443, type=socket.SOCK_STREAM, flags=socket.AI_NUMERICHOST)
            except socket.gaierror:
                pass
            else:
                raise OpsError('canonical_storage_host_required')
        if endpoint.hostname.rstrip('.').lower() == 'localhost' or endpoint.hostname.rstrip('.').lower().endswith('.localhost') or \
                (address is not None and (address.is_loopback or address.is_unspecified or address.is_link_local)):
            raise OpsError('offhost_storage_required')
        if not re.fullmatch(r'[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]', config['bucket']) or not re.fullmatch(r'[a-z0-9-]{1,40}', config['region']):
            raise OpsError('invalid_storage_scope')
        if not re.fullmatch(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*', config['prefix']):
            raise OpsError('invalid_storage_scope')
        self.retention_days = integer(config['retention_days'], 1, 3650)
        self.minimum_copies = integer(config['minimum_copies'], 2, 100)
        credentials = exact(read_json(config['credentials_file']), ['access_key', 'secret_key'], ['session_token'])
        if not all(isinstance(value, str) and 1 <= len(value) <= 4096 and not re.search(r'[\x00-\x20\x7f]', value) for value in credentials.values()):
            raise OpsError('invalid_storage_credentials')
        self.credentials, self.config, self.endpoint = credentials, config, endpoint
        if config.get('ca_file'):
            secure_path(config['ca_file'], private=False)
        self.context = ssl.create_default_context(cafile=config.get('ca_file'))
        self.context.minimum_version = ssl.TLSVersion.TLSv1_2

    @bounded(900)
    def _request(self, method, key='', *, query=None, stream=None, length=0, payload_hash=EMPTY_HASH, headers=None, response_limit=1048576, sink=None):
        now = dt.datetime.now(dt.timezone.utc)
        stamp, day = now.strftime('%Y%m%dT%H%M%SZ'), now.strftime('%Y%m%d')
        path = '/' + quote(self.config['bucket'], safe='') + ('/' + quote(key, safe='/') if key else '')
        canonical_query = '&'.join(quote(str(k), safe='~') + '=' + quote(str(v), safe='~') for k, v in sorted((query or {}).items()))
        signed = {'host': self.endpoint.netloc, 'x-amz-date': stamp, 'x-amz-content-sha256': payload_hash, **(headers or {})}
        if self.credentials.get('session_token'):
            signed['x-amz-security-token'] = self.credentials['session_token']
        names = ';'.join(sorted(signed))
        canonical_headers = ''.join(f'{key}:{signed[key].strip()}\n' for key in sorted(signed))
        canonical = '\n'.join([method, path, canonical_query, canonical_headers, names, payload_hash])
        scope = f'{day}/{self.config["region"]}/s3/aws4_request'
        to_sign = '\n'.join(['AWS4-HMAC-SHA256', stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        signing_key = ('AWS4' + self.credentials['secret_key']).encode()
        for item in [day, self.config['region'], 's3', 'aws4_request']:
            signing_key = hmac.new(signing_key, item.encode(), hashlib.sha256).digest()
        signature = hmac.new(signing_key, to_sign.encode(), hashlib.sha256).hexdigest()
        signed['authorization'] = f'AWS4-HMAC-SHA256 Credential={self.credentials["access_key"]}/{scope}, SignedHeaders={names}, Signature={signature}'
        signed['content-length'] = str(length)
        connection = http.client.HTTPSConnection(self.endpoint.hostname, self.endpoint.port or 443, timeout=30, context=self.context)
        deadline = time.monotonic() + 900
        try:
            connection.request(method, path + ('?' + canonical_query if canonical_query else ''), body=DeadlineReader(stream, deadline) if stream else None, headers=signed)
            response = connection.getresponse()
            expected = {200, 201} if method == 'PUT' else {200, 204} if method == 'DELETE' else {200}
            if response.status not in expected:
                raise OpsError('storage_request_failed')
            counts = {}
            for name, _ in response.getheaders():
                name = name.lower()
                counts[name] = counts.get(name, 0) + 1
            if any(counts.get(name, 0) > 1 for name in CRITICAL_RESPONSE_HEADERS):
                raise OpsError('ambiguous_storage_headers')
            declared = response.getheader('content-length')
            transfer = response.getheader('transfer-encoding')
            encoding = response.getheader('content-encoding')
            if encoding is not None and encoding.lower() != 'identity':
                raise OpsError('encoded_storage_response_refused')
            if transfer is not None and (transfer.lower() != 'chunked' or declared is not None):
                raise OpsError('ambiguous_storage_headers')
            if declared is not None and (not re.fullmatch(r'[0-9]{1,20}', declared) or int(declared) > response_limit):
                raise OpsError('storage_response_limit_exceeded')
            body, digest, count = bytearray(), hashlib.sha256(), 0
            while block := response.read1(65536):
                count += len(block)
                if count > response_limit or time.monotonic() > deadline:
                    raise OpsError('storage_response_limit_exceeded')
                digest.update(block)
                if sink is not None:
                    sink.write(block)
                else:
                    body.extend(block)
            if declared is not None and count != int(declared):
                raise OpsError('storage_response_truncated')
            return bytes(body), digest.hexdigest(), count
        except (OSError, http.client.HTTPException) as error:
            raise OpsError('storage_transport_failed') from error
        finally:
            connection.close()

    def put_verified(self, key, path, digest, size):
        with open(path, 'rb') as stream:
            self._request('PUT', key, stream=stream, length=size, payload_hash=digest,
                          headers={'x-amz-acl': 'private', 'if-none-match': '*', 'cache-control': 'no-store'})
        self.verify_retained(key, digest, size)

    def verify_retained(self, key, digest, size=None):
        # ACL readback must show exactly the owner and no public/group grants.
        acl, _, _ = self._request('GET', key, query={'acl': ''}, response_limit=65536)
        root = xml_document(acl)
        if root.tag != 'AccessControlPolicy':
            raise OpsError('invalid_storage_response')
        owner = xml_scalar(xml_element(root, 'Owner'), 'ID')
        grants = xml_element(root, 'AccessControlList').findall('Grant')
        if not owner or not grants:
            raise OpsError('storage_object_not_private')
        for grant in grants:
            grantee = xml_element(grant, 'Grantee')
            if (any(child.tag not in {'ID', 'DisplayName'} for child in grantee)
                    or xml_scalar(grantee, 'ID', required=False) != owner
                    or xml_scalar(grant, 'Permission') != 'FULL_CONTROL'):
                raise OpsError('storage_object_not_private')
        _, returned_hash, returned_size = self._request('GET', key, response_limit=size if size is not None else 21474902016, sink=NullSink())
        if returned_hash != digest or (size is not None and returned_size != size) or returned_size == 0:
            raise OpsError('storage_integrity_failed')

    def prune(self, prefix, now):
        """Only this task's generated CMS keys; retain at least two newest copies."""
        keys, token = [], None
        for _ in range(50):
            query = {'list-type': '2', 'prefix': prefix, 'max-keys': '1000'}
            if token:
                query['continuation-token'] = token
            body, _, _ = self._request('GET', query=query)
            root = xml_document(body)
            if root.tag != 'ListBucketResult':
                raise OpsError('invalid_storage_response')
            truncated = xml_scalar(root, 'IsTruncated')
            next_token = xml_scalar(root, 'NextContinuationToken', required=False)
            if truncated not in {'true', 'false'} or xml_scalar(root, 'Prefix') != prefix:
                raise OpsError('invalid_storage_response')
            for item in root.findall('Contents'):
                key = xml_scalar(item, 'Key')
                match = re.fullmatch(re.escape(prefix) + r'(\d{8}T\d{6}Z)-([0-9a-f]{32})-([0-9a-f]{64})\.cms', key)
                if match:
                    try:
                        created = dt.datetime.strptime(match[1], '%Y%m%dT%H%M%SZ').replace(tzinfo=dt.timezone.utc)
                    except ValueError:
                        continue
                    keys.append((created, key, match[3]))
            if truncated != 'true':
                break
            token = next_token
            if not token or len(token) > 4096:
                raise OpsError('invalid_storage_response')
        else:
            raise OpsError('storage_retention_listing_limit')
        cutoff = now - dt.timedelta(days=self.retention_days)
        ordered = sorted(set(keys), reverse=True)
        expired = [(created, key, digest) for created, key, digest in ordered[self.minimum_copies:] if created < cutoff]
        if expired:
            # Names alone do not prove usable retained copies: failed PUT checks
            # can leave newer orphans. Verify every retained floor copy before
            # the first DELETE; any uncertain ACL/body preserves all older data.
            for _, key, digest in ordered[:self.minimum_copies]:
                self.verify_retained(key, digest)
        for _, key, _ in expired:
            self._request('DELETE', key)
        return len(expired)


class NullSink:
    def write(self, _value):
        return None
