import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {digest} from './postgres.mjs';
import {releaseForLocalTesting,releaseSnapshotForLocalTesting} from './release-local.mjs';

function fixture({campus='Fictional CSU',keys=['selected'],batchId=randomUUID()}={}){
 const batch={id:batchId,source_sha256:'a'.repeat(64),importer_version:'local-release-test',report:{}};
 const budgets=keys.map(key=>{const payload={raw:{'Source checked':'2026-11-12T00:00:00.000Z'},normalized:{},items:[]};
  return {batch_id:batch.id,budget_key:key,scenario_key:key,campus,academic_year:'2026-27',bucket:'reconciled',flagged:false,
   eligible_for_review:true,published_cents:10000,components_cents:10000,difference_cents:0,payload,record_digest:digest(payload)};});
 return {version:1,batch,budgets,items:[],sourceReviewedAt:'2026-11-12T07:01:07.688Z',validUntil:new Date(Date.now()+30*86400000).toISOString(),
  reviewEvidence:{held:[]},publication:{basis:'user_authorized_with_caveats',records:budgets.map(b=>({key:b.budget_key,digest:b.record_digest}))}};
}
const options={reviewer:'isolated test',note:'Selected local-only test release.'};
function fakeClient(snapshot,identity={db:'origen_coa_catalog_local',host:'127.0.0.1',port:55480}){
 const calls=[];
 return {calls,async query(sql,args){calls.push({sql,args});
  if(sql.includes('current_database()'))return {rows:[identity]};
  if(sql.startsWith('INSERT INTO coa_catalog.batches'))return {rows:[{id:snapshot.batch.id}],rowCount:1};
  if(sql.startsWith('SELECT source_sha256'))return {rows:[{source_sha256:snapshot.batch.source_sha256}]};
  if(sql.startsWith('SELECT budget_key,campus'))return {rows:snapshot.budgets};
  return {rows:[],rowCount:1};
 }};
}

test('selected local snapshot retains source review/expiry and imports exact manifest members',async()=>{
 const snapshot=fixture(),db=fakeClient(snapshot);const result=await releaseSnapshotForLocalTesting(db,snapshot,options);
 assert.equal(result.records,1);
 const activation=db.calls.find(c=>c.sql.startsWith('INSERT INTO coa_catalog.test_releases'));
 assert.equal(activation.args[1].sourceReviewedAt,snapshot.sourceReviewedAt);
 assert.equal(activation.args[2],snapshot.validUntil);
 assert.deepEqual(activation.args[1].publication,snapshot.publication);
 assert.equal(db.calls.filter(c=>c.sql.startsWith('INSERT INTO coa_catalog.budgets')).length,1);
 assert.ok(!db.calls.some(c=>/coa_catalog\.(?:production_releases|approvals)/u.test(c.sql)));
});

test('forged digests, invalid manifests, held IDs and missing line items fail before SQL',async()=>{
 for(const mutate of [
  s=>{s.budgets[0].payload.raw['Source checked']='2026-11-16';},
  s=>{s.publication.records[0].digest='b'.repeat(64);},
  s=>{s.publication.records=[];},
  s=>{s.publication.records.push({...s.publication.records[0]});},
  s=>{s.reviewEvidence.held=[{budgetId:'selected'}];},
  s=>{s.reviewEvidence.estimateReview={disputedBudgetIds:['selected']};},
  s=>{s.budgets[0].payload.items=[{key:'missing'}];s.budgets[0].record_digest=digest(s.budgets[0].payload);s.publication.records[0].digest=s.budgets[0].record_digest;},
  s=>{s.sourceReviewedAt='not-a-date';},
  s=>{s.validUntil='2000-01-01T00:00:00Z';},
 ]){
  const s=fixture();mutate(s);const db=fakeClient(s);
  await assert.rejects(releaseSnapshotForLocalTesting(db,s,options),/invalid_local_test|held_local_test/u);
  assert.equal(db.calls.length,0);
 }
});

test('snapshot activation refuses remote hosts, production databases and other ports before writes',async()=>{
 for(const identity of [
  {db:'origen_coa_catalog_local',host:'192.0.2.1',port:55480},
  {db:'origen_edu_database',host:'127.0.0.1',port:55480},
  {db:'origen_coa_catalog_local',host:'127.0.0.1',port:5432},
 ]){
  const s=fixture(),db=fakeClient(s,identity);
  await assert.rejects(releaseSnapshotForLocalTesting(db,s,options),/isolated_catalog_database_required/);
  assert.equal(db.calls.length,1);
 }
});

test('release validates selected immutable digest before activation',async()=>{
 const s=fixture(),db=fakeClient(s);
 await assert.rejects(releaseForLocalTesting(db,{batchId:s.batch.id,evidence:{sourceSha256:s.batch.source_sha256,
  sourceReviewedAt:s.sourceReviewedAt,publication:{records:[{key:'selected',digest:'b'.repeat(64)}]}},validUntil:s.validUntil,reviewer:options.reviewer}),/selection_digest_mismatch/);
 assert.equal(db.calls.at(-1).sql,'ROLLBACK');
 assert.ok(!db.calls.some(c=>c.sql.startsWith('INSERT')));
});

