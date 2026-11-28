import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const read = path => readFile(new URL(path, import.meta.url), "utf8");

test("Today actions are permission gated and include sync and project-scoped recent towers", async () => {
  const home = await read("../mobile/app/(drawer)/index.tsx");
  assert.match(home, /can\("mobile\.daily_dockets"\)/);
  assert.match(home, /can\("mobile\.materials"\)/);
  assert.match(home, /can\("mobile\.revisions"\)/);
  assert.match(home, /canUseDockets \? <QuickAction/);
  assert.match(home, /router\.push\("\/\(drawer\)\/sync-centre"/);
  assert.match(home, /readRecentTowers\(profile\?\.userId/);
  const recent = await read("../mobile/lib/recent-towers.ts");
  assert.match(recent, /tttracker:recent-towers:v1:\$\{userId\}:\$\{projectId\}/);
  assert.match(recent, /\.slice\(0, 5\)/);
});

test("Sync Centre retries selected failures without clearing queue records", async () => {
  const screen = await read("../mobile/app/(drawer)/sync-centre.tsx");
  assert.match(screen, /retryQueueRecords\(failed\.map\(row => row\.id\)\)/);
  assert.match(screen, /retryQueueRecords\(\[id\]\)/);
  assert.doesNotMatch(screen, /removeQueueRecord|DELETE FROM sync_queue|clear.*queue/i);
  assert.match(screen, /Waiting for connection/);
  assert.match(screen, /Needs attention/);
  assert.match(screen, /MATERIALS/);
});

test("offline preparation refreshes only supported project caches and reports per-revision Quality coverage", async () => {
  const screen = await read("../mobile/app/(drawer)/offline-preparation.tsx");
  assert.match(screen, /getTowerProgress\(projectId\)/);
  assert.match(screen, /refreshMaterials\(projectId\)/);
  assert.match(screen, /offlineQualityStorage\(projectId\)/);
  assert.match(screen, /Quality packs are prepared from each revision/);
  assert.match(screen, /Daily Docket submission, Deliveries, Fleet and Assets are not marked ready/);
  assert.match(screen, /Promise\.allSettled/);
});

test("notification badge and Home use one exact-count cached summary source", async () => {
  const summary = await read("../mobile/lib/notification-summary.ts");
  const home = await read("../mobile/app/(drawer)/index.tsx");
  const layout = await read("../mobile/app/(drawer)/_layout.tsx");
  assert.match(summary, /count: "exact"/);
  assert.match(summary, /const requests = new Map/);
  assert.match(summary, /STALE_MS = 120_000/);
  assert.match(home, /getMobileNotificationSummary\(session\.user\.id, force\)/);
  assert.match(layout, /getMobileNotificationSummary\(userId\)/);
});

test("Daily Docket drafts persist in project/user-scoped SQLite cache and offline save stays a draft", async () => {
  const store = await read("../mobile/lib/dockets/local-draft-store.ts");
  const docket = await read("../mobile/app/(drawer)/daily-dockets.tsx");
  assert.match(store, /daily-docket:local-drafts:v1:\$\{userId\}:\$\{projectId\}/);
  assert.match(store, /setCache\(key\(userId, projectId\)/);
  assert.match(store, /removeLocalDailyDocketDraft/);
  assert.match(docket, /if \(!effectiveOnline\)/);
  assert.match(docket, /Draft saved on this device/);
  assert.match(docket, /has not been submitted/);
  assert.match(docket, /continueLocalDraft/);
  assert.match(docket, /calculateLabourTotals/);
});
