import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "@/contexts/AuthContext";
import { useSync } from "@/contexts/SyncContext";
import { queueRows, retryQueueRecords, type QueueRecord } from "@/lib/offline/db";
import { loadMaterialQueue, saveMaterialQueue, type PendingMaterialMutation } from "@/lib/offline/materialsQueue";

function workflowLabel(kind: string) {
  if (kind.includes("evidence") || kind.includes("photo")) return "Quality photo";
  if (kind.includes("revision") || kind.includes("defect")) return "Quality update";
  return "Field update";
}
function reference(row: QueueRecord) {
  const p = row.payload as Record<string, unknown>;
  return String(p.fliNumber || p.fli_number || p.revisionNumber || p.revision_number || p.towerName || p.tower_name || "Saved on this device");
}

export default function SyncCentreScreen() {
  const router = useRouter();
  const { currentProjectId } = useAuth();
  const { online, networkOnline, syncing, syncProgress, syncNow, pendingCount, failedCount } = useSync();
  const [rows, setRows] = useState<QueueRecord[]>([]);
  const [materialsRows, setMaterialsRows] = useState<PendingMaterialMutation[]>([]);
  const materialsCount = materialsRows.length;
  const materialsFailed = materialsRows.filter(row => row.status === "failed" || row.status === "manual_retry");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(async () => {
    const [queue, materials] = await Promise.all([queueRows(), currentProjectId ? loadMaterialQueue(currentProjectId) : Promise.resolve([])]);
    setRows(queue);
    setMaterialsRows(materials);
  }, [currentProjectId]);
  useEffect(() => { void load(); }, [load, pendingCount, failedCount, syncing]);

  const failed = rows.filter(row => ["failed", "retryable_failure", "requires_reconciliation"].includes(row.status));
  const groups = [
    { title: "QUALITY", rows: rows.filter(row => row.kind.startsWith("quality_") || row.kind === "revision_draft") },
    { title: "MATERIALS", rows: [] as QueueRecord[] },
  ].filter(group => group.rows.length || group.title === "MATERIALS" && materialsCount > 0);
  const retryAll = async () => {
    setBusy(true); setMessage("");
    try {
      await retryQueueRecords(failed.map(row => row.id));
      if (currentProjectId) {
        const materials = await loadMaterialQueue(currentProjectId);
        await saveMaterialQueue(currentProjectId, materials.map(row => row.status === "failed" || row.status === "manual_retry" ? { ...row, status: "pending", attempts: 0, lastError: null } : row));
      }
      await syncNow({ manual: false });
      await load();
      setMessage("Retry started. Items that need a connection will stay saved here.");
      if (materialsCount > 0) router.push("/(drawer)/materials");
    } finally { setBusy(false); }
  };
  const retryOne = async (id: string) => {
    setBusy(true);
    try { await retryQueueRecords([id]); await syncNow({ manual: false }); await load(); }
    finally { setBusy(false); }
  };

  return <ScrollView style={styles.page} contentContainerStyle={styles.content}>
    <Text style={styles.eyebrow}>OFFLINE & SYNC</Text><Text style={styles.title}>Sync Centre</Text>
    <View style={styles.statusCard}><View style={[styles.dot, { backgroundColor: online ? "#16a34a" : "#f59e0b" }]} /><View style={{ flex: 1 }}><Text style={styles.statusTitle}>{!networkOnline ? "Waiting for connection" : syncing ? "Uploading saved work" : failedCount ? "Needs attention" : pendingCount ? "Ready to sync" : "Everything is up to date"}</Text><Text style={styles.subtitle}>{syncing && syncProgress ? `Uploading ${Math.min(syncProgress.current, syncProgress.total)} of ${syncProgress.total} changes` : `${pendingCount + materialsCount} saved change${pendingCount + materialsCount === 1 ? "" : "s"} on this device`}</Text></View></View>
      {groups.map(group => <View key={group.title} style={styles.group}><Text style={styles.groupTitle}>{group.title}</Text>{group.title === "MATERIALS" ? <View style={styles.item}><View style={{ flex: 1 }}><Text style={styles.itemTitle}>{materialsCount} material change{materialsCount === 1 ? "" : "s"}{materialsFailed.length ? ` · ${materialsFailed.length} need attention` : ""}</Text><Text style={styles.subtitle}>Changes stay on this device until Materials can sync them.</Text></View><Pressable accessibilityRole="button" onPress={() => router.push("/(drawer)/materials")} style={styles.smallButton}><Text style={styles.smallButtonText}>Open</Text></Pressable></View> : group.rows.map(row => <View key={row.id} style={styles.item}><View style={{ flex: 1 }}><Text style={styles.itemTitle}>{workflowLabel(row.kind)}</Text><Text style={styles.subtitle}>{reference(row)} · {row.status === "pending" ? online ? "Ready to sync" : "Waiting for connection" : row.status === "syncing" ? "Uploading" : "Needs attention"}</Text><Text style={styles.date}>{new Date(row.createdAt).toLocaleString()}</Text></View>{["failed", "retryable_failure", "requires_reconciliation"].includes(row.status) ? <Pressable disabled={busy || !networkOnline} onPress={() => void retryOne(row.id)} style={styles.smallButton}><Text style={styles.smallButtonText}>Retry</Text></Pressable> : null}</View>)}</View>)}
    {!rows.length && !materialsCount ? <View style={styles.empty}><Text style={styles.itemTitle}>No offline changes</Text><Text style={styles.subtitle}>New work saved without a connection will appear here.</Text></View> : null}
    {failed.length || materialsFailed.length ? <Pressable disabled={busy || !networkOnline} onPress={() => void retryAll()} style={[styles.primary, (busy || !networkOnline) && styles.disabled]}>{busy ? <ActivityIndicator color="white" /> : null}<Text style={styles.primaryText}>{busy ? "Retrying…" : "Retry All Failed"}</Text></Pressable> : null}
    {message ? <Text style={styles.message}>{message}</Text> : null}
  </ScrollView>;
}

