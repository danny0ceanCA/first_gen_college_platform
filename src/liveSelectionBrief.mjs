import {normalizedText} from './researchRecord.mjs';

// A literal, topic-independent word match also works for unfamiliar programs and
// forms. These small bilingual groups bridge common differences in phrasing.
const equivalents = [
 'housing rent renting rental vivienda alojamiento alquiler alquilar renta rentar',
 'scholarship scholarships beca becas',
 'essay essays ensayo ensayos',
 'schedule schedules horario horarios',
 'transportation transit transporte',
 'deadline deadlines plazo plazos',
];
const termKeys = new Map(equivalents.flatMap(group => {
 const words = group.split(' ');
 return words.map(word => [word, words[0]]);
}));
const ordinaryWords = new Set((
 'a an the to of on at off for from by this that these those my our your me her his him their they them she he we i with about and or is are was were be been being do does did have had has can could would should will what where who whom how why which when ' +
 'like want wants know tell help need needs please talk discuss student college university campus school go going plan plans said says again okay yes ' +
 'one ones anything something else more start continue next first now today remember recall family son daughter child ' +
 'a al con como cual cuales cuanto cuando quien donde por para de del el ella ellos ellas en es esa ese eso esta este los las la le lo mi mis tu tus su sus se si un una y o que ' +
 'hay hemos tiene tienen tengo puede pueden puedes puedo podria podemos quiero queremos saber dime ayuda hablar sobre favor universidad estudiante plan planes quisiera gustaria ' +
 'algo mas ahora primero seguir empezar hijo hija puedes recuerdas sabes'
).split(/\s+/u));
function terms(value, excludedNames) {
 return new Set(normalizedText(value).split(' ')
  .filter(word => word && !ordinaryWords.has(word) && !excludedNames.has(word) && /\p{L}/u.test(word))
  .map(word => termKeys.get(word) || word));
}

const profileFields = ['name','goals','school','interest','stage','institutions','entryTerm'];
// Choose a field only when the caller asks for the saved value. Mentioning a
// school or a semester in a question about something else is not sufficient.
const profileQuestions = {
 entryTerm: [
  /\b(?:entry term|intended term|start term|semestre de ingreso|periodo de ingreso)\b/u,
  /\b(?:what|which) (?:term|semester) (?:is|does|will|did) (?:he|she|the student)\b/u,
  /\b(?:que|cual) semestre (?:quiere|piensa|planea|empezara|comenzara|entrara)\b/u,
  /\bwhen (?:will|does|is) (?:he|she|the student) (?:plan to |planning to |hoping to |going to )?(?:start|enter|begin) college\b(?! applications?)/u,
  /\bcuando (?:planea |quiere |piensa )?(?:empezar|empezara|empieza|comenzar|comienza|entrar|entrara) (?:en |a )?la universidad\b/u,
 ],
 institutions: [
  /\b(?:which|what) (?:colleges|universities|campuses|schools) (?:is|are|has|have|does) .{0,28}(?:consider|look|appl|chosen|shortlist)/u,
  /\b(?:que|cuales) (?:universidades|escuelas|campus) .{0,36}(?:consider|interes|solicit|postul)/u,
  /\b(?:(?:college|campus) (?:shortlist|list)|lista de universidades)\b/u,
 ],
 school: [
  /\b(?:current school|which school (?:does|did) (?:he|she) attend|what school does (?:he|she) (?:attend|go to))\b/u,
  /\b(?:escuela actual|(?:que|cual) escuela (?:estudia|asiste) (?:ahora|actualmente))\b/u,
 ],
 interest: [
  /\b(?:what (?:does|would) (?:he|she) (?:want|like) to study|(?:his|her|their) (?:academic interests|intended major))\b/u,
  /\b(?:que (?:quiere|le gustaria) estudiar|(?:sus|mis) intereses academicos)\b/u,
 ],
 stage: [/\b(?:(?:what|which) grade (?:is|are)|(?:education|school) stage|en que grado (?:esta|va)|nivel educativo)\b/u],
 goals: [/\b(?:(?:his|her|their|our) (?:college |academic )?goals|(?:sus|nuestras) metas(?: academicas)?)\b/u],
};
function requestedProfileField(plain) {
 const matches=Object.entries(profileQuestions).filter(([,patterns])=>patterns.some(pattern=>pattern.test(plain)));
 return matches.length===1?matches[0][0]:null;
}

// Only the latest substantive clause can change the default packet. Leave
// name-only choices, backchannels, and open-ended requests in their usual flow.
export function selectionQuestion(text, names = []) {
 const clause = String(text || '').slice(-800).trim().match(/[^.!?。！？]+[?？]?/gu)?.at(-1)?.trim();
 if (!clause) return '';
 const plain = normalizedText(clause);
 const request = /\b(?:what|where|when|which|how|why|tell me|help me with|i want to (?:know|discuss|talk about)|i need help with|can we|can you|could we|could you|quiero (?:saber|hablar de)|necesito ayuda con|puedes|podemos|podria|hablemos de|hablame de|que hay de)\b/u;
 if (!/[¿?？]/u.test(clause) && !request.test(plain) && !/^(?:que|cual|cuando|como|donde|cuanto)\b/u.test(plain)) return '';
 const excludedNames = new Set((Array.isArray(names)?names:[]).flatMap(name => normalizedText(name).split(' ')));
 return terms(clause, excludedNames).size || requestedProfileField(plain) ? clause : '';
}

