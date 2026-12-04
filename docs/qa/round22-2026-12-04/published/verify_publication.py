#!/usr/bin/env python3
"""R22 web-only publication proof; other images remain unselected audit context."""
from collections import Counter
from datetime import datetime
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

ROLES = {'api', 'web', 'iam', 'iam-gateway', 'reference-consumer'}
INPUTS = {'apps/api/Dockerfile', 'apps/api/package.json', 'apps/web/Dockerfile', 'apps/web/package.json',
    'examples/reference-consumer/Dockerfile', 'examples/reference-consumer/package.json', 'infra/iam-gateway/Dockerfile',
    'infra/keycloak/Dockerfile', 'infra/keycloak/runtime/RuntimeFence.java', 'infra/keycloak/runtime/packages.lock.json',
    'infra/keycloak/runtime/runtime-inputs.json', 'infra/keycloak/source-build/BuildSource.java',
    'infra/keycloak/source-build/pins.json', 'infra/scripts/container_image_audit.py', 'infra/scripts/iam_archive_runtime.py', 'pnpm-lock.yaml'}
ARTIFACTS = {'published-audit': ('accesslobby-published-container-image-audit', 'report.json'),
    'inspection': ('accesslobby-round14-deployment-inspection', 'report.json'),
    'local-audit': ('accesslobby-container-image-audit', 'report.json'),
    'iam-manifest': ('accesslobby-iam-publication-1', 'iam-publication.json')}


def require(value, message):
    if not value:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def keyed(items, field, keys):
    require(len(items) == len(keys) and {i[field] for i in items} == set(keys), 'unique complete ' + field)
    return {i[field]: i for i in items}


def false_fields(value, fields, context):
    require(all(value.get(k) is False for k in fields), 'false acceptance boundaries ' + context)


