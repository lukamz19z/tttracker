import { useSync } from "@/contexts/SyncContext";
import { cachedQualityRevisionList,listQualityRevisions } from "@/lib/api/quality";
import { revisionNeedsRefresh } from "@/lib/api/revision-freshness";
import type { QualityRevisionListRow } from "@/types/quality";
import { qualityTowerDisplay } from "../../../lib/quality/tower-label";
import { revisionDeletion } from "@/lib/offline/revision-deletions";

import { router, type Href } from "expo-router";
import { useFocusEffect } from "@react-navigation/native";
import { ClipboardCheck, Plus, Search } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { QualityShell } from "@/components/quality/QualityShell";
import { QualityStatusPill } from "@/components/quality/QualityStatusPill";
import { QualityProvider, useQuality } from "@/contexts/QualityContext";
import {
  listRevisionWorkspaces,
  type RevisionWorkspace,
} from "@/lib/offline/revision-workspaces";

function clean(value: unknown) {
  return String(value ?? "").trim();
}

function formatDate(value: unknown) {
  const raw = clean(value);
  if (!raw) return "—";

  const date = new Date(
    raw.length <= 10 ? `${raw.slice(0, 10)}T00:00:00` : raw,
  );

  if (Number.isNaN(date.getTime())) return raw;

  return new Intl.DateTimeFormat("en-AU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  })
    .format(date)
    .replaceAll("/", "-");
}

function RevisionsScreenContent() {
  const { data, loading } = useQuality();
  const {online,syncing}=useSync();
  const [serverRows,setServerRows]=useState<QualityRevisionListRow[]>([]);
  const [nextOffset,setNextOffset]=useState<number|null>(null);
  const [listError,setListError]=useState<string|null>(null);
  const [search,setSearch]=useState("");
  const [query, setQuery] = useState("");
  useEffect(()=>{const timer=setTimeout(()=>setSearch(query.trim()),300);return()=>clearTimeout(timer);},[query]);

  const [status, setStatus] = useState("All");
  const [localRevisions, setLocalRevisions] = useState<RevisionWorkspace[]>([]);
  const projectId = data?.projectId;
  const towerRows = data?.towers;
  const itemRows = data?.items;

  const towers = useMemo(
    () => (Array.isArray(towerRows) ? towerRows : []),
    [towerRows],
  );
  const revisions = serverRows;
  const items = useMemo(
    () => (Array.isArray(itemRows) ? itemRows : []),
    [itemRows],
  );
  const projectCode =
    clean(data?.project?.project_number) || clean(data?.project?.name) ||
    "";

  const revisionStatuses = Array.isArray(data?.workflow?.revisionStatuses)
    ? data.workflow.revisionStatuses.filter(
        (value): value is NonNullable<typeof value> =>
          typeof value === "string" && value.trim().length > 0,
      )
    : [];

  const towerById = useMemo(
    () =>
      new Map(
        towers.map((row) => [
          clean(row.id),
          qualityTowerDisplay(row.name),
        ]),
      ),
    [towers],
  );

  const itemCounts = useMemo(() => {
    const map = new Map<string, number>();

    for (const item of items) {
      const revisionId = clean(item?.revision_id);
      if (!revisionId) continue;

      map.set(revisionId, (map.get(revisionId) ?? 0) + 1);
    }

    return map;
  }, [items]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();

    return revisions.filter((row) => {
      if (!row || typeof row !== "object") return false;

      const rowStatus = clean(row.status);

      if (status !== "All" && rowStatus !== status) {
        return false;
      }

      if (!q) return true;

      return [
        row.revision_number,
        row.fli_number,
        row.inspection_stage,
        row.client_inspector,
        row.client_company,
        row.client_reference,
        row.notes,
        towerById.get(clean(row.tower_id)),
      ]
        .map(clean)
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [query, revisions, status, towerById]);

  useFocusEffect(
    useCallback(() => {
      if (!projectId) {
        setLocalRevisions([]);
        return;
      }
      if (syncing) return;

      let active = true;

      void listRevisionWorkspaces(projectId).then((rows) => {
        if (!active) return;

        const seenIds=new Set(revisions.map(row=>row.id));
        const seenMutations=new Set(revisions.map(row=>row.mobile_client_mutation_id).filter(Boolean));
        void Promise.all(rows.map(row=>revisionDeletion(row.projectId,row.routeKey,row.serverRevisionId,row.clientMutationId))).then(markers=>{
          if(active)setLocalRevisions(rows.filter((row,index)=>markers[index]?.state!=="deleted" && !seenIds.has(row.serverRevisionId || "") && !seenMutations.has(row.clientMutationId || "")));
        });

      });

      return () => {
        active = false;
      };
    }, [projectId, revisions, syncing]),
  );

  useFocusEffect(useCallback(()=>{
    if(!projectId || syncing) return;
    let active=true;
    const input={projectId,query:search,status};
    void (async()=>{
      const cached=await cachedQualityRevisionList(input);
      if(active && cached?.value) {setServerRows(cached.value.rows);setNextOffset(cached.value.nextOffset);}
      if(online && revisionNeedsRefresh(cached?.updatedAt)) try {const page=await listQualityRevisions(input);if(active){setServerRows(page.rows);setNextOffset(page.nextOffset);setListError(null);}}
      catch(error){if(active)setListError(error instanceof Error?error.message:"Using cached Rectifications.");}
    })();
    return()=>{active=false;};
  },[projectId,online,search,status,syncing]));

  const refreshList = useCallback(async()=>{
    if(!projectId || !online)return;
    try {
      const page=await listQualityRevisions({projectId,query:search,status});
      setServerRows(page.rows);setNextOffset(page.nextOffset);setListError(null);
    } catch(error) {setListError(error instanceof Error?error.message:"Couldn't refresh. Showing saved Rectifications.");}
  },[projectId,online,search,status]);

  return (
    <QualityShell
      permission="mobile.rectifications"
      root
      onRefresh={refreshList}
      title="Revisions / Rectifications"
      subtitle="Each tower Revision is a RECT record. Every flagged issue inside it receives its own FLI number."
    >
      <View style={styles.topRow}>
        <View style={styles.search}>
          <Search size={17} color="#64748b" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search revision, tower, reference…"
            placeholderTextColor="#94a3b8"
            style={styles.searchInput}
          />
        </View>

        <Pressable
          style={styles.newButton}
          onPress={() => router.push("/revisions/new" as Href)}
        >
          <Plus size={18} color="#fff" />
          <Text style={styles.newText}>New</Text>
        </Pressable>
      </View>

      <View style={styles.filters}>
        {["All", ...revisionStatuses].map((value) => (
          <Pressable
            key={value}
            style={[
              styles.filter,
              status === value && styles.filterActive,
            ]}
            onPress={() => setStatus(value)}
          >
            <Text
              style={[
                styles.filterText,
                status === value && styles.filterTextActive,
              ]}
            >
              {value}
            </Text>
          </Pressable>
        ))}
      </View>

      {loading && !data ? <ActivityIndicator /> : null}

      {!loading && rows.length === 0 && localRevisions.length === 0 ? (
        <View style={styles.empty}>
          <ClipboardCheck size={30} color="#94a3b8" />
          <Text style={styles.emptyTitle}>No matching Revisions</Text>
        </View>
      ) : null}

      {listError ? <Text style={styles.meta}>Using cached Rectifications · {listError}</Text> : null}
      {localRevisions.filter(row=>(status==="All" || (row.cachedDetail?.revision.status || "Draft")===status) && (!query || [row.serverRevisionNumber,row.notes,towerById.get(row.towerId)].join(" ").toLowerCase().includes(query.toLowerCase()))).map((revision) => (
        <Pressable
          key={revision.routeKey}
          style={styles.card}
          onPress={() =>
            router.push(
              `/revisions/${encodeURIComponent(revision.routeKey)}` as Href,
            )
          }
        >
          <View style={styles.cardHead}>
            <View style={{ flex: 1 }}>
              <Text style={styles.number}>
                {[
                  projectCode,
                  qualityTowerDisplay(towerById.get(revision.towerId),revision.towerLabel,revision.cachedDetail?.towerLabel),
                  revision.serverRevisionNumber || "RECT · Pending sync",
                ]
                  .filter(Boolean)
                  .join(" ")}
              </Text>
              <Text style={styles.tower}>
                {revision.inspectionStage} · Saved offline
              </Text>
            </View>
            <QualityStatusPill value={revision.cachedDetail?.revision.status || "Draft"} />
          </View>
          <Text style={styles.meta}>
            {formatDate(revision.inspectionDate)} · {revision.findings.length + (revision.cachedDetail?.items.length || 0)} FLI
            {revision.findings.length === 1 ? "" : "s"}
          </Text>
        </Pressable>
      ))}

      {rows.map((row) => {
        const rowId = clean(row.id);
        const rowStatus = clean(row.status) || "Unknown";
        const findingCount = row.itemCount ?? itemCounts.get(rowId) ?? 0;

        return (
          <Pressable
            key={rowId || `revision-${clean(row.sequence_no)}`}
            style={styles.card}
            onPress={() => {
              if (!rowId) return;
              router.push(
                `/revisions/${encodeURIComponent(rowId)}` as Href,
              );
            }}
          >
            <View style={styles.cardHead}>
              <View style={{ flex: 1 }}>
                <Text style={styles.number}>
                  {[projectCode, qualityTowerDisplay(towerById.get(clean(row.tower_id))), clean(row.revision_number) || clean(row.fli_number) || `RECT-${String(Number(row.sequence_no ?? 1)).padStart(2, "0")}`].filter(Boolean).join(" ")}
                </Text>

                <Text style={styles.tower}>
                  {qualityTowerDisplay(towerById.get(clean(row.tower_id)))} ·{" "}
                  {clean(row.inspection_stage) || "Inspection"}
                </Text>
              </View>

              <QualityStatusPill value={rowStatus} />
            </View>

            <Text style={styles.meta}>
              {formatDate(row.inspection_date)} · {findingCount} finding
              {findingCount === 1 ? "" : "s"}
            </Text>

            {clean(row.client_reference) ? (
              <Text style={styles.meta}>
                Client ref: {clean(row.client_reference)}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
      {nextOffset!==null ? <Pressable style={styles.card} onPress={()=>{if(!data?.projectId)return;void(async()=>{try{const page=online?await listQualityRevisions({projectId:data.projectId,query:search,status,offset:nextOffset}):(await cachedQualityRevisionList({projectId:data.projectId,query:search,status,offset:nextOffset}))?.value;if(page){setServerRows(current=>[...new Map([...current,...page.rows].map(row=>[row.id,row])).values()]);setNextOffset(page.nextOffset);}}catch(error){setListError(error instanceof Error?error.message:"More records unavailable.");}})();}}><Text>Load more</Text></Pressable> : null}

    </QualityShell>
  );
}

export default function RevisionsScreen() {
  return (
    <QualityProvider>
      <RevisionsScreenContent />
    </QualityProvider>
  );
}

const styles = StyleSheet.create({
  topRow: { flexDirection: "row", gap: 8 },
  search: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    borderRadius: 13,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, minHeight: 44, color: "#0f172a" },
  newButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: "#2563eb",
    borderRadius: 13,
    paddingHorizontal: 14,
  },
  newText: { color: "#fff", fontWeight: "900" },
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  filter: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: "#e2e8f0",
  },
  filterActive: { backgroundColor: "#0f172a" },
  filterText: { color: "#475569", fontSize: 11, fontWeight: "800" },
  filterTextActive: { color: "#fff" },
  card: {
    backgroundColor: "#fff",
    borderWidth: 1,
    borderColor: "#e2e8f0",
    borderRadius: 16,
    padding: 15,
    gap: 7,
  },
  cardHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  number: { color: "#0f172a", fontWeight: "900", fontSize: 15 },
  tower: {
    color: "#64748b",
    fontSize: 11,
    marginTop: 3,
    fontWeight: "700",
  },
  meta: { color: "#64748b", fontSize: 11 },
  empty: {
    alignItems: "center",
    padding: 30,
    backgroundColor: "#fff",
    borderRadius: 16,
  },
  emptyTitle: {
    marginTop: 9,
    color: "#64748b",
    fontWeight: "800",
  },
});
