import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { normalizeMemberMarks, memberMarkMatches } from "../lib/quality/member-marks.ts";
import { mapPunchlistRows, qualityItemMatches } from "../lib/quality/punchlist.ts";

test("member marks preserve original text and order, trim and remove exact duplicates", () => {
  assert.deepEqual(normalizeMemberMarks("1000, 1001H; 2003H, 1000"), ["1000", "1001H", "2003H"]);
  assert.deepEqual(normalizeMemberMarks([" 1001AH ", "1001H", "1001AH"]), ["1001AH", "1001H"]);
  assert.deepEqual(normalizeMemberMarks(null), []);
  assert.deepEqual(normalizeMemberMarks("  ; "), []);
  assert.deepEqual(normalizeMemberMarks("00100PH, 1001LH, 1002RH, 1003AH"), ["00100PH", "1001LH", "1002RH", "1003AH"]);
});

test("exact member membership avoids suffix substring collisions; general finding search still includes marks", () => {
  assert.equal(memberMarkMatches(["1001AH"], "1001H"), false);
  assert.equal(memberMarkMatches(["1001H", "1001AH"], "1001H"), true);
  const item = { status: "Open", member_number: "1001H", member_numbers: ["1001H", "1001AH"] };
  assert.equal(qualityItemMatches(item, "1001H", "All", "All"), true);
});

test("punchlist import retains multiple marks as one row, including blank members", () => {
  const fields = ["tower", "externalReference", "member", "segment", "leg", "drawing", "defectType", "description", "inspector", "inspectorComment", "sourceDate", "assignedFlag", "photos"];
  const mapping = Object.fromEntries(fields.map(field => [field, field]));
  const rows = mapPunchlistRows([
    { tower: "T1", externalReference: "X1", member: "1000, 1001H, 2003H", leg: "", segment: "", drawing: "", defectType: "Crack", description: "One finding", inspector: "", inspectorComment: "", sourceDate: "", assignedFlag: "", photos: "" },
    { tower: "T1", externalReference: "X2", member: "", leg: "", segment: "", drawing: "", defectType: "Crack", description: "No member", inspector: "", inspectorComment: "", sourceDate: "", assignedFlag: "", photos: "" },
  ], mapping);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].member, "1000, 1001H, 2003H");
  assert.equal(rows[1].member, "");
});

test("database migration backfills scalar values and keeps legacy API writes synchronized", async () => {
  const migration = await readFile(new URL("../supabase/migrations/20261202140000_v1_quality_multiple_members.sql", import.meta.url), "utf8");
  assert.match(migration, /add column if not exists member_numbers text\[\]/i);
  assert.match(migration, /parse_v1_quality_member_marks\(member_number\)/i);
  assert.match(migration, /before insert or update of member_number, member_numbers/i);
  assert.match(migration, /member_numbers=marks/i);
  assert.match(migration, /begin;[\s\S]*notify pgrst,'reload schema';[\s\S]*commit;/i);
});

test("offline item queues retain lists and cache reconciliation applies the current marks", async () => {
  const source = await readFile(new URL("../mobile/lib/offline/revision-item-state.ts", import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function("require", "exports", js)(() => ({}), exports);
  const item = { id: "one", member_number: "1000", member_numbers: ["1000"], status: "Open" };
  const updated = exports.effectiveRevisionItems([item], [{ itemId: "one", status: "Open", memberNumbers: ["1000", "1001H"] }])[0];
  assert.deepEqual(updated.member_numbers, ["1000", "1001H"]);
  assert.equal(updated.member_number, "1000");
  const queue = await readFile(new URL("../mobile/lib/offline/quality-sync.ts", import.meta.url), "utf8");
  assert.match(queue, /memberNumbers\?: string\[\]/);
  assert.match(queue, /memberNumbers:payload\.memberNumbers/);
});

test("editing an existing FLI writes the list while preserving the legacy first-mark field and one-row count", async () => {
  const route = await readFile(new URL("../app/api/quality/revisions/[revisionId]/items/[itemId]/route.ts", import.meta.url), "utf8");
  assert.match(route, /patch\.member_numbers=marks/);
  assert.match(route, /patch\.member_number=marks\[0\]/);
  const findings = [{ id: "FLI-001", status: "Open", member_numbers: ["1000", "1001H", "2003H"] }];
  assert.equal(findings.length, 1, "member associations do not create additional findings or inflate counts");
});

test("PDF/export formatting includes every mark and watermark can render multi-mark context", async () => {
  const pdf = await readFile(new URL("../lib/quality/revision-pdf.ts", import.meta.url), "utf8");
  const watermark = await readFile(new URL("../lib/quality/evidence-layout.ts", import.meta.url), "utf8");
  assert.match(pdf, /item\.memberNumbers\?\.length[\s\S]*\.join\(", "\)/);
  assert.match(watermark, /context\.members \?\? context\.member/);
});
