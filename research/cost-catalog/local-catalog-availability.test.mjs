import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {localClient} from './postgres.mjs';
import {projectRecord} from './catalog.mjs';
import {createLocalCatalogProvider} from './local-provider.mjs';
import {processResearchJob} from '../../server/voice-research-worker.mjs';
import {voiceVisualCards} from '../../server/voice-visual-cards.mjs';
import {emptyResearchVisual,researchVisualReducer} from '../../src/researchVisualState.ts';
import {researchCostRows} from '../../src/researchCostRows.ts';

const enabled=process.env.COA_CSU_LOCAL_TEST==='true';
const env={NODE_ENV:'development',RESEARCH_WORKER_DATABASE_URL:'postgresql://origen_research_worker@127.0.0.1:55480/origen_decisions_local_20261107'};

test('selected local CSU data preserves UC and holds, with English/Spanish worker and table parity',{skip:!enabled},async t=>{
 const snapshot=JSON.parse(await readFile(new URL('./.local/csu-estimates-20261115/csu-snapshot.json',import.meta.url),'utf8'));
 const selection=JSON.parse(await readFile(new URL('./.local/csu-estimates-20261115/selection.json',import.meta.url),'utf8'));
 const c=await localClient();
 let provider;
 try{
  const rows=(await c.query('SELECT * FROM coa_catalog.testing_published')).rows;
  const csu=rows.filter(r=>snapshot.budgets.some(b=>b.budget_key===r.budget_key&&b.batch_id===r.batch_id));
  assert.equal(csu.length,776);assert.equal(rows.filter(r=>r.budget_key.startsWith('UC-')).length,491);
  assert.equal(rows.length,1267,'draft CSU rows never enter the runtime view');
  assert.equal(selection.held.length,43);
  assert.ok(selection.held.every(held=>!rows.some(r=>r.budget_key===held.budgetId)),'disputed IDs cannot leak from any older batch');
  assert.equal(new Set(csu.map(r=>r.campus)).size,23);
  const expected=new Map(snapshot.budgets.map(b=>[b.budget_key,b.record_digest]));
  assert.ok(csu.every(r=>expected.get(r.budget_key)===r.record_digest));
  assert.ok(csu.every(r=>new Date(r.source_reviewed_at).toISOString()===snapshot.sourceReviewedAt));
  assert.ok(csu.every(r=>new Date(r.valid_until).getTime()===Date.parse(snapshot.validUntil)));
  for(const language of ['en','es'])await t.test(`${language}: every selected CSU record keeps its amount and source limitations`,()=>{
   for(const row of csu){const result=projectRecord(row,language,{allowTesting:true});assert.ok(result,row.budget_key);
    assert.equal(result.voiceBrief.findings[0].budget.total,row.published_cents===null?null:Number(row.published_cents)/100);
    assert.ok(result.voiceBrief.findings[0].qualification);
   }
  });
  provider=await createLocalCatalogProvider(env);
  for(const language of ['en','es'])await t.test(`${language}: actual Berkeley and Sacramento tuition replies omit their living-cost totals`,async()=>{
   for(const [institution,amount,total] of [['UC Berkeley','18,214','49,692'],['California State University, Sacramento (Sacramento State)','9,656','40,904']]){
    const result=await provider.lookup({mode:'finance',language,institution,question:language==='en'?'Published California-resident undergraduate annual tuition and mandatory fees only, excluding estimated living expenses.':'Matrícula y cuotas obligatorias anuales publicadas para pregrado residente de California, excluyendo gastos de vida.'});
    assert.ok(result,institution);assert.equal(result.voiceBrief.findings[0].aspect,'tuition_fees');
    assert.ok(result.text.includes(amount));assert.ok(!result.text.includes(total));
    assert.deepEqual(result.parts,[{text:result.text}]);assert.equal(result.voiceBrief.nextStep,'');
   }
  });
  for(const language of ['en','es'])await t.test(`${language}: exact Sacramento wording uses the restricted database reader and preserves both UCs`,async()=>{
   let state=emptyResearchVisual;
   const names=language==='en'?['UC Berkeley','UC Davis','California State University, Sacramento (Sacramento State)']:
    ['Universidad de California en Berkeley','Universidad de California en Davis','Universidad Estatal de California en Sacramento (Sacramento State)'];
   const question=language==='en'?'2026-27 California-resident undergraduate cost of attendance renting off campus.':'Costo de asistencia 2026-27 para pregrado residente de California alquilando fuera del campus.';
   const samples=[];
   for(let index=0;index<names.length;index++){
    const institution=names[index],input={mode:'finance',language,institution,question};
    let claimed=false;const writes=[];
    const db={async query(sql,args){if(sql.includes('RETURNING id,input')){if(claimed)return {rows:[]};claimed=true;return {rows:[{id:`local-csu-${language}-${index}`,input}]};}writes.push({sql,args});return {rows:[{status:'running'}]};}};
    const start=performance.now();
    await processResearchJob(db,{}, {lookupCatalog:provider.lookup,log:()=>{},request:()=>assert.fail('catalog hit must not call OpenAI or search')});
    const result=writes.find(w=>w.sql.includes("status='completed'"))?.args[1];
    assert.ok(result,institution);assert.equal(result.catalogLocalTesting,true);
    assert.equal(result.researchDiagnostics.attempts.length,0);
    const id=`table-${language}-${index}`,reference=state.view;
    const visual=voiceVisualCards({emit:event=>{state=researchVisualReducer(state,{type:'receive',report:event.report,present:event.present});}});
    visual.trackResearch(id,question);
    visual.receiveResearch({id,status:'completed',question,result,query:{...input,requestKey:id,visualComparisonBaseId:reference,visualComparisonCampus:institution,confirmedHousingChoice:'renting'}});
    samples.push({campus:institution,workerAndDatabaseMs:Math.round(performance.now()-start),providerRequests:0});
   }
   const report=state.reports.find(r=>r.id===state.view);
   assert.equal(report.table.columns.length,3);
   const display=researchCostRows(report.table.rows,3,report.housingScenario);
   assert.deepEqual(display.find(r=>r.id==='total_budget').cells.map(c=>c.value),['$49,692','$44,760','$40,904']);
   assert.deepEqual(display.find(r=>r.id==='tuition_fees').cells.map(c=>c.value),['$18,214','$18,263','$9,656']);
   assert.ok(display.find(r=>r.id==='transportation').cells[0].value.includes('1,238'));
   console.log(JSON.stringify({language,samples,columns:3,providerRequests:0,recoveryRequests:0}));
  });
 }finally{await provider?.close();await c.end();}
});
