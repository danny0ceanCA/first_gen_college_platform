export function recoverConversationDrafts<T extends {id:string}>(records:Record<string,T>,options:{
 current:()=>boolean;
 eligible:(record:T)=>boolean;
 save:(record:T)=>Promise<void>;
 remove:(id:string)=>void;
}):Promise<boolean>;
export function flushPendingHistory<T extends {id:string;studentId:string|null}>(pending:Map<string,T>,studentIds:Set<string>,save:(item:T)=>Promise<unknown>):Promise<void>;
