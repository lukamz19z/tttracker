import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLabourRows,
  calculateLabourTotals,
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
