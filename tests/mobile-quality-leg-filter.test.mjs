import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

async function loadModule(path, mocks = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const exports = {};
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "exports", js)(name => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, exports);
  return exports;
}

const findings = [
  { id: "a", status: "Open", tower_segment: "Common Body", leg: "A" },
  { id: "c", status: "Open", tower_segment: "Common Body", leg: "leg c" },
  { id: "b", status: "Rectified", tower_segment: "Bottom Body", leg: "b" },
  { id: "n", status: "Open", tower_segment: "Common Body", leg: null },
  { id: "other", status: "Open", tower_segment: "Top Body", leg: "Leg Extension" },
];

test("All Legs leaves all other-scope matches; one leg matches normalized existing values", async () => {
  const readiness = await loadModule("../lib/quality/finding-readiness.ts");
  const legs = await loadModule("../lib/quality/leg.ts");
  const list = await loadModule("../lib/quality/field-list.ts", { "./finding-readiness": readiness, "./punchlist": { punchlistFilterSection: item => item.tower_segment || "" }, "./leg": legs });
  const rows = list.fieldListRows(findings, [], []);
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, section: "Common Body" }).map(row => row.item.id), ["a", "c", "n"]);
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg: "" }).map(row => row.item.id), ["a", "c", "b", "n", "other"]);
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg: "A" }).map(row => row.item.id), ["a"]);
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg: "C" }).map(row => row.item.id), ["c"]);
  assert.equal(list.normalizeQualityLeg("Leg a"), "A");
  assert.equal(list.normalizeQualityLeg("Leg Extension"), "Leg Extension");
});

test("section, leg and status combine with AND; No Leg Assigned selects only empty legs", async () => {
  const readiness = await loadModule("../lib/quality/finding-readiness.ts");
  const legs = await loadModule("../lib/quality/leg.ts");
  const list = await loadModule("../lib/quality/field-list.ts", { "./finding-readiness": readiness, "./punchlist": { punchlistFilterSection: item => item.tower_segment || "" }, "./leg": legs });
  const rows = list.fieldListRows(findings, [], []);
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, section: "Common Body", leg: "C", status: "Open" }).map(row => row.item.id), ["c"]);
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg: list.NO_LEG_FILTER }).map(row => row.item.id), ["n"]);
});

test("cached findings filter locally and the selected leg is persisted per user/project/revision", async () => {
  const readiness = await loadModule("../lib/quality/finding-readiness.ts");
  const legs = await loadModule("../lib/quality/leg.ts");
  const list = await loadModule("../lib/quality/field-list.ts", { "./finding-readiness": readiness, "./punchlist": { punchlistFilterSection: item => item.tower_segment || "" }, "./leg": legs });
  const rows = list.fieldListRows(findings, [], []); // same cached array; no API dependency
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg: "B" }).map(row => row.item.id), ["b"]);
  const key = list.fieldStateKey("user-1", "project-1", "revision-1");
  assert.match(key, /user-1:project-1:revision-1/);
  assert.notEqual(key, list.fieldStateKey("user-1", "project-2", "revision-1"));
  assert.equal(list.restoreFieldState({ ...list.DEFAULT_FIELD_STATE, leg: "C" }).leg, "C");
});

test("field controls expose a compact Leg filter and Rectification location shows section and leg", async () => {
  const controls = await readFile(new URL("../mobile/components/quality/FieldListControls.tsx", import.meta.url), "utf8");
  const rectification = await readFile(new URL("../mobile/app/revisions/[revisionId]/[itemId].tsx", import.meta.url), "utf8");
  assert.match(controls, /label:"Leg"/);
  assert.match(controls, /All legs/);
  assert.match(controls, /No Leg Assigned/);
  assert.match(rectification, /qualityLegLabel\(editLoaded \? leg : item\.leg\)/);
  const sync = await readFile(new URL("../mobile/lib/offline/quality-sync.ts", import.meta.url), "utf8");
  assert.match(sync, /leg:payload\.leg/);
});
