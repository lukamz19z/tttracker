import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { normalizeQualityLegAssignment, qualityLegIncludes, qualityLegLabel, toggleQualityLeg } from "../lib/quality/leg.ts";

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

test("normalizes single, reversed, duplicate, and separated leg combinations", () => {
  const examples = new Map([
    ["A", "A"], ["B", "B"], ["C", "C"], ["D", "D"],
    ["AB", "AB"], ["AC", "AC"], ["AD", "AD"], ["BC", "BC"], ["BD", "BD"], ["CD", "CD"],
    ["ABC", "ABC"], ["ABD", "ABD"], ["ACD", "ACD"], ["BCD", "BCD"], ["ABCD", "ABCD"],
    ["DA", "AD"], ["CB", "BC"], ["BA", "AB"], ["AAD", "AD"], ["DCA", "ACD"],
    ["A/D", "AD"], ["A,D", "AD"], ["A & D", "AD"], ["A-D", "AD"], ["Leg A and D", "AD"],
    ["DCBA", "ABCD"], ["AABC DD", "ABCD"],
  ]);
  for (const [input, expected] of examples) assert.equal(normalizeQualityLegAssignment(input), expected, input);
  assert.equal(normalizeQualityLegAssignment(""), null);
  assert.equal(normalizeQualityLegAssignment(null), null);
});

test("invalid or unidentified leg codes are rejected, never silently discarded", () => {
  for (const input of ["E", "AE", "Leg Extension", "A/E", "A + X", "1"]) {
    assert.throws(() => normalizeQualityLegAssignment(input), /Use Leg A, B, C or D/);
  }
});

test("leg checkbox toggling, clear, and display labels use canonical values", () => {
  assert.equal(toggleQualityLeg(null, "D"), "D");
  assert.equal(toggleQualityLeg("DA", "A"), "D");
  assert.equal(toggleQualityLeg("D", "D"), null);
  assert.equal(qualityLegLabel("AD"), "Legs A & D");
  assert.equal(qualityLegLabel("BC"), "Legs B & C");
  assert.equal(qualityLegLabel("ABC"), "Legs A, B & C");
  assert.equal(qualityLegLabel(null), "Leg: Not Assigned");
});

test("website leg filter predicate matches combinations without multiplying findings", () => {
  const findings = [{ id: "1", leg: "AD" }, { id: "2", leg: "BC" }, { id: "3", leg: null }];
  assert.deepEqual(findings.filter(row => qualityLegIncludes(row.leg, "A")).map(row => row.id), ["1"]);
  assert.deepEqual(findings.filter(row => qualityLegIncludes(row.leg, "D")).map(row => row.id), ["1"]);
  assert.equal(findings.filter(row => qualityLegIncludes(row.leg, "A")).length, 1);
});

test("leg filters use membership and keep one row/count per defect", async () => {
  const readiness = await loadModule("../lib/quality/finding-readiness.ts");
  const legs = await loadModule("../lib/quality/leg.ts");
  const list = await loadModule("../lib/quality/field-list.ts", { "./finding-readiness": readiness, "./punchlist": { punchlistFilterSection: item => item.tower_segment || "" }, "./leg": legs });
  const items = ["A", "AB", "AC", "AD", "ABC", "ABCD", "BC", null].map((leg, index) => ({ id: String(index), status: "Open", leg, tower_segment: "Body" }));
  const rows = list.fieldListRows(items, [], []);
  for (const leg of ["A", "B", "C", "D"]) {
    const filtered = list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg });
    const ids = filtered.map(row => row.item.id);
    assert.equal(ids.length, new Set(ids).size);
    assert.ok(filtered.every(row => row.leg.includes(leg)));
  }
  assert.deepEqual(list.filterFieldRows(rows, { ...list.DEFAULT_FIELD_STATE, leg: list.NO_LEG_FILTER }).map(row => row.item.id), ["7"]);
  assert.equal(list.filterFieldRows(rows, list.DEFAULT_FIELD_STATE).length, items.length);
});

test("mobile leg editor, queue and offline workspace retain combination strings", async () => {
  const field = await readFile(new URL("../mobile/components/quality/QualityLegField.tsx", import.meta.url), "utf8");
  const detail = await readFile(new URL("../mobile/app/revisions/[revisionId]/[itemId].tsx", import.meta.url), "utf8");
  const sync = await readFile(new URL("../mobile/lib/offline/quality-sync.ts", import.meta.url), "utf8");
  const workspace = await readFile(new URL("../mobile/lib/offline/revision-workspaces.ts", import.meta.url), "utf8");
  assert.match(field, /QualityMultiSelect/);
  assert.match(field, /toggleQualityLeg/);
  assert.match(detail, /QualityLegField value=\{leg\}/);
  assert.match(detail, /\n\s+leg,/);
  assert.match(sync, /leg:payload\.leg/);
  assert.match(workspace, /leg\?: string \| null/);
});

test("additive V1 migration widens both stored leg constraints and atomic creation", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261202130000_v1_quality_multi_leg_assignments.sql", import.meta.url), "utf8");
  assert.match(migration, /tower_revision_items_leg_check/);
  assert.match(migration, /tower_defects_leg_check/);
  assert.match(migration, /normalize_v1_quality_leg\(p_fields->>'leg'\)/);
  assert.match(migration, /begin;[\s\S]*notify pgrst,'reload schema';[\s\S]*commit;/i);
});

test("member migration normalizes edited legs in the guarded database update RPC", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261202140000_v1_quality_multiple_members.sql", import.meta.url), "utf8");
  assert.match(migration, /leg=case when p_patch \? 'leg' then public\.normalize_v1_quality_leg\(p_patch->>'leg'\) else leg end/i);
  assert.match(migration, /if p_version is null or p_version<>item\.record_version then/i);
  assert.match(migration, /not exists\(select 1 from tower_quality_files[\s\S]*file_role='before_photo'[\s\S]*file_role='after_photo'/i);
  assert.match(migration, /select \* into command from tower_quality_item_commands[\s\S]*return command\.result/i);
});
