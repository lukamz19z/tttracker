import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useAuth } from "@/contexts/AuthContext";
import { useSync } from "@/contexts/SyncContext";
import { refreshMaterials, cachedMaterials } from "@/lib/api/materials";
import { getTowerProgress } from "@/lib/api/tower-progress";
import { offlineQualityStorage } from "@/lib/offline/quality-offline-packs";
import { setCache, getCache } from "@/lib/offline/db";

type CategoryPhase = "idle" | "loading" | "ready" | "failed";
type ReadyState = { towers: number | null; bundles: number | null; towerPhase: CategoryPhase; materialPhase: CategoryPhase; qualityPacks: number; cachedPhotos: number; totalPhotos: number; preparedAt: string | null; error: string | null };
const blank: ReadyState = { towers: null, bundles: null, towerPhase: "idle", materialPhase: "idle", qualityPacks: 0, cachedPhotos: 0, totalPhotos: 0, preparedAt: null, error: null };
const progressKey = (projectId: string) => `tttracker:tower-progress:${projectId}`;

export default function OfflinePreparationScreen() {
  const router = useRouter();
  const { currentProjectId, profile } = useAuth();
  const { online } = useSync();
  const [state, setState] = useState(blank);
  const [loading, setLoading] = useState(false);
  const projectId = currentProjectId ?? "";

  const loadLocal = useCallback(async () => {
    if (!projectId) return;
    const [tower, materials, quality, saved] = await Promise.all([
      AsyncStorage.getItem(progressKey(projectId)), cachedMaterials(projectId), offlineQualityStorage(projectId), getCache<{ preparedAt: string }>(`offline-prepared:${projectId}`),
    ]);
    let towerCount: number | null = null;
    try { const parsed = tower ? JSON.parse(tower) as { towers?: unknown[] } : null; if (parsed?.towers) towerCount = parsed.towers.length; } catch { /* ignore corrupt cache */ }
    setState(current => ({ ...current, towers: towerCount, bundles: materials?.value.bundles.length ?? null, towerPhase: towerCount === null ? "idle" : "ready", materialPhase: materials ? "ready" : "idle", qualityPacks: quality.packs.length, cachedPhotos: quality.packs.reduce((sum, pack) => sum + pack.cachedPreviews, 0), totalPhotos: quality.packs.reduce((sum, pack) => sum + pack.previews, 0), preparedAt: saved?.value.preparedAt ?? null, error: null }));
  }, [projectId]);
  useEffect(() => { void Promise.resolve().then(loadLocal); }, [loadLocal]);

  const prepare = async () => {
    if (!projectId || !online || loading) return;
    setLoading(true); setState(current => ({ ...current, towerPhase: "loading", materialPhase: "loading", error: null }));
    const failures: string[] = [];
    const outcomes = await Promise.allSettled([
      getTowerProgress(projectId).then(async result => { await AsyncStorage.setItem(progressKey(projectId), JSON.stringify({ towers: result.towers, dockets: result.dockets, progress: result.progress })); setState(current => ({ ...current, towers: result.towers.length, towerPhase: "ready" })); return result.towers.length; }).catch(error => { setState(current => ({ ...current, towerPhase: "failed" })); throw error; }),
      refreshMaterials(projectId).then(result => { setState(current => ({ ...current, bundles: result.bundles.length, materialPhase: "ready" })); return result.bundles.length; }).catch(error => { setState(current => ({ ...current, materialPhase: "failed" })); throw error; }),
    ]);
    const towers = outcomes[0].status === "fulfilled" ? outcomes[0].value : null;
    if (outcomes[0].status === "rejected") failures.push("Towers");
    const bundles = outcomes[1].status === "fulfilled" ? outcomes[1].value : null;
    if (outcomes[1].status === "rejected") failures.push("Materials");
    const preparedAt = new Date().toISOString();
    await setCache(`offline-prepared:${projectId}`, { preparedAt, userId: profile?.userId ?? null, failures });
    await loadLocal();
    setState(current => ({ ...current, towers: towers ?? current.towers, bundles: bundles ?? current.bundles, preparedAt, error: failures.length ? `${failures.join(" and ")} could not refresh. Existing saved data was kept.` : null }));
    setLoading(false);
  };

  return <ScrollView style={styles.page} contentContainerStyle={styles.content}>
    <Text style={styles.eyebrow}>OFFLINE PREPARATION</Text><Text style={styles.title}>Prepare Project</Text><Text style={styles.subtitle}>{profile?.projectName || "Selected project"} · download current reference data for supported offline workflows.</Text>
    <View style={styles.card}><ReadyRow label="Towers & progress" value={categoryValue(state.towerPhase, state.towers === null ? "Not cached" : `${state.towers} towers saved`)} /><ReadyRow label="Materials bundles" value={categoryValue(state.materialPhase, state.bundles === null ? "Not cached" : `${state.bundles} bundles saved`)} /><ReadyRow label="Quality revisions" value={state.qualityPacks ? `${state.qualityPacks} revision packs` : "Prepare per revision"} /><ReadyRow label="Quality photos" value={`${state.cachedPhotos} / ${state.totalPhotos} cached previews`} /></View>
    <Text style={styles.note}>Daily Docket submission, Deliveries, Fleet and Assets are not marked ready here because their current mobile workflows do not fully support offline use. Quality packs are prepared from each revision so large photo libraries are not downloaded without your choice.</Text>
    {state.preparedAt ? <Text style={styles.last}>Last prepared {new Date(state.preparedAt).toLocaleString()}</Text> : null}
    {state.error ? <Text accessibilityRole="alert" style={styles.error}>{state.error}</Text> : null}
    <Pressable disabled={!online || loading || !projectId} onPress={() => void prepare()} style={[styles.button, (!online || loading || !projectId) && styles.disabled]}>{loading ? <ActivityIndicator color="white" /> : null}<Text style={styles.buttonText}>{loading ? "Preparing…" : "Prepare / Refresh"}</Text></Pressable>
    <Pressable onPress={() => router.push("/(drawer)/revisions")} style={styles.secondary}><Text style={styles.secondaryText}>Prepare Quality revisions</Text></Pressable>
    {!online ? <Text style={styles.offline}>Connect to the internet to refresh project data. Existing cached data remains available.</Text> : null}
  </ScrollView>;
}

