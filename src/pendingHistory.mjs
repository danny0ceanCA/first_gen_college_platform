// A single rejected draft can be retried independently of the remaining calls.
export async function recoverConversationDrafts(records,{current,eligible,save,remove}){
 if(!records||typeof records!=='object'||Array.isArray(records))return true;
 let needsRetry=false;
 for(const [id,record] of Object.entries(records)){
  if(!current())break;
  try{
   if(!eligible(record))continue;
   if(!record||record.id!==id){needsRetry=true;continue;}
   await save(record);
  }catch(error){
   if(!current())break;
   if(error?.status===401||error?.status===403)throw error;
   if(error?.status!==410){needsRetry=true;continue;}
  }
  if(current())remove(id);
 }
 return needsRetry;
}

// Leave an item queued until the server confirms its idempotent save.
export async function flushPendingHistory(pending,studentIds,save){
 const failures=[];
 for(const item of pending.values()){
  if(item.studentId!==null&&!studentIds.has(item.studentId))continue;
  try{await save(item);
   if(pending.get(item.id)===item)pending.delete(item.id);
  }catch(error){
   if(error?.status===401||error?.status===403)throw error;
   failures.push(error);
  }
 }
 if(failures.length)throw new AggregateError(failures,'Some summaries could not be saved');
}
