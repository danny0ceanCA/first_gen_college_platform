type Turn={role:'user'|'assistant';text:string;topic?:string;language?:'en'|'es';expectedLanguage?:'en'|'es';transcriptStatus?:'partial_at_close'};
type Source={title:string;url:string;checkedAt:string};
export function appendConversationTurn(turns:Turn[],turn:Turn):Turn[];
export function pendingCallerTranscripts():{
 observe:(itemId:string,delta:string,studentId:string|null|undefined,topic:string,language:'en'|'es')=>void;
 recorded:(itemId:string)=>void;
 finish:(studentId:string|null|undefined)=>Turn[];
};
export function mergeConversationSources(previous:Source[],incoming:Source[]):Source[];
export function selectConversationMemory<T extends {date:string;id?:string|number;mode?:string;summary?:string}>(items:T[],mode?:string):T[];
export function recentConversationMemory<T extends {studentId:string|null;date:string;id?:string|number;mode?:string;summary?:string}>(items:T[],studentId:string|null,mode?:string):T[];
