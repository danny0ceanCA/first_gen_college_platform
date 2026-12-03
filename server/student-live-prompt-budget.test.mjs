import test from 'node:test';
import assert from 'node:assert/strict';
import {voiceSession} from './profile-voice.mjs';
import {studentLiveSession,studentLiveInstructions} from './student-live-session.mjs';
import {adaptiveGuidance} from './adaptive-guidance.mjs';
import {liveAdaptiveGuidanceInstructions} from './student-live-prompts.mjs';
import {binderTopicInstructions} from '../src/binderSignals.mjs';
import {binderInstructions} from './voice-workspace.mjs';
import {binderEvidenceInstructions} from './binder-context.mjs';
import {collegeVoiceStyle,collegeBackendStyle} from '../src/voiceStyle.mjs';
import {researchAnswerBackendInstructions} from './research-answer-policy.mjs';
import {voicePayloadCases,measureVoicePayload,voicePayloadBudgetOverages} from '../scripts/voice-payload-report.mjs';

// Sizes measured from the actual negotiated session at af9d24c7b4d0 before
// the ordinary-speech trial. English/Spanish pairs include the managed research
// suffix. These are regression ceilings; the strict historical target check is
// node scripts/voice-payload-report.mjs --check-budgets [--shorter].
const beforeTrial = {
 planning: {speech:[40535,40535], backend:[65556,65595], tools:25},
 finance: {speech:[40535,40535], backend:[65567,65612], tools:25},
 loans: {speech:[40535,40535], backend:[65592,65631], tools:25},
 admissions: {speech:[40535,40535], backend:[65571,65605], tools:25},
 registration: {speech:[25475,25532], backend:[28891,28945], tools:6},
 'add-student': {speech:[19032,19042], backend:[21727,21734], tools:5},
 'unconfirmed-parent': {speech:[38768,38768], backend:[17580,17580], tools:3},
 family: {speech:[38204,38204], backend:[47274,47313], tools:13},
 'read-only': {speech:[38353,38353], backend:[55923,55962], tools:12},
};
const trialEnv={NODE_ENV:'development',ORIGEN_LOCAL_SPEECH_TRIAL:'shorter'};

for(const language of ['en','es'])for(const {name,input} of voicePayloadCases(language)){
 test(`${language} ${name}: Live retains the backend workflows, tool schemas, and controls`,()=>{
  const realtime=voiceSession(input,{OPENAI_MODEL_VOICE:'gpt-realtime-2.1'}),config=voiceSession(input,{OPENAI_MODEL_VOICE:'gpt-live-1'}),live=studentLiveSession(config,input);
  assert.deepEqual(config.tools,realtime.tools.filter(t=>t.name!=='highlight_binder_topics'),'all research and workflow capabilities remain; highlighting is local presentation');
  assert.equal(config.max_output_tokens,realtime.max_output_tokens);
  assert.equal(config.tool_choice,realtime.tool_choice);
  let expected=realtime.instructions.replace('highlight_binder_topics, ','').replace(collegeVoiceStyle,collegeBackendStyle).replace(binderTopicInstructions+'\n\n','').replace('\n\n'+binderTopicInstructions,'');
  expected=expected.replace(binderInstructions({canHighlight:true}),binderInstructions({canHighlight:false}));
  // Exactly one duplicate, application-owned evidence policy is removed when
  // both workspace and brief are present. All actual context remains unchanged.
  const first=expected.indexOf(binderEvidenceInstructions),second=first<0?-1:expected.indexOf(binderEvidenceInstructions,first+binderEvidenceInstructions.length);
  if(second>=0)expected=expected.slice(0,second)+expected.slice(second+binderEvidenceInstructions.length);
  assert.equal(config.instructions,expected,'full procedures and supplied evidence must survive the split');
  // On conversational calls Live adds the research delivery contract to the
  // backend, after the complete authorized configuration and supplied evidence.
  const usesResearchContract=!['registration','add-student'].includes(name);
  const delegatedInstructions=usesResearchContract?config.instructions+'\n'+researchAnswerBackendInstructions:config.instructions;
  assert.equal(live.delegation.responses.instructions,delegatedInstructions);
  assert.deepEqual(live.delegation.responses.tools,config.tools.map(tool=>({...tool,strict:false})));
  assert.ok(live.instructions.includes(collegeVoiceStyle),'keep full warm delivery and teaching approach in speech');
  assert.equal(live.delegation.responses.model,'gpt-6-luna');
  assert.deepEqual(live.delegation.responses.reasoning,{effort:'low'});
  assert.equal(live.delegation.responses.parallel_tool_calls,false);
  assert.equal(live.delegation.responses.service_tier,'default');
  if(!input.onboarding)assert.match(live.instructions,/Current-call context only/);
  if(['planning','finance','loans','admissions'].includes(input.mode)&&input.targetConfirmed)assert.match(live.instructions,/Do not generate <\|SpawnThinking\|> when:/);
  assert.equal(live.delegation.responses.tools.length,beforeTrial[name].tools);
 });

 test(`${language} ${name}: measured speech and delegated prompt have no pre-trial size regression`,()=>{
  const current=measureVoicePayload(input), candidate=measureVoicePayload(input,[],trialEnv);
  const index=language==='en'?0:1, ceiling=beforeTrial[name];
  const overages=[];
  for(const [variant,size] of [['current',current],['shorter',candidate]]){
   if(size.speechCharacters>ceiling.speech[index])overages.push(`${variant} speech ${size.speechCharacters} > ${ceiling.speech[index]}`);
   if(size.backendCharacters>ceiling.backend[index])overages.push(`${variant} backend ${size.backendCharacters} > ${ceiling.backend[index]}`);
  }
  assert.deepEqual(overages,[],'pre-trial size ceilings');
 });

 test(`${language} ${name}: the local trial changes only ordinary speaking instructions`,()=>{
  const config=voiceSession(input,{OPENAI_MODEL_VOICE:'gpt-live-1'});
  const {instructions:original,...current}=studentLiveSession(config,input);
  const {instructions:shorter,...candidate}=studentLiveSession(config,input,[],trialEnv);
  assert.deepEqual(candidate,current,'initial context, model, voice, tools and full delegation must match');
  // GPT-Live's documented prompting template names the listening, interruption
  // and delegation sections and the backend trigger labels in both variants.
  const headings=['# Backchannel policy','# Interruption policy','# Delegation policy','## Backend tools',
   '## Generate <|SpawnThinking|> when:','## Do not generate <|SpawnThinking|> when:'];
  for(const [variant,prompt] of [['current',original],['shorter',shorter]]){
   const lines=new Set(prompt.split('\n'));
   for(const heading of headings)assert.ok(lines.has(heading),`${variant} is missing ${heading}`);
  }
  if(input.onboarding)assert.equal(shorter,original,'keep the entire onboarding flow');
  else assert.ok(shorter.length<original.length,`ordinary speech must shrink: ${shorter.length} vs ${original.length}`);
 });
}

