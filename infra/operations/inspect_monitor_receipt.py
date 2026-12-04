#!/usr/bin/env python3
"""Read one existing approved-test receipt. Never send, retry or write state."""
from __future__ import annotations

import argparse
import contextlib
import datetime as dt
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import stat
import sys
import threading
import time

# A read-only CLI must not create an import cache beside the qualified source.
sys.dont_write_bytecode = True

CONTRACT = 'accesslobby.monitor-receipt-inspection.v1'
OPERATIONS_CONTRACT = 'accesslobby.operations.v1'
ORIGINAL_SOURCE = '3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22'
ORIGINAL_TREE = '06f7836cabe2eb8832e70e32125ebd8017f15cda'
ORIGINAL_TOOLS = {
    'infra/operations/monitor.py': '457b40f32e13b74f3caa7d5639b5a55a1feb3ab39d5501cdbec76d77a26163da',
    'infra/operations/ops_core.py': '78fa232b818ad37b0ed9af5fd2a64cf39f4efe9ceddd0c27280346a357e371ad',
}
MAXIMUM = 65536
STATES = {'pending', 'smtp-accepted', 'smtp-acceptance-unconfirmed', 'smtp-acceptance-receipt-unconfirmed'}
RECEIPT_FIELDS = {'delivery', 'observedAt', 'smtpAcceptanceObserved', 'inboxDeliveryVerified',
                  'humanResponseVerified', 'submissionStartedAt', 'smtpAcceptedAt', 'deliveredAt'}
SOURCE_MAXIMUM = 262144


class InspectionError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def require(condition, code='inspection_scope_mismatch'):
    if not condition:
        raise InspectionError(code)


@contextlib.contextmanager
def absolute_deadline(seconds):
    require(threading.current_thread() is threading.main_thread(), 'inspection_main_thread_required')
    previous_handler = signal.getsignal(signal.SIGALRM)
    previous_delay, previous_interval = signal.getitimer(signal.ITIMER_REAL)
    started = time.monotonic()
    def expired(_number, _frame):
        raise InspectionError('inspection_deadline_or_runtime_unavailable')
    signal.signal(signal.SIGALRM, expired)
    signal.setitimer(signal.ITIMER_REAL, min(seconds, previous_delay) if previous_delay > 0 else seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)
        if previous_delay > 0:
            signal.setitimer(signal.ITIMER_REAL, max(0.000001, previous_delay - (time.monotonic() - started)), previous_interval)


def source_snapshot(path):
    """Hash a bounded regular reference file without importing its code."""
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            before = os.fstat(descriptor)
            require(stat.S_ISREG(before.st_mode) and before.st_size <= SOURCE_MAXIMUM,
                    'original_tool_bytes_mismatch')
            chunks, size = [], 0
            while block := os.read(descriptor, min(8192, SOURCE_MAXIMUM + 1 - size)):
                chunks.append(block)
                size += len(block)
                require(size <= SOURCE_MAXIMUM, 'original_tool_bytes_mismatch')
            after = os.fstat(descriptor)
            current = os.stat(path, follow_symlinks=False)
            require(identity(before) == identity(after) == identity(current), 'original_tool_bytes_mismatch')
            return b''.join(chunks)
        finally:
            os.close(descriptor)
    except OSError:
        raise InspectionError('original_tool_bytes_mismatch') from None


def text(value, maximum=1024):
    return isinstance(value, str) and 0 < len(value) <= maximum and not re.search(r'[\x00-\x1f\x7f]', value)


def absolute(value):
    require(text(value, 4096), 'unsafe_private_input')
    path = Path(value)
    require(path.is_absolute() and '..' not in path.parts and str(path) == value, 'unsafe_private_input')
    return path