def verify(repository, evidence):
    repository, evidence = Path(repository).resolve(), Path(evidence).resolve()
    hashes = {}

    def read(name):
        raw = (evidence / name).read_bytes()
        hashes[name] = sha(raw)
        return raw

    def document(name):
        return json.loads(read(name))

    def git(*args):
        return subprocess.check_output(['git', '-C', str(repository), *args], stderr=subprocess.PIPE)

    binding = document('publication-binding.json')
    source, tree = binding['source'], binding['tree']
    require(binding['contract'] == 'accesslobby.round22-web-publication-binding.v1'
            and all(re.fullmatch(r'[0-9a-f]{40}', v) for v in (source, tree)), 'exact web publication binding')
    source_reader = read('source/verify_source.py')
    require(sha(source_reader) == binding['sourceReaderSha256'], 'exact previously qualified R22 source reader')
    spec = importlib.util.spec_from_file_location('round22_publication_source_reader', evidence / 'source/verify_source.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    source_proof = module.verify(repository, evidence / 'source')
    require(source_proof == document('source/proof.json') and source_proof['passed'] is True
            and source_proof['phase'] == 'main' and source_proof['source'] == source and source_proof['tree'] == tree,
            'independently replayed complete actual-main production UI/source packet')
    require(git('rev-parse', source + '^{tree}').decode().strip() == tree, 'actual web source tree')
    meta = document('publisher-metadata.json')
    query = document('publisher-query-receipt.json')
    require(query['tool'] == 'github.fetch_commit_workflow_runs' and query['repository'] == 'WB-DevWorld/AccessLobby'
            and query['commitSha'] == source and query['event'] == 'workflow_run'
            and query['responseSha256'] == sha(json.dumps(meta['runs'], indent=2).encode() + b'\n'), 'actual source-filtered publisher query')
    runs = meta['runs']['workflow_runs']
    require(len(runs) == 2 and {r['id'] for r in runs} == {binding['runIds']['app'], binding['runIds']['iam']}
            and {r['name'] for r in runs} == {'Publish immutable images', 'Publish immutable IAM image'}
            and all(r['status'] == 'completed' and r['conclusion'] == 'success' for r in runs), 'complete successful publishers')
    for kind, expected in [('app', {'images', 'published-image-audit'}), ('iam', {'iam-image'})]:
        jobs = meta[kind + 'Jobs']['jobs']
        require(len(jobs) == len(expected) and {j['name'] for j in jobs} == expected
                and {j['id'] for j in jobs} == set(binding['jobIds'][kind])
                and all(j['run_id'] == binding['runIds'][kind] and j['status'] == 'completed' and j['conclusion'] == 'success'
                        and all(s['conclusion'] in ('success', 'skipped') for s in j['steps']) for j in jobs), 'exact successful publisher jobs ' + kind)
    archive_meta = {a['id']: a for group in ('appArtifacts', 'iamArtifacts', 'localAuditArtifact') for a in meta[group]['artifacts']}
    originals, artifact_ids = {}, {}
    require(set(binding['archives']) == set(ARTIFACTS), 'exact four publication-context archives')
    for key, (name, member_name) in ARTIFACTS.items():
        desc = binding['archives'][key]
        artifact = archive_meta[desc['id']]
        require(artifact['name'] == name and artifact['expired'] is False
                and artifact['workflow_run']['head_sha'] == source and artifact['workflow_run']['head_branch'] == 'main'
                and artifact['workflow_run']['id'] == desc['runId'], 'original archive source/run ' + key)
        expected_run = binding['runIds']['iam'] if key == 'iam-manifest' else binding['mainRunIds']['ci'] if key == 'local-audit' else binding['runIds']['app']
        require(desc['runId'] == expected_run, 'actual artifact publisher/CI role ' + key)
        raw = read('archives/' + key + '.zip')
        require(len(raw) == artifact['size_in_bytes'] == desc['bytes']
                and artifact['digest'] == 'sha256:' + sha(raw) and sha(raw) == desc['sha256'], 'original ZIP API digest ' + key)
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            require(archive.namelist() == [member_name] and archive.testzip() is None, 'complete original archive members ' + key)
            member = archive.read(member_name)
        require(member == read('originals/' + key + '.json'), 'exact retained original member ' + key)
        originals[key] = json.loads(member)
        artifact_ids[key] = artifact['id']
    published, local = originals['published-audit'], originals['local-audit']
    require(published['contract'] == 'accesslobby.published-container-image-audit.v1'
            and local['contract'] == 'accesslobby.container-image-audit.v1', 'actual published/local audit contracts')
    audit_summaries = []
    for report in (published, local):
        require(report['sourceCommit'] == source and report['passed'] is True and report['failures'] == []
                and report['vulnerabilityCoverageComplete'] is True and report['rawTemporaryDataRemoved'] is True,
                'complete source-bound audit and private cleanup')
        require(set(report['inputSha256']) == INPUTS, 'sixteen complete audit source inputs')
        for path, value in report['inputSha256'].items():
            require(sha(git('show', source + ':' + path)) == value, 'actual audit Git input ' + path)
        scanner = report['scanner']
        require(scanner['version'] == '0.76.2' and scanner['sourceCommit'] == '3f6334d223b52188324af3b9923b4249cd206652'
                and scanner['sourceModified'] is False and (scanner['os'], scanner['arch']) == ('linux', 'amd64')
                and all(re.fullmatch(r'[0-9a-f]{64}', scanner[k]) for k in ('binarySha256', 'goModSha256')), 'unmodified reviewed scanner identity')
        end = datetime.fromisoformat(report['completedAt'])
        require(datetime.fromisoformat(report['startedAt']) <= end, 'actual audit interval')
        for name, schema in (('JavaDB', 1), ('VulnerabilityDB', 2)):
            database = report['databases'][name]
            require(database['schema'] == schema and re.fullmatch(r'[0-9a-f]{64}', database['sha256'])
                    and datetime.fromisoformat(database['updatedAt']) <= datetime.fromisoformat(database['downloadedAt']) <= end < datetime.fromisoformat(database['nextUpdate']),
                    'fresh DB independently at this actual audit completion ' + name)
        images = keyed(report['images'], 'role', ROLES)
        for role, image in images.items():
            runtime, results = image['runtime'], image['results']
            counts = Counter(v['severity'] for result in results for v in result['vulnerabilities'])
            require(image['vulnerabilityCoverageComplete'] is True and image['highCriticalCount'] == counts['HIGH'] + counts['CRITICAL'] == 0
                    and image['unknownVersionCount'] == sum(r['unknownVersionPackageCount'] for r in results) == 0
                    and all(p.get('version') not in (None, '', 'unknown', 'UNKNOWN') for r in results for p in r['packages']), 'complete known-version zero-HIGH/CRITICAL coverage ' + role)
            require(image['databases'] == report['databases'] and image['osPackageCount'] > 0
                    and all(sum(len(r['packages']) for r in results if r['class'] == cls) == image[field]
                            for cls, field in (('os-pkgs', 'osPackageCount'), ('lang-pkgs', 'languagePackageCount'))), 'actual package count coverage ' + role)
            require(runtime['imageId'] == image['imageId'] and runtime['network'] == 'none' and runtime['readOnly'] is True, 'actual inert immutable runtime ' + role)
            expected_runtime = ('node', '24.22.3') if role in ('api', 'web', 'reference-consumer') else ('nginx', '1.31.10') if role == 'iam-gateway' else ('java', '21.0.13.1+2-LTS')
            require((runtime['name'], runtime['version']) == expected_runtime, 'actual runtime version ' + role)
            if role == 'iam':
                core = runtime['archiveRuntimeProof']
                require(runtime['vendor'] == 'Eclipse Adoptium' and core['contract'] == 'accesslobby.owned-jre-core.v1'
                        and core['defaultCaCount'] == 117
                        and all(core[k] is True for k in ('passed', 'rsaAesHmacRoundTrip', 'tls12And13Available', 'distrustedRootsAbsent')), 'JVM core only, not IAM engine recovery')
        audit_summaries.append({'completedAt': report['completedAt'], 'webLowerFindings': dict(sorted(Counter(v['severity'] for r in images['web']['results'] for v in r['vulnerabilities']).items())),
                                'databases': report['databases']})
    require(published['ownedImagesRemoved'] is True, 'all published audit owned references removed')
    false_fields(published, ('liveIamSelected', 'promotionAuthorized'), 'published audit')
    graphs = keyed(published['publishedImageMapping'], 'role', ROLES)
    images, local_images = keyed(published['images'], 'role', ROLES), keyed(local['images'], 'role', ROLES)
    for role, graph in graphs.items():
        prefix = 'ghcr.io/wb-devworld/accesslobby-' + role + '@'
        manifest = graph['manifest']
        require(re.fullmatch(re.escape(prefix) + r'sha256:[0-9a-f]{64}', graph['publishedReference'])
                and manifest['kind'] == 'single-runtime-platform-index' and manifest['platform'] == 'linux/amd64'
                and manifest['attestationDescriptors'] == 1 and all(re.fullmatch(r'sha256:[0-9a-f]{64}', manifest[k]) for k in ('platformManifestDigest', 'configDigest')),
                'complete immutable index/child/config graph ' + role)
        require(graph['imageIdModel'] == 'containerd-manifest-digest'
                and graph['imageId'] == manifest['platformManifestDigest'] == images[role]['imageId']
                and graph['runtimeReference'] == prefix + manifest['platformManifestDigest'], 'actual runtime child identity ' + role)
        packages = lambda im: [(r['class'], r['type'], r['packages']) for r in im['results']]
        require(packages(images[role]) == packages(local_images[role]), 'same actual local/published package inventories ' + role)
    inspection = originals['inspection']
    require(inspection['contract'] == 'accesslobby.deployment-inspection-ci.v1' and (inspection['source'], inspection['tree']) == (source, tree)
            and all(inspection[k] is True for k in ('passed', 'positiveComparisonPassed', 'durableDriftRefused', 'runtimeIdentityDriftRefused', 'wrongPlatformManifestRefused', 'wrongRolePublicationRefused', 'preservedScopeRemainsUnqualified')), 'all seven owned inspection controls')
    false_fields(inspection, ('applicationProgramBehaviorVerified', 'configBytesReadBack', 'durableStateReadbackAccepted', 'hostRolloutAccepted', 'liveChanges', 'productionReady'), 'owned inspection')
    require(inspection['cleanup'] == {'containersRemoved': 5, 'newImageReferencesRemoved': 5, 'passed': True, 'privateInputsCleanupFailed': False, 'privateInputsRemoved': True}, 'complete owned inspection cleanup')
    positive = inspection['positive']
    require(positive['contract'] == 'accesslobby.deployment-inspection.v1' and (positive['candidateSource'], positive['candidateTree']) == (source, tree)
            and positive['passed'] is True and positive['readOnly'] is True and positive['failures'] == [], 'actual inspection positive candidate')
    false_fields(positive, ('configBytesReadBack', 'deploymentAccepted', 'durableStateReadbackAccepted', 'hostRolloutAccepted', 'liveChanges', 'observationsAtomic', 'productionReady', 'releaseProvenanceIndependentlyVerified', 'sourceSelectionMade'), 'positive inspection')
    for role, component in keyed(positive['components'], 'role', ROLES).items():
        graph = graphs[role]
        require(all(component[k] is True for k in ('passed', 'candidateRuntimeIdentityMatched', 'indexDigestObservedWithResolvedManifest', 'qualifiedManifestConfigBindingSupplied'))
                and component['failures'] == [] and component['selection'] == 'candidate'
                and component['expectedReference'] == component['observedReference'] == graph['publishedReference']
                and component['observedImageId'] == graph['publishedReference'].split('@', 1)[1]
                and component['observedManifestDigest'] == graph['manifest']['platformManifestDigest']
                and (component['observedManifestOs'], component['observedManifestArchitecture']) == ('linux', 'amd64')
                and component['imageIdModel'] == 'containerd-index-with-resolved-manifest'
                and component['observedSource'] == (source if role in ('api', 'web') else None), 'exact inspected index/child/source join ' + role)
        false_fields(component, ('configDigestObservedAsImageId', 'platformDigestObservedAsImageId', 'preservedPinMatched', 'preservedRegistryDigestPinned', 'preservedRuntimeIdentityVerified'), 'inspection ' + role)
    iam, publication = originals['iam-manifest'], published['publication']
    require(iam['contract'] == 'accesslobby.iam-publication.v1' and (iam['sourceSha'], iam['sourceTree']) == (source, tree)
            and iam['repository'] == 'WB-DevWorld/AccessLobby' and iam['image']['role'] == 'iam'
            and iam['image']['repository'] + '@' + iam['image']['digest'] == graphs['iam']['publishedReference']
            and iam['dockerfileSha256'] == sha(git('show', source + ':infra/keycloak/Dockerfile'))
            and iam['publisherWorkflowSha256'] == sha(git('show', source + ':.github/workflows/publish-iam.yml'))
            and iam['liveIamSelected'] is False, 'same-source IAM manifest as audit dependency only')
    require(iam['publisher'] == {'attempt': 1, 'job': 'iam-image', 'runId': binding['runIds']['iam'], 'workflowPath': '.github/workflows/publish-iam.yml'}
            and iam['upstream'] == {'attempt': 1, 'branch': 'main', 'event': 'push', 'runId': binding['mainRunIds']['theme'], 'workflow': 'Keycloak theme'}, 'actual independent IAM publisher/theme chain')
    require(publication['repository'] == 'WB-DevWorld/AccessLobby' and publication['sourceSha'] == source
            and publication['appPublisher']['runId'] == binding['runIds']['app'] and publication['appPublisher']['imagesJobId'] == binding['appImagesJobId']
            and publication['appPublisher']['sourceSha'] == source and publication['appPublisher']['attempt'] == 1
            and publication['appPublisher']['workflowPath'] == '.github/workflows/publish.yml'
            and publication['appPublisher']['digestSource'] == 'needs.images exact build-push output digests'
            and publication['upstreamCI']['runId'] == binding['mainRunIds']['ci'] and publication['upstreamCI']['sourceSha'] == source
            and publication['upstreamCI']['attempt'] == 1 and publication['upstreamCI']['workflowPath'] == '.github/workflows/ci.yml',
            'actual app publisher and main CI attempt provenance')
    ip = publication['iamPublisher']
    require(ip['runId'] == binding['runIds']['iam'] and ip['jobId'] == binding['iamJobId'] and ip['sourceSha'] == source
            and ip['upstreamThemeRunId'] == binding['mainRunIds']['theme'] and ip['attempt'] == 1
            and ip['upstreamThemeAttempt'] == 1 and ip['workflowPath'] == '.github/workflows/publish-iam.yml'
            and ip['artifactId'] == artifact_ids['iam-manifest'] and ip['artifactArchiveDigest'] == 'sha256:' + binding['archives']['iam-manifest']['sha256']
            and ip['manifestSha256'] == sha(read('originals/iam-manifest.json')) and ip['rootSeparatePublisherReviewRequired'] is True and ip['liveIamSelected'] is False,
            'actual same-source IAM dependency manifest/archive binding')
    return {'contract': 'accesslobby.round22-web-publication-qualification.v1', 'passed': True,
        'status': 'WEB_ARTIFACT_QUALIFIED_INSTALLATION_UNSELECTED',
        'source': source, 'tree': tree, 'base': source_proof['base'], 'mainSourceQualified': True,
        'webArtifactQualified': True, 'sourceAndWebArtifactQualified': True, 'newWebPublishedReference': graphs['web']['publishedReference'],
        'webImageIdentity': graphs['web'], 'allFiveAuditRecordsAndGraphsVerified': True,
        'freshDatabaseAtLocalAndPublishedAuditCompletion': True, 'sevenInspectionControlsVerified': True,
        'inspectionOwnedCleanupPassed': True, 'originalPublicationContextArchivesVerified': 4,
        'artifactIds': artifact_ids, 'auditSummaries': audit_summaries,
        'newIamEngineBuildQualified': False, 'newNativeArchivesQualified': False, 'otherNewApplicationImagesSelected': False,
        'applicationReleaseSelected': False, 'mixedDeploymentCompatibilityAccepted': False, 'liveApi8fCompatibilityAccepted': False,
        'operatorToolInstallationSelected': False, 'iamImageSelected': False, 'hostInstallationAccepted': False,
        'databaseRestored': False, 'productionReady': False, 'liveChanges': False,
        'scope': 'new_web_source_and_immutable_artifact_only_other_images_unselected_audit_context', 'evidenceSha256': hashes}


if __name__ == '__main__':
    print(json.dumps(verify(sys.argv[1], sys.argv[2]), indent=2))
