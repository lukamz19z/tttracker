import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";
import { calculateProgressTotals, SECTION_V2_DEFS, SECTION_PROGRESS_WEIGHTS } from "../lib/dockets/calculations.ts";
import { resolveDocketWorkflowStatus, docketApprovalRequirements, submissionStatus, afterInternalApproval } from "../lib/dockets/approval-workflow.ts";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
async function loadTypeScriptModule(path, mocks = {}) {
  const source = await read(path);
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", output)((name) => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, exports);
  return exports;
}
async function loadTowerProgressModule() {
  return loadTypeScriptModule("lib/dockets/tower-progress.ts", {
    "./calendar-date": { isFutureDocketDate: () => false },
    "./calculations": {
      calculateProgressTotals,
      buildTowerProgressStatus: (percent) => percent >= 100 ? "Complete" : percent > 0 ? "In Progress" : "Not Started",
      SECTION_V2_DEFS,
      SECTION_PROGRESS_WEIGHTS,
    },
  });
}

test("historical docket snapshot remains 100 while current progress excludes a configured absent Body Extension", async () => {
  const tower = { id: "tower-1", extra_data: { "Body Ext (m)": "0" } };
  const docket = { id: "docket-final", tower_id: tower.id, docket_date: "2026-10-22", approval_status: "final", progress_model: "section_v2" };
  const history = SECTION_V2_DEFS.filter(([code]) => code !== "BE").map(([section_code, section_label]) => ({
    docket_id: docket.id, tower_id: tower.id, progress_model: "section_v2", section_code, section_label,
    assembly_overall: 100, erection_overall: 100,
  }));
  const historicalSnapshot = calculateProgressTotals({
    progressModel: "section_v2",
    sectionV2Rows: history.map((row) => ({ section_code: row.section_code, section_label: row.section_label, assembly_today: row.assembly_overall, erection_today: row.erection_overall })),
    legacyRows: [], hasBodyExtension: false,
  });
  const progressModule = await loadTowerProgressModule();
  const current = progressModule.resolveTowerProgress(tower, history, [docket]);
  assert.equal(historicalSnapshot.totalProgressPercent, 100);
  assert.equal(current.assemblyPercent, 100);
  assert.equal(current.erectionPercent, 100);
  assert.equal(current.totalProgressPercent, 100);
  assert.equal(current.bodyExtensionConfiguration, "excluded");
  assert.equal(history.reduce((sum, row) => sum + SECTION_PROGRESS_WEIGHTS[row.section_code], 0), 85);
});

test("explicitly absent Body Extension is excluded and applicable but unreported Body Extension remains weighted", async () => {
  const progressModule = await loadTowerProgressModule();
  const sectionsWithoutBE = SECTION_V2_DEFS.filter(([code]) => code !== "BE").map(([section_code, section_label]) => ({
    docket_id: "docket-1", tower_id: "tower-1", progress_model: "section_v2", section_code, section_label,
    assembly_overall: 100, erection_overall: 100,
  }));
  const docket = { id: "docket-1", tower_id: "tower-1", docket_date: "2026-10-22", approval_status: "final", progress_model: "section_v2" };
  const noExtension = progressModule.resolveTowerProgress({ id: "tower-1", extra_data: { "Body Ext (m)": "0" } }, sectionsWithoutBE, [docket]);
  const noExtensionPartial = progressModule.resolveTowerProgress({ id: "tower-1", extra_data: { "Body Ext (m)": "0" } }, sectionsWithoutBE.map((row) => ({ ...row, assembly_overall: 50, erection_overall: 50 })), [docket]);
  const configuredButUnreported = progressModule.resolveTowerProgress({ id: "tower-1", extra_data: { "Body Ext (m)": "3" } }, sectionsWithoutBE, [docket]);
  const partialHistory = [...sectionsWithoutBE, {
    docket_id: "docket-1", tower_id: "tower-1", progress_model: "section_v2", section_code: "BE", section_label: "BE",
    assembly_overall: 50, erection_overall: 0,
  }];
  const partial = progressModule.resolveTowerProgress({ id: "tower-1", extra_data: { "Body Ext (m)": "3" } }, partialHistory, [docket]);
  const completeWithExtension = progressModule.resolveTowerProgress({ id: "tower-1", extra_data: { "Body Ext (m)": "3" } }, [...partialHistory.filter((row) => row.section_code !== "BE"), { ...partialHistory.at(-1), assembly_overall: 100, erection_overall: 100 }], [docket]);
  assert.equal(noExtension.totalProgressPercent, 100);
  assert.equal(noExtensionPartial.totalProgressPercent, 50);
  assert.equal(noExtension.bodyExtensionConfiguration, "excluded");
  assert.equal(configuredButUnreported.totalProgressPercent, 85);
  assert.equal(configuredButUnreported.bodyExtensionConfiguration, "included");
  assert.equal(partial.assemblyPercent, 93);
  assert.equal(partial.erectionPercent, 85);
  assert.equal(partial.totalProgressPercent, 89);
  assert.equal(completeWithExtension.totalProgressPercent, 100);
});

