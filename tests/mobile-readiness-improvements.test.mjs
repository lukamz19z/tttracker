import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = path => readFile(new URL(path, import.meta.url), "utf8");

test("durable queue ordering has an additive SQLite index", async () => {
  const db = await source("../mobile/lib/offline/db.ts");
  assert.match(db, /CREATE INDEX IF NOT EXISTS sync_queue_created_at_idx\s+ON sync_queue\(created_at, id\)/);
  assert.match(db, /SELECT \* FROM sync_queue ORDER BY created_at ASC/);
});

test("online Materials search shows project-cache matches while the server query is pending", async () => {
  const page = await source("../mobile/components/materials/MaterialLiveSearch.tsx");
  assert.match(page, /const showingSavedMatches = online && !currentPayload && localMatches\.length > 0/);
  assert.match(page, /const results = currentPayload\?\.results \?\? localMatches/);
  assert.match(page, /Showing saved results while checking the latest register\./);
});

test("launch timing checkpoints are opt-in and emitted once per stage", async () => {
  const trace = await source("../mobile/lib/perf-trace.ts");
  assert.match(trace, /export function logMobileStartupStage/);
  assert.match(trace, /if \(!mobilePerfEnabled\(\) \|\| startupStages\.has\(stage\)\) return/);
  assert.match(trace, /elapsedSinceJsStartMs/);
  const auth = await source("../mobile/contexts/AuthContext.tsx");
  const home = await source("../mobile/app/(drawer)/index.tsx");
  assert.match(auth, /logMobileStartupStage\("session-restored"/);
  assert.match(home, /logMobileStartupStage\("home-context-ready"/);
});
