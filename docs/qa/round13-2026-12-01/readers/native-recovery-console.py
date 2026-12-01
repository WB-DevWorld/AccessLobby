"""Offline native-report semantics. No scans, builds, network, deployment or live reads.

Calibration: --repository PATH --source SHA --recovery FILE --baseline FILE --console FILE
Fresh archives: --repository PATH --source SHA --manifest FILE [--compiled-api FILE]
Manifest: {runId:int,recovery:{path:str,metadata:API-artifact},console:{path:str,metadata:API-artifact}}.
Archive mode binds API source/run/size/digest and exact ZIP members before semantics.
"""
import argparse, ast, hashlib, json, re, stat, subprocess, zipfile
from datetime import datetime
from pathlib import Path

RECOVERY_CHECKS=set('finalPostgresTcpReadiness newSourceDatabasesCreated actualIdentityMigrationsApplied initialFreshCodePkceAndApiIdentity initialNativeMonitorReadonlyAndGenuineFailedLogin sourceWritersStoppedBeforeBackup realEncryptedBackupsAndFullInventories sameIssuerAndSigningKeys sameClientSettingsAndNativeRoles sameNativeSubjectAndDurablePerson restoredFreshCodePkceAndApiIdentity samePersonAndActiveOperatorGrant noAdditionalPersonOrLink credentialClientAndRealmKeysRecoveredByActualLogin restoredNativeMonitorReadonlyAndGenuineFailedLogin oldEngineRecoveredFromPreUpgradeTwoStoreBackups rollbackDidNotDowngradeMigratedDatabase rollbackFreshCodePkceSamePersonClientRolesAndSigningKeys'.split())
CONSOLE_CHECKS=set('importFilenameMatchesRealm fixtureDatabaseReady distinctPublicGatewayLoopbackBinding publicBefore nonrootIngressOwnedUnsharedIamUnchanged nonrootImageConfigAndTrustedTls rootIngressOwnedUnsharedIamUnchanged rootImageConfigAndTrustedTls authenticatedMasterConsole realmCreationControlVisible clientCreationControlVisible browserTlsValidated canonicalMasterAuthAndAssets consoleSignOut publicAfter ownedResourcesCleaned'.split())
PRIVILEGES=set('exact_login read_only_default read_only unprivileged_role no_role_membership sensitive_tables_denied column_grants_only writes_denied'.split())
MONITOR_TRUES='fixedMonitorSqlUsed nativeSchemaUsed separateMonitorLogin defaultEmptyTypesRecordLoginError explicitExclusionRefused explicitLoginErrorTypeRecorded storedPolicyVerifiedSeparatelyFromNativeDefaultProjection genuineBrowserPasswordRefusal cleanupPassed'.split()
SOURCE_FILES=['.github/workflows/ci.yml','infra/scripts/iam-database-recovery.mjs','infra/scripts/monitor-native-login.mjs','infra/scripts/iam-database-recovery-storage.py','infra/operations/monitor.py','apps/api/src/migration-files.ts','apps/api/src/main.ts','infra/scripts/private-iam-console-live-smoke.mjs','infra/private-iam/runtime-assertions.mjs','infra/private-iam/loopback-https.mjs','infra/private-iam/connect-proxy.mjs']
HEX=re.compile(r'[0-9a-f]{64}')
DIGEST=re.compile(r'sha256:[0-9a-f]{64}')

def need(value,why):
    if not value: raise ValueError('native_read_refused: '+why)

def unique(pairs):
    obj={}
    for key,value in pairs:
        need(key not in obj,'duplicate JSON member');obj[key]=value
    return obj

def parse(raw):
    return json.loads(raw,object_pairs_hook=unique,parse_constant=lambda _:(_ for _ in ()).throw(ValueError('nonfinite JSON')))

def sha(raw):return hashlib.sha256(raw).hexdigest()
def positive(value):return type(value)is int and value>0
def exact(left,right):
    if type(left)is not type(right):return False
    if isinstance(right,dict):return set(left)==set(right)and all(exact(left[k],v)for k,v in right.items())
    if isinstance(right,list):return len(left)==len(right)and all(exact(a,b)for a,b in zip(left,right))
    return left==right
def true_fields(obj,fields):need(all(obj.get(k)is True for k in fields),'required true fields')
def false_fields(obj,fields):need(all(obj.get(k)is False for k in fields),'scope false fields')
def when(value):
    need(isinstance(value,str)and value.endswith('Z'),'UTC timestamp')
    parsed=datetime.fromisoformat(value.replace('Z','+00:00'));return parsed

