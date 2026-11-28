import { compareBundles } from "@/lib/materials-sort";
import { Search, X } from "lucide-react-native";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  MaterialCard,
  MaterialsShell,
} from "@/components/materials/MaterialsShell";
import { TowerPicker } from "@/components/materials/TowerPicker";
import { useMaterials } from "@/contexts/MaterialsContext";
import { useAuth } from "@/contexts/AuthContext";
import { matchesMaterialTower } from "@/lib/materials/tower-filter";
import {
  type MaterialMemberSearchField,
  type MaterialSearchPayload,
  type MaterialSearchKind,
  type MaterialSearchResult,
} from "@/lib/api/materials-search";
import { cachedMaterialSearch, searchMaterials } from "@/lib/api/materials-search";

const clean = (value: unknown) => String(value ?? "").trim();

const KIND_OPTIONS: { value: MaterialSearchKind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "member", label: "Members" },
  { value: "bundle", label: "Bundles" },
  { value: "bolt", label: "Bolts" },
];

const MEMBER_FIELD_OPTIONS: {
  value: MaterialMemberSearchField;
  label: string;
}[] = [
  { value: "all", label: "All fields" },
  { value: "mark", label: "Member No." },
  { value: "pn", label: "Part No." },
  { value: "drawing", label: "Drawing" },
  { value: "bundle", label: "Bundle" },
  { value: "segment", label: "Segment" },
];

function valueMatches(value: unknown, query: string) {
  return clean(value).toLowerCase().includes(query);
}

function memberMatches(
  row: Record<string, unknown>,
  query: string,
  field: MaterialMemberSearchField,
) {
  if (field === "mark") return valueMatches(row.mark_no, query);
  if (field === "pn") return valueMatches(row.pn_final, query);
  if (field === "drawing") return valueMatches(row.drawing_number, query);
  if (field === "bundle") return valueMatches(row.bundle_reference, query);
  if (field === "segment") {
    return (
      valueMatches(row.tower_segment, query) ||
      valueMatches(row.section, query)
    );
  }

  if (typeof row.search_text === "string") return row.search_text.includes(query);
  return [
    row.mark_no,
    row.pn_final,
    row.bundle_reference,
    row.drawing_number,
    row.section,
    row.tower_segment,
  ].some((value) => valueMatches(value, query));
}

