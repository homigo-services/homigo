import type { CustomerPreferredLanguage } from "@/lib/customers/types";

export function resolveCustomerNotificationLang(
  value?: string | null,
): CustomerPreferredLanguage {
  const lang = String(value ?? "").trim().toLowerCase();
  if (lang === "mr" || lang === "hi" || lang === "en") return lang;
  return "mr";
}
