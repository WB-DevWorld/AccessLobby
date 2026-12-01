#!/usr/bin/env python3
"""Offline exact-source IAM publisher evidence reader; no fetch, scan or rollout.

Actual archive read: python3 round13-iam-reader.py REQUEST.json
REQUEST keys: source, sourceCheckout, provenance, archives.
provenance keys: publisher, publisherAttempt, jobs, upstreamTheme (actual API JSON).
archives: [{kind: inputs|build|publication, path: ZIP, metadata: actual API object}].

Retained-payload calibration (NOT an archive qualification):
python3 round13-iam-reader.py --calibrate-retained QA_DIR PRISTINE_AD84_CHECKOUT
"""
from __future__ import annotations
import hashlib, importlib, io, json, re, stat, subprocess, sys, zipfile
from pathlib import Path, PurePosixPath

BASE_SOURCE='ad84a9474e74671cb464751e23993d1abb7c954e'
BASE_EVIDENCE='5156e0bcb9c293983074170612c4283011dbad1b'
BASE_MANIFEST='docs/qa/readiness-twelve-2026-12-01/main-iam-publisher-input-manifest.json'
POLICIES=['infra/keycloak/runtime/packages.lock.json','infra/keycloak/runtime/verify_lock.py',
 'infra/keycloak/runtime/runtime-inputs.json','infra/keycloak/source-build/pins.json',
 'infra/keycloak/source-build/prepare.py','infra/keycloak/source-build/acquire_packages.py',
 'infra/keycloak/source-build/emit_build_inputs.py','infra/keycloak/source-build/BuildSource.java',
 'infra/keycloak/source-build/BuildSourceBoundaryChecks.java']
SUBJECTS={'baseline-dependency-trees.log','baseline-deployment-dependencies.txt',
 'baseline-deployment-effective-pom.log','baseline-deployment-effective-pom.xml',
 'baseline-runtime-dependencies.txt','baseline-runtime-effective-pom.log','baseline-runtime-effective-pom.xml',
 'extract-source.log','patched-dependency-trees.log','patched-deployment-dependencies.txt',
 'patched-deployment-effective-pom.log','patched-deployment-effective-pom.xml',
 'patched-runtime-dependencies.txt','patched-runtime-effective-pom.log','patched-runtime-effective-pom.xml',
 'server-build-tests-enabled.log','source-build.properties','upstream-extensions.xml',
 'upstream-root-pom.xml','wrapper-version.log'}
EXITS={'baseline-dependency-trees','baseline-deployment-effective-pom','baseline-runtime-effective-pom',
 'extract-source','patched-dependency-trees','patched-deployment-effective-pom',
 'patched-runtime-effective-pom','server-build-tests-enabled','wrapper-version'}
sha=lambda raw:hashlib.sha256(raw).hexdigest()

def need(ok,reason):
 if not ok:raise ValueError(reason)

def git(root,*args):
 return subprocess.check_output(['/usr/bin/git','-c','core.fsmonitor=false','-C',str(root),*args],
  env={'PATH':'/usr/bin:/bin','LANG':'C.UTF-8','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0'},
  timeout=30,stderr=subprocess.DEVNULL)

class Context:
 def __init__(self,source,root):
  need(type(source)is str and re.fullmatch(r'[0-9a-f]{40}',source),'source_invalid')
  self.source,self.root=source,Path(root).resolve(strict=True)
  self.tree=git(self.root,'rev-parse',source+'^{tree}').decode().strip()
  need(git(self.root,'rev-parse','HEAD^{tree}').decode().strip()==self.tree,'checkout_tree_mismatch')
  checks=POLICIES+['infra/scripts/published_container_image_audit.py','infra/scripts/container_image_audit.py',
   'infra/scripts/iam_archive_runtime.py','infra/keycloak/runtime/expected-packages.tsv',
   'infra/keycloak/runtime/runtime-packages.txt','infra/keycloak/runtime/deb-files.sha256',
   'infra/keycloak/runtime/packages.Dockerfile','infra/keycloak/Dockerfile','.github/workflows/publish-iam.yml']
  for name in checks:
   p=self.root/name;need(p.is_file()and not p.is_symlink()and p.read_bytes()==self.bytes(name),'helper_or_pin_source_mismatch')
  sys.path[:0]=[str(self.root/'infra/scripts'),str(self.root/'infra/keycloak/source-build')]
  self.pub=importlib.import_module('published_container_image_audit')
  self.acquire=importlib.import_module('acquire_packages')
  need(Path(self.pub.__file__).resolve()==self.root/'infra/scripts/published_container_image_audit.py'
   and Path(self.acquire.__file__).resolve()==self.root/'infra/keycloak/source-build/acquire_packages.py','helper_import_mismatch')
  self.parse=self.pub.scanner.parse_json
  self.pins=self.parse(self.bytes('infra/keycloak/source-build/pins.json'))
 def bytes(self,path):return git(self.root,'show',self.source+':'+path)

