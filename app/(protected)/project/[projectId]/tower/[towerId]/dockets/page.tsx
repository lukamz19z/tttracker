"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { createSupabaseBrowser } from "@/lib/supabase";
import TowerHeader from "@/components/towers/TowerHeader";
import { resolveDocketWorkflowStatus, docketStatusLabel } from "@/lib/dockets/approval-workflow";
import { loadTowerProgressForTowers, resolveTowerProgress, type ResolvedTowerProgress } from "@/lib/dockets/tower-progress";
import {
  calculateProgressTotals,
  normalizeWorkerName,
  shouldUseLegacyWorkerDelayFallback,
  type LegacyProgressCalculationRow,
  type SectionV2CalculationRow,
} from "@/lib/dockets/calculations";

type TowerRecord = {
  id: string;
  name?: string | null;
  project_id?: string | null;
  line?: string | null;
  status?: string | null;
  progress?: number | null;
  extra_data?: Record<string, unknown> | null;
};

type ProjectTowerOption = {
  id: string;
  name: string;
};

type DocketRecord = {
  id: string;
  project_id: string;
  tower_id: string;
  docket_date: string | null;
  crew: string | null;
  leading_hand: string | null;
  weather: string | null;
  rate_type?: string | null;
  assembly_percent?: number | null;
  erection_percent?: number | null;
  raw_manhours?: number | null;
  production_manhours?: number | null;
  bc_rep_name?: string | null;
  client_rep_name?: string | null;
  signed_date?: string | null;
  docket_file_url?: string | null;
  delays_comments?: string | null;
  sharepoint_sync_status?: string | null;
  sharepoint_web_url?: string | null;
  pdf_file_name?: string | null;
  progress_model?: string | null;
  approval_status?: string | null;
  draft_sharepoint_web_url?: string | null;
  final_sharepoint_web_url?: string | null;
  final_email_sent_at?: string | null;
  final_delivery_error?: string | null;
  final_pdf_file_name?: string | null;
  approval_revision?: number | null;
  correction_state?: boolean | null;
  correction_reason?: string | null;
  correction_previous_revision?: number | null;
  internal_review_required_at_submission?: boolean | null;
  bc_approved_name?: string | null;
  client_approved_name?: string | null;
};

type LabourRow = {
  docket_id: string;
  worker_name?: string | null;
  total_hours: number | null;
  production_hours?: number | null;
  prestart_minutes?: number | null;
  lunch_minutes?: number | null;
  travel_in_minutes?: number | null;
  travel_out_minutes?: number | null;
  mobilisation_hours?: number | null;
  delay_hours?: number | null;
};

type DelayRow = {
  docket_id: string;
  delay_type: string | null;
  delay_hours: number | null;
  applies_to: string | null;
  worker_names: string[] | null;
};

type PlantRow = {
  docket_id: string;
  total_hours: number | null;
  plant_name?: string | null;
  plant_type?: string | null;
  asset_number?: string | null;
};

type MaterialEventItem = {
  id: string;
  event_id: string;
  item_reference?: string | null;
  item_description?: string | null;
  quantity?: number | null;
  unit?: string | null;
};

type MaterialEvent = {
  id: string;
  docket_id: string | null;
  tower_id: string;
  event_type: string;
  source_tower_id?: string | null;
  destination_tower_id?: string | null;
  affected_work?: boolean | null;
  work_outcome?: string | null;
  affected_activity?: string | null;
  affected_section?: string | null;
  impact_ongoing?: boolean | null;
  current_effect?: string | null;
  notes?: string | null;
  items?: MaterialEventItem[] | null;
};

type ProgressRecord = {
  docket_id: string;
  tower_id?: string | null;
  progress_model?: string | null;
  section_code?: string | null;
  section_label?: string | null;
  assembled_qty?: number | null;
  erected_qty?: number | null;
  assembly_today?: number | null;
  assembly_overall?: number | null;
  erection_today?: number | null;
  erection_overall?: number | null;
  assembly_weight?: number | null;
  erection_weight?: number | null;
};

type HourAllocationRecord = {
  docket_id: string;
  target_tower_id: string;
  allocation_type?: string | null;
  activity?: string | null;
  hours: number | null;
  worker_names: string[] | null;
};

type DocketTotals = {
  raw: number;
  production: number;
  towerProduction: number;
  lunch: number;
  travel: number;
  prestartHours: number;
  delay: number;
  delayEvents: number;
  plant: number;
  workers: number;
};

type MobilisationSummary = {
  enabled: boolean;
  fromTowerId: string;
  toTowerId: string;
  status: string;
  progress: number;
  startedDate: string;
  targetDate: string;
  completedDate: string;
  notes: string;
};

type MaterialSummary = {
  issues: number;
  excess: number;
  affectedWork: number;
  ongoing: number;
  issueItems: MaterialEventItem[];
  excessItems: MaterialEventItem[];
};

function safeNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function formatNumber(value: number): string {
  return value.toFixed(2);
}

function allocationManhours(row: HourAllocationRecord): number {
  const workers = Array.isArray(row.worker_names) ? row.worker_names.length : 0;
  return safeNumber(row.hours, 0) * Math.max(workers, 1);
}

function progressForRows(rows: ProgressRecord[]) {
  if (!rows.length) return null;

  const model =
    rows.some((row) => row.progress_model === "section_v2") ||
    rows.some(
      (row) =>
        Boolean(row.section_code) &&
        (row.assembly_today !== undefined || row.erection_today !== undefined),
    )
      ? "section_v2"
      : "legacy";

  const hasBodyExtension =
    model !== "section_v2" ||
    rows.some((row) => String(row.section_code || "").toUpperCase() === "BE");

  return calculateProgressTotals({
    progressModel: model,
    sectionV2Rows: rows.map((row) => ({
      section_code: row.section_code || "",
      section_label: row.section_label || row.section_code || "Section",
      assembly_today:
        row.assembly_today !== undefined
          ? row.assembly_today
          : row.assembled_qty,
      erection_today:
        row.erection_today !== undefined
          ? row.erection_today
          : row.erected_qty,
      assembly_weight: row.assembly_weight,
      erection_weight: row.erection_weight,
    })) as SectionV2CalculationRow[],
    legacyRows: rows.map((row) => ({
      section_label: row.section_label || row.section_code || "Section",
      assembled_qty: row.assembled_qty,
      erected_qty: row.erected_qty,
    })) as LegacyProgressCalculationRow[],
    hasBodyExtension,
  });
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "No date";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-AU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString("en-AU", { day: "2-digit", month: "short" });
}

function getAssembly(docket: DocketRecord): number {
  return Math.round(safeNumber(docket.assembly_percent, 0));
}

