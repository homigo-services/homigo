/**
 * Existing Google Form worker update: merge services, keep documents and status.
 * In-memory only. No form submit, import POST, or Supabase write.
 *
 * Usage:
 *   node --experimental-strip-types --import ./scripts/register-ts-resolve.mjs scripts/test-worker-import-existing-update.mjs
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { importOrUpdateGoogleFormWorker } from "../src/lib/workers/google-form-import.ts";
import {
  EXISTING_WORKER_UPDATE_UNAVAILABLE,
  buildExistingGoogleFormWorkerProfileUpdate,
  planMergedWorkerServices,
  updateExistingGoogleFormWorker,
} from "../src/lib/workers/google-form-existing-update.ts";
import { googleFormPayloadToImportInput } from "../src/lib/workers/import-fields.ts";
import { validateImportWorkerInput } from "../src/lib/workers/import-validation.ts";
import { findLiveWorkerByNormalizedMobile } from "../src/lib/workers/live-worker-lookup.ts";
import {
  indianMobileLookupValues,
  normalizeIndianMobile,
} from "../src/lib/workers/mobile-normalize.ts";

const tests = [];
let passCount = 0;

function log(name, ok, detail = "") {
  tests.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) passCount += 1;
}

const WORKER_ID = "e809cc2c-c07b-47b4-9754-0f4076b6c807";
const WORKER_CODE = "HW-6111MSIUGGIQ";
const AC_ID = "svc-ac";
const CARPENTER_ID = "svc-carpenter";
const PLUMBER_ID = "svc-plumber";
const ELECTRICIAN_ID = "svc-electrician";
const GEYSER_ID = "svc-geyser";

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function applyAtomicUpdate(args, state) {
  const worker = state.workers.find((row) => row.id === args.p_worker_id);
  if (!worker) {
    return { data: null, error: { message: "existing worker not found" } };
  }
  for (const serviceId of args.p_service_ids) {
    const existing = state.workerServices.find(
      (row) => row.worker_id === args.p_worker_id && row.service_id === serviceId,
    );
    if (!existing) {
      state.workerServices.push({
        worker_id: args.p_worker_id,
        service_id: serviceId,
        is_active: true,
        experience_years: args.p_new_service_experience,
      });
    } else {
      existing.is_active = true;
    }
  }
  worker["Full name"] = args.p_full_name;
  worker.gender = args.p_gender;
  worker.qualification = args.p_qualification;
  worker.preferred_timing = args.p_preferred_timing;
  worker.experience_years = args.p_experience_years;
  worker.area = args.p_area;
  worker.pincode = args.p_pincode;
  worker.address_line = args.p_address_line;
  if (args.p_alternate_mobile) {
    worker.alternatr_mobile = args.p_alternate_mobile;
  }
  return {
    data: state.workerServices.filter((row) => row.worker_id === args.p_worker_id)
      .length,
    error: null,
  };
}

function createMemorySupabase(seed, options = {}) {
  const state = {
    workers: clone(seed.workers ?? []),
    services: clone(seed.services ?? []),
    workerServices: clone(seed.workerServices ?? []),
    workerDocuments: clone(seed.workerDocuments ?? []),
    writes: [],
    rpcCalls: [],
  };
  let lock = Promise.resolve();

  function from(table) {
    const ctx = {
      table,
      filters: [],
      action: "select",
      payload: null,
      selected: null,
    };

    const api = {
      select(columns) {
        ctx.selected = columns;
        return api;
      },
      insert(payload) {
        ctx.action = "insert";
        ctx.payload = payload;
        return api;
      },
      update(payload) {
        ctx.action = "update";
        ctx.payload = payload;
        return api;
      },
      delete() {
        ctx.action = "delete";
        return api;
      },
      eq(column, value) {
        ctx.filters.push({ type: "eq", column, value });
        return api;
      },
      in(column, values) {
        ctx.filters.push({ type: "in", column, value: values });
        return api;
      },
      is(column, value) {
        ctx.filters.push({ type: "is", column, value });
        return api;
      },
      order() {
        return api;
      },
      maybeSingle() {
        return execute().then((result) => ({
          data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data,
          error: result.error,
        }));
      },
      single() {
        return execute().then((result) => ({
          data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data,
          error: result.error,
        }));
      },
      then(resolve, reject) {
        return execute().then(resolve, reject);
      },
    };

    function rowsForTable() {
      if (table === "workers") return state.workers;
      if (table === "services") return state.services;
      if (table === "worker_services") return state.workerServices;
      if (table === "worker_documents") return state.workerDocuments;
      return [];
    }

    function matches(row) {
      return ctx.filters.every((filter) => {
        if (filter.type === "eq") return row[filter.column] === filter.value;
        if (filter.type === "in") return filter.value.includes(row[filter.column]);
        if (filter.type === "is") return row[filter.column] === filter.value;
        return true;
      });
    }

    async function execute() {
      if (ctx.action === "select") {
        return { data: rowsForTable().filter(matches), error: null };
      }

      if (ctx.action === "insert") {
        if (options.failInsertUnique && table === "workers") {
          return {
            data: null,
            error: { message: "duplicate key value violates unique constraint idx_workers_live_normalized_mobile" },
          };
        }
        const rows = Array.isArray(ctx.payload) ? ctx.payload : [ctx.payload];
        const stored = rows.map((row, index) => ({
          id: row.id ?? `new-${table}-${state.writes.length}-${index}`,
          ...clone(row),
        }));
        state.writes.push({ table, action: "insert", rows: clone(stored) });
        if (table === "worker_documents") {
          state.workerDocuments.push(...clone(stored));
        } else if (table === "worker_services") {
          state.workerServices.push(...clone(stored));
        } else if (table === "workers") {
          state.workers.push(...clone(stored));
        }
        return { data: stored, error: null };
      }

      if (ctx.action === "update") {
        if (options.failWorkerUpdate && table === "workers") {
          return { data: null, error: { message: "profile update failed" } };
        }
        state.writes.push({
          table,
          action: "update",
          payload: clone(ctx.payload),
          filters: clone(ctx.filters),
        });
        for (const row of rowsForTable()) {
          if (matches(row)) Object.assign(row, ctx.payload);
        }
        return { data: null, error: null };
      }

      if (ctx.action === "delete") {
        state.writes.push({
          table,
          action: "delete",
          filters: clone(ctx.filters),
        });
        if (table === "worker_documents") {
          state.workerDocuments = state.workerDocuments.filter((row) => !matches(row));
        } else if (table === "worker_services") {
          state.workerServices = state.workerServices.filter((row) => !matches(row));
        }
        return { data: null, error: null };
      }

      return { data: null, error: { message: "unsupported" } };
    }

    return api;
  }

  async function rpc(name, args) {
    state.rpcCalls.push({ name, args: clone(args) });
    if (options.rpcUnavailable) {
      return {
        data: null,
        error: {
          message:
            "Could not find the function apply_existing_google_form_worker_update",
        },
      };
    }
    if (options.rpcFail) {
      return { data: null, error: { message: "atomic update failed" } };
    }
    const run = async () => {
      if (typeof options.rpc === "function") {
        return options.rpc(name, args, state);
      }
      state.writes.push({ table: "rpc", action: "atomic-update", args: clone(args) });
      if (options.rpcDelayMs) {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, options.rpcDelayMs));
      }
      return applyAtomicUpdate(args, state);
    };
    const pending = lock.then(run, run);
    lock = pending.then(
      () => undefined,
      () => undefined,
    );
    return pending;
  }

  return { from, rpc, state };
}

function seedExistingWorker() {
  return {
    workers: [
      {
        id: WORKER_ID,
        worker_code: WORKER_CODE,
        "Full name": "yogesh bhotkar",
        mobile_number: "9000006111",
        alternatr_mobile: "9000006222",
        gender: "Male",
        qualification: "AC Technician Certification",
        preferred_timing: "Full Day",
        experience_years: 20,
        area: "akola",
        pincode: "410107",
        address_line: "akola",
        status: "active",
        is_verified: true,
        is_available: true,
        deleted_at: null,
      },
    ],
    services: [
      { id: AC_ID, name: "AC Technician" },
      { id: CARPENTER_ID, name: "Carpenter" },
      { id: PLUMBER_ID, name: "Plumber" },
      { id: ELECTRICIAN_ID, name: "Electrician" },
    ],
    workerServices: [
      {
        worker_id: WORKER_ID,
        service_id: AC_ID,
        is_active: true,
        experience_years: 20,
      },
    ],
    workerDocuments: [
      { id: "doc-1", worker_id: WORKER_ID, document_type: "aadhaar", file_url: "https://example.test/aadhaar" },
      { id: "doc-2", worker_id: WORKER_ID, document_type: "address_proof", file_url: "https://example.test/address" },
      { id: "doc-3", worker_id: WORKER_ID, document_type: "photo", file_url: "https://example.test/photo" },
      { id: "doc-4", worker_id: WORKER_ID, document_type: "police_verification", file_url: "https://example.test/police" },
      { id: "doc-5", worker_id: WORKER_ID, document_type: "certificate", file_url: "https://example.test/certificate" },
    ],
  };
}

function formInput(overrides = {}) {
  return googleFormPayloadToImportInput({
    "Full Name\n": "shra yog bhotkar",
    "Mobile Number": "9000006111",
    Gender: "Male",
    "Service Type": "Carpenter",
    Qualification: "Diploma",
    "Experience Years": "2",
    Area: "palghar",
    Pincode: "401404",
    preferred_timing: "Full Day",
    "Full Address": "palghar, vada",
    "Address proof upload": "https://example.test/new-address-proof",
    ...overrides,
  });
}

function serviceNames(memory) {
  const byId = new Map(memory.state.services.map((service) => [service.id, service.name]));
  return memory.state.workerServices
    .filter((row) => row.worker_id === WORKER_ID)
    .map((row) => byId.get(row.service_id));
}

function identityUnchanged(worker) {
  return (
    worker.id === WORKER_ID &&
    worker.worker_code === WORKER_CODE &&
    worker.status === "active" &&
    worker.is_verified === true &&
    worker.is_available === true &&
    worker.deleted_at === null
  );
}

const memory = createMemorySupabase(seedExistingWorker());
const first = await updateExistingGoogleFormWorker(
  memory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
const namesAfterFirst = serviceNames(memory);
const acRow = memory.state.workerServices.find((row) => row.service_id === AC_ID);
const carpenterRow = memory.state.workerServices.find(
  (row) => row.service_id === CARPENTER_ID,
);
const worker = memory.state.workers[0];

log("existing-worker update succeeds", first.error === null);
log(
  "existing AC Technician is retained",
  namesAfterFirst.includes("AC Technician") && acRow?.is_active === true,
);
log(
  "Carpenter is added",
  namesAfterFirst.includes("Carpenter") && carpenterRow?.is_active === true,
);
log(
  "existing AC Technician experience is preserved",
  acRow?.experience_years === 20,
);
log(
  "new Carpenter uses the form experience years",
  carpenterRow?.experience_years === 2,
);
log(
  "existing five documents remain untouched",
  memory.state.workerDocuments.length === 5 &&
    memory.state.writes.every((write) => write.table !== "worker_documents") &&
    memory.state.workerDocuments.map((row) => row.document_type).join(",") ===
      "aadhaar,address_proof,photo,police_verification,certificate" &&
    memory.state.workerDocuments.find((row) => row.document_type === "address_proof")
      ?.file_url === "https://example.test/address",
);
log(
  "missing alternate mobile preserves the existing value",
  worker.alternatr_mobile === "9000006222",
);
log(
  "existing worker status flags remain unchanged",
  worker.status === "active" &&
    worker.is_verified === true &&
    worker.is_available === true,
);
log(
  "existing worker ID and worker code are retained",
  worker.id === WORKER_ID && worker.worker_code === WORKER_CODE,
);
log("profile name is updated", worker["Full name"] === "shra yog bhotkar");
log("existing worker pincode is saved as 401404", worker.pincode === "401404");
log("existing worker area is saved as palghar", worker.area === "palghar");
log(
  "existing worker address is saved as palghar, vada",
  worker.address_line === "palghar, vada",
);

const mappedForm = formInput();
const mappedValidation = validateImportWorkerInput(mappedForm);
log(
  "mapped form pincode 401404 is validated before persistence",
  mappedForm.pincode === "401404" && mappedValidation.ok === true,
);

const second = await updateExistingGoogleFormWorker(
  memory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
const carpenterRows = memory.state.workerServices.filter(
  (row) => row.service_id === CARPENTER_ID,
);
log("repeated processing succeeds", second.error === null);
log(
  "repeated processing does not create duplicate services",
  carpenterRows.length === 1 &&
    memory.state.workerServices.filter((row) => row.worker_id === WORKER_ID)
      .length === 2,
);
log(
  "repeated processing keeps Carpenter experience",
  carpenterRows[0]?.experience_years === 2,
);
log(
  "repeated processing keeps pincode 401404",
  memory.state.workers[0].pincode === "401404" &&
    memory.state.workers[0].area === "palghar" &&
    memory.state.workers[0].address_line === "palghar, vada",
);
log(
  "repeated processing still keeps one worker row",
  memory.state.workers.length === 1 &&
    memory.state.workers[0].id === WORKER_ID,
);

const blankAlternate = buildExistingGoogleFormWorkerProfileUpdate(
  formInput({ "Alternate Mobile": "   " }),
);
log(
  "blank alternate mobile is omitted from the profile update",
  !Object.prototype.hasOwnProperty.call(blankAlternate, "alternatr_mobile"),
);

const providedAlternate = buildExistingGoogleFormWorkerProfileUpdate(
  formInput({ "Alternate Mobile": "9000006333" }),
);
log(
  "a provided alternate mobile is included in the profile update",
  providedAlternate.alternatr_mobile === "9000006333",
);

const invalidPinMemory = createMemorySupabase(seedExistingWorker());
const invalidPin = await updateExistingGoogleFormWorker(
  invalidPinMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput({ Pincode: "40140" }),
);
log(
  "invalid pincode does not update the existing worker record",
  invalidPin.error === "Pincode must be exactly 6 digits." &&
    invalidPinMemory.state.workers[0].pincode === "410107" &&
    invalidPinMemory.state.workers[0].area === "akola" &&
    invalidPinMemory.state.writes.length === 0 &&
    invalidPinMemory.state.rpcCalls.length === 0,
);

const emptyAreaMemory = createMemorySupabase(seedExistingWorker());
const emptyArea = await updateExistingGoogleFormWorker(
  emptyAreaMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput({ Area: "" }),
);
log(
  "empty Area does not overwrite the existing worker profile",
  Boolean(emptyArea.error) &&
    emptyAreaMemory.state.workers[0].area === "akola" &&
    emptyAreaMemory.state.workers[0]["Full name"] === "yogesh bhotkar" &&
    emptyAreaMemory.state.writes.length === 0,
);

const failedMemory = createMemorySupabase({
  ...seedExistingWorker(),
  services: [{ id: AC_ID, name: "AC Technician" }],
});
const failed = await updateExistingGoogleFormWorker(
  failedMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
log(
  "failed service resolution does not partially update the profile",
  Boolean(failed.error) &&
    failedMemory.state.workers[0]["Full name"] === "yogesh bhotkar" &&
    failedMemory.state.workers[0].pincode === "410107" &&
    failedMemory.state.writes.length === 0 &&
    failedMemory.state.rpcCalls.length === 0,
);
log(
  "failed service resolution leaves existing services and documents unchanged",
  failedMemory.state.workerServices.length === 1 &&
    failedMemory.state.workerDocuments.length === 5,
);

const plan = planMergedWorkerServices({
  workerId: WORKER_ID,
  existingRows: [
    {
      worker_id: WORKER_ID,
      service_id: AC_ID,
      is_active: true,
      experience_years: 20,
    },
    {
      worker_id: WORKER_ID,
      service_id: PLUMBER_ID,
      is_active: false,
      experience_years: 4,
    },
  ],
  requestedServiceIds: [CARPENTER_ID],
  newServiceExperienceYears: 2,
});
log(
  "merge plan inserts Carpenter and reactivates only submitted services",
  plan.inserts.length === 1 &&
    plan.inserts[0].service_id === CARPENTER_ID &&
    plan.activateServiceIds.includes(CARPENTER_ID) &&
    !plan.activateServiceIds.includes(AC_ID) &&
    !plan.activateServiceIds.includes(PLUMBER_ID),
);

const preserveSeed = seedExistingWorker();
preserveSeed.workerServices.push(
  {
    worker_id: WORKER_ID,
    service_id: PLUMBER_ID,
    is_active: true,
    experience_years: 8,
  },
  {
    worker_id: WORKER_ID,
    service_id: ELECTRICIAN_ID,
    is_active: false,
    experience_years: 3,
  },
);
const preserveMemory = createMemorySupabase(preserveSeed);
const preserveUpdate = await updateExistingGoogleFormWorker(
  preserveMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
const plumberRow = preserveMemory.state.workerServices.find(
  (row) => row.service_id === PLUMBER_ID,
);
const electricianRow = preserveMemory.state.workerServices.find(
  (row) => row.service_id === ELECTRICIAN_ID,
);
log(
  "all existing service relationships are preserved, including inactive ones",
  preserveUpdate.error === null &&
    preserveMemory.state.workerServices.length === 4 &&
    plumberRow?.is_active === true &&
    plumberRow?.experience_years === 8 &&
    electricianRow?.is_active === false &&
    electricianRow?.experience_years === 3 &&
    serviceNames(preserveMemory).includes("AC Technician") &&
    serviceNames(preserveMemory).includes("Carpenter"),
);

const routeSource = readFileSync(
  resolve("src/app/api/workers/import/route.ts"),
  "utf8",
);
const adminRouteSource = readFileSync(
  resolve("src/app/api/workers/import/admin/route.ts"),
  "utf8",
);
const queriesSource = readFileSync(resolve("src/lib/workers/queries.ts"), "utf8");
const updateSource = readFileSync(
  resolve("src/lib/workers/google-form-existing-update.ts"),
  "utf8",
);
log(
  "Google Form update path does not call document sync or replace helpers",
  !routeSource.includes("syncWorkerDocuments") &&
    !routeSource.includes("syncWorkerServices") &&
    routeSource.includes("importOrUpdateGoogleFormWorker"),
);
log(
  "admin import and replace-style service sync stay unchanged",
  adminRouteSource.includes("importWorkerWithServices") &&
    queriesSource.includes("export async function syncWorkerServices") &&
    queriesSource.includes(".delete()"),
);
log(
  "new-worker insertion still rejects a duplicate mobile",
  queriesSource.includes('error: "Duplicate mobile number."') &&
    queriesSource.includes("indianMobileLookupValues"),
);
log(
  "Google Form existing-worker lookup uses normalized mobile values",
  routeSource.includes("importOrUpdateGoogleFormWorker") &&
    !routeSource.includes('.eq("mobile_number", input.mobile.trim())'),
);
log(
  "existing-worker writes use the atomic RPC and have no compensating fallback",
  updateSource.includes("apply_existing_google_form_worker_update") &&
    !updateSource.includes("applyCompensatedExistingWorkerUpdate") &&
    !updateSource.includes("KEEP_ACTIVE_SERVICE_NAMES"),
);

const numericAreaMemory = createMemorySupabase(seedExistingWorker());
const numericArea = await updateExistingGoogleFormWorker(
  numericAreaMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput({ Area: "4" }),
);
log(
  "numeric Area 4 does not overwrite the existing worker profile",
  numericArea.error === "Area must be a place name, not only numbers." &&
    numericAreaMemory.state.workers[0].area === "akola" &&
    numericAreaMemory.state.workers[0]["Full name"] === "yogesh bhotkar" &&
    numericAreaMemory.state.writes.length === 0,
);

const geyserMissingMemory = createMemorySupabase(seedExistingWorker());
const geyserMissing = await updateExistingGoogleFormWorker(
  geyserMissingMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput({ "Service Type": "Geyser Service & Repair" }),
);
log(
  "failed Geyser import does not change profile, services, or documents",
  Boolean(geyserMissing.error) &&
    geyserMissingMemory.state.workers[0]["Full name"] === "yogesh bhotkar" &&
    geyserMissingMemory.state.workers[0].area === "akola" &&
    geyserMissingMemory.state.workerServices.length === 1 &&
    geyserMissingMemory.state.workerDocuments.length === 5 &&
    geyserMissingMemory.state.writes.length === 0,
);

const geyserSeed = seedExistingWorker();
geyserSeed.services.push({ id: GEYSER_ID, name: "Geyser Service & Repair" });
const geyserMemory = createMemorySupabase(geyserSeed);
const geyserUpdate = await updateExistingGoogleFormWorker(
  geyserMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput({ "Service Type": "Geyser Service & Repair" }),
);
const geyserNames = serviceNames(geyserMemory);
log(
  "Geyser merges onto the existing worker without replacing AC Technician",
  geyserUpdate.error === null &&
    geyserNames.includes("AC Technician") &&
    geyserNames.includes("Geyser Service & Repair") &&
    !geyserNames.includes("Plumber") &&
    geyserMemory.state.workerServices.length === 2 &&
    geyserMemory.state.workers[0].id === WORKER_ID &&
    geyserMemory.state.workers[0].worker_code === WORKER_CODE,
);

const rpcFailMemory = createMemorySupabase(seedExistingWorker(), {
  rpcFail: true,
});
const rpcFail = await updateExistingGoogleFormWorker(
  rpcFailMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
log(
  "RPC failure writes nothing and keeps the existing worker unchanged",
  rpcFail.error === "atomic update failed" &&
    rpcFailMemory.state.workers[0]["Full name"] === "yogesh bhotkar" &&
    rpcFailMemory.state.workerServices.length === 1 &&
    rpcFailMemory.state.workerServices[0].service_id === AC_ID &&
    rpcFailMemory.state.workerDocuments.length === 5 &&
    rpcFailMemory.state.writes.length === 0,
);

const rpcMemory = createMemorySupabase(seedExistingWorker());
const rpcUpdate = await updateExistingGoogleFormWorker(
  rpcMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
log(
  "atomic RPC update keeps worker identity and merges Carpenter",
  rpcUpdate.error === null &&
    rpcMemory.state.rpcCalls.length === 1 &&
    identityUnchanged(rpcMemory.state.workers[0]) &&
    serviceNames(rpcMemory).includes("AC Technician") &&
    serviceNames(rpcMemory).includes("Carpenter") &&
    rpcMemory.state.workerDocuments.length === 5,
);

const unavailableMemory = createMemorySupabase(seedExistingWorker(), {
  rpcUnavailable: true,
});
const unavailable = await updateExistingGoogleFormWorker(
  unavailableMemory,
  { id: WORKER_ID, worker_code: WORKER_CODE },
  formInput(),
);
log(
  "RPC unavailable causes zero writes",
  unavailable.error === EXISTING_WORKER_UPDATE_UNAVAILABLE &&
    unavailableMemory.state.workers[0]["Full name"] === "yogesh bhotkar" &&
    unavailableMemory.state.workers[0].area === "akola" &&
    unavailableMemory.state.workerServices.length === 1 &&
    unavailableMemory.state.workerDocuments.length === 5 &&
    unavailableMemory.state.writes.length === 0,
);

const concurrentMemory = createMemorySupabase(seedExistingWorker(), {
  rpcDelayMs: 20,
});
const [concurrentA, concurrentB] = await Promise.all([
  updateExistingGoogleFormWorker(
    concurrentMemory,
    { id: WORKER_ID, worker_code: WORKER_CODE },
    formInput({ "Service Type": "Carpenter" }),
  ),
  updateExistingGoogleFormWorker(
    concurrentMemory,
    { id: WORKER_ID, worker_code: WORKER_CODE },
    formInput({ "Service Type": "Plumber" }),
  ),
]);
const concurrentNames = serviceNames(concurrentMemory);
log(
  "concurrent updates serialize and keep every submitted service",
  concurrentA.error === null &&
    concurrentB.error === null &&
    concurrentMemory.state.rpcCalls.length === 2 &&
    concurrentNames.includes("AC Technician") &&
    concurrentNames.includes("Carpenter") &&
    concurrentNames.includes("Plumber") &&
    concurrentMemory.state.workerServices.length === 3 &&
    identityUnchanged(concurrentMemory.state.workers[0]),
);

log(
  "Indian mobile numbers normalize across +91, 91, spaces, and separators",
  normalizeIndianMobile("+91 90000-06111") === "9000006111" &&
    normalizeIndianMobile("919000006111") === "9000006111" &&
    normalizeIndianMobile("9000006111") === "9000006111" &&
    indianMobileLookupValues("+91 9000006111").includes("9000006111"),
);

const lookupMemory = createMemorySupabase(seedExistingWorker());
const plus91Lookup = await findLiveWorkerByNormalizedMobile(
  lookupMemory,
  "+91 90000 06111",
);
log(
  "normalized lookup finds the existing live worker",
  plus91Lookup.error === null && plus91Lookup.worker?.id === WORKER_ID,
);

const formattedSeed = seedExistingWorker();
formattedSeed.workers[0].mobile_number = "+91 90000-06111";
const formattedLookupMemory = createMemorySupabase(formattedSeed);
const formattedLookup = await findLiveWorkerByNormalizedMobile(
  formattedLookupMemory,
  "9000006111",
);
log(
  "normalized lookup finds a live worker stored with +91, spaces, and separators",
  formattedLookup.error === null && formattedLookup.worker?.id === WORKER_ID,
);

const conflictSeed = seedExistingWorker();
const conflictMemory = createMemorySupabase(conflictSeed, {
  failInsertUnique: true,
});
conflictMemory.state.workers = [];
const conflictResult = await importOrUpdateGoogleFormWorker(
  conflictMemory,
  formInput({ "Mobile Number": "+91 9000006111" }),
);
log(
  "unique-constraint conflict re-reads the existing worker only after a live row exists",
  conflictResult.created === false && Boolean(conflictResult.error),
);

const retryMemory = createMemorySupabase(seedExistingWorker());
const originalFrom = retryMemory.from.bind(retryMemory);
let workerLookups = 0;
retryMemory.from = (table) => {
  if (table === "workers" && workerLookups === 0) {
    workerLookups += 1;
    return {
      select() {
        return this;
      },
      in() {
        return this;
      },
      is() {
        return Promise.resolve({ data: [], error: null });
      },
      insert() {
        return {
          select() {
            return this;
          },
          async single() {
            return {
              data: null,
              error: {
                message:
                  "duplicate key value violates unique constraint idx_workers_live_normalized_mobile",
              },
            };
          },
        };
      },
    };
  }
  return originalFrom(table);
};
const uniqueConflict = await importOrUpdateGoogleFormWorker(
  retryMemory,
  formInput({ "Mobile Number": "91 9000006111" }),
);
log(
  "unique-constraint conflict re-reads the existing worker and uses the update path",
  uniqueConflict.error === null &&
    uniqueConflict.created === false &&
    uniqueConflict.workerId === WORKER_ID &&
    retryMemory.state.workers.length === 1 &&
    retryMemory.state.workers[0].id === WORKER_ID &&
    retryMemory.state.rpcCalls.length === 1 &&
    serviceNames(retryMemory).includes("AC Technician") &&
    serviceNames(retryMemory).includes("Carpenter") &&
    retryMemory.state.workerDocuments.length === 5,
);

const migrationSource = readFileSync(
  resolve("supabase/migrations/033_geyser_service_and_existing_worker_atomic_update.sql"),
  "utf8",
);
log(
  "prepared migration adds Geyser idempotently and does not map it to Plumber",
  migrationSource.includes("Geyser Service & Repair") &&
    migrationSource.includes("WHERE NOT EXISTS") &&
    !migrationSource.includes("Plumber"),
);
log(
  "prepared migration keeps existing-worker writes atomic and document-safe",
  migrationSource.includes("apply_existing_google_form_worker_update") &&
    migrationSource.includes("FOR UPDATE") &&
    !migrationSource.includes("INSERT INTO public.worker_documents") &&
    !migrationSource.includes("UPDATE public.worker_documents") &&
    !migrationSource.includes("DELETE FROM public.worker_documents") &&
    !migrationSource.includes("SET is_verified") &&
    !migrationSource.includes("SET is_available") &&
    !migrationSource.includes("SET status"),
);
log(
  "prepared migration fails instead of skipping unique indexes when duplicates exist",
  migrationSource.includes("RAISE EXCEPTION") &&
    migrationSource.includes("Cannot create idx_workers_live_normalized_mobile") &&
    migrationSource.includes("Cannot create idx_worker_services_worker_service") &&
    !migrationSource.includes("RAISE NOTICE"),
);
log(
  "prepared migration unique-indexes normalized live mobiles",
  migrationSource.includes("idx_workers_live_normalized_mobile") &&
    migrationSource.includes("normalize_indian_mobile(mobile_number)") &&
    !migrationSource.includes(
      "ON public.workers (mobile_number)",
    ),
);
log(
  "prepared migration preserves every existing worker service",
  !migrationSource.includes("ac technician") &&
    !migrationSource.includes("carpenter") &&
    migrationSource.includes("AND ws.service_id = ANY (p_service_ids)"),
);

const menuSource = readFileSync(
  resolve("src/lib/whatsapp/service-catalog-map.ts"),
  "utf8",
);
const menuOptionsBlock = menuSource.slice(
  menuSource.indexOf("HOMIGO_WHATSAPP_MENU_OPTIONS"),
  menuSource.indexOf("] as const;"),
);
log(
  "WhatsApp customer booking menu includes Geyser Service & Repair",
  menuOptionsBlock.includes("Geyser Service & Repair") &&
    menuOptionsBlock.includes("AC Installation / Repair") &&
    !menuOptionsBlock.includes("Motor Technician"),
);

const failedCount = tests.filter((test) => !test.ok).length;
console.log(`${passCount}/${tests.length} passed`);
if (failedCount > 0) process.exit(1);