def inputs(payload,c):
 need(payload['contract']=='accesslobby.keycloak-builder-inputs.v2'and payload['actualBuildAccepted']is False
  and payload['builderImage']==c.pins['builder']['image'],'input_contract_invalid')
 for field,path in [('builderDriverSha256','infra/keycloak/source-build/BuildSource.java'),
  ('builderBoundaryChecksSha256','infra/keycloak/source-build/BuildSourceBoundaryChecks.java'),
  ('sourceBuildPinsSha256','infra/keycloak/source-build/pins.json')]:
  need(payload[field]==sha(c.bytes(path)),'input_policy_hash_mismatch')
 expected=c.acquire.locked_artifacts();got=payload['packageAcquisition']
 need(type(got['runtimeCount'])is int and got['runtimeCount']==117 and type(got['builderCount'])is int
  and got['builderCount']==1 and got['tlsVerificationDisabled']is False and got['redirectsAllowed']is False
  and got['originalBuildFailureCauseEstablished']is False
  and type(got['totalBytes'])is int and got['totalBytes']==sum(p['bytes']for p in expected),'original_receipt_policy_invalid')
 fields=('role','filename','url','sha256','bytes');actual=got['inputs']
 need(type(actual)is list and len(actual)==len({p['filename']for p in actual})==118,'receipt_count_invalid')
 need(all(type(p['bytes'])is int and p['bytes']>0 for p in actual),'receipt_size_invalid')
 need(sorted([{k:p[k]for k in fields}for p in actual],key=lambda p:p['filename'])==sorted(expected,key=lambda p:p['filename']),
  'original_locked_receipts_mismatch')
 # Only exact unchanged generation policy permits these previous context identities.
 # The old archive/report never substitutes for any new archive bytes.
 for path in POLICIES:
  need(c.bytes(path)==git(c.root,'show',BASE_SOURCE+':'+path),'context_policy_changed_requires_fresh_derivation')
 baseline=c.parse(git(c.root,'show',BASE_EVIDENCE+':'+BASE_MANIFEST))
 files=payload['files'];need(type(files)is list and len(files)==len({p['name']for p in files})==125,'context_count_invalid')
 for item in files:
  relative=PurePosixPath(item['name']);need(not relative.is_absolute()and '..'not in relative.parts
   and type(item['bytes'])is int and item['bytes']>0
   and type(item['sha256'])is str and re.fullmatch(r'[0-9a-f]{64}',item['sha256']),'context_identity_invalid')
 need(files==baseline['files'],'context_identities_mismatch')
 return {'originalReceiptsMatched':118,'contextIdentitiesMatched':125,'unchangedGenerationPoliciesMatched':9}

def properties(raw,c):
 parsed={}
 for line in raw.decode('utf-8').splitlines():
  if not line or line.startswith(('#','!')):continue
  key,value=line.split('=',1);need(key not in parsed,'duplicate_build_property');parsed[key]=value
 pins=c.pins
 expected={'contract':'accesslobby.keycloak-owned-source-build.v1','upstreamCommit':pins['source']['commit'],
  'derivativeVersion':pins['derivativeVersion'],'sourceArchiveSha256':pins['source']['sha256'],
  'mavenArchiveSha256':pins['mavenArchive']['sha256'],'baselinePomSha256':pins['source']['rootPomSha256'],
  'patchedPomSha256':pins['source']['patchedRootPomSha256'],'upstreamRuntimePomSha256':pins['source']['runtimePomSha256'],
  'guavaSha256':pins['runtimeDependencies'][0]['sha256'],'managedTestFailureaccessSha256':pins['managedTestDependencies'][0]['sha256'],
  'managedTestFailureaccessScope':'test@quarkus/deployment','packagedFailureaccessCount':'0',
  'phase':'distribution_built_and_packaged_dependencies_verified_runtime_unaccepted',
  'runtimeAccepted':'false','vulnerabilityScanAccepted':'false'}
 need(all(parsed.get(k)==v for k,v in expected.items()),'source_build_properties_mismatch')
 exits={k[:-5]:v for k,v in parsed.items()if k.endswith('.exit')}
 need(set(exits)==EXITS and set(exits.values())=={'0'},'source_build_exit_invalid')
 return parsed