function getErection(docket: DocketRecord): number {
  return Math.round(safeNumber(docket.erection_percent, 0));
}

function getProgress(docket: DocketRecord): number {
  return Math.round(getAssembly(docket) * 0.5 + getErection(docket) * 0.5);
}

function getStatus(docket: DocketRecord): string {
  return resolveDocketWorkflowStatus(docket);
}
function getStatusLabel(status: string) {
  const labels: Record<WorkflowStatus, string> = {
    legacy: "In Progress",
    legacy_final: "Approved",
    draft: "In Progress",
    submitted_bc: "Pending Internal Review",
    bc_changes_requested: "Changes Required",
    client_pending: "Pending Client Approval",
    client_changes_requested: "Changes Required",
    final: "Final",
  };

  return labels[status as WorkflowStatus] || docketStatusLabel(status);
}
type WorkflowStatus = "legacy"|"legacy_final"|"draft"|"submitted_bc"|"bc_changes_requested"|"client_pending"|"client_changes_requested"|"final";

function getStatusClasses(status: string) {
  if (status === "final" || status === "legacy_final") {
    return "bg-emerald-50 text-emerald-700 border-emerald-200";
  }

  if (status === "submitted_bc" || status === "client_pending") {
    return "bg-blue-50 text-blue-700 border-blue-200";
  }

  if (status === "bc_changes_requested" || status === "client_changes_requested") {
    return "bg-amber-50 text-amber-800 border-amber-200";
  }

  return "bg-slate-100 text-slate-700 border-slate-200";
}

function getSharePointClasses(status: string | null | undefined) {
  if (status === "published") return "bg-emerald-50 text-emerald-700 border-emerald-200";
  if (status === "publishing") return "bg-blue-50 text-blue-700 border-blue-200";
  if (status === "failed") return "bg-rose-50 text-rose-700 border-rose-200";
  return "bg-slate-50 text-slate-600 border-slate-200";
}

function getSharePointLabel(status: string | null | undefined) {
  if (status === "published") return "Final PDF";
  if (status === "publishing") return "Preparing PDF";
  if (status === "failed") return "PDF Error";
  return "PDF Pending";
}

function buildTowerStatus(progress: number) {
  if (progress >= 100) return "Complete";
  if (progress > 0) return "In Progress";
  return "Not Started";
}

function parseMobilisation(delaysComments: string | null | undefined): MobilisationSummary {
  const line = String(delaysComments || "")
    .split("\n")
    .find((entry) => entry.startsWith("MOBILISATION|"));

  if (!line) {
    return {
      enabled: false,
      fromTowerId: "",
      toTowerId: "",
      status: "",
      progress: 0,
      startedDate: "",
      targetDate: "",
      completedDate: "",
      notes: "",
    };
  }

  const values = Object.fromEntries(
    line
      .split("|")
      .slice(1)
      .map((part) => {
        const [key, ...rest] = part.split("=");
        return [key, rest.join("=")];
      }),
  );

  return {
    enabled: true,
    fromTowerId: values.from || "",
    toTowerId: values.to || "",
    status: values.status || "",
    progress: Math.max(0, Math.min(100, safeNumber(values.progress, 0))),
    startedDate: values.started || "",
    targetDate: values.target || "",
    completedDate: values.completed || "",
    notes: values.notes || "",
  };
}

function mobilisationStatusLabel(status: string) {
  const labels: Record<string, string> = {
    planning: "Planning",
    packing: "Packing",
    demobilising: "Demobilising",
    in_transit: "In Transit",
    mobilising: "Mobilising",
    setup: "Setting Up",
    complete: "Complete",
  };
  return labels[status] || status || "Mobilising";
}

function materialEventLabel(type: string) {
  const labels: Record<string, string> = {
    missing: "Missing",
    found_received: "Found / Received",
    taken_from_another_tower: "Taken from Tower",
    sent_to_another_tower: "Sent to Tower",
    damaged_incorrect: "Damaged / Incorrect",
    excess: "Excess",
  };
  return labels[type] || type;
}

function workOutcomeLabel(value: string | null | undefined) {
  const labels: Record<string, string> = {
    stopped_work: "Couldn’t continue",
    slowed_down: "Slowed down",
    changed_sequence: "Resequenced",
    minor_impact: "Minor impact",
  };
  return value ? labels[value] || value : "—";
}

function itemLabel(item: MaterialEventItem) {
  const qty = safeNumber(item.quantity, 1);
  const qtyPrefix = qty !== 1 || item.unit ? `${qty}${item.unit ? ` ${item.unit}` : ""} × ` : "";
  return `${qtyPrefix}${item.item_reference || "Unlisted item"}`;
}

