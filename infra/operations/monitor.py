#!/usr/bin/env python3
"""Read-only checks, private outbox and explicitly configured existing SMTP."""
from __future__ import annotations

import argparse
import datetime as dt
from email.message import EmailMessage
from email.utils import parseaddr
import hashlib
import http.client
import json
import math
import os
from pathlib import Path
import re
import smtplib
import ssl
import uuid
from urllib.parse import urlsplit

from ops_core import (CONTRACT, OpsError, atomic_json, bounded, database_env, exact, integer, load_config, read_json,
                      read_private, run_tool, task_lock, timestamp, utc_now)

WORKER_SQL = """SELECT json_build_object(
 'failed',count(*) FILTER(WHERE status='failed' AND updated_at>clock_timestamp()-interval '15 minutes'),
 'staleQueued',count(*) FILTER(WHERE status='queued' AND created_at<clock_timestamp()-interval '15 minutes'),
 'expiredRunning',count(*) FILTER(WHERE status='running' AND lease_expires_at<clock_timestamp()))
 FROM application_activation_jobs"""
LOGIN_SQL = """SELECT json_build_object('eventsEnabled',COALESCE(bool_or(r.events_enabled),false),
 'loginErrorsRecorded',COALESCE(bool_or(r.events_enabled AND
 (NOT EXISTS(SELECT 1 FROM realm_enabled_event_types t WHERE t.realm_id=r.id)
 OR EXISTS(SELECT 1 FROM realm_enabled_event_types t WHERE t.realm_id=r.id AND t.value='LOGIN_ERROR'))),false),
 'loginErrors',(SELECT count(*) FROM event_entity e WHERE e.realm_id IN
 (SELECT id FROM realm WHERE name='accesslobby-first-party') AND e.type='LOGIN_ERROR'
 AND e.event_time>(extract(epoch FROM clock_timestamp())*1000)::bigint-300000))
 FROM realm r WHERE r.name='accesslobby-first-party'"""


class AlertReceiptUnconfirmed(OpsError):
    def __init__(self, accepted_at):
        super().__init__('alert_acceptance_receipt_unconfirmed')
        self.accepted_at = accepted_at


def response_json(content):
    """Contradictory or nonfinite replies never establish a healthy service."""
    def unique(pairs):
        value = {}
        for key, item in pairs:
            if key in value:
                raise ValueError('duplicate JSON field')
            value[key] = item
        return value
    def nonfinite(_value):
        raise ValueError('nonfinite JSON number')
    def finite(value):
        result = float(value)
        if not math.isfinite(result):
            raise ValueError('nonfinite JSON number')
        return result
    return json.loads(content, object_pairs_hook=unique, parse_constant=nonfinite, parse_float=finite)


@bounded(15)
def probe_https(origin, path, *, expected_status=200, expected_json=None, context=None):
    target = urlsplit(origin)
    if target.scheme != 'https' or not target.hostname or target.username or target.password or target.path not in {'', '/'} or target.query or target.fragment:
        raise OpsError('https_origin_required')
    connection = http.client.HTTPSConnection(target.hostname, target.port or 443, timeout=10,
                                             context=context or ssl.create_default_context())
    try:
        connection.connect()
        certificate = connection.sock.getpeercert()
        expires = dt.datetime.fromtimestamp(ssl.cert_time_to_seconds(certificate['notAfter']), dt.timezone.utc)
        connection.request('GET', path, headers={'accept': 'application/json', 'cache-control': 'no-store'})
        response = connection.getresponse()
        if response.status != expected_status:
            raise OpsError('unexpected_http_status')
        declared = response.getheader('Content-Length')
        transfer = response.getheader('Transfer-Encoding')
        if transfer is not None and (transfer.strip().lower() != 'chunked' or declared is not None):
            raise OpsError('health_response_framing_invalid')
        if declared is not None:
            if not re.fullmatch(r'[0-9]+', declared):
                raise OpsError('health_response_framing_invalid')
            if int(declared) > 65536:
                raise OpsError('health_response_limit_exceeded')
        content = response.read(65537)
        if len(content) > 65536:
            raise OpsError('health_response_limit_exceeded')
        if declared is not None and len(content) != int(declared):
            raise OpsError('health_response_truncated')
        if expected_json is not None:
            data = response_json(content)
            if not isinstance(data, dict) or any(data.get(key) != value for key, value in expected_json.items()):
                raise OpsError('health_response_mismatch')
        return {'certificateExpiresAt': timestamp(expires)}
    except (OSError, http.client.HTTPException, KeyError, ValueError) as error:
        raise OpsError('https_probe_failed') from error
    finally:
        connection.close()