def archive(record,c,publisher,run):
 metadata=record['metadata'];path=Path(record['path']);need(path.is_file()and not path.is_symlink(),'archive_file_invalid')
 need(metadata['expired']is False and type(metadata['size_in_bytes'])is int and 0<metadata['size_in_bytes']<=32*1024*1024
  and path.stat().st_size==metadata['size_in_bytes'],'archive_size_invalid')
 raw=path.read_bytes();need('sha256:'+sha(raw)==metadata['digest'],'archive_digest_mismatch')
 r=metadata['workflow_run'];repo_id=run['repository']['id']
 need(r['id']==publisher['runId']and r['head_sha']==c.source and r['head_branch']=='main'
  and r['repository_id']==r['head_repository_id']==repo_id,'artifact_source_or_run_mismatch')
 created=c.pub.scanner.timestamp(metadata['created_at'])
 need(c.pub.scanner.timestamp(run['run_started_at'])<=created<=c.pub.scanner.timestamp(run['updated_at']),
  'artifact_attempt_time_mismatch')
 attempt=publisher['attempt'];kind=record['kind']
 expected={'inputs':'accesslobby-iam-inputs-iam-image','build':'accesslobby-iam-source-build-publication-'+str(attempt),
  'publication':'accesslobby-iam-publication-'+str(attempt)}
 need(metadata['name']==expected[kind],'artifact_name_mismatch')
 if kind=='publication':return raw,None
 z=zipfile.ZipFile(io.BytesIO(raw));entries=z.infolist()
 names={'accesslobby-iam-source-input-manifest.json'}if kind=='inputs'else SUBJECTS|{'provenance.json'}
 need(len(entries)==len(names)and {e.filename for e in entries}==names,'artifact_layout_invalid')
 need(sum(e.file_size for e in entries)<=128*1024*1024,'artifact_unpacked_budget_exceeded')
 for entry in entries:
  need(not entry.is_dir()and not entry.flag_bits&1 and stat.S_IFMT(entry.external_attr>>16)in {0,stat.S_IFREG}
   and entry.compress_type in {zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED}and entry.file_size<=64*1024*1024,'artifact_member_invalid')
 return raw,{e.filename:z.read(e)for e in entries}

def build(members,c):
 proof=c.parse(members['provenance.json']);subjects=proof['subject']
 need(type(subjects)is list and len(subjects)==20 and {s['name']for s in subjects}==SUBJECTS,'build_subject_set_invalid')
 for subject in subjects:need(sha(members[subject['name']])==subject['digest']['sha256'],'build_subject_hash_mismatch')
 args=proof['predicate']['buildDefinition']['externalParameters']['request']['root']['request']['args']
 need(args['vcs:revision']==c.source and args['vcs:source']=='https://github.com/WB-DevWorld/AccessLobby','build_source_provenance_mismatch')
 props=properties(members['source-build.properties'],c)
 for name in EXITS:need(props[name+'.logSha256']==sha(members[name+'.log']),'build_log_property_hash_mismatch')
 need(sha(members['upstream-root-pom.xml'])==c.pins['source']['rootPomSha256']
  and sha(members['upstream-extensions.xml'])==c.pins['coldBuild']['upstreamExtensionsSha256'],'upstream_subject_pin_mismatch')
 tests=re.findall(r'Tests run:\s*(\d+),\s*Failures:\s*(\d+),\s*Errors:\s*(\d+),\s*Skipped:\s*(\d+)',members['server-build-tests-enabled.log'].decode('utf-8'))
 need(tests and all(f=='0'and e=='0'for n,f,e,s in tests),'enabled_test_build_failed')
 return {'all20SubjectHashesMatched':True,'all9BuildStageExitsZero':True,'sourceRevisionMatched':True,
  'testReportLinesObserved':len(tests),'allObservedFailuresAndErrorsZero':True,'rawBuildRuntimeAccepted':False,'rawBuildScanAccepted':False}

