/**
 * Specific-address choices. Shown only when the visit place is missing or unclear.
 * A complete flat, building, area and PIN keeps the existing booking path.
 */

export type AddressClarifyMode =
  | "menu"
  | "building"
  | "landmark"
  | "location"
  | "full"
  | "flat"
  | "ambiguous";

export interface SharedLocation {
  latitude: number;
  longitude: number;
  name: string | null;
  address: string | null;
}

export interface AddressChoiceRow {
  id: string;
  title: string;
  description: string;
}

export interface ClarifyTurn {
  action:
    | "menu"
    | "ask_building"
    | "ask_landmark"
    | "ask_location"
    | "ask_full"
    | "ask_flat"
    | "ask_ambiguous"
    | "saved_building"
    | "saved_landmark"
    | "saved_location"
    | "use_full_text"
    | "passthrough"
    | "repeat";
  mode: AddressClarifyMode;
  building?: string;
  landmark?: string;
  flat?: string;
  token?: string;
  location?: SharedLocation;
}

const CHOICE_ONLY =
  /^(?:[1-4]|building(?:\s*\/\s*society)?(?:\s+che\s+nav)?|society|इमारत|सोसायटी|landmark|जवळचा(?:\s+landmark)?|जवळचा|jawalcha(?:\s+landmark)?|live\s+location|location|लोकेशन|पूर्ण(?:\s+address)?|full\s+address|swatah|स्वतः)$/i;

export function addressChoiceBody(lang: "en" | "mr" | "hi"): string {
  if (lang === "hi") {
    return [
      "अपना सटीक पता चुनें या भरें।",
      "",
      "1. Building / Society का नाम",
      "2. पास का Landmark",
      "3. WhatsApp पर Live Location भेजूंगा",
      "4. पूरा पता खुद लिखूंगा",
    ].join("\n");
  }
  if (lang === "en") {
    return [
      "Choose or type the exact service address.",
      "",
      "1. Building / Society name",
      "2. Nearby landmark",
      "3. I will send a WhatsApp location",
      "4. I will type the full address",
    ].join("\n");
  }
  return [
    "तुमचा नेमका Address निवडा किंवा भरा.",
    "",
    "1. Building / Society चे नाव",
    "2. जवळचा Landmark",
    "3. WhatsApp वर Live Location पाठवेन",
    "4. पूर्ण Address स्वतः लिहीन",
  ].join("\n");
}

export function addressChoiceButtonLabel(lang: "en" | "mr" | "hi"): string {
  if (lang === "hi") return "पता चुनें";
  if (lang === "en") return "Address";
  return "पत्ता निवडा";
}

export function addressChoiceRows(): AddressChoiceRow[] {
  return [
    { id: "addr:building", title: "Building / Society", description: "इमारत किंवा सोसायटीचे नाव" },
    { id: "addr:landmark", title: "जवळचा Landmark", description: "घराजवळची ओळख" },
    { id: "addr:location", title: "Live Location", description: "WhatsApp वरून लोकेशन पाठवा" },
    { id: "addr:full", title: "पूर्ण Address", description: "पत्ता स्वतः लिहा" },
  ];
}

export function clarifyPrompt(
  lang: "en" | "mr" | "hi",
  kind: "building" | "landmark" | "location" | "full" | "flat" | "ambiguous" | "location_failed",
): string {
  const mr = {
    building: "तुमच्या Building / Society चे नाव सांगा.",
    landmark: "तुमच्या घराजवळचा जवळचा Landmark सांगा.",
    location:
      "WhatsApp मध्ये अटॅचमेंट उघडा, Location निवडा आणि हा चॅट उघडा. एकदा पाठवलेला पिनच येतो. सततचा live tracking येत नाही.",
    full: "कृपया तुमचा पूर्ण Address लिहा. Building, Street, Area आणि PIN Code समाविष्ट करा.",
    flat: "कृपया फ्लॅट किंवा घर क्रमांक पाठवा.",
    ambiguous: "हे Building आहे की Landmark? एका शब्दात सांगा.",
    location_failed:
      "लोकेशन मधले ठिकाण मिळाले नाही. अटॅचमेंट > Location वापरा, किंवा 4 दाबून पूर्ण पत्ता लिहा.",
  };
  const hi = {
    building: "अपनी Building / Society का नाम बताएं।",
    landmark: "घर के पास का Landmark बताएं।",
    location:
      "WhatsApp में अटैचमेंट खोलें, Location चुनें और यह चैट खोलें। एक बार भेजा गया पिन आता है। लगातार live tracking नहीं आता।",
    full: "कृपया अपना पूरा पता लिखें। Building, Street, Area और PIN Code शामिल करें।",
    flat: "कृपया फ्लैट या घर नंबर भेजें।",
    ambiguous: "यह Building है या Landmark? एक शब्द में बताएं।",
    location_failed:
      "लोकेशन की जगह नहीं मिली। अटैचमेंट > Location इस्तेमाल करें, या 4 दबाकर पूरा पता लिखें।",
  };
  const en = {
    building: "Please send the building or society name.",
    landmark: "Please send a landmark near your home.",
    location:
      "Open the WhatsApp attachment, choose Location, and send it in this chat. Only that one pin arrives. Continuous live tracking is not available.",
    full: "Please type the full address, including building, street, area and PIN code.",
    flat: "Please send the flat or house number.",
    ambiguous: "Is that a building or a landmark? Reply with one of those words.",
    location_failed:
      "I did not receive a map pin. Use attachment, then Location, or press 4 and type the full address.",
  };
  const table = lang === "hi" ? hi : lang === "en" ? en : mr;
  return table[kind];
}

