import type { DailyDocketEditorPayload } from "@/types/daily-dockets";

export type DocketSetupCache = {
  projectId: string;
  crews?: DailyDocketEditorPayload["crews"];
  employees?: DailyDocketEditorPayload["employees"];
  defectIssueTypes?: DailyDocketEditorPayload["defectIssueTypes"];
  resolvedDefaults?: DailyDocketEditorPayload["resolvedDefaults"];
};

export function docketSetupCacheKey(userId: string, projectId: string) {
  return `tttracker:daily-dockets:setup:v1:${userId}:${projectId}`;
}

export function validDocketSetupCache(value: unknown, projectId: string): DocketSetupCache | null {
  if (!value || typeof value !== "object") return null;
  const row = value as DocketSetupCache;
  if (row.projectId !== projectId) return null;
  return {
    projectId,
    crews: validRows(row.crews) ? row.crews : undefined,
    employees: validRows(row.employees) ? row.employees : undefined,
    defectIssueTypes: validRows(row.defectIssueTypes) ? row.defectIssueTypes : undefined,
    resolvedDefaults: row.resolvedDefaults && typeof row.resolvedDefaults === "object" ? row.resolvedDefaults : undefined,
  };
}

function validRows(value: unknown): value is { id: string }[] {
  return Array.isArray(value) && value.every(row => row && typeof row === "object" && typeof row.id === "string" && row.id.length > 0);
}

export function applyDocketSetupCache(payload: DailyDocketEditorPayload, cached: DocketSetupCache): DailyDocketEditorPayload {
  return {
    ...payload,
    crews: cached.crews ?? payload.crews,
    employees: cached.employees ?? payload.employees,
    defectIssueTypes: cached.defectIssueTypes ?? payload.defectIssueTypes,
    resolvedDefaults: cached.resolvedDefaults ?? payload.resolvedDefaults,
  };
}

/** Keep current successful datasets and fill gaps from durable storage. */
export function mergeDocketSetupCaches(current: DocketSetupCache | null, saved: DocketSetupCache): DocketSetupCache {
  return {
    projectId: saved.projectId,
    crews: current?.crews ?? saved.crews,
    employees: current?.employees ?? saved.employees,
    defectIssueTypes: current?.defectIssueTypes ?? saved.defectIssueTypes,
    resolvedDefaults: current?.resolvedDefaults ?? saved.resolvedDefaults,
  };
}

/** Only successful resource responses replace last-known-good datasets. */
export function updatedDocketSetupCache(previous: DocketSetupCache | null, hydrated: DailyDocketEditorPayload): DocketSetupCache {
  const failed = new Set(hydrated.setupFailures || []);
  return {
    projectId: hydrated.project.id,
    crews: failed.has("crews") || !validRows(hydrated.crews) ? previous?.crews : hydrated.crews,
    employees: failed.has("employees") || !validRows(hydrated.employees) ? previous?.employees : hydrated.employees,
    defectIssueTypes: failed.has("defectIssueTypes") || !validRows(hydrated.defectIssueTypes) ? previous?.defectIssueTypes : hydrated.defectIssueTypes,
    resolvedDefaults: hydrated.resolvedDefaults || previous?.resolvedDefaults,
  };
}

export type DocketResourceState = "loading" | "ready" | "empty" | "unavailable";

export function docketResourceState(rows: { active?: boolean | null }[], success: boolean, loading: boolean): DocketResourceState {
  if (loading) return "loading";
  if (rows.some(row => row.active !== false)) return "ready";
  return success ? "empty" : "unavailable";
}

/** Bounds storage, session lookup, HTTP, and response parsing as one stage. */
export function withDocketSetupTimeout<T>(task: Promise<T>, timeoutMs: number, stage: string, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    task,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.();
        reject(new Error(`Daily Docket ${stage} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}
