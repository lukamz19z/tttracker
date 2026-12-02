import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams } from "expo-router";
import * as Updates from "expo-updates";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { PermissionScreen } from "@/components/common/PermissionScreen";
import { DailyDocketEditorFoundation } from "@/components/dockets/DailyDocketEditorFoundation";
import { ApiRequestError } from "@/lib/api/client";
import { useAuth } from "@/contexts/AuthContext";
import { useAccess } from "@/lib/access";
import {
  getDailyDocketEditor,
  getPreviousDailyDocketSnapshot,
  getDailyDocketSubmissionStatus,
  isAmbiguousDailyDocketMutationFailure,
  saveDailyDocket,
  submitDailyDocketForBc,
  runDailyDocketLifecycleAction,
} from "@/lib/api/daily-dockets";
import {
  DAILY_DOCKET_STEPS,
  type DailyDocketStep,
} from "@/lib/dockets/constants";
import { formatDocketDate } from "@/lib/dockets/dates";
import { reconcileDailyDocketSubmissionStatus } from "@/lib/dockets/submission-status";
import { createClientUuid } from "@/lib/client-id";
import { createBlankDailyDocketDraft } from "@/lib/dockets/constants";
import { createLocalDailyDocketShell, mergeNewDailyDocketHydration } from "@/lib/dockets/local-editor-shell";
import { applyDocketSetupCache, docketResourceState, docketSetupCacheKey, mergeDocketSetupCaches, updatedDocketSetupCache, validDocketSetupCache, withDocketSetupTimeout, type DocketResourceState, type DocketSetupCache } from "@/lib/dockets/setup-cache";
import { applyPreviousDocketSnapshot, COPYABLE_DOCKET_FIELDS } from "@/lib/dockets/copy-previous";
import type { CopyPreviousResponse } from "@/lib/dockets/copy-previous";
import { MOBILE_DOCKET_DEFAULTS, recommendedDocketDate } from "../../../lib/dockets/mobile-defaults";
import {
  calculateLabourTotals,
  toNumber,
} from "@/lib/dockets/calculations";
import { supabase } from "@/lib/supabase";
import { useSync } from "@/contexts/SyncContext";
import { listLocalDailyDocketDrafts, removeLocalDailyDocketDraft, saveLocalDailyDocketDraft, type LocalDailyDocketDraft } from "@/lib/dockets/local-draft-store";
import type {
  DailyDocketDraft,
  DailyDocketEditorPayload,
} from "@/types/daily-dockets";

type TowerRow = {
  id: string;
  project_id: string;
  name: string | null;
  line: string | null;
  status: string | null;
  progress: number | null;
  extra_data: Record<string, unknown> | null;
};

type DocketListRow = {
  id: string;
  project_id: string;
  tower_id: string;
  docket_date: string | null;
  crew: string | null;
  leading_hand: string | null;
  approval_status: string | null;
  approval_revision: number | null;
  assembly_percent: number | null;
  erection_percent: number | null;
  raw_manhours: number | null;
  production_manhours: number | null;
  incident_occurred: boolean | null;
  incident_type: string | null;
  created_at?: string | null;
};

type DocketListCache = {
  projectId: string;
  towers: TowerRow[];
  dockets: DocketListRow[];
};

const DOCKET_LIST_CACHE_PREFIX = "tttracker:daily-dockets:list:v1:";

function docketListCacheKey(userId: string, projectId: string) {
  return `${DOCKET_LIST_CACHE_PREFIX}${userId}:${projectId}`;
}

function clean(value: unknown) {
  return String(value ?? "").trim();
}

function num(value: unknown) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function localDate() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");
}

function prettyDate(value: unknown) {
  return formatDocketDate(value) || "No date";
}

function towerName(tower: TowerRow) {
  const extra = tower.extra_data ?? {};

  return (
    clean(tower.name) ||
    clean(extra.tower_number) ||
    clean(extra.structure_number) ||
    clean(extra.tower_no) ||
    "Unnamed Tower"
  );
}

