"use client";

import { useMemo, useState } from "react";
import TowerMetadataEditor from "@/components/towers/TowerMetadataEditor";
import { createSupabaseBrowser } from "@/lib/supabase";
import { buildBodyExtensionReviewRows, type BodyExtensionReviewRow } from "@/lib/towers/body-extension-review";
import type { ResolvedTowerProgress } from "@/lib/dockets/tower-progress";

type Tower = {
  id: string;
  name?: string | null;
  line?: string | null;
  extra_data?: Record<string, unknown> | null;
  updated_at?: string | null;
};
type Docket = {
  id: string; tower_id?: string | null; approval_status?: string | null; deleted_at?: string | null;
  progress_model?: string | null; raw_manhours?: number | null; production_manhours?: number | null;
};
type History = {
  docket_id: string; tower_id: string | null; progress_model?: string | null; section_code?: string | null;
  section_label?: string | null; assembly_overall?: number | string | null; assembly_today?: number | string | null;
  assembled_qty?: number | string | null; erection_overall?: number | string | null;
  erection_today?: number | string | null; erected_qty?: number | string | null;
};
type Labour = { docket_id: string; total_hours?: number | null; production_hours?: number | null };

function label(tower: Tower) {
  return tower.name || tower.line || "Unnamed tower";
}
function number(value: unknown) {
  const parsed = Number(value || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}
function format(value: number | null, digits = 2) {
  return value == null ? "—" : value.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
function progress(value: ResolvedTowerProgress) {
  return `A ${value.assemblyPercent}% · E ${value.erectionPercent}% · Overall ${value.totalProgressPercent}%`;
}
function metricSet(row: BodyExtensionReviewRow, key: "currentMetrics" | "includedMetrics" | "excludedMetrics") {
  const metrics = row[key];
  return `${format(metrics.completedTonnes)} t · ${format(metrics.rawMhPerTonne)} Raw MH/t · ${format(metrics.productionMhPerTonne)} Production MH/t`;
}

export default function TowerBodyExtensionReview({
  projectId,
  towers,
  canEdit,
  onTowerUpdated,
}: {
  projectId: string;
  towers: Tower[];
  canEdit: boolean;
  onTowerUpdated: (tower: Tower) => void;
}) {
  const supabase = useMemo(() => createSupabaseBrowser(), []);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reviewRows, setReviewRows] = useState<BodyExtensionReviewRow[]>([]);
  const [reviewTowers, setReviewTowers] = useState<Tower[]>(towers);

  async function loadReviewData(sourceTowers = reviewTowers) {
    setLoading(true);
    setError("");
    try {
      const { data: docketData, error: docketError } = await supabase.from("tower_daily_dockets")
        .select("id,tower_id,approval_status,deleted_at,progress_model,raw_manhours,production_manhours")
        .eq("project_id", projectId).is("deleted_at", null);
      if (docketError) throw new Error(`Project dockets could not be loaded: ${docketError.message}`);
      const dockets = (docketData || []) as Docket[];
      const towerIds = sourceTowers.map((tower) => tower.id);
      const history: History[] = [];
      for (let start = 0; start < towerIds.length; start += 200) {
        for (let offset = 0; ; offset += 1000) {
          const { data, error: historyError } = await supabase.from("tower_docket_progress").select("*")
            .in("tower_id", towerIds.slice(start, start + 200)).order("tower_id").order("docket_id").range(offset, offset + 999);
          if (historyError) throw new Error(`Project progress rows could not be loaded: ${historyError.message}`);
          const page = (data || []) as History[];
          history.push(...page);
          if (page.length < 1000) break;
        }
      }

      const ids = dockets.map((docket) => docket.id);
      const labour: Labour[] = [];
      let labourLoaded = ids.length === 0;
      for (const table of ["tower_docket_labour", "tower_daily_docket_labour", "tower_daily_docket_labour_rows"]) {
        if (labourLoaded) break;
        const candidate: Labour[] = [];
        let valid = true;
        for (let start = 0; start < ids.length; start += 200) {
          for (let offset = 0; ; offset += 1000) {
            const { data, error: labourError } = await supabase.from(table).select("docket_id,total_hours,production_hours")
              .in("docket_id", ids.slice(start, start + 200)).range(offset, offset + 999);
            if (labourError) { valid = false; break; }
            const page = (data || []) as Labour[];
            candidate.push(...page);
            if (page.length < 1000) break;
          }
          if (!valid) break;
        }
        if (valid) { labour.push(...candidate); labourLoaded = true; }
      }

      const rawByDocket = new Map<string, number>();
      const productionByDocket = new Map<string, number>();
      for (const row of labour) {
        rawByDocket.set(row.docket_id, (rawByDocket.get(row.docket_id) || 0) + number(row.total_hours));
        productionByDocket.set(row.docket_id, (productionByDocket.get(row.docket_id) || 0) + number(row.production_hours));
      }
      const rawHoursByTower = new Map<string, number>();
      const productionHoursByTower = new Map<string, number>();
      for (const tower of sourceTowers) {
        const rows = dockets.filter((docket) => docket.tower_id === tower.id && !docket.deleted_at && docket.approval_status !== "deleted");
        const rawTotal = rows.reduce((sum, docket) => sum + number(docket.raw_manhours), 0);
        const productionTotal = rows.reduce((sum, docket) => sum + number(docket.production_manhours), 0);
        rawHoursByTower.set(tower.id, rawTotal > 0 ? rawTotal : rows.reduce((sum, docket) => sum + (rawByDocket.get(docket.id) || 0), 0));
        productionHoursByTower.set(tower.id, productionTotal > 0 ? productionTotal : rows.reduce((sum, docket) => sum + (productionByDocket.get(docket.id) || 0), 0));
      }
      setReviewRows(buildBodyExtensionReviewRows({ towers: sourceTowers, dockets, history, rawHoursByTower, productionHoursByTower }));
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Body Extension review data could not be loaded.");
      setReviewRows([]);
    } finally {
      setLoading(false);
    }
  }

  function openReview() {
    setReviewTowers(towers);
    setOpen(true);
    void loadReviewData(towers);
  }

  function handleSaved(updated: Tower) {
    setReviewTowers((current) => current.map((tower) => tower.id === updated.id ? { ...tower, ...updated } : tower));
    onTowerUpdated(updated);
    const next = reviewTowers.map((tower) => tower.id === updated.id ? { ...tower, ...updated } : tower);
    setReviewTowers(next);
    void loadReviewData(next);
  }

  const unresolvedCount = reviewRows.filter((row) => row.configuration === "unconfirmed").length;
  const conflictCount = reviewRows.filter((row) => row.configuration === "conflict").length;

  return <>
    <button type="button" onClick={openReview} className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-semibold text-amber-900 hover:bg-amber-100">
      Review Body Extension Configuration
    </button>
    {open ? <div className="fixed inset-0 z-[90] flex justify-end bg-slate-950/40" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="be-review-title" className="flex h-full w-full max-w-5xl flex-col bg-slate-50 shadow-2xl">
        <header className="flex items-start justify-between gap-4 border-b bg-white px-5 py-4">
          <div><h2 id="be-review-title" className="text-xl font-bold text-slate-900">Body Extension Configuration Review</h2><p className="mt-1 text-sm text-slate-600">Project-scoped review only. Missing progress rows do not establish that a Body Extension is absent.</p></div>
          <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="rounded-lg px-3 py-2 text-slate-500 hover:bg-slate-100">Close</button>
        </header>
        <div className="flex-1 space-y-4 overflow-y-auto p-4 md:p-6">
          {loading ? <p className="rounded-xl border bg-white p-4 text-sm text-slate-600">Loading project review data…</p> : null}
          {error ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}<button type="button" onClick={() => void loadReviewData()} className="ml-3 font-bold underline">Retry</button></div> : null}
          {!loading && !error ? <p className="rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">{unresolvedCount} unconfirmed · {conflictCount} explicit-zero conflicts. Positively configured towers are not listed unless a conflict exists.</p> : null}
          {!loading && !error && reviewRows.length === 0 ? <div className="rounded-xl border bg-white p-8 text-center text-slate-600">No unconfirmed configurations or explicit-zero conflicts were found in this project.</div> : null}
          {reviewRows.map((row) => {
            const tower = row.tower as Tower;
            return <article key={tower.id} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div><h3 className="font-bold text-slate-900">{label(tower)}</h3><p className="text-sm text-slate-600">{String(tower.extra_data?.Type || tower.extra_data?.type || "Type not recorded")} · {format(row.weightTonnes)} t · {row.configuration === "conflict" ? "Configured 0 m; BE progress rows exist" : "BE configuration unconfirmed"}</p></div>
                {canEdit ? <TowerMetadataEditor projectId={projectId} tower={tower} onSaved={handleSaved} /> : null}
              </div>
              {row.configuration === "conflict" ? <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">{row.beProgressRows} persisted BE section row(s) are associated with this tower. Review the configuration and records; nothing was changed.</p> : <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">No BE configuration is confirmed. Missing BE progress is not treated as evidence that BE is absent.</p>}
              <div className="grid gap-2 text-sm md:grid-cols-3">
                <Metric title="Current" progress={progress(row.current)} metrics={metricSet(row, "currentMetrics")} />
                <Metric title="Simulation: BE included" progress={progress(row.included)} metrics={metricSet(row, "includedMetrics")} />
                <Metric title="Simulation: BE excluded" progress={progress(row.excluded)} metrics={metricSet(row, "excludedMetrics")} />
              </div>
              <p className="text-xs text-slate-500">MH totals used: {format(row.rawManhours)} Raw MH · {format(row.productionManhours)} Production MH. Simulations change only the BE applicability input in memory.</p>
            </article>;
          })}
        </div>
      </section>
    </div> : null}
  </>;
}

function Metric({ title, progress: progressText, metrics }: { title: string; progress: string; metrics: string }) {
  return <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
    <div className="text-xs font-bold uppercase tracking-wide text-slate-500">{title}</div>
    <div className="mt-1 font-semibold text-slate-900">{progressText}</div>
    <div className="mt-1 text-xs text-slate-600">{metrics}</div>
  </div>;
}
