import test from 'node:test';
import assert from 'node:assert/strict';
import {voicePreparationEligible,voicePreparationTtlMs} from './voicePreparationPolicy.mjs';
import {createVoicePreparation} from './voicePreparation.mjs';

const ready={authenticated:true,subject:'fictional-parent',entry:{mode:'planning',profile:{id:'aiden'}},family:{cloud:true,loading:false,error:false,students:[{id:'aiden'}]}};
test('server-owned preparation is not blocked by a slow or failed browser history request',()=>{
 for(const history of [{loading:true,error:false},{loading:false,error:true}]){
  assert.equal(voicePreparationEligible({...ready,history}),true);
 }
 for(const input of [{...ready,authenticated:false},{...ready,subject:undefined},{...ready,entry:null},
  {...ready,entry:{...ready.entry,onboarding:true}},{...ready,entry:{...ready.entry,mode:'profile'}},
  ...[{cloud:false},{loading:true},{error:true},{students:[]}].map(change=>({...ready,family:{...ready.family,...change}}))]){
  assert.equal(voicePreparationEligible(input),false);
 }
});

for(const language of ['en','es'])test(`${language}: prepared students survive a longer intro without opening a model or mixing scopes`,async()=>{
 let now=0,loads=0;
 const p=createVoicePreparation({now:()=>now});
 const scope={mode:'planning',language,role:'parent',routeConversations:true,targetConfirmed:true};
 for(const studentId of ['aiden','elodie'])await p.warm('parent',{...scope,studentId},async()=>{loads++;return {preparedContextId:studentId};});
 now=180000;
 assert.equal(p.consumeReady('parent',{...scope,studentId:'aiden',targetConfirmed:false}),undefined);
 assert.equal(p.consumeReady('different-account',{...scope,studentId:'aiden'}),undefined);
 assert.equal(p.consumeReady('parent',{...scope,studentId:'aiden'}),'aiden');
 assert.equal(p.consumeReady('parent',{...scope,studentId:'elodie'}),'elodie');
 assert.equal(loads,2);
 await p.warm('parent',{...scope,studentId:'aiden'},async()=>({preparedContextId:'expires'}));
 now+=voicePreparationTtlMs+1;
 assert.equal(p.consumeReady('parent',{...scope,studentId:'aiden'}),undefined);
 p.clear();
});

test('idle refresh replaces a nearly expired opaque handle before the next call',async()=>{
 let now=0,loads=0;const p=createVoicePreparation({now:()=>now}),scope={studentId:'aiden'};
 const load=async()=>({preparedContextId:String(++loads)});
 await p.warm('parent',scope,load);now=voicePreparationTtlMs-35000;
 await p.warm('parent',scope,load);assert.equal(loads,1);
 now+=10000;await p.warm('parent',scope,load);assert.equal(loads,2);
 assert.equal(p.consumeReady('parent',scope),'2');p.clear();
});
test('a pending or failed idle refresh leaves the still-valid handle available without waiting',async()=>{
 for(const failed of [false,true]){
  let now=0,finish;const p=createVoicePreparation({now:()=>now}),scope={studentId:'aiden'};
  await p.warm('parent',scope,async()=>({preparedContextId:'ready'}));
  now=voicePreparationTtlMs-25000;
  const refreshing=p.warm('parent',scope,()=>new Promise((resolve,reject)=>{finish=failed?()=>reject(Error('offline')):()=>resolve({preparedContextId:'new'});}));
  await Promise.resolve();
  if(failed){finish();assert.equal(await refreshing,'ready');}
  assert.equal(p.consumeReady('parent',scope),'ready');
  if(!failed){finish();assert.equal(await refreshing,undefined,'consumption aborts the obsolete idle refresh');}
  p.clear();
 }
});
