"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/admin/finance", label: "Dashboard" },
  { href: "/admin/finance/transactions", label: "All transactions" },
  { href: "/admin/finance/settlements", label: "Cash settlements" },
  { href: "/admin/finance/payouts", label: "Online payouts" },
  { href: "/admin/finance/adjustments", label: "Refunds & adjustments" },
  { href: "/admin/finance/reports", label: "Reports" },
];

export function FinanceSubnav() {
  const pathname = usePathname();
  return (
    <nav className="flex flex-wrap gap-2">
      {LINKS.map((link) => {
        const active =
          link.href === "/admin/finance"
            ? pathname === "/admin/finance"
            : pathname.startsWith(link.href);
        return (
          <Link
            key={link.href}
            href={link.href}
            className={`rounded-full px-3 py-1 text-sm ${
              active ? "bg-homigo-primary text-white" : "border bg-white text-slate-700"
            }`}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