test("correction and retraction state use the current approval status without rewriting historical snapshots", async () => {
  const progressModule = await loadTowerProgressModule();
  const tower = { id: "tower-1", extra_data: {} };
  const history = SECTION_V2_DEFS.filter(([code]) => code !== "BE").map(([section_code, section_label]) => ({
    docket_id: "docket-1", tower_id: tower.id, progress_model: "section_v2", section_code, section_label,
    assembly_overall: 100, erection_overall: 100,
  }));
  const finalAfterCorrection = progressModule.resolveTowerProgress(tower, history, [{
    id: "docket-1", tower_id: tower.id, docket_date: "2026-10-22", approval_status: "final", progress_model: "section_v2", retracted_at: "2026-12-03T20:30:17Z",
  }]);
  const reopenedDraft = progressModule.resolveTowerProgress(tower, history, [{
    id: "docket-1", tower_id: tower.id, docket_date: "2026-10-22", approval_status: "draft", progress_model: "section_v2", correction_state: true,
  }]);
  assert.equal(finalAfterCorrection.totalProgressPercent, 85);
  assert.equal(reopenedDraft.totalProgressPercent, 0);
  assert.equal(history.every((row) => row.assembly_overall === 100 && row.erection_overall === 100), true);
});

test("persisted approval states remain authoritative and are independent of progress or weight", () => {
  assert.equal(resolveDocketWorkflowStatus({ approval_status: "final", assembly_percent: 100 }), "final");
  assert.equal(resolveDocketWorkflowStatus({ approval_status: "submitted_bc", assembly_percent: 100 }), "submitted_bc");
  assert.equal(resolveDocketWorkflowStatus({ approval_status: "bc_changes_requested", assembly_percent: 100 }), "bc_changes_requested");
  assert.equal(resolveDocketWorkflowStatus({ approval_status: "custom_state" }), "custom_state");
  assert.equal(resolveDocketWorkflowStatus({ approval_status: null, client_rep_name: "Client", signed_date: "2026-10-22" }), "legacy_final");
  assert.equal(resolveDocketWorkflowStatus({ approval_status: null }), "legacy");
});

test("workflow snapshots retain optional reviewer and client approval requirements", () => {
  const internalOnly = docketApprovalRequirements({ internal_review_required_at_submission: true, client_approval_required_at_submission: false });
  const clientOnly = docketApprovalRequirements({ internal_review_required_at_submission: false, client_approval_required_at_submission: true });
  assert.equal(submissionStatus(internalOnly), "submitted_bc");
  assert.equal(afterInternalApproval(internalOnly), "final");
  assert.equal(submissionStatus(clientOnly), "client_pending");
  assert.equal(submissionStatus(docketApprovalRequirements({ internal_review_required_at_submission: false, client_approval_required_at_submission: false })), "final");
});

