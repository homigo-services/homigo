import type { SupabaseClient } from "@supabase/supabase-js";
import type { Customer } from "@/lib/customers/types";
import { sendWhatsAppText } from "./client";
import {
  handleBookingFlow,
  isBookingFlowState,
  logConversationStateAfter,
  persistExtractedBookingDetails,
  sendPostLanguageServiceMenu,
  sendReturningCustomerServiceMenu,
} from "./booking-flow";
import {
  handleBookingConfirmedInbound,
  handlePaymentPendingInbound,
  handlePaymentSelectionInbound,
  handleServiceCompletionInbound,
  handleServiceInProgressInbound,
  isBookingTerminal,
} from "./service-completion-flow";
import { buildFreshOnboardingContext, buildLanguagePreservingRestartContext } from "./context-builders";
import { withConversationLock } from "./conversation-lock";
import {
  type ConversationContext,
  ensureConversation,
  finalizeConversationAfterBookingCompleted,
  freshOnboardingContext,
  isConversationReady,
  markConversationReady,
  refreshConversation,
  resetConversationForNewBooking,
  updateConversation,
} from "./conversation";
import { upsertCustomerFromWhatsApp } from "./customer";
import { waContextSnapshot, waDebug, homigoFlowLog } from "./debug-log";
import {
  conversationNeedsBookingHeal,
  hasConfirmedLanguage,
  isIncompleteWhatsAppProfile,
  isOrphanConversationState,
} from "./fsm-guards";
import {
  COMPLETED_BOOKING_NUDGE,
  INVALID_LANGUAGE_SELECTION,
  isValidPreferredLanguage,
  LANGUAGE_SELECTION_PROMPT,
  ONBOARDING_WELCOME_WITH_LANGUAGE,
  parseLanguageSelection,
  UNSUPPORTED_MESSAGE_TYPE,
} from "./messages";
import type { ParsedWhatsAppMessage } from "./parser";
import { isGreeting, normalizeWhatsAppMobile, stripLeadingGreeting } from "./parser";
import { extractBookingIntent, hasUsableExtractedFields } from "./intent-extract";
import {
  classifyInboundMessage,
  shouldKeepStateWithoutAdvance,
} from "./input-classify";
import { HERE_TO_HELP } from "./booking-messages";
import { applyConversationInactivityIfNeeded, refreshConversationActivity } from "./conversation-inactivity";
import {
  shouldSkipLanguageForReturningCustomer,
  shouldAttemptWorkerWhatsApp,
} from "./routing";
import type { WhatsappConversation, WhatsappConversationState } from "./types";

export interface HandleMessageResult {
  handled: boolean;
  replied: boolean;
  error?: string;
}

async function saveCustomerLanguage(
  supabase: SupabaseClient,
  customerId: string,
  language: "en" | "mr" | "hi",
): Promise<string | null> {
  const { error } = await supabase
    .from("customers")
    .update({
      preferred_language: language,
      updated_at: new Date().toISOString(),
    })
    .eq("id", customerId);

  return error?.message ?? null;
}

function effectiveLanguage(customer: Customer): "en" | "mr" | "hi" {
  if (isValidPreferredLanguage(customer.preferred_language)) {
    return customer.preferred_language;
  }
  return "en";
}

function shouldRestartOnboardingForGreeting(state: WhatsappConversationState): boolean {
  return state === "completed";
}

async function healConversationRow(
  supabase: SupabaseClient,
  conversation: WhatsappConversation,
  messageId: string,
  reason: string,
  options: {
    languageConfirmed: boolean;
    language: "en" | "mr" | "hi";
    languageConfirmedAt?: string;
  },
) {
  waDebug("BRANCH", {
    messageId,
    branch: reason,
    state: conversation.state,
  });

  if (options.languageConfirmed) {
    const reset = await updateConversation(supabase, conversation.id, {
      state: "service_selection",
      service_request_id: null,
      booking_id: null,
      preferred_language: options.language,
      context: buildLanguagePreservingRestartContext(
        options.language,
        options.languageConfirmedAt,
      ),
    });
    return reset.data;
  }

  const reset = await updateConversation(supabase, conversation.id, {
    state: "language_selection",
    service_request_id: null,
    booking_id: null,
    context: freshOnboardingContext({
      whatsapp_onboarding_started: false,
    }),
  });

  return reset.data;
}