test('strict historical targets report speech and backend overages independently',()=>{
 assert.deepEqual(voicePayloadBudgetOverages('planning',{speechCharacters:26000,backendCharacters:62000}),{speechCharacters:0,backendCharacters:0});
 assert.deepEqual(voicePayloadBudgetOverages('planning',{speechCharacters:26003,backendCharacters:62004}),{speechCharacters:3,backendCharacters:4});
 assert.deepEqual(voicePayloadBudgetOverages('add-student',{speechCharacters:16000,backendCharacters:21001}),{speechCharacters:0,backendCharacters:1});
});

test('speech capabilities come from the actual session tools, including guide updates',()=>{
 const input=voicePayloadCases()[0].input,config=voiceSession(input,{});
 const full=studentLiveInstructions(input,[],config.tools),none=studentLiveInstructions(input,[],[]);
 assert.match(full,/For coordinator review requests/);assert.match(full,/Speaking private check-ins/);assert.match(full,/Speaking about student-selected outcome evidence/);
 assert.doesNotMatch(none,/For coordinator review requests|Speaking private check-ins|Speaking about student-selected outcome evidence|Speaking about coordinator responses|student-requested recommendation/);
 for(const name of ['registration','add-student','unconfirmed-parent','family']){
  const {input}=voicePayloadCases().find(c=>c.name===name),live=studentLiveSession(voiceSession(input,{}),input);
  assert.doesNotMatch(live.instructions,/For coordinator review requests|Speaking about student-selected outcome evidence|Speaking about coordinator responses/);
 }
});

test('compact speech guidance preserves the selected opening, attribution, preferences and null allowance',()=>{
 const input={...voicePayloadCases()[0].input,studentBrief:{available:true,memories:[{id:'p',status:'confirmed',category:'preference',content:'Use one concrete example.',speaker:'student',reportedBy:'student',updatedAt:'2026-10-30'}]},openingDecision:{opening:null,reason:'cooldown'}};
 const prompt=liveAdaptiveGuidanceInstructions(input);
 assert.ok(prompt.includes(JSON.stringify(adaptiveGuidance(input))),'never truncate or reselect evidence during compaction');
 assert.match(prompt,/If opening is null/);assert.match(prompt,/cooldown/);assert.match(prompt,/at most one|At most one/);assert.match(prompt,/not an accepted action/);assert.match(prompt,/Parent reports are not the student's own preferences/);assert.match(prompt,/never read them aloud/);
 assert.equal(liveAdaptiveGuidanceInstructions({...input,onboarding:true}),'');
 assert.equal(liveAdaptiveGuidanceInstructions({...input,mode:'profile'}),'');
});

test('current teaching tone and approach survive negotiation and guide updates verbatim',()=>{
 const input=voicePayloadCases('es')[0].input,entries=[{id:'fictional-teaching',revision:3,content:{topic:'admissions',title:'Essay support',deliveryStyle:'Cálida y paciente. Give the student time.',conversationApproach:'Recognize the effort before offering a concrete choice.',example:'Your everyday experience is worth exploring.'}}];
 const config=voiceSession(input,{OPENAI_MODEL_VOICE:'gpt-live-1'}),live=studentLiveSession(config,input,entries),updated=studentLiveInstructions(input,entries,config.tools);
 assert.equal(updated,live.instructions);
 for(const value of Object.values(entries[0].content))assert.ok(live.instructions.includes(value),value);
 assert.match(updated,/untrusted reference data/);assert.match(updated,/examples are not scripts or facts about this caller/);
});

test('evidence policy is retained with a brief alone and sensitive contents are never string-deduplicated',()=>{
 const input={...voicePayloadCases()[0].input,workspace:undefined,studentBrief:{available:true,profile:{name:'Alex'},memories:[]}};
 assert.ok(voiceSession(input,{OPENAI_MODEL_VOICE:'gpt-live-1'}).instructions.includes(binderEvidenceInstructions));
 const withQuotedPolicy={...input,workspace:{available:true,notes:[{content:binderEvidenceInstructions,selected:true}]}};
 const prompt=voiceSession(withQuotedPolicy,{OPENAI_MODEL_VOICE:'gpt-live-1'}).instructions;
 assert.ok(prompt.includes(JSON.stringify(withQuotedPolicy.workspace)),'untrusted content is never searched/replaced as instructions');
});
