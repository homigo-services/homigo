/** Pure session rules. Database rows are stored separately and are not kept in process memory. */

export type SessionStatus = "active" | "pending" | "completed" | "archived" | "cancelled";

export interface BookingSnapshot {
  bookingId: string | null;
  serviceRequestId: string | null;
  service: string | null;
  problem: string | null;
  area: string | null;
  pincode: string | null;
  addressLine: string | null;
  flat: string | null;
  building: string | null;
  landmark: string | null;
  latitude: number | null;
  longitude: number | null;
  bookingStatus: string | null;
  paymentStatus: string | null;
  paymentMode: string | null;
  workerId: string | null;
  corrections: string[];
}

export interface SessionRecord {
  id: string;
  customerId: string;
  conversationId: string;
  bookingId: string | null;
  serviceRequestId: string | null;
  status: SessionStatus;
  state: string;
  context: Record<string, unknown>;
  bookingSnapshot: BookingSnapshot;
  startedAt: string;
  updatedAt: string;
  closedAt?: string | null;
}

export interface LockContext {
  processing_lock?: string;
  processing_lock_at?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function textOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function bookingSnapshotFromContext(
  context: Record<string, unknown>,
  extra?: Partial<BookingSnapshot>,
): BookingSnapshot {
  const corrections = Array.isArray(context.booking_corrections)
    ? context.booking_corrections.map((item) => String(item)).slice(0, 20)
    : [];
  return {
    bookingId: extra?.bookingId ?? textOrNull(context.booking_id),
    serviceRequestId: extra?.serviceRequestId ?? textOrNull(context.service_request_id),
    service: extra?.service ?? textOrNull(context.service_name),
    problem: extra?.problem ?? textOrNull(context.problem_description),
    area: extra?.area ?? textOrNull(context.booking_area),
    pincode: extra?.pincode ?? textOrNull(context.booking_pincode),
    addressLine: extra?.addressLine ?? textOrNull(context.booking_address_line),
    flat: extra?.flat ?? textOrNull(context.booking_flat_number),
    building: extra?.building ?? textOrNull(context.booking_building_name),
    landmark: extra?.landmark ?? textOrNull(context.booking_landmark),
    latitude:
      extra?.latitude ??
      (typeof context.booking_latitude === "number" ? context.booking_latitude : null),
    longitude:
      extra?.longitude ??
      (typeof context.booking_longitude === "number" ? context.booking_longitude : null),
    bookingStatus: extra?.bookingStatus ?? null,
    paymentStatus: extra?.paymentStatus ?? textOrNull(context.payment_status),
    paymentMode: extra?.paymentMode ?? textOrNull(context.payment_mode),
    workerId: extra?.workerId ?? textOrNull(context.assigned_worker_id),
    corrections: extra?.corrections ?? corrections,
  };
}

export function closedStatusFor(input: {
  state: string;
  bookingId: string | null;
  bookingStatus?: string | null;
}): SessionStatus {
  const bookingStatus = input.bookingStatus?.toLowerCase() ?? "";
  if (input.state === "completed" || bookingStatus === "completed") return "completed";
  if (input.state === "cancelled" || bookingStatus === "cancelled") return "cancelled";
  if (input.bookingId) return "pending";
  return "archived";
}

export function openSession(input: {
  id: string;
  customerId: string;
  conversationId: string;
  state: string;
  context: Record<string, unknown>;
  now: string;
  bookingId?: string | null;
  serviceRequestId?: string | null;
}): SessionRecord {
  return {
    id: input.id,
    customerId: input.customerId,
    conversationId: input.conversationId,
    bookingId: input.bookingId ?? null,
    serviceRequestId: input.serviceRequestId ?? null,
    status: "active",
    state: input.state,
    context: { ...input.context },
    bookingSnapshot: bookingSnapshotFromContext(input.context, {
      bookingId: input.bookingId ?? null,
      serviceRequestId: input.serviceRequestId ?? null,
    }),
    startedAt: input.now,
    updatedAt: input.now,
    closedAt: null,
  };
}

/** Close the current session and open another. The closed snapshot is a copy. */
export function splitForNewBooking(
  active: SessionRecord,
  next: {
    id: string;
    bookingId?: string | null;
    context: Record<string, unknown>;
    state: string;
    now: string;
  },
): { closed: SessionRecord; opened: SessionRecord } {
  const snapshot = bookingSnapshotFromContext(active.context, {
    bookingId: active.bookingId,
    serviceRequestId: active.serviceRequestId,
    bookingStatus: active.bookingSnapshot.bookingStatus,
    paymentStatus: active.bookingSnapshot.paymentStatus,
    paymentMode: active.bookingSnapshot.paymentMode,
    workerId: active.bookingSnapshot.workerId,
  });
  const closed: SessionRecord = {
    ...active,
    status: closedStatusFor({
      state: active.state,
      bookingId: active.bookingId,
      bookingStatus: snapshot.bookingStatus,
    }),
    context: { ...active.context },
    bookingSnapshot: snapshot,
    closedAt: next.now,
    updatedAt: next.now,
  };
  const opened = openSession({
    id: next.id,
    customerId: active.customerId,
    conversationId: active.conversationId,
    state: next.state,
    context: next.context,
    now: next.now,
    bookingId: next.bookingId ?? null,
  });
  return { closed, opened };
}

export function isUnfinishedSession(session: SessionRecord): boolean {
  const status = session.bookingSnapshot.bookingStatus?.toLowerCase() ?? "";
  if (session.status === "completed" || session.status === "cancelled") return false;
  if (status === "completed" || status === "cancelled") return false;
  return Boolean(
    session.bookingId ||
      session.bookingSnapshot.service ||
      session.bookingSnapshot.problem ||
      session.bookingSnapshot.bookingId,
  );
}

export function pickResumableSession(sessions: readonly SessionRecord[]): SessionRecord | null {
  const ranked = sessions
    .filter((session) => isUnfinishedSession(session))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return ranked[0] ?? null;
}

/** Inactivity closes the chat pointer. The unfinished booking snapshot stays. */
export function expireActiveChat(
  session: SessionRecord,
  nowIso: string,
): { history: SessionRecord; active: SessionRecord } {
  const split = splitForNewBooking(session, {
    id: `${session.id}:next`,
    context: {
      language_confirmed_at:
        typeof session.context.language_confirmed_at === "string"
          ? session.context.language_confirmed_at
          : undefined,
    },
    state: "service_selection",
    now: nowIso,
  });
  return { history: split.closed, active: split.opened };
}

export function daysBetween(earlierIso: string, laterIso: string): number {
  return (Date.parse(laterIso) - Date.parse(earlierIso)) / DAY_MS;
}

export function recoverSession(serialized: string): SessionRecord {
  const parsed = JSON.parse(serialized) as SessionRecord;
  if (!parsed?.id || !parsed.customerId || !parsed.state) {
    throw new Error("persisted session is incomplete");
  }
  return parsed;
}

export function inboundEpochMs(timestamp: string | number | null | undefined): number {
  const raw = Number(timestamp);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 10_000_000_000 ? raw : raw * 1000;
}

export function shouldApplyInbound(
  lastAppliedMs: number,
  incomingMs: number,
): "apply" | "older" {
  if (!incomingMs || !lastAppliedMs) return "apply";
  if (incomingMs < lastAppliedMs) return "older";
  return "apply";
}

export function inboundTargetsActiveSession(input: {
  messageSessionId?: string | null;
  activeSessionId: string;
  lastAppliedMs: number;
  incomingMs: number;
}): "apply" | "older" | "other_session" {
  if (input.messageSessionId && input.messageSessionId !== input.activeSessionId) {
    return "other_session";
  }
  return shouldApplyInbound(input.lastAppliedMs, input.incomingMs);
}

export function sessionBelongsToCustomer(
  session: { customerId: string },
  customerId: string,
): boolean {
  return session.customerId === customerId;
}

export function canMutateBooking(
  activeBookingId: string | null | undefined,
  targetBookingId: string,
): boolean {
  return Boolean(activeBookingId) && activeBookingId === targetBookingId;
}

export function pageMessages<T extends { customerId: string; createdAt: string }>(
  rows: readonly T[],
  customerId: string,
  limit: number,
  before?: string | null,
): { rows: T[]; nextCursor: string | null } {
  const cap = Math.min(Math.max(1, limit), 50);
  const filtered = rows
    .filter((row) => row.customerId === customerId && (!before || row.createdAt < before))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  const page = filtered.slice(0, cap);
  const nextCursor = filtered.length > cap ? (page[page.length - 1]?.createdAt ?? null) : null;
  return { rows: page, nextCursor };
}

export function attachBooking<
  T extends { bookingId: string | null; createdAt: string },
>(rows: readonly T[], bookingId: string, startedAt: string): T[] {
  return rows.map((row) => {
    if (row.bookingId || row.createdAt < startedAt) return row;
    return { ...row, bookingId };
  });
}

export function tryClaimLock(
  context: LockContext,
  lockId: string,
  nowMs: number,
  ttlMs: number,
): { claimed: boolean; context: LockContext } {
  const current = context.processing_lock;
  const at = context.processing_lock_at ? Date.parse(context.processing_lock_at) : 0;
  const expired = !current || !at || nowMs - at > ttlMs;
  if (current && current !== lockId && !expired) {
    return { claimed: false, context };
  }
  return {
    claimed: true,
    context: {
      ...context,
      processing_lock: lockId,
      processing_lock_at: new Date(nowMs).toISOString(),
    },
  };
}

export function releaseLock(context: LockContext, lockId: string): LockContext {
  if (context.processing_lock !== lockId) return context;
  const next: LockContext = { ...context };
  delete next.processing_lock;
  delete next.processing_lock_at;
  return next;
}

export function resumeContextFromSession(session: SessionRecord): Record<string, unknown> {
  const context = { ...session.context, ...snapshotToContext(session.bookingSnapshot) };
  delete context.processing_lock;
  delete context.processing_lock_at;
  return context;
}

function snapshotToContext(snapshot: BookingSnapshot): Record<string, unknown> {
  return {
    booking_id: snapshot.bookingId,
    service_request_id: snapshot.serviceRequestId,
    service_name: snapshot.service,
    problem_description: snapshot.problem,
    booking_area: snapshot.area,
    booking_pincode: snapshot.pincode,
    booking_address_line: snapshot.addressLine,
    booking_flat_number: snapshot.flat,
    booking_building_name: snapshot.building,
    booking_landmark: snapshot.landmark,
    booking_latitude: snapshot.latitude,
    booking_longitude: snapshot.longitude,
    payment_mode: snapshot.paymentMode,
    assigned_worker_id: snapshot.workerId,
  };
}
