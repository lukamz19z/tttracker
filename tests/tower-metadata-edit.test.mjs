import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { buildTowerExtraData, parseTowerWeightTonnes, towerMetadataDraft } from "../lib/towers/metadata.ts";

async function loadTypeScriptModule(path, mocks = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", output)((name) => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, exports);
  return exports;
}

test("tower metadata accepts decimal tonnes and rejects negative or invalid weights", () => {
  assert.equal(parseTowerWeightTonnes("59.18"), 59.18);
  assert.equal(parseTowerWeightTonnes("0"), 0);
  assert.equal(parseTowerWeightTonnes(""), null);
  assert.throws(() => parseTowerWeightTonnes("-0.1"), /non-negative/);
  assert.throws(() => parseTowerWeightTonnes("heavy"), /non-negative/);
});

test("weight updates retain unrelated tower metadata and replace legacy weight aliases", () => {
  const before = { Type: "3DT", "Tower Weight": "50", "Special Note": "Keep me", "Leg A": "7" };
  const draft = { ...towerMetadataDraft("T-1", "North", before), weightTonnes: "59.18" };
  const after = buildTowerExtraData(before, draft, parseTowerWeightTonnes(draft.weightTonnes));
  assert.equal(after["Tower Weight (t)"], "59.18");
  assert.equal(after["Tower Weight"], undefined);
  assert.equal(after["Special Note"], "Keep me");
  assert.equal(after["Leg A"], "7");
});

test("updated weight recalculates completed tonnes and MH/t from current progress without changing stored progress input", async () => {
  const calculations = await loadTypeScriptModule("../lib/dockets/calculations.ts");
  const productivityModule = await loadTypeScriptModule("../lib/dockets/daily-productivity.ts", { "./calculations": calculations });
  const { calculateDailyProductivity } = productivityModule;
  const currentTowerMetrics = (weightTonnes) => productivityModule.calculateTowerWeightMetrics({ weightTonnes, progressPercent: 60, rawManhours: 1000, productionManhours: 800 });
  assert.deepEqual(currentTowerMetrics(100), { completedTonnes: 60, rawMhPerTonne: 1000 / 60, productionMhPerTonne: 800 / 60 });
  assert.deepEqual(currentTowerMetrics(125), { completedTonnes: 75, rawMhPerTonne: 1000 / 75, productionMhPerTonne: 800 / 75 });
  const sectionV2Rows = calculations.SECTION_V2_DEFS.map(([section_code, section_label]) => ({ section_code, section_label, assembly_today: "100", erection_today: "100" }));
  const work = [{ towerId: "tower-1", progress: { progressModel: "section_v2", sectionV2Rows, legacyRows: [], hasBodyExtension: true } }];
  const productivity = (weightTonnes) => calculateDailyProductivity({
    rawManhours: 1000, productionManhours: 800,
    towers: [{ id: "tower-1", weightTonnes, baselinePercent: 0 }], work,
  });
  assert.deepEqual(productivity(100), { completedTonnes: 100, productionMhPerTonne: 8, rawMhPerTonne: 10 });
  assert.deepEqual(productivity(125), { completedTonnes: 125, productionMhPerTonne: 6.4, rawMhPerTonne: 8 });
  assert.ok(work[0].progress.sectionV2Rows.every((row) => row.assembly_today === "100" && row.erection_today === "100"));
});

test("tower update is dynamically permission checked and writes only tower metadata plus weight audit", async () => {
  const route = await readFile(new URL("../app/api/towers/[towerId]/route.ts", import.meta.url), "utf8");
  const migration = await readFile(new URL("../supabase/migrations/20261204120000_v1_tower_metadata_audit.sql", import.meta.url), "utf8");
  assert.match(route, /userHasAccess\(service, user\.id, "projects\.progress"\)/);
  assert.match(route, /assertQualityProjectAccess/);
  assert.match(route, /v1_update_tower_metadata/);
  assert.match(migration, /old_weight_t numeric/);
  assert.match(migration, /new_weight_t numeric/);
  assert.match(migration, /changed_by uuid not null/);
  assert.match(migration, /tower_daily_dockets where tower_id=p_tower_id/);
  assert.match(migration, /tower_docket_progress where tower_id=p_tower_id/);
  assert.match(migration, /update public\.towers set name=.*line=.*extra_data=.*updated_at/);
  assert.doesNotMatch(migration, /update public\.tower_daily_dockets/i);
  assert.doesNotMatch(migration, /update public\.tower_docket_progress/i);
});