test('opt-in loopback PostgreSQL: UC and exact CSU selection coexist, holds stay hidden and expired replacements do not fall back',
 {skip:process.env.COA_LOCAL_RELEASE_TEST!=='true'},async()=>{
 const local={host:'127.0.0.1',port:55480,user:'postgres',connectionTimeoutMillis:3000},database='origen_coa_catalog_release_test';
 const admin=new pg.Client({...local,database:'postgres'});await admin.connect();
 try{if(!(await admin.query('SELECT 1 FROM pg_database WHERE datname=$1',[database])).rowCount)await admin.query('CREATE DATABASE '+database);}finally{await admin.end();}
 const c=new pg.Client({...local,database});await c.connect();
 try{
  await c.query(await readFile(new URL('./postgres.sql',import.meta.url),'utf8'));
  await c.query(await readFile(new URL('./testing.sql',import.meta.url),'utf8'));
  const suffix=randomUUID(),uc=fixture({campus:'UC '+suffix}),csu=fixture({campus:'CSU '+suffix,keys:['kept','held']});
  await releaseSnapshotForLocalTesting(c,uc,options);
  // An unselected record exists in the immutable batch but never reaches the
  // restricted view. This also covers old imported batches with held rows.
  const complete=structuredClone(csu);
  complete.validUntil=new Date(Date.now()+60*86400000).toISOString();
  await releaseSnapshotForLocalTesting(c,complete,options);
  const newer=fixture({campus:csu.budgets[0].campus,keys:['kept','held']});
  const {importBatch}=await import('./postgres.mjs');
  await importBatch(c,{id:newer.batch.id,hash:newer.batch.source_sha256,version:newer.batch.importer_version,report:{},budgets:newer.budgets.map(b=>({key:b.budget_key,scenario:b.scenario_key,campus:b.campus,year:b.academic_year,bucket:b.bucket,flagged:b.flagged,total:b.published_cents,sum:b.components_cents,difference:b.difference_cents,payload:b.payload}))});
  await releaseForLocalTesting(c,{batchId:newer.batch.id,evidence:{sourceSha256:newer.batch.source_sha256,sourceReviewedAt:newer.sourceReviewedAt,
   publication:{records:newer.publication.records.filter(r=>r.key==='kept')}},validUntil:newer.validUntil,reviewer:options.reviewer});
  const rows=(await c.query('SELECT * FROM coa_catalog.testing_published WHERE campus=ANY($1::text[])',[[uc.budgets[0].campus,csu.budgets[0].campus]])).rows;
  assert.equal(rows.length,2);assert.ok(rows.some(r=>r.campus===uc.budgets[0].campus));assert.ok(!rows.some(r=>r.budget_key==='held'));
  assert.equal(rows.find(r=>r.batch_id===newer.batch.id).source_reviewed_at.toISOString(),newer.sourceReviewedAt);
  assert.equal((await releaseSnapshotForLocalTesting(c,uc,options)).alreadyReleased,true);
  // Advance the view's clock rather than updating immutable release records.
  // The newest expired selection must not expose a previously held old row.
  const sql=await readFile(new URL('./testing.sql',import.meta.url),'utf8');
  const future=new Date(Date.parse(newer.validUntil)+86400000).toISOString();
  assert.ok(Date.parse(complete.validUntil)>Date.parse(future),'older release remains valid during the advanced-clock check');
  await c.query(sql.replaceAll('now()',`'${future}'::timestamptz`));
  assert.equal((await c.query('SELECT 1 FROM coa_catalog.testing_published WHERE campus=$1',[csu.budgets[0].campus])).rowCount,0);
  await c.query(sql);
  // Defensive SQL selection also fails closed if an invalid explicit
  // manifest bypassed the validated release helper. It cannot revive a prior
  // release's rows. Only this dedicated test database receives raw fixtures.
  const malformed=fixture({campus:csu.budgets[0].campus});
  await importBatch(c,{id:malformed.batch.id,hash:malformed.batch.source_sha256,version:malformed.batch.importer_version,report:{},budgets:malformed.budgets.map(b=>({key:b.budget_key,scenario:b.scenario_key,campus:b.campus,year:b.academic_year,bucket:b.bucket,flagged:b.flagged,total:b.published_cents,sum:b.components_cents,difference:b.difference_cents,payload:b.payload}))});
  await c.query('INSERT INTO coa_catalog.test_releases(batch_id,evidence,valid_until,released_by,note) VALUES($1,$2,$3,$4,$5)',
   [malformed.batch.id,{publication:{records:[]}},malformed.validUntil,options.reviewer,'Invalid manifest fixture: must fail closed.']);
  assert.equal((await c.query('SELECT 1 FROM coa_catalog.testing_published WHERE campus=$1',[csu.budgets[0].campus])).rowCount,0);
  await c.query('SET ROLE origen_coa_catalog_test_reader');
  try{assert.equal((await c.query('SELECT 1 FROM coa_catalog.testing_published WHERE campus=$1',[uc.budgets[0].campus])).rowCount,1);
   await assert.rejects(c.query('SELECT * FROM coa_catalog.budgets'),/permission denied/);
   await assert.rejects(c.query('INSERT INTO coa_catalog.approvals DEFAULT VALUES'),/permission denied/);
  }finally{await c.query('RESET ROLE');}
 }finally{await c.end();}
});
