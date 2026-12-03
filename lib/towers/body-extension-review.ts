import {
  configuredTowerHasBodyExtension,
  resolveTowerProgress,
  type ResolvedTowerProgress,
  type TowerProgressDocket,
  type TowerProgressHistoryRow,
  type TowerProgressTower,
} from "@/lib/dockets/tower-progress";
import { calculateTowerWeightMetrics, towerWeightTonnes } from "@/lib/dockets/daily-productivity";

type ReviewTower = TowerProgressTower & {
  name?: string | null;
  line?: string | null;
  extra_data?: Record<string, unknown> | null;
};

export type BodyExtensionReviewRow = {
  tower: ReviewTower;
  configuration: "unconfirmed" | "conflict";
  beProgressRows: number;
  weightTonnes: number | null;
  rawManhours: number;
  productionManhours: number;
  current: ResolvedTowerProgress;
  included: ResolvedTowerProgress;
  excluded: ResolvedTowerProgress;
  currentMetrics: ReturnType<typeof calculateTowerWeightMetrics>;
  includedMetrics: ReturnType<typeof calculateTowerWeightMetrics>;
  excludedMetrics: ReturnType<typeof calculateTowerWeightMetrics>;
};

const OPERATIONAL_STATUSES = new Set([
  "legacy", "submitted_bc", "client_pending", "final", "legacy_final",
  "bc_changes_requested", "client_changes_requested",
]);

function isOperational(docket: TowerProgressDocket) {
  return !docket.deleted_at && docket.approval_status !== "deleted" &&
    (!docket.approval_status || OPERATIONAL_STATUSES.has(docket.approval_status));
}

function isBodyExtensionRow(row: TowerProgressHistoryRow) {
  return String(row.section_code || row.section_label || "").trim().toUpperCase().replace(/\s+/g, "_") === "BE";
}

function simulate(tower: ReviewTower, history: TowerProgressHistoryRow[], dockets: TowerProgressDocket[], include: boolean) {
  const extra = Object.fromEntries(Object.entries(tower.extra_data || {}).filter(([key]) =>
    !(/body.*(ext|extension)/i.test(key) || /^b\s*e$/i.test(key) || /^extension(\s|$)/i.test(key)),
  ));
  extra["Body Ext (m)"] = include ? "1" : "0";
  return resolveTowerProgress({ ...tower, extra_data: extra }, history, dockets);
}

/** Build a read-only review set from project-scoped tower and docket data. */
export function buildBodyExtensionReviewRows(input: {
  towers: ReviewTower[];
  dockets: TowerProgressDocket[];
  history: TowerProgressHistoryRow[];
  rawHoursByTower: Map<string, number>;
  productionHoursByTower: Map<string, number>;
}): BodyExtensionReviewRow[] {
  const eligibleDockets = input.dockets.filter(isOperational);
  const eligibleIds = new Set(eligibleDockets.map((docket) => docket.id));
  const history = input.history.filter((row) => eligibleIds.has(row.docket_id));

  return input.towers.flatMap((tower) => {
    const towerHistory = history.filter((row) => row.tower_id === tower.id);
    const sectionV2History = towerHistory.filter((row) => {
      const docket = eligibleDockets.find((item) => item.id === row.docket_id);
      return (row.progress_model || docket?.progress_model) !== "legacy";
    });
    const beProgressRows = sectionV2History.filter(isBodyExtensionRow).length;
    const configured = configuredTowerHasBodyExtension(tower);
    const configuration: BodyExtensionReviewRow["configuration"] | null =
      configured === null ? "unconfirmed" : configured === false && beProgressRows > 0 ? "conflict" : null;
    if (!configuration) return [];

    const rawManhours = input.rawHoursByTower.get(tower.id) || 0;
    const productionManhours = input.productionHoursByTower.get(tower.id) || 0;
    const weightTonnes = towerWeightTonnes(tower.extra_data);
    const current = resolveTowerProgress(tower, towerHistory, eligibleDockets);
    const included = simulate(tower, towerHistory, eligibleDockets, true);
    const excluded = simulate(tower, towerHistory, eligibleDockets, false);
    const metrics = (progress: ResolvedTowerProgress) => calculateTowerWeightMetrics({
      weightTonnes,
      progressPercent: progress.totalProgressPercent,
      rawManhours,
      productionManhours,
    });

    return [{
      tower, configuration, beProgressRows, weightTonnes, rawManhours, productionManhours,
      current, included, excluded,
      currentMetrics: metrics(current), includedMetrics: metrics(included), excludedMetrics: metrics(excluded),
    }];
  }).sort((a, b) => String(a.tower.name || "").localeCompare(String(b.tower.name || ""), undefined, { numeric: true, sensitivity: "base" }));
}
