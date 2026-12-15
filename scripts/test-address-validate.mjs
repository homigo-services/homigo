/**
 * Address quality tests that do not depend on TypeScript path imports.
 * Full extraction is covered by npm run test:whatsapp:booking (ADDR-* / PREV-*).
 * Usage: npm run test:address
 */

const DUMMY_WORDS = new Set([
  "test",
  "hello",
  "xyz",
  "abc",
  "abcd",
  "qbcd",
  "qwerty",
  "asdf",
  "aaaa",
]);

const BROAD = ["navi mumbai", "mumbai", "pune", "thane", "hyderabad"];
const VISIT_HINT =
  /\b(flat|house|apartment|apt|building|society|sector|plot|wing|floor|room|residency|heights|nagar|road|street|landmark|shop|office)\b/i;
const BUILDING_TAIL = /\b(heights|society|residency|building|tower|complex|apartments|chs)\b/i;

function isValidIndianPincode(value) {
  return /^[1-9]\d{5}$/.test(String(value ?? "").trim());
}

function latinLetters(value) {
  return value.toLowerCase().replace(/[^a-z]/g, "");
}

function isGibberishToken(value) {
  const normalized = String(value).trim().toLowerCase().replace(/\s+/g, " ");
  const letters = latinLetters(normalized);
  if (DUMMY_WORDS.has(normalized) || DUMMY_WORDS.has(letters)) return true;
  if (normalized.length >= 3 && /^(.)\1+$/i.test(normalized.replace(/\s/g, ""))) return true;
  if (/abcd|qwer|asdf|zxcv/.test(letters)) return true;
  if (letters.length >= 3 && letters.length <= 8 && !/[aeiou]/i.test(letters)) return true;
  return false;
}

function isDigitsOnly(text) {
  return /^\d+$/.test(text.trim());
}

function extractFlat(text) {
  const labeled = text.match(
    /\b(?:flat|house|door|plot|shop|office|room|apt|apartment)\s*(?:no\.?|number|#)?\s*(\d+[A-Za-z]?)\b/i,
  );
  if (labeled) return labeled[1];
  const beforeBuilding = text.match(/\b(\d+[A-Za-z]?)\s+[\w'.]+(?:\s+[\w'.]+){0,3}\s+(?:heights|society|residency|building|tower|complex)\b/i);
  return beforeBuilding?.[1] ?? null;
}

function extractBuilding(text) {
  const match = text.match(/\b([\w'.]+(?:\s+[\w'.]+){0,3}\s+(?:heights|society|residency|building|tower|complex|apartments))\b/i);
  return match?.[1] ?? null;
}

function hasVisitAddressDetails(value) {
  const text = String(value).trim();
  const withoutPin = text.replace(/\b[1-9]\d{5}\b/g, " ").replace(/\s+/g, " ").trim();
  if (withoutPin.length < 8) return false;
  if (extractFlat(text) && extractBuilding(text)) return true;
  const hasHint = VISIT_HINT.test(text) || BUILDING_TAIL.test(text);
  const hasNumber = Boolean(extractFlat(text));
  const wordCount = withoutPin.split(" ").filter((w) => /[a-z]/i.test(w) && w.length >= 3).length;
  if (hasHint && hasNumber && wordCount >= 2) return true;
  return false;
}

function extractPin(text) {
  return text.match(/\b([1-9]\d{5})\b/)?.[1] ?? null;
}

function isBroadOnly(text) {
  const lower = text.toLowerCase();
  const stripped = [...BROAD].sort((a, b) => b.length - a.length).reduce(
    (acc, name) => acc.replace(new RegExp(`\\b${name}\\b`, "gi"), " "),
    lower,
  );
  return stripped.replace(/[^\p{L}\p{N}]+/gu, " ").trim().length === 0;
}

