import Link from "next/link";

export default function RecordPaymentPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold text-homigo-primary">Cash confirmation</h1>
      <p className="max-w-xl text-slate-600">
        The Palghar pilot does not create payments from this screen. The assigned worker confirms the collectable cash amount in the worker app after completion OTP, or after a confirmed visit-only charge.
      </p>
      <p>
        <Link href="/admin/bookings" className="text-homigo-primary underline">
          View bookings
        </Link>
      </p>
    </div>
  );
}
