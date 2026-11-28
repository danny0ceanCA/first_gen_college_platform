import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {fixture} from './family-fixture.mjs';
import {retrievalFixture} from './history-retrieval-fixture.mjs';
import {createLinksRepository} from './account-links.mjs';
import {createSheetRepository,createSheetHandler,validateSheetRequest,sheetRequestByteLimit} from './workspace-sheets.mjs';
import {createTopicRepository} from './topic-notes.mjs';
import {createPlanRepository,validatePlan} from './plans.mjs';
import {createHistoryRepository} from './history.mjs';
import {createLifecycleRepository} from './account-lifecycle.mjs';
import {blankSheet,validateSheet,offerNetCost,offerPeriodsMatch,sheetHTML,sheetText} from '../src/workspaceSheets.mjs';
const student={id:'sofia',name:'Sofia',stage:'Community college',interest:'Art',goals:'Explore transfer while working.',gpa:'',color:'peach'};
async function setup(t){
 const f=await fixture();t.after(()=>f.pool.end());
 for(const file of ['031_topic_notebooks.sql','032_home_actions.sql','033_workspace_sheets.sql'])await f.pool.query((await readFile(new URL('./migrations/'+file,import.meta.url),'utf8')).replace('kind text NOT NULL CHECK','kind text NOT NULL CONSTRAINT origen_topic_notes_kind_check CHECK'));
 await f.run('owner',{action:'save-student',student});await f.run('other',{action:'save-student',student});await f.run('owner',{action:'save-student',student:{...student,id:'mateo'}});
 return {...f,repo:createSheetRepository(f.pool),notes:createTopicRepository(f.pool),history:createHistoryRepository(f.pool),plans:(subject,input)=>createPlanRepository(f.pool,{})(subject,validatePlan(input))};
}
const create=(studentId='sofia')=>({action:'create',studentId,id:crypto.randomUUID(),reviewed:true,sheet:{...blankSheet('meeting'),entries:[{kind:'question',text:'Which courses transfer?',done:false}]}});
test('a prepared worksheet uses the current linked academic goal and honors a cleared goal and unlink', {skip:!process.env.DATABASE_TEST_URL},async t=>{
 const f=await retrievalFixture();t.after(()=>f.close());
 const links=createLinksRepository(f.db),sheets=createSheetRepository(f.db);
 const link=(sub,body)=>f.as(sub,()=>links(sub,body));
 const goal=async(sub,id,includeGoal=true)=>(await f.as(sub,()=>sheets(sub,{action:'prepare',studentId:id,notes:[],actions:[],includeGoal,includeSources:false}))).goal;
 const profile={...student,id:'alex',goals:'Invitation-time goal'};
 await f.family('reader',{action:'save-student',student:profile});
 const invite=await link('reader',{action:'create',studentId:profile.id,role:'student'});
 const member=await link('other',{action:'accept',token:invite.token});
 const memberId=member.studentId;
 await f.family('reader',{action:'save-student',student:{...profile,goals:'Meta corregida por la familia'}});
 assert.equal(await goal('other',memberId),'Meta corregida por la familia');
 assert.equal(await goal('other',memberId,false),'');
 assert.equal(await goal('other','alex'),'');
 assert.equal(await goal('other',null),'');
 await f.family('reader',{action:'save-student',student:{...profile,goals:''}});
 assert.equal(await goal('other',memberId),'');
 await link('other',{action:'unlink',id:member.links.find(row=>row.studentId===memberId).id});
 await f.family('reader',{action:'save-student',student:{...profile,goals:'Private after unlink'}});
 assert.equal(await goal('other',memberId),'');
});

