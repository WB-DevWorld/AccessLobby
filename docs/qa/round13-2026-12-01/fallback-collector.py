#!/usr/bin/env python3
"""Read eight fixed main-run artifacts; never scan, install, deploy or mutate GitHub."""
import base64
import hashlib
import importlib
import io
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile

REPOSITORY = 'WB-DevWorld/AccessLobby'
BRANCH = 'refs/heads/evidence/round13-artifact-read-20261201'
HEAD = '2795be81c28a62c8c39436eedbf24271e3d93a3e'
TREE = '66ca1d620444fd6dfff90902dac381110f4c3471'
READERS_COMMIT = 'd49f3ea2f7befc134bd39c7c723ce3e3d3411fb1'
READERS_PATH = 'docs/qa/round13-2026-12-01/readers/'
READER_NAMES = ('image-audit.py', 'iam-publication.py',
                'native-recovery-console.py', 'wordpress-package.py')
KINDS = {'localAudit', 'publishedAudit', 'iamInputs', 'iamBuild',
         'iamPublication', 'nativeRecovery', 'privateConsole', 'wordpress'}
APP_ROLES = {'api', 'web', 'iam-gateway', 'reference-consumer'}
MAX_ARCHIVE_BYTES = 32 * 1024 * 1024
MAX_UNPACKED_BYTES = 128 * 1024 * 1024
sha = lambda data: hashlib.sha256(data).hexdigest()

def need(ok, reason):
    if not ok:
        raise ValueError(reason)

def unique(pairs):
    value = {}
    for key, item in pairs:
        need(key not in value, 'duplicate_json_key')
        value[key] = item
    return value

def parse(data):
    return json.loads(data, object_pairs_hook=unique,
        parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite_json')))

def git(root, *args):
    return subprocess.check_output(
        ['/usr/bin/git', '-c', 'core.fsmonitor=false', '-C', str(root), *args],
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8',
             'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
             'GIT_TERMINAL_PROMPT': '0'},
        stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)

def pick(value, keys):
    return {key: value[key] for key in keys if key in value}

def run_projection(run):
    value = pick(run, ('id', 'name', 'path', 'event', 'head_branch', 'head_sha',
        'status', 'conclusion', 'run_attempt', 'run_started_at', 'created_at',
        'updated_at', 'html_url'))
    for key in ('repository', 'head_repository'):
        value[key] = pick(run[key], ('id', 'full_name'))
    return value

def job_projection(job):
    return pick(job, ('id', 'name', 'run_id', 'run_attempt', 'head_sha',
        'head_branch', 'workflow_name', 'status', 'conclusion',
        'started_at', 'completed_at', 'html_url'))

def artifact_projection(item):
    value = pick(item, ('id', 'name', 'size_in_bytes', 'digest', 'expired',
        'created_at', 'updated_at', 'expires_at'))
    value['workflow_run'] = pick(item['workflow_run'], ('id', 'head_sha',
        'head_branch', 'repository_id', 'head_repository_id'))
    return value

def write_private(path, raw):
    with path.open('xb') as stream:
        stream.write(raw)
    path.chmod(0o600)

def execute_reader(path, args, pub, label):
    env = dict(os.environ)
    env.pop('GITHUB_TOKEN', None)
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    result = subprocess.run([sys.executable, str(path), *map(str, args)],
        env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, timeout=120)
    if result.returncode:
        diagnostic = {'reader': label, 'exitCode': result.returncode,
            'stdoutBytes': len(result.stdout), 'stdoutSha256': sha(result.stdout),
            'stderrBytes': len(result.stderr), 'stderrSha256': sha(result.stderr)}
        try:
            refused = pub.scanner.parse_json(result.stdout)
            reason = refused.get('reason')
            if isinstance(reason, str) and re.fullmatch(r'[A-Za-z0-9_. :/-]{1,200}', reason):
                diagnostic['reason'] = reason
        except Exception:
            pass
        print('ROUND13_READER_REFUSAL:' + json.dumps(diagnostic, separators=(',', ':')))
        raise ValueError('offline_reader_failed')
    value = pub.scanner.parse_json(result.stdout)
    need(type(value) is dict, 'reader_result_invalid')
    return value

