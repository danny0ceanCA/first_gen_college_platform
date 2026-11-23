import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {retrievalFixture} from './history-retrieval-fixture.mjs';
import {createProfileVoiceHandler} from './profile-voice.mjs';

test('English/Spanish brief preparation and selection skip broad search; focused recall and freshness still work',
 {skip:!process.env.DATABASE_TEST_URL},async t=>{
 const f=await retrievalFixture(),events=[];let queryCount=0;
 const db={connect:async()=>{const c=await f.db.connect();return {...c,query:async(...args)=>{queryCount++;return c.query(...args);}};}};
 const env={OPENAI_API_KEY:'synthetic',ORIGEN_VOICE_PREPARATION:'true',ORIGEN_PERSONALIZATION_MODE:'on'};
 const handler=createProfileVoiceHandler(env,()=>{throw Error('no provider calls permitted');},event=>events.push(event),db);
 const base={action:'update-guide',mode:'planning',voiceProtocol:'live-v1',studentId:'alex',role:'parent',targetConfirmed:true,routeConversations:true};
 async function call(body,sub='reader'){
  events.length=0;queryCount=0;let status,data,headers;
  const req=Object.assign(Readable.from([JSON.stringify({...base,...body})]),{url:'/api/profile-voice',method:'POST',headers:{'content-type':'application/json'},origenAuthorized:true,origenIdentity:{sub}});
  await f.as(sub,()=>handler(req,{writeHead(s,h){status=s;headers=h;},end(s){data=JSON.parse(s);}},()=>{}));
  assert.equal(status,200,JSON.stringify(data));return {data,headers,queries:queryCount,events:[...events]};
 }
 try{
  await f.save('recent','The parent says Alex wants a quieter campus.');
  for(const [language,question]of [['en','What did we discuss about a quieter campus?'],['es','¿Qué hablamos sobre un campus más tranquilo?']]){
   const cold=await call({language});
   assert.equal(cold.events.some(e=>e.contextStage==='retrieval'),false);
   assert.match(JSON.stringify(cold.data.session.liveContext),/quieter campus/);
   const prepared=await call({language,action:'prepare'});assert.ok(prepared.data.preparedContextId);
   const warm=await call({language,preparedContextId:prepared.data.preparedContextId});
   assert.match(warm.headers['Server-Timing'],/preparation;desc="hit"/);
   assert.equal(warm.events.find(e=>e.event==='voice.context_preparation')?.preparationReason,'ready');
   assert.ok(warm.queries<cold.queries,`${warm.queries} should be less than ${cold.queries}`);
   assert.deepEqual(warm.data.session.liveContext,cold.data.session.liveContext);
   const targeted=await call({language,continuity:[{role:'user',text:question}]});
   assert.ok(targeted.events.some(e=>e.contextStage==='retrieval'&&e.outcome==='completed'));
   const focused=await call({language,workspaceFocus:{kind:'topic',studentId:'alex',topic:'options'}});
   assert.ok(focused.events.some(e=>e.contextStage==='retrieval'));
   const stale=await call({language,action:'prepare'});
   await f.family('reader',{action:'save-student',student:{id:'alex',name:'Alex',stage:'Community college',interest:'NEW_CONFIRMED_GOAL',gpa:'',color:'peach'}});
   const refreshed=await call({language,preparedContextId:stale.data.preparedContextId});
   assert.equal(refreshed.events.find(e=>e.event==='voice.context_preparation')?.preparationReason,'context_changed');
   assert.match(JSON.stringify(refreshed.data.session.liveContext),/NEW_CONFIRMED_GOAL/);
   const neutral=await call({language,studentId:undefined,targetConfirmed:false,action:'prepare'});
   assert.ok(neutral.data.preparedContextId);
   const unrelated=await call({language,studentId:'sam'});
   assert.doesNotMatch(JSON.stringify(unrelated.data.session.liveContext),/quieter campus|NEW_CONFIRMED_GOAL/);
   t.diagnostic(`${language}: isolated context queries cold=${cold.queries}, prepared=${warm.queries}; focused recall retained`);
  }
 }finally{await f.close();}
});
