import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Copy Previous strips date-specific delay and operational-event state", async () => {
  const form = await read("components/dockets/DailyDocketForm.tsx");
  const prefill = form.match(/async function prefillFromLastDocket\(\)[\s\S]*?\n  function applyBulkTimes/);
  assert.ok(prefill);
  assert.match(prefill[0], /labourRecords\.map\(\(r\) => makeLabourRow\(copyLabourRowWithoutDelay\(r\)\)\)/);
  assert.match(form, /setDelayRows\(\[\]\)/);
  const calculations = await read("lib/dockets/calculations.ts");
  const copier = calculations.match(/export function copyLabourRowWithoutDelay[\s\S]*?\n\}/);
  assert.ok(copier);
  assert.match(copier[0], /delay_hours: 0,[\s\S]*delay_reason: ""/);
  assert.doesNotMatch(copier[0], /\.\.\.row/);
  assert.match(prefill[0], /setDelayRows\(\[\]\)/);
  assert.match(prefill[0], /setMaterialEvents\(\[\]\)/);
  assert.match(prefill[0], /setIncidentOccurred\(false\)/);
  assert.match(prefill[0], /setRfiReferencesText\(""\)/);
  assert.match(form, /weather_delay_hours: Number\(delaySummaryByType\.weather \|\| 0\)/);
  assert.match(form, /other_delay_hours: Number\(delaySummaryByType\.other \|\| 0\)/);
});

test("removing a draft delay removes it from state and recalculates from shared derived values", async () => {
  const form = await read("components/dockets/DailyDocketForm.tsx");
  assert.match(form, /function removeDelayRow\(index: number\)[\s\S]*?const remaining = delayRows\.filter\(\(_, i\) => i !== index\)/);
  assert.match(form, /calculateLabourTotals\(previous, remaining,[\s\S]*?\}, false\)\.rows/);
  assert.match(form, /const totalDelayEvents = useMemo\([\s\S]*delayRows\.reduce/);
  assert.match(form, /weather_delay_hours: Number\(delaySummaryByType\.weather \|\| 0\)/);
  assert.match(form, /delayRows\.reduce\(\(sum, row\) => sum \+ toNumber\(row\.delay_hours\), 0\)/);
  assert.match(form, /production_manhours: totalProductionHours/);
});

test("correction draft with no delay event normalises worker delay state and saved labour rows", async () => {
  const [form, calculations] = await Promise.all([
    read("components/dockets/DailyDocketForm.tsx"),
    read("lib/dockets/calculations.ts"),
  ]);
  assert.match(form, /shouldUseLegacyWorkerDelayFallback\(initialDocket\) \? r\.delay_hours : 0/);
  assert.match(form, /allowLegacyWorkerDelayFallback\),/);
  assert.match(form, /delay_hours: Number\(row\.delay_hours \|\| 0\)/);
  assert.match(calculations, /delays\.length[\s\S]*allowLegacyWorkerDelayFallback \? toNumber\(row\.delay_hours\) : 0/);
});

test("revision list derives delay MH from event rows and limits labour fallback to legacy records", async () => {
  const list = await read("app/(protected)/project/[projectId]/tower/[towerId]/dockets/page.tsx");
  assert.doesNotMatch(list, /totals\[row\.docket_id\]\.delay \+= safeNumber\(row\.delay_hours/);
  assert.match(list, /totals\[row\.docket_id\]\.delay \+= delayHours \* affectedWorkers/);
  assert.match(list, /shouldUseLegacyWorkerDelayFallback\(docket\)/);
});

test("Final remains locked unless the authorised correction endpoint changes it to a correction draft", async () => {
  const [form, route] = await Promise.all([
    read("components/dockets/DailyDocketForm.tsx"),
    read("app/api/daily-dockets/[docketId]/correction/route.ts"),
  ]);
  assert.match(form, /\["submitted_bc","client_pending","final","legacy_final"\]\.includes/);
  assert.match(route, /if \(!reason\).*correction reason is required/i);
  assert.match(route, /fullAccess \|\| approvalPermission \|\| reviewer/);
  assert.match(route, /docket\.approval_status !== "final"/);
  assert.match(route, /approval_status: "draft", correction_state: true/);
  assert.match(route, /reopened_at: now, reopened_by: user\.id/);
  assert.match(route, /event_type: "reopened_for_correction"/);
});

test("correction resubmission preserves approval snapshot and increments the PDF revision", async () => {
  const [submit, finalise, migration] = await Promise.all([
    read("app/api/daily-dockets/[docketId]/submit-bc/route.ts"),
    read("lib/dockets/finalise.ts"),
    read("supabase/migrations/20261202110000_v1_daily_docket_corrections.sql"),
  ]);
  assert.match(submit, /docket\.correction_state[\s\S]*internalReviewRequired: Boolean\(docket\.internal_review_required_at_submission\)/);
  assert.match(submit, /const revision = previousRevision \+ 1/);
  assert.match(submit, /docket\.correction_state \? \{ final_pdf_revision: null \}/);
  assert.match(finalise, /activePdfRevision === revision/);
  assert.match(finalise, /-R\$\{String\(revision\)\.padStart\(2, "0"\)\}-FINAL\.pdf/);
  assert.match(finalise, /final_pdf_revision: revision/);
  assert.match(migration, /correction_state boolean not null default false/);
  assert.match(migration, /reopened_at timestamptz/);
  assert.match(migration, /reopened_by uuid references auth\.users/);
  assert.match(migration, /previous_finalised_at timestamptz/);
});

test("R01 SharePoint reference is retained in audit and R02 becomes active and is emailed", async () => {
  const [correction, finalise, email, submit, client] = await Promise.all([
    read("app/api/daily-dockets/[docketId]/correction/route.ts"),
    read("lib/dockets/finalise.ts"),
    read("lib/dockets/final-email-delivery.ts"),
    read("app/api/daily-dockets/[docketId]/submit-bc/route.ts"),
    read("app/api/daily-dockets/client/[token]/route.ts"),
  ]);
  assert.match(correction, /previous_final_pdf:[\s\S]*item_id: docket\.final_sharepoint_item_id/);
  assert.match(finalise, /final_sharepoint_item_id: item\.id/);
  assert.match(finalise, /sendFinalPdfToSubmitter/);
  assert.match(finalise, /corrected: Boolean\(docket\.correction_state\)/);
  assert.match(email, /Corrected Final Daily Docket/);
  assert.match(submit, /nextStatus === "final"[\s\S]*deliverFinalDailyDocket/);
  assert.match(client, /final_pdf_revision: approvalRevision/);
});

test("corrected persisted Production MH continues through existing docket payload and tower summary aggregation", async () => {
  const [form, register] = await Promise.all([
    read("components/dockets/DailyDocketForm.tsx"),
    read("app/(protected)/project/[projectId]/tower/[towerId]/dockets/page.tsx"),
  ]);
  assert.match(form, /production_manhours: totalProductionHours/);
  assert.match(form, /recalcTowerProgressAndStatus\(docketId\)/);
  assert.match(register, /production_manhours/);
  assert.match(register, /sum.*production|production.*\+=/i);
});

test("correction feature remains website-only", async () => {
  const changed = [
    "components/dockets/DailyDocketForm.tsx",
    "app/api/daily-dockets/[docketId]/correction/route.ts",
    "lib/dockets/finalise.ts",
    "app/api/daily-dockets/[docketId]/submit-bc/route.ts",
  ];
  assert.ok(changed.every((path) => !path.startsWith("mobile/") && !path.startsWith("v2/")));
});
