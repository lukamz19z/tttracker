import { Ionicons } from "@expo/vector-icons";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, Text, View, useWindowDimensions } from "react-native";
import { Image } from "expo-image";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { resolveQualityEvidenceUri } from "@/lib/api/quality";
import { queueQualityPhotoDelete } from "@/lib/offline/quality-photo-deletion";
import { offlineFileExists } from "@/lib/offline/files";
import { useSync } from "@/contexts/SyncContext";
import type { QualityFile } from "@/types/quality";
import { logMobilePerf } from "@/lib/perf-trace";

export type GalleryPhoto = { id: string; role: string; uri?: string; file?: QualityFile };

function EvidenceThumbnail({ photo, onPress, online = true }: { photo: GalleryPhoto; onPress: () => void; online?: boolean }) {
  const [uri, setUri] = useState(photo.uri || "");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!photo.file) return;
    let active = true;
    const started = Date.now();
    const localUri = photo.file.local_uri;
    void resolveQualityEvidenceUri(photo.file.project_id, photo.file, "preview", online)
      .then(value => {
        if (!active) return;
        setUri(value || "");
        setError(value ? "" : online ? "Preview unavailable. Retry while connected." : "Photo not available offline. Connect to the internet and sync this item.");
        if (__DEV__) console.log("[RECTIFICATION PHOTO]", {
          photoId: photo.file!.id,
          revisionId: photo.file!.revision_id,
          localUri: localUri || null,
          localExists: offlineFileExists(localUri),
          online,
          resolvedUri: value || null,
        });
        if (value) logMobilePerf("quality.before-after-preview-ready", {
          module: "quality", operation: "before-after.preview-ready", projectId: photo.file!.project_id,
          durationMs: Date.now() - started, outcome: "success",
        });
      })
      .catch(() => {
        if (active) setError(online ? "Preview unavailable. Retry while connected." : "Photo not available offline. Connect to the internet and sync this item.");
      });
    return () => { active = false; };
  }, [online, photo.file, photo.uri]);

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Open ${photo.role.includes("after") ? "After" : "Before"} photo`} onPress={onPress} style={{ width: "100%", height: 360, maxHeight: 420, justifyContent: "center", alignItems: "center", backgroundColor: "#e2e8f0", borderRadius: 12, overflow: "hidden" }}>
      {uri ? <Image alt={`${photo.role.includes("after") ? "After" : "Before"} evidence photo`} source={{ uri }} contentFit="contain" style={{ width: "100%", height: "100%" }} /> : error ? <Text style={{ color: "#64748b", padding: 20, textAlign: "center" }}>{error}</Text> : <Text style={{ color: "#64748b", padding: 20 }}>Loading photo…</Text>}
    </Pressable>
  );
}

function EvidenceImage({ photo, active, online = true }: { photo: GalleryPhoto; active: boolean; online?: boolean }) {
  const [uri, setUri] = useState(photo.uri);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const scale = useSharedValue(1), savedScale = useSharedValue(1), x = useSharedValue(0), y = useSharedValue(0), savedX = useSharedValue(0), savedY = useSharedValue(0);

  useEffect(() => {
    if (!active || !photo.file) return;
    let live = true;
    const started = Date.now();
    void resolveQualityEvidenceUri(photo.file.project_id, photo.file, "full", online)
      .then(value => {
        if (!live) return;
        setUri(value || undefined);
        setError(value ? "" : online ? "Photo could not be downloaded. Retry when connected." : "Photo not available offline. Connect to the internet and sync this item.");
        if (value) logMobilePerf("quality.full-photo-ready", {
          module: "quality", operation: "full-image-viewer.load", projectId: photo.file!.project_id,
          durationMs: Date.now() - started, outcome: "success",
        });
      })
      .catch(error => { if (live) setError(error instanceof Error ? error.message : "Photo not available offline. Connect to the internet and sync this item."); });
    return () => { live = false; };
  }, [active, online, photo.file, photo.uri, attempt]);

  const pinch = Gesture.Pinch().onUpdate(event => { scale.value = Math.max(1, Math.min(5, savedScale.value * event.scale)); }).onEnd(() => {
    savedScale.value = scale.value;
    if (scale.value === 1) { x.value = 0; y.value = 0; savedX.value = 0; savedY.value = 0; }
  });
  const pan = Gesture.Pan().onUpdate(event => { if (scale.value > 1) { x.value = savedX.value + event.translationX; y.value = savedY.value + event.translationY; } }).onEnd(() => { savedX.value = x.value; savedY.value = y.value; });
  const imageStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }] }));
  if (!active) return null;
  return uri
    ? <GestureDetector gesture={Gesture.Simultaneous(pinch, pan)}><Animated.View style={[{ flex: 1, width: "100%", justifyContent: "center", alignItems: "center" }, imageStyle]}><Image alt="Full-resolution quality evidence photo" source={{ uri }} contentFit="contain" allowDownscaling style={{ flex: 1, width: "100%" }} /></Animated.View></GestureDetector>
    : error ? <Pressable onPress={() => setAttempt(value => value + 1)}><Text style={{ color: "white", padding: 20 }}>{error} · Retry</Text></Pressable>
    : <ActivityIndicator color="white" />;
}

export function QualitySwipeViewer({ photos, initialIndex, onClose, onDelete, online = true }: { photos: GalleryPhoto[]; initialIndex: number; onClose: () => void; onDelete?: (id: string) => void; online?: boolean }) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(initialIndex);
  return <Modal visible onRequestClose={onClose}><SafeAreaView edges={[]} style={{ flex: 1, backgroundColor: "#020617" }}>
    <View pointerEvents="box-none" style={{ paddingTop: insets.top + 12, paddingLeft: insets.left + 12, paddingRight: insets.right + 12, flexDirection: "row", justifyContent: "space-between", alignItems: "center", backgroundColor: "#020617", zIndex: 20, elevation: 20 }}>
      <Pressable pointerEvents="auto" accessibilityRole="button" accessibilityLabel="Close photo viewer" onPress={onClose} hitSlop={8} style={{ width: 52, height: 52, alignItems: "center", justifyContent: "center", borderRadius: 26, backgroundColor: "#1e293b", zIndex: 21, elevation: 21 }}><Ionicons name="close" size={28} color="white" /></Pressable>
      {onDelete && photos[index] ? <Pressable pointerEvents="auto" style={{ minHeight: 52, paddingHorizontal: 12, justifyContent: "center", zIndex: 21, elevation: 21 }} onPress={() => Alert.alert(`Delete this ${photos[index].role.includes("after") ? "After" : "Before"} photo?`, "Remove this photo and its pending upload?", [{ text: "Cancel", style: "cancel" }, { text: "Delete Photo", style: "destructive", onPress: () => onDelete(photos[index].id) }])}><View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}><Ionicons name="trash-outline" size={18} color="white" /><Text style={{ color: "white" }}>Delete Photo</Text></View></Pressable> : null}
    </View>
    <FlatList horizontal pagingEnabled data={photos} keyExtractor={photo => photo.id} initialScrollIndex={initialIndex} getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })} initialNumToRender={1} maxToRenderPerBatch={1} windowSize={3} onMomentumScrollEnd={event => setIndex(Math.round(event.nativeEvent.contentOffset.x / width))} renderItem={({ item, index: position }) => {
      const phase = item.role.includes("after") ? "AFTER" : "BEFORE";
      const group = photos.filter(photo => photo.role === item.role);
      return <View style={{ width, flex: 1, alignItems: "center" }}><Text style={{ color: phase === "BEFORE" ? "#fbbf24" : "#34d399", fontWeight: "900", padding: 12 }}>{phase} · {group.findIndex(photo => photo.id === item.id) + 1} of {group.length}</Text><EvidenceImage photo={item} active={position === index} online={online} /></View>;
    }} />
  </SafeAreaView></Modal>;
}

export function QualityFindingEvidenceViewer({ before, after, onClose }: { before: GalleryPhoto[]; after: GalleryPhoto[]; onClose: () => void }) {
  const [viewer, setViewer] = useState<{ photos: GalleryPhoto[]; index: number } | null>(null);
  const insets = useSafeAreaInsets();
  const { online } = useSync();
  const groups = [{ label: "Before", photos: before }, { label: "After", photos: after }];
  return <Modal visible={!viewer} animationType="slide" onRequestClose={onClose}><SafeAreaView edges={[]} style={{ flex: 1, backgroundColor: "#f8fafc" }}>
    <View pointerEvents="box-none" style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingTop: insets.top + 10, paddingLeft: insets.left + 12, paddingRight: insets.right + 12, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: "#e2e8f0", backgroundColor: "#f8fafc", zIndex: 20, elevation: 20 }}>
      <Pressable pointerEvents="auto" accessibilityRole="button" accessibilityLabel="Close Before and After photos" onPress={onClose} hitSlop={8} style={{ width: 52, height: 52, alignItems: "center", justifyContent: "center", borderRadius: 26, zIndex: 21, elevation: 21 }}><Ionicons name="close" size={28} color="#0f172a" /></Pressable>
      <Text style={{ fontSize: 18, fontWeight: "900", color: "#0f172a" }}>Before / After Photos</Text>
    </View>
    <FlatList data={groups} keyExtractor={group => group.label} contentContainerStyle={{ padding: 16, gap: 16 }} renderItem={({ item: group }) => <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 15, fontWeight: "900", color: "#0f172a" }}>{group.label}</Text>
      {group.photos.length ? group.photos.map((photo, index) => <View key={photo.id} style={{ gap: 4 }}><Text style={{ fontSize: 11, fontWeight: "800", color: "#475569" }}>{group.label} photo {index + 1} of {group.photos.length}</Text><EvidenceThumbnail photo={photo} online={online} onPress={() => setViewer({ photos: [...before, ...after], index: group.label === "After" ? before.length + index : index })} /></View>) : <Text style={{ color: "#64748b", paddingVertical: 8 }}>{group.label === "After" ? "No after photos yet" : "No before photos yet"}</Text>}
    </View>} />
    {viewer ? <QualitySwipeViewer photos={viewer.photos} initialIndex={viewer.index} onClose={() => setViewer(null)} online={online} /> : null}
  </SafeAreaView></Modal>;
}

export function QualityEvidenceGallery({ files, locked, onChanged }: { files: QualityFile[]; locked: boolean; onChanged: (deletedId?: string) => void }) {
  const { syncNow, online, refresh } = useSync();
  const [hidden, setHidden] = useState<string[]>([]), [viewer, setViewer] = useState<number | null>(null), [caching, setCaching] = useState("");
  const viewerOpenedAt=useRef(0);
  const ordered = useMemo(() => files.filter(file => !hidden.includes(file.id)).sort((a, b) => a.file_role.localeCompare(b.file_role) * -1 || a.created_at.localeCompare(b.created_at)), [files, hidden]);
  const photos = useMemo(() => ordered.map(file => ({ id: file.id, role: file.file_role, file })), [ordered]);
  function remove(file: QualityFile) {
    const label = file.file_role === "before_photo" ? "Before" : "After";
    Alert.alert("Photo actions", file.file_name, [{ text: "Cancel", style: "cancel" }, { text: "Delete Photo", style: "destructive", onPress: () => Alert.alert(`Delete this ${label} photo?`, "The deletion will sync to SharePoint. Removing required evidence makes the finding incomplete.", [{ text: "Cancel", style: "cancel" }, { text: "Delete", style: "destructive", onPress: () => {
      void queueQualityPhotoDelete(file).then(async () => { setHidden(ids => [...ids, file.id]); onChanged(file.id); await refresh(); if (online) await syncNow({ manual: false }); onChanged(); }).catch(error => Alert.alert("Photo could not be deleted", String(error)));
    } }]) }]);
  }
  async function cache() {
    setCaching("Downloading previews…");
    try { let count = 0; for (const file of ordered) { const uri = await resolveQualityEvidenceUri(file.project_id, file, "preview", online); if (!uri) throw new Error("Photo could not be cached while offline."); setCaching(`${++count} of ${ordered.length} cached`); } setCaching("Evidence previews available offline"); }
    catch (error) { setCaching(error instanceof Error ? error.message : "Download failed. Retry while connected."); }
  }
  return <View style={{ gap: 8 }}>{ordered.map((file, index) => {
    const group = ordered.filter(row => row.file_role === file.file_role);
    return <View key={file.id} style={{ flexDirection: "row", alignItems: "center", borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 12 }}><Pressable style={{ flex: 1, padding: 12 }} onPress={() => {viewerOpenedAt.current=Date.now();if(__DEV__)console.debug("[REVISION VIEWER]",{revisionId:file.revision_id,itemId:file.revision_item_id,action:"open",fullFetch:false});setViewer(index);}}><Text style={{ fontWeight: "800" }}>{file.file_role === "before_photo" ? "BEFORE" : "AFTER"} · {group.findIndex(row => row.id === file.id) + 1} of {group.length}</Text><Text numberOfLines={1}>{file.file_name}</Text></Pressable>{!locked ? <Pressable accessibilityLabel="Photo actions" style={{ padding: 14 }} onPress={() => remove(file)}><Text>⋯</Text></Pressable> : null}</View>;
  })}
    {ordered.length > 0 ? <Pressable disabled={caching.includes(" of ") || caching === "Downloading previews…"} onPress={() => void cache()} style={{ padding: 10 }}><Text>{caching || "Download evidence previews for offline use"}</Text></Pressable> : null}
    {viewer !== null ? <QualitySwipeViewer photos={photos} initialIndex={viewer} onClose={() => {if(__DEV__)console.debug("[REVISION VIEWER]",{revisionId:photos[viewer]?.file?.revision_id,action:"close",durationMs:Date.now()-viewerOpenedAt.current,fullFetch:false});setViewer(null);}} online={online} /> : null}
  </View>;
}