def archive(path,metadata,source,run_id,kind):
    names={'recovery':{'report.json','baseline.json'},'console':{'report.json'}}[kind]
    expected='accesslobby-iam-database-recovery'if kind=='recovery'else'accesslobby-private-iam-console'
    raw=Path(path).read_bytes();need(0<len(raw)<=2*1024*1024,'archive bound')
    need(metadata['name']==expected and metadata['expired']is False and positive(metadata['id']),'artifact name/expiry')
    need(type(metadata['size_in_bytes'])is int and len(raw)==metadata['size_in_bytes'],'archive size')
    need(metadata['digest']=='sha256:'+sha(raw),'archive digest')
    need(metadata['workflow_run']['head_sha']==source and metadata['workflow_run']['id']==run_id and metadata['workflow_run']['head_branch']=='main','artifact main source/run')
    with zipfile.ZipFile(Path(path))as z:
        entries=z.infolist();need({i.filename for i in entries}==names and len(entries)==len(names),'exact ZIP layout')
        out={};hashes={}
        for item in entries:
            need(not item.is_dir()and not(item.flag_bits&1)and stat.S_IFMT(item.external_attr>>16)in(0,stat.S_IFREG),'regular ZIP member')
            need(0<item.file_size<=1024*1024,'member bound')
            data=z.read(item);out[item.filename]=parse(data);hashes[item.filename]=sha(data)
    return out,{'artifactId':metadata['id'],'name':expected,'archiveSha256':sha(raw),'archiveBytes':len(raw),'apiDigestAndSizeMatched':True,'workflowRunAndSourceMatched':True,'reportMemberSha256':hashes}

