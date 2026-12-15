import { secretsEqual } from "@/lib/auth/secret-compare";

export function verifyCronSecret(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : header.trim();
  if (!bearer) return false;
  return secretsEqual(bearer, secret);
}
