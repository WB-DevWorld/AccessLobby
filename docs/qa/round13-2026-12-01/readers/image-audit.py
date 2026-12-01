#!/usr/bin/env python3
"""Finite offline read of full five-image audit evidence; never scans or deploys.

CLI: sourceSHA reportPath local|published sourceCheckout
The selected source's own parser, UTC parser and IAM runtime-fence validator are
used only after their on-disk bytes match the corresponding exact Git objects.
"""
from __future__ import annotations

from datetime import timedelta
import hashlib
import importlib
import json
from pathlib import Path
import re
import subprocess
import sys

ROLES = {'api', 'web', 'iam', 'iam-gateway', 'reference-consumer'}
INPUTS = {
    'apps/api/Dockerfile', 'apps/api/package.json',
    'apps/web/Dockerfile', 'apps/web/package.json',
    'examples/reference-consumer/Dockerfile', 'examples/reference-consumer/package.json',
    'infra/iam-gateway/Dockerfile', 'infra/keycloak/Dockerfile',
    'infra/keycloak/runtime/RuntimeFence.java', 'infra/keycloak/runtime/packages.lock.json',
    'infra/keycloak/runtime/runtime-inputs.json', 'infra/keycloak/source-build/BuildSource.java',
    'infra/keycloak/source-build/pins.json', 'infra/scripts/container_image_audit.py',
    'infra/scripts/iam_archive_runtime.py', 'pnpm-lock.yaml',
}
SHA = re.compile(r'[0-9a-f]{64}\Z')
DIGEST = re.compile(r'sha256:[0-9a-f]{64}\Z')


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def git_bytes(checkout, source, path):
    return subprocess.check_output(
        ['/usr/bin/git', '-c', 'core.fsmonitor=false', '-C', str(checkout),
         'show', source + ':' + path],
        env={'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8',
             'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null',
             'GIT_TERMINAL_PROMPT': '0'}, stderr=subprocess.DEVNULL, timeout=30)