function asksAttendanceCost(plain) {
 // An overall attendance budget depends on the student's living arrangement.
 // Keep an exact sourced statement, including an unspecified off-campus plan.
 // Questions about a particular fee, grant or bus ride don't imply a budget.
 const narrowCost=/\b(?:tuition|fees?|charges?|matricula|colegiatura|cuotas?|fafsa|aid|ayuda|grants?|becas?|loans?|prestamos?|scholarships?|bus(?:es)?|fare|commut\w*|transit|travel|visit\w*|tour\w*|transporte|autobus|pasaje|viaje)\b/u;
 const attend=/\b(?:attend|attending|go(?:ing)? to|study at|ir a|asistir a|estudiar en)\b/u;
 const price=/\b(?:costs?|how much|cuanto|costo|cuesta|costar\w*)\b/u;
 const attendanceBudget=/\b(?:cost of attendance|attendance budget|costo de asistencia|presupuesto de asistencia|coa)\b/u;
 return !narrowCost.test(plain)&&(attendanceBudget.test(plain)||price.test(plain)&&attend.test(plain));
}

function relevantRecord(records, question, name, attendanceCost) {
 const excludedNames = new Set(normalizedText(name).split(' '));
 if(attendanceCost){
  const living=/^(?:off campus|on campus|fuera del campus|en el campus)$|\b(?:liv(?:e[sd]?|ing)|stay(?:s|ing)?) (?:off campus|on campus|with (?:my |his |her |their )?(?:family|parents|relatives))\b|\bviv\w* (?:fuera del campus|en el campus|con (?:mi |su |la )?(?:familia|padres|familiares))\b/u;
  const candidates=records.filter(record=>terms(record.content,excludedNames).has('housing')||living.test(normalizedText(record.content)));
  if(candidates.length)return candidates.length===1?candidates[0]:null;
 }
 const requested = terms(question, excludedNames);
 const matches = records.filter(record => {
  const evidence = terms(record.content, excludedNames);
  return [...requested].some(term => evidence.has(term));
 });
 // More than one possible record may include a later correction or a different
 // reporter. Preserve the existing order when the caller didn't single one out.
 return matches.length === 1 ? matches[0] : null;
}

// One complete voice snapshot, never fragments of a dossier. Whole fields and
// qualified records only: truncation could remove a correction or attribution.
// UTF-8 bytes conservatively bound the Live append's 500-token limit.
export function liveSelectionBrief(context,mode,callId,observe=()=>{},callerText=''){
 const scope=context?.scope||{},brief=context?.openingBrief;
 const measured=value=>{try{observe({contextAvailable:profileFields.filter(key=>scope.confirmed&&brief?.studentId===scope.studentId&&typeof brief?.profile?.[key]==='string'&&brief.profile[key].trim()).length,contextIncluded:Object.keys(value?.profile||{}).length,contextBytes:value?new TextEncoder().encode(JSON.stringify(value)).length:0});}catch{}return value;};
 mode=['caller_first','leave_floor','conditional_recap'].includes(mode)?mode:'leave_floor';
 const snapshot={kind:'confirmed-student-brief',...(callId?{callId}:{}),studentId:scope.studentId??null,mode,partial:true,profile:{}};
 const fits=value=>new TextEncoder().encode(JSON.stringify(value)).length<=480;
 if(!fits(snapshot))return measured(null);
 if(!scope.confirmed||!brief||brief.studentId!==scope.studentId)return measured(snapshot);
 if(scope.studentId===null)return measured(snapshot);
 const records=Array.isArray(brief.records)?brief.records.filter(record=>typeof record?.content==='string'&&record.content.trim()):[];
 const name=brief.profile?.name;
 const question=mode==='caller_first'?selectionQuestion(callerText,[name]):'';
 function addField(key){
  const value=brief.profile?.[key];
  if(typeof value!=='string'||!value.trim())return;
  const nextProfile={...snapshot.profile,[key]:value};
  if(fits({...snapshot,profile:nextProfile}))snapshot.profile=nextProfile;
 }
 addField('name');
 if(question){
  const plain=normalizedText(question);
  const attendanceCost=asksAttendanceCost(plain);
  const field=attendanceCost?null:requestedProfileField(plain);
  if(field)addField(field);
  const record=relevantRecord(records,question,name,attendanceCost);
  // Reserve room for an identified fact, including its full qualifications,
  // before optional profile fields. Keep the selected name whenever it fits.
  if(record&&fits({...snapshot,record}))snapshot.record=record;
 }
 for(const key of profileFields)if(!Object.hasOwn(snapshot.profile,key))addField(key);
 if(snapshot.record)return measured(snapshot);
 for(const record of records){
  const next={...snapshot,record};
  if(fits(next)){snapshot.record=record;break;}
 }
 return measured(snapshot);
}
