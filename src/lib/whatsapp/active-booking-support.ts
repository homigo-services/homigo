/**
 * Keep confirmed and in-progress bookings reachable after chat inactivity.
 * The 30-minute timeout still applies only to abandoned, unconfirmed drafts.
 * This module reads booking rows. It does not change booking status or assignment.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  Customer,
  CustomerPreferredLanguage,
} from "@/lib/customers/types";
import { looksLikeArrivalOrStatusQuestion } from "./address-change-intent";
import {
  looksLikeAnotherBooking,
  looksLikeBookingStatusQuery,
  looksLikeHelpIntent,
} from "./booking-intent";
import { FAQ_WORKER, WORKER_MATCHING_PENDING } from "./booking-messages";
import { sendWhatsAppText as sendWhatsAppPlainText } from "./client";
import { type ConversationContext, updateConversation } from "./conversation";
import { sendCustomerText as sendWhatsAppText } from "./menu-presentation";
import {
  contactActionReply,
  contactChoiceFromMenu,
  contactMenuBody,
  parseMenuNumber,
} from "./option-menus";
import { customerFacingStatusLabel } from "./customer-status";
import { isGreeting } from "./parser";
import type { WhatsappConversation, WhatsappConversationState } from "./types";

type Lang = CustomerPreferredLanguage;

export const WHATSAPP_LIST_ROW_LIMIT = 10;
export const ACTIVE_WORK_LOOKUP_LIMIT = 100;

export const PROTECTED_ACTIVE_CONVERSATION_STATES: WhatsappConversationState[] =
  [
    "worker_assignment",
    "booking_confirmed",
    "service_in_progress",
    "service_completion",
    "payment_pending",
  ];

const DRAFT_CONVERSATION_STATES: WhatsappConversationState[] = [
  "service_selection",
  "address_collection",
  "pincode_collection",
  "date_selection",
  "slot_selection",
  "rate_card_confirmation",
  "booking_confirmation",
];

const ACTIVE_BOOKING_STATUSES = new Set(["pending", "assigned", "in_progress"]);
const TERMINAL_STATUSES = /^(completed|cancelled|canceled|paid)$/i;

export interface ActiveWorkItem {
  kind: "booking" | "request";
  id: string;
  status: string;
  workerId: string | null;
  serviceRequestId: string | null;
  serviceDate: string | null;
}

export interface ActiveBookingSupportResult {
  handled: boolean;
  replied: boolean;
  error?: string;
}

export interface ActiveBookingPage {
  page: number;
  pageItems: ActiveWorkItem[];
  pageIds: string[];
  hasMore: boolean;
  hasPrev: boolean;
  optionCount: number;
}

export type SavedPickerAction =
  | { action: "select"; id: string }
  | { action: "more" }
  | { action: "prev" }
  | { action: "invalid" };

type SupportSender = (to: string, body: string) => Promise<{ ok: boolean }>;

let supportSender: SupportSender = sendWhatsAppText;

/** Test-only sender override. Production always uses the WhatsApp client. */
export function setActiveBookingSupportSenderForTests(
  sender: SupportSender | null,
): void {
  supportSender = sender ?? sendWhatsAppText;
}

export function conversationProtectedFromInactivity(
  conversation: Pick<WhatsappConversation, "state">,
): boolean {
  return PROTECTED_ACTIVE_CONVERSATION_STATES.includes(conversation.state);
}

export function isActiveBookingStatus(
  status: string | null | undefined,
): boolean {
  return ACTIVE_BOOKING_STATUSES.has(
    String(status ?? "")
      .trim()
      .toLowerCase(),
  );
}

export function isTerminalWorkStatus(
  status: string | null | undefined,
): boolean {
  return TERMINAL_STATUSES.test(String(status ?? "").trim());
}

export function workerIsAssigned(item: ActiveWorkItem): boolean {
  return Boolean(item.workerId);
}

export function looksLikeWorkerDelay(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /\d{6}/.test(trimmed)) return false;
  if (looksLikeArrivalOrStatusQuestion(trimmed)) return true;
  return (
    /\b(worker|technician|कामगार|कर्मचारी)\b[\s\S]{0,40}\b(late|delay|ajun|अजून|nahi|नाही|nahin|नहीं|arrived|आला|आया)\b/i.test(
      trimmed,
    ) ||
    /\b(ajun ala nahi|ala nahi|late aahe|late ahe|not arrived|has not arrived|hasn't arrived|nahi aaya|नहीं आया|आला नाही|अजून आला नाही)\b/i.test(
      trimmed,
    )
  );
}

