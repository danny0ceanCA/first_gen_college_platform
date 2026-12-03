import {notifyMemoryContext} from './memoryContext.mjs';
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {useAuth0} from '@auth0/auth0-react';
import {apiFetch} from './api';
import {browserPrivacy} from './browserPrivacy.mjs';
import {withRequestDeadline} from './requestDeadline.mjs';
import {loadLocal,saveLocal,type StudentProfile} from './planning';

export type Account={firstName:string;email:string;role?:'parent'|'student';welcomeHeard?:boolean;usedVoice?:boolean};
type Family={account:Account;students:StudentProfile[];supportsVoiceStudentSelection?:boolean;returningUser?:boolean;recordVoiceExperience?:(welcomeHeard:boolean)=>Promise<void>};
type Store=Family&{cloud:boolean;loading:boolean;error:boolean;errorCode:string;saving:boolean;reload:()=>void;completeOnboarding:(firstName:string,role:'parent'|'student',student?:StudentProfile,onboardingAttemptId?:string)=>Promise<boolean>;saveAccount:(account:Account)=>Promise<boolean>;saveStudent:(student:StudentProfile)=>Promise<boolean>;removeStudent:(id:string)=>Promise<boolean>};
const Context=createContext<(Store&{openingStudentId?:string;chooseOpeningStudent:(studentId?:string)=>void})|null>(null);
export function useFamily(){const store=useContext(Context);if(!store)throw new Error('FamilyProvider is required');return store;}

