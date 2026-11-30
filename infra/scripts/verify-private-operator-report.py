#!/usr/bin/env python3
"""Retain a source-bound native result, including honest failures, without inflating scope."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat

LIMIT = 256 * 1024
CONTRACTS = {
    'accesslobby.reviewed-activation-native.v1',
    'accesslobby.fixture-recovery-email-native.v1',
    'accesslobby.offhost-inspection-fixture.v1',
}
PRIVATE_KEYS = {'access_token', 'refresh_token', 'client_secret', 'password',
                'authorization', 'cookie', 'set-cookie', 'private_key'}
JWT = re.compile(r'[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}')
PRIVATE_PEM = re.compile(r'-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----')


class Refused(Exception):
    pass


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Refused('duplicate_json_key')
        result[key] = value
    return result


def finite_float(value):
    number = float(value)
    if not math.isfinite(number):
        raise Refused('nonfinite_json')
    return number


def private_value_guard(value, depth=0):
    if depth > 30:
        raise Refused('report_nesting_limit')
    if isinstance(value, dict):
        for key, item in value.items():
            if key.lower() in PRIVATE_KEYS:
                raise Refused('credential_field_refused')
            private_value_guard(item, depth + 1)
    elif isinstance(value, list):
        for item in value:
            private_value_guard(item, depth + 1)
    elif isinstance(value, str) and (JWT.search(value) or PRIVATE_PEM.search(value)):
        raise Refused('credential_value_refused')


def read_report(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as error:
        raise Refused('report_unavailable') from error
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > LIMIT:
            raise Refused('report_file_refused')
        with os.fdopen(fd, 'rb', closefd=False) as handle:
            raw = handle.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise Refused('report_size_limit')
        return raw
    finally:
        os.close(fd)


def validate(raw, contract, source, profile):
    if contract not in CONTRACTS or not re.fullmatch(r'[0-9a-f]{40}', source):
        raise Refused('expected_identity_refused')
    try:
        report = json.loads(raw, object_pairs_hook=unique, parse_float=finite_float,
                            parse_constant=lambda _: (_ for _ in ()).throw(Refused('nonfinite_json')))
    except (ValueError, UnicodeError) as error:
        raise Refused('invalid_json') from error
    if not isinstance(report, dict) or report.get('contract') != contract or report.get('sourceSha') != source:
        raise Refused('report_identity_mismatch')
    if profile is not None and (profile not in {'legacy', 'selected'} or report.get('profile') != profile):
        raise Refused('report_profile_mismatch')
    if type(report.get('passed')) is not bool or not isinstance(report.get('cleanup'), dict) or type(report['cleanup'].get('passed')) is not bool:
        raise Refused('missing_result_or_cleanup')
    if report.get('liveChanges') is not False or report.get('productionReady') is not False:
        raise Refused('scope_contradiction')
    check_field = 'actualchecks' if contract == 'accesslobby.offhost-inspection-fixture.v1' else 'checks'
    if not isinstance(report.get(check_field), dict) or (report['passed'] and not report[check_field]):
        raise Refused('missing_native_checks')
    if any(type(value) is not bool for value in report[check_field].values()):
        raise Refused('invalid_native_check_value')
    if report['passed'] and not all(report[check_field].values()):
        raise Refused('contradictory_native_checks')
    if contract == 'accesslobby.offhost-inspection-fixture.v1':
        if any(report.get(key) != 'NOT_RUN' for key in ('actualExistingProvider', 'legacyDecrypt', 'scheduledRecovery')):
            raise Refused('provider_scope_contradiction')
    private_value_guard(report)
    return report


def new_file(path, raw):
    path = Path(path)
    if not path.parent.is_dir() or path.parent.is_symlink():
        raise Refused('output_directory_refused')
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    except OSError as error:
        raise Refused('existing_output_refused') from error
    with os.fdopen(fd, 'wb') as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())


def retain(source_path, destination, *, contract, source, profile, process_exit):
    summary = {'contract': 'accesslobby.private-tool-report-check.v1', 'sourceSha': source,
               'expectedContract': contract, 'profile': profile, 'processExit': process_exit,
               'reportRetained': False, 'identityAndScopeValid': False, 'passed': False,
               'liveChanges': False, 'productionReady': False}
    try:
        if type(process_exit) is not int or not 0 <= process_exit <= 255:
            raise Refused('process_exit_refused')
        raw = read_report(source_path)
        report = validate(raw, contract, source, profile)
        summary.update(identityAndScopeValid=True, reportSha256=hashlib.sha256(raw).hexdigest(),
                       driverPassed=report['passed'], cleanupPassed=report['cleanup']['passed'])
        # Valid failed reports remain useful evidence. A process/report disagreement
        # can never become acceptance merely because one of them says PASS.
        summary['passed'] = process_exit == 0 and report['passed'] and report['cleanup']['passed']
        if not summary['passed']:
            summary['reason'] = 'driver_or_cleanup_failed'
        new_file(destination, raw)
        summary['reportRetained'] = True
    except Refused as error:
        summary['passed'] = False
        summary['reason'] = str(error)
    except Exception:
        # JSON/parser/OS exceptions can contain the input or a private pathname.
        summary['passed'] = False
        summary['reason'] = 'report_check_unavailable'
    encoded = (json.dumps(summary, sort_keys=True) + '\n').encode()
    new_file(str(destination) + '.verification.json', encoded)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source_path', type=Path)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--contract', required=True, choices=sorted(CONTRACTS))
    parser.add_argument('--source', required=True)
    parser.add_argument('--profile', choices=['legacy', 'selected'])
    parser.add_argument('--process-exit', required=True, type=int)
    args = parser.parse_args()
    try:
        result = retain(args.source_path, args.destination, contract=args.contract, source=args.source,
                        profile=args.profile, process_exit=args.process_exit)
    except Exception:
        print(json.dumps({'contract': 'accesslobby.private-tool-report-check.v1',
                          'passed': False, 'reason': 'evidence_output_unavailable'}))
        raise SystemExit(1)
    print(json.dumps(result, sort_keys=True))
    raise SystemExit(0 if result['passed'] else 1)


if __name__ == '__main__':
    main()
