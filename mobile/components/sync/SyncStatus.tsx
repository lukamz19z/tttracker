import { Circle, CloudOff, RefreshCw, TriangleAlert } from "lucide-react-native";
import { useCallback, useState } from "react";
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import * as Sharing from "expo-sharing";

import { useSync } from "@/contexts/SyncContext";
import { queueRows, retryQueueRecords } from "@/lib/offline/db";
import { offlineFileExists } from "@/lib/offline/files";
import { normalizeLegacyQualityQueueRecord } from "@/lib/offline/quality-photo-queue-normalizer";
import { createQualityPhotoRecoveryReport } from "@/lib/offline/quality-photo-recovery";
import { QUALITY_RECOVERY_DIAGNOSTIC_HOLD } from "@/lib/offline/quality-recovery-mode";

type PendingPhotoRow = {
  queueId: string;
  photoId: string;
  label: string;
  revision: string;
  capturedAt: string;
  localFound: boolean;
  status: string;
};

async function pendingQualityPhotos(): Promise<PendingPhotoRow[]> {
  const rows = await queueRows();
  const result: PendingPhotoRow[] = [];
  for (const raw of rows.filter(row => row.kind.startsWith("quality_") && ["failed", "retryable_failure", "requires_reconciliation", "pending"].includes(row.status))) {
    const row = normalizeLegacyQualityQueueRecord(raw);
    const payload = row.payload as Record<string, unknown>;
    const role = String(payload.role || payload.fileRole || payload.file_role || "").toLowerCase();
    const add = (value: unknown, type: string) => {
      const photos = Array.isArray(value) ? value : value && typeof value === "object" ? [value] : [];
      for (const photo of photos) {
        if (!photo || typeof photo !== "object") continue;
        const item = photo as Record<string, unknown>;
        const uri = String(item.localUri || item.uri || item.originalUri || "");
        const label = type === "beforePhotos" ? "Before" : type === "afterPhotos" ? "After" : role.includes("after") ? "After" : role.includes("before") ? "Before" : "Issue";
        result.push({
          queueId: row.id,
          photoId: String(item.id || row.id),
          label,
          revision: String(payload.fliNumber || payload.fli_number || payload.revisionNumber || payload.revision_number || payload.revisionId || payload.revision_id || "Revision"),
          capturedAt: String(item.capturedAt || item.captured_at || ""),
          localFound: offlineFileExists(uri),
          status: row.status,
        });
      }
    };
    add(payload.photos, "photos");
    add(payload.beforePhotos, "beforePhotos");
    add(payload.afterPhotos, "afterPhotos");
  }
  return result;
}