function naturalTowerSort(a: TowerRow, b: TowerRow) {
  return towerName(a).localeCompare(towerName(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function isLockedStatus(value: unknown) {
  return [
    "submitted_bc",
    "client_pending",
    "final",
    "legacy_final",
  ].includes(clean(value));
}

function approvalLabel(value: unknown) {
  switch (clean(value)) {
    case "submitted_bc":
      return "Pending BC Approval";
    case "client_pending":
      return "Pending Client Approval";
    case "bc_changes_requested":
    case "client_changes_requested":
      return "Changes Required";
    case "final":
    case "legacy_final":
      return "Approved";
    case "legacy":
      return "In Progress";
    case "draft":
    default:
      return "Draft";
  }
}

function statusTone(value: unknown) {
  switch (clean(value)) {
    case "final":
    case "legacy_final":
      return {
        background: "#dcfce7",
        text: "#166534",
      };
    case "submitted_bc":
    case "client_pending":
      return {
        background: "#dbeafe",
        text: "#1d4ed8",
      };
    case "bc_changes_requested":
    case "client_changes_requested":
      return {
        background: "#ffedd5",
        text: "#9a3412",
      };
    default:
      return {
        background: "#f1f5f9",
        text: "#475569",
      };
  }
}

function errorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return clean(error) || "Unknown error";
}

function validateDraft(
  draft: DailyDocketDraft,
  forSubmit: boolean,
) {
  if (!clean(draft.docketDate)) {
    return "Enter the Daily Docket date.";
  }
  if (draft.docketDate > localDate()) return "Daily Docket date cannot be in the future.";


  if (!clean(draft.leadingHand)) {
    return "Enter the Leading Hand.";
  }

  const workerNames = draft.labourRows
    .map((row) => clean(row.worker_name).toLowerCase())
    .filter(Boolean);

  if (new Set(workerNames).size !== workerNames.length) {
    return "Each worker can only appear once on the Daily Docket.";
  }

  const revisionMh = draft.towerRevisionAllocations.reduce(
    (sum, row) =>
      sum + Math.max(0, num(row.hours)) * row.worker_names.length,
    0,
  );

  const productionMh = calculateLabourTotals(
    draft.labourRows,
    draft.delayRows,
    {
      enabled: draft.mobilisation.enabled,
      durationMinutes:
        Math.max(0, toNumber(draft.mobilisationHours)) * 60,
      workerNames: draft.mobilisation.worker_names,
    },
  ).productionManhours;

  if (revisionMh > productionMh + 0.0001) {
    return "Revision / rectification MH cannot exceed Production MH.";
  }

  const additional = draft.additionalTowerWork.filter(
    (row) => clean(row.target_tower_id),
  );

  const seenTowers = new Set<string>();
  let additionalPercent = 0;

  for (const row of additional) {
    const target = clean(row.target_tower_id);

    if (target === draft.towerId) {
      return "An additional tower cannot be the primary tower.";
    }

    if (seenTowers.has(target)) {
      return "The same additional tower cannot be entered twice.";
    }

    seenTowers.add(target);

    const share = num(row.allocation_percent);
    if (share <= 0) {
      return "Each additional tower needs a production allocation greater than 0%.";
    }

    additionalPercent += share;
  }

  if (additionalPercent > 100.01) {
    return "Additional tower production allocation cannot exceed 100%.";
  }

  for (const transfer of draft.bundleTransfers) {
    if (
      !clean(transfer.source_tower_id) ||
      !clean(transfer.source_bundle_id) ||
      !clean(transfer.destination_bundle_id) ||
      num(transfer.quantity) <= 0
    ) {
      return "Complete each bundle transfer before saving the Daily Docket.";
    }
  }

  if (forSubmit) {
    if (draft.labourRows.filter((row) => clean(row.worker_name)).length === 0) {
      return "Add at least one worker before submitting the Daily Docket.";
    }

    if (!clean(draft.bcRepName) || !clean(draft.bcRepUserId)) {
      return "The logged-in BC representative could not be identified.";
    }

    if (!clean(draft.bcSignatureDataUrl)) {
      return "Capture the BC representative signature before submitting.";
    }
  }

  return "";
}

export default function DailyDocketScreen() {
  const routeParams = useLocalSearchParams<{
    projectId?: string | string[];
    towerId?: string | string[];
    docketId?: string | string[];
    source?: string | string[];
  }>();

  const routeProjectId = clean(firstParam(routeParams.projectId));
  const routeTowerId = clean(firstParam(routeParams.towerId));
  const routeDocketId = clean(firstParam(routeParams.docketId));
  const routeSource = clean(firstParam(routeParams.source));

  const { profile, session, status: authStatus, currentProjectId } = useAuth();
  const { effectiveOnline } = useSync();
  const { loading: accessLoading, can: canAccess } = useAccess();
  const userProfile = profile;

  const projectId = clean(currentProjectId) || routeProjectId;
  const projectName = clean(userProfile?.projectName);
  const projectNumber = clean(userProfile?.projectNumber);

  const [towers, setTowers] = useState<TowerRow[]>([]);
  const [dockets, setDockets] = useState<DocketListRow[]>([]);
  const [localDrafts, setLocalDrafts] = useState<LocalDailyDocketDraft[]>([]);
  const [selectedTowerId, setSelectedTowerId] = useState(
    routeTowerId,
  );
  const previousProjectId = useRef(projectId);
  useLayoutEffect(() => {
    if (previousProjectId.current !== projectId) {
      previousProjectId.current = projectId;
      listGeneration.current += 1;
      setSelectedTowerId("");
      setTowers([]);
      setDockets([]);
    }
  }, [projectId]);
  useEffect(() => {
    if (selectedTowerId && !towers.some((tower) => tower.id === selectedTowerId)) {
      setSelectedTowerId("");
    }
  }, [selectedTowerId, towers]);
  const [towerPickerOpen, setTowerPickerOpen] = useState(false);
  const [towerSearch, setTowerSearch] = useState("");
  const [search, setSearch] = useState("");

  const [loading, setLoading] = useState(true);
  const [listRefreshError, setListRefreshError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorHydrationError, setEditorHydrationError] = useState("");
  const [setupLoad, setSetupLoad] = useState<{
    cache: boolean;
    network: boolean;
    retrying: boolean;
    crews: DocketResourceState;
    people: DocketResourceState;
    crewsSuccessful: boolean;
    peopleSuccessful: boolean;
  }>({ cache: false, network: false, retrying: false, crews: "unavailable", people: "unavailable", crewsSuccessful: false, peopleSuccessful: false });
  useEffect(() => {
    if (__DEV__) console.debug("[docket-open] setup-loading-transition", setupLoad);
  }, [setupLoad]);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submissionInFlight = useRef(false);
  const submissionUncertainDocketId = useRef<string | null>(null);
  const [copyingPrevious, setCopyingPrevious] = useState(false);

  const [editorPayload, setEditorPayload] =
    useState<DailyDocketEditorPayload | null>(null);
  const [draft, setDraft] = useState<DailyDocketDraft | null>(null);
  const localDraftSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const draftRef = useRef<DailyDocketDraft | null>(null);
  const editorPayloadRef = useRef<DailyDocketEditorPayload | null>(null);
  const editorHydrationCache = useRef(new Map<string, DailyDocketEditorPayload>());
  const editorSetupCache = useRef(new Map<string, DocketSetupCache>());
  const editorEditedFields = useRef<Set<keyof DailyDocketDraft>>(new Set());
  const [step, setStep] = useState<DailyDocketStep>("setup");

  const directRouteHandled = useRef(false);
  const editorOpenInFlight = useRef(false);
  const editorOpenGeneration = useRef(0);
  const setupRefreshInFlight = useRef<number | null>(null);
  useEffect(() => () => { editorOpenGeneration.current += 1; }, []);
  const copyPreviousInFlight = useRef(false);
  const previousSnapshotCache = useRef(new Map<string, CopyPreviousResponse>());
  const listGeneration = useRef(0);
  const listRequest = useRef<{ projectId: string; promise: Promise<void> } | null>(null);

  const currentUserId = clean(userProfile?.userId) || clean(session?.user.id);
  const refreshLocalDrafts = useCallback(async () => {
    if (!currentUserId || !projectId) { setLocalDrafts([]); return; }
    setLocalDrafts(await listLocalDailyDocketDrafts(currentUserId, projectId));
  }, [currentUserId, projectId]);
  useEffect(() => { void refreshLocalDrafts(); }, [refreshLocalDrafts]);

  const loadList = useCallback(
    async (silent = false) => {
      if (!projectId) {
        setTowers([]);
        setDockets([]);
        if (!silent) setLoading(false);
        return;
      }

      // Wait only for local session restoration. This avoids unauthenticated
      // startup reads and does not wait for remote user verification.
      if (authStatus === "initialising") return;

      if (listRequest.current?.projectId === projectId) {
        await listRequest.current.promise;
        return;
      }

      const generation = ++listGeneration.current;
      const userId = clean(session?.user.id);
      const task = (async () => {
        const startedAt = Date.now();
        let hasCache = false;
        if (!silent) setLoading(true);
        setListRefreshError("");
        if (__DEV__) console.debug("[dockets-list] phase=auth_access", { sessionRestored: true, authenticated: authStatus === "signed_in", serverAccessCheckRequiredToPaint: false });

        const applyList = (nextTowers: TowerRow[], nextDockets: DocketListRow[]) => {
          if (generation !== listGeneration.current) return;
          setTowers(nextTowers);
          setDockets(nextDockets);
          setSelectedTowerId((current) => {
            if (current && nextTowers.some((tower) => tower.id === current)) return current;
            if (routeTowerId && nextTowers.some((tower) => tower.id === routeTowerId)) return routeTowerId;
            return nextTowers[0]?.id || "";
          });
        };

        // Cached list and tower metadata make the screen usable before network reads.
        if (userId) {
          const cacheStartedAt = Date.now();
          try {
            const raw = await AsyncStorage.getItem(docketListCacheKey(userId, projectId));
            if (generation !== listGeneration.current) return;
            if (raw) {
              const cached = JSON.parse(raw) as DocketListCache;
              if (cached.projectId === projectId && Array.isArray(cached.towers) && Array.isArray(cached.dockets)) {
                applyList(cached.towers, cached.dockets);
                hasCache = true;
              }
            }
            // Reuse tower/progress cache if this is the first docket-list visit on this device.
            if (!hasCache) {
              const progressRaw = await AsyncStorage.getItem(`tttracker:tower-progress:${projectId}`);
              if (generation !== listGeneration.current) return;
              if (progressRaw) {
                const progressCache = JSON.parse(progressRaw) as { towers?: TowerRow[] };
                if (Array.isArray(progressCache.towers)) {
                  // Progress cache supplies tower metadata only. Its compact
                  // docket rows omit list fields, so don't render them as full dockets.
                  applyList(progressCache.towers, []);
                  hasCache = true;
                }
              }
            }
          } catch (error) {
            if (__DEV__) console.debug("[dockets-list] cache-read-failed", { durationMs: Date.now() - cacheStartedAt, category: error instanceof Error ? error.name : "unknown" });
          } finally {
            if (__DEV__) console.debug("[dockets-list] cache", { durationMs: Date.now() - cacheStartedAt, hit: hasCache });
            if (!silent && generation === listGeneration.current) setLoading(false);
          }
        } else if (!silent && generation === listGeneration.current) {
          setLoading(false);
        }

        const queryStartedAt = Date.now();
        try {
          const towerQueryStartedAt = Date.now();
          const docketQueryStartedAt = Date.now();
          const [towerResult, docketResult] = await Promise.all([
            supabase.from("towers").select("id,project_id,name,line,status,progress,extra_data").eq("project_id", projectId).then((result) => {
              if (__DEV__) console.debug("[dockets-list] phase=tower_query", { durationMs: Date.now() - towerQueryStartedAt, status: result.error ? "error" : "success" });
              return result;
            }),
            supabase.from("tower_daily_dockets").select("id,project_id,tower_id,docket_date,crew,leading_hand,approval_status,approval_revision,assembly_percent,erection_percent,raw_manhours,production_manhours,incident_occurred,incident_type,created_at").eq("project_id", projectId).is("deleted_at", null).order("docket_date", { ascending: false }).then((result) => {
              if (__DEV__) console.debug("[dockets-list] phase=docket_query", { durationMs: Date.now() - docketQueryStartedAt, status: result.error ? "error" : "success" });
              return result;
            }),
          ]);
          if (towerResult.error) throw towerResult.error;
          if (docketResult.error) throw docketResult.error;
          if (generation !== listGeneration.current) return;

          const nextTowers = ((towerResult.data ?? []) as TowerRow[]).sort(naturalTowerSort);
          const nextDockets = (docketResult.data ?? []) as DocketListRow[];
          applyList(nextTowers, nextDockets);
          if (userId) {
            void AsyncStorage.setItem(docketListCacheKey(userId, projectId), JSON.stringify({ projectId, towers: nextTowers, dockets: nextDockets } satisfies DocketListCache)).catch(() => undefined);
          }
          if (__DEV__) console.debug("[dockets-list] queries", { durationMs: Date.now() - queryStartedAt, towers: nextTowers.length, dockets: nextDockets.length, cacheHit: hasCache });
          if (__DEV__) console.debug("[dockets-list] phase=response", { durationMs: Date.now() - startedAt, rows: nextDockets.length, cacheHit: hasCache, separateProgressQuery: false });
        } catch (error) {
          if (generation !== listGeneration.current) return;
          setListRefreshError(hasCache ? "Showing saved Daily Dockets. Could not refresh." : "Daily Dockets are unavailable while offline. Retry when connected.");
          if (__DEV__) console.warn("[dockets-list] refresh-failed", { durationMs: Date.now() - queryStartedAt, category: error instanceof Error ? error.name : "unknown", cacheHit: hasCache });
        } finally {
          if (generation === listGeneration.current) {
            setLoading(false);
            if (__DEV__) console.debug("[dockets-list] total", { durationMs: Date.now() - startedAt, cacheHit: hasCache });
          }
        }
      })();
      const tracked = task.finally(() => {
        if (listRequest.current?.promise === tracked) listRequest.current = null;
      });
      listRequest.current = { projectId, promise: tracked };
      await tracked;
    },
    [authStatus, projectId, routeTowerId, session?.user.id],
  );

  useEffect(() => {
    directRouteHandled.current = false;
    editorOpenGeneration.current += 1;
    setSearch("");
    setEditorPayload(null);
    editorPayloadRef.current = null;
    setDraft(null);
    draftRef.current = null;
    editorEditedFields.current.clear();
    void loadList();
  }, [loadList, projectId]);

  const hydrateNewEditor = useCallback(async (input: { projectId: string; towerId: string; userId: string; generation: number; startedAt: number; retrying?: boolean }) => {
    if (setupRefreshInFlight.current === input.generation) return;
    setupRefreshInFlight.current = input.generation;
    setEditorHydrationError("");
    setSetupLoad(previous => ({
      ...previous,
      network: true,
      retrying: Boolean(input.retrying),
      crews: previous.crewsSuccessful ? previous.crews : "loading",
      people: previous.peopleSuccessful ? previous.people : "loading",
    }));
    if (__DEV__) console.info("[docket-open] editor-fetch-start", { projectId: input.projectId, towerId: input.towerId, retrying: Boolean(input.retrying) });
    const controller = new AbortController();
    try {
      const hydrated = await withDocketSetupTimeout(
        getDailyDocketEditor({ projectId: input.projectId, towerId: input.towerId, signal: controller.signal }),
        20_000,
        "editor fetch",
        () => controller.abort(),
      );
      if (input.generation !== editorOpenGeneration.current) return;
      const currentDraft = draftRef.current;
      const currentPayload = editorPayloadRef.current;
      if (!currentDraft || !currentPayload) return;
      const merged = mergeNewDailyDocketHydration({
        currentPayload, currentDraft, hydrated, editedFields: editorEditedFields.current,
        expectedDocketId: currentDraft.docketId || "",
      });
      if (!merged) return;
      const nextSetup = updatedDocketSetupCache(editorSetupCache.current.get(input.projectId) || null, hydrated);
      editorSetupCache.current.set(input.projectId, nextSetup);
      void AsyncStorage.setItem(docketSetupCacheKey(input.userId, input.projectId), JSON.stringify(nextSetup)).catch(error => {
        if (__DEV__) console.warn("[docket-open] setup-cache-write-failed", { category: error instanceof Error ? error.name : "unknown" });
      });
      draftRef.current = merged.draft;
      editorPayloadRef.current = merged.payload;
      editorHydrationCache.current.set(input.projectId, merged.payload);
      setDraft(merged.draft);
      setEditorPayload(merged.payload);
      setSetupLoad(previous => ({
        ...previous,
        crewsSuccessful: Array.isArray(nextSetup.crews),
        peopleSuccessful: Array.isArray(nextSetup.employees),
        crews: docketResourceState(merged.payload.crews, Array.isArray(nextSetup.crews), false),
        people: docketResourceState(merged.payload.employees, Array.isArray(nextSetup.employees), false),
      }));
      const failures = hydrated.setupFailures || [];
      setEditorHydrationError(failures.length ? "Some docket setup data could not be refreshed. Saved data remains available; retry when online." : "");
      if (__DEV__) console.info("[docket-open] hydration", { elapsedMs: Date.now() - input.startedAt, crews: merged.payload.crews.length, personnel: merged.payload.employees.length, crewStatus: failures.includes("crews") ? "failed" : "success", peopleStatus: failures.includes("employees") ? "failed" : "success", failures });
    } catch (error) {
      if (input.generation !== editorOpenGeneration.current) return;
      setEditorHydrationError("Some docket setup data could not be refreshed. Your blank draft is still open; you can continue entering information.");
      if (__DEV__) console.warn("[docket-open] hydration-unavailable", { elapsedMs: Date.now() - input.startedAt, request: "/api/mobile/daily-dockets/editor", httpStatus: error instanceof ApiRequestError ? error.status : null, responseReceived: error instanceof ApiRequestError, category: error instanceof Error ? error.name : "unknown", message: error instanceof Error ? error.message : String(error), crewStatus: "failed", peopleStatus: "failed" });
    } finally {
      if (setupRefreshInFlight.current === input.generation) setupRefreshInFlight.current = null;
      if (input.generation === editorOpenGeneration.current) {
        setSetupLoad(previous => ({
          ...previous,
          network: false,
          retrying: false,
          crews: docketResourceState(editorPayloadRef.current?.crews || [], previous.crewsSuccessful, false),
          people: docketResourceState(editorPayloadRef.current?.employees || [], previous.peopleSuccessful, false),
        }));
        if (__DEV__) console.info("[docket-open] editor-fetch-end", { elapsedMs: Date.now() - input.startedAt, projectId: input.projectId });
      }
    }
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await loadList(true);
    setRefreshing(false);
  }, [loadList]);

  const openEditor = useCallback(
    async (args: {
      towerId: string;
      docketId?: string;
      mode: "create" | "edit" | "view";
    }) => {
      if (!projectId || !args.towerId || editorOpenInFlight.current || editorLoading || draftRef.current || editorPayloadRef.current) return;

      editorOpenInFlight.current = true;
      const generation = ++editorOpenGeneration.current;

      if (args.mode === "create" && !args.docketId) {
        const startedAt = Date.now();
        try {
          if (authStatus === "signed_out") throw new Error("Sign in to create a Daily Docket.");
          const userId = clean(userProfile?.userId) || clean(session?.user.id);
          if (!userId) throw new Error("Your signed-in profile is still loading. Try again in a moment.");
          const tower = towers.find((row) => row.id === args.towerId);
          if (!tower) throw new Error("Select a loaded tower before creating a Daily Docket.");

          const today = localDate();
          const previousDate = dockets
            .filter((row) => row.tower_id === args.towerId && clean(row.docket_date) && clean(row.docket_date) <= today)
            .map((row) => clean(row.docket_date))
            .sort()
            .at(-1) || null;
          const docketDate = recommendedDocketDate(previousDate, today);
          const identityName = clean(userProfile?.fullName) || clean(session?.user.user_metadata?.full_name) || clean(session?.user.email).split("@")[0] || "User";
          const identityEmail = clean(userProfile?.email) || clean(session?.user.email);
          const identity = {
            userId,
            employeeId: userProfile?.employeeId || null,
            name: identityName,
            email: identityEmail,
            display: identityEmail ? `${identityName} · ${identityEmail}` : identityName,
          };
          const towerOption = {
            id: tower.id,
            project_id: tower.project_id,
            name: towerName(tower),
            line: tower.line,
            status: tower.status,
            progress: tower.progress,
            has_body_extension: typeof tower.extra_data?.has_body_extension === "boolean" ? tower.extra_data.has_body_extension : true,
          };
          const localShell = createLocalDailyDocketShell({
            projectId,
            projectName,
            projectNumber: projectNumber || null,
            tower: towerOption,
            docketDate,
            docketId: createClientUuid(),
            identity,
            defaults: MOBILE_DOCKET_DEFAULTS,
            createBlankDraft: createBlankDailyDocketDraft,
          });
          const cachedPayload = editorHydrationCache.current.get(projectId);
          const cachedSetup = editorSetupCache.current.get(projectId) || (cachedPayload
            ? updatedDocketSetupCache(null, cachedPayload)
            : null);
          if (cachedSetup) editorSetupCache.current.set(projectId, cachedSetup);
          const localTowers = towers.map((row) => ({
            id: row.id,
            project_id: row.project_id,
            name: towerName(row),
            line: row.line,
            status: row.status,
            progress: row.progress,
            has_body_extension: typeof row.extra_data?.has_body_extension === "boolean" ? row.extra_data.has_body_extension : true,
          }));
          const localPayload: DailyDocketEditorPayload = cachedPayload ? {
            ...cachedPayload,
            ...localShell,
            towers: localTowers,
            crews: cachedPayload.crews,
            employees: cachedPayload.employees,
            productivityTowers: cachedPayload.productivityTowers,
            towerProgress: cachedPayload.towerProgress,
            defectIssueTypes: cachedPayload.defectIssueTypes,
            defectAssignees: cachedPayload.defectAssignees,
            towerDefects: cachedPayload.towerDefects,
            outstandingMaterials: cachedPayload.outstandingMaterials,
            activeBundleTransfers: cachedPayload.activeBundleTransfers,
            bundleReplacementStatus: cachedPayload.bundleReplacementStatus,
          } : { ...localShell, towers: localTowers };
          const readyPayload = cachedSetup ? applyDocketSetupCache(localPayload, cachedSetup) : localPayload;

          // State construction and navigation happen before any network call.
          editorEditedFields.current.clear();
          previousSnapshotCache.current.clear();
          draftRef.current = readyPayload.draft;
          editorPayloadRef.current = readyPayload;
          setEditorHydrationError("");
          const crewsSuccessful = Array.isArray(cachedSetup?.crews);
          const peopleSuccessful = Array.isArray(cachedSetup?.employees);
          setSetupLoad({
            cache: true,
            network: false,
            retrying: false,
            crews: docketResourceState(readyPayload.crews, crewsSuccessful, !crewsSuccessful),
            people: docketResourceState(readyPayload.employees, peopleSuccessful, !peopleSuccessful),
            crewsSuccessful,
            peopleSuccessful,
          });
          setEditorPayload(readyPayload);
          setDraft(readyPayload.draft);
          setStep("setup");
          setEditorLoading(false);
          editorOpenInFlight.current = false;

          if (__DEV__) console.info("[docket-open] local-shell", { runtimeVersion: Updates.runtimeVersion, updateId: Updates.updateId, createdAt: Updates.createdAt?.toISOString() ?? null, elapsedMs: Date.now() - startedAt, towerCached: true, projectCached: Boolean(projectName), docketId: readyPayload.draft.docketId });

          // The shell is already visible. Bound the local read before starting
          // the independent network refresh.
          void (async () => {
              if (__DEV__) console.info("[docket-open] setup-cache-start", { projectId, towerId: args.towerId });
              try {
                const raw = await withDocketSetupTimeout(
                  AsyncStorage.getItem(docketSetupCacheKey(userId, projectId)),
                  3_000,
                  "setup cache",
                );
                if (generation !== editorOpenGeneration.current) return;
                const saved = validDocketSetupCache(raw ? JSON.parse(raw) : null, projectId);
                if (saved) {
                  const combined = mergeDocketSetupCaches(editorSetupCache.current.get(projectId) || null, saved);
                  editorSetupCache.current.set(projectId, combined);
                  const current = editorPayloadRef.current;
                  if (current?.draft.docketId === readyPayload.draft.docketId) {
                    const next = applyDocketSetupCache(current, combined);
                    editorPayloadRef.current = next;
                    setEditorPayload(next);
                    setSetupLoad(previous => ({
                      ...previous,
                      crewsSuccessful: Array.isArray(combined.crews),
                      peopleSuccessful: Array.isArray(combined.employees),
                      crews: docketResourceState(next.crews, Array.isArray(combined.crews), !Array.isArray(combined.crews)),
                      people: docketResourceState(next.employees, Array.isArray(combined.employees), !Array.isArray(combined.employees)),
                    }));
                    if (__DEV__) console.info("[docket-open] setup-cache", { crews: combined.crews?.length, personnel: combined.employees?.length, elapsedMs: Date.now() - startedAt });
                  }
                }
              } catch (error) {
                if (__DEV__) console.warn("[docket-open] setup-cache-read-failed", { category: error instanceof Error ? error.name : "unknown", message: error instanceof Error ? error.message : String(error) });
              } finally {
                if (generation === editorOpenGeneration.current) setSetupLoad(previous => ({ ...previous, cache: false }));
                if (__DEV__) console.info("[docket-open] setup-cache-end", { elapsedMs: Date.now() - startedAt });
              }
              if (generation === editorOpenGeneration.current) await hydrateNewEditor({ projectId, towerId: args.towerId, userId, generation, startedAt });
          })();
        } catch (error) {
          if (generation === editorOpenGeneration.current) {
            Alert.alert("Daily Docket could not be opened", errorMessage(error));
          }
          editorOpenInFlight.current = false;
        }
        return;
      }

      setEditorLoading(true);

      try {
        const payload = await getDailyDocketEditor({
          projectId,
          towerId: args.towerId,
          docketId: args.docketId || null,
        });

        if (generation !== editorOpenGeneration.current) return;

        const nextDraft: DailyDocketDraft = {
          ...payload.draft,
          mode: args.mode,
          bcRepName:
            clean(payload.draft.bcRepName) || payload.identity.name,
          bcRepEmail:
            clean(payload.draft.bcRepEmail) || payload.identity.email,
          bcRepUserId:
            clean(payload.draft.bcRepUserId) || payload.identity.userId,
        };

        editorPayloadRef.current = payload;
        draftRef.current = nextDraft;
        editorHydrationCache.current.set(projectId, { ...payload, draft: nextDraft });
        const setup = updatedDocketSetupCache(editorSetupCache.current.get(projectId) || null, payload);
        editorSetupCache.current.set(projectId, setup);
        setSetupLoad({
          cache: false, network: false, retrying: false,
          crews: docketResourceState(payload.crews, Array.isArray(setup.crews), false),
          people: docketResourceState(payload.employees, Array.isArray(setup.employees), false),
          crewsSuccessful: Array.isArray(setup.crews),
          peopleSuccessful: Array.isArray(setup.employees),
        });
        if (currentUserId) void AsyncStorage.setItem(docketSetupCacheKey(currentUserId, projectId), JSON.stringify(setup)).catch(() => undefined);
        editorEditedFields.current.clear();
        setEditorPayload(payload);
        setDraft(nextDraft);
        setStep("setup");
      } catch (error) {
        if (generation === editorOpenGeneration.current) {
          Alert.alert(
            "Daily Docket could not be opened",
            errorMessage(error),
          );
        }
      } finally {
        if (generation === editorOpenGeneration.current) setEditorLoading(false);
        editorOpenInFlight.current = false;
      }
    },
    [authStatus, currentUserId, dockets, editorLoading, hydrateNewEditor, projectId, projectName, projectNumber, session, towers, userProfile],
  );

  const retryCrewSetup = useCallback(() => {
    const current = draftRef.current;
    if (!projectId || !currentUserId || !current || current.mode !== "create" || setupLoad.cache || setupLoad.network) return;
    void hydrateNewEditor({ projectId, towerId: current.towerId, userId: currentUserId, generation: editorOpenGeneration.current, startedAt: Date.now(), retrying: true });
  }, [currentUserId, hydrateNewEditor, projectId, setupLoad.cache, setupLoad.network]);

  const handleEditorDraftChange = useCallback((next: DailyDocketDraft) => {
    const current = draftRef.current;
    if (current && current.docketId === next.docketId) {
      (Object.keys(next) as (keyof DailyDocketDraft)[]).forEach((field) => {
        if (JSON.stringify(current[field]) !== JSON.stringify(next[field])) editorEditedFields.current.add(field);
      });
    }
    draftRef.current = next;
    setDraft(next);
    if (currentUserId && projectId && next.mode !== "view") {
      if (localDraftSaveTimer.current) clearTimeout(localDraftSaveTimer.current);
      localDraftSaveTimer.current = setTimeout(() => {
        void saveLocalDailyDocketDraft(currentUserId, projectId, next)
          .then(refreshLocalDrafts)
          .catch((error) => { if (__DEV__) console.warn("[daily-docket] local draft persistence failed", error instanceof Error ? error.name : "unknown"); });
      }, 350);
    }
  }, [currentUserId, projectId, refreshLocalDrafts]);

  useEffect(() => {
    if (
      directRouteHandled.current ||
      loading ||
      !projectId ||
      !routeTowerId ||
      !towers.some((tower) => tower.id === routeTowerId)
    ) {
      return;
    }

    directRouteHandled.current = true;
    setSelectedTowerId(routeTowerId);

    if (routeDocketId) {
      const row = dockets.find((item) => item.id === routeDocketId);
      const reviewLink = /review|approval/i.test(routeSource);
      const mode =
        reviewLink || isLockedStatus(row?.approval_status)
          ? "view"
          : "edit";

      void openEditor({
        towerId: routeTowerId,
        docketId: routeDocketId,
        mode,
      });
    } else if (/create|new/i.test(routeSource)) {
      void openEditor({
        towerId: routeTowerId,
        mode: "create",
      });
    }
  }, [
    dockets,
    loading,
    openEditor,
    projectId,
    routeDocketId,
    routeSource,
    routeTowerId,
    towers,
  ]);

  const selectedTower = towers.find(
    (tower) => tower.id === selectedTowerId,
  );

  const visibleDockets = useMemo(() => {
    const query = search.trim().toLowerCase();

    return dockets.filter((docket) => {
      if (docket.tower_id !== selectedTowerId) return false;
      if (!query) return true;

      return [
        docket.docket_date,
        docket.leading_hand,
        docket.crew,
        approvalLabel(docket.approval_status),
      ]
        .map(clean)
        .some((value) => value.toLowerCase().includes(query));
    });
  }, [dockets, search, selectedTowerId]);

  const towerDockets = useMemo(
    () => dockets.filter((docket) => docket.tower_id === selectedTowerId),
    [dockets, selectedTowerId],
  );

  const summary = useMemo(
    () => ({
      count: towerDockets.length,
      raw: towerDockets.reduce(
        (sum, docket) => sum + Math.max(0, num(docket.raw_manhours)),
        0,
      ),
      production: towerDockets.reduce(
        (sum, docket) =>
          sum + Math.max(0, num(docket.production_manhours)),
        0,
      ),
      pending: towerDockets.filter((docket) =>
        ["submitted_bc", "client_pending"].includes(
          clean(docket.approval_status),
        ),
      ).length,
    }),
    [towerDockets],
  );

  const filteredTowers = useMemo(() => {
    const query = towerSearch.trim().toLowerCase();
    if (!query) return towers;

    return towers.filter((tower) =>
      [towerName(tower), tower.line]
        .map(clean)
        .some((value) => value.toLowerCase().includes(query)),
    );
  }, [towerSearch, towers]);

  const copyPrevious = async () => {
    const openingDraft = draftRef.current;
    if (!openingDraft || !projectId || copyPreviousInFlight.current) return;
    copyPreviousInFlight.current = true;
    setCopyingPrevious(true);
    const generation = editorOpenGeneration.current;
    const draftId = openingDraft.docketId;
    const towerId = openingDraft.towerId;
    const docketDate = openingDraft.docketDate;
    const cacheKey = `${projectId}:${towerId}:${docketDate}`;
    try {
      const knownPrevious = dockets
        .filter((row) => row.tower_id === towerId && clean(row.docket_date) < docketDate &&
          ["", "legacy", "submitted_bc", "client_pending", "final", "legacy_final"].includes(clean(row.approval_status)))
        .sort((a, b) => clean(b.docket_date).localeCompare(clean(a.docket_date)))[0];
      const response = previousSnapshotCache.current.get(cacheKey) ?? await getPreviousDailyDocketSnapshot({
        projectId, towerId, docketDate, previousDocketId: knownPrevious?.id,
      });
      if (generation !== editorOpenGeneration.current) return;
      const current = draftRef.current;
      if (!current || current.mode !== "create" || current.docketId !== draftId || current.projectId !== projectId ||
          current.towerId !== towerId || current.docketDate !== docketDate) return;
      if (!response.found) {
        Alert.alert("No previous Daily Docket", "No previous Daily Docket was found for this tower.");
        return;
      }
      const nextDraft = applyPreviousDocketSnapshot(current, response);
      if (!nextDraft) return;
      const crew = editorPayloadRef.current?.crews.find((row) => {
        const value = nextDraft.crewName.toLowerCase();
        return value === clean(row.crew_name).toLowerCase() || value === clean(row.crew_number).toLowerCase() ||
          value === [clean(row.crew_number), clean(row.crew_name)].filter(Boolean).join(" - ").toLowerCase();
      });
      nextDraft.selectedCrewId = crew?.id || "";
      previousSnapshotCache.current.set(cacheKey, response);
      COPYABLE_DOCKET_FIELDS.forEach((field) => editorEditedFields.current.add(field));
      if (crew) editorEditedFields.current.add("selectedCrewId");
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setStep("setup");
      Alert.alert(
        "Previous Daily Docket loaded",
        "Crew, production defaults, plant and tower progress were carried forward. Your current date and draft ID were kept.",
      );
    } catch (error) {
      if (generation === editorOpenGeneration.current) Alert.alert(
        "Could not copy previous Daily Docket",
        `Previous docket could not be loaded. Your current draft has not been changed. ${errorMessage(error)}`,
      );
    } finally {
      copyPreviousInFlight.current = false;
      setCopyingPrevious(false);
    }
  };

  const continueLocalDraft = async (item: LocalDailyDocketDraft) => {
    const tower = towers.find((candidate) => candidate.id === item.draft.towerId);
    if (!tower) {
      Alert.alert("Tower unavailable offline", "Refresh the project tower list while online, then continue this saved draft.");
      return;
    }
    await openEditor({ towerId: tower.id, mode: "create" });
    const payload = editorPayloadRef.current;
    if (!payload) return;
    const resumed = { ...item.draft, mode: "create" as const };
    editorEditedFields.current = new Set(Object.keys(resumed) as (keyof DailyDocketDraft)[]);
    draftRef.current = resumed;
    editorPayloadRef.current = { ...payload, draft: resumed };
    setDraft(resumed);
    setEditorPayload({ ...payload, draft: resumed });
    setSelectedTowerId(resumed.towerId);
  };

  const saveDraft = async (showAlert = true) => {
    if (!draft || !editorPayload || saving) return null;

    const validation = validateDraft(draft, false);
    if (validation) {
      Alert.alert("Check Daily Docket", validation);
      return null;
    }

    if (localDraftSaveTimer.current) clearTimeout(localDraftSaveTimer.current);
    setSaving(true);

    try {
      if (!effectiveOnline) {
        if (draft.mode !== "create") {
          throw new Error("Existing Daily Dockets can’t be edited offline yet. Your current changes remain on this device while you reconnect.");
        }
        if (!currentUserId || !projectId) throw new Error("A signed-in user and selected project are required to save an offline draft.");
        await saveLocalDailyDocketDraft(currentUserId, projectId, {
          ...draft,
          bcRepName: clean(draft.bcRepName) || editorPayload.identity.name,
          bcRepEmail: clean(draft.bcRepEmail) || editorPayload.identity.email,
          bcRepUserId: clean(draft.bcRepUserId) || editorPayload.identity.userId,
        });
        await refreshLocalDrafts();
        editorOpenGeneration.current += 1;
        setSetupLoad(previous => ({ ...previous, cache: false, network: false, retrying: false }));
        editorPayloadRef.current = null;
        draftRef.current = null;
        setEditorPayload(null);
        setDraft(null);
        setStep("setup");
        if (showAlert) Alert.alert("Draft saved on this device", "This Daily Docket is saved locally and has not been submitted. It will remain available to continue when you return.");
        return draft.docketId;
      }
      const result = await saveDailyDocket({
        ...draft,
        bcRepName:
          clean(draft.bcRepName) || editorPayload.identity.name,
        bcRepEmail:
          clean(draft.bcRepEmail) || editorPayload.identity.email,
        bcRepUserId:
          clean(draft.bcRepUserId) || editorPayload.identity.userId,
      });
      if (currentUserId && projectId && draft.docketId) {
        await removeLocalDailyDocketDraft(currentUserId, projectId, draft.docketId);
        await refreshLocalDrafts();
      }

      // Saving a draft is treated as completing the current docket action.
      // Refresh the register and close the editor instead of immediately
      // reopening the saved docket in Edit mode.
      setSelectedTowerId(draft.towerId);
      await loadList(true);
      editorOpenGeneration.current += 1;
      setSetupLoad(previous => ({ ...previous, cache: false, network: false, retrying: false }));
      editorPayloadRef.current = null;
      draftRef.current = null;
      setEditorPayload(null);
      setDraft(null);
      setStep("setup");

      if (showAlert) {
        Alert.alert(
          "Draft saved",
          `Raw ${result.rawManhours.toFixed(2)} MH · Production ${result.productionManhours.toFixed(2)} MH`,
        );
      }

      return result.docketId;
    } catch (error) {
      Alert.alert("Daily Docket could not be saved", errorMessage(error));
      return null;
    } finally {
      setSaving(false);
    }
  };

  const submit = async () => {
    if (!draft || !editorPayload || submitting || saving) return;

    const validation = validateDraft(draft, true);
    if (validation) {
      Alert.alert("Check Daily Docket", validation);
      return;
    }

    Alert.alert(
      "Submit Daily Docket?",
      "This submits the signed docket into the BC approval workflow. It will be locked from normal editing after submission.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Submit",
          onPress: () => {
            void (async () => {
              if (submissionInFlight.current) return;
              submissionInFlight.current = true;
              if (localDraftSaveTimer.current) clearTimeout(localDraftSaveTimer.current);
              setSubmitting(true);

              try {
                const submissionDraft = {
                  ...draft,
                  docketId: draft.docketId || createClientUuid(),
                  bcRepName: editorPayload.identity.name,
                  bcRepEmail: editorPayload.identity.email,
                  bcRepUserId: editorPayload.identity.userId,
                  bcSignedAt:
                    clean(draft.bcSignedAt) || new Date().toISOString(),
                };
                setDraft(submissionDraft);
                const docketId = submissionDraft.docketId;
                const unknownSubmissionMessage = "We couldn't confirm whether this docket was submitted. The docket remains open on this device. Check its status when the connection returns before submitting again.";
                const checkServerStatus = async () => {
                  Alert.alert("Checking submission status", "TTTracker is checking whether this Daily Docket reached the approval workflow.");
                  return reconcileDailyDocketSubmissionStatus(
                    () => getDailyDocketSubmissionStatus(projectId, docketId),
                  );
                };
                const makeAlreadySubmittedResult = (status: { status: string; revision: number; submittedAt: string | null }) => ({
                  success: true as const,
                  docketId,
                  status: status.status,
                  submittedAt: status.submittedAt || new Date().toISOString(),
                  revision: status.revision,
                  reviewers: 0,
                  alreadySubmitted: true,
                });

                const reconcile = async (originalError: unknown) => {
                  if (!isAmbiguousDailyDocketMutationFailure(originalError)) throw originalError;
                  const reconciliation = await checkServerStatus();
                  if (reconciliation.state === "submitted") {
                    submissionUncertainDocketId.current = null;
                    return makeAlreadySubmittedResult(reconciliation.result);
                  }
                  if (reconciliation.state === "not_submitted") {
                    throw new Error("TTTracker confirmed this docket has not been submitted. Its draft remains open on this device; you can retry manually when ready.");
                  }
                  submissionUncertainDocketId.current = docketId;
                  throw new Error(unknownSubmissionMessage);
                };

                let reconciledSubmission: Awaited<ReturnType<typeof submitDailyDocketForBc>> | null = null;
                if (submissionUncertainDocketId.current === docketId) {
                  const reconciliation = await checkServerStatus();
                  if (reconciliation.state === "submitted") {
                    submissionUncertainDocketId.current = null;
                    reconciledSubmission = makeAlreadySubmittedResult(reconciliation.result);
                  } else if (reconciliation.state === "not_submitted") {
                    submissionUncertainDocketId.current = null;
                  } else {
                    throw new Error(unknownSubmissionMessage);
                  }
                }

                if (!reconciledSubmission) {
                  try {
                    const saveResult = await saveDailyDocket(submissionDraft);
                    if (saveResult.docketId !== docketId) {
                      throw new Error("The saved Daily Docket ID did not match the local submission ID.");
                    }
                  } catch (error) {
                    reconciledSubmission = await reconcile(error);
                  }
                }

                if (!reconciledSubmission) {
                  reconciledSubmission = await submitDailyDocketForBc(docketId).catch(reconcile);
                }
                const submitted = reconciledSubmission;
                if (currentUserId && projectId) {
                  await removeLocalDailyDocketDraft(currentUserId, projectId, docketId);
                  await refreshLocalDrafts();
                }
                if (submissionUncertainDocketId.current === docketId) {
                  submissionUncertainDocketId.current = null;
                }

                await loadList(true);
                editorOpenGeneration.current += 1;
                setSetupLoad(previous => ({ ...previous, cache: false, network: false, retrying: false }));
                editorPayloadRef.current = null;
                draftRef.current = null;
                setEditorHydrationError("");
                setEditorPayload(null);
                setDraft(null);
                setStep("setup");

                Alert.alert(
                  "Daily Docket submitted",
                  submitted.alreadySubmitted
                    ? `This docket was already submitted (R${String(submitted.revision).padStart(2, "0")}, ${submitted.status}). No second submission was created.`
                    : [
                        `Revision R${String(submitted.revision).padStart(2, "0")} submitted for BC approval.`,
                        submitted.reviewers
                          ? `${submitted.reviewers} reviewer${submitted.reviewers === 1 ? "" : "s"} will be notified.`
                          : "",
                        submitted.warning || "",
                      ].filter(Boolean).join("\n\n"),
                );
              } catch (error) {
                const message = errorMessage(error);
                const ambiguous = message.includes("couldn't confirm whether this docket was submitted");
                Alert.alert(
                  ambiguous ? "Submission status unclear" : "Daily Docket could not be submitted",
                  message,
                );
              } finally {
                submissionInFlight.current = false;
                setSubmitting(false);
              }
            })();
          },
        },
      ],
    );
  };

  const closeEditor = () => {
    if (saving || submitting) return;

    editorOpenGeneration.current += 1;
    setSetupLoad(previous => ({ ...previous, cache: false, network: false, retrying: false }));
    setEditorHydrationError("");
    editorPayloadRef.current = null;
    draftRef.current = null;
    setEditorPayload(null);
    setDraft(null);
    setStep("setup");
  };

  const runLifecycleAction = (docket: DocketListRow, action: "retract" | "delete") => {
    const title = action === "retract" ? "Retract Daily Docket?" : "Delete Daily Docket?";
    const message = action === "retract"
      ? "Retract this submitted docket for editing?"
      : "Delete this Daily Docket? It will be removed from active project records.";
    Alert.alert(title, message, [
      { text: "Cancel", style: "cancel" },
      { text: action === "retract" ? "Retract" : "Delete", style: action === "delete" ? "destructive" : "default", onPress: () => { void (async () => {
        try {
          await runDailyDocketLifecycleAction(docket.id, action);
          await loadList(true);
        } catch (error) { Alert.alert("Daily Docket action failed", errorMessage(error)); }
      })(); } },
    ]);
  };

  const editorLocked = Boolean(
    draft &&
      (draft.mode === "view" || isLockedStatus(draft.approvalStatus)),
  );

  // Access state is restored from cache on mobile. Let a cached-session user
  // render the local docket shell while that cache/server refresh is pending;
  // the editor and save APIs continue to enforce permission server-side.
  if (!accessLoading && !canAccess("mobile.daily_dockets")) {
    return (
      <PermissionScreen permission="mobile.daily_dockets">
        <View />
      </PermissionScreen>
    );
  }

  if (loading) {
    return (
      <SafeAreaView edges={["left", "right", "bottom"]} style={styles.safe}>
        <View style={styles.loading}>
          <ActivityIndicator size="large" color="#2563eb" />
          <Text style={styles.loadingText}>Loading saved Daily Dockets…</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.screen}>
          {listRefreshError ? (
            <Pressable onPress={() => void loadList(true)} style={{ marginBottom: 8 }}>
              <Text style={{ color: "#9a3412", fontSize: 12 }}>{listRefreshError} Tap to retry.</Text>
            </Pressable>
          ) : null}
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={styles.eyebrow}>OPERATIONS</Text>
              <Text style={styles.title}>Daily Dockets</Text>
              <Text style={styles.subtitle}>
                {projectNumber
                  ? `${projectNumber}${projectName ? ` · ${projectName}` : ""}`
                  : projectName || "No project selected"}
              </Text>
            </View>

            <Pressable
              disabled={!projectId || !selectedTowerId || editorLoading}
              onPress={() =>
                void openEditor({
                  towerId: selectedTowerId,
                  mode: "create",
                })
              }
              style={[
                styles.addButton,
                (!projectId || !selectedTowerId || editorLoading) &&
                  styles.disabled,
              ]}
            >
              {editorLoading ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <Ionicons name="add" size={22} color="#fff" />
              )}
            </Pressable>
          </View>

          {!projectId ? (
            <EmptyState
              icon="folder-open-outline"
              title="No project selected"
              body="Select a project from Home before opening Daily Dockets."
            />
          ) : (
            <FlatList
              data={visibleDockets}
              keyExtractor={(item) => item.id}
              renderItem={({ item }) => {
                const tone = statusTone(item.approval_status);
                const overall =
                  num(item.assembly_percent) * 0.5 +
                  num(item.erection_percent) * 0.5;
                const locked = isLockedStatus(item.approval_status);

                return (
                  <View style={styles.docketCard}>
                    <Pressable
                      onPress={() =>
                        void openEditor({
                          towerId: item.tower_id,
                          docketId: item.id,
                          mode: locked ? "view" : "edit",
                        })
                      }
                    >
                      <View style={styles.docketTop}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.docketDate}>
                            {prettyDate(item.docket_date)}
                          </Text>
                          <Text style={styles.docketMeta}>
                            {item.leading_hand || "No Leading Hand"}
                            {item.crew ? ` · ${item.crew}` : ""}
                          </Text>
                        </View>
                        <View
                          style={[
                            styles.status,
                            { backgroundColor: tone.background },
                          ]}
                        >
                          <Text
                            style={[
                              styles.statusText,
                              { color: tone.text },
                            ]}
                          >
                            {approvalLabel(item.approval_status)}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.progressBlock}>
                        <View style={styles.progressLabels}>
                          <Text style={styles.progressLabel}>Progress</Text>
                          <Text style={styles.progressValue}>
                            {overall.toFixed(1)}%
                          </Text>
                        </View>
                        <View style={styles.progressTrack}>
                          <View
                            style={[
                              styles.progressFill,
                              {
                                width: `${Math.max(
                                  0,
                                  Math.min(100, overall),
                                )}%`,
                              },
                            ]}
                          />
                        </View>
                      </View>

                      <View style={styles.cardMetrics}>
                        <MiniMetric
                          label="Raw MH"
                          value={num(item.raw_manhours).toFixed(1)}
                        />
                        <MiniMetric
                          label="Prod MH"
                          value={num(item.production_manhours).toFixed(1)}
                        />
                        <MiniMetric
                          label="Revision"
                          value={`R${String(
                            Math.max(0, num(item.approval_revision)),
                          ).padStart(2, "0")}`}
                        />
                        <MiniMetric
                          label="Safety"
                          value={item.incident_occurred ? "Yes" : "—"}
                        />
                      </View>
                    </Pressable>

                    <View style={styles.cardActions}>
                      <Pressable
                        onPress={() =>
                          void openEditor({
                            towerId: item.tower_id,
                            docketId: item.id,
                            mode: "view",
                          })
                        }
                        style={styles.secondaryAction}
                      >
                        <Ionicons
                          name="eye-outline"
                          size={17}
                          color="#334155"
                        />
                        <Text style={styles.secondaryActionText}>View</Text>
                      </Pressable>

                      {!locked ? (
                        <Pressable
                          onPress={() =>
                            void openEditor({
                              towerId: item.tower_id,
                              docketId: item.id,
                              mode: "edit",
                            })
                          }
                          style={styles.primaryAction}
                        >
                          <Ionicons
                            name="create-outline"
                            size={17}
                            color="#fff"
                          />
                          <Text style={styles.primaryActionText}>
                            Edit
                          </Text>
                        </Pressable>
                      ) : null}
                      {["submitted_bc", "client_pending"].includes(clean(item.approval_status)) ? (
                        <Pressable onPress={() => runLifecycleAction(item, "retract")} style={styles.secondaryAction}>
                          <Ionicons name="return-up-back-outline" size={17} color="#92400e" />
                          <Text style={styles.secondaryActionText}>Retract</Text>
                        </Pressable>
                      ) : null}
                      {!locked && ["", "legacy", "draft", "bc_changes_requested", "client_changes_requested"].includes(clean(item.approval_status)) ? (
                        <Pressable onPress={() => runLifecycleAction(item, "delete")} style={styles.secondaryAction}>
                          <Ionicons name="trash-outline" size={17} color="#be123c" />
                          <Text style={styles.secondaryActionText}>Delete</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  </View>
                );
              }}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => void refresh()}
                />
              }
              contentContainerStyle={styles.listContent}
              keyboardShouldPersistTaps="handled"
              ListHeaderComponent={
                <View style={styles.listHeader}>
                  {localDrafts.length ? (
                    <View style={{ marginBottom: 14, gap: 8 }}>
                      <Text style={styles.towerLabel}>Saved on this device · Not submitted</Text>
                      {localDrafts.map((item) => {
                        const tower = towers.find((candidate) => candidate.id === item.draft.towerId);
                        return (
                          <Pressable key={item.draft.docketId} onPress={() => void continueLocalDraft(item)} style={styles.docketCard}>
                            <Text style={styles.docketDate}>{prettyDate(item.draft.docketDate)}</Text>
                            <Text style={styles.docketMeta}>{tower ? towerName(tower) : "Saved tower"} · Draft saved locally</Text>
                            <Text style={[styles.secondaryActionText, { marginTop: 8 }]}>Continue draft</Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}
                  <Pressable
                    onPress={() => setTowerPickerOpen(true)}
                    style={styles.towerSelector}
                  >
                    <View style={styles.towerIcon}>
                      <Ionicons
                        name="radio-outline"
                        size={20}
                        color="#1d4ed8"
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.towerLabel}>Selected Tower</Text>
                      <Text style={styles.towerValue}>
                        {selectedTower
                          ? towerName(selectedTower)
                          : "Choose a tower"}
                      </Text>
                      {selectedTower?.line ? (
                        <Text style={styles.towerLine}>
                          {selectedTower.line}
                        </Text>
                      ) : null}
                    </View>
                    <Ionicons
                      name="chevron-down"
                      size={18}
                      color="#64748b"
                    />
                  </Pressable>

                  <View style={styles.summaryRow}>
                    <SummaryTile
                      label="Dockets"
                      value={String(summary.count)}
                    />
                    <SummaryTile
                      label="Raw MH"
                      value={summary.raw.toFixed(1)}
                    />
                    <SummaryTile
                      label="Prod MH"
                      value={summary.production.toFixed(1)}
                    />
                    <SummaryTile
                      label="Pending"
                      value={String(summary.pending)}
                    />
                  </View>

                  <View style={styles.searchBox}>
                    <Ionicons
                      name="search"
                      size={18}
                      color="#64748b"
                    />
                    <TextInput
                      value={search}
                      onChangeText={setSearch}
                      placeholder="Search date, crew, Leading Hand or status"
                      placeholderTextColor="#94a3b8"
                      style={styles.searchInput}
                    />
                    {search ? (
                      <Pressable onPress={() => setSearch("")}>
                        <Ionicons
                          name="close-circle"
                          size={18}
                          color="#94a3b8"
                        />
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              }
              ListEmptyComponent={
                <EmptyState
                  icon="document-text-outline"
                  title="No Daily Dockets"
                  body="Tap + to create the first docket for this tower."
                />
              }
            />
          )}

          <Modal
            visible={Boolean(draft && editorPayload)}
            animationType="slide"
            presentationStyle="fullScreen"
            onRequestClose={closeEditor}
          >
            <SafeAreaView style={styles.editorSafe}>
              <View style={styles.editorHeader}>
                <Pressable
                  disabled={saving || submitting}
                  onPress={closeEditor}
                  style={styles.closeEditor}
                >
                  <Ionicons name="close" size={22} color="#334155" />
                </Pressable>

                <View style={{ flex: 1 }}>
                  <Text style={styles.editorTitle}>
                    {draft?.mode === "create"
                      ? "New Daily Docket"
                      : draft?.mode === "view"
                        ? "Daily Docket"
                        : "Edit Daily Docket"}
                  </Text>
                  <Text style={styles.editorSub}>
                    {draft?.docketDate
                      ? prettyDate(draft.docketDate)
                      : ""}
                  </Text>
                </View>

                <View style={styles.stepCounter}>
                  <Text style={styles.stepCounterText}>
                    {Math.max(
                      1,
                      DAILY_DOCKET_STEPS.findIndex(
                        (item) => item.key === step,
                      ) + 1,
                    )}
                    /{DAILY_DOCKET_STEPS.length}
                  </Text>
                </View>
              </View>

              {draft && editorPayload ? (
                <>
                {setupLoad.cache || setupLoad.network ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 7 }}>
                    <ActivityIndicator size="small" color="#2563eb" />
                    <Text style={{ color: "#64748b", fontSize: 12 }}>
                      {setupLoad.cache ? "Loading saved docket setup…" : setupLoad.retrying ? "Retrying docket setup…" : "Refreshing docket setup…"}
                    </Text>
                  </View>
                ) : null}
                {editorHydrationError ? (
                  <View accessibilityRole="alert" style={{ marginHorizontal: 12, marginBottom: 8, borderRadius: 10, backgroundColor: "#fff7ed", padding: 10 }}>
                    <Text style={{ color: "#9a3412", fontSize: 12 }}>{editorHydrationError}</Text>
                  </View>
                ) : null}
                <DailyDocketEditorFoundation
                  payload={editorPayload}
                  draft={draft}
                  crewDataState={setupLoad.crews}
                  onRetryCrew={retryCrewSetup}
                  step={step}
                  onChange={handleEditorDraftChange}
                  onStepChange={setStep}
                  onCopyPrevious={copyPrevious}
                  copyingPrevious={copyingPrevious}
                  onSaveDraft={() => void saveDraft(true)}
                  onSubmit={() => void submit()}
                  saving={saving}
                  submitting={submitting}
                  disabled={editorLocked}
                />
                </>
              ) : null}
            </SafeAreaView>
          </Modal>

          <Modal
            visible={towerPickerOpen}
            transparent
            animationType="slide"
            onRequestClose={() => setTowerPickerOpen(false)}
          >
            <Pressable
              style={styles.backdrop}
              onPress={() => setTowerPickerOpen(false)}
            >
              <Pressable
                style={styles.towerSheet}
                onPress={() => undefined}
              >
                <View style={styles.sheetHandle} />
                <Text style={styles.sheetTitle}>Select Tower</Text>

                <View style={styles.searchBox}>
                  <Ionicons
                    name="search"
                    size={18}
                    color="#64748b"
                  />
                  <TextInput
                    value={towerSearch}
                    onChangeText={setTowerSearch}
                    placeholder="Search towers"
                    placeholderTextColor="#94a3b8"
                    style={styles.searchInput}
                  />
                </View>

                <ScrollView
                  style={{ maxHeight: 480 }}
                  contentContainerStyle={{ gap: 7, paddingTop: 10 }}
                >
                  {filteredTowers.map((tower) => {
                    const active = tower.id === selectedTowerId;

                    return (
                      <Pressable
                        key={tower.id}
                        onPress={() => {
                          setSelectedTowerId(tower.id);
                          setTowerPickerOpen(false);
                          setTowerSearch("");
                          setSearch("");
                        }}
                        style={[
                          styles.towerOption,
                          active && styles.towerOptionActive,
                        ]}
                      >
                        <View style={{ flex: 1 }}>
                          <Text
                            style={[
                              styles.towerOptionTitle,
                              active && styles.towerOptionTitleActive,
                            ]}
                          >
                            {towerName(tower)}
                          </Text>
                          <Text style={styles.towerOptionSub}>
                            {[tower.line, tower.status]
                              .filter(Boolean)
                              .join(" · ") || "Tower"}
                          </Text>
                        </View>
                        {active ? (
                          <Ionicons
                            name="checkmark-circle"
                            size={21}
                            color="#2563eb"
                          />
                        ) : null}
                      </Pressable>
                    );
                  })}
                </ScrollView>

                <Pressable
                  onPress={() => setTowerPickerOpen(false)}
                  style={styles.sheetClose}
                >
                  <Text style={styles.sheetCloseText}>Close</Text>
                </Pressable>
              </Pressable>
            </Pressable>
          </Modal>

          {editorLoading && !draft ? (
            <View style={styles.editorLoadingOverlay}>
              <View style={styles.editorLoadingCard}>
                <ActivityIndicator size="large" color="#2563eb" />
                <Text style={styles.loadingText}>
                  Opening Daily Docket…
                </Text>
              </View>
            </View>
          ) : null}
        </View>
      </SafeAreaView>
  );
}

