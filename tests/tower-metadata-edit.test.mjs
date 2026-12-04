import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { buildTowerExtraData, mergeUnchangedTowerStructure, parseTowerWeightTonnes, towerMetadataDraft } from "../lib/towers/metadata.ts";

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

test("legacy structural aliases and numeric formatting compare as the same tower configuration", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261204160000_v1_tower_metadata_structural_normalization.sql", import.meta.url), "utf8");
  const helper = migration.match(/create or replace function public\.v1_tower_structural_value[\s\S]*?\$\$;/i)?.[0];
  assert.ok(helper, "new migration defines the structural metadata normalizer");
  const db = new PGlite();
  try {
    await db.exec(helper);
    const result = await db.query(`
      select
        jsonb_build_array(
          public.v1_tower_structural_value($1::jsonb, array['Type','type','tower_type','Tower Type']),
          public.v1_tower_structural_value($1::jsonb, array['Leg A','leg_a']),
          public.v1_tower_structural_value($1::jsonb, array['Leg B','leg_b']),
          public.v1_tower_structural_value($1::jsonb, array['Tower Height (m)','Tower Height','tower_height','height'])
        ) as legacy,
        jsonb_build_array(
          public.v1_tower_structural_value($2::jsonb, array['Type','type','tower_type','Tower Type']),
          public.v1_tower_structural_value($2::jsonb, array['Leg A','leg_a']),
          public.v1_tower_structural_value($2::jsonb, array['Leg B','leg_b']),
          public.v1_tower_structural_value($2::jsonb, array['Tower Height (m)','Tower Height','tower_height','height'])
        ) as submitted
    `, [
      JSON.stringify({ tower_type: " VSL+3 ", leg_a: 3, "Leg B": "3.00", height: "75.00" }),
      JSON.stringify({ Type: "vsl+3", "Leg A": "3.0", "Leg B": 3, "Tower Height (m)": 75 }),
    ]);
    assert.deepEqual(result.rows[0].legacy, result.rows[0].submitted);
    assert.deepEqual(result.rows[0].legacy, ["vsl+3", 3, 3, 75]);
  } finally { await db.close(); }
});