export function looksLikeActiveBookingSupportText(text: string): boolean {
  return (
    isGreeting(text) ||
    looksLikeWorkerDelay(text) ||
    looksLikeBookingStatusQuery(text) ||
    looksLikeHelpIntent(text) ||
    /^(booking status|my booking|my bookings|माझी बुकिंग|मेरी बुकिंग)[!.?]*$/i.test(
      text.trim(),
    )
  );
}

export function isNewDraftActive(ctx: ConversationContext): boolean {
  return ctx.new_draft_active === true;
}

export function hasPausedDraft(ctx: ConversationContext): boolean {
  return Boolean(ctx.paused_draft && typeof ctx.paused_draft === "object");
}

export function isCollectingUnconfirmedBooking(
  conversation: WhatsappConversation,
): boolean {
  const ctx = (conversation.context ?? {}) as ConversationContext;
  if (ctx.phase === "nav_menu") {
    return isNewDraftActive(ctx);
  }
  if (conversationProtectedFromInactivity(conversation)) return false;
  if (
    conversation.state === "completed" ||
    conversation.state === "cancelled"
  ) {
    return false;
  }
  return (
    DRAFT_CONVERSATION_STATES.includes(conversation.state) ||
    isNewDraftActive(ctx)
  );
}

export function mergeActiveWorkItems(
  bookings: Array<{
    id: string;
    booking_status?: string | null;
    worker_id?: string | null;
    sevice_request_id?: string | null;
    service_date?: string | null;
  }>,
  requests: Array<{
    id: string;
    status?: string | null;
    rate_card_accepted?: boolean | null;
    service_date?: string | null;
  }>,
): ActiveWorkItem[] {
  const items: ActiveWorkItem[] = [];
  const linkedRequests = new Set<string>();

  for (const row of bookings) {
    if (!isActiveBookingStatus(row.booking_status)) continue;
    const requestId = row.sevice_request_id
      ? String(row.sevice_request_id)
      : null;
    if (requestId) linkedRequests.add(requestId);
    items.push({
      kind: "booking",
      id: String(row.id),
      status: String(row.booking_status ?? "pending"),
      workerId: row.worker_id ? String(row.worker_id) : null,
      serviceRequestId: requestId,
      serviceDate: row.service_date ? String(row.service_date) : null,
    });
  }

  for (const row of requests) {
    if (row.rate_card_accepted !== true) continue;
    if (isTerminalWorkStatus(row.status)) continue;
    if (linkedRequests.has(String(row.id))) continue;
    items.push({
      kind: "request",
      id: String(row.id),
      status: String(row.status ?? "pending"),
      workerId: null,
      serviceRequestId: String(row.id),
      serviceDate: row.service_date ? String(row.service_date) : null,
    });
  }

  return items;
}

export function workReference(id: string): string {
  return id.replace(/-/g, "").slice(0, 8).toUpperCase();
}

export function paginateActiveBookings(
  items: ActiveWorkItem[],
  page = 0,
): ActiveBookingPage {
  const safePage = Number.isInteger(page) && page > 0 ? page : 0;
  if (items.length <= WHATSAPP_LIST_ROW_LIMIT) {
    return {
      page: 0,
      pageItems: items,
      pageIds: items.map((item) => item.id),
      hasMore: false,
      hasPrev: false,
      optionCount: items.length,
    };
  }

  const firstPageSize = WHATSAPP_LIST_ROW_LIMIT - 1;
  const laterPageSize = WHATSAPP_LIST_ROW_LIMIT - 2;
  let start = 0;
  let size = firstPageSize;
  if (safePage === 0) {
    start = 0;
    size = firstPageSize;
  } else {
    start = firstPageSize + (safePage - 1) * laterPageSize;
    size = laterPageSize;
  }
  if (start >= items.length) {
    return paginateActiveBookings(items, 0);
  }
  const remainingAfter = items.length - (start + size);
  const hasPrev = safePage > 0;
  const hasMore = remainingAfter > 0;
  if (!hasMore && hasPrev) {
    size = WHATSAPP_LIST_ROW_LIMIT - 1;
  }
  const pageItems = items.slice(start, start + size);
  const optionCount = pageItems.length + (hasPrev ? 1 : 0) + (hasMore ? 1 : 0);
  return {
    page: safePage,
    pageItems,
    pageIds: pageItems.map((item) => item.id),
    hasMore,
    hasPrev,
    optionCount,
  };
}

