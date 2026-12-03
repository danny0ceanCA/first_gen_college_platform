// A restored screen can display a student without the parent choosing one.
// A confirmed family scope (id:null) or an earlier explicit scope takes priority.
export function openingVoiceScope(scope,visibleId,chosenId){
 if(!scope.confirmed&&chosenId&&scope.id===chosenId&&visibleId===chosenId)return {id:chosenId,confirmed:true};
 return scope;
}
export function resolveScope(scope,students){
 if(scope==='family')return null;
 if(typeof scope!=='string'||!scope.startsWith('student:'))return undefined;
 const id=scope.slice(8);return students.some(s=>s.id===id)?id:undefined;
}
// The utterance requesting another student belongs to neither saved segment.
export function beforeScopeRequest(turns){
 let index=turns.length-1;while(index>=0&&turns[index].role!=='user')index--;
 return index>=0?turns.slice(0,index):turns;
}
