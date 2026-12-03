import test from 'node:test';
import assert from 'node:assert/strict';
import {voiceSession} from './profile-voice.mjs';
import {resolveScope,beforeScopeRequest,openingVoiceScope} from '../src/conversationScope.mjs';
test('opening selection confirms only the explicitly chosen visible student and preserves confirmed family scope',()=>{
 const waiting={id:'one',confirmed:false};
 assert.deepEqual(openingVoiceScope(waiting,'one','one'),{id:'one',confirmed:true});
 assert.equal(openingVoiceScope(waiting,'one'),waiting);
 assert.equal(openingVoiceScope(waiting,'two','one'),waiting);
 assert.equal(openingVoiceScope(waiting,'two','two'),waiting);
 const family={id:null,confirmed:true};
 assert.equal(openingVoiceScope(family,'one','one'),family);
});
const students=[{id:'one',name:'Sofia'},{id:'two',name:'Sofia'}];
test('unconfirmed parent sessions offer routing only and omit private history',()=>{
 for(const mode of ['finance','admissions','planning']){
  const session=voiceSession({role:'parent',mode,language:'en',routeConversations:true,students,profile:{name:'PRIVATE PROFILE'},memory:[{summary:'PRIVATE HISTORY'}]},{});
  assert.deepEqual(session.tools.map(t=>t.name),['request_conversation_target','set_conversation_language','end_conversation']);
  assert.deepEqual(session.tools[0].parameters.properties.scope.enum,['family','student:one','student:two']);
  assert.match(session.instructions,/duplicated|ambiguous/);
  assert.match(session.instructions,/spoken choice automatically/);
  assert.match(session.tools[0].description,/no on-screen confirmation is needed/);
  assert.doesNotMatch(session.instructions,/tell the parent to confirm the on-screen selection/);
  assert.doesNotMatch(session.instructions,/PRIVATE PROFILE|PRIVATE HISTORY/);
 }
});
test('confirmed family scope retains specialist tools and applies clear spoken switches automatically',()=>{
 const session=voiceSession({role:'parent',mode:'finance',language:'es',routeConversations:true,targetConfirmed:true,scopeRestart:true,studentId:null,students,profile:{}},{});
 assert.deepEqual(session.tools.map(t=>t.name),['lookup_education_planning','lookup_financial_aid','lookup_college_applications','request_conversation_target','set_conversation_language','highlight_binder_topics','end_conversation']);
 assert.match(session.instructions,/general family questions/);
 assert.match(session.instructions,/Do not say Hola, greet, introduce yourself/);
 assert.doesNotMatch(session.instructions,/first spoken word must be exactly Hola/);
});
test('target IDs are validated and switch utterances stay out of previous summaries',()=>{
 assert.equal(resolveScope('family',students),null);
 assert.equal(resolveScope('student:two',students),'two');
 assert.equal(resolveScope('student:foreign',students),undefined);
 assert.equal(resolveScope('Sofia',students),undefined);
 const turns=[{role:'user',text:'Costs for Sofia?'},{role:'assistant',text:'Discuss costs.'},{role:'user',text:'Now Mateo has different circumstances.'},{role:'assistant',text:'Please confirm Mateo.'}];
 assert.deepEqual(beforeScopeRequest(turns),turns.slice(0,2));
});

for(const language of ['en','es'])test(`${language} confirmed handoff carries the new stage and keeps the pending question`,()=>{const session=voiceSession({role:'parent',mode:'planning',language,routeConversations:true,targetConfirmed:true,scopeRestart:true,continuing:true,studentId:'elodie',students:[{id:'elodie',name:'Elodie'}],profile:{name:'Elodie',stage:'9th grade',interest:'Biology'}},{OPENAI_MODEL_VOICE:'gpt-live-1'});assert.match(session.instructions,/9th grade/);assert.match(session.instructions,/Biology/);assert.match(session.instructions,/answer the pending question from the new profile/);assert.match(session.instructions,/without re-asking supplied stage/);assert.match(session.instructions,/this scope description is context only and requests no opening question/);assert.match(session.instructions,/same call/);assert.doesNotMatch(session.instructions,/briefly acknowledge the target and invite the question/);});