def identity(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class PrivateInputs:
    """Open only explicit paths through no-follow directory descriptors.

    Re-read the same exact files at completion. No directory listing, password
    read, directory creation, lock file, output file or networking is needed.
    """
    def __init__(self):
        self.original = {}

    @staticmethod
    def safe(info, *, private=False, directory=False, ancestor=False):
        require(info.st_uid in {0, os.geteuid()}, 'unsafe_private_input')
        require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode), 'unsafe_private_input')
        sticky = ancestor and info.st_uid == 0 and bool(info.st_mode & stat.S_ISVTX)
        require(not info.st_mode & 0o022 or sticky, 'unsafe_private_input')
        if private:
            require(not info.st_mode & 0o077, 'unsafe_private_input')
        if not directory:
            require(info.st_nlink == 1, 'unsafe_private_input')

    def read(self, value, *, directory=False, remember=True):
        path = absolute(value)
        descriptor = os.open('/', os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
        try:
            self.safe(os.fstat(descriptor), directory=True, ancestor=True)
            for component in path.parts[1:-1]:
                child = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC,
                                dir_fd=descriptor)
                try:
                    self.safe(os.fstat(child), directory=True, ancestor=True)
                except BaseException:
                    os.close(child)
                    raise
                os.close(descriptor)
                descriptor = child
            flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
            if directory:
                flags |= os.O_DIRECTORY
            leaf = os.open(path.name, flags, dir_fd=descriptor)
            try:
                before = os.fstat(leaf)
                self.safe(before, private=True, directory=directory)
                if directory:
                    return None
                require(before.st_size <= MAXIMUM, 'private_input_too_large')
                chunks, size = [], 0
                while block := os.read(leaf, min(8192, MAXIMUM + 1 - size)):
                    chunks.append(block)
                    size += len(block)
                    require(size <= MAXIMUM, 'private_input_too_large')
                after = os.fstat(leaf)
                current = os.stat(path.name, dir_fd=descriptor, follow_symlinks=False)
                require(identity(before) == identity(after) == identity(current), 'private_input_changed')
                raw = b''.join(chunks)
                binding = (identity(after), raw)
                if path in self.original:
                    require(self.original[path] == binding, 'private_input_changed')
                elif remember:
                    self.original[path] = binding
                return raw
            finally:
                os.close(leaf)
        except FileNotFoundError:
            raise InspectionError('existing_private_input_missing') from None
        except OSError:
            raise InspectionError('unsafe_private_input') from None
        finally:
            os.close(descriptor)

    def json(self, value):
        def pairs(items):
            result = {}
            for key, item in items:
                if key in result:
                    raise ValueError
                result[key] = item
            return result

        def finite(value):
            result = float(value)
            if not math.isfinite(result):
                raise ValueError
            return result

        def constant(_value):
            raise ValueError

        try:
            return json.loads(self.read(value), object_pairs_hook=pairs, parse_float=finite, parse_constant=constant)
        except (ValueError, UnicodeError, RecursionError):
            raise InspectionError('invalid_private_json') from None

    def unchanged(self):
        for path in list(self.original):
            self.read(str(path), remember=False)


def exact(value, keys, optional=()):
    require(isinstance(value, dict) and set(keys) <= set(value) <= set(keys) | set(optional))


def manifest_scope(manifest):
    exact(manifest, ['contract', 'approvalReference', 'authority', 'approvedRecipient', 'environment',
                     'toolSource', 'toolTree', 'tools', 'paths', 'pathSelectionScope', 'smtpCredentialsIncluded',
                     'requiredExistingSmtpReferences', 'requiredHistory', 'submissionRule', 'installTimer',
                     'runMonitorCycle', 'changeRealmSmtp', 'createBackupOrChangePins'])
    require(manifest['contract'] == 'accesslobby.private-monitor-handoff.v1'
            and manifest['toolSource'] == ORIGINAL_SOURCE and manifest['toolTree'] == ORIGINAL_TREE
            and manifest['tools'] == ORIGINAL_TOOLS)
    exact(manifest['authority'], ['originalFile', 'originalVersion', 'alreadyApprovedSingleTest', 'additionalSendAuthorized'])
    authority = manifest['authority']
    require(text(authority['originalFile']) and type(authority['originalVersion']) is int
            and authority['originalVersion'] == 4 and authority['alreadyApprovedSingleTest'] is True
            and authority['additionalSendAuthorized'] is False)
    for key in ['smtpCredentialsIncluded', 'installTimer', 'runMonitorCycle', 'changeRealmSmtp', 'createBackupOrChangePins']:
        require(manifest[key] is False)
    for key in ['approvalReference', 'approvedRecipient', 'environment', 'pathSelectionScope', 'submissionRule']:
        require(text(manifest[key], 8192))
    require(re.fullmatch(r'[a-z][a-z0-9-]{1,39}', manifest['environment']))
    for key in ['requiredExistingSmtpReferences', 'requiredHistory']:
        require(isinstance(manifest[key], list) and 1 <= len(manifest[key]) <= 64
                and all(text(item, 8192) for item in manifest[key]))
    exact(manifest['paths'], ['root', 'config', 'event', 'state', 'work', 'privateResult'])
    paths = {key: absolute(value) for key, value in manifest['paths'].items()}
    require(len(set(paths.values())) == len(paths))
    require(all(path.is_relative_to(paths['root']) for key, path in paths.items() if key != 'root'))
    return paths


