#!/usr/bin/env python3
"""Independently read exact R20 public native-tool archives, never live gates."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import zipfile

SOURCE = '52fcabbfc9945dce58f28974f2991c82d2fc92ba'
RUN = 47317077523
EXPECTED = {'recovery-selected': (15832325058, 1978, 'a5f632997e53a5440e6c4adfe631160c2b942860758d5d16742635af316bc574', 10), 'offhost-inspection': (15831885558, 1588, '6bc1b82039e211489d1589fbb3b5a7de589260516c5a4d6301281c2cccc374ec', 25), 'activation-legacy': (15831127636, 1662, 'f20cc40ba148bac54eb9e222a46a218f809062805bb38a31e600bc956d9b3a53', 9), 'activation-selected': (15830728636, 1662, 'd6318a88a7baa05ef37b26d3c6b3c8bce40835659b66e34472bbf1262eba0c9a', 9), 'recovery-legacy': (15830413756, 1976, '3b346e0694028be4b0777107708cc1a5005cd097117d441090471a10df92e959', 10)}
IMAGES = {
    'legacy': {'api': 'ghcr.io/wb-devworld/accesslobby-api@sha256:0b9f19a0dfe2698308f21b80f2414a64aca30a1e65cf9af6f4512091dd556ada', 'iam': 'ghcr.io/wb-devworld/accesslobby-iam@sha256:e0e92a6697f8d022a8e96dbff6966f272687c32ff8637fa331a0fa8ec984653f'},
    'selected': {'api': 'ghcr.io/wb-devworld/accesslobby-api@sha256:4507d712e9084725f92e87e8f4f39f870b77f35ab4d39f2c71406a29bc742c7c', 'iam': 'ghcr.io/wb-devworld/accesslobby-iam@sha256:8fbfcd269faf349f54bc04e02eac7b33923c6f22d849fee484cd2fa1e6faa791'},
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify(repo, evidence=None):
    root = Path(evidence or Path(__file__).parent)
    git = lambda *args: subprocess.check_output(['git', '-C', str(repo), *args])
    metadata = json.loads((root/'operator-artifacts.json').read_bytes())['artifacts']
    assert len(metadata) == len(EXPECTED)
    records = {a['name'].removeprefix('private-operator-'): a for a in metadata}
    assert set(records) == set(EXPECTED)
    # The same unchanged source-bound sanitizer is independently executed on
    # each raw member, after exact immutable archive verification.
    verifier_bytes = git('show', SOURCE+':infra/scripts/verify-private-operator-report.py')
    import types
    validator = types.ModuleType('source_bound_report_validator')
    exec(compile(verifier_bytes, 'source-bound-validator', 'exec'), validator.__dict__)
    retained = {}
    for key, (identity, size, digest, count) in EXPECTED.items():
        a = records[key]
        assert (a['id'], a['size_in_bytes'], a['digest']) == (identity, size, 'sha256:'+digest)
        assert a['workflow_run']['id'] == RUN and a['workflow_run']['head_sha'] == SOURCE
        archive = (root/'archives'/(key+'.zip')).read_bytes()
        assert len(archive) == size and sha(archive) == digest
        with zipfile.ZipFile(io.BytesIO(archive)) as z:
            assert len(z.namelist()) == 2 and set(z.namelist()) == {'report.json', 'report.json.verification.json'}
            raw, side = z.read('report.json'), z.read('report.json.verification.json')
        for name, data in [('report.json',raw),('report.json.verification.json',side)]:
            assert (root/'originals'/(key+'-'+name)).read_bytes() == data
        r, v = json.loads(raw), json.loads(side)
        contract = 'accesslobby.offhost-inspection-fixture.v1' if key == 'offhost-inspection' else 'accesslobby.reviewed-activation-native.v1' if key.startswith('activation') else 'accesslobby.fixture-recovery-email-native.v1'
        profile = None if key == 'offhost-inspection' else key.rsplit('-',1)[1]
        assert validator.validate(raw, contract, SOURCE, profile) == r
        assert v['passed'] is True and v['processExit'] == 0 and v['reportSha256'] == sha(raw)
        assert v['sourceSha'] == SOURCE and v['expectedContract'] == contract and v['profile'] == profile
        assert v['reportRetained'] is True and v['identityAndScopeValid'] is True and v['cleanupPassed'] is True
        assert v['productionReady'] is False and v['liveChanges'] is False
        checks = r['actualchecks' if profile is None else 'checks']
        assert r['passed'] is True and len(checks) == count and all(value is True for value in checks.values())
        assert r['cleanup']['passed'] is True and r['productionReady'] is False and r['liveChanges'] is False
        if profile is None:
            assert r['checksRun'] == count and r['failedCases'] == r['errorCases'] == r['skippedCases'] == 0
            assert r['observedMethods'] == {'DELETE':0,'GET':118,'HEAD':41,'POST':0,'PUT':0}
            assert all(r[k] == 'NOT_RUN' for k in ('actualExistingProvider','realExistingProvider','legacyDecrypt','scheduledRecovery'))
            assert all(r['cleanup'][k] is True for k in ('fixtureThreadStopped','listenerClosed','privateFixtureDirectoryAbsent'))
        else:
            assert r['runtimeImages']['iam'] == IMAGES[profile]['iam']
            if key.startswith('activation'):
                assert r['runtimeImages']['api'] == IMAGES[profile]['api'] and r['runtimeImages']['postgres'] == 'postgres:17.11'
                assert r['observations']['postgresqlVersion'] == '17.11'
                assert r['injectedTokenValidatorOrDnsResolver'] is False and r['independentBrowserReviewTested'] is False
                assert r['realSystemDnsUsed'] is True and r['constructorAuthorityReviewFixtures'] is True
                assert r['cleanup']['failures'] == [] and r['cleanup']['inputImagesModifiedOrRemoved'] is False
            else:
                assert r['engineVersion'] == ('26.7.4' if profile == 'legacy' else '26.8.2')
                assert all(r[k] is False for k in ('deployedForwardEmailTested','centralPersonContinuityTested','wordPressContinuityTested','passwordRecoveryComplete'))
                assert r['scope'] == 'owned_native_iam_loopback_smtp' and r['generatedRealm'] is True and r['iamDevelopmentStorage'] is True
                assert r['cleanup']['failedSteps'] == [] and r['cleanup']['prePulledImagePreserved'] is True
        retained[key] = {'artifactId':identity, 'archiveBytes':size, 'archiveSha256':digest, 'reportSha256':sha(raw), 'sidecarSha256':sha(side), 'checks':count, 'profile':profile, 'cleanupPassed':True}
    return {'contract':'accesslobby.round20-native-operator-verification.v1','passed':True,'source':SOURCE,'run':RUN,'archiveCount':5,'items':retained,'sanitizerSourceSha256':sha(verifier_bytes),'realExistingProviderAccepted':False,'humanRecoveryAccepted':False,'deployedForwardEmailAccepted':False,'hostInstallationAccepted':False,'allNativeArchivesIndependentlyAccepted':False,'productionReady':False,'liveChanges':False}


if __name__ == '__main__':
    print(json.dumps(verify(Path(sys.argv[1])),indent=2))
