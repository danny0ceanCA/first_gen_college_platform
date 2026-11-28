import {notifyMemoryContext} from './memoryContext.mjs';
import {conversationIsActive} from './liveConversation.mjs';
import {apiFetch} from './api';
import {ErrorReference} from './ErrorReference';
import {apiFailure,diagnosticHint} from './diagnosticClient.mjs';
import {privateRecovery} from './privateRecovery';
import {browserPrivacy,type ConversationTarget} from './browserPrivacy.mjs';
import {withRequestDeadline} from './requestDeadline.mjs';
import {MessageCircle,Trash2} from 'lucide-react';
import './ConversationHistory.css';
import {useAuth0} from '@auth0/auth0-react';
import {createContext,useContext,useEffect,useRef,useState,useCallback,useId,type ReactNode} from 'react';
import {useFamily} from './FamilyStore';
import {flushPendingHistory,recoverConversationDrafts} from './pendingHistory.mjs';
import BinderSummary from './BinderSummaryReader';
export type ConversationMemory={id:string;studentId:string|null;date:string;mode:string;summary:string;sources:{title:string;url:string;checkedAt:string}[]};
type ConversationDraft=Omit<ConversationMemory,'summary'>&{turns:unknown;language:string};
type Overview={summary:string;sources:ConversationMemory['sources'];date:string|null};
type Store={clear:(studentId:string|null,mode?:string)=>Promise<void>;isErasing:(studentId:string|null,mode?:string)=>boolean;overview:(studentId:string|null,mode:string|undefined,language:'en'|'es',presentation?:'basic'|'complete',options?:{refresh?:boolean})=>Promise<Overview>;items:ConversationMemory[];cloud:boolean;loading:boolean;error:boolean;saveRetry:boolean;reload:()=>void;add:(item:ConversationMemory)=>Promise<'saved'|'pending'|'discarded'>;remove:(id:string)=>Promise<void>};
const Context=createContext<Store|null>(null);
export function useConversationHistory(){const store=useContext(Context);if(!store)throw new Error('ConversationHistoryProvider is required');return store;}
export function ConversationHistoryProvider({children}:{children:ReactNode}){
 const {isAuthenticated,user}=useAuth0();
 return <AccountConversationHistory key={isAuthenticated&&user?.sub?user.sub:'preview'}>{children}</AccountConversationHistory>;
}
function AccountConversationHistory({children}:{children:ReactNode}){
 const {isAuthenticated,user,getAccessTokenSilently}=useAuth0();const family=useFamily();const cloud=isAuthenticated&&!!user?.sub;
 const [privacyLease]=useState(()=>browserPrivacy.capture());
 const key=`${cloud?`origen.user.${user!.sub}`:'camino'}.conversations.v1`;
 const read=():ConversationMemory[]=>{try{const value=JSON.parse(localStorage.getItem(key)||'[]');return Array.isArray(value)?value:[];}catch{return [];}};
 const overviewCache=useRef(new Map<string,Promise<Overview>>());
 const [pendingStorage]=useState(()=>privateRecovery(key+'.pending'));
 const pending=useRef(new Map<string,ConversationMemory>(pendingStorage.read<ConversationMemory[]>([]).map(item=>[item.id,item])));
 const persistPending=()=>{if(!pendingStorage.write([...pending.current.values()]))throw new Error('draft_storage_unavailable');};
 const [items,setItems]=useState<ConversationMemory[]>(()=>cloud?[]:read());const [loading,setLoading]=useState(cloud),[error,setError]=useState(false),[attempt,setAttempt]=useState(0);
 const [saveRetry,setSaveRetry]=useState(false);
 const listRevision=useRef(0),privacyRevision=useRef(0);
 const erasures=useRef(new Map<string,{target:ConversationTarget;timeout:number}>());
 async function request(path:string,body:Record<string,unknown>,keepalive=false,signal?:AbortSignal){
  privacyLease.assert();
  const lease=browserPrivacy.capture(body.action==='save'?body.item as ConversationMemory:path==='/api/conversation-summary'?body:undefined);
  try{
   const token=await getAccessTokenSilently();if(!token)throw new Error('authentication_required');
   let subject;try{subject=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).sub;}catch{}
   if(!user?.sub||subject!==user.sub)throw new Error('history_account_changed');
   privacyLease.assert();lease.assert();signal?.throwIfAborted();
   const item=body.item as ConversationMemory|undefined;
   const summaryTarget=(item?item.studentId:body.studentId) as string|null|undefined;
   const summaryKey=item?.id||(typeof body.id==='string'?body.id:undefined);
   const response=await apiFetch(path,{...(summaryKey&&summaryTarget!==undefined?{diagnostic:{kind:'summary' as const,studentId:summaryTarget,hint:diagnosticHint('summary',summaryTarget,summaryKey)}}:{}),method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(body),keepalive,signal:signal?AbortSignal.any([signal,lease.signal]):lease.signal});
   privacyLease.assert();lease.assert();if(!response.ok)throw apiFailure(response,'history_unavailable');
   const data=await response.json() as {items:ConversationMemory[];summary?:string};
   privacyLease.assert();lease.assert();signal?.throwIfAborted();
   if(path==='/api/conversation-history'&&!Array.isArray(data.items))throw apiFailure(response,'history_unavailable');
   return data;
  }finally{lease.release();}
 }
 const loadSnapshot=()=>withRequestDeadline(signal=>request('/api/conversation-history',{action:'load'},false,signal),{signal:privacyLease.signal});
 useEffect(()=>{
  let active=true;
  const current=()=>active&&privacyLease.valid();
  function settled(id:string){
   if(!current())return;
   const entry=erasures.current.get(id);
   if(entry){clearTimeout(entry.timeout);erasures.current.delete(id);}
   const revision=++listRevision.current;
   privacyRevision.current++;overviewCache.current.clear();setItems(previous=>previous.slice());
   if(cloud)void loadSnapshot().then(data=>publishList(data.items,revision,current)).catch(()=>{if(current())setError(true);});
  }
  const unsubscribe=browserPrivacy.subscribe(event=>{
  listRevision.current++;privacyRevision.current++;
  if(event.type==='end'){for(const {timeout} of erasures.current.values())clearTimeout(timeout);erasures.current.clear();pending.current.clear();overviewCache.current.clear();setItems([]);return;}
  if(event.operationId&&event.target){
   const id=event.operationId;
   // A tab that closes before sending settlement cannot hold another tab's
   // view indefinitely. Re-read from the server after the mutation deadline.
   erasures.current.set(id,{target:event.target,timeout:window.setTimeout(()=>settled(id),30000)});
  }
  for(const [id,item] of pending.current)if(browserPrivacy.matches(event.target!,item))pending.current.delete(id);
  persistPending();overviewCache.current.clear();setItems(previous=>previous.filter(item=>!browserPrivacy.matches(event.target!,item)));
  });
  const stopSettlements=browserPrivacy.subscribeForgetSettlement(settled);
  return ()=>{active=false;unsubscribe();stopSettlements();for(const {timeout} of erasures.current.values())clearTimeout(timeout);erasures.current.clear();};
 },[]);
 async function publishList(rows:ConversationMemory[],revision:number,current:()=>boolean=privacyLease.valid,displayPending:(item:ConversationMemory)=>boolean=()=>false){
  // A save can succeed with a sibling's now-deleted row in its response. Read
  // the committed list again rather than submitting that save a second time.
  try{
   while(current()&&revision!==listRevision.current){
    revision=listRevision.current;
    rows=(await loadSnapshot()).items;
   }
  }catch{if(current())setError(true);return;}
  if(!current())return;
  listRevision.current++;
  const targets=[...erasures.current.values()].map(entry=>entry.target);
  const visible=(item:ConversationMemory)=>!targets.some(target=>browserPrivacy.matches(target,item));
  rows=rows.filter(visible);
  const queued=[...pending.current.values()].filter(item=>visible(item)&&!rows.some(row=>row.id===item.id));
  setItems(previous=>[...rows,...queued.filter(item=>displayPending(item)||previous.some(row=>row.id===item.id))]);
 }
 useEffect(()=>{
  if(!cloud||family.loading||family.error)return;let active=true;setLoading(true);setError(false);
  void(async()=>{try{const revision=listRevision.current;let data=await loadSnapshot();
   const current=()=>active&&privacyLease.valid();
   if(!current())return;
   const recovery=privateRecovery(`origen.onboarding-summaries.${user!.sub}`);
   const studentIds=new Set(family.students.map(student=>student.id));
   let needsRetry=await recoverConversationDrafts(recovery.read<Record<string,ConversationDraft>>({}),{
    current,eligible:record=>!record||(!conversationIsActive(record.id)&&(record.studentId===null||studentIds.has(record.studentId))),
    save:async record=>{
     if(data.items.some(item=>item.id===record.id))return;
     const result=await request('/api/conversation-summary',{...record,defer:false});
     if(typeof result.summary!=='string'||!result.summary.trim())throw new Error('summary_unavailable');
     if(!current())return;
     const {id,studentId,date,mode,sources}=record;
     data=await request('/api/conversation-history',{action:'save',item:{id,studentId,date,mode,sources,summary:result.summary}});
    },remove:recovery.removeEntry
   });
   if(!current())return;
   const legacy=read().filter(item=>item.studentId===null||studentIds.has(item.studentId)).slice(-100);
   if(legacy.length){
    try{data=await request('/api/conversation-history',{action:'import',items:legacy});}
    catch(cause){if(!current())return;if([401,403].includes((cause as {status?:number}).status??0))throw cause;needsRetry=true;}
   }
   if(!current())return;
   try{
    await flushPendingHistory(pending.current,studentIds,async item=>{
     if(!current())throw new Error('history_unmounted');
     try{data=await request('/api/conversation-history',{action:'save',item});}
     catch(cause){if((cause as {status?:number}).status!==410)throw cause;}
    });
   }catch(cause){if(!(cause instanceof AggregateError))throw cause;needsRetry=true;}
   if(!current())return;
   persistPending();
   await publishList(data.items,revision,current,item=>item.studentId!==null&&!studentIds.has(item.studentId));
   setSaveRetry(needsRetry);
  }catch{if(active&&privacyLease.valid())setError(true);}finally{if(active)setLoading(false);}})();
  return()=>{active=false;};
 },[cloud,key,family.loading,family.error,family.students.map(s=>s.id).join('|'),attempt]);
 const write=(next:ConversationMemory[])=>{localStorage.setItem(key,JSON.stringify(next));setItems(next);};
 useEffect(()=>{
  if(cloud)return;
  let active=true;
  void(async()=>{
   const recovery=privateRecovery('origen.onboarding-summaries.preview');
   const current=()=>active&&privacyLease.valid();
   const needsRetry=await recoverConversationDrafts(recovery.read<Record<string,ConversationDraft>>({}),{
    current,eligible:record=>!record||(!conversationIsActive(record.id)&&(record.studentId===null||family.students.some(student=>student.id===record.studentId))),
    save:async record=>{
     if(read().some(item=>item.id===record.id))return;
     const lease=browserPrivacy.capture(record);
     try{
      lease.assert();
      const response=await apiFetch('/api/conversation-summary',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...record,defer:false}),signal:lease.signal});
      if(!response.ok)throw apiFailure(response,'summary_unavailable');
      const result=await response.json();
      if(typeof result.summary!=='string'||!result.summary.trim())throw new Error('summary_unavailable');
      if(!current())return;
      lease.assert();
      const {id,studentId,date,mode,sources}=record;
      write([...read().filter(item=>item.id!==id),{id,studentId,date,mode,summary:result.summary,sources}]);
     }finally{lease.release();}
    },remove:recovery.removeEntry
   });
   if(current())setSaveRetry(needsRetry);
  })().catch(()=>{if(active&&privacyLease.valid())setSaveRetry(true);});
  return()=>{active=false;};
 },[cloud,family.students.map(student=>student.id).join('|'),attempt]);

 const isErasing=useCallback((studentId:string|null,mode?:string)=>{
  for(const {target} of erasures.current.values()){
   if((target.studentId===undefined||target.studentId===studentId)&&(!target.mode||!mode||target.mode===mode))return true;
  }
  return false;
 },[]);
 const overview=useCallback(async(studentId:string|null,mode:string|undefined,language:'en'|'es',presentation:'basic'|'complete'='complete',{refresh=false}={})=>{
  const revision=privacyRevision.current;
  const assertCurrent=()=>{privacyLease.assert();if(revision!==privacyRevision.current)throw new DOMException('History changed','AbortError');};
  if(isErasing(studentId,mode))return {summary:'',date:null,sources:[]};
  assertCurrent();
  const selected=items.filter(item=>item.studentId===studentId&&(!mode||item.mode===mode)).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||a.id.localeCompare(b.id)).slice(-100);
  const cacheKey=JSON.stringify([studentId,mode,language,presentation,selected]);
  const cached=overviewCache.current.get(cacheKey);if(cached&&!refresh)return cached;
  const job=(async()=>{
   const lease=browserPrivacy.capture({studentId,mode});
   try{
    assertCurrent();lease.assert();
    const body={action:'overview',studentId,mode,language,presentation,...(cloud?{}:{items:selected})};
    let data:Overview;
    if(cloud)data=await request('/api/conversation-summary',body) as unknown as Overview;
    else{const response=await apiFetch('/api/conversation-summary',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:lease.signal});if(!response.ok)throw new Error('summary_unavailable');data=await response.json();}
    assertCurrent();lease.assert();
    if(typeof data.summary!=='string'||!Array.isArray(data.sources))throw new Error('summary_unavailable');return data;
   }finally{lease.release();}
  })();
  // A download revalidates against the server even when the open tab has older items.
  // Its result cannot be cached under that tab's possibly stale list.
  if(refresh)return job;
  overviewCache.current.set(cacheKey,job);if(overviewCache.current.size>40)overviewCache.current.delete(overviewCache.current.keys().next().value!);
  try{return await job;}catch(error){if(overviewCache.current.get(cacheKey)===job)overviewCache.current.delete(cacheKey);throw error;}
 },[items,cloud,isErasing]);
 async function erase(target:ConversationTarget){
  privacyLease.assert();
  const operation=target.id?{action:'delete',id:target.id}:{action:'clear',studentId:target.studentId,mode:target.mode};
  if(!cloud){
   browserPrivacy.forget(target);
   write(read().filter(item=>!browserPrivacy.matches(target,item)));return;
  }
  const operationId=crypto.randomUUID();
  browserPrivacy.forget(target,true,operationId);
  try{
   await withRequestDeadline(signal=>request('/api/conversation-history',operation,false,signal),{signal:privacyLease.signal,timeoutMs:20000});
   if(user?.sub&&target.studentId!==undefined)notifyMemoryContext(user.sub,target.studentId);
  }finally{if(privacyLease.valid())browserPrivacy.settleForget(operationId);}
 }
 async function add(item:ConversationMemory):Promise<'saved'|'pending'|'discarded'>{
  privacyLease.assert();
  if(!cloud){write([...read().filter(x=>x.id!==item.id),item]);return 'saved';}
  pending.current.set(item.id,item);persistPending();
  if(item.studentId!==null&&!family.students.some(student=>student.id===item.studentId)){setAttempt(n=>n+1);return 'pending';}
  const revision=listRevision.current;
  try{
   const data=await request('/api/conversation-history',{action:'save',item});
   pending.current.delete(item.id);persistPending();
   await publishList(data.items,revision,privacyLease.valid,()=>true);
   return 'saved';
  }catch(cause){
   if((cause as {status?:number}).status===410){pending.current.delete(item.id);persistPending();return 'discarded';}
   if(privacyLease.valid())setSaveRetry(true);throw cause;
  }
 }
 return <Context.Provider value={{clear:(studentId,mode)=>erase({studentId,mode,studentRemoved:false}),isErasing,overview,items,cloud,loading,error,saveRetry,reload:()=>setAttempt(n=>n+1),add,remove:id=>{
  const item=items.find(entry=>entry.id===id);
  return erase(item?{id,studentId:item.studentId,mode:item.mode}:{id});
 }}}>{children}</Context.Provider>;
}
export default function ConversationHistory({studentId,mode,t,title,basic=false,flowing=false,binder=false}:{studentId:string|null;mode?:string;title?:string;basic?:boolean;flowing?:boolean;binder?:boolean;t:(a:string,b:string)=>string}){
 const {clear:clearHistory,overview,cloud,loading,error:loadError,saveRetry,reload}=useConversationHistory();
 const section=useRef<HTMLElement>(null),headingId=useId();
 const [visible,setVisible]=useState(false),[result,setResult]=useState<Overview|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(false),[attempt,setAttempt]=useState(0),[deleting,setDeleting]=useState(false);
 const [errorReference,setErrorReference]=useState<string|undefined>();
 const language=t('en','es') as 'en'|'es';
 useEffect(()=>{
  if(!section.current)return;
  if(typeof IntersectionObserver==='undefined'){setVisible(true);return;}
  const observer=new IntersectionObserver(entries=>setVisible(entries.some(entry=>entry.isIntersecting)));
  observer.observe(section.current);return()=>observer.disconnect();
 },[]);
 useEffect(()=>{
  if(!visible||loading||loadError||deleting)return;
  let active=true;setResult(null);setError(false);setErrorReference(undefined);setBusy(true);
  void overview(studentId,mode,language,basic?'basic':'complete').then(value=>{if(active)setResult(value);}).catch(error=>{if(active){setError(true);setErrorReference(error?.errorReference);}}).finally(()=>{if(active)setBusy(false);});
  return()=>{active=false;};
 },[visible,loading,loadError,deleting,overview,studentId,mode,language,basic,attempt]);
 const clear=async()=>{
  if(deleting||!window.confirm(t('Delete the saved discussions behind this summary? Notes created from these discussions will also be deleted. Notes you wrote separately actions you accepted into your plan, and separately saved sheets will remain. Origen will no longer use these discussions as context.','¿Eliminar las conversaciones guardadas de este resumen? También se eliminarán las notas creadas a partir de ellas. Las notas que escribiste por separado las acciones que aceptaste en tu plan y las hojas guardadas por separado se conservarán. Origen dejará de usar estas conversaciones como contexto.')))return;
  setDeleting(true);try{await clearHistory(studentId,mode);}catch(error){setError(true);setErrorReference((error as {errorReference?:string})?.errorReference);}finally{setDeleting(false);}
 };
 return <section ref={section} className={`conversation-history${binder?' binder-conversation-history':''}`} aria-labelledby={headingId}><h3 id={headingId} className="history-heading"><span className="history-icon"><MessageCircle size={17} aria-hidden="true"/></span><span className="history-label">{title??(studentId===null?t('Family discussion summary','Resumen de conversaciones familiares'):mode==='planning'?t('Your planning summary','Tu resumen de planificación'):t('Conversation summary','Resumen de conversaciones'))}</span></h3><div className="history-content">
  <p className="small-text muted">{basic?t('One overview across your binder topics. Each topic has the detailed key points.','Un resumen de los temas de tu carpeta. Los puntos clave detallados están en cada tema.'):cloud?t('One summary of your latest saved discussions. Origen remembers your conversations.','Un resumen de tus conversaciones guardadas más recientes. Origen recuerda lo conversado.'):t('One summary of the discussions saved in this browser preview.','Un resumen de las conversaciones guardadas en esta vista previa.')}</p>
  {(loading||busy)&&<p className="small-text muted" role="status">{t('Updating your summary…','Actualizando tu resumen…')}</p>}
  {loadError&&<p role="alert">{t('History could not be loaded.','No se pudo cargar el historial.')} <button className="text-button" onClick={reload}>{t('Try again','Intentar de nuevo')}</button></p>}
  {saveRetry&&!loading&&!loadError&&<p role="status">{t('Some conversations still need to be saved.','Aún quedan conversaciones por guardar.')} <button className="text-button" onClick={reload}>{t('Retry saving','Reintentar guardado')}</button></p>}
  {error&&<p role="alert"><ErrorReference reference={errorReference} language={language}/>{t('Could not update the summary. Your saved discussions are still available.','No se pudo actualizar el resumen. Tus conversaciones siguen guardadas.')} <button className="text-button" onClick={()=>setAttempt(value=>value+1)}>{t('Try again','Intentar de nuevo')}</button></p>}
  {!loading&&!busy&&!loadError&&!error&&result&&(result.summary?<article className="history-entry history-overview">{binder?<BinderSummary summary={result.summary} language={language} t={t}/>:<p className={`history-summary${flowing?' history-summary-flowing':''}`} role={flowing?undefined:'region'} aria-label={flowing?undefined:t('Conversation summary. Scroll to read more.','Resumen de conversaciones. Desplázate para leer más.')} tabIndex={flowing?undefined:0}>{result.summary}</p>}<details className="history-discussion-details"><summary>{t('Discussion details','Detalles de las conversaciones')}</summary>{result.date&&<small>{t('Latest discussion: ','Última conversación: ')}{new Date(result.date).toLocaleDateString()}</small>}{result.sources.length>0&&<details className="history-sources"><summary>{t('Sources discussed','Fuentes consultadas')}</summary>{result.sources.map(source=><p key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></p>)}</details>}<button disabled={deleting} className="text-button history-delete" onClick={()=>void clear()}><Trash2 size={13} aria-hidden="true"/>{deleting?t('Deleting…','Eliminando…'):t('Delete saved discussions','Eliminar conversaciones guardadas')}</button></details></article>:<div className="history-empty"><strong>{t('Your story, in one place','Tu historia, en un solo lugar')}</strong><p>{t('After you talk with Origen, one summary will bring your discussions together here.','Después de hablar con Origen, un resumen reunirá aquí tus conversaciones.')}</p></div>)}
 </div></section>;
}