export function FamilyProvider({children,previewStudents}:{children:ReactNode;previewStudents:StudentProfile[]}){
 const {isAuthenticated,user,getAccessTokenSilently}=useAuth0();
 const cloud=isAuthenticated&&!!user?.sub;
 const [privacyLease]=useState(()=>browserPrivacy.capture());
 const scope=cloud?`origen.user.${user!.sub}`:'camino';
 const accountKey=cloud?`origen.account.${user!.sub}`:'origen.account-preview.v1';
 const [visitedBefore]=useState(()=>loadLocal<boolean>(`${scope}.visited.v1`,false)===true);
 useEffect(()=>{saveLocal(`${scope}.visited.v1`,true);},[scope]);
 const [family,setFamily]=useState<Family>(()=>({account:loadLocal<Account>(accountKey,{firstName:'',email:''}),students:loadLocal<StudentProfile[]>(`${scope}.students.v1`,cloud?[]:previewStudents)}));
 // Only an explicit chooser action in this account's current workspace can start
 // a call in student scope. The default/restored navigation tab is independent.
 const [openingChoice,setOpeningChoice]=useState<{subject:string;studentId:string}>();
 useEffect(()=>browserPrivacy.subscribe(event=>{
  if(event.type==='end')setOpeningChoice(undefined);
  if(event.type==='forget'&&event.target?.studentRemoved)setOpeningChoice(choice=>choice?.studentId===event.target?.studentId?undefined:choice);
 }),[]);
 const [loading,setLoading]=useState(cloud),[error,setError]=useState(false),[saving,setSaving]=useState(false),[attempt,setAttempt]=useState(0);
 const [errorCode,setErrorCode]=useState('');
 const canChoose=cloud&&!loading&&!error&&family.supportsVoiceStudentSelection===true;
 const openingStudentId=canChoose&&openingChoice?.subject===user?.sub&&family.students.some(student=>student.id===openingChoice?.studentId)?openingChoice?.studentId:undefined;
 function chooseOpeningStudent(studentId?:string){
  setOpeningChoice(canChoose&&studentId&&user?.sub&&family.students.some(student=>student.id===studentId)?{studentId,subject:user.sub}:undefined);
 }
 const busy=useRef(false);
 async function request(operation:Record<string,unknown>,signal?:AbortSignal):Promise<Family>{
  return withRequestDeadline(async requestSignal=>{
  privacyLease.assert();
  const token=await getAccessTokenSilently();
  privacyLease.assert();requestSignal.throwIfAborted();
  const response=await apiFetch('/api/family',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...(typeof operation.onboardingAttemptId==='string'?{'X-Origen-Operation':operation.onboardingAttemptId}:{})},body:JSON.stringify(operation),signal:requestSignal});
  const result=await response.json();
  privacyLease.assert();requestSignal.throwIfAborted();
  if(!response.ok||!Array.isArray(result.students)||!result.account)throw new Error(result.error||'family_unavailable');
  return result;
  },{signal:signal?AbortSignal.any([signal,privacyLease.signal]):privacyLease.signal});
 }
 useEffect(()=>{
  if(!cloud)return;
  const controller=new AbortController();let active=true;
  setLoading(true);setError(false);
  void (async()=>{
   let next=await request({action:'load'},controller.signal);
   // Only this authenticated user's old records are eligible; preview data stays local.
   const localStudents=loadLocal<StudentProfile[]>(`${scope}.students.v1`,[]);
   const localAccount=loadLocal<Account>(accountKey,{firstName:'',email:''});
   if(localStudents.length||localAccount.firstName||localAccount.email){
    next=await request({action:'import',source:'web',account:{firstName:localAccount.firstName||'',email:localAccount.email||'',...(localAccount.role?{role:localAccount.role}:{})},students:localStudents},controller.signal);
   }
   if(active)setFamily(next);
  })().catch(()=>{if(active)setError(true);}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;controller.abort();};
 },[cloud,scope,accountKey,attempt]); // Provider remounts when the Auth0 identity changes.
 async function mutate(operation:Record<string,unknown>,next:Family){
  if(busy.current||loading)return false;
  busy.current=true;setSaving(true);setError(false);setErrorCode('');
  try{
   if(cloud)setFamily(await request(operation));
   else{
    if(!saveLocal(`${scope}.students.v1`,next.students)||!saveLocal(accountKey,next.account))throw new Error('local_save_failed');
    setFamily(next);
   }
   return true;
  }catch(cause){setErrorCode(cause instanceof Error?cause.message:'family_unavailable');setError(true);return false;}
  finally{busy.current=false;setSaving(false);}
 }
 async function recordVoiceExperience(welcomeHeard:boolean){
  if(cloud){const next=await request({action:welcomeHeard?'welcome-heard':'voice-used'});setFamily(previous=>({...previous,account:{...previous.account,welcomeHeard:next.account.welcomeHeard,usedVoice:next.account.usedVoice}}));}
  else setFamily(previous=>{const account={...previous.account,usedVoice:true,welcomeHeard:previous.account.welcomeHeard||welcomeHeard};saveLocal(accountKey,account);return {...previous,account};});
 }
 return <Context.Provider value={{...family,openingStudentId,chooseOpeningStudent,recordVoiceExperience,returningUser:visitedBefore||!!family.account.firstName.trim(),cloud,loading,error,errorCode,saving,reload:()=>setAttempt(n=>n+1),
  completeOnboarding:(firstName,role,student,onboardingAttemptId)=>{const account={...family.account,firstName,role};return mutate({action:'complete-onboarding',account,...(onboardingAttemptId?{onboardingAttemptId}:{}),...(student?{student}:{})},{account,students:student?(family.students.some(s=>s.id===student.id)?family.students.map(s=>s.id===student.id?student:s):[...family.students,student]):family.students});},
  saveAccount:details=>{const account={...family.account,...details};return mutate({action:'save-account',account},{...family,account});},
  saveStudent:async student=>{const saved=await mutate({action:'save-student',student},{...family,students:family.students.some(s=>s.id===student.id)?family.students.map(s=>s.id===student.id?student:s):[...family.students,student]});if(saved&&user?.sub)notifyMemoryContext(user.sub,student.id);return saved;},
  removeStudent:async id=>{const removed=await mutate({action:'delete-student',id},{...family,students:family.students.filter(s=>s.id!==id)});if(removed)browserPrivacy.forget({studentId:id,studentRemoved:true});return removed;}
 }}>{children}</Context.Provider>;
}
