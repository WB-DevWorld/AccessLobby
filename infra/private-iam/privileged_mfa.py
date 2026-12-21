#!/usr/bin/env python3
"""Scoped native Keycloak MFA preparation. No default realm flow or public API."""
from __future__ import annotations

import argparse
import contextlib
import fcntl
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import resource
import signal
import ssl
import stat
import sys
import time
from urllib.parse import quote, urlencode, urlsplit
import uuid

CONTRACT = 'accesslobby.privileged-mfa.v1'
VERSION = '26.8.4'
# 26.8.4 is a security patch of 26.8.2 with the same admin API and flow
# checks; accept both while staging and production move to 26.8.4.
ACCEPTED_VERSIONS = ('26.8.2', VERSION)
UUID = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')
LOA = {'loa-condition-level': '2', 'loa-max-age': '0'}
PRIMARY_LOA = {'loa-condition-level': '1', 'loa-max-age': '36000'}
DIAGNOSTIC_STAGES = frozenset({
    'inspect', 'apply_inspect', 'apply_copy_primary', 'apply_embed_primary', 'apply_create_wrapper', 'apply_add_cookie',
    'apply_add_authentication', 'apply_add_primary_level', 'apply_primary_condition', 'apply_link_primary',
    'apply_add_strong_level', 'apply_strong_condition', 'apply_strong_otp', 'apply_verify_primary_copy',
    'apply_bind_client', 'apply_readback', 'recover',
})
HTTP_CATEGORIES = frozenset({'success', 'http_refused', 'transport', 'invalid_json', 'response_limit', 'response_framing', 'not_recorded'})


class Refusal(ValueError):
    pass


def failure_diagnostic(policy):
    """Fixed stage/status only; never retain requests, paths or response data."""
    stage = getattr(policy, 'stage', None)
    admin = getattr(policy, 'admin', None)
    status = getattr(admin, 'last_http_status', None)
    category = getattr(admin, 'last_http_category', None)
    return {'stage': stage if isinstance(stage, str) and stage in DIAGNOSTIC_STAGES else 'unclassified',
            'httpStatus': status if type(status) is int and 100 <= status <= 599 else None,
            'httpCategory': category if isinstance(category, str) and category in HTTP_CATEGORIES else 'not_recorded'}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def strict_json(content):
    """Ambiguous or nonfinite input cannot establish native recovery evidence."""
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('duplicate_private_json_field')
            value[key] = item
        return value

    def finite(source):
        value = float(source)
        if not math.isfinite(value):
            raise ValueError('nonfinite_private_json_number')
        return value

    def constant(_source):
        raise ValueError('nonfinite_private_json_constant')

    try:
        return json.loads(content, object_pairs_hook=unique, parse_float=finite, parse_constant=constant)
    except (ValueError, OverflowError) as error:
        # Do not propagate a private field name, body or configuration value.
        raise json.JSONDecodeError('invalid_private_json', '', 0) from error


@contextlib.contextmanager
def mutation_lock(config_path, config):
    # Serialize this protected host's writers across clients in the same realm.
    # This is not a distributed transaction or a lock against other IAM admins.
    path = Path(config_path).parent / ('.mfa-' + digest([config['base'], config['realm']]) + '.lock')
    descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        protected(path)
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise Refusal('private_policy_writer_already_running') from error
        yield
    finally:
        os.close(descriptor)


@contextlib.contextmanager
def cleanup_deadline():
    # A consumed outer alarm must not leave ambiguous-disable cleanup unbounded.
    prior_handler = signal.getsignal(signal.SIGALRM)
    prior_delay, prior_interval = signal.getitimer(signal.ITIMER_REAL)
    started = time.monotonic()
    def expired(_number, _frame):
        raise Refusal('recovery_cleanup_deadline')
    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, min(15, prior_delay) if prior_delay > 0 else 15)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, prior_handler)
        if prior_delay > 0:
            signal.setitimer(signal.ITIMER_REAL, max(0.000001, prior_delay - (time.monotonic() - started)), prior_interval)


