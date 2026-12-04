"""Full unmodified production CLIs against owned native archives; never a provider."""
import argparse
import gzip
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path('/private')
OPERATIONS = Path('/fixture/operations')
READER = Path('/usr/lib/postgresql/17/bin/pg_restore')
FALSE = ['archiveDataBlocksValidated', 'sqlValidityVerified', 'databaseConnectionAttempted',
         'databaseRestored', 'producerAuthenticityEstablished', 'captureChecksumProvenanceVerified',
         'encryptionVerified', 'recoverabilityAccepted', 'genuineLoginVerified', 'productionReady', 'liveChanges']
LIMITS = {'max-compressed-bytes': 4 * 1024 ** 2, 'max-plaintext-bytes': 8 * 1024 ** 2,
          'max-toc-bytes': 4 * 1024 ** 2, 'max-toc-entries': 100000, 'total-timeout-seconds': 30,
          'reader-memory-bytes': 256 * 1024 ** 2, 'reader-cpu-seconds': 10}
PROGRESS = {'case': None, 'cli': None, 'completedCases': [], 'lastProductionReport': None,
            'syntheticFixtureStderrTail': ''}


def require(condition, category):
    if not condition:
        raise ValueError(category)


def write(path, value):
    raw = value if isinstance(value, bytes) else json.dumps(value, sort_keys=True).encode()
    with open(path, 'xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(raw)


def cli(name, arguments):
    # The actual production file imports its unchanged sibling modules normally.
    # No adapter, monkeypatch, substituted executable, shell or database argument.
    PROGRESS['cli'] = name
    completed = subprocess.run([sys.executable, '-B', str(OPERATIONS / name), *arguments],
        env={'PATH': '/usr/bin:/bin', 'LD_LIBRARY_PATH': '/usr/local/lib', 'HOME': '/nonexistent',
             'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONNOUSERSITE': '1'},
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=40, check=False)
    PROGRESS['syntheticFixtureStderrTail'] = completed.stderr[-2048:].decode('utf-8', errors='replace')
    require(len(completed.stdout) <= 65536 and len(completed.stderr) <= 4096, 'production_cli_output_bound')
    require(completed.stderr == b'', 'production_cli_unexpected_stderr')
    report = json.loads(completed.stdout)
    require(isinstance(report, dict) and type(report.get('passed')) is bool, 'production_cli_report_required')
    require(completed.returncode == (0 if report['passed'] else 1), 'production_cli_exit_report_agreement')
    return report


def inspection(data):
    return {'contract': 'accesslobby.offhost-object-inspection.v1', 'passed': True, 'readOnly': True,
        'mode': 'inspect', 'liveChanges': False, 'errors': [], 'roles': [{'role': 'iam', 'passed': True,
        'inspectionComplete': True, 'privateDownloadRetained': True, 'anonymousAccessDeniedObserved': True,
        'anonymousCurrentKeyAccessDeniedObserved': True, 'anonymousGetStatus': 403,
        'anonymousCurrentKeyGetStatus': 403, 'bytesRead': len(data), 'objectBytes': len(data),
        'downloadedObjectSha256': hashlib.sha256(data).hexdigest(), 'captureChecksumProvenanceVerified': False}]}


def main(argv=None):
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--archive', required=True)
    parser.add_argument('--archive-sha256', required=True)
    parser.add_argument('--reader-sha256', required=True)
    parser.add_argument('--bindings', required=True)
    args = parser.parse_args(argv)
    raw = Path(args.archive).read_bytes()
    require(raw.startswith(b'PGDMP') and hashlib.sha256(raw).hexdigest() == args.archive_sha256,
            'owned_producer_archive_binding')
    require(READER.read_bytes().startswith(b'\x7fELF') and hashlib.sha256(READER.read_bytes()).hexdigest() == args.reader_sha256,
            'independent_native_reader_image_binding')
    bindings = json.loads(Path(args.bindings).read_bytes())
    require(set(bindings) == {'ops_core.py', 'inspect_native_gzip.py', 'inspect_native_postgres.py'}, 'exact_production_closure_required')
    for name, digest in bindings.items():
        require(hashlib.sha256((OPERATIONS / name).read_bytes()).hexdigest() == digest, 'production_source_byte_binding')
    require(sys.version_info[:2] == (3, 12), 'python_3_12_required')
    # No socket/database arguments are passed to the reader container or child.
    cases, native_reports = [], []

    def run_case(name, archive, *, error=None, limits=None, corrupt_crc=False, wrong_pin=False):
        PROGRESS['case'] = name
        directory = ROOT / name
        directory.mkdir(mode=0o700)
        work = directory / 'work'
        work.mkdir(mode=0o700)
        data = gzip.compress(archive, mtime=0)
        object_path, inspection_path = directory / 'iam.object', directory / 'inspection.json'
        write(object_path, data)
        write(inspection_path, inspection(data))
        prior = cli('inspect_native_gzip.py', ['--inspection-report', str(inspection_path), '--role', 'iam',
            '--max-compressed-bytes', str(LIMITS['max-compressed-bytes']),
            '--max-plaintext-bytes', str(LIMITS['max-plaintext-bytes']), '--total-timeout-seconds', '30'])
        require(prior.get('passed') is True and prior.get('payloadObservation') == 'postgresql_custom_signature',
                'owned_gzip_precondition_required')
        if corrupt_crc:
            # Deliberately contradictory synthetic prior claim: the production
            # reader must independently reverify CRC rather than trust the flag.
            damaged = bytearray(data)
            damaged[-8] ^= 1
            object_path.unlink()
            write(object_path, bytes(damaged))
            inspection_path.unlink()
            write(inspection_path, inspection(bytes(damaged)))
            prior = {**prior, 'compressedSha256': hashlib.sha256(damaged).hexdigest(), 'compressedBytes': len(damaged)}
        gzip_path, config_path = directory / 'gzip.json', directory / 'reader.json'
        write(gzip_path, prior)
        write(config_path, {'contract': 'accesslobby.native-postgres-reader.v1', 'version': '17.11',
                            'pg_restore': str(READER), 'sha256': '0' * 64 if wrong_pin else args.reader_sha256})
        effective = {**LIMITS, **(limits or {})}
        arguments = ['--inspection-report', str(inspection_path), '--gzip-report', str(gzip_path),
                     '--role', 'iam', '--reader-config', str(config_path), '--work-dir', str(work)]
        for key, value in effective.items():
            arguments.extend(['--' + key, str(value)])
        report = cli('inspect_native_postgres.py', arguments)
        PROGRESS['lastProductionReport'] = report
        if error is None:
            require(report.get('passed') is True and report.get('nativeTocParsed') is True
                    and report.get('sealedReaderBytesExecuted') is True and report.get('readerPinMatched') is True
                    and report.get('readerVersionObserved') == '17.11'
                    and report.get('readerSha256') == args.reader_sha256
                    and report.get('temporaryPlaintextRemoved') is True and report.get('plaintextPublished') is False,
                    'actual_production_native_runner_required')
            require(all(report.get(key) is False for key in FALSE), 'structural_only_boundary_required')
            require(report.get('tocClassPrefixesObserved', {}).get('TABLE', 0) >= 60
                    and report.get('tocClassPrefixesObserved', {}).get('TABLE DATA', 0) >= 60, 'owned_native_toc_inventory_required')
        else:
            require(report.get('passed') is False and report.get('error') == error,
                    'expected_production_native_refusal_missing_' + name)
            require(report.get('databaseConnectionAttempted') is False and report.get('databaseRestored') is False,
                    'native_refusal_must_not_restore')
        require(list(work.iterdir()) == [], 'anonymous_plaintext_cleanup_required')
        cases.append({'case': name, 'passed': True, 'productionResult': report['passed'],
                      'error': report.get('error'), 'configuredLimits': effective,
                      'fixturePriorCrcClaimIntentionallyContradictory': corrupt_crc})
        PROGRESS['completedCases'] = list(cases)
        native_reports.append(report)

    run_case('valid', raw)
    run_case('reader_pin_mismatch', raw, wrong_pin=True, error='native_reader_digest_mismatch')
    run_case('pgdmp_only', b'PGDMP' + bytes(59), error='native_reader_refused_archive')
    run_case('truncated_genuine_toc', raw[:128], error='native_reader_refused_archive')
    require(b'17.11' in raw, 'native_archive_version_fixture_required')
    run_case('native_toc_version_mismatch', raw.replace(b'17.11', b'17.10', 1), error='matching_native_postgres_version_required')
    run_case('crc_reverified', raw, corrupt_crc=True, error='invalid_native_gzip')
    run_case('toc_output_limit', raw, limits={'max-toc-bytes': 1024}, error='native_toc_output_limit_exceeded')
    run_case('toc_entry_limit', raw, limits={'max-toc-entries': 1}, error='native_toc_entry_limit_exceeded')
    result = {'contract': 'accesslobby.native-postgres-production-runner-fixture.v1', 'passed': True,
              'nativeProductionRunnerExercised': True, 'nativeAdapterSubstituted': False,
              'pythonVersion': sys.version.split()[0], 'readerSha256': args.reader_sha256,
              'fixtureRunnerSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              'sourceFilesSha256': bindings, 'cases': cases, 'productionReports': native_reports,
              'actualExistingProvider': 'NOT_RUN', 'providerCaptureTrustEstablished': False,
              'encryptionVerified': False, 'archiveDataBlocksValidated': False, 'databaseRestored': False,
              'genuineLoginVerified': False, 'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False}
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # This container contains only synthetic owned inputs. Fixed category,
        # never native stderr, raw TOC, SQL or the archive's stored object names.
        category = str(error) if isinstance(error, ValueError) and str(error).replace('_', '').isalnum() else 'native_fixture_unavailable'
        print(json.dumps({'passed': False, 'failure': category, 'nativeProductionRunnerExercised': False,
                          'progress': PROGRESS, 'databaseRestored': False, 'recoverabilityAccepted': False, 'productionReady': False}))
        raise SystemExit(1)
