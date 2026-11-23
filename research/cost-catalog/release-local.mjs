import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {localClient,importBatch,digest} from './postgres.mjs';

function selectedManifest(evidence){
 if(!Object.hasOwn(evidence,'publication'))return null;
 const records=evidence.publication?.records;
 if(!Array.isArray(records)||!records.length||new Set(records.map(r=>r?.key)).size!==records.length||
  records.some(r=>!r?.key||!/^[a-f0-9]{64}$/.test(r.digest)))throw Error('invalid_local_test_selection');
 return records;
}

// Selected public catalog snapshots only; never application/student data or a
// remote URL. The separate opt-in test DB keeps rehearsals off the mic catalog.
export async function releaseSnapshotForLocalTesting(client,snapshot,{reviewer,note}={}){
 if(!reviewer?.trim()||!note?.trim()||snapshot?.version!==1||!snapshot.batch?.id||!snapshot.batch.source_sha256||
  !Array.isArray(snapshot.budgets)||!snapshot.budgets.length||!Array.isArray(snapshot.items)||
  !Number.isFinite(Date.parse(snapshot.sourceReviewedAt))||!Number.isFinite(Date.parse(snapshot.validUntil))||
  Date.parse(snapshot.validUntil)<=Math.max(Date.now(),Date.parse(snapshot.sourceReviewedAt)))throw Error('invalid_local_test_snapshot');
 const records=selectedManifest({publication:snapshot.publication});
 if(records.length!==snapshot.budgets.length||new Set(snapshot.budgets.map(b=>b.budget_key)).size!==snapshot.budgets.length||
  snapshot.budgets.some(b=>b.batch_id!==snapshot.batch.id||b.bucket==='invalid'||!Array.isArray(b.payload?.items)||digest(b.payload)!==b.record_digest||
   !records.some(r=>r.key===b.budget_key&&r.digest===b.record_digest))||
  snapshot.items.some(i=>i.batch_id!==snapshot.batch.id||!snapshot.budgets.some(b=>b.budget_key===i.budget_key&&
   b.payload.items.some(p=>p.key===i.item_key&&digest(p)===digest(i.payload)))))throw Error('invalid_local_test_snapshot');
 // All line items must round-trip through the existing immutable importer.
 if(snapshot.items.length!==snapshot.budgets.reduce((n,b)=>n+b.payload.items.length,0)||
  new Set(snapshot.items.map(i=>i.item_key)).size!==snapshot.items.length)throw Error('invalid_local_test_snapshot');
 const held=new Set([...(snapshot.reviewEvidence?.held||[]).map(r=>r.budgetId),...(snapshot.reviewEvidence?.estimateReview?.disputedBudgetIds||[])]);
 if(records.some(r=>held.has(r.key)))throw Error('held_local_test_record_selected');
 const identity=(await client.query('SELECT current_database() AS db,inet_server_port() AS port,host(inet_server_addr()) AS host')).rows[0];
 if(identity?.host!=='127.0.0.1'||identity.port!==55480||
  !['origen_coa_catalog_local','origen_coa_catalog_release_test'].includes(identity.db))throw Error('isolated_catalog_database_required');
 const batch={id:snapshot.batch.id,hash:snapshot.batch.source_sha256,version:snapshot.batch.importer_version,report:snapshot.batch.report,
  budgets:snapshot.budgets.map(b=>({key:b.budget_key,scenario:b.scenario_key,campus:b.campus,year:b.academic_year,bucket:b.bucket,
   flagged:b.flagged,total:b.published_cents,sum:b.components_cents,difference:b.difference_cents,payload:b.payload}))};
 const imported=await importBatch(client,batch);
 const released=await releaseForLocalTesting(client,{batchId:batch.id,validUntil:snapshot.validUntil,reviewer,note,
  evidence:{...snapshot.reviewEvidence,sourceSha256:batch.hash,sourceReviewedAt:snapshot.sourceReviewedAt,publication:snapshot.publication}});
 return {...released,...imported,records:records.length};
}

export async function releaseForLocalTesting(client,{batchId,evidence,validUntil,reviewer,note}){
 if(!reviewer?.trim()||Date.parse(validUntil)<=Date.now()||!Number.isFinite(Date.parse(validUntil)))throw Error('local_test_release_review_required');
 const selected=selectedManifest(evidence);
 if(selected&&(!Number.isFinite(Date.parse(evidence.sourceReviewedAt))||Date.parse(evidence.sourceReviewedAt)>=Date.parse(validUntil)))throw Error('local_test_source_review_required');
 await client.query('BEGIN');
 try{
  const batch=(await client.query('SELECT source_sha256 FROM coa_catalog.batches WHERE id=$1',[batchId])).rows[0];
  if(!batch||batch.source_sha256!==evidence.sourceSha256)throw Error('test_release_workbook_hash_mismatch');
  const budgets=(await client.query('SELECT budget_key,campus,record_digest,bucket FROM coa_catalog.budgets WHERE batch_id=$1',[batchId])).rows;
  if(selected&&selected.some(r=>!budgets.some(b=>b.budget_key===r.key&&b.record_digest===r.digest&&b.bucket!=='invalid')))throw Error('local_test_selection_digest_mismatch');
  const seen=new Set();
  for(const row of evidence.reviewNotes||[]){
   const id=row.values?.['Budget ID'],record=budgets.find(r=>r.budget_key===id);
   if(!record||seen.has(id)||record.campus!==row.values.Campus)throw Error('review_note_identity_mismatch');
   seen.add(id);
  }
  const previous=(await client.query('SELECT evidence FROM coa_catalog.test_releases WHERE batch_id=$1',[batchId])).rows[0];
  if(previous){
   if(JSON.stringify(previous.evidence)!==JSON.stringify(JSON.parse(JSON.stringify(evidence)))){
    // PostgreSQL jsonb normalizes object-key order; compare through jsonb.
    const equal=(await client.query('SELECT evidence=$2::jsonb AS equal FROM coa_catalog.test_releases WHERE batch_id=$1',[batchId,evidence])).rows[0]?.equal;
    if(!equal)throw Error('test_release_evidence_conflict');
   }
   await client.query('COMMIT');return {alreadyReleased:true};
  }
  await client.query('INSERT INTO coa_catalog.test_releases(batch_id,evidence,valid_until,released_by,note) VALUES($1,$2,$3,$4,$5)',[batchId,evidence,validUntil,reviewer,note||'User authorized local testing with explicit caveats. Workbook review claims are retained as claims, not automatic official verification. Missing amounts stay null. Production approval is unchanged.']);
  await client.query('COMMIT');return {released:budgets.length,reviewNotes:seen.size,productionApprovals:0};
 }catch(error){await client.query('ROLLBACK');throw error;}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const client=await localClient();try{
  await client.query(await readFile(new URL('./testing.sql',import.meta.url),'utf8'));
  const evidence=JSON.parse(await readFile(process.argv[3],'utf8'));
  console.log(JSON.stringify(await releaseForLocalTesting(client,{batchId:process.argv[2],evidence,reviewer:'Daniel: local testing authorized in chat',validUntil:new Date(Date.now()+30*86400000).toISOString()})));
 }finally{await client.end();}
}