def protected(path, limit=65536):
    path = Path(path)
    if not path.is_absolute() or '..' in path.parts:
        raise Refusal('protected_absolute_path_required')
    for item in reversed((path, *path.parents)):
        info = item.lstat()
        if stat.S_ISLNK(info.st_mode) or info.st_uid not in {0, os.geteuid()} or info.st_mode & 0o022:
            raise Refusal('unsafe_protected_path')
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_size > limit:
        raise Refusal('private_regular_file_required')
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(descriptor)
        content = os.read(descriptor, limit + 1)
        after = os.fstat(descriptor)
        identity = lambda value: (value.st_dev, value.st_ino, value.st_size, value.st_mtime_ns, value.st_ctime_ns)
        if len(content) > limit or identity(before) != identity(after) or identity(after) != identity(path.lstat()):
            raise Refusal('protected_file_changed')
        return content
    finally:
        os.close(descriptor)


def write_receipt(path, report):
    path = Path(path)
    if not path.is_absolute() or path.exists() or path.is_symlink() or '..' in path.parts:
        raise Refusal('exclusive_receipt_required')
    directory = path.parent
    for item in (directory, *directory.parents):
        info = item.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid not in {0, os.geteuid()} or info.st_mode & 0o022:
            raise Refusal('unsafe_receipt_parent')
    if directory.stat().st_mode & 0o077:
        raise Refusal('private_receipt_directory_required')
    descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'w') as stream:
        json.dump(report, stream, sort_keys=True)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())


def configuration(value):
    keys = {'contract', 'base', 'realm', 'profile', 'client_id', 'targets', 'reference'}
    if not isinstance(value, dict) or set(value) != keys or value['contract'] != CONTRACT:
        raise Refusal('invalid_configuration')
    profile = value['profile']
    if profile not in {'platform', 'iam-console'} or value['client_id'] != {'platform': 'accesslobby-web', 'iam-console': 'security-admin-console'}[profile]:
        raise Refusal('unsupported_privileged_client')
    realm = value['realm']
    fixture = isinstance(realm, str) and re.fullmatch(r'al-mfa-[0-9a-f-]{36}', realm)
    if realm != {'platform': 'accesslobby-first-party', 'iam-console': 'master'}[profile] and not fixture:
        raise Refusal('unsupported_privileged_realm')
    if not isinstance(value['targets'], list) or len(value['targets']) > 10 or len(set(value['targets'])) != len(value['targets']) or \
            any(not isinstance(user, str) or not UUID.fullmatch(user) for user in value['targets']):
        raise Refusal('exact_private_targets_required')
    if not isinstance(value['reference'], str) or not re.fullmatch(r'[A-Za-z0-9._:/-]{4,120}', value['reference']):
        raise Refusal('bounded_reference_required')
    origin(value['base'])
    return value


def origin(value):
    target = urlsplit(value)
    if not isinstance(value, str) or len(value) > 300 or target.username or target.password or target.path not in {'', '/'} or target.query or target.fragment or not target.hostname:
        raise Refusal('exact_private_origin_required')
    if target.scheme != 'https' and not (target.scheme == 'http' and target.hostname in {'127.0.0.1', 'localhost', '::1'}):
        raise Refusal('verified_tls_or_private_loopback_required')
    return target