test('a reviewed multilingual sheet at the document limit survives fragmented save, reload and retry', {skip:!process.env.DATABASE_TEST_URL},async t=>{
 const f=await retrievalFixture();t.after(()=>f.close());const handler=createSheetHandler(f.db);
 const post=async(input,cutCharacter)=>{
  const bytes=Buffer.from(JSON.stringify(input)),split=bytes.indexOf(cutCharacter)+1;
  assert.ok(split>0);
  const req=Object.assign(Readable.from([bytes.subarray(0,split),bytes.subarray(split)]),{url:'/api/workspace-sheets',method:'POST',headers:{'content-type':'application/json'},origenAuthorized:true,origenIdentity:{sub:'reader'}});
  let status,result;
  await f.as('reader',()=>handler(req,{writeHead(code){status=code;},end(body){result=JSON.parse(body);}},()=>assert.fail('unexpected endpoint')));
  assert.equal(status,200,result?.error);return result.sheets;
 };
 const input=create('alex');
 input.sheet={...blankSheet('aid','es'),title:'¿Cuánto cuesta estudiar? 🎓',entries:Array.from({length:32},()=>({kind:'note',text:'学'.repeat(2000),done:false}))};
 input.sheet.offers=[{name:'Universidad del Valle',period:'2026–27',cost:29942.17,grants:1250,scholarships:null,loans:0,workStudy:null,url:''}];
 input.sheet.goal='Comparar "ayuda" y costos\nVerificar las condiciones.';
 const overflow=JSON.stringify(input.sheet).length-65000;
 assert.ok(overflow>0&&overflow<2000);
 input.sheet.entries.at(-1).text=input.sheet.entries.at(-1).text.slice(overflow);
 assert.equal(JSON.stringify(validateSheet(input.sheet)).length,65000);
 assert.throws(()=>validateSheet({...input.sheet,goal:input.sheet.goal+'x'}),{status:400});
 assert.ok(Buffer.byteLength(JSON.stringify(input))>120000);
 const saved=await post(input,'学');
 assert.deepEqual(saved[0].sheet,input.sheet);
 const retried=await post(input,'🎓');assert.equal(retried.length,1);assert.equal(retried[0].version,1);
 assert.deepEqual((await post({action:'load',studentId:'alex'},'a'))[0].sheet,input.sheet);
 const updated={...blankSheet('aid','es'),title:'Becas e inscripción 🎓'};
 const edit=await post({...input,action:'update',version:1,sheet:updated},'ó');
 assert.deepEqual(edit[0].sheet,updated);assert.equal(edit[0].version,2);
});
test('saved sheets enforce owner and exact scope, survive reload, and protect stale writes and deleted retries',async t=>{
 const {repo}=await setup(t),input=create();
 let data=await repo('owner',input);assert.equal(data.sheets.length,1);assert.equal(data.sheets[0].version,1);assert.equal((await repo('owner',input)).sheets.length,1);
 for(const [subject,studentId] of [['other','sofia'],['owner','mateo'],['owner',null]])assert.deepEqual((await repo(subject,{action:'load',studentId})).sheets,[]);
 await assert.rejects(repo('other',{action:'delete',studentId:'sofia',id:input.id,version:1}),{status:404});
 await assert.rejects(repo('owner',{action:'update',studentId:'mateo',id:input.id,version:1,sheet:input.sheet,reviewed:true}),{status:404});
 await assert.rejects(repo('owner',{...input,sheet:{...input.sheet,title:'Different retry'}}),{status:409});
 data=await repo('owner',{...input,action:'update',version:1,sheet:{...input.sheet,goal:'Updated goal'}});assert.equal(data.sheets[0].version,2);
 await assert.rejects(repo('owner',{...input,action:'update',version:1}),{status:409});
 await assert.rejects(repo('owner',{action:'delete',studentId:'sofia',id:input.id,version:1}),{status:409});
 await repo('owner',{action:'delete',studentId:'sofia',id:input.id,version:2});await assert.rejects(repo('owner',input),{status:409,message:'sheet_deleted'});
 await repo('owner',create(null));assert.equal((await repo('owner',{action:'load',studentId:null})).sheets.length,1);
});
test('preparation copies only explicitly selected saved records from the exact account and scope',async t=>{
 const {repo,notes,history,plans,pool}=await setup(t),noteId=crypto.randomUUID();
 const summary={id:'conversation',studentId:'sofia',mode:'planning',date:'2026-10-08T12:00:00Z',summary:'Maybe ask about transfer requirements.',sources:[{title:'ASSIST',url:'https://assist.org/',checkedAt:'2026-10-08T12:00:00Z'}]};await history('owner',{action:'save',item:summary});
 const owner=(await pool.query("SELECT id FROM origen_accounts WHERE auth0_subject='owner'")).rows[0].id;
 await pool.query("INSERT INTO origen_topic_notes(account_id,id,student_id,topic,kind,content,language,status,origin,source_summary_id,source_quote) VALUES($1,$2,'sofia','transfer','question','Maybe ask about transfer requirements.','en','saved','conversation','conversation','Maybe ask about transfer requirements.')",[owner,noteId]);
 const secret=crypto.randomUUID();await notes('owner',{action:'create',studentId:'sofia',id:secret,note:{topic:'costs',kind:'note',language:'en',content:'PRIVATE UNSELECTED NOTE'}});
 const plan=(await plans('owner',{action:'create',requestId:crypto.randomUUID(),plan:{studentId:'sofia',title:'Steps',goal:'',category:'transfer',status:'active',summaryIds:[],steps:[{id:'ask',title:'Meet counselor',action:'Discuss options.',notes:'',status:'complete',dueDate:'2026-12-01',sources:[{title:'Campus',url:'https://example.edu/'}]}]}})).plans[0];
 const input={action:'prepare',studentId:'sofia',notes:[{id:noteId,version:1}],actions:[{planId:plan.id,stepId:'ask',version:1}],includeGoal:false,includeSources:false};
 let data=await repo('owner',input);assert.equal(data.entries.length,2);assert.equal(data.entries[0].kind,'question');assert.equal(data.entries[1].done,true);assert.match(data.entries[1].text,/2026-12-01/);assert.equal(data.goal,'');assert.deepEqual(data.sources,[]);assert.doesNotMatch(JSON.stringify(data),/PRIVATE/);
 data=await repo('owner',{...input,includeGoal:true,includeSources:true});assert.equal(data.goal,student.goals);assert.equal(data.sources.length,2);assert.equal(data.sources[0].checkedAt,new Date(summary.date).toISOString());assert.equal(data.sources[1].checkedAt,null);
 for(const [subject,studentId] of [['other','sofia'],['owner','mateo'],['owner',null]])await assert.rejects(repo(subject,{...input,studentId}),{status:404});
 await assert.rejects(repo('owner',{...input,notes:[{id:noteId,version:2}]}),{status:409});
 await pool.query("UPDATE origen_topic_notes SET status='suggested' WHERE id=$1",[noteId]);await assert.rejects(repo('owner',input),{status:404});
 await pool.query("UPDATE origen_topic_notes SET status='saved' WHERE id=$1",[noteId]);
 const sheet=create();sheet.sheet.entries=data.entries;sheet.sheet.sources=data.sources;await repo('owner',sheet);
 await history('owner',{action:'delete',id:'conversation'});assert.equal((await repo('owner',{action:'load',studentId:'sofia'})).sheets[0].sheet.entries.length,2,'explicitly saved copies survive source removal');await assert.rejects(repo('owner',input),{status:404});
});
test('sheet validation bounds content, requires review, rejects unsafe sources and invalid financial amounts',()=>{
 const input=create();assert.deepEqual(validateSheetRequest({...input,accountId:'forged'}).sheet,input.sheet);assert.equal(validateSheetRequest({...input,accountId:'forged'}).accountId,undefined);
 for(const title of ['Private\u0000note','Unpaired\udc00'])assert.throws(()=>validateSheet({...input.sheet,title}),{status:400});
 for(const bad of [{...input,reviewed:false},{action:'load'},{...input,id:'bad'},{...input,sheet:{...input.sheet,sources:[{title:'Unsafe',url:'javascript:alert(1)',checkedAt:null}]}},{...input,sheet:{...input.sheet,entries:Array(41).fill(input.sheet.entries[0])}}])assert.throws(()=>validateSheetRequest(bad),{status:400});
 const offer={name:'College A',period:'2027–28',cost:25000,grants:5000,scholarships:3000,loans:5500,workStudy:2000,url:''};
 assert.equal(offerPeriodsMatch([offer,{...offer,period:'2028–29'}]),false);assert.equal(offerPeriodsMatch([offer,{...offer,period:''}]),false);assert.equal(offerPeriodsMatch([offer,{...offer}]),true);assert.match(sheetText({...blankSheet('aid'),offers:[{...offer,period:''}]}),/Attendance periods are missing/);assert.match(sheetHTML({...blankSheet('aid'),offers:[{...offer,period:''}]}),/Attendance periods are missing/);assert.equal(offerNetCost(offer),17000);assert.equal(offerNetCost({...offer,scholarships:null}),null);assert.equal(offerNetCost({...offer,cost:0,grants:0,scholarships:0}),0);
 for(const value of [null,42])assert.throws(()=>validateSheet({...blankSheet('aid'),offers:[value]}),{status:400});
 for(const amount of [-1,Infinity,NaN,1000001,1.005,'1000'])assert.throws(()=>validateSheet({...blankSheet('aid'),offers:[{...offer,cost:amount}]}),{status:400});
 const result=validateSheet({...blankSheet('aid'),offers:[offer]});assert.match(sheetText(result),/\$17,000.00/);assert.match(sheetText({...result,offers:[{...offer,cost:null}]}),/Not provided/);
 const es=sheetText({...blankSheet('aid','es'),offers:[{...offer,cost:100}]});assert.match(es,/La ayuda supera/);assert.match(es,/USD/);
 assert.throws(()=>validateSheetRequest({action:'prepare',studentId:'sofia',notes:[{id:crypto.randomUUID(),version:0}],actions:[],includeGoal:false,includeSources:false}),{status:400});
});
test('downloaded sheets escape content, exclude app data, preserve uncertainty, and require no remote assets',()=>{
 const sheet={...blankSheet('meeting','es'),title:'<script>alert(1)</script>',entries:[{kind:'question',text:'Quizás preguntar <img src=x onerror=alert(1)>',done:false}]};
 const html=sheetHTML(sheet);assert.doesNotMatch(html,/<script>|<img|onload=/);assert.match(html,/&lt;script&gt;/);assert.match(html,/Quizás preguntar/);assert.match(html,/default-src 'none'/);assert.match(html,/<html lang="es">/);assert.doesNotMatch(html,/auth0|studentId|account_id/);
});
test('account export includes sheets and receipts; account and student deletion remove saved sheet content',async t=>{
 const {repo,pool,run}=await setup(t);await repo('owner',create());await repo('owner',create(null));
 const lifecycle=createLifecycleRepository(pool),data=await lifecycle('owner',{action:'export'});assert.equal(data.workspaceSheets.length,2);assert.equal(data.workspaceSheetReceipts.length,2);
 await run('owner',{action:'delete-student',id:'sofia'});assert.equal((await pool.query('SELECT * FROM origen_workspace_sheets')).rows.length,1);
 await lifecycle('owner',{action:'delete',confirmation:'DELETE'});for(const table of ['origen_workspace_sheets','origen_workspace_sheet_receipts'])assert.equal((await pool.query(`SELECT * FROM ${table}`)).rows.length,0);
});
test('sheet HTTP endpoint requires authentication, rejects oversized bodies, and sanitizes server failures',async()=>{
 const handler=createSheetHandler(null);
 async function call(body,authorized=true){let status,headers,data;const req=Readable.from([body]);Object.assign(req,{url:'/api/workspace-sheets',method:'POST',headers:{'content-type':'application/json'},origenAuthorized:authorized,origenIdentity:{sub:'owner'}});await handler(req,{writeHead(s,h){status=s;headers=h;},end(text){data=JSON.parse(text);}},()=>assert.fail());return {status,headers,data};}
 assert.equal((await call('{}',false)).status,401);
 assert.equal((await call('x'.repeat(sheetRequestByteLimit+1))).status,413);
 assert.equal((await call('x'.repeat(sheetRequestByteLimit))).status,400);
 assert.equal((await call('{')).status,400);
 const result=await call(JSON.stringify({action:'load',studentId:null}));assert.equal(result.status,503);assert.equal(result.headers['Cache-Control'],'no-store');assert.deepEqual(result.data,{error:'sheets_unavailable'});
});
