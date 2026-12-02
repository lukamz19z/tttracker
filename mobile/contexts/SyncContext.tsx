import { automaticRetryDue, classifySyncError, safeSyncMessage } from "@/lib/offline/sync-errors";
import { prepareRevisionQueue, qualityQueuePriority } from "@/lib/offline/revision-sync-plan";
import { QUALITY_RECOVERY_DIAGNOSTIC_HOLD } from "@/lib/offline/quality-recovery-mode";
import { getCache, setCache } from "@/lib/offline/db";
import { manuallyOffline, setManualOffline } from "@/lib/offline/connectivity";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import { AppState } from "react-native";
import * as Network from "expo-network";
import { subscribeBackendRecovery } from "../../lib/backend-resilience";

import {
  queueRows,
  removeQueueRecord,
  replaceQueuePayload,
  resetQueueFailures,
  updateQueueStatus,
  type QueueRecord,
} from "@/lib/offline/db";
import { syncRevisionQueueRecord } from "@/lib/offline/revision-sync";
import { syncQualityQueueRecord, cleanupQualityRecord, normalizeQualityQueueRecord } from "@/lib/offline/quality-sync";
import { processQueueItemIndependently } from "@/lib/offline/queue-item-processing";

type SyncState = {
  ready: boolean;
  recoveryVersion: number;
  online: boolean;
  effectiveOnline: boolean;
  networkOnline: boolean;
  forcedOffline: boolean;
  setForcedOffline: (value: boolean) => Promise<void>;
  setMaterialPendingCount: (value: number) => void;
  registerMaterialSync: (callback: () => Promise<void>) => () => void;
  syncing: boolean;
  syncProgress: { completed: number; total: number; current: number } | null;
  pendingCount: number;
  failedCount: number;
  lastError: string | null;
  refresh: () => Promise<void>;
  syncNow: (options?: { manual?: boolean }) => Promise<void>;
};

const SyncContext = createContext<SyncState | null>(null);

function isOnlineState(state: Network.NetworkState) {
  return Boolean(
    state.isConnected && state.isInternetReachable !== false,
  );
}

async function processRecord(record: QueueRecord) {
  if (record.kind === "revision_draft") {
    await syncRevisionQueueRecord(record);
    return;
  }

  if (record.kind.startsWith("quality_")) {
    await syncQualityQueueRecord(record);
    return;
  }

  throw new Error(`Unsupported offline queue item: ${record.kind}`);
}

