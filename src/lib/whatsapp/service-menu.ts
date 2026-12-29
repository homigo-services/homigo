import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import { fetchServiceCatalog } from "@/lib/workers/service-resolver";
import type { Service } from "@/lib/workers/types";
import {
  catalogNameForMenuLabel,
  HOMIGO_WHATSAPP_MENU_OPTIONS,
  isOtherMenuEntry,
  OTHER_SERVICE_MENU_ID,
} from "./service-catalog-map";
import { normalizeMenuToken } from "./slots";

export interface ServiceMenuEntry {
  index: number;
  id: string;
  name: string;
  catalogName?: string;
  kind?: "catalog" | "other";
}

const MENU_HEADERS: Record<CustomerPreferredLanguage, string> = {
  en: "🔧 Which service do you need?",
  mr: "🔧 कोणती सेवा हवी आहे?",
  hi: "🔧 आपको कौन सी सेवा चाहिए?",
};

const MENU_EMPTY: Record<CustomerPreferredLanguage, string> = {
  en: "Sorry, no services are available right now. Please contact Homigo support.",
  mr: "क्षमस्व, सध्या कोणतीही सेवा उपलब्ध नाही. कृपया Homigo सपोर्टशी संपर्क साधा.",
  hi: "क्षमा करें, अभी कोई सेवा उपलब्ध नहीं है। कृपया Homigo सपोर्ट से संपर्क करें।",
};

const MENU_MARKS: Record<string, string> = {
  plumber: "🚰",
  electrician: "⚡",
  "ac installation / repair": "❄️",
  carpenter: "🪚",
  "geyser service & repair": "🔥",
  other: "✍️",
};

/** Keep catalog rows that the WhatsApp Form-aligned menu can offer. */
export function filterHomigoBookingServices(services: Service[]): Service[] {
  const byName = new Map(services.map((s) => [s.name.trim().toLowerCase(), s]));
  const ordered: Service[] = [];
  for (const option of HOMIGO_WHATSAPP_MENU_OPTIONS) {
    if (option.kind !== "catalog" || !option.catalogName) continue;
    const match = byName.get(option.catalogName.toLowerCase());
    if (match) ordered.push(match);
  }
  return ordered;
}

export function buildServiceMenuMessage(
  services: Service[],
  lang: CustomerPreferredLanguage,
): { body: string; menu: ServiceMenuEntry[] } {
  const byName = new Map(services.map((s) => [s.name.trim().toLowerCase(), s]));
  const menu: ServiceMenuEntry[] = [];

  for (const option of HOMIGO_WHATSAPP_MENU_OPTIONS) {
    if (option.kind === "other") {
      menu.push({
        index: menu.length + 1,
        id: OTHER_SERVICE_MENU_ID,
        name: option.displayName,
        kind: "other",
      });
      continue;
    }
    const match = option.catalogName
      ? byName.get(option.catalogName.toLowerCase())
      : undefined;
    if (!match) continue;
    menu.push({
      index: menu.length + 1,
      id: match.id,
      name: option.displayName,
      catalogName: option.catalogName ?? match.name,
      kind: "catalog",
    });
  }

  const catalogCount = menu.filter((entry) => entry.kind !== "other").length;
  if (catalogCount === 0) {
    return { body: MENU_EMPTY[lang], menu: [] };
  }

  const lines = menu.map((entry) => {
    const mark = MENU_MARKS[entry.name.trim().toLowerCase()];
    return mark
      ? `${entry.index}. ${mark} ${entry.name}`
      : `${entry.index}. ${entry.name}`;
  });
  const body = `${MENU_HEADERS[lang]}\n\n${lines.join("\n")}`;

  return { body, menu };
}

export async function loadServiceMenu(
  supabase: SupabaseClient,
  lang: CustomerPreferredLanguage,
): Promise<{
  body: string;
  menu: ServiceMenuEntry[];
  error: string | null;
}> {
  const { data, error } = await fetchServiceCatalog(supabase);

  if (error) {
    return { body: "", menu: [], error };
  }

  const { data: activeRows, error: activeError } = await supabase
    .from("services")
    .select("id, service_name")
    .eq("is_active", true);

  const activeIds = new Set(
    activeError
      ? data.map((service) => service.id)
      : (activeRows ?? []).map((row) => String(row.id)),
  );
  const activeServices =
    activeIds.size > 0
      ? data.filter((service) => activeIds.has(service.id))
      : data;

  const { body, menu } = buildServiceMenuMessage(activeServices, lang);
  return { body, menu, error: null };
}

export function resolveServiceFromMenu(
  text: string,
  menu: ServiceMenuEntry[],
): ServiceMenuEntry | null {
  const trimmed = normalizeMenuToken(text);
  const n = Number.parseInt(trimmed, 10);
  if (Number.isFinite(n) && n >= 1 && /^\d{1,2}$/.test(trimmed)) {
    const byIndex = menu.find((entry) => entry.index === n);
    if (byIndex) return byIndex;
  }

  const lower = trimmed.toLowerCase();
  const byName = menu.find((entry) => entry.name.toLowerCase() === lower);
  if (byName) return byName;

  const byCatalog = menu.find(
    (entry) => (entry.catalogName ?? "").toLowerCase() === lower,
  );
  if (byCatalog) return byCatalog;

  const contained = menu.find((entry) =>
    lower.includes(entry.name.toLowerCase()),
  );
  if (contained) return contained;

  const catalogContained = menu.find(
    (entry) =>
      Boolean(entry.catalogName) &&
      lower.includes(String(entry.catalogName).toLowerCase()),
  );
  if (catalogContained) return catalogContained;

  const mappedCatalog = catalogNameForMenuLabel(trimmed);
  if (mappedCatalog) {
    const match = menu.find(
      (entry) =>
        !isOtherMenuEntry(entry) &&
        ((entry.catalogName ?? entry.name).toLowerCase() ===
          mappedCatalog.toLowerCase() ||
          entry.name.toLowerCase() === mappedCatalog.toLowerCase()),
    );
    if (match) return match;
  }

  const aliases: Array<{ catalogName: string; pattern: RegExp }> = [
    {
      catalogName: "AC Technician",
      pattern:
        /\b(ac\s*technician|ac\s*installation|ac\s*repair|\bac\b|एसी)\b/i,
    },
    {
      catalogName: "Electrician",
      pattern: /\b(electrician|electric|इलेक्ट्रीशियन)\b/i,
    },
    { catalogName: "Plumber", pattern: /\b(plumber|plumbing|प्लंबर)\b/i },
    { catalogName: "Carpenter", pattern: /\b(carpenter|सुतार|कारपेंटर)\b/i },
    {
      catalogName: "Geyser Service & Repair",
      pattern: /\b(geyser|गीझर|गीजर)\b/i,
    },
    {
      catalogName: "Motor Technician",
      pattern: /\b(motor\s*technician|\bmotor\b|मोटर)\b/i,
    },
  ];
  for (const alias of aliases) {
    if (alias.pattern.test(trimmed)) {
      const match = menu.find(
        (entry) =>
          !isOtherMenuEntry(entry) &&
          ((entry.catalogName ?? entry.name).toLowerCase() ===
            alias.catalogName.toLowerCase() ||
            entry.name.toLowerCase() === alias.catalogName.toLowerCase()),
      );
      if (match) return match;
    }
  }

  if (/^other$/i.test(trimmed)) {
    return menu.find((entry) => isOtherMenuEntry(entry)) ?? null;
  }

  return null;
}