export function shouldOfferAddressChoices(input: {
  addressComplete: boolean;
  hasBuilding: boolean;
  hasFlat: boolean;
  mode?: string | null;
}): boolean {
  if (input.mode) return false;
  if (input.addressComplete) return false;
  if (input.hasBuilding || input.hasFlat) return false;
  return true;
}

export function parseAddressChoice(text: string): 1 | 2 | 3 | 4 | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 80 || /\d{6}/.test(trimmed)) return null;
  if (/building\s*\/\s*society|इमारत|सोसायटी/i.test(trimmed) && trimmed.length < 48) return 1;
  if (/जवळचा|jawalcha\s+landmark|nearby\s+landmark/i.test(trimmed) && trimmed.length < 48) return 2;
  if (/live\s+location|लोकेशन/i.test(trimmed) && trimmed.length < 64) return 3;
  if (/पूर्ण\s+address|full\s+address|स्वतः/i.test(trimmed) && trimmed.length < 48) return 4;
  const leading = trimmed.match(/^([1-4])(?:\s*[.)-]|\s|$)/);
  if (leading && trimmed.length < 48) return Number(leading[1]) as 1 | 2 | 3 | 4;
  if (!CHOICE_ONLY.test(trimmed) && trimmed.length > 32) return null;
  if (/building|society|इमारत|सोसायटी/i.test(trimmed) && !/landmark|जवळ|location|लोकेशन|पूर्ण|full/i.test(trimmed)) {
    return 1;
  }
  if (/landmark|जवळ|jawal/i.test(trimmed)) return 2;
  if (/location|लोकेशन/i.test(trimmed)) return 3;
  if (/पूर्ण|full\s+address|swatah|स्वतः/i.test(trimmed)) return 4;
  return null;
}

export function parseSharedLocation(block: unknown): SharedLocation | null {
  if (!block || typeof block !== "object") return null;
  const row = block as Record<string, unknown>;
  const latitude = Number(row.latitude);
  const longitude = Number(row.longitude);
  if (!isFiniteCoordinate(latitude, longitude)) return null;
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const address = typeof row.address === "string" ? row.address.trim() : "";
  return {
    latitude,
    longitude,
    name: name || null,
    address: address || null,
  };
}

export function isFiniteCoordinate(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
  );
}

export function sameSharedLocation(
  saved: { latitude?: number | null; longitude?: number | null },
  incoming: SharedLocation,
): boolean {
  return saved.latitude === incoming.latitude && saved.longitude === incoming.longitude;
}

export function recoverClarifyMode(serialized: string): AddressClarifyMode | null {
  const parsed = JSON.parse(serialized) as { address_clarify_mode?: string };
  const mode = parsed.address_clarify_mode;
  if (
    mode === "menu" ||
    mode === "building" ||
    mode === "landmark" ||
    mode === "location" ||
    mode === "full" ||
    mode === "flat" ||
    mode === "ambiguous"
  ) {
    return mode;
  }
  return null;
}

export function copyBookingAddress<T extends Record<string, unknown>>(address: T): T {
  return { ...address };
}

