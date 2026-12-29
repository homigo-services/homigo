/**
 * Offline PGlite check for prepared migration 033.
 * Does not connect to hosted Supabase and does not apply the migration live.
 *
 * Usage:
 *   node scripts/test-worker-import-migration-033.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const migrationSql = readFileSync(
  resolve("supabase/migrations/033_geyser_service_and_existing_worker_atomic_update.sql"),
  "utf8",
);

async function createSchema(db) {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE TABLE public.services (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      service_name text NOT NULL,
      service_code text NOT NULL UNIQUE,
      customer_rate numeric NOT NULL DEFAULT 0,
      lead_charges numeric NOT NULL DEFAULT 30,
      commission_type text NOT NULL DEFAULT 'percentage',
      commission_value numeric NOT NULL DEFAULT 20,
      duration_minutes integer,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.workers (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      worker_code text,
      "Full name" text,
      mobile_number text,
      alternatr_mobile text,
      gender text,
      qualification text,
      preferred_timing text,
      experience_years integer,
      area text,
      pincode text,
      address_line text,
      status text,
      is_verified boolean,
      is_available boolean,
      deleted_at timestamptz,
      updated_at timestamptz
    );
    CREATE TABLE public.worker_services (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      worker_id uuid NOT NULL REFERENCES public.workers(id),
      service_id uuid NOT NULL REFERENCES public.services(id),
      is_active boolean,
      experience_years integer
    );
    CREATE TABLE public.worker_documents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      worker_id uuid NOT NULL REFERENCES public.workers(id),
      document_type text,
      file_url text
    );
  `);
}

async function seedCatalog(db) {
  await db.exec(`
    INSERT INTO public.services (
      id, service_name, service_code, customer_rate, lead_charges,
      commission_type, commission_value, duration_minutes, is_active
    ) VALUES
      ('f54fb909-cb93-48ba-8961-ed8aebde2fbf', 'Electrician', 'ELE', 111, 11, 'flat', 5, 45, true),
      ('df2bff68-d245-4773-a53a-1298abf74e3e', 'Plumber', 'PLM', 222, 12, 'percentage', 8, 50, true),
      ('4af5ea50-e30b-4f35-9d1e-19bea85fc334', 'AC Technician', 'ACT', 333, 13, 'flat', 9, 90, true),
      ('6f411cc8-beb8-4a26-a32a-6f3ef657adf0', 'House Cleaning', 'HOU', 444, 14, 'percentage', 10, 120, true),
      ('15464e37-c20d-4776-a114-28500fc6cc0f', 'Carpenter', 'CRP', 555, 15, 'flat', 11, 75, true),
      ('a2715b51-2edb-4d03-b1db-a3d017b6c97a', 'Motor Technician', 'MTR', 666, 16, 'percentage', 12, 60, true);
  `);
}

const duplicateDb = new PGlite();
await createSchema(duplicateDb);
await seedCatalog(duplicateDb);
await duplicateDb.exec(`
  INSERT INTO public.workers (id, worker_code, "Full name", mobile_number, deleted_at)
  VALUES
    ('11111111-1111-1111-1111-111111111111', 'HW-1', 'One', '9000000001', null),
    ('22222222-2222-2222-2222-222222222222', 'HW-2', 'Two', '9000000001', null);
`);
let duplicateError = "";
try {
  await duplicateDb.exec(migrationSql);
} catch (error) {
  duplicateError = error instanceof Error ? error.message : String(error);
}
const duplicateIndex = await duplicateDb.query(`
  SELECT indexname FROM pg_indexes
  WHERE indexname = 'idx_workers_live_normalized_mobile'
`);
const geyserAfterDuplicate = await duplicateDb.query(`
  SELECT service_name, service_code FROM public.services
  WHERE lower(service_name) = lower('Geyser Service & Repair')
`);
log(
  "duplicate live mobiles fail the unique-index precondition",
  duplicateError.includes("Cannot create idx_workers_live_normalized_mobile") &&
    duplicateIndex.rows.length === 0,
);
log(
  "failed unique-index precondition does not add Geyser",
  geyserAfterDuplicate.rows.length === 0,
);

const normalizedDupDb = new PGlite();
await createSchema(normalizedDupDb);
await seedCatalog(normalizedDupDb);
await normalizedDupDb.exec(`
  INSERT INTO public.workers (id, worker_code, "Full name", mobile_number, deleted_at)
  VALUES
    ('11111111-1111-1111-1111-111111111111', 'HW-1', 'One', '9000000001', null),
    ('22222222-2222-2222-2222-222222222222', 'HW-2', 'Two', '+91 90000-00001', null);
`);
let normalizedDupError = "";
try {
  await normalizedDupDb.exec(migrationSql);
} catch (error) {
  normalizedDupError = error instanceof Error ? error.message : String(error);
}
const normalizedDupIndex = await normalizedDupDb.query(`
  SELECT indexname FROM pg_indexes
  WHERE indexname = 'idx_workers_live_normalized_mobile'
`);
log(
  "normalized +91 and separator duplicates fail the unique-index precondition",
  normalizedDupError.includes("Cannot create idx_workers_live_normalized_mobile") &&
    normalizedDupIndex.rows.length === 0,
);

const pairDb = new PGlite();
await createSchema(pairDb);
await seedCatalog(pairDb);
await pairDb.exec(`
  INSERT INTO public.workers (id, worker_code, "Full name", mobile_number, deleted_at)
  VALUES ('11111111-1111-1111-1111-111111111111', 'HW-1', 'One', '9000000001', null);
  INSERT INTO public.worker_services (worker_id, service_id, is_active, experience_years)
  VALUES
    ('11111111-1111-1111-1111-111111111111', '4af5ea50-e30b-4f35-9d1e-19bea85fc334', true, 2),
    ('11111111-1111-1111-1111-111111111111', '4af5ea50-e30b-4f35-9d1e-19bea85fc334', true, 2);
`);
let pairError = "";
try {
  await pairDb.exec(migrationSql);
} catch (error) {
  pairError = error instanceof Error ? error.message : String(error);
}
log(
  "duplicate worker/service pairs fail the unique-index precondition",
  pairError.includes("Cannot create idx_worker_services_worker_service"),
);

const db = new PGlite();
await createSchema(db);
await seedCatalog(db);
await db.exec(`
  INSERT INTO public.workers (
    id, worker_code, "Full name", mobile_number, alternatr_mobile, gender,
    qualification, preferred_timing, experience_years, area, pincode,
    address_line, status, is_verified, is_available, deleted_at
  ) VALUES (
    'e809cc2c-c07b-47b4-9754-0f4076b6c807',
    'HW-6111MSIUGGIQ',
    'yogesh bhotkar',
    '9000006111',
    '9000006222',
    'Male',
    'AC Technician Certification',
    'Full Day',
    20,
    'akola',
    '410107',
    'akola',
    'active',
    true,
    true,
    null
  );
  INSERT INTO public.worker_services (worker_id, service_id, is_active, experience_years)
  VALUES
    ('e809cc2c-c07b-47b4-9754-0f4076b6c807', '4af5ea50-e30b-4f35-9d1e-19bea85fc334', true, 20),
    ('e809cc2c-c07b-47b4-9754-0f4076b6c807', 'df2bff68-d245-4773-a53a-1298abf74e3e', false, 8);
  INSERT INTO public.worker_documents (worker_id, document_type, file_url)
  VALUES
    ('e809cc2c-c07b-47b4-9754-0f4076b6c807', 'aadhaar', 'https://example.test/aadhaar');
`);

await db.exec(migrationSql);
await db.exec(migrationSql);

const indexDef = await db.query(`
  SELECT indexdef FROM pg_indexes
  WHERE indexname = 'idx_workers_live_normalized_mobile'
`);
log(
  "unique index is defined on the normalized Indian mobile expression",
  String(indexDef.rows[0]?.indexdef ?? "").includes(
    "normalize_indian_mobile(mobile_number)",
  ) &&
    String(indexDef.rows[0]?.indexdef ?? "").includes("deleted_at IS NULL"),
);

const variantInserts = [
  "919000006111",
  "+91 90000-06111",
  "90000 06111",
  "09000006111",
];
let variantConflicts = 0;
for (const mobile of variantInserts) {
  try {
    await db.query(
      `INSERT INTO public.workers (worker_code, "Full name", mobile_number, deleted_at)
       VALUES ('HW-DUP', 'Dup', $1, null)`,
      [mobile],
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes("idx_workers_live_normalized_mobile") ||
      message.toLowerCase().includes("duplicate")
    ) {
      variantConflicts += 1;
    }
  }
}
log(
  "normalized unique index rejects +91, 91, spaces, separators, and leading 0",
  variantConflicts === variantInserts.length,
);

await db.query(
  `INSERT INTO public.workers (worker_code, "Full name", mobile_number, deleted_at)
   VALUES ('HW-DEL', 'Deleted', '+91 90000-06111', now())`,
);
const liveCount = await db.query(`
  SELECT count(*)::int AS n FROM public.workers
  WHERE deleted_at IS NULL
    AND public.normalize_indian_mobile(mobile_number) = '9000006111'
`);
log(
  "a deleted worker may keep the same normalized mobile as one live worker",
  liveCount.rows[0].n === 1,
);

const catalog = await db.query(`
  SELECT id, service_name, service_code, customer_rate, lead_charges,
         commission_type, commission_value, duration_minutes, is_active
  FROM public.services
  ORDER BY service_name
`);
const geyserRows = catalog.rows.filter(
  (row) => row.service_name === "Geyser Service & Repair",
);
const originalRows = catalog.rows.filter(
  (row) => row.service_name !== "Geyser Service & Repair",
);
const originalIds = originalRows
  .map((row) => `${row.id}:${row.service_name}:${row.service_code}`)
  .sort()
  .join("|");
const expectedOriginalSettings = {
  "AC Technician": "333:13:flat:9:90",
  Carpenter: "555:15:flat:11:75",
  Electrician: "111:11:flat:5:45",
  "House Cleaning": "444:14:percentage:10:120",
  "Motor Technician": "666:16:percentage:12:60",
  Plumber: "222:12:percentage:8:50",
};
log(
  "migration 033 adds Geyser once and keeps the six existing service IDs",
  geyserRows.length === 1 &&
    originalIds ===
      [
        "4af5ea50-e30b-4f35-9d1e-19bea85fc334:AC Technician:ACT",
        "15464e37-c20d-4776-a114-28500fc6cc0f:Carpenter:CRP",
        "f54fb909-cb93-48ba-8961-ed8aebde2fbf:Electrician:ELE",
        "6f411cc8-beb8-4a26-a32a-6f3ef657adf0:House Cleaning:HOU",
        "a2715b51-2edb-4d03-b1db-a3d017b6c97a:Motor Technician:MTR",
        "df2bff68-d245-4773-a53a-1298abf74e3e:Plumber:PLM",
      ]
        .sort()
        .join("|") &&
    originalRows.every((row) => {
      const settings = `${Number(row.customer_rate)}:${Number(row.lead_charges)}:${row.commission_type}:${Number(row.commission_value)}:${Number(row.duration_minutes)}`;
      return (
        settings === expectedOriginalSettings[row.service_name] &&
        row.is_active === true
      );
    }),
);
log(
  "Geyser insert includes every mandatory catalog field",
  geyserRows[0]?.service_code === "GEY" &&
    geyserRows[0]?.service_name === "Geyser Service & Repair" &&
    Number(geyserRows[0]?.customer_rate) === 0 &&
    Number(geyserRows[0]?.lead_charges) === 30 &&
    geyserRows[0]?.commission_type === "percentage" &&
    Number(geyserRows[0]?.commission_value) === 20 &&
    geyserRows[0]?.is_active === true,
);
log(
  "Geyser uses explicit catalog defaults and does not copy another service",
  Number(geyserRows[0]?.customer_rate) === 0 &&
    Number(geyserRows[0]?.lead_charges) === 30 &&
    geyserRows[0]?.commission_type === "percentage" &&
    Number(geyserRows[0]?.commission_value) === 20 &&
    geyserRows[0]?.duration_minutes == null &&
    originalRows.every(
      (row) =>
        Number(row.customer_rate) !== 0 &&
        Number(row.duration_minutes) !== 0,
    ),
);
log(
  "prepared migration Geyser insert writes service_code and required catalog fields",
  migrationSql.includes("service_code") &&
    migrationSql.includes("'GEY'") &&
    migrationSql.includes("Geyser Service & Repair") &&
    migrationSql.includes("WHERE NOT EXISTS") &&
    migrationSql.includes("customer_rate") &&
    migrationSql.includes("lead_charges") &&
    migrationSql.includes("commission_type") &&
    migrationSql.includes("commission_value") &&
    !migrationSql.includes("template_id") &&
    !migrationSql.includes("INSERT INTO public.services (%1$I)"),
);

const nameOnlyDb = new PGlite();
await createSchema(nameOnlyDb);
await seedCatalog(nameOnlyDb);
let nameOnlyError = "";
try {
  await nameOnlyDb.exec(`
    INSERT INTO public.services (service_name)
    VALUES ('Geyser Service & Repair')
  `);
} catch (error) {
  nameOnlyError = error instanceof Error ? error.message : String(error);
}
log(
  "name-only Geyser insert fails when service_code is required",
  nameOnlyError.toLowerCase().includes("service_code") &&
    nameOnlyError.toLowerCase().includes("not-null"),
);

const conventionDb = new PGlite();
await createSchema(conventionDb);
await seedCatalog(conventionDb);
await conventionDb.exec(`
  UPDATE public.services SET service_code = 'ELECTRIC' WHERE service_name = 'Electrician'
`);
let conventionError = "";
try {
  await conventionDb.exec(migrationSql);
} catch (error) {
  conventionError = error instanceof Error ? error.message : String(error);
}
const geyserAfterConvention = await conventionDb.query(`
  SELECT service_name FROM public.services
  WHERE lower(service_name) = lower('Geyser Service & Repair')
`);
log(
  "migration refuses Geyser insert when existing service_code values are not 3-letter uppercase",
  conventionError.includes("3-letter uppercase catalog convention") &&
    geyserAfterConvention.rows.length === 0,
);

const requiredUnknownDb = new PGlite();
await createSchema(requiredUnknownDb);
await seedCatalog(requiredUnknownDb);
await requiredUnknownDb.exec(`
  ALTER TABLE public.services
    ADD COLUMN billing_code text NOT NULL DEFAULT 'tmp';
  UPDATE public.services SET billing_code = 'LIVE';
  ALTER TABLE public.services ALTER COLUMN billing_code DROP DEFAULT;
`);
let requiredUnknownError = "";
try {
  await requiredUnknownDb.exec(migrationSql);
} catch (error) {
  requiredUnknownError = error instanceof Error ? error.message : String(error);
}
const geyserAfterUnknown = await requiredUnknownDb.query(`
  SELECT service_name FROM public.services
  WHERE lower(service_name) = lower('Geyser Service & Repair')
`);
const originalBilling = await requiredUnknownDb.query(`
  SELECT billing_code FROM public.services
  WHERE service_name = 'Electrician'
`);
log(
  "Geyser insert fails closed when a required catalog column has no safe explicit default",
  requiredUnknownError.includes("no safe explicit default for required column billing_code") &&
    geyserAfterUnknown.rows.length === 0 &&
    originalBilling.rows[0]?.billing_code === "LIVE",
);

const wrongMobileIndexDb = new PGlite();
await createSchema(wrongMobileIndexDb);
await seedCatalog(wrongMobileIndexDb);
await wrongMobileIndexDb.exec(`
  INSERT INTO public.workers (id, worker_code, "Full name", mobile_number, deleted_at)
  VALUES ('11111111-1111-1111-1111-111111111111', 'HW-1', 'One', '9000000001', null);
  CREATE UNIQUE INDEX idx_workers_live_normalized_mobile
    ON public.workers (mobile_number);
`);
let wrongMobileIndexError = "";
try {
  await wrongMobileIndexDb.exec(migrationSql);
} catch (error) {
  wrongMobileIndexError = error instanceof Error ? error.message : String(error);
}
log(
  "migration fails when the normalized mobile index exists with the wrong definition",
  wrongMobileIndexError.includes(
    "idx_workers_live_normalized_mobile exists with an incorrect definition",
  ),
);

const wrongPairIndexDb = new PGlite();
await createSchema(wrongPairIndexDb);
await seedCatalog(wrongPairIndexDb);
await wrongPairIndexDb.exec(`
  INSERT INTO public.workers (id, worker_code, "Full name", mobile_number, deleted_at)
  VALUES ('11111111-1111-1111-1111-111111111111', 'HW-1', 'One', '9000000001', null);
  CREATE UNIQUE INDEX idx_worker_services_worker_service
    ON public.worker_services (worker_id);
`);
let wrongPairIndexError = "";
try {
  await wrongPairIndexDb.exec(migrationSql);
} catch (error) {
  wrongPairIndexError = error instanceof Error ? error.message : String(error);
}
log(
  "migration fails when the worker_services index exists with the wrong definition",
  wrongPairIndexError.includes(
    "idx_worker_services_worker_service exists with an incorrect definition",
  ),
);

const geyserId = geyserRows[0].id;
const rpc = await db.query(
  `
  SELECT public.apply_existing_google_form_worker_update(
    'e809cc2c-c07b-47b4-9754-0f4076b6c807',
    'shra yog bhotkar',
    'Male',
    'Diploma',
    'Full Day',
    2,
    'palghar',
    '401404',
    'palghar, vada',
    null,
    ARRAY[$1::uuid, $2::uuid],
    2
  ) AS service_count
`,
  [geyserId, "15464e37-c20d-4776-a114-28500fc6cc0f"],
);

const worker = await db.query(`
  SELECT id, worker_code, "Full name", area, pincode, address_line, status,
         is_verified, is_available, deleted_at, alternatr_mobile
  FROM public.workers
  WHERE id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
`);
const services = await db.query(`
  SELECT s.service_name, ws.is_active, ws.experience_years
  FROM public.worker_services ws
  JOIN public.services s ON s.id = ws.service_id
  WHERE ws.worker_id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
  ORDER BY s.service_name
`);
const documents = await db.query(`
  SELECT document_type, file_url FROM public.worker_documents
  WHERE worker_id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
`);
const names = services.rows.map((row) => row.service_name);
const plumber = services.rows.find((row) => row.service_name === "Plumber");
const ac = services.rows.find((row) => row.service_name === "AC Technician");

const preservedProfile = await db.query(`
  SELECT gender, qualification, preferred_timing, experience_years
  FROM public.workers
  WHERE id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
`);
await db.query(
  `
  SELECT public.apply_existing_google_form_worker_update(
    'e809cc2c-c07b-47b4-9754-0f4076b6c807',
    'shra yog bhotkar',
    null,
    '   ',
    '',
    null,
    'palghar',
    '401404',
    'palghar, vada',
    null,
    ARRAY[$1::uuid],
    2
  )
`,
  [geyserId],
);
const afterEmptyOptional = await db.query(`
  SELECT gender, qualification, preferred_timing, experience_years, "Full name"
  FROM public.workers
  WHERE id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
`);
log(
  "RPC preserves optional profile fields when incoming values are null or empty",
  preservedProfile.rows[0].gender === "Male" &&
    preservedProfile.rows[0].qualification === "Diploma" &&
    preservedProfile.rows[0].preferred_timing === "Full Day" &&
    Number(preservedProfile.rows[0].experience_years) === 2 &&
    afterEmptyOptional.rows[0].gender === "Male" &&
    afterEmptyOptional.rows[0].qualification === "Diploma" &&
    afterEmptyOptional.rows[0].preferred_timing === "Full Day" &&
    Number(afterEmptyOptional.rows[0].experience_years) === 2 &&
    afterEmptyOptional.rows[0]["Full name"] === "shra yog bhotkar",
);

log(
  "RPC success preserves identity, documents, and every existing service",
  Number(rpc.rows[0].service_count) === 4 &&
    worker.rows[0].id === "e809cc2c-c07b-47b4-9754-0f4076b6c807" &&
    worker.rows[0].worker_code === "HW-6111MSIUGGIQ" &&
    worker.rows[0].status === "active" &&
    worker.rows[0].is_verified === true &&
    worker.rows[0].is_available === true &&
    worker.rows[0].deleted_at === null &&
    worker.rows[0].alternatr_mobile === "9000006222" &&
    worker.rows[0]["Full name"] === "shra yog bhotkar" &&
    names.includes("AC Technician") &&
    names.includes("Plumber") &&
    names.includes("Carpenter") &&
    names.includes("Geyser Service & Repair") &&
    plumber?.is_active === false &&
    plumber?.experience_years === 8 &&
    ac?.experience_years === 20 &&
    documents.rows.length === 1 &&
    documents.rows[0].file_url === "https://example.test/aadhaar",
);

let numericAreaError = "";
try {
  await db.query(
    `
    SELECT public.apply_existing_google_form_worker_update(
      'e809cc2c-c07b-47b4-9754-0f4076b6c807',
      'changed name',
      'Male',
      'Diploma',
      'Full Day',
      2,
      '4',
      '401404',
      'palghar, vada',
      null,
      ARRAY[$1::uuid],
      2
    )
  `,
    [geyserId],
  );
} catch (error) {
  numericAreaError = error instanceof Error ? error.message : String(error);
}
const afterInvalid = await db.query(`
  SELECT "Full name", area FROM public.workers
  WHERE id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
`);
log(
  "RPC rejects numeric Area and leaves the profile unchanged",
  numericAreaError.includes("area must be a place name") &&
    afterInvalid.rows[0]["Full name"] === "shra yog bhotkar" &&
    afterInvalid.rows[0].area === "palghar",
);

let unknownServiceError = "";
try {
  await db.query(`
    SELECT public.apply_existing_google_form_worker_update(
      'e809cc2c-c07b-47b4-9754-0f4076b6c807',
      'changed name',
      'Male',
      'Diploma',
      'Full Day',
      2,
      'palghar',
      '401404',
      'palghar, vada',
      null,
      ARRAY['99999999-9999-9999-9999-999999999999'::uuid],
      2
    )
  `);
} catch (error) {
  unknownServiceError = error instanceof Error ? error.message : String(error);
}
const afterUnknown = await db.query(`
  SELECT "Full name" FROM public.workers
  WHERE id = 'e809cc2c-c07b-47b4-9754-0f4076b6c807'
`);
log(
  "RPC unknown service fails without writing the profile",
  unknownServiceError.includes("unknown service") &&
    afterUnknown.rows[0]["Full name"] === "shra yog bhotkar",
);

const grants = await db.query(`
  SELECT grantee, privilege_type
  FROM information_schema.routine_privileges
  WHERE routine_name = 'apply_existing_google_form_worker_update'
`);
const grantees = grants.rows.map((row) => String(row.grantee).toLowerCase());
log(
  "RPC execute is granted to service_role only",
  grantees.includes("service_role") &&
    !grantees.includes("anon") &&
    !grantees.includes("authenticated") &&
    !grantees.includes("public"),
);

const helperPrivs = await db.query(`
  SELECT
    has_function_privilege('service_role', 'public.normalize_indian_mobile(text)', 'EXECUTE') AS service_role,
    has_function_privilege('anon', 'public.normalize_indian_mobile(text)', 'EXECUTE') AS anon,
    has_function_privilege('authenticated', 'public.normalize_indian_mobile(text)', 'EXECUTE') AS authenticated
`);
const helperGrants = await db.query(`
  SELECT grantee, privilege_type
  FROM information_schema.routine_privileges
  WHERE routine_name = 'normalize_indian_mobile'
`);
const helperGrantees = helperGrants.rows.map((row) =>
  String(row.grantee).toLowerCase(),
);
log(
  "normalize helper EXECUTE is granted to service_role only",
  helperPrivs.rows[0].service_role === true &&
    helperPrivs.rows[0].anon === false &&
    helperPrivs.rows[0].authenticated === false &&
    helperGrantees.includes("service_role") &&
    !helperGrantees.includes("anon") &&
    !helperGrantees.includes("authenticated") &&
    !helperGrantees.includes("public"),
);

await db.exec(`
  GRANT SELECT, INSERT, UPDATE ON public.workers TO service_role;
  GRANT SELECT ON public.services TO service_role;
`);
await db.exec("SET ROLE service_role");
let serviceRoleInsertError = "";
try {
  await db.query(
    `INSERT INTO public.workers (worker_code, "Full name", mobile_number, deleted_at)
     VALUES ('HW-SR', 'Service Role', '9000007001', null)`,
  );
} catch (error) {
  serviceRoleInsertError = error instanceof Error ? error.message : String(error);
}
let serviceRoleDupError = "";
try {
  await db.query(
    `INSERT INTO public.workers (worker_code, "Full name", mobile_number, deleted_at)
     VALUES ('HW-SR2', 'Service Role Dup', '+91 90000-06111', null)`,
  );
} catch (error) {
  serviceRoleDupError = error instanceof Error ? error.message : String(error);
}
await db.exec("RESET ROLE");
log(
  "service_role can insert through the normalized unique mobile index",
  serviceRoleInsertError === "" &&
    (serviceRoleDupError.includes("idx_workers_live_normalized_mobile") ||
      serviceRoleDupError.toLowerCase().includes("duplicate")),
);

const failedCount = tests.filter((test) => !test.ok).length;
console.log(`${passCount}/${tests.length} passed`);
if (failedCount > 0) process.exit(1);