class Admin:
    def __init__(self, base, realm, token):
        self.target, self.realm, self.token = origin(base), realm, token
        self.last_http_status, self.last_http_category = None, 'not_recorded'
        if not isinstance(token, str) or not 20 <= len(token) <= 16384 or not re.fullmatch(r'[A-Za-z0-9._~-]+', token):
            raise Refusal('private_bearer_required')

    def call(self, path='', method='GET', body=None, *, server=False):
        self.last_http_status, self.last_http_category = None, 'not_recorded'
        if not isinstance(path, str) or '..' in path or (path != '' and not path.startswith('/')) or path.startswith('//'):
            raise Refusal('invalid_private_resource')
        if self.target.scheme == 'https':
            context = ssl.create_default_context()
            context.minimum_version = ssl.TLSVersion.TLSv1_2
            connection = http.client.HTTPSConnection(self.target.hostname, self.target.port or 443, timeout=10, context=context)
        else:
            connection = http.client.HTTPConnection(self.target.hostname, self.target.port or 80, timeout=10)
        endpoint = '/admin/serverinfo' if server else '/admin/realms/' + quote(self.realm, safe='') + path
        try:
            connection.request(method, endpoint, body=json.dumps(body).encode() if body is not None else None,
                               headers={'authorization': 'Bearer ' + self.token, 'content-type': 'application/json', 'cache-control': 'no-store'})
            response = connection.getresponse()
            self.last_http_status = response.status
            if response.status not in {200, 201, 204}:
                self.last_http_category = 'http_refused'
                raise Refusal('private_admin_operation_refused')
            declared = response.getheader('Content-Length')
            transfer = response.getheader('Transfer-Encoding')
            if transfer is not None and (transfer.strip().lower() != 'chunked' or declared is not None):
                self.last_http_category = 'response_framing'
                raise Refusal('private_response_framing_invalid')
            if declared is not None:
                if not re.fullmatch(r'[0-9]+', declared):
                    self.last_http_category = 'response_framing'
                    raise Refusal('private_response_framing_invalid')
                if int(declared) > 2 * 1024 * 1024:
                    self.last_http_category = 'response_limit'
                    raise Refusal('private_response_limit')
            content = response.read(2 * 1024 * 1024 + 1)
            if len(content) > 2 * 1024 * 1024:
                self.last_http_category = 'response_limit'
                raise Refusal('private_response_limit')
            if declared is not None and len(content) != int(declared):
                self.last_http_category = 'response_framing'
                raise Refusal('private_response_truncated')
            value = strict_json(content) if content else None
            self.last_http_category = 'success'
            return value
        except (json.JSONDecodeError, UnicodeDecodeError) as error:
            self.last_http_category = 'invalid_json'
            raise Refusal('private_admin_unavailable') from error
        except (OSError, http.client.HTTPException) as error:
            self.last_http_category = 'transport'
            raise Refusal('private_admin_unavailable') from error
        finally:
            connection.close()


