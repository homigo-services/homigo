/**
 * First-class address-change and "address not yet provided" intents.
 * Deterministic. No LLM. Phrase-order and language variants, not exact strings.
 * This module must stay dependency-free to avoid circular imports.
 */

/** Customer wants to change, enter, or correct the service address/location. */
const ADDRESS_CHANGE_RE =
  /((address|adress|location|pincode|pin\b|area|पत्ता|पता)\s*.{0,24}\s*(change|update|correct|edit|wrong|incorrect|badla|badlay|बदला|बदलाय|करायच|करायचं|करायचे|करायची|karaych|karaycha|karayche|karaychi|karna|galat|गलत|चुकी)|((change|update|correct|edit|enter|give|share|provide|badla|बदला|करायच|karaych|दायच|द्ययच)\s*.{0,24}\s*(address|adress|location|pincode|pin\b|area|पत्ता|पता))|(wrong|incorrect|galat|गलत|चुकीच[ाेी]?)\s*(address|adress|location|pincode|pin\b|पत्ता|पता)|(i\s+(want|need|have)\s+to\s+(change|update|correct|edit|enter|give|share|provide)\s+(my\s+)?(address|location|pincode|pin))|(let\s+me\s+(give|enter|share|send|provide)\s+(my\s+)?(address|location))|(new|another|different|naya|nayaa|नया|नवीन|दुसर)\s+(address|location|पत्ता|पता)|(address|location|पत्ता|पता)\s+(badla|change|update|करायच|karaych|बदलाय|दायच)|(मला|माझा|मुझे|मेरा|मैं|मी)\s*.{0,20}\s*(address|location|पत्ता|पता|पिन|pincode)\s*.{0,16}\s*(change|बदला|करायच|karaych|अपडेट|गलत|चुकी|galat|karna)|पत्ता\s*बदला|पता\s*बदल|पिनकोड\s*(बदल|गलत|चुकी)|मला\s+location\s+बदला|चुकीच[ाेी]?\s*(pincode|pin|पिन)|address\s+galat|पत्ता\s+चुकी)/i;

/** Customer is saying they have not provided an address yet — not an area name. */
const ADDRESS_NOT_YET_RE =
  /((have\s+not|haven'?t|did\s+not|didn'?t|not\s+yet|still\s+not|ajun|अजून|अभी|abhi)\s*.{0,24}\s*(address|adress|location|पत्ता|पता)\s*.{0,16}\s*(given|gave|provided|shared|sent|entered|dila|dilach|diya|diye|दिला|दिया)?)|((have\s+not|haven'?t|did\s+not|didn'?t)\s+(give[n]?|provide[d]?|share[d]?)\s+(my\s+)?(address|location|पत्ता|पता))|((address|adress|location|पत्ता|पता)\s*.{0,16}\s*(have\s+not|haven'?t|did\s+not|didn'?t|not\s+yet|still\s+not|nahi|nahiye|नही|नहीं|नाही)\s*.{0,12}\s*(given|gave|provided|dila|dilach|diya|दिला|दिया)?)|((maine|maine|mi|me|मैंने|मी)\s*.{0,16}\s*(ajun|अजून|अभी|abhi|abhi\s+tak)?\s*.{0,12}\s*(address|adress|पत्ता|पता)\s*.{0,12}\s*(nahi|nahiye|नही|नहीं|नाही|dilach\s+nahi|दिया\s+नही|दिला\s+नाही|दिलाच\s+नाही))|(i\s+(still\s+)?(have\s+not|haven'?t|did\s+not|didn'?t)\s+(give[n]?|provide[d]?|share[d]?|send|sent|enter(ed)?)\s+(my\s+)?(address|location))|(address\s+dilach\s+nahi)|(पत्ता\s+(अजून\s+)?(दिला|दिलाच)\s+(नाही|नही))|(अजून\s+पत्ता\s+दिला)|(अभी\s+address\s+नहीं)/i;

export function looksLikeAddressChangeIntent(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || looksLikeAddressNotYetProvided(trimmed)) return false;
  return ADDRESS_CHANGE_RE.test(trimmed);
}

export function looksLikeAddressNotYetProvided(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return ADDRESS_NOT_YET_RE.test(trimmed);
}

export function looksLikeAddressMetaIntent(text: string): boolean {
  return looksLikeAddressNotYetProvided(text) || looksLikeAddressChangeIntent(text);
}

/** WhatsApp click-to-chat / profile icebreakers are not a locality. */
const PROMOTIONAL_ICEBREAKER_RE =
  /interested\s+in[\s\S]{0,60}?business|(?:learn(?:ing)?|jaanna|janun|jaanu|जाणून)[\s\S]{0,60}?(?:business|व्यवसाय)|(?:business|व्यवसाय)[\s\S]{0,40}?(?:baare|bare|baddal|बद्दल|बारे)|(?:aapke|tumchya|tumcha|तुमच्या|आपके|your)[\s\S]{0,40}?(?:business|व्यवसाय)/i;

export function looksLikePromotionalIcebreaker(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return PROMOTIONAL_ICEBREAKER_RE.test(trimmed);
}

/**
 * Customer is pointing at a PIN they already sent. A new 6-digit PIN, or a
 * correction ("wrong pincode"), is not this claim.
 */
