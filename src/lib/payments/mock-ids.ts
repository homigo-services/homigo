export const MOCK_RAZORPAY_ORDER_PREFIX = "order_mock_";
export const MOCK_RAZORPAY_PAYMENT_PREFIX = "pay_mock_";
export const MOCK_RAZORPAY_LINK_PREFIX = "plink_mock_";
export const MOCK_RAZORPAY_EVENT_PREFIX = "evt_mock_";

const MOCK_PREFIXES = [
  MOCK_RAZORPAY_ORDER_PREFIX,
  MOCK_RAZORPAY_PAYMENT_PREFIX,
  MOCK_RAZORPAY_LINK_PREFIX,
  MOCK_RAZORPAY_EVENT_PREFIX,
] as const;

export function isMockRazorpayId(id?: string | null): boolean {
  if (!id) return false;
  return MOCK_PREFIXES.some((prefix) => id.startsWith(prefix));
}

function compactId(value: string, length = 16): string {
  return String(value ?? "").replace(/-/g, "").slice(0, length) || "mock";
}

export function mockRazorpayOrderId(bookingId: string): string {
  return `${MOCK_RAZORPAY_ORDER_PREFIX}${compactId(bookingId)}`;
}

export function mockRazorpayPaymentId(bookingId: string, suffix = "ok"): string {
  return `${MOCK_RAZORPAY_PAYMENT_PREFIX}${compactId(bookingId)}_${suffix}`;
}

export function mockRazorpayLinkId(bookingId: string): string {
  return `${MOCK_RAZORPAY_LINK_PREFIX}${compactId(bookingId)}`;
}

export function mockRazorpayEventId(bookingId: string, suffix = "evt"): string {
  return `${MOCK_RAZORPAY_EVENT_PREFIX}${compactId(bookingId)}_${suffix}`;
}
