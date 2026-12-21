#!/usr/bin/env python3
"""CI-only encrypted full native database restore, using existing operations code.

The orchestration owns one labelled disposable PG container. Neither an existing
database nor a real storage service is accepted. Plain archives and recovery
keys stay private and are removed before the categorical result is returned.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from unittest.mock import patch
import uuid

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'infra/operations'))
import backup
from ops_core import OpsError, absolute_timeout, read_private, run_tool, secure_path
from postgres_image import POSTGRES_IMAGE, POSTGRES_VERSION_NUM
from s3_store import S3Store
from test_operations import OperationsTests, OPENSSL

CONTRACT = 'accesslobby.native-database-recovery-storage.v1'
SOURCES = {'identity': 'al_recovery_identity_before', 'iam': 'al_recovery_iam_before'}
RESTORES = {'identity': 'al_recovery_identity_after', 'iam': 'al_recovery_iam_after'}
ROLLBACKS = {'identity': 'al_recovery_identity_rollback', 'iam': 'al_recovery_iam_rollback'}
LABEL = 'accesslobby.database-recovery-fixture'


def validate_plan(value):
    required = {'contract', 'source', 'tag', 'container', 'user', 'sourceDatabases', 'restoreDatabases'}
    if not isinstance(value, dict) or set(value) not in (required, required | {'rollbackDatabases'}):
        raise OpsError('owned_recovery_plan_required')
    upgrade = 'rollbackDatabases' in value
    if (any(not isinstance(value[key], str) for key in ['contract', 'source', 'tag', 'container', 'user'])
            or value['contract'] != ('accesslobby.native-database-upgrade-recovery-input.v1' if upgrade
                                     else 'accesslobby.native-database-recovery-input.v1')
            or not re.fullmatch(r'[a-f0-9]{40}', value['source'])
            or not re.fullmatch(r'[a-f0-9]{64}', value['container'])
            or not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}', value['tag'])
            or value['user'] != 'alrecovery' or value['sourceDatabases'] != SOURCES or value['restoreDatabases'] != RESTORES
            or (upgrade and value['rollbackDatabases'] != ROLLBACKS)):
        raise OpsError('owned_recovery_plan_required')
    return value


def inventory(sql, database):
    names = sql(database, "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' ORDER BY tablename").decode().splitlines()
    if not names or len(names) > 256 or any(not re.fullmatch(r'[a-z][a-z0-9_]{0,62}', name) for name in names):
        raise OpsError('owned_inventory_refused')
    counts = {}
    for name in names:
        count = sql(database, 'SELECT count(*) FROM public."' + name + '"').decode().strip()
        if not re.fullmatch(r'[0-9]{1,10}', count):
            raise OpsError('owned_inventory_refused')
        counts[name] = int(count)
    columns = sql(database, "SELECT table_name||':'||column_name||':'||data_type||':'||is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY table_name,ordinal_position").decode()
    return {'tables': counts, 'columnsSha256': hashlib.sha256(columns.encode()).hexdigest()}


def require_native_iam(value):
    tables = value['tables']
    if not {'realm', 'user_entity', 'credential', 'client', 'databasechangelog'} <= set(tables):
        raise OpsError('native_iam_schema_required')
    if tables['realm'] < 2 or tables['user_entity'] < 2 or tables['credential'] < 2 or tables['client'] < 2:
        raise OpsError('native_iam_baseline_required')


def verified_download(store, report, output):
    with open(output, 'xb') as stream:
        os.chmod(output, 0o600)
        _, digest, size = store._request('GET', report['objectKey'], response_limit=report['ciphertextBytes'], sink=stream)
    if digest != report['ciphertextSha256'] or size != report['ciphertextBytes']:
        raise OpsError('recovery_ciphertext_integrity_failed')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--request', required=True)
    args = parser.parse_args(argv)
    if os.environ.get('CI') != 'true' or os.environ.get('GITHUB_ACTIONS') != 'true':
        raise OpsError('github_owned_recovery_required')
    plan = validate_plan(json.loads(read_private(args.request)))
    secure_path(Path(args.request).parent, directory=True)
    container, user = plan['container'], plan['user']
    inspected = json.loads(run_tool(['docker', 'inspect', '--format={{json .}}', container], output_limit=1024 * 1024))
    actual_image = run_tool(['docker', 'image', 'inspect', '--format={{.Id}}', POSTGRES_IMAGE]).decode().strip()
    if (inspected.get('Id') != container or inspected.get('Image') != actual_image
            or inspected.get('Config', {}).get('Labels', {}).get(LABEL) != plan['tag']
            or inspected.get('State', {}).get('Running') is not True):
        raise OpsError('owned_postgres_container_required')
    internal = '/tmp/al-native-recovery-' + uuid.uuid4().hex
    fixture = None
    fixture_class_started = False
    internal_ready = False
    result = None
    primary_error = None
    calls = []

    def sql(database, statement):
        if database not in {'postgres', *SOURCES.values(), *RESTORES.values(), *ROLLBACKS.values()}:
            raise OpsError('owned_database_required')
        return run_tool(['docker', 'exec', container, 'psql', '--no-psqlrc', '--no-password', '--quiet', '--username=' + user,
                         '--dbname=' + database, '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', '--command=' + statement],
                        timeout=30, output_limit=1024 * 1024)

    try:
        with absolute_timeout(170):
            if sql('postgres', "SELECT current_setting('server_version_num')").decode().strip() != str(POSTGRES_VERSION_NUM):
                raise OpsError('actual_pinned_postgres_required')
            # Refuse an existing recovery target rather than cleaning/replacing it.
            targets = [RESTORES, ROLLBACKS] if 'rollbackDatabases' in plan else [RESTORES]
            names = ','.join("'" + database + "'" for target in targets for database in target.values())
            found = sql('postgres', 'SELECT datname FROM pg_database WHERE datname IN (' + names + ')').decode().strip()
            if found:
                raise OpsError('new_empty_restore_targets_required')
            before = {kind: inventory(sql, database) for kind, database in SOURCES.items()}
            require_native_iam(before['iam'])
            if before['identity']['tables'].get('persons') != 1 or before['identity']['tables'].get('iam_subject_links') != 1:
                raise OpsError('actual_api_identity_baseline_required')
            # Reuse the real TLS/SigV4/crypto fixture, with its credential/key
            # root under private HOME. Only dump work remains on required tmpfs.
            temporary_directory = tempfile.TemporaryDirectory
            fixture_class_started = True
            with patch.object(tempfile, 'TemporaryDirectory', side_effect=lambda *a, **kw: temporary_directory(*a, **{**kw, 'dir': str(Path.home())})):
                OperationsTests.setUpClass()
            fixture = OperationsTests('test_missing_postgresql_clients_fail_explicitly_without_fabricating_dump_success')
            fixture.setUp()
            config = fixture.config
            config['source'] = plan['source']
            service = fixture.case / 'pg_service.conf'
            fixture.write(service, ''.join(f'[{kind}]\nhost=/var/run/postgresql\nuser={user}\ndbname={database}\n' for kind, database in SOURCES.items()))
            passfile = fixture.case / 'pgpass'
            fixture.write(passfile, '# Owned container local socket; no real password\n')
            config['databases'] = {kind: {'service': kind, 'service_file': str(service), 'passfile': str(passfile), 'max_bytes': 4 * 1024 * 1024}
                                   for kind in SOURCES}
            config['tools'].update({name: str(fixture.case / name) for name in ['psql', 'pg_dump', 'pg_restore']})
            run_tool(['docker', 'exec', container, 'mkdir', '-m', '0700', internal])
            internal_ready = True
            run_tool(['docker', 'cp', str(service), container + ':' + internal + '/pg_service.conf'])
            run_tool(['docker', 'cp', str(passfile), container + ':' + internal + '/pgpass'])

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
                elif tool == 'pg_restore':
                    run_tool(['docker', 'cp', modified[-1], container + ':' + archive])
                    modified = modified[:-1] + [archive]
                value = run_tool(['docker', 'exec', container, 'env', 'PGSERVICEFILE=' + internal + '/pg_service.conf',
                                  'PGPASSFILE=' + internal + '/pgpass', 'PGCONNECT_TIMEOUT=5', 'PGOPTIONS=-c statement_timeout=60000', tool, *modified],
                                 timeout=min(60, options.get('timeout', 60)), output_limit=options.get('output_limit', 65536))
                if output is not None:
                    run_tool(['docker', 'cp', container + ':' + archive, str(output)])
                    output.chmod(0o600)
                return value

            reports = []
            with patch('backup.run_tool', side_effect=postgres_adapter):
                for kind in SOURCES:
                    report = backup.execute(config, kind)
                    if report['status'] != 'pass' or not report.get('remoteVerified') or not report.get('privateAclVerified'):
                        raise OpsError('actual_native_backup_failed')
                    encrypted, plain = fixture.work / (kind + '.cms'), fixture.work / (kind + '.dump')
                    verified_download(S3Store(config['s3']), report, encrypted)
                    run_tool([OPENSSL, 'cms', '-decrypt', '-binary', '-inform', 'DER', '-in', str(encrypted),
                              '-recip', str(fixture.cert), '-inkey', str(fixture.key), '-out', str(plain)], timeout=30)
                    if plain.read_bytes()[:5] != b'PGDMP':
                        raise OpsError('actual_custom_archive_required')
                    remote = internal + '/restored-' + kind + '.dump'
                    run_tool(['docker', 'cp', str(plain), container + ':' + remote])
                    # Both copies come from the exact same authenticated,
                    # decrypted pre-upgrade archive. The rollback copy is never
                    # opened by the candidate engine or written by its API.
                    for target in targets:
                        sql('postgres', 'CREATE DATABASE ' + target[kind])
                        run_tool(['docker', 'exec', container, 'pg_restore', '--no-password', '--username=' + user, '--no-owner', '--no-acl',
                                  '--exit-on-error', '--single-transaction', '--dbname=' + target[kind], remote], timeout=60)
                        after = inventory(sql, target[kind])
                        if after != before[kind]:
                            raise OpsError('full_restored_inventory_mismatch')
                    reports.append({'kind': kind, 'ciphertextSha256': report['ciphertextSha256'], 'ciphertextBytes': report['ciphertextBytes'],
                                    'tableCount': len(after['tables']), 'inventorySha256': hashlib.sha256(json.dumps(after, sort_keys=True).encode()).hexdigest()})
            if calls.count('pg_dump') != 2 or calls.count('pg_restore') != 2:
                raise OpsError('actual_postgres_clients_required')
            result = {'contract': CONTRACT, 'passed': True, 'scope': 'owned_full_native_databases_and_local_tls_storage_fixture',
                      'actualCustomDumps': 2, 'actualNewStoreRestores': 2,
                      'actualRollbackStoreRestores': 2 if len(targets) == 2 else 0,
                      'rollbackFromSamePreUpgradeArchives': len(targets) == 2,
                      'fullInventoriesMatched': True, 'iamSchemaNative': True,
                      'serverVersionNum': POSTGRES_VERSION_NUM, 'source': plan['source'], 'reports': reports,
                      'remoteService': 'isolated TLS SigV4 fixture', 'actualOffhostServiceTested': False}
    except Exception as error:
        primary_error = error.code if isinstance(error, OpsError) else 'owned_storage_rehearsal_failed'
    finally:
        failures = []
        if internal_ready:
            try:
                run_tool(['docker', 'exec', container, 'rm', '-rf', '--', internal], timeout=15)
            except Exception:
                failures.append('owned_container_temporary_files')
        if fixture is not None:
            # A partial fixture setup must still remove already-created dumps.
            for attribute in ['dns', 'memory', 'directory']:
                value = vars(fixture).get(attribute)
                if value is not None:
                    try:
                        value.stop() if attribute == 'dns' else value.cleanup()
                    except Exception:
                        failures.append('private_fixture_' + attribute)
        if fixture_class_started:
            thread = vars(OperationsTests).get('thread')
            server = vars(OperationsTests).get('server')
            if thread is not None and thread.is_alive() and server is not None:
                try:
                    server.shutdown()
                    thread.join(timeout=2)
                    if thread.is_alive():
                        raise OpsError('owned_storage_thread_retained')
                except Exception:
                    failures.append('private_storage_thread')
            if server is not None:
                try:
                    server.server_close()
                except Exception:
                    failures.append('private_storage_socket')
            directory = vars(OperationsTests).get('root_context')
            if directory is not None:
                try:
                    directory.cleanup()
                except Exception:
                    failures.append('private_storage_keys')
        if result is None:
            result = {'contract': CONTRACT, 'passed': False}
        result['cleanup'] = {'passed': not failures, 'failedSteps': failures}
        if primary_error:
            result['error'] = primary_error
        result['passed'] = result['passed'] and not primary_error and not failures
    print(json.dumps(result, sort_keys=True))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({'contract': CONTRACT, 'passed': False, 'error': error.code if isinstance(error, OpsError) else 'owned_storage_rehearsal_failed'}))
        raise SystemExit(1)