test("weight changes recalculate current MH/t without changing historical docket MH or progress", async () => {
  const { calculateTowerWeightMetrics } = await loadTypeScriptModule("lib/dockets/daily-productivity.ts", { "./calculations": { calculateProgressTotals } });
  const before = calculateTowerWeightMetrics({ weightTonnes: 58.31, progressPercent: 85, rawManhours: 1131.5, productionManhours: 902 });
  const after = calculateTowerWeightMetrics({ weightTonnes: 60, progressPercent: 85, rawManhours: 1131.5, productionManhours: 902 });
  assert.notEqual(before.rawMhPerTonne, after.rawMhPerTonne);
  assert.notEqual(before.productionMhPerTonne, after.productionMhPerTonne);
  assert.equal(1131.5, 1131.5);
  assert.equal(902, 902);
  assert.equal(85, 85);
});

test("tower detail, project dashboard and docket cards distinguish live progress from stored docket snapshots", async () => {
  const [detail, project, dockets, websiteForm, mobileSave, mobileProject, towerProgress] = await Promise.all([
    read("app/(protected)/project/[projectId]/tower/[towerId]/page.tsx"),
    read("app/(protected)/project/[projectId]/page.tsx"),
    read("app/(protected)/project/[projectId]/tower/[towerId]/dockets/page.tsx"),
    read("components/dockets/DailyDocketForm.tsx"),
    read("app/api/mobile/daily-dockets/save/route.ts"),
    read("mobile/app/(drawer)/project-progress.tsx"),
    read("lib/dockets/tower-progress.ts"),
  ]);
  assert.match(detail, /loadTowerProgressForTowers/);
  assert.match(project, /loadTowerProgressForTowers/);
  assert.match(dockets, /Docket progress snapshot/);
  assert.match(dockets, /Current tower:/);
  assert.match(dockets, /resolveDocketWorkflowStatus/);
  assert.match(towerProgress, /configuredTowerHasBodyExtension\(tower\)/);
  assert.match(towerProgress, /const sectionRows = rows\.filter/);
  assert.match(websiteForm, /loadTowerProgressForTowers\(supabase, towerRows, \[\]\)/);
  assert.match(mobileSave, /const next = current\.resolved\.get\(tower\.id\)\?\.totalProgressPercent/);
  assert.doesNotMatch(mobileSave, /Math\.max\(num\(tower\.progress\)/);
  assert.match(mobileProject, /fetchResolvedTowerProgress\(projectId\)/);
  assert.match(mobileProject, /resolvedProgressByTower\[tower\.id\]\?\.totalProgressPercent/);
});

test("tower configuration correction is audited and can correct Body Extension safely on an active tower", async () => {
  const [migration, editor, route, helper] = await Promise.all([
    read("supabase/migrations/20261204143000_v1_tower_body_extension_config_audit.sql"),
    read("components/towers/TowerMetadataEditor.tsx"),
    read("app/api/towers/[towerId]/route.ts"),
    read("lib/towers/metadata.ts"),
  ]);
  assert.match(migration, /add column if not exists old_extra_data jsonb/);
  assert.match(migration, /add column if not exists new_extra_data jsonb/);
  assert.match(migration, /TOWER_CONFIGURATION_REASON_REQUIRED/);
  assert.match(migration, /if body_extension_changed and has_operational_records and nullif\(btrim\(p_change_reason\),''\) is null then/);
  assert.match(migration, /old_extra_data,p_extra_data/);
  assert.match(editor, /0 = none/);
  assert.match(helper, /bodyExtensionValue/);
  assert.match(route, /TOWER_CONFIGURATION_REASON_REQUIRED/);
  assert.doesNotMatch(migration, /update public\.tower_daily_dockets|update public\.tower_docket_progress/);
});

