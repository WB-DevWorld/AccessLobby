import assert from 'node:assert/strict';
import test from 'node:test';
import { auditActionHistoryHref, auditActionLabel, operatorActorHistoryHref, operatorRecordHref,
  operatorTargetHistoryHref } from '../lib/operator-investigation';
import { auditExportHref, auditListApiPath, auditPageHref, handleAuditExport, parseAuditFilters } from '../lib/audit-tools';
import { activationContract, parseActivationJobs } from '../lib/activation-model';
import { activationQueueApiPath, activationQueueHref, activationQueueFiltersMatch, activationRetryLabel,
  parseActivationQueueQuery } from '../lib/activation-queue';

const origin='https://accesslobby.example.test';
const id='18b72d01-8ac8-4afe-b75b-779c2ec09745';
const other='c76d5f6b-f8f6-413b-b06b-19bfc95ff187';

test('investigation follows only recognized record types and valid identifiers; unknown events remain readable',()=>{
  const routes={person:'people',application:'applications',activation_job:'activations',organization:'organizations'};
  for(const [type,route]of Object.entries(routes)){
    assert.equal(operatorRecordHref(type,id.toUpperCase()),`/admin/${route}/${id}`);
    const history=new URL(operatorTargetHistoryHref(type,id)!,origin);
    assert.equal(history.pathname,'/admin/audit');assert.equal(history.searchParams.get('targetId'),id);
    assert.equal(history.searchParams.get('targetType'),type);
  }
  for(const type of ['unknown','__proto__','constructor','https://evil.test','../people']){
    assert.equal(operatorRecordHref(type,id),null);assert.equal(operatorTargetHistoryHref(type,id),null);
  }
  for(const invalid of ['../outside','javascript:alert(1)','raw-session-id','']){
    assert.equal(operatorRecordHref('person',invalid),null);assert.equal(operatorActorHistoryHref(invalid),null);
  }
  assert.equal(new URL(operatorActorHistoryHref(id)!,origin).searchParams.get('actorPersonId'),id);
  assert.equal(auditActionLabel('person.suspended'),'Person suspended');
  assert.equal(auditActionLabel('person.future_action'),'person.future_action');
  assert.equal(new URL(auditActionHistoryHref('person.future_action')!,origin).searchParams.get('action'),'person.future_action');
  assert.equal(auditActionHistoryHref('realm.delete'),null);
});

test('typed target filters survive history pagination and first-page CSV export without merging ID namespaces',async()=>{
  const filters=parseAuditFilters({targetType:'person',targetId:id,actorPersonId:other,after:'28'});assert.ok(filters);
  for(const path of [auditListApiPath(filters),auditPageHref(filters,'12'),auditExportHref(filters)]){
    const url=new URL(path,origin);assert.equal(url.searchParams.get('targetType'),'person');assert.equal(url.searchParams.get('targetId'),id);
  }
  assert.equal(new URL(auditExportHref(filters),origin).searchParams.has('after'),false);
  for(const value of ['Person','person/../application','person\n','a'.repeat(81),['person'],{}])assert.equal(parseAuditFilters({targetType:value}),null);
  assert.deepEqual(parseAuditFilters({targetType:'future_record'}),{targetType:'future_record'});
  const calls:string[]=[];
  const csv='"id","occurredAt","action","actorPersonId","targetType","targetId","reference","actorName","targetName"\r\n';
  const result=await handleAuditExport(new Request(origin+auditExportHref(filters)),{
    getAccess:async()=>({state:'ready',access:{capabilities:{read:true}}}),
    api:async path=>{calls.push(path);return new Response(csv,{headers:{'content-type':'text/csv','x-accesslobby-export-count':'0','x-accesslobby-export-truncated':'false'}});},
  });
  assert.equal(result.status,200);assert.equal(new URL(calls[0]!,origin).searchParams.get('targetType'),'person');
  assert.equal(new URL(calls[0]!,origin).searchParams.has('after'),false);
});

test('activation filters are strict native URL state and reset the cursor when a filter form is submitted',()=>{
  const query=parseActivationQueueQuery({status:'failed',applicationId:id.toUpperCase(),after:other});assert.ok(query);
  assert.equal(query.applicationId,id);assert.equal(activationQueueApiPath(query),`/v1/admin/activation-jobs?status=failed&applicationId=${id}&after=${other}`);
  assert.equal(activationQueueHref(query),`/admin/activations?status=failed&applicationId=${id}`);
  assert.equal(new URL(activationQueueHref(query,id),origin).searchParams.get('after'),id);
  assert.deepEqual(parseActivationQueueQuery({status:'',applicationId:'',after:''}),{});
  for(const value of [null,[],new Date(),new Map(),new URLSearchParams(),{status:['failed','running']},{status:'active'},
    {applicationId:'../people'},{after:'not-a-cursor'},{role:'application_operator'},{url:'https://evil.test'},
    {status:'failed\n'},{applicationId:'a'.repeat(81)}])assert.equal(parseActivationQueueQuery(value),null);
});

const job={id,applicationId:other,applicationName:'Fixture application',clientId:'fixture-client',applicationStatus:'requested',
  status:'failed',attempt:1,maxAttempts:5,configurationHash:'a'.repeat(64),reviewReference:'fixture-reference',requestedBy:id,
  createdAt:'2026-12-01T19:00:00.000Z',updatedAt:'2026-12-01T19:01:00.000Z',lastError:'activation_dns_unavailable',retryable:true,leaseExpiresAt:null};
test('filtered activation results must acknowledge scope and contain only matching ordered unique jobs',()=>{
  const expected={status:'failed' as const,applicationId:other};
  const response={contract:activationContract,jobs:[job],filters:expected,nextCursor:null};
  assert.equal(parseActivationJobs(response,expected)?.jobs.length,1);
  assert.equal(parseActivationJobs({...response,jobs:[],filters:undefined},expected),null);
  assert.equal(parseActivationJobs({...response,filters:{status:'running',applicationId:other}},expected),null);
  assert.equal(parseActivationJobs({...response,jobs:[{...job,status:'running'}]},expected),null);
  assert.equal(parseActivationJobs({...response,jobs:[{...job,applicationId:id}]},expected),null);
  assert.equal(parseActivationJobs({...response,jobs:[job,job]},expected),null);
  assert.equal(parseActivationJobs({...response,nextCursor:other},expected),null);
  assert.equal(parseActivationJobs(response,{...expected,after:id}),null);
  assert.equal(parseActivationJobs(response,{}),null);
  assert.equal(parseActivationJobs({contract:activationContract,jobs:[job],nextCursor:null},{})?.jobs.length,1);
  assert.equal(activationQueueFiltersMatch({...expected,role:'application_operator'},expected),false);
  assert.equal(activationQueueFiltersMatch({...expected,after:''},expected),false);
  assert.equal(activationRetryLabel(job as Parameters<typeof activationRetryLabel>[0]),'Inspect before retrying');
  assert.equal(activationRetryLabel({...job,status:'failed',attempt:5}),'Private investigation required');
  assert.equal(activationRetryLabel({...job,status:'queued'}),'No retry action');
});