def postgres_metrics(config, kind, query):
    db, environment = database_env(config, kind)
    # Fixed SQL only; config can select a protected service, never a SQL command.
    output = run_tool([config['tools']['psql'], '--no-psqlrc', '--no-password', '--tuples-only', '--no-align',
                       '--set=ON_ERROR_STOP=1', '--dbname=service=' + db['service'],
                       '--command=BEGIN READ ONLY; SET LOCAL statement_timeout=5000; ' + query + '; COMMIT;'],
                      timeout=15, env=environment)
    # Quiet psql removes BEGIN/SET/COMMIT labels; tolerate those exact fixed labels.
    lines = [line for line in output.decode().splitlines() if line not in {'BEGIN', 'SET', 'COMMIT', ''}]
    if len(lines) != 1:
        raise OpsError('invalid_monitor_metrics')
    return response_json(lines[0])


def api_error_counts(config, container):
    if not re.fullmatch(r'[0-9a-f]{64}', container):
        raise OpsError('exact_api_container_required')
    raw = run_tool([config['tools']['docker'], 'logs', '--since=5m', '--tail=5000', container], timeout=15, output_limit=2 * 1024 * 1024, combine_stderr=True)
    counts = {'identity.unavailable': 0, 'identity.rejected': 0, 'identity.resolved': 0, 'database.connection_failed': 0}
    for line in raw.decode(errors='replace').splitlines():
        try:
            event = json.loads(line).get('event')
            if event in counts:
                counts[event] += 1
        except (ValueError, AttributeError):
            continue
    # No raw line, request ID, provider field or URL is retained.
    return counts


def assess_backup(state_dir, kind, max_age, now, *, environment):
    success = read_json(Path(state_dir) / ('backup-' + kind + '-last-success.json'))
    latest = read_json(Path(state_dir) / ('backup-' + kind + '-latest.json'))
    for value in [success, latest]:
        if value.get('contract') != CONTRACT or value.get('task') != 'backup-' + kind:
            raise OpsError('backup_receipt_invalid')
        if value.get('environment') != environment:
            raise OpsError('backup_receipt_scope_mismatch')
    if latest.get('status') != 'pass':
        raise OpsError('latest_backup_failed')
    for value in [success, latest]:
        if value.get('status') != 'pass' or value.get('remoteVerified') is not True or value.get('privateAclVerified') is not True or not re.fullmatch(r'[0-9a-f]{64}', value.get('ciphertextSha256', '')):
            raise OpsError('backup_integrity_not_observed')
    completed = dt.datetime.fromisoformat(success['completedAt'].replace('Z', '+00:00'))
    age = (now - completed).total_seconds()
    if age < -300 or age > max_age:
        raise OpsError('backup_stale_or_clock_invalid')
    # The capture runner writes these same two receipts sequentially. A stopped
    # advance or contradictory latest record cannot borrow an older run's
    # integrity. Keep both records untouched for private reconciliation.
    if latest != success:
        raise OpsError('backup_receipt_pair_mismatch')
    return {'ageSeconds': max(0, int(age)), 'runId': success['runId']}


def _smtp_refusal_observed(error):
    # send_message refuses unsupported SMTPUTF8 locally before any MAIL/DATA.
    if isinstance(error, smtplib.SMTPNotSupportedError):
        return True
    if isinstance(error, smtplib.SMTPRecipientsRefused):
        values = list(error.recipients.values())
        return bool(values) and all(isinstance(value, (tuple, list)) and len(value) == 2 and
                                    type(value[0]) is int and 400 <= value[0] <= 599 for value in values)
    return isinstance(error, smtplib.SMTPResponseException) and type(error.smtp_code) is int and 400 <= error.smtp_code <= 599