/**
 * Core WhatsApp conversation handler (Phase 3A language + Phase 4A booking).
 */
export async function handleIncomingTextMessage(
  supabase: SupabaseClient,
  message: ParsedWhatsAppMessage,
): Promise<HandleMessageResult> {
  const mobile = normalizeWhatsAppMobile(message.from);
  const text = message.textBody?.trim() ?? "";

  waDebug("IN", {
    messageId: message.messageId,
    mobile,
    actor: "customer",
    textPreview: text,
  });

  if (!message.messageId || !mobile) {
    return { handled: false, replied: false, error: "Invalid message metadata" };
  }

  const customerResult = await upsertCustomerFromWhatsApp(supabase, mobile);
  if (customerResult.error || !customerResult.customer) {
    console.error("[whatsapp] customer upsert failed:", customerResult.error);
    return {
      handled: false,
      replied: false,
      error: customerResult.error ?? "Customer upsert failed",
    };
  }

  const customer = customerResult.customer;
  const language = effectiveLanguage(customer);

  const convResult = await ensureConversation(
    supabase,
    mobile,
    customer.id,
    language,
  );
  if (convResult.error || !convResult.data) {
    console.error("[whatsapp] conversation ensure failed:", convResult.error);
    return {
      handled: false,
      replied: false,
      error: convResult.error ?? "Conversation ensure failed",
    };
  }

  return withConversationLock(
    supabase,
    mobile,
    message.messageId,
    () =>
      processIncomingTextMessage(
        supabase,
        message,
        mobile,
        customer,
        customerResult.created,
        language,
        convResult.data!,
      ),
  );
}