def verify_original_tools():
    directory = Path(__file__).absolute().parent
    for relative, expected in ORIGINAL_TOOLS.items():
        require(hashlib.sha256(source_snapshot(directory / Path(relative).name)).hexdigest() == expected,
                'original_tool_bytes_mismatch')


def utc(value, now):
    require(isinstance(value, str) and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z', value),
            'receipt_state_invalid')
    try:
        parsed = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        raise InspectionError('receipt_state_invalid') from None
    require(parsed <= now, 'receipt_state_invalid')
    return parsed


def inspect(handoff_path, *, expected_fingerprint=None):
    with absolute_deadline(15):
        verify_original_tools()
        inputs = PrivateInputs()
        manifest = inputs.json(handoff_path)
        paths = manifest_scope(manifest)
        inputs.read(str(paths['root']), directory=True)
        inputs.read(str(paths['state']), directory=True)
        config, event = inputs.json(str(paths['config'])), inputs.json(str(paths['event']))
        exact(config, ['contract', 'environment', 'source', 'state_dir', 'work_dir', 'tools', 'smtp'],
              ['databases', 'configuration_files', 'encryption_certificate', 's3', 'monitor'])
        require(config['contract'] == OPERATIONS_CONTRACT and config['environment'] == manifest['environment']
                and config['source'] == ORIGINAL_SOURCE and config['state_dir'] == str(paths['state'])
                and config['work_dir'] == str(paths['work']) and isinstance(config['tools'], dict))
        smtp = config['smtp']
        exact(smtp, ['enabled', 'host', 'port', 'username', 'password_file', 'sender', 'recipient', 'approved_destination'])
        require(smtp['enabled'] is True and smtp['approved_destination'] is True and type(smtp['port']) is int
                and smtp['port'] in {465, 587} and text(smtp['host'], 253)
                and re.fullmatch(r'[A-Za-z0-9.-]{1,253}', smtp['host']) and text(smtp['username'], 320))
        for key in ['sender', 'recipient']:
            require(text(smtp[key], 320) and re.fullmatch(r'[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+', smtp[key]))
        require(smtp['recipient'] == manifest['approvedRecipient'])
        absolute(smtp['password_file'])  # Only its reference shape; never read credentials.
        require(isinstance(event, dict) and event.get('contract') == OPERATIONS_CONTRACT
                and event.get('environment') == manifest['environment'] and event.get('source') == ORIGINAL_SOURCE
                and event.get('testOnly') is True and text(event.get('task'), 80)
                and re.fullmatch(r'[a-z][a-z0-9-]{1,79}', event['task']) and text(event.get('runId'), 128)
                and not RECEIPT_FIELDS.intersection(event))
        failures = event.get('failures')
        require(isinstance(failures, list) and 1 <= len(failures) <= 64)
        for failure in failures:
            exact(failure, ['check', 'error'])
            require(all(text(value, 80) and re.fullmatch(r'[a-z][a-z0-9_-]{0,79}', value)
                        for value in failure.values()))
        route = {key: smtp[key] for key in ['host', 'port', 'username', 'sender', 'recipient']}
        fingerprint = hashlib.sha256(json.dumps({'failures': failures, 'task': event['task'],
            'environment': config['environment'], 'source': config['source'], 'route': route}, sort_keys=True).encode()).hexdigest()
        if expected_fingerprint is not None:
            require(isinstance(expected_fingerprint, str) and re.fullmatch(r'[0-9a-f]{64}', expected_fingerprint)
                    and fingerprint == expected_fingerprint, 'existing_fingerprint_mismatch')
        outbox = paths['state'] / 'outbox'
        inputs.read(str(outbox), directory=True)
        receipt = inputs.json(str(outbox / (fingerprint + '.json')))
        exact(receipt, list(event) + ['delivery', 'observedAt', 'smtpAcceptanceObserved',
                                    'inboxDeliveryVerified', 'humanResponseVerified'],
              ['submissionStartedAt', 'smtpAcceptedAt', 'deliveredAt'])
        require(json.dumps({key: receipt[key] for key in event}, sort_keys=True, separators=(',', ':')) ==
                json.dumps(event, sort_keys=True, separators=(',', ':')),
                'existing_event_receipt_mismatch')
        require(isinstance(receipt['delivery'], str) and receipt['delivery'] in STATES and receipt['inboxDeliveryVerified'] is False
                and receipt['humanResponseVerified'] is False, 'receipt_state_invalid')
        now = dt.datetime.now(dt.timezone.utc)
        observed = utc(receipt['observedAt'], now)
        if 'completedAt' in event:
            require(utc(event['completedAt'], now) <= observed, 'receipt_state_invalid')
        started = utc(receipt['submissionStartedAt'], now) if 'submissionStartedAt' in receipt else None
        require(started is None or observed <= started, 'receipt_state_invalid')
        state = receipt['delivery']
        acknowledged = state in {'smtp-accepted', 'smtp-acceptance-receipt-unconfirmed'}
        require(receipt['smtpAcceptanceObserved'] is acknowledged, 'receipt_state_invalid')
        if acknowledged:
            require(started is not None and 'smtpAcceptedAt' in receipt and 'deliveredAt' in receipt,
                    'receipt_state_invalid')
            accepted = utc(receipt['smtpAcceptedAt'], now)
            require(receipt['smtpAcceptedAt'] == receipt['deliveredAt'] and started <= accepted, 'receipt_state_invalid')
        else:
            require(not {'smtpAcceptedAt', 'deliveredAt'}.intersection(receipt), 'receipt_state_invalid')
        if state == 'smtp-acceptance-unconfirmed':
            require(started is not None, 'receipt_state_invalid')
        inputs.unchanged()
        return {**base_report(), 'inspectionComplete': True, 'existingEventBound': True,
                'receiptState': state, 'receiptFingerprint': fingerprint,
                'receiptSmtpAcceptanceObserved': acknowledged, 'receiptAccepted': state == 'smtp-accepted',
                'originalSendingToolSource': ORIGINAL_SOURCE, 'originalSendingToolTree': ORIGINAL_TREE}