def prior_alert_state(prior, event):
    """A damaged existing receipt is uncertainty, never permission to submit."""
    states = {'pending', 'smtp-accepted', 'smtp-acceptance-unconfirmed', 'smtp-acceptance-receipt-unconfirmed'}
    if not isinstance(prior, dict) or not isinstance(prior.get('delivery'), str) or prior['delivery'] not in states or \
            any(prior.get(key) != event.get(key) for key in ['contract', 'task', 'failures', 'environment', 'source']):
        raise OpsError('alert_receipt_invalid')
    state = prior['delivery']
    if state == 'pending' and (prior.get('smtpAcceptanceObserved') is not False or
                               any(key in prior for key in ['smtpAcceptedAt', 'deliveredAt'])):
        raise OpsError('alert_acceptance_receipt_invalid')
    if state == 'smtp-accepted' and (prior.get('smtpAcceptanceObserved') is not True or
                                    prior.get('smtpAcceptedAt', prior.get('deliveredAt')) != prior.get('deliveredAt')):
        raise OpsError('alert_acceptance_receipt_invalid')
    return state


@bounded(60)
def deliver_alert(config, event):
    """Always preserve a protected event; no destination is invented."""
    outbox = Path(config['state_dir']) / 'outbox'
    outbox.mkdir(mode=0o700, exist_ok=True)
    smtp = config.get('smtp')
    route = {key: smtp.get(key) for key in ['host', 'port', 'username', 'sender', 'recipient']} if smtp else None
    fingerprint = hashlib.sha256(json.dumps({'failures': event['failures'], 'task': event['task'], 'environment': config['environment'],
                                           'source': config['source'], 'route': route}, sort_keys=True).encode()).hexdigest()
    destination = outbox / (fingerprint + '.json')
    prior_exists = destination.exists()
    prior = read_json(destination) if prior_exists else None
    state = prior_alert_state(prior, event) if prior_exists else None
    if state in {'smtp-acceptance-unconfirmed', 'smtp-acceptance-receipt-unconfirmed'}:
        # A retry could duplicate a delivered alert. Keep the private evidence
        # unchanged until the existing protected operator route resolves it.
        code = 'alert_acceptance_receipt_unconfirmed' if state == 'smtp-acceptance-receipt-unconfirmed' else 'alert_delivery_unconfirmed'
        raise OpsError(code)
    receipt = {**event, 'delivery': 'pending', 'observedAt': timestamp(), 'smtpAcceptanceObserved': False,
               'inboxDeliveryVerified': False, 'humanResponseVerified': False}
    age = None
    if state == 'smtp-accepted':
        try:
            delivered_at = prior['deliveredAt']
            if not isinstance(delivered_at, str):
                raise ValueError
            age = (utc_now() - dt.datetime.fromisoformat(delivered_at.replace('Z', '+00:00'))).total_seconds()
            if age < 0:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            # A missing timestamp or backward clock cannot authorize another
            # submission or replace a known acceptance with pending evidence.
            raise OpsError('alert_acceptance_receipt_invalid') from None
    if age is not None and 0 <= age < 3600:
        # Preserve the earlier ACK in the first durable update. A stopped
        # duplicate observation must never turn accepted back into pending.
        receipt.update({'delivery': 'smtp-accepted', 'smtpAcceptanceObserved': True,
                        'smtpAcceptedAt': prior.get('smtpAcceptedAt', prior['deliveredAt']),
                        'deliveredAt': prior['deliveredAt']})
    atomic_json(destination, receipt)
    if not smtp or smtp.get('enabled') is not True:
        return 'local-outbox-only'
    exact(smtp, ['enabled', 'host', 'port', 'username', 'password_file', 'sender', 'recipient', 'approved_destination'])
    if smtp['approved_destination'] is not True or smtp['port'] not in {465, 587} or not isinstance(smtp['host'], str) or not re.fullmatch(r'[A-Za-z0-9.-]{1,253}', smtp['host']):
        raise OpsError('approved_smtp_destination_required')
    for key in ['sender', 'recipient']:
        address = smtp[key]
        if not isinstance(address, str) or parseaddr(address)[1] != address or not re.fullmatch(r'[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+', address):
            raise OpsError('invalid_alert_address')
    if age is not None and 0 <= age < 3600:
        return 'smtp-accepted-deduplicated'
    secret = read_private(smtp['password_file'], 4096).decode().rstrip('\n')
    if not secret or '\r' in secret or '\n' in secret or not isinstance(smtp['username'], str) or re.search(r'[\r\n\x00]', smtp['username']):
        raise OpsError('invalid_alert_credential')
    message = EmailMessage()
    message['From'], message['To'] = smtp['sender'], smtp['recipient']
    message['Subject'] = 'AccessLobby operations failure: ' + config['environment']
    message.set_content(json.dumps(event, sort_keys=True))
    context = ssl.create_default_context()
    connection = smtplib.SMTP_SSL(smtp['host'], smtp['port'], timeout=15, context=context) if smtp['port'] == 465 else smtplib.SMTP(smtp['host'], smtp['port'], timeout=15)
    try:
        if smtp['port'] == 587:
            connection.ehlo()
            connection.starttls(context=context)
            connection.ehlo()
        connection.login(smtp['username'], secret)
        # Persist uncertainty before submission: a lost final250 or interrupted
        # process must not be mistaken for an observed SMTP refusal.
        receipt.update(delivery='smtp-acceptance-unconfirmed', submissionStartedAt=timestamp())
        atomic_json(destination, receipt)
        try:
            refused = connection.send_message(message)
        except smtplib.SMTPException as error:
            if not _smtp_refusal_observed(error):
                raise OpsError('alert_delivery_unconfirmed') from error
            receipt['delivery'] = 'pending'
            atomic_json(destination, receipt)
            raise OpsError('alert_delivery_failed') from error
        except (OSError, OpsError) as error:
            if isinstance(error, OpsError) and error.code != 'operation_timed_out':
                raise
            raise OpsError('alert_delivery_unconfirmed') from error
        if refused:
            receipt['delivery'] = 'pending'
            atomic_json(destination, receipt)
            raise OpsError('alert_recipient_refused')
        accepted_at = timestamp()
        receipt.update({'delivery': 'smtp-accepted', 'smtpAcceptanceObserved': True,
                        'smtpAcceptedAt': accepted_at, 'deliveredAt': accepted_at})
        try:
            atomic_json(destination, receipt)
        except Exception as error:
            receipt['delivery'] = 'smtp-acceptance-receipt-unconfirmed'
            try:
                atomic_json(destination, receipt)
            except Exception:
                pass  # The pre-submission marker was already persisted.
            raise AlertReceiptUnconfirmed(accepted_at) from error
        return 'smtp-accepted'
    except (OSError, smtplib.SMTPException) as error:
        raise OpsError('alert_delivery_failed') from error
    finally:
        try:
            connection.quit()
        except (OSError, smtplib.SMTPException):
            connection.close()


