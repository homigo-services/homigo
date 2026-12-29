"use client";

import { isUiFixtureClient } from "@/lib/dev/ui-fixture";

export function FixtureBanner() {
  if (!isUiFixtureClient()) return null;
  return (
    <div className="bg-amber-200 px-4 py-2 text-center text-sm font-semibold text-amber-950">
      Local fixture mode. These rows are samples for UI testing, not live bookings or payments.
      Providers stay mocked. Nothing is saved.
    </div>
  );
}