function localResults(
  kind: MaterialSearchKind,
  data: ReturnType<typeof useMaterials>["data"],
  query: string,
  limit: number,
  towerName: (towerId: unknown) => string,
  towerIdFilter: string,
  memberField: MaterialMemberSearchField,
): MaterialSearchResult[] {
  if (!data) return [];

  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];

  const results: MaterialSearchResult[] = [];
  const towerMatches = (rowTowerId: unknown) =>
    matchesMaterialTower(rowTowerId, towerIdFilter, data.towers ?? []);

  if (kind === "all" || kind === "member") {
    for (const row of data.members ?? []) {
      if (!towerMatches(row.tower_id)) continue;

      const record = row as unknown as Record<string, unknown>;
      if (!memberMatches(record, q, memberField)) continue;

      const towerId = clean(row.tower_id);
      results.push({
        kind: "member",
        id: clean(row.id),
        towerId,
        towerName: towerName(towerId),
        title: clean(row.mark_no) || clean(row.pn_final) || "Member",
        subtitle: [
          clean(row.pn_final) && `PN ${clean(row.pn_final)}`,
          clean(row.bundle_reference) && `Bundle ${clean(row.bundle_reference)}`,
          clean(row.drawing_number) && `Drawing ${clean(row.drawing_number)}`,
          clean(row.tower_segment) || clean(row.section),
        ]
          .filter(Boolean)
          .join(" · "),
        meta: [
          towerName(towerId),
          row.qty_per_tower != null ? `Qty/Tower ${clean(row.qty_per_tower)}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        record,
      });

      if (results.length >= limit) return results;
    }
  }

  if (kind === "all" || kind === "bundle") {
    for (const row of data.bundles ?? []) {
      if (!towerMatches(row.tower_id)) continue;

      const record = row as unknown as Record<string, unknown>;
      const matches = [row.bundle_no, row.section].some((value) =>
        valueMatches(value, q),
      );
      if (!matches) continue;

      const towerId = clean(row.tower_id);
      results.push({
        kind: "bundle",
        id: clean(row.id),
        towerId,
        towerName: towerName(towerId),
        title: `Bundle ${clean(row.bundle_no) || "—"}`,
        subtitle: [
          clean(row.section),
          row.qty_required != null ? `Qty ${clean(row.qty_required)}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        meta: towerName(towerId),
        record,
      });

      if (results.length >= limit) return results;
    }
  }

  if (kind === "all" || kind === "bolt") {
    for (const row of data.bolts ?? []) {
      if (!towerMatches(row.tower_id)) continue;

      const record = row as unknown as Record<string, unknown>;
      const matches = [
        row.bolt_diameter,
        row.dn_sn,
        row.length,
        row.tower_segment,
      ].some((value) => valueMatches(value, q));
      if (!matches) continue;

      const towerId = clean(row.tower_id);
      results.push({
        kind: "bolt",
        id: clean(row.id),
        towerId,
        towerName: towerName(towerId),
        title:
          [clean(row.bolt_diameter), clean(row.length)]
            .filter(Boolean)
            .join(" × ") || "Bolt",
        subtitle: [clean(row.dn_sn), clean(row.tower_segment)]
          .filter(Boolean)
          .join(" · "),
        meta: [
          towerName(towerId),
          row.qty != null ? `Qty ${clean(row.qty)}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        record,
      });

      if (results.length >= limit) return results;
    }
  }

  return results.slice(0, limit);
}

function kindLabel(kind: MaterialSearchResult["kind"]) {
  if (kind === "member") return "Member";
  if (kind === "bundle") return "Bundle";
  return "Bolt";
}

function FilterChips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <View style={styles.filterBlock}>
      <Text style={styles.filterLabel}>{label.toUpperCase()}</Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.chips}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <Pressable
              key={option.value}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => onChange(option.value)}
            >
              <Text
                style={[styles.chipText, active && styles.chipTextActive]}
                numberOfLines={1}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export function MaterialLiveSearch({
  kind,
  title,
  subtitle,
  placeholder,
  limit = 60,
  showKind = false,
}: {
  kind: MaterialSearchKind;
  title: string;
  subtitle: string;
  placeholder: string;
  limit?: number;
  showKind?: boolean;
}) {
  const { data, online, towerName } = useMaterials();
  const { currentProjectId } = useAuth();
  const projectId = currentProjectId ?? "";
  const scopedData = data?.projectId === projectId ? data : null;

  const [query, setQuery] = useState("");
  const [towerId, setTowerId] = useState("");
  const [kindFilter, setKindFilter] = useState<MaterialSearchKind>(kind);
  const [memberField, setMemberField] =
    useState<MaterialMemberSearchField>("all");
  const deferredQuery = useDeferredValue(query);
  const message = !online ? "Offline - searching cached project materials." : null;

  const towers = useMemo(() => scopedData?.towers ?? [], [scopedData?.towers]);
  const effectiveKind = kind === "all" ? kindFilter : kind;
  const effectiveMemberField =
    effectiveKind === "member" ? memberField : "all";
  const normalizedQuery = deferredQuery.trim().replace(/\s+/g, " ");
  const searchIdentity = [projectId, effectiveKind, towerId || "all-towers", effectiveMemberField, normalizedQuery.toLowerCase()].join("|");
  const [serverSearch, setServerSearch] = useState<{ identity: string; payload: MaterialSearchPayload } | null>(null);
  const [searchState, setSearchState] = useState<{ identity: string; loading: boolean; error: string | null }>({ identity: "", loading: false, error: null });
  const [retryToken, setRetryToken] = useState(0);
  const requestGeneration = useRef(0);
  const loadMoreInFlight = useRef(false);
  const activeIdentity = useRef(searchIdentity);
  activeIdentity.current = searchIdentity;

  const indexed = useMemo(() => ({
    ...scopedData,
    members: (scopedData?.members || []).map((row) => ({ ...row, search_text: [row.mark_no, row.pn_final, row.bundle_reference, row.drawing_number, row.section, row.tower_segment].map(clean).join(" ").toLowerCase() })),
    bundles: [...(scopedData?.bundles || [])].sort(compareBundles),
    bolts: scopedData?.bolts || [],
  }), [scopedData]);
  const localMatches = useMemo(() => localResults(effectiveKind, indexed as NonNullable<typeof data>, deferredQuery, limit, towerName, towerId, effectiveMemberField), [indexed, deferredQuery, effectiveKind, limit, towerName, towerId, effectiveMemberField]);

  useEffect(() => {
    const generation = ++requestGeneration.current;
    let active = true;
    const isCurrent = () => active && generation === requestGeneration.current;
    if (!projectId || normalizedQuery.length < 2) {
      setSearchState({ identity: searchIdentity, loading: false, error: null });
      return () => { active = false; };
    }

    const filters = { towerId, memberField: effectiveMemberField };
    setSearchState({ identity: searchIdentity, loading: online, error: null });
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const cached = await cachedMaterialSearch(projectId, normalizedQuery, effectiveKind, filters);
          if (isCurrent() && cached) setServerSearch({ identity: searchIdentity, payload: cached.value });
        } catch {
          // Local results remain available if the optional search cache is unreadable.
        }
        if (!online || !isCurrent()) {
          if (isCurrent()) setSearchState({ identity: searchIdentity, loading: false, error: null });
          return;
        }
        try {
          const payload = await searchMaterials(projectId, normalizedQuery, effectiveKind, limit, filters);
          if (!isCurrent()) return;
          setServerSearch({ identity: searchIdentity, payload });
          setSearchState({ identity: searchIdentity, loading: false, error: null });
        } catch (error) {
          if (!isCurrent()) return;
          setSearchState({ identity: searchIdentity, loading: false, error: error instanceof Error ? error.message : "Material search could not be loaded." });
        }
      })();
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [projectId, normalizedQuery, effectiveKind, effectiveMemberField, towerId, online, limit, searchIdentity, retryToken]);

  const currentPayload = serverSearch?.identity === searchIdentity ? serverSearch.payload : null;
  const searchError = searchState.identity === searchIdentity ? searchState.error : null;
  // Keep search responsive while the network request is in flight. These
  // project-scoped cached matches are explicitly identified as provisional;
  // the server response replaces them as soon as it arrives.
  const showingSavedMatches = online && !currentPayload && localMatches.length > 0;
  const cachedAfterFailure = online && Boolean(searchError) && !currentPayload && localMatches.length > 0;
  const results = currentPayload?.results ?? localMatches;
  const searching = searchState.identity === searchIdentity && searchState.loading;

  const loadMore = async () => {
    const offset = currentPayload?.nextOffset;
    if (!online || !projectId || offset == null || loadMoreInFlight.current) return;
    const identity = searchIdentity;
    loadMoreInFlight.current = true;
    setSearchState({ identity, loading: true, error: null });
    try {
      const payload = await searchMaterials(projectId, normalizedQuery, effectiveKind, limit, { towerId, memberField: effectiveMemberField }, offset);
      if (identity !== activeIdentity.current) return;
      setServerSearch((current) => current?.identity === identity
        ? { identity, payload: { ...payload, results: [...current.payload.results, ...payload.results] } }
        : { identity, payload });
      setSearchState({ identity, loading: false, error: null });
    } catch (error) {
      if (identity === activeIdentity.current) setSearchState({ identity, loading: false, error: error instanceof Error ? error.message : "More material results could not be loaded." });
    } finally {
      loadMoreInFlight.current = false;
    }
  };

  return (
    <MaterialsShell title={title} subtitle={subtitle} items={results.map((result, index) => (
        <MaterialCard
          key={`${result.kind}:${result.id || index}`}
          title={showKind ? `${kindLabel(result.kind)}: ${result.title}` : result.title}
          subtitle={result.subtitle}
          meta={result.meta}
        />
      ))}>
      <View style={styles.filterCard}>
        <TowerPicker
          towers={towers}
          value={towerId}
          onChange={setTowerId}
          towerName={towerName}
          label="Tower"
          allowAll
        />

        {kind === "all" ? (
          <FilterChips
            label="Material type"
            options={KIND_OPTIONS}
            value={kindFilter}
            onChange={(next) => {
              setKindFilter(next);
              if (next !== "member") setMemberField("all");
            }}
          />
        ) : null}

        {effectiveKind === "member" ? (
          <FilterChips
            label="Search field"
            options={MEMBER_FIELD_OPTIONS}
            value={memberField}
            onChange={setMemberField}
          />
        ) : null}

        <View style={styles.searchBox}>
          <Search size={18} color="#64748b" />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={placeholder}
            placeholderTextColor="#94a3b8"
            autoCapitalize="characters"
            autoCorrect={false}
            returnKeyType="search"
            style={styles.input}
          />
          {query ? (
            <Pressable onPress={() => setQuery("")} hitSlop={8}>
              <X size={17} color="#94a3b8" />
            </Pressable>
          ) : null}
          {searching ? <ActivityIndicator size="small" /> : null}
        </View>

        <Text style={styles.selectionSummary}>
          {towerId ? towerName(towerId) : "All Towers"}
          {" · "}
          {effectiveKind === "all"
            ? "All material types"
            : effectiveKind === "member"
              ? `Members · ${MEMBER_FIELD_OPTIONS.find((x) => x.value === memberField)?.label ?? "All fields"}`
              : effectiveKind === "bundle"
                ? "Bundles"
                : "Bolts"}
        </Text>
      </View>

      {query.trim().length < 2 ? (
        <Text style={styles.hint}>
          Select a tower and filter first, then enter at least 2 characters.
          TTTracker only searches the selected part of the register.
        </Text>
      ) : null}

      {message ? <Text style={styles.message}>{message}</Text> : null}

      {searchError ? <View style={styles.searchFailure}><Text style={styles.message}>{cachedAfterFailure ? "Showing saved results — live search unavailable." : searchError}{currentPayload ? " Showing saved results." : ""}</Text><Pressable accessibilityRole="button" onPress={() => setRetryToken(value => value + 1)} style={styles.retrySearch}><Text style={styles.retrySearchText}>Retry</Text></Pressable></View> : null}
      {showingSavedMatches && !searchError ? <Text style={styles.hint}>Showing saved results while checking the latest register.</Text> : null}

      {!searching && !searchError && query.trim().length >= 2 && results.length === 0 ? (
        <Text style={styles.empty}>No matches for the selected filters.</Text>
      ) : null}

      {results.length > 0 ? (
        <Text style={styles.resultCount}>
          {results.length} {results.length === 1 ? "result" : "results"}
        </Text>
      ) : null}

      {currentPayload?.hasMore && online ? (
        <Pressable style={styles.loadMore} onPress={() => void loadMore()} disabled={searching}>
          {searching ? <ActivityIndicator size="small" /> : <Text style={styles.loadMoreText}>Load more results</Text>}
        </Pressable>
      ) : null}

    </MaterialsShell>
  );
}

const styles = StyleSheet.create({
  filterCard: {
    borderWidth: 1,
    borderColor: "#e2e8f0",
    backgroundColor: "#ffffff",
    borderRadius: 15,
    padding: 11,
    gap: 10,
  },
  loadMore: { minHeight: 42, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 10, backgroundColor: "#fff", marginTop: 8 },
  loadMoreText: { color: "#334155", fontSize: 13, fontWeight: "700" },
  filterBlock: {
    gap: 6,
  },
  filterLabel: {
    color: "#64748b",
    fontSize: 10,
    fontWeight: "900",
    letterSpacing: 0.5,
  },
  chips: {
    gap: 7,
    paddingRight: 8,
  },
  chip: {
    minHeight: 36,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#f8fafc",
    borderRadius: 999,
    paddingHorizontal: 12,
  },
  chipActive: {
    borderColor: "#0f172a",
    backgroundColor: "#0f172a",
  },
  chipText: {
    color: "#475569",
    fontSize: 12,
    fontWeight: "800",
  },
  chipTextActive: {
    color: "#ffffff",
  },
  searchBox: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#ffffff",
    borderRadius: 13,
    paddingHorizontal: 13,
  },
  input: {
    flex: 1,
    color: "#0f172a",
    paddingVertical: 12,
    fontSize: 14,
  },
  selectionSummary: {
    color: "#64748b",
    fontSize: 11,
    fontWeight: "700",
  },
  hint: {
    color: "#64748b",
    fontSize: 12,
    lineHeight: 18,
  },
  message: {
    color: "#9a3412",
    backgroundColor: "#fff7ed",
    borderRadius: 11,
    padding: 10,
    fontSize: 11,
    fontWeight: "700",
  },
  resultCount: {
    color: "#64748b",
    fontSize: 11,
    fontWeight: "800",
  },
  searchFailure: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  retrySearch: { minHeight: 40, minWidth: 64, alignItems: "center", justifyContent: "center", paddingHorizontal: 12, borderRadius: 10, backgroundColor: "#eff6ff" },
  retrySearchText: { color: "#1d4ed8", fontSize: 12, fontWeight: "900" },
  empty: {
    color: "#64748b",
    textAlign: "center",
    paddingVertical: 28,
  },
});
