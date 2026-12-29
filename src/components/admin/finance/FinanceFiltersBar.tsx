"use client";

type Option = { id: string; label: string };

export type FinanceFilterState = {
  range: string;
  from: string;
  to: string;
  payment_mode: string;
  worker_id: string;
  service_id: string;
  booking_status: string;
  payment_status: string;
  q: string;
};

export function emptyFinanceFilters(): FinanceFilterState {
  return {
    range: "all",
    from: "",
    to: "",
    payment_mode: "",
    worker_id: "",
    service_id: "",
    booking_status: "",
    payment_status: "",
    q: "",
  };
}

export function financeFilterQuery(filters: FinanceFilterState): string {
  const params = new URLSearchParams();
  if (filters.range) params.set("range", filters.range);
  if (filters.range === "custom") {
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
  }
  if (filters.payment_mode) params.set("payment_mode", filters.payment_mode);
  if (filters.worker_id) params.set("worker_id", filters.worker_id);
  if (filters.service_id) params.set("service_id", filters.service_id);
  if (filters.booking_status) params.set("booking_status", filters.booking_status);
  if (filters.payment_status) params.set("payment_status", filters.payment_status);
  if (filters.q) params.set("q", filters.q);
  return params.toString();
}

export function FinanceFiltersBar({
  filters,
  workers,
  services,
  showSearch = false,
  onChange,
}: {
  filters: FinanceFilterState;
  workers: Option[];
  services: Option[];
  showSearch?: boolean;
  onChange: (next: FinanceFilterState) => void;
}) {
  function set<K extends keyof FinanceFilterState>(key: K, value: FinanceFilterState[K]) {
    onChange({ ...filters, [key]: value });
  }

  return (
    <div className="grid gap-2 rounded-2xl border bg-white p-4 md:grid-cols-4">
      <select className="rounded-lg border px-2 py-1 text-sm" value={filters.range} onChange={(e) => set("range", e.target.value)}>
        <option value="all">All dates</option>
        <option value="today">Today</option>
        <option value="yesterday">Yesterday</option>
        <option value="last_7_days">Last 7 days</option>
        <option value="last_30_days">Last 30 days</option>
        <option value="custom">Custom range</option>
      </select>
      {filters.range === "custom" && (
        <>
          <input type="date" className="rounded-lg border px-2 py-1 text-sm" value={filters.from} onChange={(e) => set("from", e.target.value)} />
          <input type="date" className="rounded-lg border px-2 py-1 text-sm" value={filters.to} onChange={(e) => set("to", e.target.value)} />
        </>
      )}
      <select className="rounded-lg border px-2 py-1 text-sm" value={filters.payment_mode} onChange={(e) => set("payment_mode", e.target.value)}>
        <option value="">All payment methods</option>
        <option value="cash">Cash</option>
        <option value="upi">Online / UPI</option>
      </select>
      <select className="rounded-lg border px-2 py-1 text-sm" value={filters.worker_id} onChange={(e) => set("worker_id", e.target.value)}>
        <option value="">All workers</option>
        {workers.map((worker) => (
          <option key={worker.id} value={worker.id}>{worker.label}</option>
        ))}
      </select>
      <select className="rounded-lg border px-2 py-1 text-sm" value={filters.service_id} onChange={(e) => set("service_id", e.target.value)}>
        <option value="">All services</option>
        {services.map((service) => (
          <option key={service.id} value={service.id}>{service.label}</option>
        ))}
      </select>
      <select className="rounded-lg border px-2 py-1 text-sm" value={filters.booking_status} onChange={(e) => set("booking_status", e.target.value)}>
        <option value="">All booking statuses</option>
        <option value="completed">Completed</option>
        <option value="in_progress">In progress</option>
        <option value="cancelled">Cancelled</option>
      </select>
      <select className="rounded-lg border px-2 py-1 text-sm" value={filters.payment_status} onChange={(e) => set("payment_status", e.target.value)}>
        <option value="">All payment statuses</option>
        <option value="completed">Completed</option>
        <option value="paid">Paid</option>
        <option value="pending">Pending</option>
      </select>
      {showSearch && (
        <input
          className="rounded-lg border px-2 py-1 text-sm md:col-span-2"
          placeholder="Search booking, worker, customer, reference"
          value={filters.q}
          onChange={(e) => set("q", e.target.value)}
        />
      )}
    </div>
  );
}
