#!/usr/bin/env python3
"""Required CI proof with actual pinned PostgreSQL 17 container tools; never a live runner.

Creates only UUID-named disposable databases in the existing CI PostgreSQL
service. Uses its actual pg_dump/pg_restore/psql through a fixed test adapter.
All network/storage/crypto fixtures are local, real TLS and real OpenSSL.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
from unittest.mock import patch
import uuid

import backup
import monitor
import recover_archive
from ops_core import OpsError, run_tool
from postgres_image import POSTGRES_IMAGE, POSTGRES_VERSION_NUM
from test_operations import OperationsTests, OPENSSL


def cleanup_owned(created, sql, remove_remote, remove_local):
    """A cleanup refusal is a failed rehearsal, never a suppressed PASS."""
    failed = False
    for name in reversed(created):
        try:
            sql('accesslobby', 'DROP DATABASE ' + name + ' WITH (FORCE)')
        except Exception:
            failed = True
    for cleanup in [remove_remote, remove_local]:
        try:
            cleanup()
        except Exception:
            failed = True
    if failed:
        raise OpsError('ci_owned_cleanup_failed')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', required=True)
    args = parser.parse_args(argv)
    if os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('CI') != 'true':
        raise OpsError('github_ci_environment_required')
    if not re.fullmatch(r'[0-9a-f]{64}', args.container) or not shutil.which('docker'):
        raise OpsError('exact_ci_postgres_container_required')
    container = args.container
    image = run_tool(['docker', 'inspect', '--format={{.Config.Image}}', container]).decode().strip()
    if image != POSTGRES_IMAGE:
        raise OpsError('pinned_postgresql_ci_service_required')
    suffix = uuid.uuid4().hex
    internal = '/tmp/accesslobby-operations-ci-' + suffix
    names = {kind: 'alops_' + kind + '_' + suffix for kind in ['identity', 'iam', 'restore_identity', 'restore_iam']}
    created = []
    fixture = None

    def sql(database, statement):
        return run_tool(['docker', 'exec', container, 'psql', '--no-psqlrc', '--no-password', '--quiet', '--username=accesslobby',
                         '--dbname=' + database, '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', '--command=' + statement], timeout=60)

    # Commands below contain test schema/UUID fixture identifiers, never live data.
    try:
        version = sql('accesslobby', "SELECT current_setting('server_version_num')").decode().strip()
        if version != str(POSTGRES_VERSION_NUM):
            raise OpsError('pinned_postgresql_actual_version_required')
        for name in names.values():
            sql('accesslobby', 'CREATE DATABASE ' + name)
            created.append(name)
        root = Path(__file__).resolve().parents[2]
        manifest_source = (root / 'apps/api/src/migration-files.ts').read_text()
        migrations = re.findall(r"'([0-9]{3}_[a-z0-9_]+\.sql)'", manifest_source)
        if len(migrations) < 20 or any(name.startswith(('007_', '008_')) for name in migrations):
            raise OpsError('unexpected_ci_migration_manifest')
        for name in migrations:
            sql(names['identity'], (root / 'apps/api/migrations' / name).read_text())
        person = str(uuid.uuid4())
        sql(names['identity'], f"INSERT INTO persons(id,status) VALUES('{person}','active'); INSERT INTO iam_subject_links(issuer,subject,person_id) VALUES('https://fixture.invalid','private-ci-subject','{person}')")
        # IAM storage fixture proves a second independent custom-format archive;
        # it does not claim a Keycloak restore/login or match an actual IAM schema.
        sql(names['iam'], "CREATE TABLE realm(id text PRIMARY KEY,name text,events_enabled boolean); INSERT INTO realm VALUES('owned-fixture-realm','accesslobby-first-party',true); CREATE TABLE realm_enabled_event_types(realm_id text,value text); CREATE TABLE event_entity(realm_id text,type text,event_time bigint); INSERT INTO event_entity VALUES('owned-fixture-realm','LOGIN_ERROR',(extract(epoch FROM clock_timestamp())*1000)::bigint)")
        OperationsTests.setUpClass()
        fixture = OperationsTests('test_missing_postgresql_clients_fail_explicitly_without_fabricating_dump_success')
        fixture.setUp()
        config = fixture.config
        service = fixture.case / 'pg_service.conf'
        fixture.write(service, ''.join(f'[{kind}]\nhost=/var/run/postgresql\nuser=accesslobby\ndbname={names[kind]}\n' for kind in ['identity', 'iam']))
        passfile = fixture.case / 'pgpass'
        fixture.write(passfile, '# CI local socket: no password or real credential\n')
        config['databases'] = {kind: {'service': kind, 'service_file': str(service), 'passfile': str(passfile), 'max_bytes': 1048576} for kind in ['identity', 'iam']}
        run_tool(['docker', 'exec', container, 'mkdir', '-m', '0700', internal])
        run_tool(['docker', 'cp', str(service), container + ':' + internal + '/pg_service.conf'])
        run_tool(['docker', 'cp', str(passfile), container + ':' + internal + '/pgpass'])
        config['tools'].update({name: str(fixture.case / name) for name in ['psql', 'pg_dump', 'pg_restore']})
        # The protected path check remains real. Commands for this owned CI
        # marker are delegated below to the actual verified PostgreSQL container.
        reader = Path(config['tools']['pg_restore'])
        fixture.write(reader, '#!/bin/sh\nexit 126\n'); reader.chmod(0o700)
        calls = []

        def postgres_adapter(arguments, **options):
            tool = Path(arguments[0]).name
            if tool not in {'psql', 'pg_dump', 'pg_restore'}:
                return run_tool(arguments, **options)
            calls.append(tool)
            modified = arguments[1:]
            archive = internal + '/' + uuid.uuid4().hex + '.dump'
            output = None
            if tool == 'pg_dump':
                output = Path(next(value[7:] for value in modified if value.startswith('--file=')))
                modified = [value for value in modified if not value.startswith('--file=')] + ['--file=' + archive]
            elif tool == 'pg_restore' and '--list' in modified:
                run_tool(['docker', 'cp', modified[-1], container + ':' + archive])
                modified = modified[:-1] + [archive]
            result = run_tool(['docker', 'exec', container, 'env', 'PGSERVICEFILE=' + internal + '/pg_service.conf',
                               'PGPASSFILE=' + internal + '/pgpass', 'PGCONNECT_TIMEOUT=10', 'PGOPTIONS=-c statement_timeout=900000', tool, *modified],
                              timeout=options.get('timeout', 60), output_limit=options.get('output_limit', 65536))
            if output is not None:
                run_tool(['docker', 'cp', container + ':' + archive, str(output)])
                output.chmod(0o600)
            return result

        reports, recovery_reads = [], []
        with patch('backup.run_tool', side_effect=postgres_adapter), patch('monitor.run_tool', side_effect=postgres_adapter), \
                patch('recover_archive.run_tool', side_effect=postgres_adapter):
            for kind in ['identity', 'iam']:
                report = backup.execute(config, kind)
                if report['status'] != 'pass' or report.get('serverVersionNum') != POSTGRES_VERSION_NUM:
                    raise OpsError('actual_database_backup_failed')
                reports.append(report)
                encrypted = fixture.work / (kind + '.cms')
                encrypted.write_bytes(fixture.server.objects[report['objectKey']])
                encrypted.chmod(0o600)
                dump = fixture.work / (kind + '.dump')
                receipt = fixture.case / (kind + '-recovery-receipt.json')
                fixture.write(receipt, report)
                recovered = recover_archive.recover({'contract': recover_archive.INPUT,
                    'receipt': str(receipt), 'receipt_sha256': hashlib.sha256(receipt.read_bytes()).hexdigest(),
                    'ciphertext': str(encrypted), 'certificate': str(fixture.cert), 'private_key': str(fixture.key),
                    'source': config['source'], 'environment': config['environment'], 'kind': kind,
                    'output': str(dump), 'openssl': OPENSSL, 'pg_restore': config['tools']['pg_restore'],
                    'max_ciphertext_bytes': 2 * 1024 * 1024, 'max_plaintext_bytes': 1024 * 1024})
                if not recovered['passed'] or not recovered['authenticatedDecryption'] or recovered['databaseRestored'] is not False:
                    raise OpsError('authenticated_recovery_reader_failed')
                recovery_reads.append(recovered)
                remote = internal + '/restore-' + kind + '.dump'
                run_tool(['docker', 'cp', str(dump), container + ':' + remote])
                run_tool(['docker', 'exec', container, 'pg_restore', '--no-password', '--username=accesslobby', '--no-owner', '--no-acl',
                          '--exit-on-error', '--dbname=' + names['restore_' + kind], remote], timeout=60)
            found = sql(names['restore_identity'], 'SELECT count(*) FROM schema_migrations').decode().strip()
            links = sql(names['restore_identity'], 'SELECT count(*) FROM iam_subject_links').decode().strip()
            events = sql(names['restore_iam'], 'SELECT count(*) FROM event_entity').decode().strip()
            if (found, links, events) != (str(len(migrations)), '1', '1'):
                raise OpsError('restored_database_inventory_mismatch')
            if monitor.postgres_metrics(config, 'identity', monitor.WORKER_SQL) != {'failed': 0, 'staleQueued': 0, 'expiredRunning': 0}:
                raise OpsError('actual_queue_metrics_failed')
            if monitor.postgres_metrics(config, 'iam', monitor.LOGIN_SQL) != {'eventsEnabled': True, 'loginErrorsRecorded': True, 'loginErrors': 1}:
                raise OpsError('actual_login_metrics_fixture_failed')
            sql(names['iam'], "INSERT INTO realm_enabled_event_types VALUES('owned-fixture-realm','LOGOUT')")
            if monitor.postgres_metrics(config, 'iam', monitor.LOGIN_SQL) != {'eventsEnabled': True, 'loginErrorsRecorded': False, 'loginErrors': 1}:
                raise OpsError('excluded_login_error_policy_fixture_failed')
            sql(names['iam'], "INSERT INTO realm_enabled_event_types VALUES('owned-fixture-realm','LOGIN_ERROR')")
            if monitor.postgres_metrics(config, 'iam', monitor.LOGIN_SQL) != {'eventsEnabled': True, 'loginErrorsRecorded': True, 'loginErrors': 1}:
                raise OpsError('included_login_error_policy_fixture_failed')
        if calls.count('pg_dump') != 2 or calls.count('pg_restore') != 6 or len(recovery_reads) != 2:
            raise OpsError('actual_client_invocation_missing')
        outcome = {'contract': 'accesslobby.operations-ci.v1', 'status': 'pass', 'serverVersionNum': POSTGRES_VERSION_NUM,
                          'actualCustomDumps': 2, 'decryptedAndRestored': 2, 'identityMigrationCount': len(migrations),
                          'authenticatedRecoveryExtractions': 2, 'readerDoesNotRestoreDatabases': True,
                          'identityLinkCount': 1, 'iamStorageFixtureEventCount': 1,
                          'genuineIamLoginPerformed': False, 'remoteService': 'isolated TLS SigV4 fixture'}
    finally:
        def remove_remote():
            run_tool(['docker', 'exec', container, 'rm', '-rf', '--', internal])
        def remove_local():
            if fixture is not None:
                try:
                    fixture.tearDown()
                finally:
                    OperationsTests.tearDownClass()
        cleanup_owned(created, sql, remove_remote, remove_local)
    print(json.dumps(outcome))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except OpsError as error:
        print(json.dumps({'contract': 'accesslobby.operations-ci.v1', 'status': 'fail', 'error': error.code}))
        raise SystemExit(1)