def base_report():
    return {'contract': CONTRACT, 'readOnly': True, 'networkAttempted': False, 'stateWritten': False,
            'sendAllowed': False, 'approvalConsumed': True, 'inspectionComplete': False,
            'existingEventBound': False, 'receiptAccepted': False, 'receiptSmtpAcceptanceObserved': False,
            'providerAcceptanceIndependentlyVerified': False, 'inboxDeliveryVerified': False,
            'humanResponseVerified': False}


class SafeParser(argparse.ArgumentParser):
    def error(self, _message):
        raise InspectionError('invalid_inspection_arguments')


def main(argv=None):
    try:
        parser = SafeParser(description=__doc__)
        parser.add_argument('--handoff', required=True, help='Existing private manifest; no file is created')
        parser.add_argument('--expected-fingerprint', help='Optional independently selected actual outbox fingerprint, not an opaque report reference')
        args = parser.parse_args(argv)
        report = inspect(args.handoff, expected_fingerprint=args.expected_fingerprint)
        print(json.dumps(report, sort_keys=True))
        return 0
    except InspectionError as error:
        code = error.code
    except (Exception, KeyboardInterrupt):
        code = 'receipt_inspection_unavailable'
    print(json.dumps({**base_report(), 'error': code}, sort_keys=True))
    return 1


if __name__ == '__main__':
    raise SystemExit(main())
