#!/usr/bin/env python3
"""Owned TLS/SigV4 protocol fixture only; never inspect the existing provider."""
import argparse
import io
import json
import os
from pathlib import Path
import subprocess
import unittest

from ops_core import OpsError, atomic_json, secure_path
from test_inspect_offhost import OffhostInspectionTests

CONTRACT = 'accesslobby.offhost-inspection-fixture.v1'


class RecordedResults(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.actualchecks = {}

    def startTest(self, test):
        self.actualchecks[test.id().rsplit('.', 1)[-1]] = False
        super().startTest(test)

    def addSuccess(self, test):
        self.actualchecks[test.id().rsplit('.', 1)[-1]] = True
        super().addSuccess(test)

    def addSubTest(self, test, subtest, outcome):
        if outcome is not None:
            self.actualchecks[test.id().rsplit('.', 1)[-1]] = False
        super().addSubTest(test, subtest, outcome)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    secure_path(args.output.parent, directory=True)
    if args.output.exists() or args.output.is_symlink():
        raise OpsError('new_fixture_report_required')
    report = {'contract': CONTRACT, 'passed': False, 'sourceSha': None, 'actualchecks': {}, 'checksRun': 0,
              'fixture': 'owned_local_real_TLS_streaming_SigV4_protocol',
              'realExistingProvider': 'NOT_RUN', 'actualExistingProvider': 'NOT_RUN', 'legacyDecrypt': 'NOT_RUN',
              'scheduledRecovery': 'NOT_RUN', 'liveChanges': False, 'productionReady': False,
              'cleanup': {'passed': False}}
    try:
        source = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=Path(__file__).resolve().parents[2],
                                         text=True, timeout=10, stderr=subprocess.DEVNULL).strip()
        if len(source) != 40 or any(c not in '0123456789abcdef' for c in source):
            raise OpsError('source_identity_unavailable')
        report['sourceSha'] = source
        suite = unittest.defaultTestLoader.loadTestsFromTestCase(OffhostInspectionTests)
        result = unittest.TextTestRunner(stream=io.StringIO(), resultclass=RecordedResults, verbosity=0).run(suite)
        report.update(actualchecks=result.actualchecks, checksRun=result.testsRun,
                      failedCases=len(result.failures), errorCases=len(result.errors), skippedCases=len(result.skipped))
        report['passed'] = result.wasSuccessful() and result.testsRun >= 19 and not result.skipped and all(result.actualchecks.values())
    except Exception:
        report['failure'] = 'fixture_unavailable'
    finally:
        # unittest handles normal fixture teardown. Also close owned partial-setup
        # resources after a setUpClass error, without exporting paths or exceptions.
        fixture = OffhostInspectionTests
        try:
            thread, server = getattr(fixture, 'thread', None), getattr(fixture, 'server', None)
            if thread is not None and thread.is_alive():
                server.shutdown()
            if server is not None:
                server.server_close()
            if thread is not None:
                thread.join(timeout=3)
            root = getattr(fixture, 'root', None)
            context = getattr(fixture, 'root_context', None)
            if context is not None:
                context.cleanup()
            absent = root is None or not root.exists()
            listener_closed = server is None or server.fileno() == -1
            thread_stopped = thread is None or not thread.is_alive()
            methods = getattr(server, 'total_methods', {})
            read_only = not any(methods.get(name, 0) for name in ['PUT', 'DELETE', 'POST'])
            report['observedMethods'] = {name: methods.get(name, 0) for name in ['GET', 'HEAD', 'PUT', 'DELETE', 'POST']}
            report['cleanup'] = {'passed': absent and listener_closed and thread_stopped,
                                 'privateFixtureDirectoryAbsent': absent, 'listenerClosed': listener_closed,
                                 'fixtureThreadStopped': thread_stopped}
            report['readOnlyRequestsObserved'] = read_only
            report['passed'] = report['passed'] and read_only and report['cleanup']['passed']
        except Exception:
            report['passed'] = False
            report['cleanup'] = {'passed': False}
    atomic_json(args.output, report)
    print(json.dumps({'contract': CONTRACT, 'passed': report['passed'], 'checksRun': report['checksRun'],
                      'cleanupPassed': report['cleanup']['passed'], 'productionReady': False, 'liveChanges': False}, sort_keys=True))
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
