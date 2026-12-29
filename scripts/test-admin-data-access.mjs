/**
 * Static checks for admin data access and private document paths.
 * Does not connect to Supabase or send WhatsApp.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  signWorkerDocumentUrl,
  workerDocumentObjectPath,
} from "../src/lib/workers/document-upload-server.ts";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

const clientApi = await read("../src/lib/workers/client-api.ts");
assert.match(clientApi, /fetch\("\/api\/workers"/);
assert.match(clientApi, /fetch\(`\/api\/workers\/\$\{id\}`/);
assert.match(clientApi, /fetch\("\/api\/services"/);
assert.doesNotMatch(clientApi, /@\/lib\/supabase/);
assert.doesNotMatch(clientApi, /fetchWorkersWithRelations\(supabase\)/);

const workersPage = await read("../src/app/admin/workers/page.tsx");
const detailPage = await read("../src/app/admin/workers/[id]/page.tsx");
const reportsPage = await read("../src/app/admin/reports/page.tsx");
const rateCardsPage = await read("../src/app/admin/rate-cards/page.tsx");
const servicesEditor = await read("../src/components/admin/workers/WorkerServicesEditor.tsx");
const importModal = await read("../src/components/admin/workers/ImportWorkerModal.tsx");
for (const source of [workersPage, detailPage, reportsPage, rateCardsPage, servicesEditor, importModal]) {
  assert.doesNotMatch(source, /from "@\/lib\/supabase"/);
  assert.doesNotMatch(source, /fetchServiceCatalog\(supabase\)/);
  assert.doesNotMatch(source, /\.from\("workers"\)/);
  assert.doesNotMatch(source, /\.from\("worker_documents"\)/);
  assert.doesNotMatch(source, /\.from\("services"\)/);
  assert.doesNotMatch(source, /\.from\("booking"\)/);
  assert.doesNotMatch(source, /\.from\("customers"\)/);
  assert.doesNotMatch(source, /\.from\("service-request"\)/);
}

const listRoute = await read("../src/app/api/workers/route.ts");
const detailRoute = await read("../src/app/api/workers/[id]/route.ts");
const servicesRoute = await read("../src/app/api/services/route.ts");
const meRoute = await read("../src/app/api/worker/me/route.ts");
for (const source of [listRoute, detailRoute, servicesRoute]) {
  assert.match(source, /requireAdminApiAccess/);
  assert.match(source, /createSupabaseServerClient/);
}
assert.match(meRoute, /requireWorkerApiSession/);
assert.doesNotMatch(meRoute, /is_verified:\s*true|status:\s*"active"/);
assert.doesNotMatch(meRoute, /\.update\(/);

const migration = await read("../supabase/migrations/031_rls_private_business_tables.sql");
assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /DROP POLICY IF EXISTS "Allow all operations" ON public\.booking/);
assert.match(migration, /REVOKE ALL ON TABLE public\.booking FROM PUBLIC, anon, authenticated/);
assert.match(migration, /GRANT ALL ON TABLE public\.booking TO service_role/);
assert.match(migration, /SET public = false/);
assert.match(migration, /ALTER TABLE public\.worker_services ENABLE ROW LEVEL SECURITY/);
assert.match(migration, /DROP POLICY IF EXISTS "homigo_worker_services_select" ON public\.worker_services/);
assert.match(migration, /DROP POLICY IF EXISTS "homigo_worker_services_insert" ON public\.worker_services/);
assert.match(migration, /DROP POLICY IF EXISTS "homigo_worker_services_update" ON public\.worker_services/);
assert.match(migration, /DROP POLICY IF EXISTS "homigo_worker_services_delete" ON public\.worker_services/);
assert.match(migration, /REVOKE ALL ON TABLE public\.worker_services FROM PUBLIC, anon, authenticated/);
assert.match(migration, /GRANT ALL ON TABLE public\.worker_services TO service_role/);
assert.doesNotMatch(migration, /CREATE OR REPLACE FUNCTION|ALTER FUNCTION/);
assert.doesNotMatch(migration, /DELETE FROM/);
assert.doesNotMatch(migration, /TRUNCATE/);

assert.equal(
  workerDocumentObjectPath(
    "https://example.supabase.co/storage/v1/object/public/worker-documents/photo/file.jpg",
  ),
  "photo/file.jpg",
);
assert.equal(
  workerDocumentObjectPath(
    "https://example.supabase.co/storage/v1/object/sign/worker-documents/aadhaar/id.pdf?token=secret",
  ),
  "aadhaar/id.pdf",
);
assert.equal(workerDocumentObjectPath("https://cdn.example.com/file.jpg"), null);

const failingStorage = {
  storage: {
    from() {
      return {
        createSignedUrl: async () => ({ data: null, error: { message: "sign failed" } }),
      };
    },
  },
};
const publicObjectUrl =
  "https://example.supabase.co/storage/v1/object/public/worker-documents/photo/file.jpg";
const expiredSignedUrl =
  "https://example.supabase.co/storage/v1/object/sign/worker-documents/photo/file.jpg?token=expired";
const driveUrl = "https://drive.google.com/file/d/abc123/view";
assert.equal(await signWorkerDocumentUrl(failingStorage, publicObjectUrl), null);
assert.equal(await signWorkerDocumentUrl(failingStorage, expiredSignedUrl), null);
assert.equal(await signWorkerDocumentUrl(failingStorage, driveUrl), driveUrl);
const signingStorage = {
  storage: {
    from() {
      return {
        createSignedUrl: async () => ({
          data: { signedUrl: "https://example.supabase.co/storage/v1/object/sign/worker-documents/photo/file.jpg?token=fresh" },
          error: null,
        }),
      };
    },
  },
};
assert.equal(
  await signWorkerDocumentUrl(signingStorage, publicObjectUrl),
  "https://example.supabase.co/storage/v1/object/sign/worker-documents/photo/file.jpg?token=fresh",
);

console.log("PASS admin worker data goes through admin API routes");
console.log("PASS browser admin pages do not query private tables");
console.log("PASS worker profile route does not change verification");
console.log("PASS migration 031 locks anon access and private document files");
console.log("PASS public document URLs can be turned into a private object path");
