import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AuditToolsStore, parseAuditQuery } from '../src/audit-tools.js';
import { ActivationJobStore, parseActivationJobQuery } from '../src/activation-jobs.js';
import { ApplicationStore } from '../src/applications.js';
import { OperatorError, OperatorStore } from '../src/operators.js';
import { manageOperatorRole } from '../src/manage-operator.js';
import { openIsolatedDatabase } from './isolated-database.js';

const enabled={skip:!process.env.TEST_DATABASE_URL};
test('operator investigation query parsing accepts bounded typed scope and refuses widening inputs',()=>{
  const id=randomUUID();
  assert.deepEqual(parseAuditQuery({targetType:'person',targetId:id}),{targetType:'person',targetId:id});
  assert.deepEqual(parseAuditQuery({targetType:'future_record'}),{targetType:'future_record'});
  assert.deepEqual(parseActivationJobQuery({applicationId:id.toUpperCase(),status:'failed',after:id}),{applicationId:id,status:'failed',after:id});
  assert.deepEqual(parseActivationJobQuery(undefined),{});
  for(const targetType of ['Person','../person','person\n','a'.repeat(81),['person'],{}])assert.throws(()=>parseAuditQuery({targetType}),OperatorError);
  for(const source of [null,[],new Date(),new Map(),{status:['failed','queued']},{status:'active'},{applicationId:'not-an-id'},
    {after:'0'},{status:'failed\n'},{unknown:''},{role:'application_operator'},{after:[id,id]}])assert.throws(()=>parseActivationJobQuery(source),OperatorError);
});

async function fixture(){
  const db=await openIsolatedDatabase(),reader=randomUUID(),actor=randomUUID(),owner=randomUUID(),outsider=randomUUID();
  await db.pool.query("INSERT INTO persons(id,status) SELECT unnest($1::uuid[]),'active'",[[reader,actor,owner,outsider]]);
  await manageOperatorRole(db.pool,reader,'grant','support_reader','round14-investigation-reader');
  const operators=new OperatorStore(db.pool);
  return {...db,reader,actor,owner,outsider,audit:new AuditToolsStore(db.pool,operators),jobs:new ActivationJobStore(db.pool,operators)};
}