def verify(request):
 c=Context(request['source'],request['sourceCheckout']);p=request['provenance'];pub=c.pub
 publisher=pub.run_metadata(p['publisher'],name='Publish immutable IAM image',path='.github/workflows/publish-iam.yml',event='workflow_run',source=c.source)
 need(pub.run_metadata(p['publisherAttempt'],name='Publish immutable IAM image',path='.github/workflows/publish-iam.yml',event='workflow_run',source=c.source,attempt=publisher['attempt'])==publisher,'publisher_attempt_mismatch')
 theme=pub.run_metadata(p['upstreamTheme'],name='Keycloak theme',path='.github/workflows/keycloak-theme.yml',event='push',source=c.source)
 class OfflineApi:
  def json(self,path):
   need(path==pub.API_PREFIX+f"runs/{publisher['runId']}/attempts/{publisher['attempt']}/jobs?per_page=100&page=1",'unexpected_offline_api_route')
   return p['jobs']
 job=pub.jobs(OfflineApi(),publisher['runId'],publisher['attempt'],'iam-image',c.source,'Publish immutable IAM image')
 records=request['archives'];need(len(records)==3 and {r['kind']for r in records}=={'inputs','build','publication'}
  and len({r['metadata']['id']for r in records})==3,'three_artifact_types_required')
 output={};identities=[]
 for record in records:
  raw,members=archive(record,c,publisher,p['publisherAttempt']);kind=record['kind']
  if kind=='inputs':output['inputs']=inputs(c.parse(members['accesslobby-iam-source-input-manifest.json']),c)
  elif kind=='build':output['build']=build(members,c)
  else:
   value,archive_digest,manifest_digest=pub.unpack_manifest(raw,record['metadata'])
   pub.iam_manifest(value,{'sourceSha':c.source},publisher,c.root)
   need(value['upstream']['runId']==theme['runId']and value['upstream']['attempt']==theme['attempt'],'upstream_theme_linkage_mismatch')
   output['publication']={'manifest':value,'manifestSha256':manifest_digest,'archiveDigest':archive_digest}
  identities.append({'kind':kind,'artifactId':record['metadata']['id'],'archiveSha256':sha(raw)})
 return {'contract':'accesslobby.round13-offline-iam-publisher-read.v1','passed':True,'source':c.source,'tree':c.tree,
  'publisher':{**publisher,'jobId':job},'upstreamTheme':theme,'records':identities,**output,
  'actualThreeArchivesHashRead':True,'performsNetworkRequests':False,'publishedFiveImageAuditAccepted':False,
  'applicationReleaseSelected':False,'liveChanges':False,'productionReady':False}

def calibrate(qa,checkout):
 c=Context(BASE_SOURCE,checkout);qa=Path(qa)
 observed=c.parse((qa/'main-iam-publisher-input-manifest.json').read_bytes());checked=inputs(observed,c)
 properties((qa/'main-iam-source-build.properties').read_bytes(),c)
 manifest=c.parse((qa/'main-iam-publication.json').read_bytes())
 publisher={'runId':manifest['publisher']['runId'],'attempt':manifest['publisher']['attempt'],'sourceSha':BASE_SOURCE}
 c.pub.iam_manifest(manifest,{'sourceSha':BASE_SOURCE},publisher,c.root)
 return {'contract':'accesslobby.round13-retained-iam-payload-calibration.v1','passed':True,'source':BASE_SOURCE,**checked,
  'all9RetainedBuildStageExitsZero':True,'retainedPublicationManifestPassedActualHelper':True,
  'actualThreeArchivesHashRead':False,'githubRunMetadataReverified':False,'sourceBuildSubjectBytesReverified':False,
  'calibrationLimit':'Old ZIPs are unavailable; retained actual payloads only. No new qualification claimed.'}

if __name__=='__main__':
 try:
  if len(sys.argv)==4 and sys.argv[1]=='--calibrate-retained':result=calibrate(*sys.argv[2:])
  else:
   need(len(sys.argv)==2,'expected_request_json_path')
   # Request is caller-authored path/metadata configuration; artifacts use the
   # selected exact-source strict parser above, including duplicate refusal.
   result=verify(json.loads(Path(sys.argv[1]).read_text()))
 except Exception as error:
  print(json.dumps({'passed':False,'error':'offline_iam_evidence_refused','reason':str(error)if type(error)is ValueError else type(error).__name__}))
  raise SystemExit(1)
 print(json.dumps(result,indent=2,allow_nan=False))
