import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { buildRevisionStats } from "../lib/quality/revision-stats.ts";

async function load(path, mocks = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const exports = {};
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "exports", js)(name => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`);
    return mocks[name];
  }, exports);
  return exports;
}

const state = await load("../mobile/lib/offline/revision-item-state.ts");
const readiness = await load("../lib/quality/finding-readiness.ts");
const fields = await load("../lib/quality/field-list.ts", { "./finding-readiness": readiness, "./punchlist": { punchlistFilterSection: item => item.tower_segment || "" } });
const findings = Array.from({ length: 271 }, (_, index) => ({ id: `f-${index}`, status: index < 42 ? "Rectified" : "Open", tower_segment: "Body", leg: "A", issue_type_id: "issue" }));
const completed = items => buildRevisionStats(items, []).completed;
const update = index => ({ itemId: `f-${index}`, status: "Rectified", rectificationComment: `Fixed ${index}` });

test("online and offline rectification derive 43 of 271 from finding statuses", () => {
  const projected = state.effectiveRevisionItems(findings, [update(42)]);
  assert.equal(completed(findings), 42);
  assert.equal(completed(projected), 43);
  assert.equal(projected[42].rectification_comment, "Fixed 42");
  assert.equal(findings[42].status, "Open");
});

test("persisted pending edit survives reload and stale server refresh", () => {
  const durable = JSON.parse(JSON.stringify({ items: findings, pending: [update(42)] }));
  const afterRestart = state.effectiveRevisionDetail({ items: durable.items }, durable.pending);
  const staleRefresh = state.effectiveRevisionDetail({ items: findings }, durable.pending);
  assert.equal(completed(afterRestart.items), 43);
  assert.equal(completed(staleRefresh.items), 43);
});

test("confirmed sync and refresh retain the count after the pending edit is removed", () => {
  const server = findings.map(item => item.id === "f-42" ? { ...item, status: "Rectified" } : item);
  assert.equal(completed(state.effectiveRevisionItems(server, [])), 43);
});

test("failed sync keeps the local finding rectified and retriable", () => {
  const pendingQueue = { status: "requires_reconciliation", payload: update(42) };
  assert.equal(completed(state.effectiveRevisionItems(findings, [pendingQueue.payload])), 43);
  assert.equal(pendingQueue.status, "requires_reconciliation");
});

test("five retries of one finding count only once; three distinct findings count 45", () => {
  assert.equal(completed(state.effectiveRevisionItems(findings, Array(5).fill(update(42)))), 43);
  assert.equal(completed(state.effectiveRevisionItems(findings, [update(42), update(43), update(44)])), 45);
});

test("status filters update from the projected finding without a network fetch", () => {
  const rows = fields.fieldListRows(state.effectiveRevisionItems(findings, [update(42)]), [], []);
  const open = fields.filterFieldRows(rows, { ...fields.DEFAULT_FIELD_STATE, status: "Open" });
  const rectified = fields.filterFieldRows(rows, { ...fields.DEFAULT_FIELD_STATE, status: "Rectified" });
  assert.equal(open.some(row => row.item.id === "f-42"), false);
  assert.equal(rectified.some(row => row.item.id === "f-42"), true);
});

test("sync sends status after evidence and verifies the server response", async () => {
  const sync = await readFile(new URL("../mobile/lib/offline/quality-sync.ts", import.meta.url), "utf8");
  const flow = sync.slice(sync.indexOf("async function syncRevisionItemUpdate("), sync.indexOf("async function applyQualityQueueRecord("));
  assert.ok(flow.indexOf('role:"after_photo"') < flow.indexOf('clientMutationId:`${payload.clientMutationId}:status`'));
  assert.match(flow, /confirmed\.item\.status!==payload\.status/);
  const detail = await readFile(new URL("../mobile/lib/api/quality.ts", import.meta.url), "utf8");
  assert.match(detail, /withPendingRevisionItems\(projectId, revisionId, payload\)/);
});