def verify(source, report_path, mode, source_checkout):
    need(type(source) is str and re.fullmatch(r'[0-9a-f]{40}', source), 'source_invalid')
    need(mode in {'local', 'published'}, 'mode_invalid')
    published = mode == 'published'
    checkout = Path(source_checkout).resolve(strict=True)
    scripts = checkout / 'infra/scripts'
    for helper in ('container_image_audit.py', 'iam_archive_runtime.py'):
        actual = scripts / helper
        need(actual.is_file() and not actual.is_symlink(), 'helper_file_invalid')
        need(actual.read_bytes() == git_bytes(checkout, source, 'infra/scripts/' + helper),
             'helper_source_mismatch')
    sys.path.insert(0, str(scripts))
    scanner = importlib.import_module('container_image_audit')
    iam = importlib.import_module('iam_archive_runtime')
    need(Path(scanner.__file__).resolve() == (scripts / 'container_image_audit.py').resolve()
         and Path(iam.__file__).resolve() == (scripts / 'iam_archive_runtime.py').resolve(),
         'helper_import_mismatch')
    path = Path(report_path)
    need(path.is_file() and not path.is_symlink(), 'report_file_invalid')
    raw = path.read_bytes()
    report = scanner.parse_json(raw)
    need(type(report) is dict, 'report_invalid')
    contract = ('accesslobby.published-container-image-audit.v1' if published
                else 'accesslobby.container-image-audit.v1')
    need(report['contract'] == contract and report['sourceCommit'] == source,
         'full_contract_or_source_mismatch')
    need(report['passed'] is True and report['vulnerabilityCoverageComplete'] is True
         and report['failures'] == [] and report['rawTemporaryDataRemoved'] is True,
         'result_or_cleanup_invalid')
    if published:
        need(report['ownedImagesRemoved'] is True and report['promotionAuthorized'] is False
             and report['liveIamSelected'] is False, 'published_scope_or_cleanup_invalid')
    need(type(report['inputSha256']) is dict and set(report['inputSha256']) == INPUTS,
         'source_input_set_invalid')
    for relative, expected in report['inputSha256'].items():
        need(type(expected) is str and SHA.fullmatch(expected)
             and hashlib.sha256(git_bytes(checkout, source, relative)).hexdigest() == expected,
             'source_input_hash_mismatch')
    started, completed = scanner.timestamp(report['startedAt']), scanner.timestamp(report['completedAt'])
    need(started <= completed, 'audit_time_order_invalid')
    need(set(report['databases']) == {'VulnerabilityDB', 'JavaDB'}, 'database_set_invalid')
    for key, schema, age in [('VulnerabilityDB', 2, 24), ('JavaDB', 1, 72)]:
        database = report['databases'][key]
        need(type(database) is dict and type(database['schema']) is int and database['schema'] == schema
             and type(database['sha256']) is str and SHA.fullmatch(database['sha256']),
             'database_identity_invalid')
        updated, next_update, downloaded = [scanner.timestamp(database[field])
                                          for field in ('updatedAt', 'nextUpdate', 'downloadedAt')]
        # This is an evidence read: freshness belongs to the actual audit period,
        # never the later wall clock of an operator reading a retained report.
        need(completed - timedelta(hours=age) <= updated <= completed + timedelta(minutes=5)
             and updated < next_update <= updated + timedelta(days=7) and next_update > completed
             and started - timedelta(seconds=60) <= downloaded <= completed + timedelta(minutes=5)
             and updated <= downloaded + timedelta(minutes=5), 'database_not_fresh_at_audit')
    tool = report['scanner']
    need(tool['sourceCommit'] == scanner.SCANNER_COMMIT and tool['version'] == scanner.SCANNER_VERSION
         and tool['sourceModified'] is False and tool['goModSha256'] == scanner.SCANNER_GO_MOD_SHA256
         and type(tool['binarySha256']) is str and SHA.fullmatch(tool['binarySha256'])
         and tool['os'] == 'linux' and tool['arch'] in {'amd64', 'arm64'}, 'scanner_identity_invalid')
    need(type(report['images']) is list and len(report['images']) == 5, 'five_images_required')
    images = {image['role']: image for image in report['images']}
    need(set(images) == ROLES and len(images) == len(report['images']), 'image_roles_invalid')
    mapping = {}
    if published:
        need(type(report['publishedImageMapping']) is list and len(report['publishedImageMapping']) == 5,
             'five_mappings_required')
        mapping = {item['role']: item for item in report['publishedImageMapping']}
        need(set(mapping) == ROLES and len(mapping) == 5, 'mapping_roles_invalid')
    lower, summaries = [], []
    for role in sorted(ROLES):
        image = images[role]
        need(type(image['imageId']) is str and DIGEST.fullmatch(image['imageId']), 'image_id_invalid')
        need(image['databases'] == report['databases'], 'per_image_database_mismatch')
        need(type(image['results']) is list and 0 < len(image['results']) <= 20000,
             'inventory_results_invalid')
        high = unknown = os_count = language_count = package_count = 0
        family = image['os']['family']
        need(type(family) is str and bool(family), 'os_family_invalid')
        for result in image['results']:
            category, kind = result['class'], result['type']
            need(category in {'os-pkgs', 'lang-pkgs'} and type(kind) is str,
                 'inventory_class_invalid')
            packages, vulnerabilities = result['packages'], result['vulnerabilities']
            need(type(packages) is list and type(vulnerabilities) is list
                 and len(packages) <= 200000 and len(vulnerabilities) <= 200000,
                 'inventory_items_invalid')
            missing_versions = 0
            for package in packages:
                need(type(package) is dict and type(package['name']) is str and bool(package['name']),
                     'package_name_invalid')
                version = package.get('version')
                missing_versions += type(version) is not str or not version.strip()
            need(type(result['unknownVersionPackageCount']) is int
                 and result['unknownVersionPackageCount'] == missing_versions == 0,
                 'unknown_package_version')
            unknown += missing_versions
            package_count += len(packages)
            if category == 'os-pkgs' and kind == family:
                os_count += len(packages)
            if category == 'lang-pkgs' and ((role == 'iam' and kind == 'jar')
                    or (role not in {'iam', 'iam-gateway'} and kind == 'node-pkg')):
                language_count += len(packages)
            for finding in vulnerabilities:
                need(type(finding) is dict and finding['severity'] in scanner.SEVERITIES,
                     'vulnerability_invalid')
                high += finding['severity'] in {'HIGH', 'CRITICAL'}
                lower.append({'role': role, **finding})
        need(type(image['osPackageCount']) is int and image['osPackageCount'] == os_count > 0
             and type(image['languagePackageCount']) is int and image['languagePackageCount'] == language_count
             and (role == 'iam-gateway' or language_count > 0), 'package_count_mismatch')
        need(type(image['highCriticalCount']) is int and image['highCriticalCount'] == high == 0
             and type(image['unknownVersionCount']) is int and image['unknownVersionCount'] == unknown == 0
             and image['vulnerabilityCoverageComplete'] is True, 'severity_or_coverage_mismatch')
        runtime = image['runtime']
        need(runtime['imageId'] == image['imageId'] and runtime['network'] == 'none'
             and runtime['readOnly'] is True, 'runtime_identity_invalid')
        if role == 'iam':
            fence = iam.validate_runtime_fence(runtime['archiveRuntimeProof'])
            need(runtime['name'] == 'java' and runtime['version'] == fence['runtime']
                 and runtime['vendor'] == fence['vendor'], 'iam_runtime_identity_invalid')
        else:
            need(runtime['name'] == ('nginx' if role == 'iam-gateway' else 'node')
                 and runtime['version'] == (scanner.NGINX_VERSION if role == 'iam-gateway'
                                            else scanner.NODE_VERSION), 'runtime_version_invalid')
        summary = {key: image[key] for key in ('role', 'imageId', 'osPackageCount', 'languagePackageCount',
                   'highCriticalCount', 'unknownVersionCount', 'vulnerabilityCoverageComplete', 'runtime')}
        summary['inventoryPackageCount'] = package_count
        if published:
            item = mapping[role]
            prefix = 'ghcr.io/wb-devworld/accesslobby-' + role + '@'
            need(type(item['publishedReference']) is str
                 and re.fullmatch(re.escape(prefix) + r'sha256:[0-9a-f]{64}', item['publishedReference'])
                 and item['imageId'] == image['imageId']
                 and item['localOwnedAlias'] == 'accesslobby-' + role + ':ci', 'published_reference_invalid')
            manifest = item['manifest']
            need(manifest['platform'] == 'linux/amd64' and type(manifest['configDigest']) is str
                 and DIGEST.fullmatch(manifest['configDigest']), 'manifest_config_invalid')
            root_digest = item['publishedReference'][len(prefix):]
            if manifest['kind'] == 'single-runtime-platform-index':
                need(type(manifest['platformManifestDigest']) is str and DIGEST.fullmatch(manifest['platformManifestDigest'])
                     and type(manifest['attestationDescriptors']) is int
                     and 0 <= manifest['attestationDescriptors'] <= 7, 'platform_manifest_invalid')
                child_digest = manifest['platformManifestDigest']
            else:
                need(manifest['kind'] == 'single-manifest', 'manifest_kind_invalid')
                child_digest = root_digest
            if item['imageIdModel'] == 'containerd-manifest-digest':
                need(image['imageId'] == child_digest and item['runtimeReference'] == prefix + child_digest,
                     'containerd_runtime_identity_invalid')
            else:
                need(item['imageIdModel'] == 'classic-config-digest'
                     and image['imageId'] == manifest['configDigest']
                     and item['runtimeReference'] == item['publishedReference'], 'classic_runtime_identity_invalid')
            summary.update({key: item[key] for key in ('publishedReference', 'imageIdModel',
                            'localOwnedAlias', 'manifest', 'runtimeReference')})
        summaries.append(summary)
    return {'contract': 'accesslobby.round13-offline-audit-evidence-read.v1', 'passed': True,
            'source': source, 'mode': mode, 'reportSha256': hashlib.sha256(raw).hexdigest(),
            'sourceInputFilesMatched': 16, 'databasesFreshAtAuditTime': True,
            'images': summaries, 'lowerFindingsRetained': lower,
            'performsScanning': False, 'networkRequestsPerformed': False,
            'applicationReleaseSelected': False, 'productionReady': False}


if __name__ == '__main__':
    try:
        need(len(sys.argv) == 5, 'expected_source_report_mode_checkout')
        result = verify(*sys.argv[1:])
    except Exception as error:
        reason = str(error) if type(error) is ValueError else type(error).__name__
        print(json.dumps({'passed': False, 'error': 'offline_audit_read_refused', 'reason': reason}))
        raise SystemExit(1)
    print(json.dumps(result, indent=2, allow_nan=False))