const PLACE_WORD = /^[\p{L}][\p{L}\d .'-]{1,80}$/u;

export function clarificationTurn(input: {
  text: string;
  mode: AddressClarifyMode | null;
  location?: SharedLocation | null;
  locationInvalid?: boolean;
  hasArea: boolean;
  hasPin: boolean;
  hasBuilding: boolean;
  hasFlat: boolean;
  pendingToken?: string | null;
  repeats?: number;
  isGreeting?: boolean;
  isCancel?: boolean;
  looksComplete?: boolean;
}): ClarifyTurn {
  const mode = input.mode ?? "menu";
  if (input.isCancel) return { action: "passthrough", mode };

  if (input.locationInvalid) {
    return { action: "ask_location", mode: "location" };
  }
  if (input.location) {
    return { action: "saved_location", mode: "location", location: input.location };
  }

  if (input.isGreeting) return { action: "repeat", mode };

  const choice = parseAddressChoice(input.text);
  if (choice && (mode === "menu" || mode === "ambiguous" || isChoiceSwitch(input.text))) {
    return choiceTurn(choice);
  }

  if (mode === "menu") {
    if (input.looksComplete) return { action: "use_full_text", mode: "full" };
    if (isAmbiguousPlace(input.text)) {
      return { action: "ask_ambiguous", mode: "ambiguous", token: cleanPlace(input.text) };
    }
    return { action: "repeat", mode: "menu" };
  }

  if (mode === "ambiguous") {
    if (choice === 1 && input.pendingToken) {
      return { action: "saved_building", mode: "building", building: input.pendingToken };
    }
    if (choice === 2 && input.pendingToken) {
      return { action: "saved_landmark", mode: "landmark", landmark: input.pendingToken };
    }
    return { action: "ask_ambiguous", mode: "ambiguous", token: input.pendingToken ?? undefined };
  }

  if (mode === "building") {
    if (choice === 2) return choiceTurn(2);
    const building = cleanPlace(input.text);
    if (!building || !PLACE_WORD.test(building)) {
      return input.repeats ? { action: "ask_ambiguous", mode: "ambiguous", token: building } : { action: "ask_building", mode: "building" };
    }
    return { action: "saved_building", mode: "building", building };
  }

  if (mode === "landmark") {
    if (choice === 1) return choiceTurn(1);
    const landmark = cleanPlace(input.text);
    if (!landmark || !PLACE_WORD.test(landmark)) {
      return { action: "ask_landmark", mode: "landmark" };
    }
    return { action: "saved_landmark", mode: "landmark", landmark };
  }

  if (mode === "location") {
    if (input.looksComplete || choice === 4) return { action: "use_full_text", mode: "full" };
    return { action: "ask_location", mode: "location" };
  }

  if (mode === "full") {
    if (!input.text.trim()) return { action: "ask_full", mode: "full" };
    return { action: "use_full_text", mode: "full" };
  }

  if (mode === "flat") {
    const flat = flatFromText(input.text);
    if (!flat) return { action: "ask_flat", mode: "flat" };
    return { action: "saved_building", mode: "flat", flat, building: undefined };
  }

  return { action: "menu", mode: "menu" };
}

function choiceTurn(choice: 1 | 2 | 3 | 4): ClarifyTurn {
  if (choice === 1) return { action: "ask_building", mode: "building" };
  if (choice === 2) return { action: "ask_landmark", mode: "landmark" };
  if (choice === 3) return { action: "ask_location", mode: "location" };
  return { action: "ask_full", mode: "full" };
}

function isChoiceSwitch(text: string): boolean {
  return CHOICE_ONLY.test(text.trim());
}

function isAmbiguousPlace(text: string): boolean {
  const place = cleanPlace(text);
  if (!place || parseAddressChoice(text)) return false;
  return PLACE_WORD.test(place) && place.split(/\s+/).length <= 3 && !/\d{6}/.test(place);
}

function cleanPlace(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 80);
}

function flatFromText(text: string): string | null {
  const match = text.match(/\b(?:flat|flt|house|room|wing)?\s*#?\s*([A-Za-z]?\d{1,5}[A-Za-z]?)\b/i);
  return match?.[1] ?? null;
}

/** Adds landmark and coordinates to this booking's address line without changing area. */
export function snapshotAddressLine(
  address: string,
  parts: {
    landmark?: string | null;
    latitude?: number | null;
    longitude?: number | null;
  },
): string {
  const base = address.trim();
  const extra: string[] = [];
  const landmark = parts.landmark?.trim() ?? "";
  if (landmark && !base.toLowerCase().includes(landmark.toLowerCase())) {
    extra.push(`Landmark ${landmark}`);
  }
  if (typeof parts.latitude === "number" && typeof parts.longitude === "number") {
    const coords = `${parts.latitude.toFixed(5)}, ${parts.longitude.toFixed(5)}`;
    if (!base.includes(coords)) extra.push(coords);
  }
  return [base, ...extra].filter((part) => part.length > 0).join(", ");
}

export function addressSummary(parts: {
  flat?: string | null;
  building?: string | null;
  landmark?: string | null;
  addressLine?: string | null;
  area?: string | null;
  pincode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}): string {
  const coords =
    typeof parts.latitude === "number" && typeof parts.longitude === "number"
      ? `${parts.latitude.toFixed(5)}, ${parts.longitude.toFixed(5)}`
      : null;
  const items = [
    parts.flat ? `Flat ${parts.flat}` : null,
    parts.building,
    parts.landmark ? `Landmark ${parts.landmark}` : null,
    parts.addressLine,
    parts.area,
    parts.pincode,
    coords,
  ].filter((item): item is string => Boolean(item && item.trim()));
  return [...new Set(items)].join(", ");
}