export default function TowerDocketsPage() {
  const supabase = useMemo(() => createSupabaseBrowser(), []);
  const params = useParams();

  const projectId = params.projectId as string;
  const towerId = params.towerId as string;

  const [tower, setTower] = useState<TowerRecord | null>(null);
  const [projectTowers, setProjectTowers] = useState<ProjectTowerOption[]>([]);
  const [dockets, setDockets] = useState<DocketRecord[]>([]);
  const [labourRows, setLabourRows] = useState<LabourRow[]>([]);
  const [delayRows, setDelayRows] = useState<DelayRow[]>([]);
  const [plantRows, setPlantRows] = useState<PlantRow[]>([]);
  const [materialEvents, setMaterialEvents] = useState<MaterialEvent[]>([]);
  const [progressRows, setProgressRows] = useState<ProgressRecord[]>([]);
  const [currentTowerProgress, setCurrentTowerProgress] = useState<ResolvedTowerProgress | null>(null);
  const [hourAllocations, setHourAllocations] = useState<HourAllocationRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [openDocketId, setOpenDocketId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [deletingDocketId, setDeletingDocketId] = useState<string | null>(null);
  const [workflowBusyId, setWorkflowBusyId] = useState<string | null>(null);
  const [canReviewBc, setCanReviewBc] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);

    try {
      const [
        { data: towerData },
        { data: projectTowerData },
        primaryDocketResult,
        progressReferenceResult,
        allocationReferenceResult,
      ] = await Promise.all([
        supabase.from("towers").select("*").eq("id", towerId).single(),
        supabase
          .from("towers")
          .select("id,name,extra_data")
          .eq("project_id", projectId)
          .order("name"),
        supabase
          .from("tower_daily_dockets")
          .select("id")
          .eq("tower_id", towerId)
          .is("deleted_at", null),
        supabase
          .from("tower_docket_progress")
          .select("docket_id")
          .eq("tower_id", towerId),
        supabase
          .from("tower_docket_hour_allocations")
          .select("docket_id")
          .eq("target_tower_id", towerId)
          .eq("allocation_type", "production"),
      ]);

      setTower((towerData as TowerRecord | null) || null);
      setProjectTowers(
        ((projectTowerData || []) as Array<{
          id: string;
          name?: string | null;
          extra_data?: Record<string, unknown> | null;
        }>).map((row) => ({
          id: row.id,
          name: String(
            row.name ||
              row.extra_data?.tower_number ||
              row.extra_data?.structure_number ||
              row.extra_data?.tower_no ||
              "Tower",
          ),
        })),
      );

      const docketIds = Array.from(
        new Set([
          ...((primaryDocketResult.data || []) as Array<{ id: string }>).map(
            (row) => row.id,
          ),
          ...((progressReferenceResult.data || []) as Array<{ docket_id: string }>).map(
            (row) => row.docket_id,
          ),
          ...((allocationReferenceResult.data || []) as Array<{ docket_id: string }>).map(
            (row) => row.docket_id,
          ),
        ]),
      );

      if (docketIds.length === 0) {
        setDockets([]);
        setLabourRows([]);
        setDelayRows([]);
        setPlantRows([]);
        setMaterialEvents([]);
        setProgressRows([]);
        setHourAllocations([]);
        setCurrentTowerProgress(towerData ? resolveTowerProgress(towerData as TowerRecord, [], []) : null);
        return;
      }

      const { data: docketData, error: docketError } = await supabase
        .from("tower_daily_dockets")
        .select("*")
        .in("id", docketIds)
        .is("deleted_at", null)
        .order("docket_date", { ascending: false });

      if (docketError) throw docketError;

      const loadedDockets = (docketData || []) as DocketRecord[];
      setDockets(loadedDockets);
      const activeDocketIds = loadedDockets.map((row) => row.id);

      const [
        { data: labourData },
        { data: delayData },
        { data: plantData },
        { data: materialData },
        { data: progressData },
        { data: allocationData },
      ] = await Promise.all([
        supabase
          .from("tower_docket_labour")
          .select(
            "docket_id,worker_name,total_hours,production_hours,prestart_minutes,lunch_minutes,travel_in_minutes,travel_out_minutes,mobilisation_hours,delay_hours",
          )
        .in("docket_id", activeDocketIds),
        supabase
          .from("tower_docket_delays")
          .select("docket_id,delay_type,delay_hours,applies_to,worker_names")
          .in("docket_id", activeDocketIds),
        supabase
          .from("tower_docket_plant")
          .select("docket_id,total_hours,plant_name,plant_type,asset_number")
          .in("docket_id", activeDocketIds),
        supabase
          .from("tower_material_events")
          .select(
            `
              id,
              docket_id,
              tower_id,
              event_type,
              source_tower_id,
              destination_tower_id,
              affected_work,
              work_outcome,
              affected_activity,
              affected_section,
              impact_ongoing,
              current_effect,
              notes,
              items:tower_material_event_items(
                id,
                event_id,
                item_reference,
                item_description,
                quantity,
                unit
              )
            `,
          )
          .in("docket_id", activeDocketIds)
          .order("created_at", { ascending: true }),
        supabase
          .from("tower_docket_progress")
          .select(
            "docket_id,tower_id,progress_model,section_code,section_label,assembled_qty,erected_qty,assembly_today,assembly_overall,erection_today,erection_overall,assembly_weight,erection_weight",
          )
          .in("docket_id", activeDocketIds),
        supabase
          .from("tower_docket_hour_allocations")
          .select(
            "docket_id,target_tower_id,allocation_type,activity,hours,worker_names",
          )
          .in("docket_id", activeDocketIds),
      ]);

      setLabourRows((labourData || []) as LabourRow[]);
      setDelayRows((delayData || []) as DelayRow[]);
      setPlantRows((plantData || []) as PlantRow[]);
      setMaterialEvents((materialData || []) as MaterialEvent[]);
      setProgressRows((progressData || []) as ProgressRecord[]);
      setHourAllocations((allocationData || []) as HourAllocationRecord[]);
      setCurrentTowerProgress(towerData ? resolveTowerProgress(
        towerData as TowerRecord,
        (progressData || []) as Parameters<typeof resolveTowerProgress>[1],
        loadedDockets as Parameters<typeof resolveTowerProgress>[2],
      ) : null);
    } finally {
      setLoading(false);
    }
  }, [projectId, supabase, towerId]);

  useEffect(() => {
    let cancelled = false;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetch(
            `/api/daily-dockets/reviewer-access?projectId=${encodeURIComponent(projectId)}`,
            { method: "GET", cache: "no-store" },
          );

          const payload = (await response.json().catch(() => null)) as
            | { allowed?: boolean; error?: string }
            | null;

          if (!response.ok) {
            throw new Error(
              payload?.error ||
                "Daily Docket reviewer access could not be verified.",
            );
          }

          if (!cancelled) {
            setCanReviewBc(Boolean(payload?.allowed));
          }
        } catch (error) {
          console.warn(
            "Daily Docket reviewer access could not be verified",
            error,
          );

          if (!cancelled) {
            setCanReviewBc(false);
          }
        }
      })();
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [projectId]);

  useEffect(() => {
    const timer = window.setTimeout(() => void fetchData(), 0);
    return () => window.clearTimeout(timer);
  }, [fetchData]);

  async function recalcTowerProgressAndStatus() {
    const { data: towerRow, error: towerError } = await supabase.from("towers")
      .select("id,extra_data").eq("id", towerId).single();
    if (towerError || !towerRow) throw new Error("Docket lifecycle changed, but tower configuration could not be loaded.");
    const { data: primaryDockets, error: primaryError } = await supabase.from("tower_daily_dockets")
      .select("id,tower_id,docket_date,approval_status,deleted_at,progress_model,assembly_percent,erection_percent")
      .eq("tower_id", towerId).is("deleted_at", null);
    if (primaryError) throw new Error("Docket lifecycle changed, but active docket history could not be loaded.");
    const current = (await loadTowerProgressForTowers(
      supabase, [towerRow as TowerRecord], (primaryDockets || []) as DocketRecord[],
    )).get(towerId);
    if (!current) throw new Error("Daily Docket was removed from active records, but tower progress failed to recalculate.");
    setCurrentTowerProgress(current);

    const { error: updateError } = await supabase
      .from("towers")
      .update({
        progress: Math.round(current.totalProgressPercent),
        status: buildTowerStatus(current.totalProgressPercent),
        updated_at: new Date().toISOString(),
      })
      .eq("id", towerId);

    if (updateError) {
      throw new Error("Daily Docket was removed from active records, but tower status failed to update.");
    }
  }

  const towerNameById = useMemo(
    () => Object.fromEntries(projectTowers.map((row) => [row.id, row.name])),
    [projectTowers],
  );

  const eventsByDocket = useMemo(() => {
    const grouped: Record<string, MaterialEvent[]> = {};
    materialEvents.forEach((event) => {
      if (!event.docket_id) return;
      if (!grouped[event.docket_id]) grouped[event.docket_id] = [];
      grouped[event.docket_id].push(event);
    });
    return grouped;
  }, [materialEvents]);

  const materialSummaryByDocket = useMemo(() => {
    const summaries: Record<string, MaterialSummary> = {};

    dockets.forEach((docket) => {
      const events = eventsByDocket[docket.id] || [];
      const issues = events.filter((event) => event.event_type !== "excess");
      const excess = events.filter((event) => event.event_type === "excess");

      summaries[docket.id] = {
        issues: issues.length,
        excess: excess.length,
        affectedWork: issues.filter((event) => event.affected_work).length,
        ongoing: issues.filter(
          (event) => event.impact_ongoing || event.current_effect === "Waiting for material",
        ).length,
        issueItems: issues.flatMap((event) => event.items || []),
        excessItems: excess.flatMap((event) => event.items || []),
      };
    });

    return summaries;
  }, [dockets, eventsByDocket]);

  const mobilisationByDocket = useMemo(
    () =>
      Object.fromEntries(
        dockets.map((docket) => [docket.id, parseMobilisation(docket.delays_comments)]),
      ),
    [dockets],
  );

  const towerProgressByDocket = useMemo(() => {
    const map: Record<
      string,
      { assembly: number; erection: number; progress: number }
    > = {};

    dockets.forEach((docket) => {
      const rows = progressRows.filter(
        (row) =>
          row.docket_id === docket.id &&
          (row.tower_id
            ? row.tower_id === towerId
            : docket.tower_id === towerId),
      );

      const totals = progressForRows(rows);

      map[docket.id] = totals
        ? {
            assembly: Math.round(totals.assemblyPercent),
            erection: Math.round(totals.erectionPercent),
            progress: Math.round(totals.totalProgressPercent),
          }
        : {
            assembly:
              docket.tower_id === towerId ? getAssembly(docket) : 0,
            erection:
              docket.tower_id === towerId ? getErection(docket) : 0,
            progress:
              docket.tower_id === towerId ? getProgress(docket) : 0,
          };
    });

    return map;
  }, [dockets, progressRows, towerId]);

  const towerProductionByDocket = useMemo(() => {
    const map: Record<string, number> = {};

    dockets.forEach((docket) => {
      const productionRows = hourAllocations.filter(
        (row) =>
          row.docket_id === docket.id &&
          row.target_tower_id === towerId &&
          String(row.allocation_type || "").toLowerCase() === "production",
      );

      map[docket.id] = productionRows.length
        ? productionRows.reduce(
            (sum, row) => sum + allocationManhours(row),
            0,
          )
        : docket.tower_id === towerId
          ? safeNumber(docket.production_manhours, 0)
          : 0;
    });

    return map;
  }, [dockets, hourAllocations, towerId]);

  const docketTotals = useMemo(() => {
    const totals: Record<string, DocketTotals> = {};

    dockets.forEach((docket) => {
      totals[docket.id] = {
        raw: safeNumber(docket.raw_manhours, 0),
        production: safeNumber(docket.production_manhours, 0),
        towerProduction: towerProductionByDocket[docket.id] || 0,
        lunch: 0,
        travel: 0,
        prestartHours: 0,
        delay: 0,
        delayEvents: 0,
        plant: 0,
        workers: 0,
      };
    });

    labourRows.forEach((row) => {
      if (!totals[row.docket_id]) return;

      totals[row.docket_id].raw +=
        totals[row.docket_id].raw > 0 ? 0 : safeNumber(row.total_hours, 0);
      totals[row.docket_id].production +=
        totals[row.docket_id].production > 0 ? 0 : safeNumber(row.production_hours, 0);
      totals[row.docket_id].lunch += safeNumber(row.lunch_minutes, 0) / 60;
      totals[row.docket_id].travel +=
        (safeNumber(row.travel_in_minutes, 0) + safeNumber(row.travel_out_minutes, 0)) / 60;
      totals[row.docket_id].prestartHours += safeNumber(row.prestart_minutes, 0) / 60;
      if (row.worker_name?.trim()) totals[row.docket_id].workers += 1;
    });

    const docketIdsWithDelayEvents = new Set(delayRows.map((row) => row.docket_id));
    delayRows.forEach((row) => {
      if (!totals[row.docket_id]) return;

      const delayHours = safeNumber(row.delay_hours, 0);
      totals[row.docket_id].delayEvents += delayHours;
      const workers = Array.from(new Set(labourRows
        .filter((labour) => labour.docket_id === row.docket_id && labour.worker_name?.trim())
        .map((labour) => normalizeWorkerName(String(labour.worker_name)))));
      const selected = new Set((row.worker_names ?? []).map(normalizeWorkerName));
      const affectedWorkers = row.applies_to === "selected_workers"
        ? workers.filter((name) => selected.has(name)).length
        : workers.length;
      totals[row.docket_id].delay += delayHours * affectedWorkers;
    });

    // Worker delay_hours is retained only for genuinely old workflow records
    // with no event rows. Drafts and correction drafts are event-driven.
    dockets.forEach((docket) => {
      if (docketIdsWithDelayEvents.has(docket.id) || !shouldUseLegacyWorkerDelayFallback(docket)) return;
      totals[docket.id].delay = labourRows
        .filter((row) => row.docket_id === docket.id)
        .reduce((sum, row) => sum + safeNumber(row.delay_hours, 0), 0);
    });

    plantRows.forEach((row) => {
      if (!totals[row.docket_id]) return;
      totals[row.docket_id].plant += safeNumber(row.total_hours, 0);
    });

    return totals;
  }, [dockets, labourRows, delayRows, plantRows, towerProductionByDocket]);

  const summary = useMemo(
    () =>
      dockets.reduce(
        (acc, docket) => {
          const totals = docketTotals[docket.id];
          const material = materialSummaryByDocket[docket.id];

          acc.raw += totals?.raw || 0;
          acc.production += totals?.towerProduction || 0;
          acc.delay += totals?.delay || 0;
          acc.materialIssues += material?.issues || 0;
          acc.excessRecords += material?.excess || 0;
          return acc;
        },
        {
          raw: 0,
          production: 0,
          delay: 0,
          materialIssues: 0,
          excessRecords: 0,
        },
      ),
    [dockets, docketTotals, materialSummaryByDocket],
  );

  const filteredDockets = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return dockets;

    return dockets.filter((docket) => {
      const totals = docketTotals[docket.id];
      const material = materialSummaryByDocket[docket.id];
      const mobilisation = mobilisationByDocket[docket.id];
      const events = eventsByDocket[docket.id] || [];

      const materialText = events
        .flatMap((event) => [
          materialEventLabel(event.event_type),
          event.affected_activity,
          event.affected_section,
          event.current_effect,
          event.notes,
          ...(event.items || []).flatMap((item) => [
            item.item_reference,
            item.item_description,
          ]),
        ])
        .filter(Boolean)
        .join(" ");

      return [
        docket.docket_date,
        docket.crew,
        docket.leading_hand,
        docket.weather,
        getStatusLabel(getStatus(docket)),
        getAssembly(docket),
        getErection(docket),
        totals?.raw,
        totals?.production,
        totals?.workers,
        material?.issues,
        material?.excess,
        materialText,
        mobilisation.enabled ? mobilisationStatusLabel(mobilisation.status) : "",
        towerNameById[mobilisation.fromTowerId],
        towerNameById[mobilisation.toTowerId],
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [
    dockets,
    search,
    docketTotals,
    materialSummaryByDocket,
    mobilisationByDocket,
    eventsByDocket,
    towerNameById,
  ]);

  async function submitForBcApproval(id: string) {
    setWorkflowBusyId(id);
    try {
      const response = await fetch(`/api/daily-dockets/${id}/submit-bc`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not submit docket.");
      if (result.warning) alert(result.warning);
      await fetchData();
    } catch (e) { alert(e instanceof Error ? e.message : "Could not submit docket."); }
    finally { setWorkflowBusyId(null); }
  }

  async function retryDocketDelivery(id: string, action: "final-delivery" | "client-invitations") {
    setWorkflowBusyId(id);
    try {
      const response = await fetch(`/api/daily-dockets/${id}/${action}`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Daily Docket delivery could not be retried.");
      await fetchData();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Daily Docket delivery could not be retried.");
    } finally {
      setWorkflowBusyId(null);
    }
  }

  async function reopenForCorrection(id: string) {
    const reason = window.prompt("Why does this Final Daily Docket need correction?")?.trim() ?? "";
    if (!reason) return;
    setWorkflowBusyId(id);
    try {
      const response = await fetch(`/api/daily-dockets/${id}/correction`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not reopen docket for correction.");
      await fetchData();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Could not reopen docket for correction.");
    } finally {
      setWorkflowBusyId(null);
    }
  }

  async function deleteDocket(id: string) {
    const target = dockets.find((d) => d.id === id);
    const workflowStatus = target ? getStatus(target) : "legacy";
    if (!["legacy","draft","bc_changes_requested","client_changes_requested"].includes(workflowStatus)) {
      alert("Submitted, client-pending and final Daily Dockets cannot be deleted from the normal register.");
      return;
    }
    const confirmed = window.confirm("Delete this Daily Docket? This will remove it from active project records.");
    if (!confirmed) return;

    setDeletingDocketId(id);

    try {
      const response = await fetch(`/api/daily-dockets/${id}/lifecycle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete" }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Failed to delete docket.");

      await recalcTowerProgressAndStatus();
      await fetchData();
      setOpenDocketId((current) => (current === id ? null : current));
    } catch (error) {
      console.error(error);
      alert(error instanceof Error ? error.message : "Failed to delete docket.");
    } finally {
      setDeletingDocketId(null);
    }
  }

  async function retractDocket(id: string) {
    if (!window.confirm("Retract this submitted Daily Docket for editing?")) return;
    setWorkflowBusyId(id);
    try {
      const response = await fetch(`/api/daily-dockets/${id}/lifecycle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "retract" }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not retract docket.");
      await fetchData();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Could not retract docket.");
    } finally {
      setWorkflowBusyId(null);
    }
  }

  if (loading) return <div className="p-8">Loading Daily Dockets...</div>;

  return (
    <div className="p-3 md:p-8 space-y-4 bg-slate-50 min-h-screen">
      {tower && <TowerHeader projectId={projectId} tower={tower} resolvedProgress={currentTowerProgress ?? undefined} />}

      <div className="bg-white border border-slate-200 rounded-2xl md:rounded-3xl shadow-sm overflow-hidden">
        <div className="p-4 md:p-6 border-b border-slate-200">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
            <div>
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Daily Dockets</h1>
              <p className="text-sm md:text-base text-slate-500 mt-1">
                Daily records for this tower, including progress, labour, delays,
                materials and approval status.
              </p>
            </div>

            <div className="flex flex-col md:flex-row gap-2">
              <Link href={`/project/${projectId}/docket-settings`} className="w-full md:w-auto text-center border border-slate-300 bg-white px-5 py-3 rounded-xl text-sm font-semibold">Approval Settings</Link>
              <Link href={`/project/${projectId}/tower/${towerId}/dockets/new`} className="w-full md:w-auto text-center bg-blue-600 hover:bg-blue-700 text-white px-5 py-3 rounded-xl text-sm font-semibold">+ Add Daily Docket</Link>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-2 md:gap-3 mt-5">
            <KpiCard label="Dockets" value={dockets.length} />
            <KpiCard label="Raw Hrs" value={formatNumber(summary.raw)} />
            <KpiCard label="Tower Prod Hrs" value={formatNumber(summary.production)} tone="green" />
            <KpiCard label="Delay MH" value={formatNumber(summary.delay)} tone="amber" />
            <KpiCard
              label="Material Issues"
              value={summary.materialIssues}
              tone={summary.materialIssues > 0 ? "amber" : "slate"}
            />
            <KpiCard
              label="Excess Records"
              value={summary.excessRecords}
              tone={summary.excessRecords > 0 ? "green" : "slate"}
            />
          </div>

          <div className="mt-4">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search date, crew, material, weather or approval status..."
              className="w-full border border-slate-300 rounded-2xl px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        <div className="p-3 md:p-5">
          {filteredDockets.length === 0 ? (
            <div className="border border-dashed border-slate-300 rounded-2xl p-10 text-center text-slate-500 bg-slate-50">
              No daily dockets found.
            </div>
          ) : (
            <div className="space-y-3">
              {filteredDockets.map((docket) => {
                const towerProgress = towerProgressByDocket[docket.id] || {
                  assembly: docket.tower_id === towerId ? getAssembly(docket) : 0,
                  erection: docket.tower_id === towerId ? getErection(docket) : 0,
                  progress: docket.tower_id === towerId ? getProgress(docket) : 0,
                };
                const progress = towerProgress.progress;
                const assembly = towerProgress.assembly;
                const erection = towerProgress.erection;
                const status = getStatus(docket);
                const totals = docketTotals[docket.id] || {
                  raw: 0,
                  production: 0,
                  towerProduction: 0,
                  lunch: 0,
                  travel: 0,
                  prestartHours: 0,
                  delay: 0,
                  delayEvents: 0,
                  plant: 0,
                  workers: 0,
                };
                const material = materialSummaryByDocket[docket.id] || {
                  issues: 0,
                  excess: 0,
                  affectedWork: 0,
                  ongoing: 0,
                  issueItems: [],
                  excessItems: [],
                };
                const mobilisation = mobilisationByDocket[docket.id];
                const docketMaterialEvents = eventsByDocket[docket.id] || [];
                const isOpen = openDocketId === docket.id;

                return (
                  <div
                    key={docket.id}
                    className="border border-slate-200 rounded-2xl bg-white shadow-sm overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => setOpenDocketId(isOpen ? null : docket.id)}
                      className="w-full text-left p-3 md:p-4 hover:bg-slate-50 transition"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <div className="font-bold text-base md:text-lg text-slate-900">
                              {formatDate(docket.docket_date)}
                            </div>

                            <span
                              className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${getStatusClasses(status)}`}
                            >
                              {getStatusLabel(status)}
                            </span>

                            {docket.tower_id !== towerId && (
                              <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
                                Worked here · Primary {towerNameById[docket.tower_id] || "other tower"}
                              </span>
                            )}

                            {material.issues > 0 && (
                              <span className="inline-flex rounded-full border border-amber-200 bg-amber-100 px-2.5 py-1 text-xs font-semibold text-amber-800">
                                {material.issues} Material Issue{material.issues === 1 ? "" : "s"}
                              </span>
                            )}

                            {material.excess > 0 && (
                              <span className="inline-flex rounded-full border border-emerald-200 bg-emerald-100 px-2.5 py-1 text-xs font-semibold text-emerald-800">
                                {material.excess} Excess Record{material.excess === 1 ? "" : "s"}
                              </span>
                            )}

                            {mobilisation?.enabled && (
                              <span className="inline-flex rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700">
                                {mobilisationStatusLabel(mobilisation.status)} {Math.round(mobilisation.progress)}%
                              </span>
                            )}

                            {material.ongoing > 0 && (
                              <span className="inline-flex rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">
                                Ongoing Material Impact
                              </span>
                            )}
                          </div>

                          <div className="text-sm text-slate-500 mt-1">
                            {docket.leading_hand || "No leading hand"} • Crew {docket.crew || "—"} •{" "}
                            {docket.weather || "No weather"}
                          </div>

                          <div className="flex flex-wrap gap-2 mt-2">
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${
                                docket.rate_type === "schedule_of_rates"
                                  ? "bg-purple-100 text-purple-700 border-purple-200"
                                  : "bg-slate-100 text-slate-700 border-slate-200"
                              }`}
                            >
                              {docket.rate_type === "schedule_of_rates"
                                ? "Schedule of Rates"
                                : "Tonnage Rate"}
                            </span>

                            <span className="inline-flex rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700">
                              {totals.workers} workers
                            </span>

                            {docket.sharepoint_sync_status && (
                              <span
                                className={`inline-flex rounded-full border px-2.5 py-1 text-xs font-semibold ${getSharePointClasses(docket.sharepoint_sync_status)}`}
                              >
                                {getSharePointLabel(docket.sharepoint_sync_status)}
                              </span>
                            )}
                            {docket.correction_state && (
                              <span className="inline-flex rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
                                Correction of R{String(docket.correction_previous_revision ?? docket.approval_revision ?? 1).padStart(2, "0")}
                              </span>
                            )}
                          </div>

                          {material.issueItems.length > 0 && (
                            <div className="mt-2 text-xs text-slate-600 line-clamp-1">
                              <span className="font-semibold text-amber-800">Material:</span>{" "}
                              {material.issueItems.slice(0, 3).map(itemLabel).join(" • ")}
                              {material.issueItems.length > 3
                                ? ` • +${material.issueItems.length - 3} more`
                                : ""}
                            </div>
                          )}

                          {mobilisation?.enabled && (
                            <div className="mt-2 text-xs text-blue-700">
                              <span className="font-semibold">Move:</span>{" "}
                              {towerNameById[mobilisation.fromTowerId] || "Other / Project"} →{" "}
                              {towerNameById[mobilisation.toTowerId] || "Destination not set"}
                            </div>
                          )}
                        </div>

                        <div className="text-right shrink-0">
                          <div className="text-2xl font-black text-slate-900">{progress}%</div>
                          <div className="text-[11px] text-slate-500">Docket progress snapshot</div>
                          <div className="mt-1 text-xs font-semibold text-blue-700">
                            Current tower: {currentTowerProgress?.totalProgressPercent ?? 0}%
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-2 mt-3">
                        <MiniMetric label="Workers" value={totals.workers} />
                        <MiniMetric label="Raw" value={formatNumber(totals.raw)} />
                        <MiniMetric label="Tower Prod" value={formatNumber(totals.towerProduction)} />
                        <MiniMetric
                          label="Delay MH"
                          value={formatNumber(totals.delay)}
                          tone={totals.delay > 0 ? "amber" : "slate"}
                        />
                        <MiniMetric
                          label="Material"
                          value={material.issues}
                          tone={material.issues > 0 ? "amber" : "slate"}
                        />
                        <MiniMetric
                          label="Excess"
                          value={material.excess}
                          tone={material.excess > 0 ? "green" : "slate"}
                        />
                        <MiniMetric label="Plant Hrs" value={formatNumber(totals.plant)} />
                      </div>
                    </button>

                    {isOpen && (
                      <div className="border-t border-slate-200 bg-slate-50 p-3 md:p-4 space-y-4">
                        <div className="rounded-2xl border border-slate-200 bg-white p-3">
                          <div className="mb-2">
                            <div className="text-sm font-bold text-slate-800">Progress recorded on this docket</div>
                            <p className="text-xs text-slate-500">This historical snapshot can differ from current tower progress shown above.</p>
                          </div>

                          <div className="space-y-2">
                            <ProgressLine label="Assembly" value={assembly} tone="blue" />
                            <ProgressLine label="Erection" value={erection} tone="emerald" />
                            <ProgressLine label="Total Progress" value={progress} tone="slate" strong />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                          <DetailCard label="General Delay Events" value={formatNumber(totals.delayEvents)} />
                          <DetailCard label="Workers" value={totals.workers} />
                          <DetailCard label="Prestart MH" value={formatNumber(totals.prestartHours)} />
                          <DetailCard label="Tower Prod MH" value={formatNumber(totals.towerProduction)} />
                          <DetailCard label="Material Issues" value={material.issues} />
                          <DetailCard label="Excess Records" value={material.excess} />
                        </div>

                        <div className="rounded-2xl border border-slate-200 bg-white p-3 md:p-4">
                          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                            <div>
                              <div className="text-sm font-bold text-slate-800">Approval</div>
                              <div className="text-sm text-slate-500 mt-1">
                                {status === "draft" || status === "legacy"
                                  ? "Ready to be reviewed and submitted when complete."
                                  : status === "submitted_bc"
                                  ? "Awaiting review by an authorised BC reviewer."
                                  : status === "bc_changes_requested"
                                  ? "BC has requested changes before the docket can proceed."
                                  : status === "client_pending"
                                  ? "BC review is complete and the docket is awaiting client approval."
                                  : status === "client_changes_requested"
                                  ? "The client has requested changes before approval."
                                  : "Approval complete."}
                              </div>
                            </div>

                            <span
                              className={`inline-flex w-fit rounded-full border px-3 py-1.5 text-xs font-semibold ${getStatusClasses(status)}`}
                            >
                              {getStatusLabel(status)}
                            </span>
                          </div>
                        </div>

                        {docketMaterialEvents.filter((event) => event.event_type !== "excess").length > 0 && (
                          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3 md:p-4">
                            <div className="flex items-center justify-between gap-3 mb-3">
                              <div>
                                <div className="text-sm font-bold text-amber-900">
                                  Steel / Material Issues & Movements
                                </div>
                                <div className="text-xs text-amber-700 mt-1">
                                  Key material information recorded on this docket.
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="text-xl font-black text-amber-900">{material.issues}</div>
                                <div className="text-[11px] text-amber-700">Records</div>
                              </div>
                            </div>

                            <div className="space-y-2">
                              {docketMaterialEvents
                                .filter((event) => event.event_type !== "excess")
                                .map((event) => (
                                  <div key={event.id} className="rounded-xl border border-amber-200 bg-white p-3">
                                    <div className="flex items-start justify-between gap-3">
                                      <div className="min-w-0">
                                        <div className="font-semibold text-sm text-slate-900">
                                          {materialEventLabel(event.event_type)}
                                          {event.affected_section ? ` • ${event.affected_section}` : ""}
                                        </div>

                                        {(event.items || []).length > 0 && (
                                          <div className="text-sm text-slate-700 mt-1">
                                            {(event.items || []).slice(0, 4).map(itemLabel).join(" • ")}
                                            {(event.items || []).length > 4
                                              ? ` • +${(event.items || []).length - 4} more`
                                              : ""}
                                          </div>
                                        )}

                                        {event.affected_work && (
                                          <div className="text-xs text-slate-500 mt-1">
                                            Work impact:{" "}
                                            <span className="font-semibold text-slate-700">
                                              {workOutcomeLabel(event.work_outcome)}
                                            </span>
                                            {event.affected_activity ? ` • ${event.affected_activity}` : ""}
                                            {event.current_effect ? ` • ${event.current_effect}` : ""}
                                          </div>
                                        )}
                                      </div>

                                      {event.affected_work && (
                                        <span className="shrink-0 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700">
                                          Affected Work
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                ))}
                            </div>
                          </div>
                        )}

                        {material.excess > 0 && (
                          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 md:p-4">
                            <div className="flex items-center justify-between gap-3 mb-3">
                              <div>
                                <div className="text-sm font-bold text-emerald-900">
                                  Excess Steel / Materials
                                </div>
                                <div className="text-xs text-emerald-700 mt-1">
                                  Excess items remain separate from delays and missing-material issues.
                                </div>
                              </div>
                              <div className="text-right">
                                <div className="text-xl font-black text-emerald-900">{material.excess}</div>
                                <div className="text-[11px] text-emerald-700">Records</div>
                              </div>
                            </div>

                            <div className="flex flex-wrap gap-2">
                              {material.excessItems.map((item) => (
                                <span
                                  key={item.id}
                                  className="rounded-full border border-emerald-200 bg-white px-3 py-1.5 text-xs font-semibold text-emerald-800"
                                >
                                  {itemLabel(item)}
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                        {mobilisation?.enabled && (
                          <div className="rounded-2xl border border-blue-200 bg-blue-50 p-3 md:p-4">
                            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                              <div>
                                <div className="text-sm font-bold text-blue-900">Mobilisation Progress</div>
                                <div className="text-sm text-blue-800 mt-1">
                                  {towerNameById[mobilisation.fromTowerId] || "Other / Project"} →{" "}
                                  {towerNameById[mobilisation.toTowerId] || "Destination not set"}
                                </div>
                                <div className="text-xs text-blue-700 mt-1">
                                  {mobilisationStatusLabel(mobilisation.status)}
                                  {mobilisation.startedDate
                                    ? ` • Started ${formatShortDate(mobilisation.startedDate)}`
                                    : ""}
                                  {mobilisation.targetDate
                                    ? ` • Target ${formatShortDate(mobilisation.targetDate)}`
                                    : ""}
                                  {mobilisation.completedDate
                                    ? ` • Completed ${formatShortDate(mobilisation.completedDate)}`
                                    : ""}
                                </div>
                              </div>

                              <div className="md:w-64">
                                <div className="flex items-center justify-between mb-1">
                                  <span className="text-xs font-semibold text-blue-800">Progress</span>
                                  <span className="text-sm font-black text-blue-900">
                                    {Math.round(mobilisation.progress)}%
                                  </span>
                                </div>
                                <div className="h-3 rounded-full bg-white border border-blue-200 overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-blue-600"
                                    style={{ width: `${mobilisation.progress}%` }}
                                  />
                                </div>
                              </div>
                            </div>

                            {mobilisation.notes && (
                              <div className="mt-3 text-xs text-blue-800">{mobilisation.notes}</div>
                            )}
                          </div>
                        )}

                        {docket.rate_type === "schedule_of_rates" && (
                          <div className="rounded-2xl border border-purple-200 bg-purple-50 p-3">
                            <div className="flex items-center justify-between gap-3">
                              <div>
                                <div className="text-sm font-bold text-purple-900">
                                  Schedule of Rates Plant
                                </div>

                              </div>
                              <div className="text-right">
                                <div className="text-xl font-black text-purple-900">
                                  {formatNumber(totals.plant)}
                                </div>
                                <div className="text-[11px] text-purple-700">Plant Hrs</div>
                              </div>
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2">
                          <Link href={`/project/${projectId}/tower/${docket.tower_id}/dockets/${docket.id}?mode=view`} className="text-center bg-slate-800 text-white px-4 py-3 rounded-xl text-sm font-semibold">View</Link>

                          {["legacy","draft","bc_changes_requested","client_changes_requested"].includes(status) && (
                            <Link href={`/project/${projectId}/tower/${docket.tower_id}/dockets/${docket.id}/edit`} className="text-center bg-blue-600 text-white px-4 py-3 rounded-xl text-sm font-semibold">Edit</Link>
                          )}

                          {["draft","bc_changes_requested","client_changes_requested"].includes(status) && (
                            <button type="button" disabled={workflowBusyId===docket.id} onClick={()=>void submitForBcApproval(docket.id)} className="bg-indigo-600 text-white px-4 py-3 rounded-xl text-sm font-semibold disabled:opacity-60">
                              {workflowBusyId===docket.id?"Submitting…":"Submit for Approval"}
                            </button>
                          )}

                          {["submitted_bc", "client_pending"].includes(status) && (
                            <button type="button" disabled={workflowBusyId===docket.id} onClick={()=>void retractDocket(docket.id)} className="bg-amber-600 text-white px-4 py-3 rounded-xl text-sm font-semibold disabled:opacity-60">{workflowBusyId===docket.id?"Retracting…":"Retract"}</button>
                          )}

                          {status === "submitted_bc" && canReviewBc && (
                            <Link
                              href={`/project/${projectId}/tower/${docket.tower_id}/dockets/${docket.id}/review`}
                              className="text-center bg-emerald-700 text-white px-4 py-3 rounded-xl text-sm font-semibold hover:bg-emerald-800"
                            >
                              Review Daily Docket
                            </Link>
                          )}

                          {status === "final" && canReviewBc && (
                            <button type="button" disabled={workflowBusyId === docket.id}
                              onClick={() => void reopenForCorrection(docket.id)}
                              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 disabled:opacity-60">
                              {workflowBusyId === docket.id ? "Reopening…" : "Reopen for Correction"}
                            </button>
                          )}

                          {status === "submitted_bc" && !canReviewBc && (
                            <div className="flex items-center justify-center rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-center text-sm font-semibold text-blue-700">
                              Pending Authorised Review
                            </div>
                          )}

                          {status === "final" && docket.internal_review_required_at_submission !== null && docket.internal_review_required_at_submission !== undefined && !docket.final_email_sent_at && (
                            <button type="button" disabled={workflowBusyId === docket.id}
                              onClick={() => void retryDocketDelivery(docket.id, "final-delivery")}
                              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-900 disabled:opacity-60">
                              {workflowBusyId === docket.id ? "Retrying…" : "Retry final PDF/email"}
                            </button>
                          )}
                          {status === "client_pending" && docket.internal_review_required_at_submission === false && (
                            <button type="button" disabled={workflowBusyId === docket.id}
                              onClick={() => void retryDocketDelivery(docket.id, "client-invitations")}
                              className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 disabled:opacity-60">
                              {workflowBusyId === docket.id ? "Checking…" : "Check client requests"}
                            </button>
                          )}

                          {["legacy","draft","bc_changes_requested","client_changes_requested"].includes(status) && (
                            <button type="button" onClick={()=>void deleteDocket(docket.id)} disabled={deletingDocketId===docket.id} className="bg-rose-600 text-white px-4 py-3 rounded-xl text-sm font-semibold disabled:opacity-60">
                              {deletingDocketId===docket.id?"Deleting…":"Delete"}
                            </button>
                          )}
                        </div>

                        {(docket.final_sharepoint_web_url || docket.draft_sharepoint_web_url || docket.sharepoint_web_url) && (
                          <a
                            href={docket.final_sharepoint_web_url || docket.draft_sharepoint_web_url || docket.sharepoint_web_url || "#"}
                            target="_blank"
                            rel="noreferrer"
                            className="block text-center border border-slate-300 bg-white text-slate-800 px-4 py-3 rounded-xl text-sm font-semibold hover:bg-slate-50"
                          >
                            {status === "final" || status === "legacy_final"
                              ? `View Final PDF · R${String(docket.approval_revision ?? 1).padStart(2, "0")}`
                              : status === "client_pending"
                              ? "View Draft PDF"
                              : "View Docket PDF"}
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ProgressLine({
  label,
  value,
  tone,
  strong = false,
}: {
  label: string;
  value: number;
  tone: "blue" | "emerald" | "slate";
  strong?: boolean;
}) {
  const barColour: Record<string, string> = {
    blue: "bg-blue-500",
    emerald: "bg-emerald-500",
    slate: "bg-slate-900",
  };

  const labelColour: Record<string, string> = {
    blue: "text-blue-700",
    emerald: "text-emerald-700",
    slate: "text-slate-900",
  };

  const clamped = Math.max(0, Math.min(100, value));

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <div
          className={`text-xs font-bold uppercase tracking-wide ${
            strong ? "text-slate-900" : "text-slate-500"
          }`}
        >
          {label}
        </div>
        <div className={`text-sm font-black ${labelColour[tone]}`}>{clamped}%</div>
      </div>

      <div
        className={`${
          strong ? "h-4" : "h-3"
        } rounded-full bg-white border border-slate-200 overflow-hidden`}
      >
        <div
          className={`h-full rounded-full ${barColour[tone]}`}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  tone = "slate",
}: {
  label: string;
  value: string | number;
  tone?: "slate" | "green" | "amber";
}) {
  const tones: Record<string, string> = {
    slate: "bg-slate-100 text-slate-900",
    green: "bg-emerald-100 text-emerald-800",
    amber: "bg-amber-100 text-amber-800",
  };

  return (
    <div className={`rounded-xl px-3 py-3 min-w-0 ${tones[tone]}`}>
      <div className="text-[11px] opacity-75 truncate">{label}</div>
      <div className="font-bold text-base md:text-lg mt-1 truncate">{value}</div>
    </div>
  );
}

function MiniMetric({
  label,
  value,
  tone = "slate",
}: {
  label: string;
  value: string | number;
  tone?: "slate" | "amber" | "green";
}) {
  const tones: Record<string, string> = {
    slate: "bg-slate-100 text-slate-900",
    amber: "bg-amber-100 text-amber-900",
    green: "bg-emerald-100 text-emerald-900",
  };

  return (
    <div className={`rounded-xl px-3 py-2 min-w-0 ${tones[tone]}`}>
      <div className="text-[10px] uppercase tracking-wide opacity-65 truncate">{label}</div>
      <div className="font-semibold text-sm mt-1 truncate">{value}</div>
    </div>
  );
}

function DetailCard({
  label,
  value,
}: {
  label: string | number;
  value: string | number;
}) {
  return (
    <div className="rounded-xl bg-white border border-slate-200 px-3 py-3">
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="font-bold text-sm md:text-base mt-1">{value}</div>
    </div>
  );
}
