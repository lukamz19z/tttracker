/** Normalize member marks without interpreting or rewriting manufacturer suffixes. */
export function normalizeMemberMarks(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of values) {
    if (entry === null || entry === undefined) continue;
    for (const part of String(entry).split(/[;,]/)) {
      const mark = part.trim();
      if (!mark || seen.has(mark)) continue;
      seen.add(mark);
      result.push(mark);
    }
  }
  return result;
}

export function memberMarksFromRecord(record: { member_numbers?: unknown; member_number?: unknown }): string[] {
  const current = normalizeMemberMarks(record.member_numbers);
  return current.length ? current : normalizeMemberMarks(record.member_number);
}

export function memberMarksLabel(value: unknown, empty = "Not Assigned"): string {
  const marks = normalizeMemberMarks(value);
  if (!marks.length) return empty;
  return marks.length === 1 ? marks[0] : marks.join(", ");
}

export function memberMarkMatches(value: unknown, query: string): boolean {
  const normalizedQuery = query.trim();
  return Boolean(normalizedQuery && normalizeMemberMarks(value).includes(normalizedQuery));
}