@bounded(150)
def execute(config, *, external=False):
    os.umask(0o077)
    basic = ['api_origin', 'web_origin', 'iam_origin', 'issuer', 'expected_source', 'certificate_warning_days']
    local = ['api_container', 'backup_max_age_seconds', 'login_error_threshold', 'api_error_threshold']
    settings = exact(config['monitor'], basic + ([] if external else local), local if external else [])
    max_age = integer(settings['backup_max_age_seconds'], 300, 604800) if not external else None
    cert_days = integer(settings['certificate_warning_days'], 1, 60)
    login_threshold = integer(settings['login_error_threshold'], 1, 100000) if not external else None
    api_threshold = integer(settings['api_error_threshold'], 1, 100000) if not external else None
    if not re.fullmatch(r'[0-9a-f]{40}', settings['expected_source']) or settings['issuer'] != settings['iam_origin'].rstrip('/') + '/realms/accesslobby-first-party':
        raise OpsError('invalid_monitor_configuration')
    task = 'external-monitor' if external else 'monitor'
    report = {'contract': CONTRACT, 'task': task, 'runId': uuid.uuid4().hex, 'environment': config['environment'],
              'source': config['source'], 'startedAt': timestamp(), 'checks': [], 'failures': []}
    with task_lock(config['state_dir'], task):
        def check(name, work):
            try:
                observed = work()
                report['checks'].append({'check': name, 'status': 'pass', **(observed or {})})
            except Exception as error:
                code = error.code if isinstance(error, OpsError) else 'check_unavailable'
                report['checks'].append({'check': name, 'status': 'fail', 'error': code})
                report['failures'].append({'check': name, 'error': code})
        for kind in ([] if external else ['identity', 'iam', 'configuration']):
            check('backup-' + kind, lambda kind=kind: assess_backup(config['state_dir'], kind, max_age, utc_now(),
                                                                 environment=config['environment']))
        probes = [('api-live', settings['api_origin'], '/health/live', {'status': 'ok', 'version': settings['expected_source']}),
                  ('api-ready', settings['api_origin'], '/health/ready', {'status': 'ready', 'version': settings['expected_source']}),
                  ('web', settings['web_origin'], '/', None),
                  ('iam-discovery', settings['iam_origin'], '/realms/accesslobby-first-party/.well-known/openid-configuration', {'issuer': settings['issuer']})]
        for name, origin, path, expected in probes:
            def probe(origin=origin, path=path, expected=expected):
                observed = probe_https(origin, path, expected_json=expected)
                expires = dt.datetime.fromisoformat(observed['certificateExpiresAt'].replace('Z', '+00:00'))
                if expires < utc_now() + dt.timedelta(days=cert_days):
                    raise OpsError('certificate_expiring')
                return observed
            check(name, probe)
        def worker():
            values = postgres_metrics(config, 'identity', WORKER_SQL)
            exact(values, ['failed', 'staleQueued', 'expiredRunning'])
            for value in values.values():
                integer(value, 0, 1000000000)
            if any(values.values()):
                raise OpsError('activation_worker_attention_required')
            return values
        if not external:
            check('activation-queue', worker)
        def login():
            values = postgres_metrics(config, 'iam', LOGIN_SQL)
            exact(values, ['eventsEnabled', 'loginErrorsRecorded', 'loginErrors'])
            integer(values['loginErrors'], 0, 1000000000)
            if values['eventsEnabled'] is not True or values['loginErrorsRecorded'] is not True:
                raise OpsError('iam_login_events_disabled_or_missing')
            if values['loginErrors'] >= login_threshold:
                raise OpsError('iam_login_error_threshold')
            return values
        if not external:
            check('login-errors', login)
        def api_errors():
            counts = api_error_counts(config, settings['api_container'])
            if counts['identity.unavailable'] >= api_threshold:
                raise OpsError('api_error_threshold')
            if counts.get('database.connection_failed', 0) >= api_threshold:
                raise OpsError('database_connection_failure_threshold')
            return counts
        if not external:
            check('api-errors', api_errors)
        report['status'] = 'fail' if report['failures'] else 'pass'
        report['completedAt'] = timestamp()
        if report['failures']:
            try:
                report['alertDelivery'] = deliver_alert(config, {key: report[key] for key in ['contract', 'task', 'runId', 'environment', 'source', 'completedAt', 'failures']})
            except Exception as error:
                report['alertDelivery'] = error.code if isinstance(error, OpsError) else 'alert_delivery_failed'
                if isinstance(error, AlertReceiptUnconfirmed):
                    report['alertAcceptance'] = {'smtpAcceptanceObserved': True, 'smtpAcceptedAt': error.accepted_at,
                                                 'inboxDeliveryVerified': False, 'humanResponseVerified': False}
        atomic_json(Path(config['state_dir']) / (task + '-latest.json'), report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True)
    parser.add_argument('--external-only', action='store_true', help='HTTPS/TLS/source/issuer checks only; install on an existing independent host')
    args = parser.parse_args(argv)
    try:
        report = execute(load_config(args.config), external=args.external_only)
        print(json.dumps({key: report[key] for key in ['contract', 'task', 'runId', 'status', 'completedAt']}))
        return 0 if report['status'] == 'pass' else 1
    except Exception as error:
        print(json.dumps({'contract': CONTRACT, 'task': 'monitor', 'status': 'fail',
                          'error': error.code if isinstance(error, OpsError) else 'monitor_failed'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
