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
