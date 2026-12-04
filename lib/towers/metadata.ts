export type TowerMetadataDraft = {
  name: string;
  line: string;
  towerType: string;
  legA: string;
  legB: string;
  legC: string;
  legD: string;
  bodyExtension: string;
  height: string;
  weightTonnes: string;
};

export type TowerStructuralField = "towerType" | "legA" | "legB" | "legC" | "legD" | "height";
const STRUCTURAL_FIELDS: TowerStructuralField[] = ["towerType", "legA", "legB", "legC", "legD", "height"];

const RESERVED = new Set([
  "type", "tower type", "tower_type", "leg a", "leg_a", "leg b", "leg_b",
  "leg c", "leg_c", "leg d", "leg_d", "body ext (m)", "body ext",
  "body_ext", "body extension", "tower height (m)", "tower height",
  "tower_height", "height", "tower weight (t)", "tower weight", "tower_weight",
  "towerweight", "structure total weights", "structure total weight", "weight",
  "total_weight", "steel weight",
  "body extension", "body extensions", "body extension height", "body extension length",
  "body extension qty", "body extension required", "body ext.", "body_ext_m",
  "body_extension", "body_extensions", "body_extension_height", "be", "be height",
  "has body extension", "has_body_extension",
]);

function text(value: unknown) {
  return value == null ? "" : String(value).trim();
}

function first(extra: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    const match = Object.keys(extra).find((candidate) => candidate.trim().toLowerCase() === key.trim().toLowerCase());
    const value = match === undefined ? undefined : extra[match];
    if (value != null && String(value).trim() !== "") return String(value);
  }
  return "";
}

export function towerMetadataDraft(name: string | null, line: string | null, extraData: Record<string, unknown> | null): TowerMetadataDraft {
  const extra = extraData ?? {};
  const knownWeight = first(extra, ["Tower Weight (t)", "Tower Weight", "tower_weight", "towerweight", "structure total weight", "structure total weights", "weight", "total_weight", "steel weight"]);
  const legacyWeight = knownWeight || Object.entries(extra).find(([key, value]) =>
    value != null && (key.toLowerCase().includes("weight") || key.toLowerCase().includes("mass")),
  )?.[1];
  const weight = legacyWeight == null ? "" : String(legacyWeight);
  const match = weight.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  const bodyExtensionValue = first(extra, ["Body Ext (m)", "BODY EXT (M)", "Body Ext", "Body Ext.", "body_ext", "body_ext_m", "Body Extension", "Body Extensions", "Body Extension Height", "Body Extension Length", "Body Extension Qty", "Body Extension Required", "body extension", "body_extension", "body_extensions", "body_extension_height", "BE", "BE Height", "has_body_extension"]);
  const bodyExtension = /^(true|yes|y|included)$/i.test(bodyExtensionValue)
    ? "Included"
    : /^(false|no|n|none|nil|not required|not included)$/i.test(bodyExtensionValue)
      ? "0"
      : bodyExtensionValue;
  return {
    name: text(name), line: text(line),
    towerType: first(extra, ["Type", "type", "tower_type", "Tower Type", "tower type"]),
    legA: first(extra, ["Leg A", "leg_a"]), legB: first(extra, ["Leg B", "leg_b"]),
    legC: first(extra, ["Leg C", "leg_c"]), legD: first(extra, ["Leg D", "leg_d"]),
    bodyExtension,
    height: first(extra, ["Tower Height (m)", "Tower Height", "tower_height", "height"]),
    weightTonnes: match ? String(Number(match[0])) : "",
  };
}

/** Use server-current structure for fields the editor did not change.
 * This prevents stale page metadata from being resent as a real edit while
 * preserving explicit user changes for the RPC to validate and lock. */
export function mergeUnchangedTowerStructure(
  submitted: TowerMetadataDraft,
  current: TowerMetadataDraft,
  editedFields: unknown,
): TowerMetadataDraft {
  if (!Array.isArray(editedFields)) return submitted;
  const edited = new Set(editedFields.filter((field): field is TowerStructuralField =>
    typeof field === "string" && STRUCTURAL_FIELDS.includes(field as TowerStructuralField),
  ));
  return {
    ...submitted,
    towerType: edited.has("towerType") ? submitted.towerType : current.towerType,
    legA: edited.has("legA") ? submitted.legA : current.legA,
    legB: edited.has("legB") ? submitted.legB : current.legB,
    legC: edited.has("legC") ? submitted.legC : current.legC,
    legD: edited.has("legD") ? submitted.legD : current.legD,
    height: edited.has("height") ? submitted.height : current.height,
  };
}

export function parseTowerWeightTonnes(value: unknown): number | null {
  if (value == null || (typeof value === "string" && value.trim() === "")) return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error("Tower weight must be a non-negative number of tonnes.");
  return parsed;
}

export function buildTowerExtraData(current: Record<string, unknown> | null, draft: TowerMetadataDraft, weightTonnes: number | null) {
  const next = Object.fromEntries(Object.entries(current ?? {}).filter(([key]) => {
    const normalized = key.trim().toLowerCase();
    return !RESERVED.has(normalized) && !normalized.includes("weight") && !normalized.includes("mass");
  }));
  const set = (key: string, value: string) => { if (value.trim()) next[key] = value.trim(); };
  set("Type", draft.towerType);
  set("Leg A", draft.legA); set("Leg B", draft.legB); set("Leg C", draft.legC); set("Leg D", draft.legD);
  set("Body Ext (m)", draft.bodyExtension); set("Tower Height (m)", draft.height);
  if (weightTonnes !== null) next["Tower Weight (t)"] = String(weightTonnes);
  return next;
}

