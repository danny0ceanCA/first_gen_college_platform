import {recordPrivacyEvent} from './privacy-monitor.mjs';
import {createHash} from 'node:crypto';
import {safeErrorCode} from './api-logging.mjs';
import {guardAccountTransaction} from './account-guard.mjs';
import {recentlyAuthenticated} from './recent-auth.mjs';
import {unlinkFamily} from './family-unlink.mjs';
import {readFamilyProfiles} from './family-profiles.mjs';
import {trustedIdentity} from './trusted-identity.mjs';
import {isOnboardingTestAccount} from '../src/testAccount.mjs';
export const subjectHash=subject=>createHash('sha256').update(subject).digest('hex');
const fail=(status,message)=>Object.assign(new Error(message),{status});
export async function accountClosed(database,subject){
 if(!database)return false;
 return (await database.query('SELECT subject_hash FROM origen_closed_accounts WHERE subject_hash=$1',[subjectHash(subject)])).rows.length>0;
}
export async function purgeExpiredInvites(database){
 if(database)await database.query('DELETE FROM origen_family_invites WHERE expires_at < now()');
}
export function createLifecycleRepository(database){return async(subject,input,identity)=>{
 if(!database)throw fail(503,'database_not_ready');
 const resetting=input.action==='reset-test-session';
 if(resetting&&(!isOnboardingTestAccount(identity)||identity.sub!==subject))throw fail(403,'test_account_required');
 const c=await database.connect();
 try{
  await c.query('BEGIN');
  await guardAccountTransaction(c,subject);
  const account=(await c.query('SELECT * FROM origen_accounts WHERE auth0_subject=$1 FOR UPDATE',[subject])).rows[0];
  if(input.action==='export'){
   const rows=async(table)=>account?(await c.query(`SELECT * FROM ${table} WHERE account_id=$1`,[account.id])).rows:[];
   const representatives=(await c.query('SELECT first_name,work_email,job_role,created_at FROM origen_institution_representatives WHERE auth0_subject=$1',[subject])).rows;
   const memberships=(await c.query('SELECT institution_id,role FROM origen_institution_members WHERE auth0_subject=$1',[subject])).rows;
   const data={formatVersion:1,exportedAt:new Date().toISOString(),account:account?{firstName:account.first_name,email:account.email,role:account.role,createdAt:account.created_at}:null,
    students:account?await readFamilyProfiles(c,account.id,{view:'export'}):[],summaries:await rows('origen_conversation_summaries'),plans:await rows('origen_plans'),planSteps:await rows('origen_plan_steps'),planSources:await rows('origen_plan_sources'),planConversations:await rows('origen_plan_conversations'),representatives,memberships};
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_login_activity'")).rows.length)data.activity={logins:await rows('origen_login_activity'),voice:await rows('origen_voice_activity')};
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_voice_quality_events'")).rows.length)data.voiceQuality=await rows('origen_voice_quality_events');
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_onboarding_attempts'")).rows.length)data.onboarding={attempts:await rows('origen_onboarding_attempts'),events:await rows('origen_onboarding_events')};
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_admin_issue_reviews'")).rows.length)data.technicalReviews=account?(await c.query('SELECT issue_key,status,reason,created_at FROM origen_admin_issue_reviews WHERE account_id=$1 ORDER BY id',[account.id])).rows:[];
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_conversation_quality'")).rows.length)data.conversationQuality=await rows('origen_conversation_quality');
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_login_activity'")).rows.length)data.activity={logins:await rows('origen_login_activity'),voice:await rows('origen_voice_activity')};
   // Optional for older schemas during additive rollout. Never query another account.
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_diagnostic_operations'")).rows.length)data.diagnosticOperations=await rows('origen_diagnostic_operations');
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_diagnostic_request_refs'")).rows.length)data.diagnosticRequestReferences=await rows('origen_diagnostic_request_refs');
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_support_cases'")).rows.length)data.supportCases=await rows('origen_support_cases');
   const guidanceTables=(await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_guidance_sessions'")).rows;
   if(guidanceTables.length){data.formatVersion=2;data.guidance={};for(const table of ['origen_account_identities','origen_guidance_sessions','origen_guidance_segments','origen_guidance_events','origen_ai_executions','origen_tool_calls','origen_summary_segments','origen_guidance_summary_intents'])data.guidance[table]=await rows(table);const ids=new Set([...data.guidance.origen_guidance_segments,...data.guidance.origen_ai_executions,...data.guidance.origen_summary_segments,...data.guidance.origen_guidance_summary_intents].map(row=>row.configuration_id).filter(Boolean));data.guidance.configurations=[];for(const id of ids)data.guidance.configurations.push(...(await c.query('SELECT * FROM origen_ai_configurations WHERE id=$1',[id])).rows);}
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_progress_reports'")).rows.length){data.formatVersion=3;data.progress={};for(const table of ['origen_profile_observations','origen_plan_revisions','origen_step_transitions','origen_progress_reports'])data.progress[table]=await rows(table);data.progress.definitions=(await c.query('SELECT * FROM origen_measurement_definitions')).rows;}
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_feedback_prompts'")).rows.length)data.feedbackPrompts=await rows('origen_feedback_prompts');
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_student_memories'")).rows.length){data.studentMemories=await rows('origen_student_memories');data.memoryBatches=await rows('origen_memory_batches');data.memoryScopes=await rows('origen_memory_scopes');}
   if((await c.query("SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='origen_checkpoint_text'")).rows.length)data.temporaryRecovery=account?(await c.query("SELECT j.id,j.student_id,j.status,j.created_at,j.expires_at,t.body FROM origen_conversation_checkpoints j JOIN origen_checkpoint_text t USING(account_id,id) WHERE j.account_id=$1 AND j.expires_at>now() AND j.status NOT IN ('complete','cancelled')",[account.id])).rows:[];
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='origen_guidance_questions'")).rows.length)data.guidanceQuestions=await rows('origen_guidance_questions');
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_topic_notes'")).rows.length){data.topicNotes=await rows('origen_topic_notes');data.topicNoteBatches=await rows('origen_topic_note_batches');}
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema=current_schema() AND table_name='origen_binder_source_lineage'")).rows.length){data.binderSourceLineage=await rows('origen_binder_source_lineage');data.binderSourceEdges=await rows('origen_binder_source_edges');}
   if(account&&(await c.query("SELECT to_regprocedure('origen_student_recommendation_evaluation(jsonb)') AS fn")).rows[0]?.fn)data.recommendationEvaluation=(await c.query("SELECT origen_student_recommendation_evaluation('{\"action\":\"export\"}'::jsonb) AS result")).rows[0].result;
   if(account&&(await c.query("SELECT to_regprocedure('origen_recommendation_delivery_command(jsonb)') AS fn")).rows[0]?.fn){
    const provenance=(await c.query("SELECT origen_recommendation_delivery_command('{\"action\":\"export\"}'::jsonb) AS result")).rows[0].result;
    if(provenance.error)throw fail(403,'recommendation_export_denied');data.recommendationActions=provenance.links;
    if((await c.query("SELECT to_regprocedure('origen_recommendation_outcomes_export()') AS fn")).rows[0]?.fn)data.recommendationOutcomeLinks=(await c.query('SELECT origen_recommendation_outcomes_export() AS links')).rows[0].links;
   }
   if(account&&(await c.query("SELECT to_regprocedure('origen_student_follow_up_command(jsonb)') AS fn")).rows[0]?.fn){
    const followUp=(await c.query('SELECT origen_student_follow_up_command($1::jsonb) AS result',[JSON.stringify({action:'export'})])).rows[0].result;
    if(followUp.error)throw fail(403,'student_follow_up_export_denied');
    data.studentFollowUp=followUp;
   }
   if(account&&(await c.query("SELECT to_regprocedure('origen_student_outcome_evaluation_command(jsonb)') AS fn")).rows[0]?.fn){
    const evaluation=(await c.query('SELECT origen_student_outcome_evaluation_command($1::jsonb) AS result',[JSON.stringify({action:'export'})])).rows[0].result;
    if(evaluation.error)throw fail(403,'outcome_evaluation_export_denied');data.outcomeEvaluationPermissions=evaluation.permissions;
   }
   if(account&&(await c.query("SELECT to_regprocedure('origen_outcome_evidence_command(jsonb)') AS fn")).rows[0]?.fn){
    const outcome=(await c.query('SELECT origen_outcome_evidence_command($1::jsonb) AS result',[JSON.stringify({action:'export'})])).rows[0].result;
    if(outcome.error)throw fail(403,'outcome_evidence_export_denied');
    data.outcomeEvidence=outcome;
   }
   if(account&&(await c.query("SELECT to_regprocedure('origen_student_outcome_observation_command(jsonb)') AS fn")).rows[0]?.fn){
    const observations=(await c.query("SELECT origen_student_outcome_observation_command('{\"action\":\"export\"}'::jsonb) AS result")).rows[0].result;
    if(observations.error)throw fail(403,'outcome_observation_export_denied');data.outcomeObservations=observations.observations;
   }
   // Restricted request tables are intentionally invisible to direct reads.
   if(account&&(await c.query("SELECT to_regprocedure('origen_review_request_command(jsonb)') AS fn")).rows[0]?.fn){
    const reviews=(await c.query("SELECT origen_review_request_command('{\"action\":\"export\"}'::jsonb) AS result")).rows[0].result;
    if(reviews.error)throw fail(403,'review_request_export_denied');
    data.reviewRequests=reviews.requests;data.reviewRequestDeletions=reviews.deletions;
    if((await c.query("SELECT to_regprocedure('origen_review_response_choice_command(jsonb)') AS fn")).rows[0]?.fn){
     const choices=(await c.query("SELECT origen_review_response_choice_command('{\"action\":\"export\"}'::jsonb) AS result")).rows[0].result;
     if(choices.error)throw fail(403,'review_request_export_denied');
     data.reviewResponseChoices=choices.choices;data.reviewResponsePlanLinks=choices.planLinks;
    }
   }
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_plan_creations'")).rows.length){data.planCreationReceipts=await rows('origen_plan_creations');data.planNoteLinks=await rows('origen_plan_note_links');}
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_workspace_sheets'")).rows.length){data.workspaceSheets=await rows('origen_workspace_sheets');data.workspaceSheetReceipts=await rows('origen_workspace_sheet_receipts');}
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_institution_affiliation_requests'")).rows.length)data.institutionAffiliationRequests=(await c.query('SELECT parent_name,parent_website,unit_name,unit_type,status,review_note,created_at,updated_at FROM origen_institution_affiliation_requests WHERE auth0_subject=$1',[subject])).rows;
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_privacy_preferences'")).rows.length){data.formatVersion=4;data.privacyPreferences=await rows('origen_privacy_preferences');}
   if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_eligibility'")).rows.length){data.eligibility=(await c.query('SELECT age_band,audience,status,notice_version,request_id,guardian_email,permission_expires_at,decided_at FROM origen_eligibility WHERE subject_hash=$1',[subjectHash(subject)])).rows;data.permissionEvents=(await c.query('SELECT request_id,notice_version,decision,occurred_at FROM origen_permission_events WHERE subject_hash=$1',[subjectHash(subject)])).rows;}
   if((await c.query("SELECT to_regprocedure('origen_coordinator_export()') AS fn")).rows[0]?.fn)data.coordinatorSharing=(await c.query('SELECT origen_coordinator_export() AS result')).rows[0].result;
   if((await c.query("SELECT to_regprocedure('origen_coordinator_application_command(jsonb)') AS fn")).rows[0]?.fn)data.coordinatorApplication=(await c.query(`SELECT origen_coordinator_application_command('{"action":"application-status"}'::jsonb) AS result`)).rows[0].result;
   // No invite tokens/hashes, other participants' private data or identity credentials.
   await c.query('COMMIT');return data;
  }
  if(!resetting&&(input.action!=='delete'||input.confirmation!=='DELETE'))throw fail(400,'confirmation_required');
  if((await c.query('SELECT institution_id FROM origen_institution_members WHERE auth0_subject=$1',[subject])).rows.length)throw fail(409,'institution_membership_requires_review');
  if((await c.query('SELECT id FROM origen_institution_reviews WHERE reviewer_subject=$1',[subject])).rows.length)throw fail(409,'reviewer_records_require_review');
  if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_institution_affiliation_requests'")).rows.length&&(await c.query('SELECT id FROM origen_institution_affiliation_requests WHERE reviewer_subject=$1',[subject])).rows.length)throw fail(409,'reviewer_records_require_review');
  if(account){
   // Restricted runtime can read links; the scoped unlink function takes the
   // row lock with its existing authority, without granting table UPDATE.
   const links=(await c.query('SELECT id FROM origen_student_links WHERE owner_account_id=$1 OR member_account_id=$1 ORDER BY id',[account.id])).rows;
   for(const link of links)await unlinkFamily(c,account.id,link.id);
  }
  if(resetting){
   // Delete the app workspace through its existing cascading foreign keys.
   // Keep Auth0 credentials and eligibility so the next login can start setup.
   if(account)await c.query('DELETE FROM origen_accounts WHERE id=$1',[account.id]);
   await c.query('COMMIT');return {reset:true};
  }
  await c.query('INSERT INTO origen_closed_accounts(subject_hash) VALUES($1) ON CONFLICT(subject_hash) DO NOTHING',[subjectHash(subject)]);
  if((await c.query("SELECT table_name FROM information_schema.tables WHERE table_name='origen_eligibility'")).rows.length)await c.query('DELETE FROM origen_eligibility WHERE subject_hash=$1',[subjectHash(subject)]);
  if(account)await c.query('DELETE FROM origen_accounts WHERE id=$1',[account.id]);
  await c.query('DELETE FROM origen_institution_representatives WHERE auth0_subject=$1',[subject]);
  await c.query('COMMIT');return {deleted:true,identityProviderDeletion:'pending',backupDeletion:'provider_retention',closureReceipt:'subject_sha256'};
 }catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}finally{c.release();}
};}
export function createLifecycleHandler(database,{env=process.env,lookup=trustedIdentity}={}){const run=createLifecycleRepository(database);return async(req,res,next)=>{
 if(req.url?.split('?')[0]!=='/api/account-data')return next();
 const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
 if(!req.origenAuthorized||!req.origenIdentity?.sub)return send(401,{error:'authentication_required'});
 if(req.method!=='POST')return send(405,{error:'method_not_allowed'});
 if(!req.headers['content-type']?.startsWith('application/json'))return send(415,{error:'json_required'});
 try{
  let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>512)return send(413,{error:'too_large'});}
  let input;try{input=JSON.parse(raw);}catch{throw fail(400,'invalid_request');}
  if(!input||Array.isArray(input)||!['export','delete','reset-test-session'].includes(input.action)||Object.keys(input).some(k=>!['action','confirmation'].includes(k)))throw fail(400,'invalid_request');
  const identity=input.action==='reset-test-session'?await lookup(req,env):undefined;
  if(input.action!=='reset-test-session'&&!recentlyAuthenticated(req.origenIdentity))return send(403,{error:'reauthentication_required'});
  if(input.action==='export')await recordPrivacyEvent(database,req.origenIdentity.sub,'export_requested','account');
  const result=await run(req.origenIdentity.sub,input,identity);
  if(input.action==='export')await recordPrivacyEvent(database,req.origenIdentity.sub,'export_prepared','account');
  return send(200,result);
 }catch(error){const known=[400,403,409].includes(error.status);if(!known)req.log?.({event:'database_error',code:safeErrorCode(error)});return send(known?error.status:503,{error:known?error.message:'account_data_unavailable'});}
};}
