import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { calculateProgressTotals, SECTION_V2_DEFS, SECTION_PROGRESS_WEIGHTS } from "../lib/dockets/calculations.ts";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
async function loadModule(path, mocks = {}) {
  const source = await read(path);
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", output)((name) => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, exports);
  return exports;
}
async function loadReviewModule() {
  const progress = await loadModule("lib/dockets/tower-progress.ts", {
    "./calendar-date": { isFutureDocketDate: () => false },
    "./calculations": {
      calculateProgressTotals,
      buildTowerProgressStatus: (percent) => percent >= 100 ? "Complete" : percent > 0 ? "In Progress" : "Not Started",
      SECTION_V2_DEFS,
      SECTION_PROGRESS_WEIGHTS,
    },
  });
  const productivity = await loadModule("lib/dockets/daily-productivity.ts", {
    "./calculations": { calculateProgressTotals },
  });
  const review = await loadModule("lib/towers/body-extension-review.ts", {
    "@/lib/dockets/tower-progress": progress,
    "@/lib/dockets/daily-productivity": productivity,
  });
  return review.buildBodyExtensionReviewRows;
}

function completedHistory(towerId, docketId, includeBE = false) {
  return SECTION_V2_DEFS.filter(([code]) => code !== "BE" || includeBE).map(([section_code, section_label]) => ({
    tower_id: towerId, docket_id: docketId, progress_model: "section_v2", section_code, section_label,
    assembly_overall: 100, erection_overall: 100,
  }));
}
const docket = (towerId) => ({ id: "d1", tower_id: towerId, approval_status: "final", progress_model: "section_v2" });
const metricsInput = { rawHoursByTower: new Map([["t1", 100]]), productionHoursByTower: new Map([["t1", 80]]) };

test("missing Body Extension configuration is reviewable and simulates both outcomes", async () => {
  const build = await loadReviewModule();
  const rows = build({
    towers: [{ id: "t1", name: "Tower 1", extra_data: { "Tower Weight (t)": "50" } }],
    dockets: [docket("t1")], history: completedHistory("t1", "d1"), ...metricsInput,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].configuration, "unconfirmed");
  assert.equal(rows[0].current.totalProgressPercent, 85);
  assert.equal(rows[0].included.totalProgressPercent, 85);
  assert.equal(rows[0].excluded.totalProgressPercent, 100);
  assert.equal(rows[0].excludedMetrics.completedTonnes, 50);
});

test("explicit zero with historical BE section rows is flagged as a conflict", async () => {
  const build = await loadReviewModule();
  const rows = build({
    towers: [{ id: "t1", name: "Tower 1", extra_data: { "Body Ext (m)": "0", "Tower Weight (t)": "50" } }],
    dockets: [docket("t1")], history: completedHistory("t1", "d1", true), ...metricsInput,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].configuration, "conflict");
  assert.equal(rows[0].beProgressRows, 1);
  assert.equal(rows[0].current.bodyExtensionConfiguration, "excluded");
});

test("explicit zero without BE rows is confirmed and not listed for review", async () => {
  const build = await loadReviewModule();
  const rows = build({
    towers: [{ id: "t1", name: "Tower 1", extra_data: { "Body Ext (m)": "0" } }],
    dockets: [docket("t1")], history: completedHistory("t1", "d1"), ...metricsInput,
  });
  assert.deepEqual(rows, []);
});

test("positive Body Extension remains included even with no BE progress rows", async () => {
  const build = await loadReviewModule();
  const rows = build({
    towers: [{ id: "t1", name: "Tower 1", extra_data: { "Body Ext (m)": "3" } }],
    dockets: [docket("t1")], history: completedHistory("t1", "d1"), ...metricsInput,
  });
  assert.deepEqual(rows, []);
});

test("the Towers-page review is project-scoped and permission-gated", async () => {
  const [page, panel, route] = await Promise.all([
    read("app/(protected)/project/[projectId]/towers/page.tsx"),
    read("components/towers/TowerBodyExtensionReview.tsx"),
    read("app/api/towers/[towerId]/route.ts"),
  ]);
  assert.match(page, /can\("projects\.progress"\)/);
  assert.match(panel, /\.eq\("project_id", projectId\)/);
  assert.match(panel, /<TowerMetadataEditor/);
  assert.match(route, /v1_update_tower_metadata/);
  assert.match(route, /projects\.progress/);
});