test('typed history distinguishes identical UUIDs in different target namespaces across pages and CSV',enabled,async()=>{
  const f=await fixture();try{
    const target=randomUUID();
    await f.pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      SELECT $1,'person.suspended','person',$2,'round14-collision' FROM generate_series(1,32)`,[f.actor,target]);
    await f.pool.query(`INSERT INTO operator_audit_events(actor_person_id,action,target_type,target_id,reference)
      VALUES($1,'application.suspended','application',$2,'round14-collision'),
      ($1,'application.activation_job.failed','activation_job',$2,'round14-collision')`,[f.actor,target]);
    const filter={targetType:'person',targetId:target,reference:'round14-collision'};
    const first=await f.audit.list(f.reader,filter);assert.equal(first.events.length,25);assert.ok(first.nextCursor);
    const last=await f.audit.list(f.reader,{...filter,after:first.nextCursor!});assert.equal(last.events.length,7);assert.equal(last.nextCursor,null);
    const rows=[...first.events,...last.events];assert.equal(new Set(rows.map(r=>r.id)).size,32);assert.ok(rows.every(r=>r.targetType==='person'));
    const csv=await f.audit.export(f.reader,filter);assert.equal(csv.count,32);assert.ok(!csv.csv.includes('application.suspended'));
    assert.equal((await f.audit.list(f.reader,{targetType:'application',targetId:target})).events.length,1);
    assert.equal((await f.audit.list(f.reader,{targetType:'future_record',targetId:target})).events.length,0);
    await manageOperatorRole(f.pool,f.reader,'revoke','support_reader','round14-investigation-revoke');
    await assert.rejects(f.audit.list(f.reader,filter),/operator_access_denied/);
    await assert.rejects(f.audit.export(f.reader,filter),/operator_access_denied/);
  }finally{await f.close();}
});

test('activation queue combines status and application filters with bounded stable UUID pagination and current read authority',enabled,async()=>{
  const f=await fixture();try{
    const apps=new ApplicationStore(f.pool,[]),created=[];
    for(const name of ['Queue A','Queue B'])created.push(await apps.request(f.owner,{clientId:`queue-${randomUUID()}`,name,
      redirectUri:'https://queue.example.test/callback',logoutUri:'https://queue.example.test/',visibility:'hidden',admission:'grant_required'}));
    const [a,b]=created;assert.ok(a&&b);
    const leaseCanary=randomUUID();
    const insert=async(applicationId:string,status:'failed'|'queued'|'running'|'succeeded',index:number)=>{
      const hash=index.toString(16).padStart(64,'0');
      const review=await f.pool.query(`INSERT INTO application_reviews(application_id,reviewer_person_id,decision,reference,configuration_hash,
        reviewer_grant_version,reviewer_person_version) VALUES($1,$2,'approved','round14-review',$3,1,0) RETURNING id`,[applicationId,f.actor,hash]);
      await f.pool.query(`INSERT INTO application_activation_jobs(id,application_id,review_id,configuration_hash,review_reference,requested_by,
        requester_grant_version,requester_person_version,reviewer_grant_version,reviewer_person_version,owner_person_version,
        status,attempt,last_error,retryable,lease_token,lease_expires_at)
        VALUES($1,$2,$3,$4,'round14-review',$5,1,0,1,0,0,$6,$7,$8,$9,$10,$11)`,
      [randomUUID(),applicationId,review.rows[0].id,hash,f.actor,status,index===31?5:1,status==='failed'?'activation_dns_unavailable':null,
        status==='failed',status==='running'?leaseCanary:null,status==='running'?new Date(Date.now()+60000):null]);
    };
    for(let i=0;i<32;i++)await insert(a.id,'failed',i);
    await insert(a.id,'queued',32);await insert(a.id,'succeeded',33);await insert(b.id,'failed',34);await insert(b.id,'running',35);
    const filter={status:'failed' as const,applicationId:a.id};
    const first=await f.jobs.list(f.reader,filter);assert.equal(first.jobs.length,25);assert.deepEqual(first.filters,filter);assert.ok(first.nextCursor);
    const last=await f.jobs.list(f.reader,{...filter,after:first.nextCursor});assert.equal(last.jobs.length,7);assert.equal(last.nextCursor,null);
    const rows=[...first.jobs,...last.jobs];assert.equal(new Set(rows.map(r=>r.id)).size,32);
    assert.ok(rows.every((r,i)=>r.applicationId===a.id&&r.status==='failed'&&(!i||r.id>rows[i-1]!.id)));
    assert.equal(rows.find(r=>r.attempt===5)?.retryable,false);
    const all=await f.jobs.list(f.reader);assert.equal(all.jobs.length,25);assert.deepEqual(all.filters,{});
    assert.equal((await f.jobs.list(f.reader,{applicationId:b.id})).jobs.length,2);
    const running=await f.jobs.list(f.reader,{status:'running'});assert.equal(running.jobs.length,1);
    assert.equal(JSON.stringify(running).includes(leaseCanary),false);
    for(const hidden of ['lease_token','requester_grant_version','reviewer_grant_version'])assert.equal(JSON.stringify(running).includes(hidden),false);
    const empty=await f.jobs.list(f.reader,{status:'queued',applicationId:b.id});assert.equal(empty.jobs.length,0);
    assert.deepEqual(empty.filters,{status:'queued',applicationId:b.id});
    await assert.rejects(f.jobs.list(f.outsider,filter),/operator_access_denied/);
    await manageOperatorRole(f.pool,f.reader,'revoke','support_reader','round14-queue-revoke');
    await assert.rejects(f.jobs.list(f.reader,filter),/operator_access_denied/);
  }finally{await f.close();}
});
