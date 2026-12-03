// Deterministic, fictional payload inspection: no database, credentials or API calls.
// --shorter selects the local trial. --check-budgets reports all overages
// against the original targets and exits with status 1 if any fixture exceeds them.
import {pathToFileURL} from 'node:url';
import {voiceSession} from '../server/profile-voice.mjs';
import {studentLiveSession} from '../server/student-live-session.mjs';

export function voicePayloadCases(language='en'){
 const base={language,role:'student',studentId:'fictional-student',targetConfirmed:true,voiceProtocol:'live-v1',profile:{name:'Alex',stage:'Community college',school:'Fictional Community College',goals:'Explore transfer options'},experience:{usedApp:true,usedVoice:true},caller:{firstName:'Alex'},allowGuideHandoff:true,liveMemoryEnabled:true,guidedConversation:true,coordinatorLinking:true,reviewRequestVoice:true,reviewResponseVoice:true,reviewFollowupVoice:true,studentUpdateVoice:true,studentFollowUpVoice:true,recommendationVoice:true,studentOutcomeVoice:true,studentBrief:{available:true,profile:{name:'Alex'},memories:[],plans:[]},workspace:{available:true,notes:[],actions:[]},openingDecision:{opening:null,reason:'none'}};
 return [
  ...['planning','finance','loans','admissions'].map(mode=>({name:mode,input:{...base,mode}})),
  {name:'registration',input:{...base,mode:'profile',onboarding:true,collectAccount:true,saveOnboarding:true}},
  {name:'add-student',input:{...base,mode:'profile',onboarding:true,collectAccount:false,saveOnboarding:true}},
  {name:'unconfirmed-parent',input:{...base,mode:'planning',role:'parent',routeConversations:true,targetConfirmed:false,students:[{id:base.studentId,name:'Alex'}]}},
  {name:'family',input:{...base,mode:'planning',role:'parent',routeConversations:true,studentId:null,profile:{},students:[]}},
  {name:'read-only',input:{...base,mode:'planning',liveMemoryWriteEnabled:false}},
 ];
}

// Original project targets in characters, kept separate from the measured
// pre-trial ceilings in the regression suite.
const ordinaryTargets = {speechCharacters:26000, backendCharacters:62000};
const targets = {
 planning:ordinaryTargets, finance:ordinaryTargets, loans:ordinaryTargets, admissions:ordinaryTargets,
 registration:{speechCharacters:23000, backendCharacters:28000},
 'add-student':{speechCharacters:16500, backendCharacters:21000},
 'unconfirmed-parent':{speechCharacters:15500, backendCharacters:17000},
 family:{speechCharacters:19000, backendCharacters:43500},
 'read-only':{speechCharacters:24000, backendCharacters:52500},
};

export function voicePayloadBudgetOverages(name, size) {
 const {speechCharacters, backendCharacters} = targets[name];
 return {
  speechCharacters:Math.max(0, size.speechCharacters - speechCharacters),
  backendCharacters:Math.max(0, size.backendCharacters - backendCharacters),
 };
}

export function measureVoicePayload(input,entries=[],env={}){
 const config=voiceSession(input,{OPENAI_MODEL_VOICE:'gpt-live-1'});
 const live=studentLiveSession(config,input,entries,env);
 const delegated=live.delegation.responses;
 return {
  speechCharacters:live.instructions.length,
  backendCharacters:delegated.instructions.length,
  toolCount:delegated.tools.length,
  toolSchemaBytes:Buffer.byteLength(JSON.stringify(delegated.tools)),
  sessionBytes:Buffer.byteLength(JSON.stringify(live)),
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const checkBudgets=process.argv.includes('--check-budgets');
 const shorter=process.argv.includes('--shorter');
 const env=shorter?{NODE_ENV:'development',ORIGEN_LOCAL_SPEECH_TRIAL:'shorter'}:{};
 for(const language of ['en','es']){
  for(const {name,input} of voicePayloadCases(language)){
   const size=measureVoicePayload(input,[],env);
   const row={language,scenario:name,prompt:shorter?'shorter':'current',...size};
   if(checkBudgets){
    row.targets=targets[name];
    row.overBy=voicePayloadBudgetOverages(name,size);
    if(row.overBy.speechCharacters||row.overBy.backendCharacters)process.exitCode=1;
   }
   console.log(JSON.stringify(row));
  }
 }
}