test("missing legacy structure stays missing and genuine structural edits remain distinguishable", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261204160000_v1_tower_metadata_structural_normalization.sql", import.meta.url), "utf8");
  const helper = migration.match(/create or replace function public\.v1_tower_structural_value[\s\S]*?\$\$;/i)?.[0];
  assert.ok(helper);
  const db = new PGlite();
  try {
    await db.exec(helper);
    const missing = await db.query(`
      select public.v1_tower_structural_value('{}'::jsonb,array['Leg A','leg_a']) as absent,
        public.v1_tower_structural_value('{"Leg A":""}'::jsonb,array['Leg A','leg_a']) as blank,
        public.v1_tower_structural_value('{"Leg A":"0"}'::jsonb,array['Leg A','leg_a']) as zero,
        public.v1_tower_structural_value('{}'::jsonb,array['Tower Height (m)','Tower Height','tower_height','height']) as missing_height
    `);
    assert.equal(missing.rows[0].absent, null);
    assert.equal(missing.rows[0].blank, null);
    assert.equal(missing.rows[0].zero, 0);
    assert.equal(missing.rows[0].missing_height, null);
    const changed = await db.query(`
      select public.v1_tower_structural_value('{"tower_type":"VSL+3"}'::jsonb,array['Type','type','tower_type','Tower Type'])
        is distinct from public.v1_tower_structural_value('{"Type":"VSL+6"}'::jsonb,array['Type','type','tower_type','Tower Type']) as changed
    `);
    assert.equal(changed.rows[0].changed, true);
  } finally { await db.close(); }
  const migrationText = migration;
  assert.match(migrationText, /structural_value\(current_tower\.extra_data/);
  assert.match(migrationText, /structural_value\(p_extra_data/);
  assert.match(migrationText, /TOWER_CONFIGURATION_LOCKED/);
});

test("T87's current editor payload preserves absent height and unchanged type and legs", () => {
  const before = { Type: "VSL+3", "Leg A": "3", "Leg B": "3", "Leg C": "3", "Leg D": "3", "Tower Weight (t)": "58.31" };
  const draft = { ...towerMetadataDraft("5C3/5C1-087", "1", before), bodyExtension: "0" };
  const payload = buildTowerExtraData(before, draft, parseTowerWeightTonnes(draft.weightTonnes));
  assert.equal(payload.Type, before.Type);
  for (const key of ["Leg A", "Leg B", "Leg C", "Leg D"]) assert.equal(payload[key], before[key]);
  assert.equal(payload["Tower Height (m)"], undefined);
  assert.equal(payload["Body Ext (m)"], "0");
  const legacyDraft = towerMetadataDraft("T-legacy", "Line", { tower_type: "VSL+3", leg_a: 3, height: "75.00" });
  assert.equal(legacyDraft.towerType, "VSL+3");
  assert.equal(legacyDraft.legA, "3");
  assert.equal(legacyDraft.height, "75.00");
});

test("PATCH Body Extension-only save replaces stale untouched structural fields with current server values", async () => {
  const current = { tower_type: "VSL+3", leg_a: "3.0", "Leg B": 3, "Leg C": "3", "Leg D": "3", "Tower Height": "75.00", "Tower Weight (t)": "58.31" };
  const staleDraft = {
    ...towerMetadataDraft("5C3/5C1-087", "1", { Type: "VSL+3", "Leg A": "3", "Leg B": "3", "Leg C": "3", "Leg D": "3", "Tower Weight (t)": "58.31" }),
    bodyExtension: "0",
  };
  const currentDraft = towerMetadataDraft("5C3/5C1-087", "1", current);
  const merged = mergeUnchangedTowerStructure(staleDraft, currentDraft, []);
  const payload = buildTowerExtraData(current, merged, parseTowerWeightTonnes(merged.weightTonnes));
  assert.equal(payload.Type, "VSL+3");
  assert.equal(payload["Leg A"], "3.0");
  assert.equal(payload["Leg B"], "3");
  assert.equal(payload["Tower Height (m)"], "75.00");
  assert.equal(payload["Body Ext (m)"], "0");

  const explicitEdit = mergeUnchangedTowerStructure({ ...staleDraft, towerType: "VSL+6" }, currentDraft, ["towerType"]);
  assert.equal(explicitEdit.towerType, "VSL+6");
  assert.equal(explicitEdit.legA, currentDraft.legA);

  const [editor, route] = await Promise.all([
    readFile(new URL("../components/towers/TowerMetadataEditor.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/towers/[towerId]/route.ts", import.meta.url), "utf8"),
  ]);
  assert.match(editor, /method: "PATCH"/);
  assert.match(editor, /structuralFieldsEdited/);
  assert.match(route, /mergeUnchangedTowerStructure/);
  assert.match(route, /export async function PATCH/);
});

test("forward RPC migration allows audited Body Extension correction but still blocks real structural edits", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261204160000_v1_tower_metadata_structural_normalization.sql", import.meta.url), "utf8");
  const db = new PGlite();
  const projectId = "10000000-0000-0000-0000-000000000001";
  const towerId = "20000000-0000-0000-0000-000000000001";
  const actorId = "30000000-0000-0000-0000-000000000001";
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.towers(id uuid primary key, project_id uuid, name text, line text, extra_data jsonb, updated_at timestamptz);
      create table public.tower_daily_dockets(tower_id uuid);
      create table public.tower_docket_progress(tower_id uuid);
      create table public.tower_revision_items(tower_id uuid);
      create table public.tower_defects(tower_id uuid);
      create table public.tower_material_events(tower_id uuid, source_tower_id uuid, destination_tower_id uuid);
      create table public.tower_required_bundles(tower_id uuid);
      create table public.tower_material_members(tower_id uuid);
      create table public.tower_lift_studies(tower_id uuid);
      create table public.tower_metadata_audit(tower_id uuid, project_id uuid, old_weight_t numeric, new_weight_t numeric, changed_by uuid, reason text, old_extra_data jsonb, new_extra_data jsonb);
    `);
    await db.exec(migration);
    await db.query("insert into public.towers values ($1,$2,'5C3/5C1-087','1',$3::jsonb,'2026-12-03T20:30:49.904491Z')", [
      towerId, projectId, JSON.stringify({ tower_type: "VSL+3", leg_a: 3, "Leg B": "3.00", "Leg C": "3", "Leg D": "3", "Tower Weight (t)": "58.31" }),
    ]);
    await db.query("insert into public.tower_daily_dockets(tower_id) values ($1)", [towerId]);

    const updated = await db.query(
      "select public.v1_update_tower_metadata($1,$2,$3,$4,'5C3/5C1-087','1',58.31,$5::jsonb,'Confirmed no Body Extension') as result",
      [towerId, projectId, actorId, "2026-12-03T20:30:49.904491Z", JSON.stringify({ Type: "vsl+3", "Leg A": "3.0", "Leg B": 3, "Leg C": "3", "Leg D": "3", "Body Ext (m)": "0", "Tower Weight (t)": "58.31" })],
    );
    assert.equal(updated.rows[0].result.tower.extra_data["Body Ext (m)"], "0");
    const audit = await db.query("select reason from public.tower_metadata_audit where tower_id=$1", [towerId]);
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0].reason, "Confirmed no Body Extension");

    const current = await db.query("select updated_at from public.towers where id=$1", [towerId]);
    await assert.rejects(db.query(
      "select public.v1_update_tower_metadata($1,$2,$3,$4,'5C3/5C1-087','1',58.31,$5::jsonb,'Structural change attempt')",
      [towerId, projectId, actorId, current.rows[0].updated_at, JSON.stringify({ Type: "VSL+6", "Leg A": "3", "Leg B": "3", "Leg C": "3", "Leg D": "3", "Body Ext (m)": "0", "Tower Weight (t)": "58.31" })],
    ), /TOWER_CONFIGURATION_LOCKED/);
  } finally { await db.close(); }
});
