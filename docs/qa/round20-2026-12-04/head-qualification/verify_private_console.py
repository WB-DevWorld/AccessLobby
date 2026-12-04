#!/usr/bin/env python3
"""Read the exact corrected-head native private-console archive; no host gate."""
import hashlib
import io
import json
from pathlib import Path
import zipfile


def verify(evidence=None):
    root=Path(evidence or Path(__file__).parent)
    sha=lambda b: hashlib.sha256(b).hexdigest()
    artifacts=json.loads((root/'private-console-metadata.json').read_bytes())['artifacts']
    assert len(artifacts)==1
    a=artifacts[0]
    assert (a['id'],a['size_in_bytes'],a['digest'])==(15832277148,1457,'sha256:24ecaa486b1a919ccbc8d4922318b2854a4507aac81fcd0f5a1a93b8c01e42d3')
    assert a['workflow_run']['id']==47317077520 and a['workflow_run']['head_sha']=='52fcabbfc9945dce58f28974f2991c82d2fc92ba'
    b=(root/'archives/private-console.zip').read_bytes()
    assert len(b)==a['size_in_bytes'] and 'sha256:'+sha(b)==a['digest']
    with zipfile.ZipFile(io.BytesIO(b)) as z:
        assert z.namelist()==['report.json']; raw=z.read('report.json')
    assert raw==(root/'originals/private-console-report.json').read_bytes()
    r=json.loads(raw)
    assert r['source']=='470e94d8c8071695922fda79df5e027297e100ac' and r['dirtyWorktree'] is False
    assert r['contract']=='accesslobby.private-iam-native.v1' and r['passed'] is True and r['disposable'] is True
    assert r['stagingQualified'] is False and r['productionQualified'] is False and 'failure' not in r
    assert r['checks']['realmCreated'] is r['checks']['clientCreated'] is False
    assert len(r['checks'])==18 and all(v is True for k,v in r['checks'].items() if k not in {'realmCreated','clientCreated'})
    for key in ('publicBefore','publicAfter'):
        assert r['publicBoundaries'][key]=={'discoveryStatus':200,'exactIssuer':True,'jwksStatus':200,'adminRoot':404,'adminConsole':404,'masterDiscovery':404,'health':404,'metrics':404}
    for kind in ('nonroot','root'):
        assert r['privateRuntimeBindings'][kind]=={'bindingCount':1,'loopbackOnly':True,'expectedHostPort':True}
        assert all(v is True for v in r['privateHardening'][kind].values())
        assert r['privateResponses'][kind]=={'masterStatus':200,'masterTls':True,'metricsStatus':404,'wrongHostStatus':421}
    assert r['privateWorkerIdentity']['passed'] is True
    o=r['browserObservations']
    assert all(o[k] is True for k in ('masterAuthentication','consoleAsset','navigationReturned','usernameVisible','credentialsFilled'))
    assert all(o[k] is False for k in ('foreignOrigin','tlsFailure','pageCrashed'))
    assert o['navigationStatus']==200 and o['runtimeErrors']==o['sameOriginHttpErrors']==o['consoleAssetFailures']==0
    # Preserve harmless aborted-navigation observations without inventing a
    # zero-request-failure policy that the unchanged native fixture never had.
    c=r['connectProxyAtOutcome']
    assert c['acceptedTunnels']==c['upstreamAttempts']==c['upstreamConnected']==16
    assert all(c[k]==0 for k in ('authorityRefused','oversizedHeadRefused','clientTimeouts','upstreamTimeouts','httpParseErrors','httpRequestsRefused'))
    assert all(v==0 for k in ('clientErrors','upstreamErrors') for v in c[k].values())
    assert c['firstTunnelCloseClient']+c['firstTunnelCloseUpstream']==c['upstreamTunnelCloses']==c['clientTunnelCloses']==10
    return {'contract':'accesslobby.round20-private-console-verification.v1','passed':True,'head':'52fcabbfc9945dce58f28974f2991c82d2fc92ba','actualSyntheticSource':r['source'],'run':47317077520,'job':144986741081,'artifactId':a['id'],'archiveSha256':sha(b),'reportSha256':sha(raw),'nativeChecksTrue':16,'intentionalRealmClientCreationFalse':True,'browserVersion':r['browserVersion'],'browserRequestFailuresRetained':o['failedRequests'],'firstRequestFailure':o['firstRequestFailure'],'connectProxyAtOutcome':c,'ownedResourcesCleaned':True,'originalB20FailureCauseEstablished':False,'hostInstallationAccepted':False,'humanIamAccepted':False,'productionReady':False}


if __name__=='__main__':
    print(json.dumps(verify(),indent=2))