def verify(repo,source,recovery,baseline,console,compiled_api=None):
    need(re.fullmatch(r'[0-9a-f]{40}',source)is not None,'source SHA')
    repo=Path(repo).resolve()
    def git(*args):return subprocess.check_output(['git','-C',str(repo),*args],timeout=30)
    raw={p:git('show',source+':'+p)for p in SOURCE_FILES}
    tree=git('rev-parse',source+'^{tree}').decode().strip()
    migration_names=re.findall(r"'(\d{3}_[a-z_]+\.sql)'",raw['apps/api/src/migration-files.ts'].decode())
    need([x[:3]for x in migration_names]==['001','002','003','004','005','006','009','010','011','012','013','014','015','016','017'],'fifteen migrations/no007008')
    migration_sha=sha(json.dumps(migration_names,separators=(',',':')).encode())
    sql_constants=[n.value.value for n in ast.parse(raw['infra/operations/monitor.py']).body if isinstance(n,ast.Assign)and any(isinstance(t,ast.Name)and t.id=='LOGIN_SQL'for t in n.targets)and isinstance(n.value,ast.Constant)]
    need(len(sql_constants)==1 and isinstance(sql_constants[0],str),'one fixed monitor SQL')
    sql_sha=sha(sql_constants[0].strip().encode())
    need(sql_sha=='fa99ca3a3f9c53b141dd1e86156b142d1a6491b6575e09c19c3c6322e028a812','exact reviewed monitor query')
    for x in (recovery,baseline,console):need(x['source']==source,'report source')
    need(recovery['contract']=='accesslobby.native-database-recovery.v1'and recovery['scope']=='isolated_native_iam_upgrade_and_preupgrade_two_store_rollback','native recovery contract/scope')
    true_fields(recovery,['disposable','passed','upgradeRequested']);false_fields(recovery,['actualOffhostServiceTested','productionRecoveryTested','stagingQualified','productionQualified','actualLiveDatabaseUpgradeTested','dirtyWorktree'])
    need(set(recovery['checks'])==RECOVERY_CHECKS,'exact18 recovery controls');true_fields(recovery['checks'],RECOVERY_CHECKS)
    need(recovery['serverVersionNum']==170011 and type(recovery['serverVersionNum'])is int,'PostgreSQL17.11')
    need(exact(recovery['identityMigrations'],{'expected':15,'applied':15,'manifestSha256':migration_sha,'currentVersion':'017'}),'migration manifest')
    api_hash=recovery['apiMainSha256'];need(isinstance(api_hash,str)and HEX.fullmatch(api_hash),'compiled API identity')
    api_local_match=None
    if compiled_api is not None:
        need(sha(Path(compiled_api).read_bytes())==api_hash,'compiled API local bytes');api_local_match=True
    need(baseline['contract']=='accesslobby.iam-upgrade-baseline.v1'and baseline['passed']is True and baseline['liveTested']is False and baseline['privateRegistryInputsRemoved']is True and baseline['platform']=='linux/amd64','baseline proof')
    need(re.fullmatch(r'ghcr\.io/wb-devworld/accesslobby-iam@sha256:[0-9a-f]{64}',baseline['reference']),'immutable baseline reference')
    engines=recovery['engines'];need(engines['upgrade']is True,'upgrade requested')
    before,after=engines['before'],engines['after']
    need(before['version']=='26.7.4'and after['version']=='26.8.2','source engine versions')
    need(DIGEST.fullmatch(before['image'])and DIGEST.fullmatch(after['image'])and DIGEST.fullmatch(recovery['postgresImageId']),'immutable image IDs')
    need(recovery['iamImageId']==after['image']and recovery['baselineImageId']==baseline['imageId']==before['image'],'image readbacks')
    expected=[{'stage':stage,'imageId':e['image'],'expectedVersion':e['version'],'observedVersion':e['version']}for stage,e in [('before',before),('after',after),('rollback',before)]]
    need(exact(recovery['engineReadbacks'],expected),'engine readback sequence')
    monitors=recovery['nativeMonitoring'];need(len(monitors)==2 and [x['stage']for x in monitors]==['before','after'],'monitor stages')
    policy={'eventsEnabled':True,'eventsExpiration':600,'enabledEventTypes':['LOGIN_ERROR'],'eventsListeners':[],'adminEventsEnabled':False,'adminEventsDetailsEnabled':False}
    counts=[]
    for m in monitors:
        need(m['fixtureRealm']=='accesslobby-first-party'and m['fixedSqlSha256']==sql_sha,'monitor SQL/realm')
        need(exact(m['eventPolicy'],policy),'stored event policy readback')
        need(set(m['privileges'])==PRIVILEGES,'eight restricted grants');true_fields(m['privileges'],PRIVILEGES);true_fields(m,MONITOR_TRUES)
        need(type(m['loginErrorsBefore'])is int and m['loginErrorsBefore']>=0 and type(m['loginErrorsAfter'])is int and m['loginErrorsAfter']==m['loginErrorsBefore']+1,'one genuine additional login error')
        counts.append({'stage':m['stage'],'before':m['loginErrorsBefore'],'after':m['loginErrorsAfter']})
    need(monitors[1]['loginErrorsBefore']==monitors[0]['loginErrorsAfter'],'restored monitoring counter retained')
    storage=recovery['storage'];need(storage['contract']=='accesslobby.native-database-recovery-storage.v1'and storage['source']==source and storage['scope']=='owned_full_native_databases_and_local_tls_storage_fixture'and storage['serverVersionNum']==170011,'storage source/scope')
    true_fields(storage,['passed','fullInventoriesMatched','iamSchemaNative','rollbackFromSamePreUpgradeArchives']);false_fields(storage,['actualOffhostServiceTested'])
    need(all(type(storage[k])is int and storage[k]==2 for k in ['actualCustomDumps','actualNewStoreRestores','actualRollbackStoreRestores']),'two-store capture/restore/rollback')
    need(len(storage['reports'])==2 and {r['kind']for r in storage['reports']}=={'identity','iam'},'both inventories')
    for r in storage['reports']:need(positive(r['ciphertextBytes'])and positive(r['tableCount'])and HEX.fullmatch(r['ciphertextSha256'])and HEX.fullmatch(r['inventorySha256']),'encrypted inventory identities')
    for cleanup in (storage['cleanup'],recovery['cleanup']):need(cleanup['passed']is True and cleanup['failedSteps']==[],'cleanup')
    start,quiesce,restored,end=[when(recovery[k])for k in ['startedAt','sourceQuiescedAt','restoredAuthenticationAt','completedAt']]
    need(start<=quiesce<=restored<=end,'recovery time order')
    measure=recovery['recoveryMeasurement'];need(measure['scope']=='isolated_controlled_fixture_only'and measure['productionRtoQualified']is False and positive(measure['quiesceToVerifiedFreshIdentityMs']),'isolated measurement')
    need(abs((restored-quiesce).total_seconds()*1000-measure['quiesceToVerifiedFreshIdentityMs'])<1000,'measurement consistency')
    need(console['contract']=='accesslobby.private-iam-native.v1','private console contract')
    true_fields(console,['disposable','passed']);false_fields(console,['stagingQualified','productionQualified','dirtyWorktree'])
    need(set(console['checks'])==CONSOLE_CHECKS|{'realmCreated','clientCreated'},'exact18 console controls');true_fields(console['checks'],CONSOLE_CHECKS);false_fields(console['checks'],['realmCreated','clientCreated'])
    need(when(console['startedAt'])<=when(console['completedAt']),'console time order')
    for mode in ['publicBefore','publicAfter']:
        need(exact(console['publicBoundaries'][mode],{'discoveryStatus':200,'exactIssuer':True,'jwksStatus':200,'adminRoot':404,'adminConsole':404,'masterDiscovery':404,'health':404,'metrics':404}),'public denial boundary')
    for mode in ['nonroot','root']:
        need(exact(console['privateRuntimeBindings'][mode],{'bindingCount':1,'loopbackOnly':True,'expectedHostPort':True}),'one loopback binding')
        h=console['privateHardening'][mode];need(set(h)=={'readonlyRootfs','allCapabilitiesDropped','exactAddedCapabilities','noNewPrivileges','readonlyBindMounts'},'hardening fields');true_fields(h,h.keys())
        need(exact(console['privateResponses'][mode],{'masterStatus':200,'masterTls':True,'metricsStatus':404,'wrongHostStatus':421}),'private TLS/host boundary')
        q=console['lastPrivateProbe'][mode];need(positive(q['attempt'])and q['status']==200 and q['trustedTls']is True,'private trusted readiness')
    w=console['privateWorkerIdentity'];need(type(w['workerCount'])is int and w['workerCount']==1,'one worker');true_fields(w,['validRecords','masterRoot','workersDirectChildren','workersUnprivileged','passed'])
    q=console['lastPublicProbe'];need(positive(q['attempt'])and q['status']==200 and q['trustedTls']is True,'public trusted readiness')
    return {'contract':'accesslobby.offline-native-semantics.v1','source':source,'tree':tree,'sourceFileSha256':{k:sha(v)for k,v in raw.items()},'passed':True,'recoveryChecks':18,'identityMigrations':15,'migrationVersion':'017','migrationManifestSha256':migration_sha,'fixedMonitorSqlSha256':sql_sha,'apiMainSha256':api_hash,'compiledApiLocalBytesMatched':api_local_match,'engineVersions':['26.7.4','26.8.2','26.7.4'],'nativeLoginCounters':counts,'restrictedGrantControlsPerStage':8,'restoredPreupgradeTwoStores':True,'privateConsolePositiveChecks':16,'realmCreated':False,'clientCreated':False,'ownedCleanupPassed':True,'isolatedRecoveryMilliseconds':measure['quiesceToVerifiedFreshIdentityMs'],'actualOffhostAccepted':False,'liveDatabaseUpgradeAccepted':False,'productionRtoAccepted':False,'applicationReleaseSelected':False,'productionReady':False,'liveChanges':False,'scope':'disposable native CI fixture semantics only','performsScanningOrExecution':False}

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--repository',required=True);p.add_argument('--source',required=True)
    for name in ['recovery','baseline','console','manifest','compiled-api']:p.add_argument('--'+name)
    args=p.parse_args();records=[]
    if args.manifest:
        m=parse(Path(args.manifest).read_bytes());need(positive(m['runId']),'main run ID')
        a,r=archive(m['recovery']['path'],m['recovery']['metadata'],args.source,m['runId'],'recovery');records.append(r)
        b,r=archive(m['console']['path'],m['console']['metadata'],args.source,m['runId'],'console');records.append(r)
        recovery,baseline,console=a['report.json'],a['baseline.json'],b['report.json']
    else:
        need(all([args.recovery,args.baseline,args.console]),'calibration report paths')
        recovery,baseline,console=[parse(Path(v).read_bytes())for v in (args.recovery,args.baseline,args.console)]
    result=verify(args.repository,args.source,recovery,baseline,console,args.compiled_api)
    result.update(archivesIndependentlyVerified=bool(records),artifactRecords=records,calibrationOnly=not bool(records))
    print(json.dumps(result,sort_keys=True,separators=(',',':')))

if __name__=='__main__':main()
