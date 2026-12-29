import { notFound } from "next/navigation";
import { isNonProductionRuntime } from "@/lib/env/runtime";

/** True only during local development/test — never in production. */
export function isDevEnvironment(): boolean {
  return isNonProductionRuntime();
}

/** Call in dev-only pages/routes — returns 404 in production. */
export function assertDevEnvironment(): void {
  if (!isDevEnvironment()) {
    notFound();
  }
}

/** JSON 404 for dev-only API routes in production. */
export function devOnlyJsonResponse(): Response | null {
  if (!isDevEnvironment()) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  return null;
}

function isLocalHost(request: Request): boolean {
  const host = (request.headers.get("host") ?? "").split(":")[0]?.trim().toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

/**
 * Destructive dev routes stay closed on a public host.
 * Production is 404. A non-local host needs HOMIGO_DEV_RESET_TOKEN.
 */
export function devMutationAllowed(request: Request): Response | null {
  const blocked = devOnlyJsonResponse();
  if (blocked) return blocked;
  if (isLocalHost(request)) return null;
  const expected = process.env.HOMIGO_DEV_RESET_TOKEN?.trim();
  const provided = request.headers.get("x-homigo-dev-reset")?.trim();
  if (expected && provided && provided === expected) return null;
  return Response.json({ error: "Not found" }, { status: 404 });
}