export function SyncProvider({ children }: PropsWithChildren) {
  const [ready, setReady] = useState(false);
  const [recoveryVersion,setRecoveryVersion]=useState(0);
  const [online, setOnline] = useState(false);
  const [forcedOffline, setForcedOfflineState] = useState(false);
  const [materialPendingCount, setMaterialPendingCount] = useState(0);
  const materialSyncRef = useRef<null | (() => Promise<void>)>(null);
  const registerMaterialSync = useCallback((callback: () => Promise<void>) => {
    materialSyncRef.current = callback;
    return () => { if (materialSyncRef.current === callback) materialSyncRef.current = null; };
  }, []);
  const setForcedOffline = useCallback(async (value: boolean) => {
    setManualOffline(value);
    setForcedOfflineState(value);
    await setCache("sync:forced-offline", value);
  }, []);
  const [syncing, setSyncing] = useState(false);
  const [syncProgress,setSyncProgress]=useState<{completed:number;total:number;current:number}|null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const onlineRef=useRef(false);
  const lastRecoveryAtRef=useRef(0);
  const announceRecovery=useCallback(()=>{const now=Date.now();if(now-lastRecoveryAtRef.current<30_000)return;lastRecoveryAtRef.current=now;setRecoveryVersion(value=>value+1);},[]);
  const syncPromiseRef = useRef<Promise<void> | null>(null);
  const syncAgainRef = useRef(false);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncInvokerRef = useRef<null | ((options?: { manual?: boolean }) => Promise<void>)>(null);

  const applyQueueState = useCallback((rows: QueueRecord[]) => {
    if (!mountedRef.current) return;

    setPendingCount(rows.length);
    setFailedCount(
      rows.filter((row) => ["failed", "retryable_failure", "requires_reconciliation"].includes(row.status)).length,
    );
  }, []);

  const refresh = useCallback(async () => {
    /*
     * Queue inspection is local and cheap. Network inspection is only used to
     * keep the status accurate; refresh itself never starts another sync loop.
     */
    if (!QUALITY_RECOVERY_DIAGNOSTIC_HOLD) await prepareRevisionQueue();
    const [network, rows] = await Promise.all([
      Network.getNetworkStateAsync(),
      queueRows(),
    ]);

    if (!mountedRef.current) return;

    setOnline(isOnlineState(network));
    onlineRef.current=isOnlineState(network);
    applyQueueState(rows);
    setLastError(safeSyncMessage(rows.find(row=>["failed","retryable_failure","requires_reconciliation"].includes(row.status))?.lastError || null));
  }, [applyQueueState]);

  const runSync = useCallback(async (manual: boolean) => {
    // Recovery OTA: inspect status only. No queue normalization, retries,
    // status updates, reconciliation, deletion, or photo cleanup.
    if (QUALITY_RECOVERY_DIAGNOSTIC_HOLD) {
      applyQueueState(await queueRows());
      return;
    }
    /*
     * Check the local queue first. If nothing is waiting there is no reason to
     * perform a network call or show a syncing state.
     */
    await prepareRevisionQueue();
    let rows = await queueRows();
    applyQueueState(rows);

    if (!rows.length && !materialSyncRef.current) {
      if (mountedRef.current) {
        setLastError(null);
      }
      return;
    }

    const network = await Network.getNetworkStateAsync();
    const connected = isOnlineState(network);

    if (mountedRef.current) {
      setOnline(connected);
    }

    if (!connected || manuallyOffline()) return;
    if (manual) { await resetQueueFailures(); rows = await queueRows(); applyQueueState(rows); }

    if (mountedRef.current) {
      setSyncing(true);
      setLastError(null);
    }

    try {
      const ordered = [...rows].sort((a, b) => {
        return qualityQueuePriority(a.kind) - qualityQueuePriority(b.kind) || a.createdAt.localeCompare(b.createdAt);
      });
      const processOne = async (record: QueueRecord) => {
        let actionable=record;
        let markedSyncing=false;
        return processQueueItemIndependently(async()=>{
          actionable=record.kind.startsWith("quality_")?await normalizeQualityQueueRecord(record):record;
          await updateQueueStatus(actionable.id, "syncing", null);
          markedSyncing=true;
          await processRecord(actionable);
          await removeQueueRecord(actionable.id);
          if (actionable.kind.startsWith("quality_")) await cleanupQualityRecord(actionable);
        },async error=>{
          const message = error instanceof Error ? error.message : "Offline item could not be synced.";
          if(markedSyncing && actionable.kind.startsWith("quality_") && JSON.stringify(actionable.payload)!==JSON.stringify(record.payload)){
            try{await replaceQueuePayload(actionable.id,actionable.payload,{allowSyncing:true});}
            catch(saveError){if(__DEV__)console.warn("[quality-sync] repaired queue checkpoint failed",{mutationId:record.id,error:saveError instanceof Error?saveError.message:"local queue write failed"});}
          }
          await updateQueueStatus(record.id, classifySyncError(error), message);
          if (mountedRef.current) setLastError(safeSyncMessage(message));
        });
      };

      for (let index = 0; index < ordered.length; index++) {
        const record = ordered[index];
        if (manuallyOffline()) break;
        if (!manual && !automaticRetryDue(record)) continue;
        if(mountedRef.current)setSyncProgress({completed:index,total:ordered.length,current:index+1});
        if (record.kind === "quality_revision_evidence_upload") {
          // Only independent photo-only records are grouped. Workflow edits,
          // creates, deletes and submissions retain their established order.
          const batch = [record];
          while (batch.length < 3 && index + 1 < ordered.length && ordered[index + 1].kind === "quality_revision_evidence_upload") {
            const candidate = ordered[index + 1];
            if (!manual && !automaticRetryDue(candidate)) break;
            batch.push(candidate);
            index++;
          }
          await Promise.all(batch.map(processOne));
          if(mountedRef.current)setSyncProgress({completed:index+1,total:ordered.length,current:Math.min(index+batch.length,ordered.length)});
          continue;
        }
        await processOne(record);
        if(mountedRef.current)setSyncProgress({completed:index+1,total:ordered.length,current:index+1});
      }
      if (!manuallyOffline()) await materialSyncRef.current?.();
    } finally {
      const remaining = await queueRows();
      applyQueueState(remaining);
      if (mountedRef.current) setLastError(safeSyncMessage(remaining.find(row => ["failed", "retryable_failure", "requires_reconciliation"].includes(row.status))?.lastError || null));
      const retryable = remaining.filter(row => row.status === "retryable_failure" && row.attempts <= 2);
      if (retryable.length && !manuallyOffline() && mountedRef.current) {
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        const delay = retryable.some(row => row.attempts > 1) ? 30_000 : 5_000;
        retryTimerRef.current = setTimeout(() => { retryTimerRef.current = null; void syncInvokerRef.current?.({ manual: false }); }, delay);
      }

      if (mountedRef.current) {
        setSyncing(false);
        setSyncProgress(null);
      }
    }
  }, [applyQueueState]);

  const syncNow = useCallback((options?: { manual?: boolean }): Promise<void> => {
    /* One queue processor at a time, regardless of how many screens request it. */
    if (syncPromiseRef.current) {
      syncAgainRef.current = true;
      return syncPromiseRef.current;
    }

    if (retryTimerRef.current) { clearTimeout(retryTimerRef.current); retryTimerRef.current = null; }
    const task = runSync(options?.manual !== false).catch(error => { if (mountedRef.current) setLastError(error instanceof Error ? error.message : "Sync failed. Tap to retry."); });
    const tracked = task.finally(async () => {
      if (syncPromiseRef.current === tracked) {
        syncPromiseRef.current = null;
        if (syncAgainRef.current && !manuallyOffline()) {
          syncAgainRef.current = false;
          if ((await queueRows()).some(row => row.status === "pending")) queueMicrotask(() => { void syncInvokerRef.current?.({ manual: false }); });
        }
      }
    });

    syncPromiseRef.current = tracked;
    return tracked;
  }, [runSync]);

  syncInvokerRef.current = syncNow;
  useEffect(() => {
    mountedRef.current = true;

    /*
     * Initial status check. syncNow() exits locally when the queue is empty,
     * so normal app startup does not create a pointless upload cycle.
     */
    void getCache<boolean>("sync:forced-offline").then(async (cached) => { setManualOffline(Boolean(cached?.value)); setForcedOfflineState(Boolean(cached?.value)); await refresh(); if (mountedRef.current) setReady(true); await syncNow({ manual: false }); }).catch(error => { console.warn("TTTracker connectivity initialization failed:", error); if (mountedRef.current) setReady(true); });

    const appListener = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        void refresh().then(() => { if(onlineRef.current)announceRecovery(); return syncNow({ manual: false }); });
      }
    });

    /*
     * Event-driven retry: queued offline work is sent as soon as connectivity
     * returns. This replaces the old 60-second polling loop.
     */
    const networkListener = Network.addNetworkStateListener((state) => {
      const connected = isOnlineState(state);
      const wasConnected=onlineRef.current;
      onlineRef.current=connected;

      if (mountedRef.current) {
        setOnline(connected);
      }

      if (connected) {
        if(!wasConnected)announceRecovery();
        void syncNow({ manual: false });
      }
    });

    const unsubscribeBackendRecovery = subscribeBackendRecovery(() => {
      if (__DEV__) console.debug("TTTracker coordinated backend recovery refresh");
      announceRecovery();
    });

    return () => {
      mountedRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      appListener.remove();
      networkListener.remove();
      unsubscribeBackendRecovery();
    };
  }, [announceRecovery,refresh, syncNow]);

  useEffect(() => { if (!forcedOffline && online) void syncNow({ manual: false }); }, [forcedOffline, online, syncNow]);

  const value = useMemo(
    () => ({
      ready,
      recoveryVersion,
      online: online && !forcedOffline,
      effectiveOnline: online && !forcedOffline,
      networkOnline: online,
      forcedOffline, setForcedOffline, setMaterialPendingCount, registerMaterialSync,
      syncing,
      syncProgress,
      pendingCount: pendingCount + materialPendingCount,
      failedCount,
      lastError,
      refresh,
      syncNow,
    }),
    [
      ready,
      recoveryVersion,
      online,
      syncing,
      syncProgress,
      pendingCount,
      failedCount,
      lastError,
      refresh,
      syncNow, forcedOffline, setForcedOffline, materialPendingCount, registerMaterialSync,
    ],
  );

  return (
    <SyncContext.Provider value={value}>
      {children}
    </SyncContext.Provider>
  );
}

export function useSync() {
  const value = useContext(SyncContext);

  if (!value) {
    throw new Error("useSync must be used inside SyncProvider.");
  }

  return value;
}
