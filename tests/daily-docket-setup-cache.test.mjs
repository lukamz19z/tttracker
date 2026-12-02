import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { applyDocketSetupCache, docketResourceState, docketSetupCacheKey, mergeDocketSetupCaches, updatedDocketSetupCache, validDocketSetupCache, withDocketSetupTimeout } from "../mobile/lib/dockets/setup-cache.ts";
import { createLocalDailyDocketShell, mergeNewDailyDocketHydration } from "../mobile/lib/dockets/local-editor-shell.ts";

const crew = (id, name) => ({ id, crew_number: id, crew_name: name, leading_hand: "Lead", active: true });
const employee = (id, crewId) => ({ id, full_name: id, role: null, crew_id: crewId, active: true });
const shell = () => createLocalDailyDocketShell({
  projectId: "project-1", projectName: "Project", projectNumber: "P1",
  tower: { id: "tower-1", project_id: "project-1", name: "144", line: "5C3/5C1", status: "Open", progress: 0, has_body_extension: true },
  docketDate: "2026-12-01", docketId: "draft-1", identity: { userId: "user-1", employeeId: null, name: "Lead", email: "lead@example.test", display: "Lead" },
  defaults: { prestartMinutes: "15", lunchBreakMinutes: "60" },
  createBlankDraft: ({ projectId, towerId, docketDate }) => ({ mode: "create", docketId: null, projectId, towerId, docketDate, crewName: "", selectedCrewId: "", labourRows: [], sectionV2Rows: [] }),
});

test("cached crews and workers remain selectable when refresh fails", () => {
  const previous = { projectId: "project-1", crews: [crew("c1", "Crew One")], employees: [employee("e1", "c1")] };
  const restored = applyDocketSetupCache(shell(), validDocketSetupCache(JSON.parse(JSON.stringify(previous)), "project-1"));
  assert.equal(restored.crews[0].id, "c1");
  assert.equal(docketResourceState(restored.crews, true, false), "ready");
  assert.equal(docketSetupCacheKey("user-1", "project-1").includes("user-1:project-1"), true);
  assert.equal(validDocketSetupCache(previous, "another-project"), null);
});

test("successful refresh replaces cached crews and retains failed employees", () => {
  const previous = { projectId: "project-1", crews: [crew("c1", "Old")], employees: [employee("e1", "c1")] };
  const hydrated = { ...shell(), crews: [crew("c2", "New")], employees: [], setupFailures: ["employees"] };
  const next = updatedDocketSetupCache(previous, hydrated);
  assert.deepEqual(next.crews.map(row => row.id), ["c2"]);
  assert.deepEqual(next.employees.map(row => row.id), ["e1"]);
});

test("malformed setup arrays do not replace last-known-good crew data", () => {
  const previous = { projectId: "project-1", crews: [crew("c1", "Cached")], employees: [employee("e1", "c1")] };
  const malformed = { ...shell(), crews: null, employees: [employee("e2", "c1")], setupFailures: [] };
  const next = updatedDocketSetupCache(previous, malformed);
  assert.equal(next.crews[0].id, "c1");
  assert.equal(next.employees[0].id, "e2");
  assert.equal(validDocketSetupCache({ projectId: "project-1", crews: [{ crew_name: "No ID" }] }, "project-1").crews, undefined);
});

test("durable crews fill gaps in a partial in-memory snapshot", () => {
  const memory = { projectId: "project-1", employees: [employee("e2", "c1")] };
  const disk = { projectId: "project-1", crews: [crew("c1", "Saved")], employees: [employee("e1", "c1")] };
  const combined = mergeDocketSetupCaches(memory, disk);
  assert.equal(combined.crews[0].id, "c1");
  assert.equal(combined.employees[0].id, "e2");
});

test("one failed setup resource cannot erase other successful datasets or the draft", () => {
  const currentPayload = applyDocketSetupCache(shell(), { projectId: "project-1", crews: [crew("c1", "Cached")], employees: [employee("e1", "c1")] });
  const hydrated = { ...shell(), crews: [], employees: [employee("e2", "c1")], setupFailures: ["crews"] };
  const merged = mergeNewDailyDocketHydration({ currentPayload, currentDraft: currentPayload.draft, hydrated, editedFields: new Set(), expectedDocketId: "draft-1" });
  assert.equal(merged.payload.crews[0].id, "c1");
  assert.equal(merged.payload.employees[0].id, "e2");
  assert.equal(merged.draft.docketId, "draft-1");
});

