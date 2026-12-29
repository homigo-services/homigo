/**
 * WhatsApp booking menu options follow the Google Form service list.
 * Catalog IDs and service_code values stay on the existing service rows.
 */

export const OTHER_SERVICE_MENU_ID = "other";

export const HOMIGO_WHATSAPP_MENU_OPTIONS = [
  { displayName: "Plumber", catalogName: "Plumber", kind: "catalog" },
  { displayName: "Electrician", catalogName: "Electrician", kind: "catalog" },
  {
    displayName: "AC Installation / Repair",
    catalogName: "AC Technician",
    kind: "catalog",
  },
  { displayName: "Carpenter", catalogName: "Carpenter", kind: "catalog" },
  {
    displayName: "Geyser Service & Repair",
    catalogName: "Geyser Service & Repair",
    kind: "catalog",
  },
  { displayName: "Other", catalogName: null, kind: "other" },
] as const;

export type HomigoWhatsAppMenuOption =
  (typeof HOMIGO_WHATSAPP_MENU_OPTIONS)[number];

export const HOMIGO_WHATSAPP_MENU_DISPLAY_NAMES =
  HOMIGO_WHATSAPP_MENU_OPTIONS.map((option) => option.displayName);

const CATALOG_ALIASES: Record<string, string> = {
  plumber: "Plumber",
  plumbing: "Plumber",
  "plumbing work": "Plumber",
  electrician: "Electrician",
  electric: "Electrician",
  "electric work": "Electrician",
  wiring: "Electrician",
  "ac technician": "AC Technician",
  "ac installation / repair": "AC Technician",
  "ac installation/ repair": "AC Technician",
  "ac installation/repair": "AC Technician",
  "ac fitting": "AC Technician",
  "ac repair": "AC Technician",
  "ac service": "AC Technician",
  ac: "AC Technician",
  carpenter: "Carpenter",
  carpentry: "Carpenter",
  "geyser service & repair": "Geyser Service & Repair",
  "geyser service and repair": "Geyser Service & Repair",
  "geyser repair": "Geyser Service & Repair",
  geyser: "Geyser Service & Repair",
  "motor technician": "Motor Technician",
  motor: "Motor Technician",
  "house cleaning": "House Cleaning",
};

export function normalizeServiceLabel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*&\s*/g, " & ");
}

export function catalogNameForMenuLabel(label: string): string | null {
  const normalized = normalizeServiceLabel(label);
  if (!normalized || normalized === "other") return null;
  const option = HOMIGO_WHATSAPP_MENU_OPTIONS.find(
    (entry) =>
      entry.kind === "catalog" &&
      (normalizeServiceLabel(entry.displayName) === normalized ||
        normalizeServiceLabel(entry.catalogName ?? "") === normalized),
  );
  if (option?.catalogName) return option.catalogName;
  return CATALOG_ALIASES[normalized] ?? null;
}

export function displayNameForCatalogName(catalogName: string): string {
  const option = HOMIGO_WHATSAPP_MENU_OPTIONS.find(
    (entry) =>
      entry.kind === "catalog" &&
      normalizeServiceLabel(entry.catalogName ?? "") ===
        normalizeServiceLabel(catalogName),
  );
  return option?.displayName ?? catalogName;
}

export type OtherServiceResolution =
  | { kind: "empty" }
  | {
      kind: "mapped";
      catalogName: string;
      displayName: string;
      serviceId: string;
    }
  | { kind: "custom"; name: string };

/**
 * Map a typed Other service to an existing catalog row when the name or a
 * known alias matches. Unrelated names stay custom and never create a row.
 */
export function resolveOtherServiceName(
  raw: string,
  catalog: Array<{ id: string; name: string }>,
): OtherServiceResolution {
  const entered = raw.trim().replace(/\s+/g, " ");
  if (!entered) return { kind: "empty" };

  const normalized = normalizeServiceLabel(entered);
  const aliasCatalogName = catalogNameForMenuLabel(entered);
  const exact = catalog.find(
    (service) => normalizeServiceLabel(service.name) === normalized,
  );
  const aliased = aliasCatalogName
    ? catalog.find(
        (service) =>
          normalizeServiceLabel(service.name) ===
          normalizeServiceLabel(aliasCatalogName),
      )
    : undefined;
  const match = exact ?? aliased;
  if (!match) {
    return { kind: "custom", name: entered };
  }
  return {
    kind: "mapped",
    catalogName: match.name,
    displayName: displayNameForCatalogName(match.name),
    serviceId: match.id,
  };
}

export function isOtherMenuEntry(entry: {
  id?: string;
  name?: string;
  kind?: string;
}): boolean {
  return (
    entry.kind === "other" ||
    entry.id === OTHER_SERVICE_MENU_ID ||
    normalizeServiceLabel(entry.name ?? "") === "other"
  );
}
