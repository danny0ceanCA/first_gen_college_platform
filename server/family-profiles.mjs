export const sharedColumns=['name','stage','interest','gpa','color','institutions','entry_term','school','activities','goals'];

// A linked student has a local row for private notes and history. Read current
// academic fields from the profile that owns them for as long as the link exists.
export async function readFamilyProfiles(client,accountId,{studentId,view='family'}={}){
 const sharedJoin=client.isolated
  ? 'LEFT JOIN LATERAL origen_shared_profile(m.id) s ON true'
  : `LEFT JOIN origen_student_links l ON l.member_account_id=m.account_id AND l.member_student_id=m.id
     LEFT JOIN origen_students s ON s.account_id=l.owner_account_id AND s.id=l.owner_student_id`;
 const fields=view==='goal'?['goals']:sharedColumns;
 const sharedFields=fields.map(column=>{
  const key=column==='entry_term'&&view==='family'?'entryTerm':column;
  return `COALESCE(s.${column},m.${column}) AS "${key}"`;
 });
 const columns=['m.id',...sharedFields];
 if(view!=='goal')columns.push('m.needs','m.notes');
 if(view==='export')columns.push('m.account_id','m.created_at','m.updated_at');
 const oneStudent=studentId!==undefined;
 const result=await client.query(`SELECT ${columns.join(',')} FROM origen_students m ${sharedJoin}
  WHERE m.account_id=$1 ${oneStudent?'AND m.id=$2':''} ORDER BY m.created_at,m.id`,
  oneStudent?[accountId,studentId]:[accountId]);
 return result.rows;
}
