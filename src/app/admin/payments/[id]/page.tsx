import Link from "next/link";

export default function PaymentDetailsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold text-homigo-primary">Payment</h1>
      <p className="text-slate-600">
        Cash is recorded on the booking after the completion OTP is verified and the worker confirms cash.
        Post-activation collections also write a financial snapshot and wallet ledger entry.
      </p>
      <p>
        <Link href="/admin/payments" className="text-homigo-primary underline">
          Back to payments
        </Link>
        {" · "}
        <Link href="/admin/bookings" className="text-homigo-primary underline">
          Open bookings
        </Link>
      </p>
    </div>
  );
}