def collect(checkout, config_path):
    need(os.environ.get('GITHUB_REPOSITORY') == REPOSITORY
         and os.environ.get('GITHUB_EVENT_NAME') == 'push'
         and os.environ.get('GITHUB_REF') == BRANCH, 'runner_context_invalid')
    cfg = parse(Path(config_path).read_bytes())
    main = cfg['main']
    need(type(main) is str and re.fullmatch(r'[0-9a-f]{40}', main)
         and main == os.environ.get('MAIN_SHA')
         and cfg['expectedTree'] == TREE, 'main_pin_invalid')
    root = Path(checkout).resolve(strict=True)
    need(git(root, 'rev-parse', 'HEAD').decode().strip() == main
         and git(root, 'rev-parse', 'HEAD^{tree}').decode().strip() == TREE
         and git(root, 'rev-parse', HEAD + '^{tree}').decode().strip() == TREE
         and not git(root, 'status', '--porcelain', '--untracked-files=normal').strip(),
         'main_checkout_not_exact_and_clean')
    scripts = root / 'infra/scripts'
    for relative in ('published_container_image_audit.py',
                     'container_image_audit.py', 'iam_archive_runtime.py'):
        path = scripts / relative
        need(path.is_file() and not path.is_symlink()
             and path.read_bytes() == git(root, 'show', main + ':infra/scripts/' + relative),
             'source_helper_mismatch')
    sys.path.insert(0, str(scripts))
    pub = importlib.import_module('published_container_image_audit')
    need(Path(pub.__file__).resolve() == scripts / 'published_container_image_audit.py',
         'source_helper_import_mismatch')
    need(pub.MAX_ARCHIVE == 65536, 'manifest_transport_limit_changed')
    token = os.environ['GITHUB_TOKEN']

    # The source helper retains its original manifest-only 64KiB boundary.
    # This separate fixed-ID transport is used only for larger declared artifacts.
    # It reuses the same authenticated request, URL checks, no-proxy opener,
    # redirect budget and separate unauthenticated storage requests.
    class FixedArtifactGitHub(pub.GitHub):
        def fixed_archive(self, artifact_id, metadata):
            expected = metadata['size_in_bytes']
            need(type(expected) is int and 0 < expected <= MAX_ARCHIVE_BYTES,
                 'fixed_archive_size_invalid')
            if expected <= pub.MAX_ARCHIVE:
                data = super().archive(artifact_id)
            else:
                try:
                    response = self.opener.open(self._request(
                        pub.API_PREFIX + 'artifacts/' + str(pub.positive(artifact_id)) + '/zip'),
                        timeout=self.timeout())
                    response.close()
                    raise ValueError('artifact_redirect_required')
                except urllib.error.HTTPError as error:
                    try:
                        need(error.code == 302, 'artifact_download_failed')
                        location = error.headers.get('Location', '')
                    finally:
                        error.close()
                except (OSError, urllib.error.URLError):
                    raise ValueError('artifact_download_failed') from None
                data = None
                for _ in range(3):
                    request = urllib.request.Request(pub.storage_url(location),
                        headers={'User-Agent': 'accesslobby-fixed-artifact-read'})
                    try:
                        with self.opener.open(request, timeout=self.timeout()) as response:
                            need(response.status == 200, 'artifact_download_failed')
                            data = response.read(expected + 1)
                        break
                    except urllib.error.HTTPError as error:
                        try:
                            need(error.code in {301, 302, 303, 307, 308},
                                 'artifact_download_failed')
                            location = error.headers.get('Location', '')
                        finally:
                            error.close()
                    except (OSError, urllib.error.URLError):
                        raise ValueError('artifact_download_failed') from None
                need(data is not None, 'artifact_redirect_budget_exceeded')
            need(len(data) == expected and 'sha256:' + sha(data) == metadata['digest'],
                 'fixed_archive_bytes_or_sha_mismatch')
            return data

    api = FixedArtifactGitHub(token)
    api.deadline = time.monotonic() + 600
    runs, attempts, jobs, run_proofs = {}, {}, {}, {}
    definitions = {
        'ci': ('CI', '.github/workflows/ci.yml', 'push'),
        'wordpress': ('WordPress connector', '.github/workflows/wordpress.yml', 'push'),
        'iamPublisher': ('Publish immutable IAM image', '.github/workflows/publish-iam.yml', 'workflow_run'),
        'appPublisher': ('Publish immutable images', '.github/workflows/publish.yml', 'workflow_run'),
    }

    def load_run(key, pin, definition):
        run_id, attempt = pub.positive(pin['runId']), pub.positive(pin['attempt'])
        name, path, event = definition
        run = api.json(pub.API_PREFIX + f'runs/{run_id}')
        actual = api.json(pub.API_PREFIX + f'runs/{run_id}/attempts/{attempt}')
        proof = pub.run_metadata(run, name=name, path=path, event=event,
                                 source=main, attempt=attempt)
        need(pub.run_metadata(actual, name=name, path=path, event=event,
                             source=main, attempt=attempt) == proof,
             'run_attempt_identity_mismatch')
        listing = api.json(pub.API_PREFIX +
            f'runs/{run_id}/attempts/{attempt}/jobs?per_page=100&page=1')
        need(type(listing['total_count']) is int
             and 0 < listing['total_count'] <= 100
             and type(listing['jobs']) is list
             and len(listing['jobs']) == listing['total_count'],
             'job_listing_invalid')
        for job in listing['jobs']:
            need(job['run_id'] == run_id and job['head_sha'] == main
                 and job['head_branch'] == 'main' and job['workflow_name'] == name
                 and job['status'] == 'completed' and job['conclusion'] == 'success',
                 'main_job_not_successful')
            pub.positive(job['id'])
            if 'run_attempt' in job:
                need(job['run_attempt'] == attempt, 'job_attempt_mismatch')
        runs[key], attempts[key], jobs[key], run_proofs[key] = run, actual, listing, proof

    for key, definition in definitions.items():
        load_run(key, cfg[key], definition)

    def selected_job(key, name):
        matches = [job for job in jobs[key]['jobs'] if job['name'] == name]
        need(len(matches) == 1, 'required_job_ambiguous')
        job = matches[0]
        need(pub.jobs(api, cfg[key]['runId'], cfg[key]['attempt'], name,
                      main, definitions[key][0]) == job['id'], 'job_binding_mismatch')
        return job

    chosen = {
        'localAudit': ('ci', selected_job('ci', 'verify'), 'accesslobby-container-image-audit'),
        'publishedAudit': ('appPublisher', selected_job('appPublisher', 'published-image-audit'),
                           'accesslobby-published-container-image-audit'),
        'iamInputs': ('iamPublisher', selected_job('iamPublisher', 'iam-image'),
                      'accesslobby-iam-inputs-iam-image'),
        'iamBuild': ('iamPublisher', selected_job('iamPublisher', 'iam-image'),
                     'accesslobby-iam-source-build-publication-' + str(cfg['iamPublisher']['attempt'])),
        'iamPublication': ('iamPublisher', selected_job('iamPublisher', 'iam-image'),
                           'accesslobby-iam-publication-' + str(cfg['iamPublisher']['attempt'])),
        'nativeRecovery': ('ci', selected_job('ci', 'iam-smoke'), 'accesslobby-iam-database-recovery'),
        'privateConsole': ('ci', selected_job('ci', 'private-iam-console'), 'accesslobby-private-iam-console'),
        'wordpress': ('wordpress', selected_job('wordpress', 'PHP 8.4 protocol and package'),
                      'accesslobby-wordpress-pilot-php-8.4'),
    }
    images_job = selected_job('appPublisher', 'images')
    need(type(cfg['artifacts']) is dict and set(cfg['artifacts']) == KINDS
         and len({pub.positive(value) for value in cfg['artifacts'].values()}) == 8,
         'eight_fixed_artifact_ids_required')
    need(type(cfg['appDigests']) is dict and set(cfg['appDigests']) == APP_ROLES,
         'four_independent_app_outputs_required')
    for digest in cfg['appDigests'].values():
        pub.digest(digest)

    artifact_lists = {}
    work = Path(tempfile.mkdtemp(prefix='round13-artifact-read-', dir=os.environ['RUNNER_TEMP']))
    paths, members, metadata, records = {}, {}, {}, []
    readers, reader_identities = {}, {}
    for name in READER_NAMES:
        relative = READERS_PATH + name
        raw = git(root, 'show', READERS_COMMIT + ':' + relative)
        blob = git(root, 'rev-parse', READERS_COMMIT + ':' + relative).decode().strip()
        need(re.fullmatch(r'[0-9a-f]{40}', blob), 'reader_blob_invalid')
        path = work / name
        write_private(path, raw)
        readers[name] = path
        reader_identities[name] = {'commit': READERS_COMMIT, 'gitBlobSha1': blob, 'sha256': sha(raw)}

    for role in sorted(KINDS):
        key, job, expected_name = chosen[role]
        run_id, attempt = cfg[key]['runId'], cfg[key]['attempt']
        artifact_id = cfg['artifacts'][role]
        item = api.json(pub.API_PREFIX + f'artifacts/{artifact_id}')
        need(item['id'] == artifact_id and item['expired'] is False
             and item['name'] == expected_name, 'fixed_artifact_metadata_mismatch')
        pub.positive(item['id'])
        bound = item['workflow_run']
        repo_id = runs[key]['repository']['id']
        need(bound['id'] == run_id and bound['head_sha'] == main
             and bound['head_branch'] == 'main'
             and bound['repository_id'] == bound['head_repository_id'] == repo_id,
             'artifact_main_repository_run_mismatch')
        if key not in artifact_lists:
            listing = api.json(pub.API_PREFIX + f'runs/{run_id}/artifacts?per_page=100&page=1')
            need(type(listing['total_count']) is int and 0 < listing['total_count'] <= 100
                 and len(listing['artifacts']) == listing['total_count'], 'artifact_listing_invalid')
            artifact_lists[key] = listing['artifacts']
        matches = [entry for entry in artifact_lists[key] if entry['name'] == expected_name]
        need(len(matches) == 1 and matches[0]['id'] == artifact_id
             and matches[0]['digest'] == item['digest']
             and matches[0]['size_in_bytes'] == item['size_in_bytes'], 'artifact_not_unique_in_run')
        created = pub.scanner.timestamp(item['created_at'])
        need(pub.scanner.timestamp(attempts[key]['run_started_at']) <= created
             <= pub.scanner.timestamp(attempts[key]['updated_at'])
             and pub.scanner.timestamp(job['started_at']) <= created
             <= pub.scanner.timestamp(job['completed_at']), 'artifact_attempt_or_job_time_mismatch')
        raw = api.fixed_archive(artifact_id, item)
        path = work / (role + '.zip')
        write_private(path, raw)
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entries = archive.infolist()
            need(0 < len(entries) <= 21 and len({entry.filename for entry in entries}) == len(entries)
                 and sum(entry.file_size for entry in entries) <= MAX_UNPACKED_BYTES,
                 'artifact_layout_or_budget_invalid')
            out, hashes = {}, {}
            for entry in entries:
                relative = PurePosixPath(entry.filename)
                need(not entry.is_dir() and not entry.flag_bits & 1
                     and not relative.is_absolute() and '..' not in relative.parts
                     and len(relative.parts) == 1 and '\\' not in entry.filename
                     and stat.S_IFMT(entry.external_attr >> 16) in {0, stat.S_IFREG}
                     and entry.compress_type in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                     and entry.file_size <= 64 * 1024 * 1024, 'artifact_member_invalid')
                data = archive.read(entry)
                out[entry.filename] = data
                hashes[entry.filename] = sha(data)
        expected_members = {
            'localAudit': {'report.json'}, 'publishedAudit': {'report.json'},
            'iamInputs': {'accesslobby-iam-source-input-manifest.json'},
            'iamPublication': {'iam-publication.json'},
            'nativeRecovery': {'report.json', 'baseline.json'}, 'privateConsole': {'report.json'},
        }
        if role in expected_members:
            need(set(out) == expected_members[role], 'fixed_artifact_member_set_mismatch')
        elif role == 'iamBuild':
            need(len(out) == 21 and 'provenance.json' in out and 'source-build.properties' in out,
                 'build_artifact_member_set_mismatch')
        else:
            packages = [name for name in out if name.endswith('.zip')]
            need(len(packages) == 1 and set(out) == {packages[0], packages[0] + '.sha256'},
                 'wordpress_artifact_member_set_mismatch')
        metadata[role], paths[role], members[role] = item, path, out
        records.append({'role': role, 'artifactId': artifact_id, 'name': item['name'],
            'runId': run_id, 'attempt': attempt, 'jobId': job['id'], 'source': main,
            'repositoryId': repo_id, 'archiveBytes': len(raw), 'archiveSha256': sha(raw),
            'apiDigestMatched': True, 'exactDeclaredSizeMatched': True,
            'attemptAndJobTimeMatched': True, 'memberSha256': hashes,
            'apiMetadata': artifact_projection(item)})

    payloads = {}
    def payload(name, role, member, properties=False):
        data = members[role][member]
        text = data.decode('utf-8')
        if properties:
            value = {}
            for line in text.splitlines():
                if not line or line.startswith(('#', '!')):
                    continue
                key, item = line.split('=', 1)
                need(key not in value, 'duplicate_build_property')
                value[key] = item
        else:
            value = pub.scanner.parse_json(data)
        payloads[name] = {'artifactRole': role, 'member': member,
            'sha256': sha(data), 'text': text, 'json': value}
        path = work / (name + ('.properties' if properties else '.json'))
        write_private(path, data)
        return path, value

    local_path, local = payload('localAudit', 'localAudit', 'report.json')
    published_path, published = payload('publishedAudit', 'publishedAudit', 'report.json')
    payload('nativeRecovery', 'nativeRecovery', 'report.json')
    payload('baseline', 'nativeRecovery', 'baseline.json')
    payload('privateConsole', 'privateConsole', 'report.json')
    payload('iamInputs', 'iamInputs', 'accesslobby-iam-source-input-manifest.json')
    _, iam_manifest = payload('iamPublication', 'iamPublication', 'iam-publication.json')
    payload('iamBuildProvenance', 'iamBuild', 'provenance.json')
    payload('iamBuildProperties', 'iamBuild', 'source-build.properties', properties=True)

    local_read = execute_reader(readers['image-audit.py'],
        [main, local_path, 'local', root], pub, 'image-audit-local')
    published_read = execute_reader(readers['image-audit.py'],
        [main, published_path, 'published', root], pub, 'image-audit-published')
    need(local_read['passed'] is True and published_read['passed'] is True, 'image_reader_failed')

    theme_pin = iam_manifest['upstream']
    load_run('theme', {'runId': theme_pin['runId'], 'attempt': theme_pin['attempt']},
             ('Keycloak theme', '.github/workflows/keycloak-theme.yml', 'push'))
    source_count = sum(len(jobs[key]['jobs']) for key in ('ci', 'wordpress', 'theme'))
    need(type(cfg['expectedSourceJobCount']) is int
         and cfg['expectedSourceJobCount'] == source_count, 'source_job_count_mismatch')
    need(len(jobs['iamPublisher']['jobs']) == 1 and len(jobs['appPublisher']['jobs']) == 2,
         'three_publisher_jobs_required')

    iam_request = {'source': main, 'sourceCheckout': str(root),
        'provenance': {'publisher': runs['iamPublisher'],
            'publisherAttempt': attempts['iamPublisher'], 'jobs': jobs['iamPublisher'],
            'upstreamTheme': attempts['theme']},
        'archives': [{'kind': kind, 'path': str(paths[role]), 'metadata': metadata[role]}
            for kind, role in [('inputs', 'iamInputs'), ('build', 'iamBuild'),
                               ('publication', 'iamPublication')]]}
    iam_request_path = work / 'iam-reader-request.json'
    write_private(iam_request_path, json.dumps(iam_request, ensure_ascii=True).encode())
    iam_read = execute_reader(readers['iam-publication.py'], [iam_request_path], pub, 'iam-publication')
    native_request = {'runId': cfg['ci']['runId'],
        'recovery': {'path': str(paths['nativeRecovery']), 'metadata': metadata['nativeRecovery']},
        'console': {'path': str(paths['privateConsole']), 'metadata': metadata['privateConsole']}}
    native_request_path = work / 'native-reader-request.json'
    write_private(native_request_path, json.dumps(native_request, ensure_ascii=True).encode())
    native_read = execute_reader(readers['native-recovery-console.py'],
        ['--repository', root, '--source', main, '--manifest', native_request_path], pub, 'native-recovery-console')
    wp_metadata_path = work / 'wordpress-metadata.json'
    write_private(wp_metadata_path, json.dumps(metadata['wordpress'], ensure_ascii=True).encode())
    wordpress_read = execute_reader(readers['wordpress-package.py'],
        [main, paths['wordpress'], wp_metadata_path, root], pub, 'wordpress-package')
    need(iam_read['passed'] is True and iam_read['actualThreeArchivesHashRead'] is True
         and native_read['passed'] is True and native_read['archivesIndependentlyVerified'] is True
         and native_read['calibrationOnly'] is False
         and wordpress_read['sourceFileBytesMatched'] is True
         and wordpress_read['sourceFileCount'] == 50
         and wordpress_read['installed'] is False, 'component_reader_result_invalid')

    mappings = {item['role']: item for item in published_read['images']}
    need(set(mappings) == APP_ROLES | {'iam'}, 'published_roles_invalid')
    for role in APP_ROLES:
        need(mappings[role]['publishedReference'] ==
             pub.REPOSITORIES[role] + '@' + cfg['appDigests'][role],
             'published_reference_differs_from_independent_app_output')
    need(mappings['iam']['publishedReference'] ==
         iam_manifest['image']['repository'] + '@' + iam_manifest['image']['digest'],
         'published_iam_reference_differs_from_separate_manifest')
    linkage = published['publication']
    need(linkage['repository'] == REPOSITORY and linkage['sourceSha'] == main,
         'published_provenance_source_mismatch')
    for field, key in [('upstreamCI', 'ci'), ('appPublisher', 'appPublisher'),
                       ('iamPublisher', 'iamPublisher')]:
        need(all(linkage[field][name] == run_proofs[key][name]
                 for name in ('runId', 'attempt', 'sourceSha')), 'published_run_linkage_mismatch')
    need(linkage['appPublisher']['imagesJobId'] == images_job['id'], 'app_images_job_linkage_mismatch')
    iam_link = linkage['iamPublisher']
    need(iam_link['jobId'] == chosen['iamPublication'][1]['id']
         and iam_link['upstreamThemeRunId'] == theme_pin['runId']
         and iam_link['upstreamThemeAttempt'] == theme_pin['attempt']
         and iam_link['artifactId'] == cfg['artifacts']['iamPublication']
         and iam_link['artifactArchiveDigest'] == metadata['iamPublication']['digest']
         and iam_link['manifestSha256'] == payloads['iamPublication']['sha256']
         and iam_link['rootSeparatePublisherReviewRequired'] is True
         and iam_link['liveIamSelected'] is False, 'separate_iam_publisher_linkage_mismatch')

    alpine = {}
    for mode, report in [('local', local), ('published', published)]:
        by_role = {image['role']: image for image in report['images']}
        controls = {}
        for role in sorted(APP_ROLES):
            image = by_role[role]
            need(image['os']['family'] == 'alpine', 'expected_alpine_role_missing')
            packages = [package for result in image['results']
                if result['class'] == 'os-pkgs' and result['type'] == 'alpine'
                for package in result['packages']]
            controls[role] = {}
            for name in ('libcrypto3', 'libssl3'):
                found = [package for package in packages if package['name'] == name]
                need(len(found) == 1 and found[0]['version'] == '3.5.9-r2',
                     'four_alpine_images_not_on_r2')
                controls[role][name] = found[0]['version']
        alpine[mode] = controls
    need(not git(root, 'status', '--porcelain', '--untracked-files=normal').strip(),
         'candidate_worktree_changed')
    packet = {
        'contract': 'accesslobby.round13.fixed-main-artifact-read-packet.v1',
        'passed': True, 'source': main, 'qualifiedHead': HEAD, 'sourceTree': TREE,
        'verifierCommit': os.environ['GITHUB_SHA'],
        'verifierRunId': pub.env_number(os.environ, 'GITHUB_RUN_ID'),
        'verifierAttempt': pub.env_number(os.environ, 'GITHUB_RUN_ATTEMPT'),
        'readerCommit': READERS_COMMIT, 'readerIdentities': reader_identities,
        'fixedArtifactCount': 8, 'artifactRecords': records,
        'readerResults': {'images': {'local': local_read, 'published': published_read},
            'iamPublication': iam_read, 'nativeRecoveryConsole': native_read,
            'wordpressPackage': wordpress_read},
        'rawPayloads': payloads,
        'apiMetadata': {key: {'run': run_projection(runs[key]),
            'attempt': run_projection(attempts[key]),
            'jobs': {'total_count': jobs[key]['total_count'],
                     'jobs': [job_projection(job) for job in jobs[key]['jobs']]}}
            for key in runs},
        'independentAppPublisherOutputs': cfg['appDigests'],
        'selectedSourceJobsPassed': source_count, 'publisherJobsPassed': 3,
        'alpineOpenSslR2': alpine, 'candidateWorktreeClean': True,
        'networkScope': 'GitHub Git checkout/read API and bounded artifact storage redirects only',
        'manifestArchiveLimitUnchanged': pub.MAX_ARCHIVE == 65536,
        'largerFixedArchiveLimitBytes': MAX_ARCHIVE_BYTES,
        'performsScanning': False, 'performsInstalls': False, 'performsDockerExecution': False,
        'compiledApiLocallyRebuilt': False, 'applicationReleaseSelected': False,
        'hostAcceptance': False, 'liveChanges': False, 'productionReady': False}
    raw_packet = json.dumps(packet, ensure_ascii=True, allow_nan=False,
                            sort_keys=True, separators=(',', ':')).encode('ascii')
    need(len(raw_packet) <= 1024 * 1024 and token.encode() not in raw_packet,
         'packet_budget_or_secret_boundary_invalid')
    encoded = base64.b64encode(raw_packet).decode('ascii')
    chunks = [encoded[pos:pos+3600] for pos in range(0, len(encoded), 3600)]
    digest = sha(raw_packet)
    print(f'ROUND13_PACKET_META:{digest}:{len(raw_packet)}:{len(chunks)}')
    for index, chunk in enumerate(chunks, 1):
        line = f'ROUND13_PACKET_CHUNK:{index}:{len(chunks)}:{chunk}'
        need(len(line) <= 4000, 'packet_chunk_too_large')
        print(line)
    print(f'ROUND13_PACKET_COMPLETE:{digest}:{len(raw_packet)}:{len(chunks)}')

if __name__ == '__main__':
    try:
        need(len(sys.argv) == 3, 'expected_checkout_and_config')
        collect(sys.argv[1], sys.argv[2])
    except Exception as error:
        reason = str(error) if type(error).__name__ in {'ValueError', 'Refusal', 'RuntimeFenceRefusal'} else type(error).__name__
        if not re.fullmatch(r'[A-Za-z0-9_. :/-]{1,200}', reason):
            reason = type(error).__name__
        print('ROUND13_COLLECTOR_REFUSAL:' +
              json.dumps({'passed': False, 'reason': reason}, separators=(',', ':')))
        raise SystemExit(1)
