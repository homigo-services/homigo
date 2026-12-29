export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-homigo-primary">Settings</h1>
        <p className="mt-2 text-slate-500">
          The Palghar pilot is controlled by environment and code, not by this screen.
        </p>
      </div>

      <div className="rounded-2xl border bg-white p-6">
        <h2 className="text-lg font-semibold text-homigo-primary">Active pilot rules</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-sm text-slate-600">
          <li>Service area is PIN 401404 only.</li>
          <li>Customer messages go out on WhatsApp. SMS fallback is off.</li>
          <li>Cash remains the pilot fallback. The assigned worker confirms the collectable bill after completion OTP, or the ₹300 visit-only charge after the customer confirms no service work.</li>
          <li>Online payment is preferred when the cash-only pilot is turned off. UPI and Razorpay stay disabled until live payment is explicitly approved.</li>
          <li>Service commission is configured on the Finance screen. Daily settlement uses Asia/Kolkata.</li>
          <li>There is no customer booking OTP. The completion OTP is shared by the customer with the worker.</li>
        </ul>
        <p className="mt-4 text-sm text-slate-500">
          Saving, backup, and export buttons are not available here because they would not change production.
        </p>
      </div>
    </div>
  );
}
