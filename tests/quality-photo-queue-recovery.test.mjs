import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  inferQualityImageMimeType,
  normalizeLegacyQualityPhoto,
  normalizeLegacyQualityQueueRecord,
} from "../mobile/lib/offline/quality-photo-queue-normalizer.ts";
import { processQueueItemIndependently } from "../mobile/lib/offline/queue-item-processing.ts";
import { automaticRetryDue, classifySyncError } from "../mobile/lib/offline/sync-errors.ts";

const root = new URL("../", import.meta.url);
const source = async path => readFile(new URL(path, root), "utf8");

test("legacy pending photo fields normalize without dropping the source URI", () => {
  const photo = normalizeLegacyQualityPhoto({ fileUri: "file:///app/tttracker-offline/before-1.jpg", filename: "before-1.jpg", captured_at: "2026-11-27T03:00:00Z" });
  assert.equal(photo.uri, "file:///app/tttracker-offline/before-1.jpg");
  assert.equal(photo.originalUri, photo.uri);
  assert.equal(photo.name, "before-1.jpg");
  assert.equal(photo.mimeType, "image/jpeg");
  assert.equal(photo.capturedAt, "2026-11-27T03:00:00Z");
  assert.match(photo.id, /^legacy-quality-photo-/);
  assert.equal(normalizeLegacyQualityPhoto({ fileUri: photo.uri, filename: photo.name }).id, photo.id);
});

test("iOS file URI and Android content URI are preserved by queue normalization", () => {
  const ios = normalizeLegacyQualityPhoto({ localUri: "file:///var/mobile/Containers/Data/Application/a/Documents/q/photo.jpeg", mime_type: "image/jpg" });
  const android = normalizeLegacyQualityPhoto({ file_uri: "content://media/external/images/media/42", filename: "evidence.jpg" });
  assert.equal(ios.uri, "file:///var/mobile/Containers/Data/Application/a/Documents/q/photo.jpeg");
  assert.equal(ios.mimeType, "image/jpeg");
  assert.equal(android.uri, "content://media/external/images/media/42");
  assert.equal(android.mimeType, "image/jpeg");
});

test("revision evidence queue aliases and photo roles are migrated in place", () => {
  const record = normalizeLegacyQualityQueueRecord({
    id: "mutation-1", kind: "quality_revision_evidence_upload", payload: {
      project_id: "project-1", tower_id: "tower-1", revision_id: "rev-1", revision_item_id: "item-1",
      file_role: "after_photo", evidence: [{ fileUri: "file:///saved/after.jpg", file_name: "after.jpg" }],
    }, status: "failed", attempts: 1, lastError: "invalid", createdAt: "2026-11-27T00:00:00Z", updatedAt: "2026-11-27T00:00:00Z",
  });
  const payload = record.payload;
  assert.equal(payload.projectId, "project-1");
  assert.equal(payload.towerId, "tower-1");
  assert.equal(payload.revisionId, "rev-1");
  assert.equal(payload.itemId, "item-1");
  assert.equal(payload.role, "after_photo");
  assert.equal(payload.photos[0].uri, "file:///saved/after.jpg");
});

test("missing JPEG MIME is inferred; HEIC remains identified for conversion", () => {
  assert.equal(inferQualityImageMimeType(null, "photo.jpeg"), "image/jpeg");
  assert.equal(inferQualityImageMimeType("image/jpg", "photo.jpg"), "image/jpeg");
  assert.equal(inferQualityImageMimeType(null, "photo.heic"), "image/heic");
});

test("a corrupt item among 18 cannot stop the other 17 queue items", async () => {
  let synced = 0;
  const failures = [];
  for (let index = 0; index < 18; index++) {
    await processQueueItemIndependently(async () => {
      if (index === 7) throw new Error("unrecoverable local photo");
      synced++;
    }, async error => failures.push(error.message));
  }
  assert.equal(synced, 17);
  assert.deepEqual(failures, ["unrecoverable local photo"]);
});

test("network upload interruptions remain retryable and queued", () => {
  assert.equal(classifySyncError(Object.assign(new Error("Upload failed"), { status: 503 })), "retryable_failure");
  assert.equal(automaticRetryDue({ status: "retryable_failure", attempts: 1, updatedAt: "2020-01-01T00:00:00Z", lastError: "offline" }), true);
});

test("duplicate upload retry uses server mutation identity before creating evidence", async () => {
  const route = await source("app/api/quality/files/upload-session/route.ts");
  assert.match(route, /mobile_client_mutation_id/);
  assert.match(route, /if\(existing\.data\) return NextResponse\.json\(\{file:existing\.data\}\)/);
  const queue = await source("mobile/lib/offline/quality-sync.ts");
  assert.match(queue, /quality:evidence-receipt:/);
  assert.match(queue, /photo\.id/);
});

test("HEIC queue conversion keeps original file and caches a reusable JPEG derivative", async () => {
  const sync = await source("mobile/lib/offline/quality-sync.ts");
  assert.match(sync, /requireOptionalNativeModule<NativeImageManipulator>\("ExpoImageManipulator"\)/);
  assert.match(sync, /saveAsync\(\{compress:0\.92,format:"jpeg"\}\)/);
  assert.match(sync, /quality:pending-photo-conversion:/);
  assert.match(sync, /uri:source,originalUri:source,localUri:source,uploadUri/);
  assert.match(sync, /This queued HEIC photo needs the Quality image repair update/);
});

test("empty live revision refresh retains the matching cache when queued quality work remains", async () => {
  const api = await source("mobile/lib/api/quality.ts");
  assert.match(api, /payload\.rows\.length===0/);
  assert.match(api, /hasPendingProjectQuality/);
  assert.match(api, /return cached!\.value/);
  const screen = await source("mobile/app/revisions/index.tsx");
  assert.match(screen, /cachedQualityRevisionList/);
});