async function processIncomingTextMessage(
  supabase: SupabaseClient,
  message: ParsedWhatsAppMessage,
  mobile: string,
  customer: Customer,
  customerCreated: boolean,
  language: "en" | "mr" | "hi",
  initialConversation: WhatsappConversation,
): Promise<HandleMessageResult> {
  let text = message.textBody?.trim() ?? "";

  const refreshed = await refreshConversation(supabase, initialConversation.id);
  let conversation: WhatsappConversation = refreshed.data ?? initialConversation;
  if (!conversation) {
    return { handled: false, replied: false, error: "Conversation not found after refresh" };
  }

  let ctx = conversation.context as ConversationContext;
  const languageConfirmed = hasConfirmedLanguage(customer, conversation);
  const lang = languageConfirmed && isValidPreferredLanguage(conversation.preferred_language)
    ? conversation.preferred_language
    : language;

  homigoFlowLog({
    customerId: customer.id,
    messageId: message.messageId,
    currentState: conversation.state,
    savedLanguage: lang,
    incoming: text,
  });

  waDebug("STATE", {
    messageId: message.messageId,
    mobile,
    stateBefore: conversation.state,
    phase: String(ctx.phase ?? ""),
    contextSummary: waContextSnapshot(ctx),
    collecting_field: String(ctx.collecting_field ?? ""),
    service_id: String(ctx.service_id ?? ""),
    service_date: String(ctx.service_date ?? ""),
  });

  if (conversation.customer_id !== customer.id) {
    const linked = await updateConversation(supabase, conversation.id, {
      customer_id: customer.id,
    });
    if (linked.data) conversation = linked.data;
  }

  // Worker offer / OTP. Language-menu 1/2 still reach the worker handler when
  // this number has a pending offer (dual-role). Other customer menus stay customer-first.
  const trimmedChoice = text.trim();
  const tryWorkerForPendingOffer =
    conversation.state === "language_selection" &&
    (trimmedChoice === "1" || trimmedChoice === "2");
  if (shouldAttemptWorkerWhatsApp(conversation.state, ctx, text) || tryWorkerForPendingOffer) {
    const { handleWorkerWhatsAppMessage } = await import("@/lib/workers/worker-whatsapp");
    const workerResult = await handleWorkerWhatsAppMessage(supabase, {
      mobile,
      text,
      messageId: message.messageId,
    });
    if (workerResult.handled) {
      return workerResult;
    }
  }

  // 24h customer inactivity — reset stale conversational FSM before booking routing.
  // Worker OTP/offers already had a chance above. Bookings/customer rows are not deleted.
  const inactivity = await applyConversationInactivityIfNeeded(
    supabase,
    conversation,
    mobile,
    message.messageId,
    { languageConfirmed },
  );
  if (inactivity.conversation) {
    conversation = inactivity.conversation;
    ctx = conversation.context as ConversationContext;
  }
  if (inactivity.didReset) {
    waDebug("BRANCH", {
      messageId: message.messageId,
      mobile,
      branch: "inactivity_reset",
      state: conversation.state,
    });
  }

  if (!inactivity.expired || inactivity.didReset) {
    const activity = await refreshConversationActivity(
      supabase,
      conversation,
      message.messageId,
    );
    if (activity.error) {
      console.error("[whatsapp] conversation activity refresh failed:", activity.error);
    }
    if (activity.data) {
      conversation = activity.data;
      ctx = conversation.context as ConversationContext;
    }
  }

  const confirmedAfterReset = hasConfirmedLanguage(customer, conversation);

  // Heal corrupted booking step or orphan DB state before routing
  if (
    isOrphanConversationState(conversation.state) ||
    conversationNeedsBookingHeal(conversation.state, ctx)
  ) {
    const healed = await healConversationRow(
      supabase,
      conversation,
      message.messageId,
      isOrphanConversationState(conversation.state)
        ? "heal_orphan_state"
        : "heal_corrupt_booking_state",
      {
        languageConfirmed: confirmedAfterReset,
        language: lang,
        languageConfirmedAt: ctx.language_confirmed_at,
      },
    );
    if (healed) {
      conversation = healed;
      ctx = conversation.context as ConversationContext;
    }
  } else if (
    isIncompleteWhatsAppProfile(customer) &&
    !isConversationReady(conversation) &&
    conversation.state !== "language_selection" &&
    !isBookingFlowState(conversation.state) &&
    !confirmedAfterReset
  ) {
    const reset = await updateConversation(supabase, conversation.id, {
      state: "language_selection",
      service_request_id: null,
      booking_id: null,
      context: freshOnboardingContext({
        whatsapp_onboarding_started: ctx.whatsapp_onboarding_started ?? false,
        language_confirmed_at: ctx.language_confirmed_at,
      }),
    });
    if (reset.data) {
      conversation = reset.data;
      ctx = conversation.context as ConversationContext;
    }
    waDebug("BRANCH", {
      messageId: message.messageId,
      mobile,
      branch: "heal_incomplete_profile",
      state: conversation.state,
    });
  }

  const conversationId = conversation.id;
  const languageKnown = hasConfirmedLanguage(customer, conversation);

  async function sendOnboardingWelcome(messageId: string): Promise<HandleMessageResult> {
    const current = conversation.context as ConversationContext;
    await updateConversation(supabase, conversation.id, {
      state: "language_selection",
      service_request_id: null,
      booking_id: null,
      last_message_id: messageId,
      last_message_at: new Date().toISOString(),
      context: buildFreshOnboardingContext({
        whatsapp_onboarding_started: true,
        language_confirmed_at: current.language_confirmed_at,
      }),
    });
    const send = await sendWhatsAppText(mobile, ONBOARDING_WELCOME_WITH_LANGUAGE);
    waDebug("OUT", {
      messageId,
      mobile,
      handler: "sendOnboardingWelcome",
      replied: send.ok,
    });
    await logConversationStateAfter(supabase, conversationId, mobile, messageId);
    return { handled: true, replied: send.ok };
  }

  async function resumeKnownLanguage(messageId: string, greeting: boolean): Promise<HandleMessageResult> {
    const reset = await resetConversationForNewBooking(
      supabase,
      conversation,
      messageId,
      { languageConfirmed: true },
    );
    if (reset.data) conversation = reset.data;
    return sendReturningCustomerServiceMenu(
      supabase,
      customer,
      conversation,
      lang,
      messageId,
      greeting,
    );
  }

  async function finish(result: HandleMessageResult): Promise<HandleMessageResult> {
    const after = await refreshConversation(supabase, conversationId);
    homigoFlowLog({
      customerId: customer.id,
      messageId: message.messageId,
      currentState: conversation.state,
      savedLanguage: lang,
      incoming: text,
      nextState: after.data?.state ?? conversation.state,
    });
    await logConversationStateAfter(supabase, conversationId, mobile, message.messageId);
    return result;
  }

  if (inactivity.didReset) {
    if (languageKnown) {
      waDebug("BRANCH", {
        messageId: message.messageId,
        mobile,
        branch: "inactivity_reset_keep_language",
        state: conversation.state,
      });
      return finish(
        await sendReturningCustomerServiceMenu(
          supabase,
          customer,
          conversation,
          lang,
          message.messageId,
          isGreeting(text),
        ),
      );
    }
  }

  // Completed booking + greeting → new booking, keep language if known
  if (isGreeting(text) && shouldRestartOnboardingForGreeting(conversation.state)) {
    waDebug("BRANCH", {
      messageId: message.messageId,
      mobile,
      branch: languageKnown ? "greeting_reset_completed_keep_language" : "greeting_reset_completed",
    });
    if (languageKnown) {
      return finish(await resumeKnownLanguage(message.messageId, true));
    }
    const reset = await resetConversationForNewBooking(
      supabase,
      conversation,
      message.messageId,
    );
    if (reset.data) conversation = reset.data;
    return finish(await sendOnboardingWelcome(message.messageId));
  }

  if (!isGreeting(text)) {
    text = stripLeadingGreeting(text);
  }

  // worker_assignment — always booking flow; never reset on greeting
  if (conversation.state === "worker_assignment") {
    waDebug("ROUTE", {
      messageId: message.messageId,
      mobile,
      handler: "handleBookingFlow",
      state: conversation.state,
    });
    return finish(
      await handleBookingFlow({
        supabase,
        customer,
        conversation,
        messageId: message.messageId,
        text,
        lang,
      }),
    );
  }

  if (conversation.state === "completed") {
    const send = await sendWhatsAppText(mobile, COMPLETED_BOOKING_NUDGE[lang]);
    await updateConversation(supabase, conversation.id, {
      last_message_id: message.messageId,
      last_message_at: new Date().toISOString(),
    });
    waDebug("OUT", {
      messageId: message.messageId,
      mobile,
      handler: "completed_nudge",
      replied: send.ok,
    });
    return finish({ handled: true, replied: send.ok });
  }

  if (
    isGreeting(text) &&
    (conversation.state === "payment_pending" ||
      conversation.state === "service_completion")
  ) {
    const ctx = conversation.context as ConversationContext;
    const bookingId = conversation.booking_id ?? (ctx.booking_id as string | undefined);
    if (bookingId) {
      const { data: bookingRow } = await supabase
        .from("booking")
        .select(
          "id, payment_status, booking_status, Payment_mode, final_amount, sevice_request_id",
        )
        .eq("id", bookingId)
        .maybeSingle();

      if (isBookingTerminal(bookingRow)) {
        waDebug("BRANCH", {
          messageId: message.messageId,
          mobile,
          branch: "greeting_reset_stale_payment_pending",
        });
        const paymentMode =
          String(bookingRow?.Payment_mode ?? "").toLowerCase() === "cash" ? "cash" : "upi";
        await finalizeConversationAfterBookingCompleted(supabase, {
          customerMobile: mobile,
          bookingId: String(bookingRow!.id),
          serviceRequestId: bookingRow?.sevice_request_id,
          paymentMode,
          finalAmount: Number(bookingRow?.final_amount),
          messageId: message.messageId,
        });
        const reset = await resetConversationForNewBooking(
          supabase,
          conversation,
          message.messageId,
          { languageConfirmed: languageKnown },
        );
        if (reset.data) conversation = reset.data;
        if (languageKnown) {
          return finish(await resumeKnownLanguage(message.messageId, true));
        }
        return finish(await sendOnboardingWelcome(message.messageId));
      }
    }
  }

  if (conversation.state === "payment_pending") {
    waDebug("ROUTE", {
      messageId: message.messageId,
      mobile,
      handler: "handlePaymentPendingInbound",
    });
    return finish(
      await handlePaymentPendingInbound(
        supabase,
        conversation,
        mobile,
        lang,
        message.messageId,
        text,
      ),
    );
  }

  if (conversation.state === "service_completion") {
    waDebug("ROUTE", {
      messageId: message.messageId,
      mobile,
      handler: "handleServiceCompletionInbound",
    });
    return finish(
      await handleServiceCompletionInbound(
        supabase,
        conversation,
        mobile,
        lang,
        message.messageId,
        text,
      ),
    );
  }

  if (conversation.state === "service_in_progress") {
    waDebug("ROUTE", {
      messageId: message.messageId,
      mobile,
      handler: "handleServiceInProgressInbound",
    });
    return finish(
      await handleServiceInProgressInbound(
        supabase,
        conversation,
        mobile,
        lang,
        message.messageId,
        text,
      ),
    );
  }

  if (conversation.state === "booking_confirmed") {
    const bookingId =
      conversation.booking_id ??
      ((conversation.context as ConversationContext).booking_id as string | undefined);

    if (bookingId) {
      const { data: bookingRow } = await supabase
        .from("booking")
        .select("otp_verified, completion_otp_hash")
        .eq("id", bookingId)
        .maybeSingle();

      if (bookingRow?.otp_verified) {
        const ctx = conversation.context as ConversationContext;
        const synced = await updateConversation(supabase, conversation.id, {
          state: "service_completion",
          booking_id: bookingId,
          context: { ...ctx, phase: "payment_selection", booking_id: bookingId },
        });
        return finish(
          await handlePaymentSelectionInbound(
            supabase,
            synced.data ?? conversation,
            mobile,
            lang,
            message.messageId,
            text,
          ),
        );
      }

      if (bookingRow?.completion_otp_hash && !bookingRow.otp_verified) {
        const ctx = conversation.context as ConversationContext;
        const synced = await updateConversation(supabase, conversation.id, {
          state: "service_completion",
          booking_id: bookingId,
          context: { ...ctx, phase: "otp_pending", booking_id: bookingId },
        });
        return finish(
          await handleServiceCompletionInbound(
            supabase,
            synced.data ?? conversation,
            mobile,
            lang,
            message.messageId,
            text,
          ),
        );
      }
    }

    waDebug("ROUTE", {
      messageId: message.messageId,
      mobile,
      handler: "handleBookingConfirmedInbound",
    });
    return finish(
      await handleBookingConfirmedInbound(
        supabase,
        conversation,
        mobile,
        lang,
        message.messageId,
        text,
      ),
    );
  }

  if (isBookingFlowState(conversation.state)) {
    waDebug("ROUTE", {
      messageId: message.messageId,
      mobile,
      handler: "handleBookingFlow",
      state: conversation.state,
    });
    return finish(
      await handleBookingFlow({
        supabase,
        customer,
        conversation,
        messageId: message.messageId,
        text,
        lang,
      }),
    );
  }

  if (conversation.state === "language_selection") {
    if (languageKnown) {
      waDebug("BRANCH", {
        messageId: message.messageId,
        mobile,
        branch: "language_already_confirmed",
      });
      return finish(
        await sendReturningCustomerServiceMenu(
          supabase,
          customer,
          conversation,
          lang,
          message.messageId,
          isGreeting(text),
        ),
      );
    }

    if (isGreeting(text)) {
      return finish(await sendOnboardingWelcome(message.messageId));
    }

    const selected = parseLanguageSelection(text);
    if (selected) {
      waDebug("BRANCH", {
        messageId: message.messageId,
        mobile,
        branch: "language_selected",
      });
      const langError = await saveCustomerLanguage(supabase, customer.id, selected);
      if (langError) {
        console.error("[whatsapp] language save failed:", langError);
        return { handled: false, replied: false, error: langError };
      }

      const updated = await markConversationReady(
        supabase,
        conversation,
        selected,
        message.messageId,
      );
      if (updated.error) {
        return { handled: false, replied: false, error: updated.error };
      }

      return finish(
        await sendPostLanguageServiceMenu(
          supabase,
          customer,
          updated.data ?? conversation,
          selected,
          message.messageId,
        ),
      );
    }

    const isExistingProfileWithLanguage =
      !customerCreated &&
      isValidPreferredLanguage(customer.preferred_language) &&
      !ctx.whatsapp_onboarding_started &&
      !isIncompleteWhatsAppProfile(customer);

    if (
      shouldSkipLanguageForReturningCustomer(
        conversation,
        ctx,
        text,
        parseLanguageSelection,
      )
    ) {
      waDebug("BRANCH", {
        messageId: message.messageId,
        mobile,
        branch: "returning_customer_skip_language",
      });

      if (isExistingProfileWithLanguage) {
        const ready = await markConversationReady(
          supabase,
          conversation,
          lang,
          message.messageId,
        );
        if (ready.data) conversation = ready.data;
      }

      return finish(
        await sendReturningCustomerServiceMenu(
          supabase,
          customer,
          conversation,
          lang,
          message.messageId,
          isGreeting(text),
        ),
      );
    }

    if (text.length > 0) {
      const extracted = extractBookingIntent(text, { state: "language_selection" });
      const kind = classifyInboundMessage({
        text,
        state: "language_selection",
        extracted,
        hasCurrentServiceId: false,
        isValidCurrentMenuChoice: Boolean(parseLanguageSelection(text)),
      });
      if (hasUsableExtractedFields(extracted) && !extracted.yesNo) {
        const persistError = await persistExtractedBookingDetails(
          supabase,
          customer.id,
          extracted,
          customer,
          ctx,
        );
        if (persistError) {
          console.error("[whatsapp] language-selection field save failed:", persistError);
        }
        await updateConversation(supabase, conversation.id, {
          state: "language_selection",
          last_message_id: message.messageId,
          last_message_at: new Date().toISOString(),
          context: {
            whatsapp_onboarding_started: true,
            language_confirmed_at: ctx.language_confirmed_at,
            service_name: extracted.serviceName,
            service_date: extracted.dateIso,
            preferred_time_slot: extracted.slot?.value,
          },
        });
        const send = await sendWhatsAppText(
          mobile,
          `Please select a language first so I can continue:\n\n${LANGUAGE_SELECTION_PROMPT}`,
        );
        return finish({ handled: true, replied: send.ok });
      }

      const intro = shouldKeepStateWithoutAdvance(kind) ? `${HERE_TO_HELP.en}\n\n` : "";
      const send = await sendWhatsAppText(
        mobile,
        `${intro}${INVALID_LANGUAGE_SELECTION}\n\n${LANGUAGE_SELECTION_PROMPT}`,
      );
      await updateConversation(supabase, conversation.id, {
        state: "language_selection",
        last_message_id: message.messageId,
        last_message_at: new Date().toISOString(),
        context: {
          ...freshOnboardingContext({
            whatsapp_onboarding_started: true,
            language_confirmed_at: ctx.language_confirmed_at,
          }),
          service_name: ctx.service_name,
          service_date: ctx.service_date,
          preferred_time_slot: ctx.preferred_time_slot,
        },
      });
      waDebug("OUT", {
        messageId: message.messageId,
        mobile,
        handler: "invalid_language",
        replied: send.ok,
      });
      return finish({ handled: true, replied: send.ok });
    }
  }

  waDebug("BRANCH", {
    messageId: message.messageId,
    mobile,
    branch: languageKnown ? "fallback_service_menu" : "fallback_onboarding",
    state: conversation.state,
  });
  if (languageKnown) {
    return finish(
      await sendReturningCustomerServiceMenu(
        supabase,
        customer,
        conversation,
        lang,
        message.messageId,
        isGreeting(text),
      ),
    );
  }
  return finish(await sendOnboardingWelcome(message.messageId));
}

export async function handleUnsupportedMessageType(
  mobile: string,
): Promise<HandleMessageResult> {
  const send = await sendWhatsAppText(
    normalizeWhatsAppMobile(mobile),
    UNSUPPORTED_MESSAGE_TYPE,
  );
  return { handled: true, replied: send.ok };
}
