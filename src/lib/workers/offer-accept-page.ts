function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Confirm page only. GET must not accept the offer. */
export function offerAcceptConfirmHtml(token: string): string {
  const action = escapeHtml(`/api/workers/offers/${encodeURIComponent(token)}`);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Confirm offer</title></head><body style="font-family:system-ui;max-width:32rem;margin:2rem auto;padding:1rem"><h1>Confirm this job</h1><p>Opening this link does not accept the offer. Confirm only if you want this booking.</p><form method="post" action="${action}"><button type="submit">Accept job</button></form></body></html>`;
}
