import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLabourRows,
  calculateLabourTotals,
  copyLabourRowWithoutDelay,
  shouldUseLegacyWorkerDelayFallback,
} from "../lib/dockets/calculations.ts";

const noMobilisation = {
  enabled: false,
  durationMinutes: 0,
  workerNames: [],
};

function worker(worker_name, total_hours, values = {}) {
  return {
    worker_name,
    time_in: "07:00",
    time_out: "15:00",
    total_hours,
    prestart_minutes: 0,
    lunch_minutes: 0,
    travel_in_minutes: 0,
    travel_out_minutes: 0,
    mobilisation_hours: 0,
    delay_hours: 0,
    delay_reason: "",
    production_hours: 0,
    ...values,
  };
}

function delay(delay_hours, worker_names = [], applies_to = "entire_crew") {
  return {
    delay_type: "weather",
    delay_reason: "Weather delay",
    delay_hours,
    applies_to,
    worker_names,
  };
}

test("full crew delay reduces calculated production to zero", () => {
  const result = calculateLabourTotals(
    [worker("A", 80, { lunch_minutes: 1350 })],
    [delay(80)],
    noMobilisation,
  );

  // Existing deductions leave 57.5 productive MH before the delay.
  assert.equal(result.rows[0].production_hours, "0.00");
  assert.equal(result.productionManhours, 0);
  assert.equal(result.delayManhours, 80);
});

test("partial delay is deducted from existing production after other deductions", () => {
  const result = calculateLabourTotals(
    [worker("A", 80)],
    [delay(20)],
    noMobilisation,
  );

  assert.equal(result.rows[0].production_hours, "60.00");
  assert.equal(result.productionManhours, 60);
});

test("no delay preserves existing production calculation", () => {
  const result = calculateLabourTotals([worker("A", 80)], [], noMobilisation);

  assert.equal(result.rows[0].production_hours, "80.00");
  assert.equal(result.productionManhours, 80);
  assert.equal(result.delayManhours, 0);
});

test("delay greater than pre-delay production is clamped at zero", () => {
  const result = calculateLabourTotals(
    [worker("A", 100, { lunch_minutes: 3600 })],
    [delay(60)],
    noMobilisation,
  );

  assert.equal(result.rows[0].production_hours, "0.00");
  assert.equal(result.productionManhours, 0);
});

test("selected-worker delay only reduces the affected worker", () => {
  const result = calculateLabourTotals(
    [worker("A", 8), worker("B", 8)],
    [delay(2, ["A"], "selected_workers")],
    noMobilisation,
  );

  assert.deepEqual(
    result.rows.map((row) => row.production_hours),
    ["6.00", "8.00"],
  );
  assert.equal(result.rawManhours, 16);
  assert.equal(result.delayManhours, 2);
  assert.equal(result.productionManhours, 14);
});

test("multiple delay events aggregate per affected worker without using stale row delay twice", () => {
  const result = calculateLabourTotals(
    [worker("A", 8, { delay_hours: 7 }), worker("B", 8, { delay_hours: 7 })],
    [delay(1, ["A"], "selected_workers"), delay(2, ["A"], "selected_workers")],
    noMobilisation,
  );

  assert.deepEqual(
    result.rows.map((row) => row.production_hours),
    ["5.00", "8.00"],
  );
  assert.equal(result.delayManhours, 3);
});

test("legacy worker delay is used only when a docket has no delay-event rows", () => {
  const result = calculateLabourRows(
    [worker("A", 8, { delay_hours: 2 })],
    [],
    noMobilisation,
  );

  assert.equal(result[0].production_hours, "6.00");
  assert.equal(result[0].delay_hours, "2.00");
});

test("new and correction drafts ignore stale copied worker delay without event rows", () => {
  const staleLabour = Array.from({ length: 10 }, (_, index) =>
    worker(`Worker ${index + 1}`, 8, { delay_hours: 8, delay_reason: "rain" }),
  );
  const correction = calculateLabourTotals(staleLabour, [], noMobilisation, false);
  assert.equal(correction.delayManhours, 0);
  assert.equal(correction.productionManhours, 80);
  assert.ok(correction.rows.every((row) => row.delay_hours === "" && row.delay_reason === ""));
  assert.equal(shouldUseLegacyWorkerDelayFallback({ approval_status: "draft" }), false);
  assert.equal(shouldUseLegacyWorkerDelayFallback({ approval_status: "draft", correction_state: true }), false);
});

test("Copy Previous keeps ten workers and resets all copied delay attribution", () => {
  const previousWorkers = Array.from({ length: 10 }, (_, index) =>
    worker(`Worker ${index + 1}`, 8, { delay_hours: 8, delay_reason: "rain" }),
  );
  const copiedWorkers = previousWorkers.map(copyLabourRowWithoutDelay);
  const result = calculateLabourTotals(copiedWorkers, [], noMobilisation, false);
  assert.equal(copiedWorkers.length, 10);
  assert.ok(copiedWorkers.every((row) => row.delay_hours === 0 && row.delay_reason === ""));
  assert.equal(result.delayManhours, 0);
  assert.equal(result.rows.length, 10);
  assert.equal(result.productionManhours, 80);
});

test("removing the only event clears attributed hours and recalculates Production MH", () => {
  const withDelay = calculateLabourTotals(
    [worker("Worker A", 8, { delay_hours: 8 })], [delay(8)], noMobilisation, false,
  );
  const afterRemoval = calculateLabourTotals(withDelay.rows, [], noMobilisation, false);
  assert.equal(afterRemoval.rows[0].delay_hours, "");
  assert.equal(afterRemoval.delayManhours, 0);
  assert.equal(afterRemoval.rows[0].production_hours, "8.00");
  assert.equal(afterRemoval.productionManhours, 8);
});

test("legacy worker delay fallback is limited to legacy workflow records", () => {
  assert.equal(shouldUseLegacyWorkerDelayFallback({ approval_status: "legacy", progress_model: "legacy" }), true);
  assert.equal(shouldUseLegacyWorkerDelayFallback({ approval_status: "legacy_final", progress_model: "legacy" }), true);
  assert.equal(shouldUseLegacyWorkerDelayFallback({ approval_status: "legacy_final", progress_model: "section_v2" }), false);
  assert.equal(shouldUseLegacyWorkerDelayFallback({ approval_status: "final" }), false);
});

test("corrected production total remains the basis for primary and secondary tower shares", () => {
  const result = calculateLabourTotals(
    [worker("A", 8), worker("B", 8)],
    [delay(2)],
    noMobilisation,
  );
  const primaryShare = result.productionManhours * 0.75;
  const secondaryShare = result.productionManhours * 0.25;

  assert.equal(primaryShare, 9);
  assert.equal(secondaryShare, 3);
  assert.equal(primaryShare + secondaryShare, result.productionManhours);
});