class Policy:
    def __init__(self, config, admin):
        self.config, self.admin = config, admin
        self.stage = 'inspect'
        self.alias = 'accesslobby-web-stepup-v1' if config['profile'] == 'platform' else 'accesslobby-iam-admin-stepup-v1'

    def flows(self):
        result = self.admin.call('/authentication/flows')
        if not isinstance(result, list) or len(result) > 200:
            raise Refusal('bounded_flow_inventory_required')
        return {flow['alias']: flow for flow in result if isinstance(flow, dict) and isinstance(flow.get('alias'), str)}

    def executions(self, alias):
        result = self.admin.call('/authentication/flows/' + quote(alias, safe='') + '/executions')
        if not isinstance(result, list) or len(result) > 150:
            raise Refusal('bounded_execution_inventory_required')
        return result

    def shape(self, alias):
        result = []
        for row in self.executions(alias):
            settings = self.admin.call('/authentication/config/' + row['authenticationConfig']) if row.get('authenticationConfig') else None
            result.append({'provider': row.get('providerId'), 'flow': row.get('authenticationFlow') is True,
                           'requirement': row.get('requirement'), 'level': row.get('level'), 'index': row.get('index'),
                           'config': settings.get('config') if settings else None})
        return result

    def inspect(self):
        engine_version = self.admin.call(server=True).get('systemInfo', {}).get('version')
        if engine_version not in ACCEPTED_VERSIONS:
            raise Refusal('qualified_engine_version_required')
        realm = self.admin.call()
        clients = self.admin.call('/clients?' + urlencode({'clientId': self.config['client_id']}))
        if not isinstance(clients, list) or len(clients) != 1 or clients[0].get('clientId') != self.config['client_id']:
            raise Refusal('exact_privileged_client_required')
        client = self.admin.call('/clients/' + clients[0]['id'])
        if client.get('protocol') != 'openid-connect' or client.get('standardFlowEnabled') is not True or client.get('directAccessGrantsEnabled') is not False or client.get('implicitFlowEnabled') is not False:
            raise Refusal('safe_browser_client_profile_required')
        for mapper in client.get('protocolMappers', []):
            if mapper.get('config', {}).get('claim.name') == 'acr' and mapper.get('protocolMapper') != 'oidc-acr-mapper':
                raise Refusal('non_native_assurance_mapper_refused')
        for kind in ['default', 'optional']:
            scopes = self.admin.call('/clients/' + client['id'] + '/' + kind + '-client-scopes')
            if not isinstance(scopes, list) or len(scopes) > 30:
                raise Refusal('bounded_client_scopes_required')
            for scope in scopes:
                mappers = self.admin.call('/client-scopes/' + scope['id'] + '/protocol-mappers/models')
                if not isinstance(mappers, list) or len(mappers) > 50:
                    raise Refusal('bounded_scope_mappers_required')
                if any(mapper.get('config', {}).get('claim.name') == 'acr' and mapper.get('protocolMapper') != 'oidc-acr-mapper' for mapper in mappers):
                    raise Refusal('non_native_assurance_mapper_refused')
        flows = self.flows()
        selected = client.get('authenticationFlowBindingOverrides', {}).get('browser')
        effective = next((flow for flow in flows.values() if flow.get('id') == selected), None) if selected else flows.get(realm.get('browserFlow'))
        if not effective:
            raise Refusal('current_browser_flow_required')
        baseline = {'realmBrowserFlow': realm.get('browserFlow'), 'realmRegistrationFlow': realm.get('registrationFlow'),
                    'realmResetFlow': realm.get('resetCredentialsFlow'), 'client': client, 'effectiveFlow': self.shape(effective['alias'])}
        target_states = []
        for user in self.config['targets']:
            person = self.admin.call('/users/' + user)
            if person.get('id') != user:
                raise Refusal('exact_target_not_found')
            credentials = self.admin.call('/users/' + user + '/credentials')
            sessions = self.admin.call('/users/' + user + '/sessions')
            if not isinstance(credentials, list) or len(credentials) > 30 or not isinstance(sessions, list) or len(sessions) > 100:
                raise Refusal('bounded_target_state_required')
            target_states.append({'id': user, 'enabled': person.get('enabled'), 'notBefore': person.get('notBefore', 0),
                'requiredActions': person.get('requiredActions', []), 'credentials': [{'id': value.get('id'), 'type': value.get('type'), 'createdDate': value.get('createdDate')} for value in credentials],
                'sessions': sorted(value['id'] for value in sessions)})
        return {'engineVersion': engine_version, 'realm': realm, 'client': client, 'flows': flows, 'effective': effective,
                'baselineHash': digest(baseline), 'targetStateHash': digest(target_states), 'targetStates': target_states}

    def report(self, state):
        return {'contract': CONTRACT, 'engineVersion': state.get('engineVersion', VERSION), 'profile': self.config['profile'], 'reference': self.config['reference'],
                'baselineHash': state['baselineHash'], 'targetStateHash': state['targetStateHash'], 'targetCount': len(state['targetStates']),
                'nativeBrowserQualified': False, 'applicationAssuranceQualified': False, 'productionQualified': False}

    def require_policy(self, state):
        flow = state['flows'].get(self.alias)
        if not flow or state['client'].get('authenticationFlowBindingOverrides', {}).get('browser') != flow['id']:
            raise Refusal('managed_client_policy_not_bound')
        authentication, _ = self.subflow(self.alias, self.alias + '-authentication')
        first, _ = self.subflow(self.alias + '-authentication', self.alias + '-loa1')
        strong, _ = self.subflow(self.alias + '-authentication', self.alias + '-loa2')
        primary, _ = self.subflow(self.alias + '-loa1', self.alias + '-primary')
        top = [value for value in self.executions(self.alias) if value.get('level') == 0]
        if len(top) != 2 or top[0].get('providerId') != 'auth-cookie' or top[0].get('requirement') != 'ALTERNATIVE' or top[1].get('flowId') != authentication['id'] or top[1].get('requirement') != 'ALTERNATIVE':
            raise Refusal('managed_primary_and_loa_order_changed')
        levels = [value for value in self.executions(self.alias + '-authentication') if value.get('level') == 0]
        if [(value.get('flowId'), value.get('requirement')) for value in levels] != [(first['id'], 'CONDITIONAL'), (strong['id'], 'CONDITIONAL')]:
            raise Refusal('native_level_order_changed')
        basic = [value for value in self.executions(self.alias + '-loa1') if value.get('level') == 0]
        if len(basic) != 2 or basic[0].get('providerId') != 'conditional-level-of-authentication' or basic[0].get('requirement') != 'REQUIRED' or basic[1].get('flowId') != primary['id'] or basic[1].get('requirement') != 'REQUIRED':
            raise Refusal('native_primary_level_required')
        if self.admin.call('/authentication/config/' + basic[0]['authenticationConfig']).get('config') != PRIMARY_LOA:
            raise Refusal('native_primary_level_configuration_changed')
        steps = self.executions(self.alias + '-loa2')
        if len(steps) != 2 or [(value.get('providerId'), value.get('requirement')) for value in steps] != [('conditional-level-of-authentication', 'REQUIRED'), ('auth-otp-form', 'REQUIRED')]:
            raise Refusal('native_loa_and_otp_required')
        settings = self.admin.call('/authentication/config/' + steps[0]['authenticationConfig'])
        if settings.get('config') != LOA:
            raise Refusal('native_loa_configuration_changed')
        attrs = state['client'].get('attributes', {})
        mappings = json.loads(attrs.get('acr.loa.map', '{}'))
        if any(type(mappings.get(level)) is not int or mappings[level] != int(level) for level in ['1', '2']) or (self.config['profile'] == 'iam-console' and attrs.get('minimum.acr.value') != '2'):
            raise Refusal('client_loa_policy_changed')

    def subflow(self, parent, alias):
        # Native /authentication/flows lists top-level flows only. Resolve
        # an exact child from its parent's execution, then read its UUID model.
        rows = [value for value in self.executions(parent) if value.get('level') == 0 and
                value.get('authenticationFlow') is True and value.get('displayName') == alias]
        if len(rows) != 1 or not isinstance(rows[0].get('flowId'), str) or not UUID.fullmatch(rows[0]['flowId']):
            raise Refusal('managed_subflow_readback_required')
        child = self.admin.call('/authentication/flows/' + rows[0]['flowId'])
        if not isinstance(child, dict) or child.get('id') != rows[0]['flowId'] or child.get('alias') != alias or \
                child.get('providerId') != 'basic-flow' or child.get('topLevel') is not False or child.get('builtIn') is not False:
            raise Refusal('managed_subflow_readback_required')
        return child, rows[0]

    def set_requirement(self, alias, execution, requirement):
        priority = execution.get('priority')
        if type(priority) is not int or not 0 <= priority <= 2147483647:
            raise Refusal('native_execution_priority_required')
        # updateExecutions reads a primitive int priority. Omitting it would
        # reset a later execution to zero and change the native flow ordering.
        self.admin.call('/authentication/flows/' + alias + '/executions', 'PUT',
                        {'id': execution['id'], 'requirement': requirement, 'priority': priority})

    def add_provider(self, alias, provider, requirement='REQUIRED', settings=None):
        self.admin.call('/authentication/flows/' + alias + '/executions/execution', 'POST', {'provider': provider})
        executions = [value for value in self.executions(alias) if value.get('providerId') == provider and value.get('level') == 0 and not value.get('authenticationFlow')]
        if len(executions) != 1:
            raise Refusal('managed_provider_readback_required')
        execution = executions[0]
        self.set_requirement(alias, execution, requirement)
        if settings is not None:
            self.admin.call('/authentication/executions/' + execution['id'] + '/config', 'POST', {'alias': alias + '-condition', 'config': settings})

    def add_subflow(self, parent, alias, requirement):
        self.admin.call('/authentication/flows/' + parent + '/executions/flow', 'POST', {'alias': alias, 'type': 'basic-flow', 'description': 'AccessLobby native authentication level'})
        child, execution = self.subflow(parent, alias)
        self.set_requirement(parent, execution, requirement)
        return child

    def apply(self, expected):
        self.stage = 'apply_inspect'
        state = self.inspect()
        if state['baselineHash'] != expected:
            raise Refusal('stale_privileged_policy_plan')
        if self.alias in state['flows']:
            self.require_policy(state)
            return {**self.report(state), 'state': 'configured_unchanged', 'changed': False}
        if any(name.startswith(self.alias) for name in state['flows']):
            raise Refusal('partial_managed_flow_requires_inspection')
        attrs = dict(state['client'].get('attributes', {}))
        mappings = json.loads(attrs.get('acr.loa.map', '{}'))
        if not isinstance(mappings, dict) or any(level in mappings and (type(mappings[level]) is not int or mappings[level] != int(level)) for level in ['1', '2']):
            raise Refusal('existing_acr_mapping_conflict')
        self.stage = 'apply_copy_primary'
        self.admin.call('/authentication/flows/' + quote(state['effective']['alias'], safe='') + '/copy', 'POST', {'newName': self.alias + '-primary'})
        self.stage = 'apply_create_wrapper'
        self.admin.call('/authentication/flows', 'POST', {'alias': self.alias, 'description': 'AccessLobby native per-client step-up', 'providerId': 'basic-flow', 'topLevel': True, 'builtIn': False})
        flows = self.flows()
        #26.8.2 verifies that an action execution actually belongs to the bound
        # top-level flow. The unchanged copied primary is now embedded below
        # LoA1, so its model must be a real child, not a second top-level root.
        # Never disable the engine's execution-ancestry check to accept it.
        primary = flows.get(self.alias + '-primary')
        if not primary or primary.get('topLevel') is not True or primary.get('builtIn') is not False:
            raise Refusal('owned_primary_copy_required')
        self.stage = 'apply_embed_primary'
        self.admin.call('/authentication/flows/' + primary['id'], 'PUT', {**primary, 'topLevel': False})
        embedded = self.admin.call('/authentication/flows/' + primary['id'])
        if embedded != {**primary, 'topLevel': False}:
            raise Refusal('owned_primary_embedding_readback_required')
        self.stage = 'apply_add_cookie'
        self.add_provider(self.alias, 'auth-cookie', 'ALTERNATIVE')
        self.stage = 'apply_add_authentication'
        self.add_subflow(self.alias, self.alias + '-authentication', 'ALTERNATIVE')
        self.stage = 'apply_add_primary_level'
        first = self.add_subflow(self.alias + '-authentication', self.alias + '-loa1', 'CONDITIONAL')
        self.stage = 'apply_primary_condition'
        self.add_provider(self.alias + '-loa1', 'conditional-level-of-authentication', settings=PRIMARY_LOA)
        self.stage = 'apply_link_primary'
        self.admin.call('/authentication/executions', 'POST', {'parentFlow': first['id'], 'flowId': flows[self.alias + '-primary']['id'], 'authenticatorFlow': True, 'requirement': 'REQUIRED', 'priority': 10})
        self.stage = 'apply_add_strong_level'
        self.add_subflow(self.alias + '-authentication', self.alias + '-loa2', 'CONDITIONAL')
        self.stage = 'apply_strong_condition'
        self.add_provider(self.alias + '-loa2', 'conditional-level-of-authentication', settings=LOA)
        self.stage = 'apply_strong_otp'
        self.add_provider(self.alias + '-loa2', 'auth-otp-form')
        self.stage = 'apply_verify_primary_copy'
        if self.shape(self.alias + '-primary') != self.shape(state['effective']['alias']):
            raise Refusal('primary_flow_copy_mismatch')
        attrs['acr.loa.map'] = json.dumps({**mappings, '1': 1, '2': 2}, separators=(',', ':'))
        if self.config['profile'] == 'iam-console':
            attrs['minimum.acr.value'] = '2'
        self.stage = 'apply_bind_client'
        self.admin.call('/clients/' + state['client']['id'], 'PUT', {'authenticationFlowBindingOverrides': {
            **state['client'].get('authenticationFlowBindingOverrides', {}), 'browser': flows[self.alias]['id']}, 'attributes': attrs})
        self.stage = 'apply_readback'
        current = self.inspect()
        self.require_policy(current)
        if [current['realm'].get(key) for key in ['browserFlow', 'registrationFlow', 'resetCredentialsFlow']] != [state['realm'].get(key) for key in ['browserFlow', 'registrationFlow', 'resetCredentialsFlow']]:
            raise Refusal('realm_binding_changed_during_apply')
        return {**self.report(current), 'state': 'configured_enrollment_and_browser_qualification_pending', 'changed': True,
                'existingAccessTokensRevoked': False, 'ordinaryClientDefaultAcrChanged': False}

    def recover(self, expected, password):
        self.stage = 'recover'
        state = self.inspect()
        self.require_policy(state)
        if len(state['targetStates']) != 1 or state['targetStateHash'] != expected or state['targetStates'][0]['enabled'] is not True:
            raise Refusal('stale_or_ambiguous_recovery_target')
        if state['realm'].get('adminEventsEnabled') is not True or state['realm'].get('adminEventsDetailsEnabled') is not False:
            raise Refusal('native_admin_audit_without_secret_representation_required')
        if not isinstance(password, str) or not 24 <= len(password) <= 200 or re.search(r'[\x00-\x20\x7f]', password):
            raise Refusal('protected_temporary_password_required')
        user = state['targetStates'][0]
        path = '/users/' + user['id']
        before_events = {value.get('id') for value in self.admin.call('/admin-events?max=100')}
        otp = [value for value in user['credentials'] if value['type'] == 'otp']
        if not otp or len(otp) > 5 or any(value['type'] not in {'password', 'otp'} for value in user['credentials']):
            raise Refusal('bounded_existing_factor_required')
        # Once recovery starts, any failure leaves the person disabled. Never
        # restore an old password/factor or silently grant application authority.
        self.admin.call(path, 'PUT', {'enabled': False})
        try:
            recovery_started = int(time.time())
            # UserRepresentation.notBefore is not an update operation in this
            # engine. Native logout sets and persists its own cutoff.
            self.admin.call(path + '/logout', 'POST')
            cutoff = self.admin.call(path).get('notBefore')
            if type(cutoff) is not int or not recovery_started - 5 <= cutoff <= int(time.time()) + 5:
                raise Refusal('native_logout_cutoff_not_observed')
            self.admin.call(path + '/reset-password', 'PUT', {'type': 'password', 'temporary': True, 'value': password})
            for credential in otp:
                self.admin.call(path + '/credentials/' + credential['id'], 'DELETE')
            actions = sorted(set(user['requiredActions']) | {'UPDATE_PASSWORD', 'CONFIGURE_TOTP'})
            self.admin.call(path, 'PUT', {'requiredActions': actions})
            observed = self.admin.call(path)
            remaining = self.admin.call(path + '/credentials')
            if observed.get('enabled') is not False or observed.get('notBefore', 0) < cutoff or not set(actions).issubset(observed.get('requiredActions', [])) or \
                    self.admin.call(path + '/sessions') or any(value.get('type') == 'otp' for value in remaining):
                raise Refusal('native_recovery_state_not_confirmed')
            self.admin.call(path, 'PUT', {'enabled': True})
            if self.admin.call(path).get('enabled') is not True:
                raise Refusal('native_recovery_enable_not_confirmed')
            events = [value for value in self.admin.call('/admin-events?max=100') if value.get('id') not in before_events and value.get('resourcePath', '').startswith('users/' + user['id'])]
            if not any(value.get('resourcePath', '').endswith('/reset-password') and not value.get('error') for value in events) or not any('/credentials/' in value.get('resourcePath', '') and value.get('operationType') == 'ACTION' and not value.get('error') for value in events):
                raise Refusal('native_recovery_audit_not_confirmed')
            return {**self.report(self.inspect()), 'state': 'private_recovery_actions_recorded_enrollment_pending',
                    'nativeAuditObserved': True, 'oldIamSessionsEnded': True, 'temporaryPasswordRotated': True,
                    'enrollmentPending': True, 'applicationSessionCutoffRequired': True, 'recoveryQualified': False}
        except BaseException as original:
            # The enable request may commit even when its response is lost.
            # Every ambiguous failure after initial disable therefore attempts
            # and reads back disabled state, including operator interruption;
            # no stale boolean can skip this. Re-raise the original interruption
            # after the bounded cleanup rather than continue recovery.
            try:
                with cleanup_deadline():
                    self.admin.call(path, 'PUT', {'enabled': False})
                    if self.admin.call(path).get('enabled') is not False:
                        raise Refusal('recovery_failure_disable_unconfirmed')
            except Exception:
                raise Refusal('recovery_failure_disable_unconfirmed') from original
            raise


