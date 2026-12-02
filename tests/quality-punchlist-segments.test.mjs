import test from "node:test";
import assert from "node:assert/strict";
import { isPunchlistRowShape, mapPunchlistRows, matchPunchlistTowerSegment, normalizePunchlistLeg, punchlistFilterSection, punchlistFields, suggestPunchlistMapping } from "../lib/quality/punchlist.ts";
import { normalizeQualityLegAssignment } from "../lib/quality/leg.ts";

test("punchlist imports normalize populated legs and preserve an omitted or blank leg as unassigned", () => {
  const mapping = Object.fromEntries(punchlistFields.map(field => [field, field]));
  const rows = mapPunchlistRows([
    { tower: "T1", externalReference: "A-1", defectType: "Crack", description: "Finding", leg: "Leg A" },
    { tower: "T1", externalReference: "A-2", defectType: "Crack", description: "Finding", leg: "" },
    { tower: "T1", externalReference: "A-3", defectType: "Crack", description: "Finding", leg: null },
  ], mapping);
  assert.deepEqual(rows.map(row => row.leg), ["A", "", ""]);
  assert.equal(normalizePunchlistLeg("Leg D"), "D");
  assert.equal(normalizePunchlistLeg(null), "");
});

test("punchlists without a Leg column map as unassigned while required punchlist fields remain mapped", () => {
  const columns = ["Tower", "External Defect Number", "Defect Type", "Description"];
  const mapping = suggestPunchlistMapping(columns);
  assert.equal(mapping.leg, "");
  assert.equal(mapping.tower, "Tower");
  assert.equal(mapping.externalReference, "External Defect Number");
  const [row] = mapPunchlistRows([{ Tower: "T1", "External Defect Number": "A-1", "Defect Type": "Crack", Description: "Finding" }], mapping);
  assert.equal(row.leg, "");
  assert.equal(row.description, "Finding");
});

test("mixed assigned/unassigned punchlists retain each leg independently", () => {
  const mapping = { tower: "Tower", externalReference: "Ref", defectType: "Type", description: "Finding", leg: "Leg" };
  const rows = mapPunchlistRows([
    { Tower: "T1", Ref: "1", Type: "Crack", Finding: "One", Leg: "A" },
    { Tower: "T1", Ref: "2", Type: "Crack", Finding: "Two", Leg: null },
    { Tower: "T1", Ref: "3", Type: "Crack", Finding: "Three", Leg: "Leg C" },
  ], mapping);
  assert.deepEqual(rows.map(row => row.leg), ["A", "", "C"]);
});

test("punchlist import canonicalizes reversed/separated combinations and leaves invalid values for row validation", () => {
  const mapping = { tower: "Tower", externalReference: "Ref", defectType: "Type", description: "Finding", leg: "Leg" };
  const rows = mapPunchlistRows([
    { Tower: "T1", Ref: "1", Type: "Crack", Finding: "One", Leg: "DA" },
    { Tower: "T1", Ref: "2", Type: "Crack", Finding: "Two", Leg: "Leg A and D" },
    { Tower: "T1", Ref: "3", Type: "Crack", Finding: "Three", Leg: "AE" },
  ], mapping);
  assert.deepEqual(rows.map(row => row.leg), ["AD", "AD", "AE"]);
  assert.throws(() => normalizeQualityLegAssignment("AE"), /Use Leg A, B, C or D/);
});

test("API row shape accepts missing or null Leg while preserving other mapped-field validation", () => {
  const requiredShape = Object.fromEntries(punchlistFields.filter(field => field !== "leg").map(field => [field, ""]));
  assert.equal(isPunchlistRowShape(requiredShape), true);
  assert.equal(isPunchlistRowShape({ ...requiredShape, leg: null }), true);
  assert.equal(isPunchlistRowShape({ ...requiredShape, leg: 42 }), false);
  const missingDescription = { ...requiredShape };
  delete missingDescription.description;
  assert.equal(isPunchlistRowShape(missingDescription), false);
});

test("Punchlist source section remains the filter label while canonical segment stays separate", () => {
  assert.equal(punchlistFilterSection({
    source_type: "punchlist",
    tower_segment: "+0m Leg Extension",
    source_payload: { sourceSection: "Leg Extension", segment: "+0m Leg Extension" },
  }), "Leg Extension");
  assert.equal(punchlistFilterSection({ source_type: "manual", tower_segment: "+3m Leg Extension" }), "+3m Leg Extension");
});

test("legacy Punchlist imports keep their original section filter label", () => {
  assert.equal(punchlistFilterSection({
    source_type: "punchlist",
    tower_segment: "Leg Extension",
    source_payload: { segment: "Leg Extension" },
  }), "Leg Extension");
});

test("ambiguous source sections are not forced to a tower segment", () => {
  assert.equal(matchPunchlistTowerSegment("Leg Extension", ["+0m Leg Extension", "+3m Leg Extension", "Common Body"]), null);
});

test("an unambiguous source section maps to the one canonical tower segment", () => {
  assert.equal(matchPunchlistTowerSegment("Leg Extension", ["+0m Leg Extension", "Common Body"]), "+0m Leg Extension");
  assert.equal(matchPunchlistTowerSegment("Common Body", ["+0m Leg Extension", "Common Body"]), "Common Body");
});
