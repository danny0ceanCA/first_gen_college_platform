import {redactCoordinatorCodes} from '../src/coordinatorCodes.mjs';
import {readUtf8Body} from './request-body.mjs';
import {databaseOperation} from './observability/dependencies.mjs';
import {safeErrorCode} from './api-logging.mjs';
import {guardAccountTransaction} from './account-guard.mjs';
import {allowedRequest} from './origin.mjs';
import {attachSummarySegments,reconcileSummaryAttribution} from './guidance-history.mjs';
import {selectConversationMemory} from '../src/voiceMemory.mjs';
import {linkConversationQuality} from './conversation-quality-store.mjs';

const fail=(status,error)=>Object.assign(new Error(error),{status});
const identifier=value=>typeof value==='string'&&value.length>0&&value.length<=128;
export function validateMemory(value){
 if(!value||!identifier(value.id)||(value.studentId!==null&&!identifier(value.studentId))||!['profile','finance','admissions','planning','loans'].includes(value.mode)||typeof value.summary!=='string'||!value.summary.trim()||value.summary.length>12000||typeof value.date!=='string'||!Number.isFinite(Date.parse(value.date))||!Array.isArray(value.sources)||value.sources.length>30)throw fail(400,'invalid_request');
 const sources=value.sources.map(s=>{if(!s||typeof s.title!=='string'||s.title.length>300||typeof s.url!=='string'||s.url.length>2000||typeof s.checkedAt!=='string'||!Number.isFinite(Date.parse(s.checkedAt)))throw fail(400,'invalid_request');let url;try{url=new URL(s.url);}catch{throw fail(400,'invalid_request');}if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw fail(400,'invalid_request');return {title:s.title,url:url.href,checkedAt:new Date(s.checkedAt).toISOString()};});
 return {id:value.id,studentId:value.studentId,mode:value.mode,summary:redactCoordinatorCodes(value.summary.trim()),date:new Date(value.date).toISOString(),sources};
}
const memory=row=>({id:row.id,studentId:row.student_id,mode:row.mode,summary:row.summary,date:new Date(row.conversation_at).toISOString(),sources:row.sources});
async function reserveConversation(client,owner,item){
 const existing=(await client.query('SELECT student_id,mode,deleted_at FROM origen_conversation_lifecycle WHERE account_id=$1 AND id=$2',[owner,item.id])).rows[0];
 if(existing?.deleted_at)throw fail(410,'summary_deleted');
 if(existing&&(existing.student_id!==item.studentId||existing.mode!==item.mode))throw fail(409,'summary_conflict');
 if(!existing)await client.query('INSERT INTO origen_conversation_lifecycle(account_id,id,student_id,mode) VALUES($1,$2,$3,$4)',[owner,item.id,item.studentId,item.mode]);
}
export function createHistoryRepository(database){
 return async(subject,input,{beforeSave,afterSave,includeContextWindow=false}={})=>{
  if(input.action==='context'&&(input.studentId===undefined||input.studentId!==null&&!identifier(input.studentId)))throw fail(400,'memory_scope_required');
  if(!database)throw fail(503,'database_unavailable');
  const client=await databaseOperation(database,['save','import','reserve','defer'].includes(input.action)?'history.save':['delete','clear'].includes(input.action)?'history.delete':'history.read');
  try{
   await client.query('BEGIN');
   await guardAccountTransaction(client,subject);
   const account=(await client.query('SELECT id FROM origen_accounts WHERE auth0_subject=$1 FOR UPDATE',[subject])).rows[0];
   if(!account){if(input.action==='load'&&!input.studentId){await client.query('COMMIT');return {items:[]};}throw fail(404,'student_not_found');}
   const owner=account.id;
   const requireStudent=async id=>{if(!(await client.query('SELECT id FROM origen_students WHERE account_id=$1 AND id=$2',[owner,id])).rows.length)throw fail(404,'student_not_found');};
   if(input.studentId)await requireStudent(input.studentId);
   if(input.action==='reserve-summary'){
    const item=validateMemory(input.item);
    if(item.studentId!==null&&!input.deferred)await requireStudent(item.studentId);
    await reserveConversation(client,owner,item);await client.query('COMMIT');return {items:[]};
   }
   if(input.action==='save'||input.action==='import'){
    await beforeSave?.(client);
    if(!beforeSave&&(await client.query("SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='origen_conversation_checkpoints'")).rows.length){
     const ids=input.action==='save'?[input.item?.id]:input.items?.map(i=>i.id)||[];
     if((await client.query('SELECT 1 FROM origen_conversation_checkpoints WHERE account_id=$1 AND id=ANY($2::text[])',[owner,ids])).rows.length)throw fail(409,'recovery_managed_summary');
    }
    let values=input.action==='save'?[validateMemory(input.item)]:input.items.map(validateMemory);
    if(input.action==='import'){
     const receipt=await client.query('SELECT account_id FROM origen_history_imports WHERE account_id=$1',[owner]);
     if(receipt.rows.length)values=[];
     else await client.query('INSERT INTO origen_history_imports(account_id) VALUES($1)',[owner]);
    }
    for(const item of values){
     // Imports skip summaries for students that were deleted or never belonged to this account.
     const student=item.studentId===null?{id:null}:(await client.query('SELECT id FROM origen_students WHERE account_id=$1 AND id=$2',[owner,item.studentId])).rows[0];
     if(!student){if(input.action==='import')continue;throw fail(404,'student_not_found');}
     try{await reserveConversation(client,owner,item);}catch(error){if(input.action==='import'&&error.status===410)continue;throw error;}
     const existing=(await client.query('SELECT student_id,mode FROM origen_conversation_summaries WHERE account_id=$1 AND id=$2',[owner,item.id])).rows[0];
     if(existing&&(existing.student_id!==item.studentId||existing.mode!==item.mode))throw fail(409,'summary_conflict');
     await client.query('INSERT INTO origen_conversation_summaries(account_id,id,student_id,mode,summary,sources,conversation_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(account_id,id) DO NOTHING',[owner,item.id,item.studentId,item.mode,item.summary,JSON.stringify(item.sources),item.date]);
     if(input.action==='save'&&input.attribution)await attachSummarySegments(client,owner,item,input.attribution);
     if(input.action==='save')await reconcileSummaryAttribution(client,owner,item);
     await linkConversationQuality(client,owner,item);
     const organizationLanguage=input.language||item.language;
     if(['en','es'].includes(organizationLanguage)&&(await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='origen_binder_jobs'")).rows.length)await client.query("UPDATE origen_binder_jobs SET language=$3 WHERE account_id=$1 AND summary_id=$2 AND status='pending' AND attempts=0",[owner,item.id,organizationLanguage]);
    }
    await afterSave?.(client);
   }
   if(input.action==='delete'){
    const known=(await client.query('SELECT id FROM origen_conversation_lifecycle WHERE account_id=$1 AND id=$2',[owner,input.id])).rows.length;
    if(!known)throw fail(404,'summary_not_found');
    await client.query('UPDATE origen_conversation_lifecycle SET deleted_at=now(),student_id=NULL,mode=NULL WHERE account_id=$1 AND id=$2',[owner,input.id]);
    await client.query('DELETE FROM origen_conversation_summaries WHERE account_id=$1 AND id=$2',[owner,input.id]);
   }
   if(input.action==='clear'){
    if((await client.query("SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='origen_conversation_checkpoints'")).rows.length){
     await client.query('INSERT INTO origen_recovery_epochs(account_id,epoch) VALUES($1,2) ON CONFLICT(account_id) DO UPDATE SET epoch=origen_recovery_epochs.epoch+1',[owner]);
     await client.query("UPDATE origen_conversation_checkpoints SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE account_id=$1 AND student_id IS NOT DISTINCT FROM $2 AND status NOT IN ('complete','cancelled')",[owner,input.studentId]);
    }
    await client.query(`UPDATE origen_conversation_lifecycle SET deleted_at=now(),student_id=NULL,mode=NULL WHERE account_id=$1 AND ${input.studentId===null?'student_id IS NULL':'student_id=$2'}${input.mode?` AND mode=$${input.studentId===null?2:3}`:''} AND deleted_at IS NULL`,[owner,...(input.studentId===null?[]:[input.studentId]),...(input.mode?[input.mode]:[])]);
    await client.query(`DELETE FROM origen_conversation_summaries WHERE account_id=$1 AND ${input.studentId===null?'student_id IS NULL':'student_id=$2'}${input.mode?` AND mode=$${input.studentId===null?2:3}`:''}`,[owner,...(input.studentId===null?[]:[input.studentId]),...(input.mode?[input.mode]:[])]);
   }
   if(input.action==='find'){
    const rows=(await client.query('SELECT id,student_id,mode,summary,sources,conversation_at FROM origen_conversation_summaries WHERE account_id=$1 AND id=$2',[owner,input.id])).rows;
    await client.query('COMMIT');return {items:rows.map(memory)};
   }
   const rows=(await client.query(`SELECT id,student_id,mode,summary,sources,conversation_at FROM origen_conversation_summaries WHERE account_id=$1${input.studentId===null?' AND student_id IS NULL':input.studentId?' AND student_id=$2':''} ORDER BY conversation_at DESC,id DESC LIMIT ${input.action==='context'?24:100}`,input.studentId?[owner,input.studentId]:[owner])).rows;
   const window=rows.map(memory);
   const items=input.action==='context'?selectConversationMemory(window,input.mode):window.reverse();
   await client.query('COMMIT');return {items,...(includeContextWindow&&input.action==='context'?{contextWindow:window}:{})};
  }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
 };
}
export function createHistoryHandler(database){
 const run=createHistoryRepository(database);
 return async(req,res,next)=>{
  if(req.url?.split('?')[0]!=='/api/conversation-history')return next();
  const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  if(!req.origenAuthorized||!req.origenIdentity?.sub)return send(401,{error:'authentication_required'});
  if(!allowedRequest(req))return send(403,{error:'origin_not_allowed'});
  try{
   const raw=await readUtf8Body(req,2000000);
   if(raw===null)return send(413,{error:'too_large'});
   let input;try{input=JSON.parse(raw);}catch{throw fail(400,'invalid_request');}
   if(!['load','delete','clear','import','save'].includes(input?.action)||input.attribution!==undefined||input.studentId!==undefined&&input.studentId!==null&&!identifier(input.studentId)||input.action==='clear'&&(input.studentId===undefined||input.mode!==undefined&&!['profile','finance','admissions','planning','loans'].includes(input.mode))||input.action==='delete'&&!identifier(input.id)||input.action==='import'&&(!Array.isArray(input.items)||input.items.length>100))throw fail(400,'invalid_request');
   if(input.action==='save')input.item=validateMemory(input.item);
   const target=input.action==='save'?input.item.studentId:input.studentId;
   if(target!==undefined)await req.bindDiagnosticOperation?.(input.action==='save'?'summary':'history',target);
   const result=await run(req.origenIdentity.sub,input);req.log?.({event:'history.operation.finished',outcome:'completed'});return send(200,result);
  }catch(error){req.log?.({event:'history.operation.finished',outcome:'failed',code:safeErrorCode(error)});if(![400,403,404,409,410].includes(error.status))req.log?.({event:'database_error',level:'error',code:safeErrorCode(error)});const status=[400,403,404,409,410].includes(error.status)?error.status:503;return send(status,{error:status===503?'history_unavailable':error.message});}
 };
}
