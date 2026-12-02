const LEG_ORDER = ["A", "B", "C", "D"] as const;

/** Normalize a leg assignment to a unique, alphabetically ordered combination. */
export function normalizeQualityLegAssignment(value: unknown): string | null {
  const source = String(value ?? "").trim();
  if (!source) return null;
  const letters = source
    .replace(/\bleg\b/gi, "")
    .replace(/\band\b/gi, "")
    .replace(/[\s,/&-]/g, "")
    .toUpperCase();
  if (!letters || !/^[ABCD]+$/.test(letters)) throw new Error("Use Leg A, B, C or D (you can select more than one).");
  const selected = new Set(letters);
  return LEG_ORDER.filter(leg => selected.has(leg)).join("");
}

export function qualityLegLabel(value: unknown): string {
  const assignment = normalizeQualityLegAssignment(value);
  if (!assignment) return "Leg: Not Assigned";
  const legs = [...assignment];
  if (legs.length === 1) return `Leg ${legs[0]}`;
  return `Legs ${legs.slice(0, -1).join(", ")} & ${legs[legs.length - 1]}`;
}

export function qualityLegIncludes(value: unknown, selected: string): boolean {
  if(!["A","B","C","D"].includes(selected))return false;
  try{return Boolean(normalizeQualityLegAssignment(value)?.includes(selected));}catch{return false;}
}

export function toggleQualityLeg(value: unknown, selected: string): string | null {
  const assignment = normalizeQualityLegAssignment(value);
  if (!LEG_ORDER.includes(selected as typeof LEG_ORDER[number])) throw new Error("Unknown tower leg.");
  const next = new Set(assignment || "");
  if (next.has(selected)) next.delete(selected);
  else next.add(selected);
  return next.size ? LEG_ORDER.filter(leg => next.has(leg)).join("") : null;
}