export function resolveSavedPickerChoice(
  choice: number,
  ctx: ConversationContext,
): SavedPickerAction {
  const pageIds = Array.isArray(ctx.active_support_ids)
    ? ctx.active_support_ids.map((id) => String(id))
    : [];
  if (pageIds.length === 0) return { action: "invalid" };
  const hasPrev = ctx.active_support_has_prev === true;
  const hasMore = ctx.active_support_has_more === true;
  let n = choice;
  if (hasPrev) {
    if (n === 1) return { action: "prev" };
    n -= 1;
  }
  if (n >= 1 && n <= pageIds.length) {
    const id = pageIds[n - 1];
    return id ? { action: "select", id } : { action: "invalid" };
  }
  if (hasMore && n === pageIds.length + 1) return { action: "more" };
  return { action: "invalid" };
}

export function activeBookingMenuBody(
  lang: Lang,
  options?: { continueDraft?: boolean },
): string {
  const continueDraft = options?.continueDraft === true;
  if (lang === "mr") {
    const lines = [
      "तुमची बुकिंग सुरू आहे.",
      "",
      "1️⃣ 📋 माझी बुकिंग / स्थिती",
      "2️⃣ 👷 कामगार आला नाही",
      "3️⃣ 💬 Homigo शी संपर्क",
      "4️⃣ 🛠️ दुसरी सेवा बुक करा",
    ];
    if (continueDraft) lines.push("5️⃣ ↩️ अपूर्ण बुकिंग सुरू ठेवा");
    return lines.join("\n");
  }
  if (lang === "hi") {
    const lines = [
      "आपकी बुकिंग चालू है।",
      "",
      "1️⃣ 📋 मेरी बुकिंग / स्थिति",
      "2️⃣ 👷 कर्मचारी नहीं आया",
      "3️⃣ 💬 Homigo से संपर्क",
      "4️⃣ 🛠️ दूसरी सेवा बुक करें",
    ];
    if (continueDraft) lines.push("5️⃣ ↩️ अधूरी बुकिंग जारी रखें");
    return lines.join("\n");
  }
  const lines = [
    "You have an active booking.",
    "",
    "1️⃣ 📋 My Booking / Booking Status",
    "2️⃣ 👷 Worker Not Arrived",
    "3️⃣ 💬 Contact Homigo",
    "4️⃣ 🛠️ Book Another Service",
  ];
  if (continueDraft) lines.push("5️⃣ ↩️ Continue unfinished booking");
  return lines.join("\n");
}

export function activeBookingSelectBody(
  lang: Lang,
  page: ActiveBookingPage | ActiveWorkItem[],
): string {
  const view = Array.isArray(page) ? paginateActiveBookings(page, 0) : page;
  const heading = {
    en: "Select a booking. I will not guess which one you mean.",
    mr: "बुकिंग निवडा. मी अंदाजाने एक निवडणार नाही.",
    hi: "बुकिंग चुनें। मैं अनुमान से कोई एक नहीं चुनूँगा।",
  }[lang];
  const lines: string[] = [];
  let n = 1;
  if (view.hasPrev) {
    const label = {
      en: "Previous bookings",
      mr: "मागील बुकिंग",
      hi: "पिछली बुकिंग",
    }[lang];
    lines.push(`${n}. ${label}`);
    n += 1;
  }
  for (const item of view.pageItems) {
    const kind =
      item.kind === "booking"
        ? lang === "en"
          ? "Booking"
          : "बुकिंग"
        : lang === "hi"
          ? "अनुरोध"
          : lang === "mr"
            ? "विनंती"
            : "Request";
    lines.push(`${n}. ${kind} ${workReference(item.id)} — ${item.status}`);
    n += 1;
  }
  if (view.hasMore) {
    const label = {
      en: "More Bookings",
      mr: "आणखी बुकिंग",
      hi: "और बुकिंग",
    }[lang];
    lines.push(`${n}. ${label}`);
  }
  return `${heading}\n\n${lines.join("\n")}`;
}

export function bookingStatusReply(lang: Lang, item: ActiveWorkItem): string {
  const ref = workReference(item.id);
  const status = customerFacingStatusLabel(lang, {
    kind: item.kind,
    status: item.status,
    workerId: item.workerId,
  });
  if (lang === "mr") {
    return `बुकिंग ${ref} स्थिती: ${status}.`;
  }
  if (lang === "hi") {
    return `बुकिंग ${ref} स्थिति: ${status}.`;
  }
  return `Booking ${ref} status: ${status}.`;
}