function SummaryTile({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <View style={styles.summaryTile}>
      <Text style={styles.summaryValue}>{value}</Text>
      <Text style={styles.summaryLabel}>{label}</Text>
    </View>
  );
}

function MiniMetric({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <View style={styles.miniMetric}>
      <Text style={styles.miniMetricValue}>{value}</Text>
      <Text style={styles.miniMetricLabel}>{label}</Text>
    </View>
  );
}

function EmptyState({
  icon,
  title,
  body,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  body: string;
}) {
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={31} color="#64748b" />
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#f8fafc" },
  screen: { flex: 1, backgroundColor: "#f8fafc" },
  header: {
    minHeight: 92,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: "#fff",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#e2e8f0",
  },
  eyebrow: {
    color: "#2563eb",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 1.1,
  },
  title: {
    marginTop: 1,
    color: "#0f172a",
    fontSize: 26,
    fontWeight: "900",
  },
  subtitle: {
    marginTop: 2,
    color: "#64748b",
    fontSize: 11,
  },
  addButton: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 13,
    backgroundColor: "#2563eb",
  },
  disabled: { opacity: 0.45 },
  listContent: {
    paddingHorizontal: 15,
    paddingBottom: 50,
    gap: 11,
  },
  listHeader: {
    paddingTop: 14,
    paddingBottom: 4,
    gap: 11,
  },
  towerSelector: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    padding: 13,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#bfdbfe",
    backgroundColor: "#eff6ff",
  },
  towerIcon: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: "#dbeafe",
  },
  towerLabel: {
    color: "#64748b",
    fontSize: 9,
    fontWeight: "900",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  towerValue: {
    marginTop: 2,
    color: "#172554",
    fontSize: 16,
    fontWeight: "900",
  },
  towerLine: {
    marginTop: 2,
    color: "#475569",
    fontSize: 10,
  },
  summaryRow: {
    flexDirection: "row",
    gap: 7,
  },
  summaryTile: {
    flex: 1,
    minHeight: 68,
    justifyContent: "center",
    padding: 9,
    borderRadius: 13,
    backgroundColor: "#0f172a",
  },
  summaryValue: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "900",
  },
  summaryLabel: {
    marginTop: 2,
    color: "#cbd5e1",
    fontSize: 8,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  searchBox: {
    minHeight: 45,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 11,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
  },
  searchInput: {
    flex: 1,
    color: "#0f172a",
    fontSize: 13,
  },
  docketCard: {
    padding: 14,
    gap: 12,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: "#e2e8f0",
    backgroundColor: "#fff",
  },
  docketTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  docketDate: {
    color: "#0f172a",
    fontSize: 15,
    fontWeight: "900",
  },
  docketMeta: {
    marginTop: 3,
    color: "#64748b",
    fontSize: 11,
  },
  status: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 999,
  },
  statusText: {
    fontSize: 9,
    fontWeight: "900",
  },
  progressBlock: { marginTop: 12 },
  progressLabels: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  progressLabel: {
    color: "#64748b",
    fontSize: 10,
    fontWeight: "900",
  },
  progressValue: {
    color: "#0f172a",
    fontSize: 11,
    fontWeight: "900",
  },
  progressTrack: {
    height: 7,
    marginTop: 6,
    borderRadius: 999,
    overflow: "hidden",
    backgroundColor: "#e2e8f0",
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
    backgroundColor: "#2563eb",
  },
  cardMetrics: {
    flexDirection: "row",
    gap: 7,
    marginTop: 12,
  },
  miniMetric: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 7,
    borderRadius: 10,
    backgroundColor: "#f8fafc",
  },
  miniMetricValue: {
    color: "#0f172a",
    fontSize: 12,
    fontWeight: "900",
  },
  miniMetricLabel: {
    marginTop: 2,
    color: "#94a3b8",
    fontSize: 8,
    fontWeight: "900",
    textTransform: "uppercase",
  },
  cardActions: {
    flexDirection: "row",
    gap: 8,
    paddingTop: 1,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: "#e2e8f0",
  },
  secondaryAction: {
    flex: 1,
    minHeight: 39,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    backgroundColor: "#f1f5f9",
  },
  secondaryActionText: {
    color: "#334155",
    fontSize: 11,
    fontWeight: "900",
  },
  primaryAction: {
    flex: 1,
    minHeight: 39,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    borderRadius: 10,
    backgroundColor: "#2563eb",
  },
  primaryActionText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "900",
  },
  empty: {
    marginTop: 32,
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 28,
    paddingVertical: 34,
  },
  emptyTitle: {
    marginTop: 4,
    color: "#334155",
    fontSize: 15,
    fontWeight: "900",
  },
  emptyBody: {
    color: "#64748b",
    fontSize: 11,
    lineHeight: 17,
    textAlign: "center",
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  loadingText: {
    color: "#64748b",
    fontSize: 12,
    fontWeight: "700",
  },
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(15,23,42,0.45)",
  },
  towerSheet: {
    maxHeight: "82%",
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 24,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    backgroundColor: "#fff",
  },
  sheetHandle: {
    width: 44,
    height: 5,
    alignSelf: "center",
    marginBottom: 13,
    borderRadius: 999,
    backgroundColor: "#cbd5e1",
  },
  sheetTitle: {
    marginBottom: 11,
    color: "#0f172a",
    fontSize: 20,
    fontWeight: "900",
  },
  towerOption: {
    minHeight: 55,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
  towerOptionActive: {
    borderColor: "#93c5fd",
    backgroundColor: "#eff6ff",
  },
  towerOptionTitle: {
    color: "#0f172a",
    fontSize: 13,
    fontWeight: "900",
  },
  towerOptionTitleActive: { color: "#1d4ed8" },
  towerOptionSub: {
    marginTop: 2,
    color: "#64748b",
    fontSize: 10,
  },
  sheetClose: {
    minHeight: 44,
    marginTop: 13,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: "#0f172a",
  },
  sheetCloseText: {
    color: "#fff",
    fontWeight: "900",
  },
  editorSafe: {
    flex: 1,
    backgroundColor: "#f8fafc",
  },
  editorHeader: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 12,
    backgroundColor: "#fff",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#e2e8f0",
  },
  closeEditor: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 11,
    backgroundColor: "#f1f5f9",
  },
  editorTitle: {
    color: "#0f172a",
    fontSize: 15,
    fontWeight: "900",
  },
  editorSub: {
    marginTop: 2,
    color: "#64748b",
    fontSize: 10,
  },
  stepCounter: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: "#eff6ff",
  },
  stepCounterText: {
    color: "#1d4ed8",
    fontSize: 10,
    fontWeight: "900",
  },
  editorLoadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(248,250,252,0.82)",
  },
  editorLoadingCard: {
    minWidth: 190,
    alignItems: "center",
    gap: 10,
    padding: 20,
    borderRadius: 16,
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
  },
});