function ReadyRow({ label, value }: { label: string; value: string }) { return <View style={styles.row}><Text style={styles.rowLabel}>{label}</Text><Text style={styles.rowValue}>{value}</Text></View>; }
function categoryValue(phase: CategoryPhase, value: string) { return phase === "loading" ? "Refreshing…" : phase === "failed" ? "Could not refresh" : value; }
const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: "#f8fafc" }, content: { padding: 16, gap: 14, paddingBottom: 40 }, eyebrow: { color: "#2563eb", fontSize: 10, fontWeight: "900", letterSpacing: 1 }, title: { color: "#0f172a", fontSize: 26, fontWeight: "900", marginTop: -10 }, subtitle: { color: "#64748b", fontSize: 13, lineHeight: 19, marginTop: -8 }, card: { backgroundColor: "white", borderRadius: 15, padding: 5, borderWidth: 1, borderColor: "#e2e8f0" }, row: { minHeight: 52, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 11, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "#e2e8f0" }, rowLabel: { color: "#334155", fontSize: 13, fontWeight: "800" }, rowValue: { color: "#64748b", fontSize: 12, fontWeight: "700", textAlign: "right" }, note: { color: "#475569", fontSize: 12, lineHeight: 18, padding: 12, borderRadius: 12, backgroundColor: "#eff6ff" }, last: { color: "#64748b", fontSize: 11 }, error: { color: "#9a3412", fontSize: 12, lineHeight: 18 }, button: { minHeight: 52, borderRadius: 13, backgroundColor: "#1d4ed8", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }, buttonText: { color: "white", fontSize: 14, fontWeight: "900" }, secondary: { minHeight: 48, borderRadius: 12, backgroundColor: "white", alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#cbd5e1" }, secondaryText: { color: "#334155", fontSize: 13, fontWeight: "800" }, disabled: { opacity: 0.48 }, offline: { color: "#9a3412", fontSize: 12, textAlign: "center" } });