const PIN_ALREADY_PROVIDED_RE =
  /((already|pehle|pahile|आधी|अगोदर)\s*.{0,24}\s*(sent|gave|given|shared|provided|diya|dila|दिला|दिया)\s*.{0,16}\s*(pin\s*code|pincode|pin|पिनकोड|पिन))|((pin\s*code|pincode|pin|पिनकोड|पिन)\s*.{0,20}\s*(already|varach|varch|वरच|dila\s+ahe|dila\s+aahe|de\s+diya(?:\s+hai)?|दिला(?:\s+आहे)?|दिया(?:\s+है)?))|(dila\s+ahe\s+(?:pin\s*code|pincode|pin))|((?:pin\s*code|pincode)\s+dila\s+ahe)|((?:pin\s*code|pincode|पिनकोड|पिन)\s+दिला(?:\s+आहे)?)|(maine\s+(?:pin\s*code|pincode)\s+de\s+diya)|(?:^|\s)(i\s+already\s+(?:sent|gave|shared|provided)\s+(?:the\s+)?(?:pin\s*code|pincode|pin|this|it))|(?:te|ti|to)\s+already\s+dila\s+aa?he|(?:pin\s*code|pincode|pin|पिनकोड|पिन)\s+varach\s+dila|already\s+shared\s+(?:this|it)|^(?:dila\s+aa?he|de\s+diya(?:\s+hai)?|pin\s+already\s+sent|already\s+sent(?:\s+the\s+pin)?)$/i;

const NAMED_SERVICE_RE =
  /\b(ac\s*technician|electrician|plumber|carpenter|motor\s*technician|\bac\b|एसी|इलेक्ट्रीशियन|प्लंबर|सुतार|मोटर)\b/i;

/** "Nahi, dusra service pahije" — a different service, without naming which one. */
const UNSPECIFIED_SERVICE_CHANGE_RE =
  /(dusra|dusri|dusrya|doosra|doosri|another|different|vegla|vegli|दुसर[ाीे]|दूसर[ाी]).{0,20}(service|seva|सेवा)|(service|seva|सेवा).{0,16}(badla|change|dusra|another|different)/i;

/**
 * "When will it arrive / I was asking when" is a status question.
 * It is not an area, even when the words are long enough to look like one.
 */
const ARRIVAL_OR_STATUS_QUESTION_RE =
  /\b(kadhi|kab|when)\b[\s\S]{0,40}\b(milel|milal|milega|milta|yeil|yeto|yetil|aayega|aayegi|aavega|hoga|honar)\b|\b(vicharl[aeo]|puchl[aeo]|asked)\b|\b(worker|booking|technician)\b[\s\S]{0,24}\b(kadhi|kab|kiti|status|kuthe|kahan|kab tak)\b|\b(worker|technician)\b[\s\S]{0,32}\b(late|delay|ajun|not arrived|ala nahi|आला नाही)\b|\b(ajun ala nahi|late aahe|worker late|कामगार आला नाही|कर्मचारी नहीं आया)\b/i;

export function looksLikeArrivalOrStatusQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /\d{6}/.test(trimmed)) return false;
  return ARRIVAL_OR_STATUS_QUESTION_RE.test(trimmed);
}

const PROBLEM_RE =
  /\b(leak(?:ing|age)?|drip|tap|pipe|bathroom|toilet|problem|samasya|short|circuit|blocked|jammed|not working|kharab|repair|band)\b|\b(chalu|chalat|start)\b[\s\S]{0,16}\b(nahi|nahin|nahiye|not)\b|\b(nahi|nahin)\b[\s\S]{0,16}\b(chalu|chalat|suru|work)\b|गळ|नळ|टपक|समस्या|बाथरूम/i;
/** A problem sentence is not an address. A bare service request is not a problem sentence. */
export function looksLikeProblemDescription(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /\d{6}/.test(trimmed)) return false;
  if (/\b(flat|house|building|society|pincode|pin)\b/i.test(trimmed) && /\d/.test(trimmed)) {
    return false;
  }
  if (PROBLEM_RE.test(trimmed)) return true;
  return false;
}

export function looksLikeUnspecifiedServiceChange(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || NAMED_SERVICE_RE.test(trimmed)) return false;
  return UNSPECIFIED_SERVICE_CHANGE_RE.test(trimmed);
}

export function looksLikePincodeAlreadyProvided(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /\d{6}/.test(trimmed)) return false;
  if (/\b(wrong|incorrect|galat|badla|change|update|चुकी|गलत|बदला)\b/i.test(trimmed)) {
    return false;
  }
  return PIN_ALREADY_PROVIDED_RE.test(trimmed);
}

/**
 * Strip address-change / not-yet phrasing so leftover tokens can still be
 * a real locality (e.g. "change my address to Palghar").
 */
export function stripAddressMetaPhrases(text: string): string {
  return text
    .replace(ADDRESS_NOT_YET_RE, " ")
    .replace(ADDRESS_CHANGE_RE, " ")
    .replace(
      /\b(mla|mala|maza|mazaa|mujhe|mera|mere|main|mein|mi|me|i|is|my|want|need|to|the|a|an|please|let|give|enter|share|send|provide|change|update|correct|edit|wrong|incorrect|address|adress|location|pincode|pin|area|karaycha|karayche|karaychi|karaych|badla|badlaycha|badlayche|ajun|dilach|dila|diya|diye|nahi|nahin|nahiye|given|gave|haven'?t|didn't|not|yet|still|abhi|naya|nayaa|नवीन|नया|दायचा|दायाचा|द्यायचा|द्यायची|दिला|दिया|चुकीचा|चुकीचे|आहे|है|hai|aahe)\b/gi,
      " ",
    )
    .replace(/[!?]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
