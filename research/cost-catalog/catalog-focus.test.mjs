import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalCostLookup} from './local-provider.mjs';
import {processResearchJob} from '../../server/voice-research-worker.mjs';

function fixture(){
 const values=[['Tuition and mandatory fees',1821400],['Housing',1438600],['Food',614400],['Books and supplies',134200],['Transportation',123800],['Personal expenses',330200],['Health insurance',506600]];
 return {campus:'UC Berkeley',academic_year:'2026-27',bucket:'reconciled',flagged:false,published_cents:4969200,test_publication:true,
  source_reviewed_at:'2026-11-15T00:00:00Z',valid_until:'2099-01-01T00:00:00Z',payload:{
   raw:{College:'UC Berkeley','Academic year':'2026-27','Student level':'Undergraduate','Program / degree':'General undergraduate',Residency:'California resident',Housing:'Off-campus apartment',
    'Normalized cohort key':'2026-27','Entering cohort / applies to':'2026-27','Budget period':'Academic year',Currency:'USD','Official source URL':'https://financialaid.berkeley.edu/fictional-fixture','Source checked':'2026-11-12'},
   normalized:{housing:'renting'},items:values.map(([category,amount],i)=>({key:'i'+i,role:'Included component',amount,raw:{Category:category,'Original source label':category,
    'Conditions / notes':i===0?'Annual tuition and mandatory fees; health insurance is separate.':i===6?'Waivable with equivalent coverage.':''}}))}};
}
const question=language=>language==='es'?'Para UC Berkeley, indica la matrícula y cuotas obligatorias anuales para pregrado residente de California, excluyendo los gastos de vivienda y alimentación. Usa la referencia publicada y conserva sus limitaciones.':
 'For UC Berkeley, identify the published undergraduate California resident tuition and mandatory fees billed directly, excluding estimated living expenses. Report only verified direct charges and limitations. Use the latest officially published academic-year benchmark and identify its year.';

for(const language of ['en','es'])test(`${language}: focused catalog text, brief and worker result agree without another lookup`,async()=>{
 const row=fixture(),lookup=createLocalCostLookup({query:async()=>({rows:[row]})});
 const input={mode:'finance',language,institution:'UC Berkeley',question:question(language)};
 const result=await lookup(input);
 assert.ok(result);assert.equal(result.voiceBrief.findings.length,1);
 const finding=result.voiceBrief.findings[0];
 assert.equal(finding.aspect,'tuition_fees');assert.ok(finding.budget==null);
 for(const text of [result.text,result.parts[0].text,result.voiceBrief.answer,finding.answer]){
  assert.match(text,/18,214/);assert.match(text,/2026-27/);assert.doesNotMatch(text,/49,692|14,386|6,144/);
 }
 assert.match(finding.qualification,/health insurance is separate/);
 assert.match(finding.qualification,language==='es'?/subtotal de matrícula|otros cargos/:/subtotal only|separately listed charges/);
 assert.equal(result.voiceBrief.nextStep,'');assert.equal(result.catalogAdditionalDetails,undefined);
 let claimed=false;const writes=[];
 const db={async query(sql,args){if(sql.includes('RETURNING id,input')){if(claimed)return {rows:[]};claimed=true;return {rows:[{id:'focused-catalog-'+language,input}]};}writes.push({sql,args});return {rows:[{status:'running'}]};}};
 await processResearchJob(db,{}, {log:()=>{},lookupCatalog:lookup,request:()=>assert.fail('catalog tuition needs no paid provider or recovery')});
 const saved=writes.find(w=>w.sql.includes("status='completed'"))?.args[1];
 assert.ok(saved);assert.match(saved.text,/18,214/);assert.doesNotMatch(saved.text,/49,692/);
 assert.equal(saved.researchDiagnostics.attempts.length,0);
 assert.deepEqual(saved.researchTask.requirements.map(r=>r.key),['tuition_fees']);
 assert.equal(saved.voiceBrief.findings[0].status,'partial','workbook limitations must not turn into verified coverage');
});

test('focused comparison does not reintroduce retained living-cost totals',async()=>{
 const lookup=createLocalCostLookup({query:async()=>({rows:[fixture()]})});
 const result=await lookup({mode:'finance',language:'en',institution:'UC Berkeley',question:question('en'),comparisonAddition:true,
  reusedEvidence:[{institution:'UC Davis',coverage:'verified',sources:[],findings:[{subject:'UC Davis',aspect:'total_budget',status:'verified',answer:'USD $44,760.',qualification:'Before aid.'}]}]});
 assert.ok(result);assert.equal(result.voiceBrief.findings.length,1);assert.doesNotMatch(result.text,/44,760|49,692/);
});

for(const language of ['en','es'])test(`${language}: explicit COA plus fees retains the entire structured budget`,async()=>{
 const lookup=createLocalCostLookup({query:async()=>({rows:[fixture()]})});
 const result=await lookup({mode:'finance',language,institution:'UC Berkeley',question:language==='es'?'Costo total de asistencia y matrícula y cuotas anuales, residente de California alquilando fuera del campus.':'California-resident annual cost of attendance and tuition and mandatory fees, renting off campus.'});
 const budget=result?.voiceBrief.findings[0].budget;
 assert.equal(budget?.total,49692);assert.equal(budget.components.length,7);
 assert.equal(budget.components.find(c=>c.key==='transportation').amount,1238);
});

test('a missing fee amount cannot become a tuition answer or an invented total',async()=>{
 const row=fixture();row.payload.items[0].amount=null;
 const lookup=createLocalCostLookup({query:async()=>({rows:[row]})});
 assert.equal(await lookup({mode:'finance',language:'en',institution:'UC Berkeley',question:question('en')}),null);
});

for(const language of ['en','es'])test(`${language}: a named UCSF program uses the same focused tuition projection`,async()=>{
 const row=fixture();row.campus='UC San Francisco';row.payload.raw['Program / degree']='Biomedical Imaging';
 const lookup=createLocalCostLookup({query:async()=>({rows:[row]})});
 const result=await lookup({mode:'finance',language,institution:'UC San Francisco',question:language==='es'?'UC San Francisco Biomedical Imaging matrícula y cuotas obligatorias solamente, excluyendo gastos de vida.':'UC San Francisco Biomedical Imaging tuition and mandatory fees only, excluding living expenses.'});
 assert.ok(result);assert.equal(result.voiceBrief.findings[0].aspect,'tuition_fees');
 assert.match(result.text,/18,214/);assert.doesNotMatch(result.text,/49,692|14,386|Total unverified/);
 assert.deepEqual(result.parts,[{text:result.text}]);
 row.payload.items[0].amount=null;
 assert.equal(await lookup({mode:'finance',language,institution:'UC San Francisco',question:language==='es'?'Biomedical Imaging matrícula y cuotas obligatorias solamente.':'Biomedical Imaging tuition and mandatory fees only.'}),null,'missing program tuition cannot fall back to its living-cost total');
});