export function SyncStatus({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const { forcedOffline, networkOnline, lastError, online, syncing, pendingCount, failedCount, syncProgress, syncNow } = useSync();
  const [showPending, setShowPending] = useState(false);
  const [photoRows, setPhotoRows] = useState<PendingPhotoRow[]>([]);
  const [loadingPending, setLoadingPending] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const [recoverySummary, setRecoverySummary] = useState("");
  const runRecoveryScan = useCallback(async () => {
    if (!forcedOffline || syncing || recovering) return;
    setRecovering(true);
    try {
      const { report, reportUri } = await createQualityPhotoRecoveryReport();
      const recovered = report.rows.filter(row => row.status === "RECOVERED LOCALLY").length;
      const candidates = report.rows.filter(row => row.status === "RECOVERABLE CANDIDATE FOUND").length;
      setRecoverySummary(`${report.queuePhotoCount} photos inspected · ${recovered} copied and verified · ${candidates} candidates · Report: ${reportUri}`);
      if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(reportUri, { mimeType: "application/json", dialogTitle: "Share Quality photo recovery report" });
    } catch (error) {
      Alert.alert("Recovery scan could not finish", error instanceof Error ? error.message : "The queue was not changed. Retry the scan.");
    } finally { setRecovering(false); }
  }, [forcedOffline, syncing, recovering]);
  const loadPending = useCallback(async () => {
    setLoadingPending(true);
    try { setPhotoRows(await pendingQualityPhotos()); }
    finally { setLoadingPending(false); }
  }, []);
  const retryPhoto = useCallback(async (queueId: string) => {
    if (QUALITY_RECOVERY_DIAGNOSTIC_HOLD) return;
    setRetrying(queueId);
    try { await retryQueueRecords([queueId]); await syncNow({ manual: false }); await loadPending(); }
    finally { setRetrying(null); }
  }, [loadPending, syncNow]);

  const label = !networkOnline ? `No Connection - ${pendingCount} pending` : forcedOffline ? `Offline Mode - ${pendingCount} pending` : !online
    ? pendingCount ? `Offline · ${pendingCount} saved locally` : "Offline"
    : syncing
      ? syncProgress ? `Syncing ${Math.min(syncProgress.current, syncProgress.total)} of ${syncProgress.total} changes…`
        : pendingCount ? `Syncing ${pendingCount} change${pendingCount === 1 ? "" : "s"}…` : "Syncing…"
      : failedCount ? `${failedCount} sync issue${failedCount === 1 ? "" : "s"}`
        : pendingCount ? `${pendingCount} waiting to sync` : "Online";

  const Icon = !online ? CloudOff : failedCount > 0 ? TriangleAlert : syncing ? RefreshCw : Circle;
  return <View style={[styles.outer, compact && styles.outerCompact]}>
    <Pressable accessibilityRole="button" accessibilityLabel="Open Sync Centre" onPress={() => router.push("/(drawer)/sync-centre")} style={[styles.wrap, compact && styles.compact]}>
      <Icon size={compact ? 13 : 15} color={failedCount > 0 || !online ? "#b45309" : "#15803d"} />
      <Text style={[styles.text, compact && styles.compactText, !online && styles.offline, failedCount > 0 && styles.warning]}>
        {label}{lastError ? ` · ${lastError} · Tap to retry` : ""}
      </Text>
    </Pressable>
    {failedCount > 0 ? <Pressable onPress={() => { setShowPending(true); void loadPending(); }} style={styles.pendingButton}><Text style={styles.pendingButtonText}>Pending uploads · {failedCount}</Text></Pressable> : null}
    <Modal visible={showPending} animationType="slide" presentationStyle="pageSheet" onRequestClose={() => setShowPending(false)}>
      <View style={styles.modal}>
        <View style={styles.modalHeader}>
          <View style={{ flex: 1, gap: 4 }}><Text style={styles.modalTitle}>Pending Quality uploads</Text><Text style={styles.modalSubtitle}>Photos remain on this device and in the sync queue until confirmed.</Text></View>
          <Pressable onPress={() => setShowPending(false)} style={styles.close}><Text style={styles.closeText}>Close</Text></Pressable>
        </View>
        {loadingPending ? <Text style={styles.modalSubtitle}>Checking saved photo files…</Text> : null}
        <Pressable disabled={!forcedOffline || syncing || recovering} onPress={() => void runRecoveryScan()} style={[styles.retryButton, (!forcedOffline || syncing || recovering) && { opacity: 0.5 }]}>
          <Text style={styles.retryText}>{recovering ? "Scanning and preserving photos…" : "Create recovery report"}</Text>
        </Pressable>
        <Text style={styles.modalSubtitle}>{forcedOffline ? "This scans Documents and cache and copies strong matches to a recovery folder. It does not change the queue." : "Turn on Offline Mode and wait for any sync to finish before running the recovery scan."}</Text>
        {recoverySummary ? <Text selectable style={styles.modalSubtitle}>{recoverySummary}</Text> : null}
        <ScrollView contentContainerStyle={{ gap: 10, paddingBottom: 24 }}>
          {photoRows.map((row, index) => <View key={`${row.queueId}:${row.photoId}:${index}`} style={styles.photoCard}>
            <View style={{ flex: 1, gap: 4 }}><Text style={styles.photoTitle}>{row.label} · {row.revision}</Text><Text style={styles.modalSubtitle}>{row.capturedAt ? `Captured ${row.capturedAt} · ` : ""}Local file {row.localFound ? "found" : "not found"} · {row.status.replaceAll("_", " ")}</Text></View>
            <Pressable disabled={QUALITY_RECOVERY_DIAGNOSTIC_HOLD || retrying === row.queueId || !online} onPress={() => void retryPhoto(row.queueId)} style={[styles.retryButton, (QUALITY_RECOVERY_DIAGNOSTIC_HOLD || !online || retrying === row.queueId) && { opacity: 0.5 }]}><Text style={styles.retryText}>{QUALITY_RECOVERY_DIAGNOSTIC_HOLD ? "Recovery hold" : retrying === row.queueId ? "Retrying…" : "Retry"}</Text></Pressable>
          </View>)}
          {!loadingPending && !photoRows.length ? <Text style={styles.modalSubtitle}>No pending Quality photo uploads were found.</Text> : null}
        </ScrollView>
      </View>
    </Modal>
  </View>;
}

const styles = StyleSheet.create({
  outer: { gap: 3 }, outerCompact: { gap: 1 },
  wrap: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 7 },
  compact: { gap: 5, minHeight: 28 },
  text: { flexShrink: 1, minWidth: 0, color: "#64748b", fontSize: 11, fontWeight: "700" },
  compactText: { fontSize: 10 },
  offline: { color: "#b45309" }, warning: { color: "#b45309" },
  pendingButton: { alignSelf: "flex-start", paddingVertical: 4, paddingHorizontal: 8, borderRadius: 8, backgroundColor: "#fff7ed" },
  pendingButtonText: { fontSize: 11, fontWeight: "800", color: "#9a3412" },
  modal: { flex: 1, padding: 18, paddingTop: 24, backgroundColor: "#f8fafc", gap: 14 },
  modalHeader: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  modalTitle: { fontSize: 20, fontWeight: "900", color: "#0f172a" }, modalSubtitle: { fontSize: 12, color: "#64748b", lineHeight: 18 },
  close: { paddingVertical: 8, paddingHorizontal: 10 }, closeText: { fontWeight: "800", color: "#334155" },
  photoCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 12, backgroundColor: "white", borderWidth: 1, borderColor: "#e2e8f0" },
  photoTitle: { fontWeight: "800", color: "#0f172a" }, retryButton: { minHeight: 38, justifyContent: "center", paddingHorizontal: 14, borderRadius: 9, backgroundColor: "#1d4ed8" }, retryText: { fontWeight: "800", color: "white" },
});

export function OfflineModeButton() {
  const { forcedOffline, setForcedOffline } = useSync();
  return <Pressable style={{ minHeight: 44, justifyContent: "center", backgroundColor: "#f1f5f9", paddingHorizontal: 12, borderRadius: 10 }} onPress={() => void setForcedOffline(!forcedOffline)}><Text style={{ fontWeight: "800", color: forcedOffline ? "#b45309" : "#15803d" }}>{forcedOffline ? "Go Online" : "Work Offline"}</Text></Pressable>;
}
