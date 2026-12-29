/**
 * Official Homigo customer-contact channels.
 * Values come only from environment configuration. Missing or unverified
 * channels stay hidden so the chat never shows a broken or looping option.
 */

export type HomigoContactChannel = "email" | "call" | "whatsapp";

export interface HomigoContactConfig {
  email: string | null;
  phone: string | null;
  whatsapp: string | null;
  callsEnabled: boolean;
  whatsappHumanEnabled: boolean;
}

function envValue(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

function validEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validPhone(value: string): boolean {
  const digits = digitsOnly(value);
  return digits.length >= 10 && digits.length <= 15;
}

export function loadHomigoContactConfig(): HomigoContactConfig {
  const emailRaw = envValue("HOMIGO_CONTACT_EMAIL");
  const phoneRaw = envValue("HOMIGO_CONTACT_PHONE");
  const whatsappRaw = envValue("HOMIGO_CONTACT_WHATSAPP");
  const botRaw = envValue("HOMIGO_BOT_WHATSAPP_NUMBER");

  const email = validEmail(emailRaw) ? emailRaw : null;
  const phone = validPhone(phoneRaw) ? phoneRaw : null;
  let whatsapp = validPhone(whatsappRaw) ? whatsappRaw : null;
  if (whatsapp && botRaw && digitsOnly(whatsapp) === digitsOnly(botRaw)) {
    whatsapp = null;
  }

  return {
    email,
    phone,
    whatsapp,
    callsEnabled: envValue("HOMIGO_CONTACT_CALLS_ENABLED") === "true",
    whatsappHumanEnabled: envValue("HOMIGO_CONTACT_WHATSAPP_HUMAN") === "true",
  };
}

export function availableContactChannels(
  config: HomigoContactConfig = loadHomigoContactConfig(),
): HomigoContactChannel[] {
  const channels: HomigoContactChannel[] = [];
  if (config.email) channels.push("email");
  if (config.phone && config.callsEnabled) channels.push("call");
  if (config.whatsapp && config.whatsappHumanEnabled) channels.push("whatsapp");
  return channels;
}

export function contactActionHref(
  channel: HomigoContactChannel,
  config: HomigoContactConfig = loadHomigoContactConfig(),
): string | null {
  if (channel === "email" && config.email) return `mailto:${config.email}`;
  if (channel === "call" && config.phone && config.callsEnabled) {
    const digits = digitsOnly(config.phone);
    return `tel:+${digits}`;
  }
  if (channel === "whatsapp" && config.whatsapp && config.whatsappHumanEnabled) {
    return `https://wa.me/${digitsOnly(config.whatsapp)}`;
  }
  return null;
}

export function missingContactChannels(
  config: HomigoContactConfig = loadHomigoContactConfig(),
): string[] {
  const missing: string[] = [];
  if (!config.email) missing.push("HOMIGO_CONTACT_EMAIL");
  if (!config.phone) missing.push("HOMIGO_CONTACT_PHONE");
  if (!config.callsEnabled) missing.push("HOMIGO_CONTACT_CALLS_ENABLED");
  if (!config.whatsapp) missing.push("HOMIGO_CONTACT_WHATSAPP");
  if (!config.whatsappHumanEnabled) missing.push("HOMIGO_CONTACT_WHATSAPP_HUMAN");
  return missing;
}
