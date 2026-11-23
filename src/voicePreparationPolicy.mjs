// Only opaque handles are kept by the browser. The server rechecks the account
// revision, scope and personalization policy before consuming prepared evidence.
export const voicePreparationTtlMs=5*60*1000;

export function voicePreparationEligible({authenticated,subject,entry,family}){
 return !!(authenticated&&subject&&entry&&!entry.onboarding&&entry.mode!=='profile'&&
  family.cloud&&!family.loading&&!family.error&&entry.profile?.id&&
  family.students.some(student=>student.id===entry.profile.id));
}