export function workerDelayReply(lang: Lang, item: ActiveWorkItem): string {
  const matching = item.kind === "request" || !workerIsAssigned(item);
  const lead = matching ? WORKER_MATCHING_PENDING[lang] : FAQ_WORKER[lang];
  const follow = {
    en: "This booking stays open. I will not start a new booking from this message. Use Contact Homigo if you still need help.",
    mr: "ही बुकिंग सुरू राहील. या संदेशाने नवीन बुकिंग सुरू होणार नाही. अजून मदत हवी असेल तर Homigo शी संपर्क वापरा.",
    hi: "यह बुकिंग खुली रहेगी। इस संदेश से नई बुकिंग शुरू नहीं होगी। और मदद चाहिए तो Homigo से संपर्क चुनें।",
  }[lang];
  return `${lead}\n\n${follow}`;
}

export async function loadActiveCustomerWork(
  supabase: SupabaseClient,
  customerId: string,
): Promise<ActiveWorkItem[]> {
  const [{ data: bookings }, { data: requests }] = await Promise.all([
    supabase
      .from("booking")
      .select("id, booking_status, worker_id, sevice_request_id, service_date")
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(ACTIVE_WORK_LOOKUP_LIMIT),
    supabase
      .from("service-request")
      .select("id, status, rate_card_accepted, service_date")
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(ACTIVE_WORK_LOOKUP_LIMIT),
  ]);
  return mergeActiveWorkItems(
    Array.isArray(bookings) ? bookings : [],
    Array.isArray(requests) ? requests : [],
  );
}

function selectedItem(
  items: ActiveWorkItem[],
  ctx: ConversationContext,
): ActiveWorkItem | null {
  if (items.length === 1) return items[0] ?? null;
  const picked = String(ctx.active_support_item_id ?? "");
  if (!picked) return null;
  return items.find((item) => item.id === picked) ?? null;
}

function snapshotConversation(conversation: WhatsappConversation): {
  state: WhatsappConversationState;
  booking_id: string | null;
  service_request_id: string | null;
  context: ConversationContext;
} {
  return {
    state: conversation.state,
    booking_id: conversation.booking_id,
    service_request_id: conversation.service_request_id,
    context: { ...((conversation.context ?? {}) as ConversationContext) },
  };
}

function pausedDraftSnapshot(
  conversation: WhatsappConversation,
): Record<string, unknown> {
  const ctx = (conversation.context ?? {}) as ConversationContext;
  const existing = ctx.paused_draft;
  if (existing && typeof existing === "object") {
    return existing as Record<string, unknown>;
  }
  const context = { ...ctx };
  delete context.paused_draft;
  delete context.nav_screen;
  delete context.active_support_item_id;
  delete context.active_support_item_kind;
  delete context.active_support_ids;
  delete context.active_support_page;
  delete context.active_support_has_more;
  delete context.active_support_has_prev;
  return {
    state: conversation.state,
    booking_id: conversation.booking_id,
    service_request_id: conversation.service_request_id,
    new_draft_active: ctx.new_draft_active === true,
    preserved_active_work_ids: ctx.preserved_active_work_ids,
    context,
  };
}

async function restoreConversationSnapshot(
  supabase: SupabaseClient,
  conversationId: string,
  snapshot: ReturnType<typeof snapshotConversation>,
): Promise<void> {
  await updateConversation(supabase, conversationId, {
    state: snapshot.state,
    booking_id: snapshot.booking_id,
    service_request_id: snapshot.service_request_id,
    context: snapshot.context,
  });
}

async function saveSupportContext(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  messageId: string,
  patch: ConversationContext,
  state?: WhatsappConversationState,
): Promise<{ ok: boolean; conversation: WhatsappConversation }> {
  const ctx = (conversation.context ?? {}) as ConversationContext;
  const saved = await updateConversation(supabase, conversation.id, {
    ...(state ? { state } : {}),
    last_message_id: messageId,
    last_message_at: new Date().toISOString(),
    context: {
      ...ctx,
      ...patch,
      language_confirmed_at: ctx.language_confirmed_at,
    },
  });
  if (saved.error || !saved.data) {
    return { ok: false, conversation };
  }
  return { ok: true, conversation: saved.data };
}

