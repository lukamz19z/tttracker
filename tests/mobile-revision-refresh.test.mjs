import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = path => readFile(new URL(path, import.meta.url), "utf8");
const exports = {};
const js = ts.transpileModule(await source("../mobile/lib/api/revision-freshness.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
new Function("exports", js)(exports);
const { REVISION_STALE_MS, revisionNeedsRefresh, createRevisionRefreshGate } = exports;

test("fresh cached revision avoids fetch; stale or absent cache allows background refresh", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(REVISION_STALE_MS, 120_000);
  assert.equal(revisionNeedsRefresh(new Date(now - 30_000).toISOString(), now), false);
  assert.equal(revisionNeedsRefresh(new Date(now - REVISION_STALE_MS).toISOString(), now), true);
  assert.equal(revisionNeedsRefresh(null, now), true);
});

test("duplicate focus and concurrent finding opens share one revision request", async () => {
  const gate = createRevisionRefreshGate();
  let calls = 0;
  let finish;
  const fetch = () => { calls++; return new Promise(resolve => { finish = resolve; }); };
  const first = gate.run("project:revision", fetch);
  const second = gate.run("project:revision", fetch);
  assert.equal(first.inFlight, false);
  assert.equal(second.inFlight, true);
  assert.equal(first.promise, second.promise);
  assert.equal(calls, 1);
  finish({ revision: "updated" });
  assert.deepEqual(await second.promise, { revision: "updated" });
  await Promise.resolve();
  const third = gate.run("project:revision", async () => { calls++; return { revision: "later" }; });
  assert.equal(third.inFlight, false);
  assert.equal(calls, 2);
  await third.promise;
});

test("failed background refresh leaves cached data usable and permits retry", async () => {
  const gate = createRevisionRefreshGate();
  const cached = { items: [{ id: "f1", status: "Rectified" }] };
  await assert.rejects(gate.run("revision", async () => { throw new Error("offline"); }).promise, /offline/);
  const next = gate.run("revision", async () => cached);
  assert.equal(next.inFlight, false);
  assert.equal(await next.promise, cached);
});

test("finding save and photo close have no full revision fetch trigger", async () => {
  const finding = await source("../mobile/app/revisions/[revisionId]/[itemId].tsx");
  const revision = await source("../mobile/app/revisions/[revisionId].tsx");
  const save = finding.slice(finding.indexOf("async function rectify("), finding.indexOf("return (", finding.indexOf("async function rectify(")));
  assert.doesNotMatch(save, /refreshQualityRevisionDetail\(/);
  assert.match(save, /enqueueRevisionItemUpdate/);
  assert.match(save, /syncNow\(\{ manual: false \}\)/);
  assert.match(revision, /onClose=\{\(\)=>\{if\(__DEV__\)console\.debug\("\[REVISION VIEWER\]"/);
  assert.doesNotMatch(revision, /onClose=\{\(\)=>.*reloadDetail/);
});

test("focus after initial open reads local data; explicit pull forces full fetch", async () => {
  const revision = await source("../mobile/app/revisions/[revisionId].tsx");
  assert.match(revision, /firstOpen \? \{\} : \{localOnly:true\}/);
  assert.match(revision, /onRefresh=\{async\(\)=>\{if\(online\)await reloadDetail\(\{force:true\}\)/);
  assert.match(revision, /if \(hadCache\) setDetailError\("Couldn't refresh\. Showing saved data\."\)/);
  assert.match(revision, /listPositionKey=\{fieldStateKey/);
  assert.match(revision, /listScopeKey=\{`\$\{projectId\}:\$\{routeRevisionId\}`\}/);
});

test("sync reconciles one finding and evidence without a whole revision fetch", async () => {
  const sync = await source("../mobile/lib/offline/quality-sync.ts");
  const flow = sync.slice(sync.indexOf("async function syncQualityRecord("));
  assert.match(flow, /reconcileQualityRevisionItem\(payload\.projectId, revisionId, itemId\)/);
  assert.match(flow, /\["quality_revision_create", "quality_revision_finalise"\]/);
  const api = await source("../mobile/lib/api/quality.ts");
  assert.match(api, /revisionRefreshGate\.run\(key/);
  assert.match(api, /items: cached\.value\.items\.some/);
});
