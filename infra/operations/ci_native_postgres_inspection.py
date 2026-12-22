#!/usr/bin/env python3
"""Required owned CI proof of the full native archive production CLI."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import uuid

from ops_core import OpsError, atomic_json
from postgres_image import POSTGRES_IMAGE, POSTGRES_VERSION, POSTGRES_VERSION_NUM

CONTRACT = 'accesslobby.native-postgres-production-ci.v1'
PYTHON_IMAGE = 'python:3.12-slim-bookworm'
READER = '/usr/lib/postgresql/17/bin/pg_restore'
LAST_STAGE = 'preflight'


class FixtureFailure(Exception):
    def __init__(self, stage, category, diagnostic=''):
        self.stage, self.category, self.diagnostic = stage, category, diagnostic
        super().__init__(category)


def command(arguments, stage, *, timeout=60, maximum=4 * 1024 ** 2, optional=False):
    global LAST_STAGE
    LAST_STAGE = stage
    try:
        result = subprocess.run(arguments, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        raise FixtureFailure(stage, 'owned_command_timed_out') from None
    if len(result.stdout) > maximum or len(result.stderr) > maximum:
        raise FixtureFailure(stage, 'owned_command_output_limit')
    if result.returncode and not optional:
        # Arguments and stderr are only owned synthetic CI fixture inputs.
        # Native archive bytes and successful TOC output are never diagnostics.
        tail = result.stderr[-2048:].decode('utf-8', errors='replace')
        raise FixtureFailure(stage, 'owned_command_failed', tail)
    return result


def json_command(arguments, stage):
    try:
        return json.loads(command(arguments, stage).stdout)
    except (ValueError, UnicodeError):
        raise FixtureFailure(stage, 'owned_command_json_required') from None


def main(argv=None):
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    args.output = args.output.absolute()
    args.output.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.output.exists() or args.output.is_symlink():
        raise OpsError('new_owned_report_required')
    report = {'contract': CONTRACT, 'passed': False, 'nativeProductionRunnerExercised': False,
              'nativeAdapterSubstituted': False, 'actualExistingProvider': 'NOT_RUN',
              'providerCaptureTrustEstablished': False, 'encryptionVerified': False,
              'archiveDataBlocksValidated': False, 'databaseRestored': False, 'genuineLoginVerified': False,
              'recoverabilityAccepted': False, 'productionReady': False, 'liveChanges': False,
              'cleanup': {'passed': False}}
    created_database, fixture_container, fixture_image, python_tag_created, python_id_created = False, None, None, False, None
    temporary, database, image_tag, existing, fixture_name, suffix = None, None, None, None, None, None
    before_ids = set()
    cleanup_errors = []
    stage = 'preflight'
    try:
        if os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('CI') != 'true':
            raise FixtureFailure(stage, 'github_ci_environment_required')
        if not re.fullmatch(r'[0-9a-f]{64}', args.container) or not shutil.which('docker'):
            raise FixtureFailure(stage, 'exact_ci_postgres_container_required')
        root = Path(__file__).resolve().parents[2]
        source = command(['git', 'rev-parse', 'HEAD'], 'source_identity').stdout.decode().strip()
        if not re.fullmatch(r'[0-9a-f]{40}', source):
            raise FixtureFailure('source_identity', 'source_sha_required')
        report['sourceSha'] = source
        source_files = ['ops_core.py', 'inspect_native_gzip.py', 'inspect_native_postgres.py']
        bindings = {name: hashlib.sha256((root / 'infra/operations' / name).read_bytes()).hexdigest() for name in source_files}
        report['sourceFilesSha256'] = bindings
        fixture_files = ['ci_native_postgres_inspection.py', 'native-postgres-fixture/Dockerfile', 'native-postgres-fixture/run.py']
        report['fixtureSourceFilesSha256'] = {name: hashlib.sha256((root / 'infra/operations' / name).read_bytes()).hexdigest()
                                            for name in fixture_files}
        existing = json_command(['docker', 'inspect', args.container], 'postgres_service_identity')[0]
        if existing['Config']['Image'] != POSTGRES_IMAGE or existing['State']['Running'] is not True:
            raise FixtureFailure('postgres_service_identity', 'owned_pinned_postgres_service_required')
        service_image = json_command(['docker', 'image', 'inspect', existing['Image']], 'postgres_image_identity')[0]
        postgres_digests = [value for value in service_image.get('RepoDigests', []) if re.fullmatch(r'(?:docker.io/library/)?postgres@sha256:[0-9a-f]{64}', value)]
        if service_image.get('Architecture') != 'amd64' or not postgres_digests:
            raise FixtureFailure('postgres_image_identity', 'immutable_amd64_postgres_image_required')
        report['postgresImageId'] = existing['Image']
        report['postgresImageRepoDigest'] = postgres_digests[0]

        def sql(name, statement):
            return command(['docker', 'exec', args.container, 'psql', '--no-psqlrc', '--no-password', '--quiet',
                '--username=accesslobby', '--dbname=' + name, '--tuples-only', '--no-align',
                '--set=ON_ERROR_STOP=1', '--command=' + statement], 'owned_database_sql').stdout.decode().strip()

        if sql('accesslobby', "SELECT current_setting('server_version_num')") != str(POSTGRES_VERSION_NUM):
            raise FixtureFailure('postgres_version', 'actual_pinned_postgres_required')
        report['serverVersionNum'] = POSTGRES_VERSION_NUM
        native = command(['docker', 'exec', args.container, 'sha256sum', READER], 'native_reader_pin').stdout.decode().split()[0]
        if not re.fullmatch(r'[0-9a-f]{64}', native):
            raise FixtureFailure('native_reader_pin', 'actual_native_reader_sha_required')
        report['readerSha256'] = native
        report['readerPinProvenance'] = 'independently_observed_owned_pinned_postgres_service_image_bytes'
        report['producerVersion'] = command(['docker', 'exec', args.container, 'pg_dump', '--version'], 'producer_version').stdout.decode().strip()
        report['readerVersion'] = command(['docker', 'exec', args.container, READER, '--version'], 'reader_version').stdout.decode().strip()
        if not report['producerVersion'].startswith('pg_dump (PostgreSQL) ' + POSTGRES_VERSION) or not report['readerVersion'].startswith('pg_restore (PostgreSQL) ' + POSTGRES_VERSION):
            raise FixtureFailure('native_client_versions', 'matching_actual_native_clients_required')
        suffix = uuid.uuid4().hex
        database, image_tag = 'al_toc_' + suffix, 'accesslobby-native-toc-ci:' + suffix
        if sql('accesslobby', "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='" + database + "')") != 'f':
            raise FixtureFailure('owned_database_selection', 'new_owned_database_required')
        # Mark the already-proven-absent UUID name before the request: a stopped
        # client can lose CREATE's acknowledgement after the server creates it.
        created_database = True
        sql('accesslobby', 'CREATE DATABASE ' + database)
        for index in range(60):
            sql(database, f'CREATE TABLE owned_toc_{index:02d}(id integer PRIMARY KEY,value text); INSERT INTO owned_toc_{index:02d} VALUES(1,\'synthetic-owned-fixture\')')
        archive = command(['docker', 'exec', args.container, 'pg_dump', '--no-password', '--username=accesslobby',
            '--dbname=' + database, '--format=custom', '--compress=0', '--no-owner', '--no-acl'], 'owned_custom_dump').stdout
        if not archive.startswith(b'PGDMP') or not 1024 <= len(archive) <= 4 * 1024 ** 2:
            raise FixtureFailure('owned_custom_dump', 'actual_custom_archive_required')
        temporary = tempfile.TemporaryDirectory(prefix='al-native-toc-ci-')
        private = Path(temporary.name)
        private.chmod(0o700)
        # Only this synthetic archive is mounted. Its enclosing host directory
        # remains0700;0644 permits the capability-dropped container to read the
        # file's mounted inode without exposing the host directory to it.
        archive_path = private / 'owned.dump'
        archive_path.write_bytes(archive)
        archive_path.chmod(0o644)
        report['ownedArchiveSha256'] = hashlib.sha256(archive).hexdigest()
        report['ownedArchiveBytes'] = len(archive)
        before_ids = set(command(['docker', 'image', 'ls', '--no-trunc', '--quiet'], 'existing_image_inventory').stdout.decode().split())
        python_before = command(['docker', 'image', 'inspect', PYTHON_IMAGE], 'python_existing_image', optional=True)
        if python_before.returncode:
            python_tag_created = True
            command(['docker', 'pull', PYTHON_IMAGE], 'python_fixture_image_acquisition', timeout=180)
        python_image = json_command(['docker', 'image', 'inspect', PYTHON_IMAGE], 'python_fixture_image_identity')[0]
        python_digests = [value for value in python_image.get('RepoDigests', []) if re.fullmatch(r'(?:docker.io/library/)?python@sha256:[0-9a-f]{64}', value)]
        if python_image.get('Architecture') != 'amd64' or not python_digests:
            raise FixtureFailure('python_fixture_image_identity', 'immutable_amd64_python_image_required')
        report['pythonImageId'], report['pythonImageRepoDigest'] = python_image['Id'], python_digests[0]
        if python_image['Id'] not in before_ids:
            python_id_created = python_image['Id']
        command(['docker', 'build', '--file', str(root / 'infra/operations/native-postgres-fixture/Dockerfile'),
                 '--build-arg', 'POSTGRES_IMAGE=' + postgres_digests[0], '--build-arg', 'PYTHON_IMAGE=' + python_digests[0],
                 '--label', 'accesslobby.owned-ci-run=' + suffix, '--tag', image_tag, str(root)],
                'native_fixture_image_build', timeout=300)
        fixture_image = json_command(['docker', 'image', 'inspect', image_tag], 'native_fixture_image_identity')[0]['Id']
        report['fixtureImageId'] = fixture_image
        fixture_name = 'al-native-toc-' + suffix
        fixture_container = command(['docker', 'create', '--name', fixture_name, '--label', 'accesslobby.owned-ci-run=' + suffix, '--network=none',
            '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=512m',
            '--cpus=1', '--tmpfs', '/private:rw,noexec,nosuid,nodev,mode=0700,size=64m',
            '--mount', 'type=bind,source=' + str(archive_path) + ',destination=/fixture-inputs/archive.dump,readonly',
            '--entrypoint', '/usr/local/bin/python3.12', image_tag, '-I', '-B', '-c', 'import time; time.sleep(300)'],
            'native_fixture_container_create').stdout.decode().strip()
        if not re.fullmatch(r'[0-9a-f]{64}', fixture_container):
            raise FixtureFailure('native_fixture_container_create', 'exact_owned_container_id_required')
        command(['docker', 'start', fixture_container], 'native_fixture_container_start')
        isolation = json_command(['docker', 'inspect', fixture_container], 'native_fixture_isolation')[0]
        if isolation['HostConfig']['NetworkMode'] != 'none' or isolation['HostConfig']['ReadonlyRootfs'] is not True:
            raise FixtureFailure('native_fixture_isolation', 'offline_readonly_container_required')
        mounts = [mount for mount in isolation.get('Mounts', []) if mount.get('Type') == 'bind']
        if (len(mounts) != 1 or mounts[0].get('Source') != str(archive_path)
                or mounts[0].get('Destination') != '/fixture-inputs/archive.dump' or mounts[0].get('RW') is not False):
            raise FixtureFailure('native_fixture_isolation', 'exact_readonly_owned_archive_mount_required')
        report['isolation'] = {'networkMode': 'none', 'readonlyRootfs': True, 'capabilitiesDropped': 'ALL',
                               'privateTmpfs': True, 'memoryBytes': 512 * 1024 ** 2, 'cpus': 1,
                               'singleSyntheticArchiveBindObserved': True, 'archiveMountReadOnlyObserved': True,
                               'archiveMountSourceMatchedOwnedInput': True,
                               'archiveMountDestination': '/fixture-inputs/archive.dump'}
        result = command(['docker', 'exec', fixture_container, '/usr/local/bin/python3.12', '-I', '-B', '/fixture/run.py',
            '--archive', '/fixture-inputs/archive.dump', '--archive-sha256', report['ownedArchiveSha256'],
            '--reader-sha256', native, '--bindings', '/fixture-inputs/bindings.json'], 'full_production_native_runner', timeout=180,
            optional=True)
        try:
            native_report = json.loads(result.stdout)
        except (ValueError, UnicodeError):
            raise FixtureFailure('full_production_native_runner', 'native_fixture_json_required', result.stderr[-2048:].decode(errors='replace')) from None
        report['fixture'] = native_report
        if (result.returncode or native_report.get('passed') is not True or native_report.get('nativeProductionRunnerExercised') is not True
                or native_report.get('sourceFilesSha256') != bindings
                or native_report.get('fixtureRunnerSha256') != report['fixtureSourceFilesSha256']['native-postgres-fixture/run.py']):
            raise FixtureFailure('full_production_native_runner', 'actual_native_fixture_failed', json.dumps(native_report)[:2048])
        report['nativeProductionRunnerExercised'] = True
        report['passed'] = True
    except FixtureFailure as error:
        report.update(failureStage=error.stage, failure=error.category, syntheticFixtureDiagnosticTail=error.diagnostic)
    except Exception:
        report.update(failureStage=LAST_STAGE, failure='native_fixture_unavailable')
    finally:
        if fixture_name is not None:
            try:
                present = command(['docker', 'inspect', fixture_name], 'cleanup_owned_container_lookup', optional=True)
                if present.returncode == 0:
                    owned = json.loads(present.stdout)[0]
                    if owned['Config'].get('Labels', {}).get('accesslobby.owned-ci-run') != suffix:
                        raise FixtureFailure('cleanup_owned_container', 'owned_container_label_mismatch')
                    command(['docker', 'rm', '--force', '--volumes', fixture_name], 'cleanup_owned_container')
                if command(['docker', 'inspect', fixture_name], 'verify_owned_container_absent', optional=True).returncode == 0:
                    raise FixtureFailure('cleanup_owned_container', 'owned_container_still_exists')
            except Exception:
                cleanup_errors.append('owned_container_cleanup_failed')
        if image_tag is not None:
            try:
                present = command(['docker', 'image', 'inspect', image_tag], 'cleanup_owned_image_lookup', optional=True)
                if present.returncode == 0:
                    owned = json.loads(present.stdout)[0]
                    if owned['Config'].get('Labels', {}).get('accesslobby.owned-ci-run') != suffix:
                        raise FixtureFailure('cleanup_owned_image', 'owned_image_label_mismatch')
                    command(['docker', 'image', 'rm', image_tag], 'cleanup_owned_image')
                if fixture_image is not None and command(['docker', 'image', 'inspect', fixture_image], 'verify_owned_image_absent', optional=True).returncode == 0:
                    raise FixtureFailure('cleanup_owned_image', 'owned_image_still_exists')
            except Exception:
                cleanup_errors.append('owned_image_cleanup_failed')
        if python_tag_created:
            try:
                present = command(['docker', 'image', 'inspect', PYTHON_IMAGE], 'cleanup_new_python_image_lookup', optional=True)
                if present.returncode == 0:
                    found = json.loads(present.stdout)[0]['Id']
                    if found not in before_ids:
                        python_id_created = found
                    command(['docker', 'image', 'rm', PYTHON_IMAGE], 'cleanup_new_python_image_reference')
                if python_id_created and command(['docker', 'image', 'inspect', python_id_created], 'verify_new_python_image_absent', optional=True).returncode == 0:
                    raise FixtureFailure('cleanup_new_python_image_reference', 'new_python_image_still_exists')
            except Exception:
                cleanup_errors.append('new_python_image_cleanup_failed')
        if created_database:
            try:
                sql('accesslobby', 'DROP DATABASE IF EXISTS ' + database + ' WITH (FORCE)')
                if sql('accesslobby', "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='" + database + "')") != 'f':
                    raise FixtureFailure('cleanup_owned_database', 'owned_database_still_exists')
            except Exception:
                cleanup_errors.append('owned_database_cleanup_failed')
        private_absent = temporary is None
        if temporary is not None:
            path = Path(temporary.name)
            try:
                temporary.cleanup()
                private_absent = not path.exists()
                if not private_absent:
                    raise OSError
            except Exception:
                cleanup_errors.append('owned_private_input_cleanup_failed')
        report['cleanup'] = {'passed': not cleanup_errors, 'errors': cleanup_errors,
            'ownedDatabaseRemoved': not created_database or 'owned_database_cleanup_failed' not in cleanup_errors,
            'ownedContainerRemoved': fixture_container is None or 'owned_container_cleanup_failed' not in cleanup_errors,
            'ownedImageRemoved': image_tag is None or 'owned_image_cleanup_failed' not in cleanup_errors,
            'newPythonImageReferenceRemoved': not python_tag_created or 'new_python_image_cleanup_failed' not in cleanup_errors,
            'privateInputsAbsent': private_absent, 'existingServiceRemoved': False, 'existingDatabaseTablesChanged': False}
        report['passed'] = report['passed'] and report['cleanup']['passed']
        atomic_json(args.output, report)
    print(json.dumps({'contract': CONTRACT, 'passed': report['passed'],
                      'nativeProductionRunnerExercised': report['nativeProductionRunnerExercised'],
                      'cleanupPassed': report['cleanup']['passed'], 'productionReady': False}, sort_keys=True))
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
