import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const inventoryUrl = new URL("../mobile/lib/offline/quality-photo-recovery-inventory.ts", import.meta.url);
const inventorySource = await readFile(inventoryUrl, "utf8");
const javascript = ts.transpileModule(inventorySource, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  .replace("./quality-photo-queue-normalizer", new URL("../mobile/lib/offline/quality-photo-queue-normalizer.ts", import.meta.url).href);
const { qualityRecoveryPhotos } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);

const queue = (id, kind, payload) => ({ id, kind, payload, status: "failed", attempts: 1, lastError: "missing URI", createdAt: "2026-12-01T01:00:00Z", updatedAt: "2026-12-01T01:00:00Z" });

test("inventory finds nested before, after, and issue photos without changing queue payloads", () => {
  const revision = queue("q1", "quality_revision_create", {
    projectId: "p1", revisionId: "r1", findings: [{ clientMutationId: "f1", fliNumber: "FLI-42", beforePhotos: [{ id: "b1", uri: "file:///old/Documents/tttracker-offline/revision-before.jpg", name: "before.jpg" }], afterPhotos: [{ id: "a1", uri: "file:///old/tmp/after.jpg" }] }],
  });
  const defect = queue("q2", "quality_defect_create", { projectId: "p1", defectId: "d1", role: "defect_photo", photos: [{ id: "i1", uri: "file:///old/tmp/issue.jpg" }] });
  const before = JSON.stringify([revision, defect]);
  const photos = qualityRecoveryPhotos([revision, defect, queue("delete", "quality_evidence_delete", { photo: { uri: "x" } })]);
  assert.deepEqual(photos.map(row => row.type), ["Before", "After", "Issue"]);
  assert.equal(photos[0].context.fliNumber, "FLI-42");
  assert.equal(photos[0].context.clientMutationId, "f1");
  assert.equal(photos[2].context.defectId, "d1");
  assert.equal(JSON.stringify([revision, defect]), before);
});

test("firstFinding compatibility does not duplicate a finding photo", () => {
  const finding = { clientMutationId: "f1", beforePhotos: [{ id: "b1", uri: "file:///before.jpg" }] };
  const photos = qualityRecoveryPhotos([queue("q1", "quality_revision_create", { findings: [finding], firstFinding: finding })]);
  assert.equal(photos.length, 1);
});

test("recovery scanner contains no queue mutations or source deletion", async () => {
  const source = await readFile(new URL("../mobile/lib/offline/quality-photo-recovery.ts", import.meta.url), "utf8");
  assert.match(source, /queueRows\(\)/);
  assert.match(source, /quality-photo-recovery/);
  assert.match(source, /source\.copy\(destination\)/);
  assert.doesNotMatch(source, /replaceQueuePayload|removeQueueRecord|updateQueueStatus|retryQueueRecords|\.delete\(\)/);
});

test("diagnostic OTA holds sync before any queue preparation or retry", async () => {
  const sync = await readFile(new URL("../mobile/contexts/SyncContext.tsx", import.meta.url), "utf8");
  const status = await readFile(new URL("../mobile/components/sync/SyncStatus.tsx", import.meta.url), "utf8");
  const run = sync.slice(sync.indexOf("const runSync ="), sync.indexOf("const syncNow ="));
  assert.ok(run.indexOf("if (QUALITY_RECOVERY_DIAGNOSTIC_HOLD)") < run.indexOf("await prepareRevisionQueue()"));
  assert.match(run, /if \(QUALITY_RECOVERY_DIAGNOSTIC_HOLD\) \{[\s\S]*applyQueueState\(await queueRows\(\)\);[\s\S]*return;/);
  assert.match(sync, /if \(!QUALITY_RECOVERY_DIAGNOSTIC_HOLD\) await prepareRevisionQueue\(\)/);
  assert.match(status, /if \(QUALITY_RECOVERY_DIAGNOSTIC_HOLD\) return;/);
});