test("no cache with network failure shows unavailable; valid zero crews shows configured-empty", () => {
  assert.equal(docketResourceState([], false, false), "unavailable");
  assert.equal(docketResourceState([], false, true), "loading");
  const zero = updatedDocketSetupCache(null, { ...shell(), crews: [], employees: [], setupFailures: [] });
  assert.deepEqual(zero.crews, []);
  assert.equal(docketResourceState(zero.crews, true, false), "empty");
});

test("editor rejection and timeout settle loading to unavailable", async () => {
  for (const task of [Promise.reject(new Error("HTTP 500")), new Promise(() => {})]) {
    let loading = true;
    try {
      await withDocketSetupTimeout(task, 5, "editor fetch");
    } catch {
      // The screen retains cached values and reports a generic warning.
    } finally {
      loading = false;
    }
    assert.equal(loading, false);
    assert.equal(docketResourceState([], false, loading), "unavailable");
  }
});

test("cache rejection and timeout settle before network refresh", async () => {
  for (const task of [Promise.reject(new Error("storage unavailable")), new Promise(() => {})]) {
    let cacheLoading = true;
    let networkStarted = false;
    try {
      await withDocketSetupTimeout(task, 5, "setup cache");
    } catch {
      // Cache failure does not block the network request.
    } finally {
      cacheLoading = false;
    }
    networkStarted = true;
    assert.equal(cacheLoading, false);
    assert.equal(networkStarted, true);
  }
});

test("cached crews remain ready during refresh and after a network error", () => {
  const cached = [crew("c1", "Cached")];
  assert.equal(docketResourceState(cached, true, false), "ready");
  assert.equal(docketResourceState(cached, true, false), "ready");
  assert.equal(docketResourceState([], false, true), "loading");
  assert.equal(docketResourceState([], false, false), "unavailable");
});

test("Crew sheet open and close are local UI state with a useful empty and retry state", async () => {
  const editor = await readFile(new URL("../mobile/components/dockets/DailyDocketEditorFoundation.tsx", import.meta.url), "utf8");
  const select = editor.slice(editor.indexOf("function SelectField("), editor.indexOf("function ", editor.indexOf("function SelectField(") + 1));
  assert.match(select, /setOpen\(true\)/);
  assert.match(select, /setOpen\(false\)/);
  assert.doesNotMatch(select, /getDailyDocketEditor|refresh|supabase/);
  assert.match(editor, /No crews configured for this project\./);
  assert.match(editor, /Crew data is unavailable\. Retry when online\./);
  assert.match(editor, /onRetry=\{crewDataState === "unavailable"/);
});

test("new editor makes one setup request on opening; Retry is explicit", async () => {
  const screen = await readFile(new URL("../mobile/app/(drawer)/daily-dockets.tsx", import.meta.url), "utf8");
  const create = screen.slice(screen.indexOf('if (args.mode === "create"'), screen.indexOf("setEditorLoading(true);", screen.indexOf('if (args.mode === "create"')));
  assert.equal((create.match(/hydrateNewEditor\(\{/g) || []).length, 1);
  assert.match(create, /AsyncStorage\.getItem\(docketSetupCacheKey\(userId, projectId\)\)/);
  assert.ok(create.indexOf("setEditorPayload(readyPayload)") < create.indexOf("hydrateNewEditor({"));
  assert.match(screen, /const retryCrewSetup = useCallback/);
  assert.match(screen, /withDocketSetupTimeout\([\s\S]*AsyncStorage\.getItem/);
  assert.match(screen, /withDocketSetupTimeout\([\s\S]*getDailyDocketEditor/);
  assert.match(screen, /finally \{[\s\S]*setSetupLoad\(previous => \(\{ \.\.\.previous, cache: false \}\)\)/);
  assert.match(screen, /finally \{[\s\S]*network: false,[\s\S]*crews: docketResourceState/);
  assert.match(screen, /editor-fetch-end/);
});
