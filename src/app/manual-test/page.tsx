import Link from "next/link";
import { isUiFixtureMode } from "@/lib/dev/ui-fixture";

export default function ManualTestPage() {
  const enabled = isUiFixtureMode();
  return (
    <main className="mx-auto max-w-xl space-y-6 px-4 py-10">
      <h1 className="text-2xl font-bold text-slate-900">Homigo manual testing</h1>
      <p className="text-sm text-slate-600">
        {enabled
          ? "Fixture mode is on. Open a role below. Forms that would save data are refused."
          : "Fixture mode is off. This server can still reach the hosted database. Stop and use npm run dev:fixture."}
      </p>
      <ul className="space-y-3 text-sm">
        <li>
          <Link className="font-semibold text-blue-800 underline" href="/">
            Customer
          </Link>
          <span className="text-slate-600"> — public homepage. Booking itself stays on WhatsApp.</span>
        </li>
        <li>
          <Link className="font-semibold text-blue-800 underline" href="/manual-test/customer">
            Customer script
          </Link>
          <span className="text-slate-600"> — read-only Palghar booking steps. No message is sent.</span>
        </li>
        <li>
          <Link className="font-semibold text-blue-800 underline" href="/worker/offers">
            Worker
          </Link>
          <span className="text-slate-600"> — offers, bookings, and profile with fixture rows.</span>
        </li>
        <li>
          <Link className="font-semibold text-blue-800 underline" href="/admin">
            Admin
          </Link>
          <span className="text-slate-600"> — dashboard, bookings, payments, customers, and workers.</span>
        </li>
      </ul>
    </main>
  );
}