const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: "#f8fafc" }, content: { padding: 16, gap: 14, paddingBottom: 40 }, eyebrow: { color: "#2563eb", fontSize: 10, fontWeight: "900", letterSpacing: 1 }, title: { color: "#0f172a", fontSize: 26, fontWeight: "900", marginTop: -10 }, statusCard: { minHeight: 72, flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 15, backgroundColor: "white", borderWidth: 1, borderColor: "#e2e8f0" }, dot: { width: 12, height: 12, borderRadius: 6 }, statusTitle: { color: "#0f172a", fontWeight: "900", fontSize: 14 }, subtitle: { color: "#64748b", fontSize: 12, lineHeight: 18, marginTop: 3 }, group: { gap: 8 }, groupTitle: { color: "#64748b", fontSize: 10, fontWeight: "900", letterSpacing: 1 }, item: { minHeight: 68, flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 13, backgroundColor: "white", borderWidth: 1, borderColor: "#e2e8f0" }, itemTitle: { color: "#0f172a", fontSize: 14, fontWeight: "800" }, date: { color: "#94a3b8", fontSize: 10, marginTop: 3 }, empty: { padding: 20, alignItems: "center", gap: 4, backgroundColor: "white", borderRadius: 14 }, primary: { minHeight: 52, borderRadius: 13, backgroundColor: "#1d4ed8", flexDirection: "row", justifyContent: "center", alignItems: "center", gap: 8 }, primaryText: { color: "white", fontSize: 14, fontWeight: "900" }, smallButton: { minHeight: 40, minWidth: 64, paddingHorizontal: 12, borderRadius: 10, backgroundColor: "#eff6ff", alignItems: "center", justifyContent: "center" }, smallButtonText: { color: "#1d4ed8", fontWeight: "900", fontSize: 12 }, disabled: { opacity: 0.5 }, message: { color: "#047857", fontSize: 12, fontWeight: "700", textAlign: "center" } });
