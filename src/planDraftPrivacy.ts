import type {ConversationTarget} from './browserPrivacy.mjs';

export function forgetIncludesStudent(target:ConversationTarget, studentId:string|null) {
 // Older tabs may broadcast just the conversation ID.
 return target.studentId===undefined || target.studentId===studentId;
}

export function forgetIncludesDraft(target:ConversationTarget, studentId:string|null, draft:{seeded?:boolean;base?:{summaryIds:string[]}}) {
 if(!forgetIncludesStudent(target,studentId))return false;
 // A whole-student event from an older tab does not identify its cause.
 if(!target.id&&!target.mode&&target.studentRemoved!==false || draft.seeded)return true;
 const sources=draft.base?.summaryIds||[];
 return target.id?sources.includes(target.id):sources.length>0;
}