def main(argv=None, input_stream=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['plan', 'apply', 'recover'])
    parser.add_argument('--config', required=True)
    parser.add_argument('--expected-hash')
    parser.add_argument('--password-file')
    parser.add_argument('--receipt')
    options = parser.parse_args(argv)
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    report = {'contract': CONTRACT, 'passed': False, 'productionQualified': False}
    policy = None
    try:
        def expired(_number, _frame):
            raise Refusal('private_operation_deadline')
        old_handler = signal.signal(signal.SIGALRM, expired)
        signal.alarm(120)
        try:
            config = configuration(strict_json(protected(options.config)))
            stream = input_stream or sys.stdin.buffer
            if hasattr(stream, 'isatty') and stream.isatty():
                raise Refusal('noninteractive_private_token_pipe_required')
            token = stream.read(16385)
            if isinstance(token, bytes):
                token = token.decode()
            token = token.removesuffix('\n')
            policy = Policy(config, Admin(config['base'], config['realm'], token))
            if options.mode == 'plan':
                if options.expected_hash or options.password_file or options.receipt:
                    raise Refusal('plan_is_read_only')
                report = {**policy.report(policy.inspect()), 'state': 'read_only_plan'}
            else:
                if not options.expected_hash or not re.fullmatch(r'[0-9a-f]{64}', options.expected_hash) or not options.receipt:
                    raise Refusal('exact_private_plan_and_receipt_required')
                completed = Path(options.receipt + '.completed')
                if completed.exists() or completed.is_symlink():
                    raise Refusal('exclusive_receipt_required')
                # Reserve before a mutation so an existing receipt cannot be
                # overwritten or a failed phase mistaken for an unstarted action.
                write_receipt(options.receipt, {**report, 'state': 'started_result_unknown', 'reference': config['reference']})
                with mutation_lock(options.config, config):
                    if options.mode == 'apply':
                        if options.password_file:
                            raise Refusal('apply_cannot_reset_credentials')
                        report = policy.apply(options.expected_hash)
                    else:
                        if not options.password_file:
                            raise Refusal('private_temporary_password_file_required')
                        report = policy.recover(options.expected_hash, protected(options.password_file, 1024).decode().removesuffix('\n'))
                # Separate immutable completion receipt; a crash retains started.
                write_receipt(options.receipt + '.completed', report)
            print(json.dumps(report, sort_keys=True))
            return 0
        finally:
            signal.alarm(0)
            signal.signal(signal.SIGALRM, old_handler)
    except Exception as error:
        print(json.dumps({'contract': CONTRACT, 'passed': False, 'productionQualified': False,
                          'error': str(error) if isinstance(error, Refusal) else 'private_mfa_operation_failed',
                          'diagnostic': failure_diagnostic(policy)}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
