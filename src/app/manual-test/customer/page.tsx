import Link from "next/link";

const steps = [
  "Customer messages Homigo on WhatsApp. This page does not send that message.",
  "Language, then service: AC Technician, Electrician, Plumber, Carpenter, or Motor Technician.",
  "Address in Palghar with PIN 401404 only. Other PINs are out of service.",
  "Date and time slot, then the rate card. Cash is the current fallback. Online payment stays off until it is approved.",
  "There is no customer booking OTP. A worker offer is sent on WhatsApp and in the worker app.",
  "After the visit, the worker requests a completion OTP. The customer reads it from WhatsApp and tells the worker.",
  "The worker confirms cash for the collectable bill, or requests a visit-only charge if no service work was done.",
];

export default function CustomerScriptPage() {
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-10">
      <p className="text-sm font-semibold text-amber-900">LOCAL FIXTURE — not a live chat</p>
      <h1 className="text-2xl font-bold">Customer flow</h1>
      <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <p className="text-sm">
        <Link className="text-blue-800 underline" href="/manual-test">
          Back to role switch
        </Link>
      </p>
    </main>
  );
}