function extractArea(text) {
  const withoutPin = text.replace(/\b[1-9]\d{5}\b/g, " ");
  const remaining = [...BROAD].sort((a, b) => b.length - a.length).reduce(
    (acc, name) => acc.replace(new RegExp(`\\b${name}\\b`, "gi"), " "),
    withoutPin,
  );
  const cleaned = remaining
    .replace(/\b(?:flat|house|apartment)\s+\d+[A-Za-z]?\b/gi, " ")
    .replace(/\b[\w'.]+\s+(heights|society|residency|building|tower|complex)\b/gi, " ")
    .replace(/[.,\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = cleaned.split(" ").filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !isGibberishToken(w));
  return words.slice(-2).join(" ");
}

function locationsAreConsistent(current, saved) {
  const areaOk =
    !current.area ||
    !saved.area ||
    current.area.toLowerCase() === saved.area.toLowerCase() ||
    current.area.toLowerCase().includes(saved.area.toLowerCase()) ||
    saved.area.toLowerCase().includes(current.area.toLowerCase());
  const pinOk = !current.pincode || !saved.pincode || current.pincode === saved.pincode;
  return areaOk && pinOk;
}

const tests = [];
let pass = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass += 1;
}

log("qbcd is gibberish", isGibberishToken("qbcd"));
log("abcd is gibberish", isGibberishToken("abcd"));
log("xyz is gibberish", isGibberishToken("xyz"));
log("test is dummy", isGibberishToken("test"));
log("hello is dummy", isGibberishToken("hello"));
log("aaaa is gibberish", isGibberishToken("aaaa"));
log("qwerty is gibberish", isGibberishToken("qwerty"));
log("1234 is not a pincode", isDigitsOnly("1234") && !isValidIndianPincode("1234"));
log("123456 is a pincode format but not a complete address", isValidIndianPincode("123456") && !hasVisitAddressDetails("123456"));
log("Kharghar is not gibberish", !isGibberishToken("Kharghar"));
log("Navi Mumbai is broad-only", isBroadOnly("Navi Mumbai"));
log("Mumbai is broad-only", isBroadOnly("Mumbai"));
log("Pune is broad-only", isBroadOnly("Pune"));
log("410210 is a valid Indian pincode", isValidIndianPincode("410210"));
log("400706 is a valid Indian pincode", isValidIndianPincode("400706"));
log("41021 is invalid", !isValidIndianPincode("41021"));
log("4102100 is invalid", !isValidIndianPincode("4102100"));
log("000000 is invalid", !isValidIndianPincode("000000"));
log("041021 is invalid", !isValidIndianPincode("041021"));
log("ABC123 is invalid", !isValidIndianPincode("ABC123"));
log(
  "Flat 302 Sai Heights Kharghar 410210 has visit details + pin",
  hasVisitAddressDetails("Flat 302 Sai Heights Kharghar 410210") &&
    extractPin("Flat 302 Sai Heights Kharghar 410210") === "410210",
);
log(
  "Kharghar 410210 has pin but not visit details",
  extractPin("Kharghar 410210") === "410210" && !hasVisitAddressDetails("Kharghar 410210"),
);
log(
  "1234 in a sentence is not a pincode",
  extractPin("House 12 near 1234") == null,
);
log(
  "complete address extracts area Kharghar",
  /kharghar/i.test(extractArea("Flat 302, Sai Heights, Sector 15, Kharghar, Navi Mumbai 410210")),
  extractArea("Flat 302, Sai Heights, Sector 15, Kharghar, Navi Mumbai 410210"),
);
log(
  "missing pin still has visit details",
  hasVisitAddressDetails("Flat 302 Sai Heights Kharghar") &&
    extractPin("Flat 302 Sai Heights Kharghar") == null,
);
log(
  "broad city address has pin but not a specific leftover area",
  extractPin("Flat 302 Sai Heights Navi Mumbai 400706") === "400706" &&
    !/kharghar|kamothe|vashi/i.test(extractArea("Flat 302 Sai Heights Navi Mumbai 400706")),
);
log("flat 302 extracted", extractFlat("Flat 302, Sai Heights") === "302");
log(
  "building extracted",
  /sai heights/i.test(extractBuilding("Flat 302, Sai Heights, Kharghar") ?? ""),
);
log(
  "House 12 Shree Ganesh Society has visit details",
  hasVisitAddressDetails("House 12 Shree Ganesh Society Kamothe 410209"),
);
log(
  "saved Vashi vs current Kharghar is inconsistent",
  !locationsAreConsistent(
    { area: "Kharghar", pincode: "410210" },
    { area: "Vashi", pincode: "400703" },
  ),
);
log(
  "same Kharghar pincode is consistent",
  locationsAreConsistent(
    { area: "Kharghar", pincode: "410210" },
    { area: "Kharghar", pincode: "410210" },
  ),
);
log(
  "saved incomplete address missing pin",
  hasVisitAddressDetails("Flat 302 Sai Heights Navi Mumbai") &&
    extractPin("Flat 302 Sai Heights Navi Mumbai") == null &&
    isBroadOnly("Navi Mumbai"),
);
log(
  "malformed 403,10g1,ib is not a complete visit address",
  !hasVisitAddressDetails("403,10g1, ib 410221, panvel"),
);
log(
  "Kharghar 410210 is location only, not a complete address",
  !hasVisitAddressDetails("Kharghar 410210") && extractPin("Kharghar 410210") === "410210",
);

console.log(`\n${pass}/${tests.length} address quality tests passed`);
if (pass !== tests.length) process.exit(1);