async function persistThenSend(input: {
  supabase: SupabaseClient;
  conversation: WhatsappConversation;
  mobile: string;
  messageId: string;
  body: string;
  patch: ConversationContext;
  state?: WhatsappConversationState;
}): Promise<ActiveBookingSupportResult> {
  const previous = snapshotConversation(input.conversation);
  const saved = await saveSupportContext(
    input.supabase,
    input.conversation,
    input.messageId,
    input.patch,
    input.state,
  );
  if (!saved.ok) {
    const send = await sendWhatsAppPlainText(input.mobile, input.body);
    return { handled: true, replied: send.ok, error: "nav_save_failed" };
  }
  const send = await supportSender(input.mobile, input.body);
  if (!send.ok) {
    await restoreConversationSnapshot(
      input.supabase,
      input.conversation.id,
      previous,
    );
  }
  return { handled: true, replied: send.ok };
}

function menuOptions(ctx: ConversationContext): { continueDraft: boolean } {
  return { continueDraft: hasPausedDraft(ctx) };
}

async function showMenu(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  mobile: string,
  lang: Lang,
  messageId: string,
  item: ActiveWorkItem,
  prefix = "",
): Promise<ActiveBookingSupportResult> {
  const ctx = (conversation.context ?? {}) as ConversationContext;
  const body = prefix
    ? `${prefix}\n\n${activeBookingMenuBody(lang, menuOptions(ctx))}`
    : activeBookingMenuBody(lang, menuOptions(ctx));
  return persistThenSend({
    supabase,
    conversation,
    mobile,
    messageId,
    body,
    patch: {
      phase: "nav_menu",
      nav_screen: "active_booking",
      active_support_item_id: item.id,
      active_support_item_kind: item.kind,
    },
  });
}

async function showPicker(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  mobile: string,
  lang: Lang,
  messageId: string,
  items: ActiveWorkItem[],
  page = 0,
): Promise<ActiveBookingSupportResult> {
  const view = paginateActiveBookings(items, page);
  return persistThenSend({
    supabase,
    conversation,
    mobile,
    messageId,
    body: activeBookingSelectBody(lang, view),
    patch: {
      phase: "nav_menu",
      nav_screen: "active_booking_select",
      active_support_item_id: undefined,
      active_support_item_kind: undefined,
      active_support_ids: view.pageIds,
      active_support_page: view.page,
      active_support_has_more: view.hasMore,
      active_support_has_prev: view.hasPrev,
    },
  });
}

async function startAnotherBooking(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customer: Customer,
  lang: Lang,
  messageId: string,
  items: ActiveWorkItem[],
): Promise<ActiveBookingSupportResult> {
  const { startAdditionalServiceDraft } = await import("./booking-flow");
  return startAdditionalServiceDraft(
    supabase,
    customer,
    conversation,
    lang,
    messageId,
    items.map((item) => item.id),
  );
}

async function continuePausedDraft(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  customer: Customer,
  lang: Lang,
  messageId: string,
): Promise<ActiveBookingSupportResult> {
  const { resumePausedBookingDraft } = await import("./booking-flow");
  return resumePausedBookingDraft(
    supabase,
    customer,
    conversation,
    lang,
    messageId,
  );
}

export function lifecycleKeepsOwnReplies(
  state: WhatsappConversationState,
  text: string,
  phase?: string | null,
): boolean {
  const paymentPhase =
    phase === "payment_selection" ||
    phase === "cash_payment_pending" ||
    phase === "upi_payment_pending";
  if (
    state !== "payment_pending" &&
    state !== "service_completion" &&
    !paymentPhase
  ) {
    return false;
  }
  if (looksLikeActiveBookingSupportText(text)) return false;
  return true;
}

function shouldPauseDraftForGreeting(
  conversation: WhatsappConversation,
  text: string,
  expiredDraft: boolean | undefined,
  onActiveNav: boolean,
): boolean {
  if (expiredDraft || onActiveNav) return false;
  if (!isGreeting(text)) return false;
  return isCollectingUnconfirmedBooking(conversation);
}

