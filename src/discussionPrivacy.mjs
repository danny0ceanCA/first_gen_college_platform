export function discussionAuthor(firstName, fallback) {
 const name = firstName?.trim().normalize('NFKC').split(/\s+/u)[0];
 return name && /^\p{L}[\p{L}\p{M}]*(?:[-'’]\p{L}[\p{L}\p{M}]*)*$/u.test(name) ? name : fallback;
}

export function containsDiscussionContact(text) {
 const normalized = text.replace(/%([0-7][\da-f])/gi, (_, code) => String.fromCharCode(Number.parseInt(code, 16)))
  .normalize('NFKC').replace(/[\p{Cf}\uFE0E\uFE0F]/gu, '').replace(/\p{Pd}/gu, '-');
 const email = /[\p{L}\p{N}_.+%'-]+\s*@\s*[\p{L}\p{N}-]+(?:\s*\.\s*[\p{L}\p{N}-]+)+/u;
 const disguisedEmail = /[\p{L}\p{N}_.+%'-]+\s*(?:\(at\)|\[at\]|\barroba\b|\s+at\s+)\s*[\p{L}\p{N}-]+\s*(?:\.|\(dot\)|\[dot\]|\s+(?:dot|punto)\s+)\s*\p{L}{2,}/iu;
 if (email.test(normalized) || disguisedEmail.test(normalized) || /\b(?:mailto|tel|sms)\s*:/iu.test(normalized)) return true;

 // College discussions commonly include academic years and calendar dates.
 const withoutDates = normalized
  .replace(/\b(?:19|20)\d{2}\s*-\s*(?:19|20)\d{2}\b/gu, ' ')
  .replace(/\b(?:19|20)\d{2}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}\/(?:19|20)\d{2}\b/gu, ' ');
 const phoneCandidates = withoutDates.matchAll(/\p{Nd}+(?:[\t ./()\-]+\p{Nd}+)*/gu);
 return [...phoneCandidates].some(([candidate]) => [...candidate.matchAll(/\p{Nd}/gu)].length >= 7);
}