export async function maybeHandleActiveBookingSupport(input: {
  supabase: SupabaseClient;
  customer: Customer;
  conversation: WhatsappConversation;
  lang: Lang;
  messageId: string;
  text: string;
  expiredDraft?: boolean;
}): Promise<ActiveBookingSupportResult | null> {
  const { supabase, customer, lang, messageId, text } = input;
  let conversation = input.conversation;
  let ctx = (conversation.context ?? {}) as ConversationContext;
  const screen = String(ctx.nav_screen ?? "");
  const onActiveNav =
    screen === "active_booking" || screen === "active_booking_select";
  const pauseForGreeting = shouldPauseDraftForGreeting(
    conversation,
    text,
    input.expiredDraft,
    onActiveNav,
  );

  if (
    !input.expiredDraft &&
    isCollectingUnconfirmedBooking(conversation) &&
    !onActiveNav &&
    !pauseForGreeting
  ) {
    return null;
  }

  if (
    lifecycleKeepsOwnReplies(
      conversation.state,
      text,
      typeof ctx.phase === "string" ? ctx.phase : "",
    )
  ) {
    return null;
  }

  let items: ActiveWorkItem[] = [];
  try {
    items = await loadActiveCustomerWork(supabase, customer.id);
  } catch (error) {
    console.error("[whatsapp] active booking lookup failed:", error);
    return null;
  }
  if (items.length === 0) return null;

  if (pauseForGreeting) {
    const paused = pausedDraftSnapshot(conversation);
    const saved = await saveSupportContext(supabase, conversation, messageId, {
      paused_draft: paused,
    });
    if (saved.ok) {
      conversation = saved.conversation;
      ctx = (conversation.context ?? {}) as ConversationContext;
    }
  }

  if (
    looksLikeAnotherBooking(text) ||
    /^(book another( service)?|दुसरी सेवा|दूसरी सेवा)$/i.test(text.trim())
  ) {
    return startAnotherBooking(
      supabase,
      conversation,
      customer,
      lang,
      messageId,
      items,
    );
  }

  if (screen === "contact") {
    const picked = contactChoiceFromMenu(text);
    const currentItem = selectedItem(items, ctx) ?? items[0];
    if (!picked) {
      return persistThenSend({
        supabase,
        conversation,
        mobile: customer.mobile,
        messageId,
        body: contactMenuBody(lang),
        patch: {
          phase: "nav_menu",
          nav_screen: "contact",
          active_support_item_id: currentItem?.id,
          active_support_item_kind: currentItem?.kind,
        },
      });
    }
    if (picked === "back") {
      return persistThenSend({
        supabase,
        conversation,
        mobile: customer.mobile,
        messageId,
        body: activeBookingMenuBody(lang, menuOptions(ctx)),
        patch: {
          phase: "nav_menu",
          nav_screen: "active_booking",
          active_support_item_id: currentItem?.id,
          active_support_item_kind: currentItem?.kind,
        },
      });
    }
    return persistThenSend({
      supabase,
      conversation,
      mobile: customer.mobile,
      messageId,
      body: `${contactActionReply(lang, picked)}\n\n${contactMenuBody(lang)}`,
      patch: {
        phase: "nav_menu",
        nav_screen: "contact",
        active_support_item_id: currentItem?.id,
        active_support_item_kind: currentItem?.kind,
      },
    });
  }

  if (screen === "active_booking_select") {
    const savedIds = Array.isArray(ctx.active_support_ids)
      ? ctx.active_support_ids.map((id) => String(id))
      : [];
    const page = Number(ctx.active_support_page ?? 0);
    if (savedIds.length === 0) {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        0,
      );
    }
    const optionCount =
      savedIds.length +
      (ctx.active_support_has_prev === true ? 1 : 0) +
      (ctx.active_support_has_more === true ? 1 : 0);
    const choice = parseMenuNumber(text, optionCount);
    if (!choice) {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        page,
      );
    }
    const resolved = resolveSavedPickerChoice(choice, ctx);
    if (resolved.action === "more") {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        page + 1,
      );
    }
    if (resolved.action === "prev") {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        Math.max(0, page - 1),
      );
    }
    if (resolved.action !== "select") {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        page,
      );
    }
    const item = items.find((row) => row.id === resolved.id);
    if (!item) {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        page,
      );
    }
    return showMenu(
      supabase,
      conversation,
      customer.mobile,
      lang,
      messageId,
      item,
    );
  }

  const paused = hasPausedDraft(ctx);
  const current = selectedItem(items, ctx);
  if (items.length > 1 && !current && !paused) {
    return showPicker(
      supabase,
      conversation,
      customer.mobile,
      lang,
      messageId,
      items,
      Number(ctx.active_support_page ?? 0),
    );
  }

  const item = current ?? items[0];
  if (!item) return null;
  const menuMax = paused ? 5 : 4;

  if (screen === "active_booking") {
    const choice = parseMenuNumber(text, menuMax);
    if (choice === 1) {
      if (items.length > 1 && !current) {
        return showPicker(
          supabase,
          conversation,
          customer.mobile,
          lang,
          messageId,
          items,
          0,
        );
      }
      return persistThenSend({
        supabase,
        conversation,
        mobile: customer.mobile,
        messageId,
        body: `${bookingStatusReply(lang, item)}\n\n${activeBookingMenuBody(lang, menuOptions(ctx))}`,
        patch: {
          phase: "nav_menu",
          nav_screen: "active_booking",
          active_support_item_id: item.id,
          active_support_item_kind: item.kind,
        },
      });
    }
    if (choice === 2) {
      if (items.length > 1 && !current) {
        return showPicker(
          supabase,
          conversation,
          customer.mobile,
          lang,
          messageId,
          items,
          0,
        );
      }
      return persistThenSend({
        supabase,
        conversation,
        mobile: customer.mobile,
        messageId,
        body: `${workerDelayReply(lang, item)}\n\n${activeBookingMenuBody(lang, menuOptions(ctx))}`,
        patch: {
          phase: "nav_menu",
          nav_screen: "active_booking",
          active_support_item_id: item.id,
          active_support_item_kind: item.kind,
        },
      });
    }
    if (choice === 3) {
      return persistThenSend({
        supabase,
        conversation,
        mobile: customer.mobile,
        messageId,
        body: contactMenuBody(lang),
        patch: {
          phase: "nav_menu",
          nav_screen: "contact",
          active_support_item_id: item.id,
          active_support_item_kind: item.kind,
        },
      });
    }
    if (choice === 4) {
      return startAnotherBooking(
        supabase,
        conversation,
        customer,
        lang,
        messageId,
        items,
      );
    }
    if (choice === 5 && paused) {
      return continuePausedDraft(
        supabase,
        conversation,
        customer,
        lang,
        messageId,
      );
    }
  }

  if (looksLikeWorkerDelay(text)) {
    if (items.length > 1 && !current) {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        0,
      );
    }
    return persistThenSend({
      supabase,
      conversation,
      mobile: customer.mobile,
      messageId,
      body: `${workerDelayReply(lang, item)}\n\n${activeBookingMenuBody(lang, menuOptions(ctx))}`,
      patch: {
        phase: "nav_menu",
        nav_screen: "active_booking",
        active_support_item_id: item.id,
        active_support_item_kind: item.kind,
      },
    });
  }

  if (
    looksLikeBookingStatusQuery(text) ||
    /^(booking status|my booking)[!.?]*$/i.test(text.trim())
  ) {
    if (items.length > 1 && !current) {
      return showPicker(
        supabase,
        conversation,
        customer.mobile,
        lang,
        messageId,
        items,
        0,
      );
    }
    return persistThenSend({
      supabase,
      conversation,
      mobile: customer.mobile,
      messageId,
      body: `${bookingStatusReply(lang, item)}\n\n${activeBookingMenuBody(lang, menuOptions(ctx))}`,
      patch: {
        phase: "nav_menu",
        nav_screen: "active_booking",
        active_support_item_id: item.id,
        active_support_item_kind: item.kind,
      },
    });
  }

  if (looksLikeHelpIntent(text)) {
    return persistThenSend({
      supabase,
      conversation,
      mobile: customer.mobile,
      messageId,
      body: contactMenuBody(lang),
      patch: {
        phase: "nav_menu",
        nav_screen: "contact",
        active_support_item_id: item.id,
        active_support_item_kind: item.kind,
      },
    });
  }

  if (
    isGreeting(text) ||
    conversationProtectedFromInactivity(conversation) ||
    input.expiredDraft ||
    onActiveNav ||
    paused
  ) {
    return showMenu(
      supabase,
      conversation,
      customer.mobile,
      lang,
      messageId,
      item,
    );
  }

  return showMenu(
    supabase,
    conversation,
    customer.mobile,
    lang,
    messageId,
    item,
    {
      en: "Your active booking is still open.",
      mr: "तुमची सुरू असलेली बुकिंग अजून उघडी आहे.",
      hi: "आपकी चालू बुकिंग अभी खुली है।",
    }[lang],
  );
}
