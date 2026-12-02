import type { LocalQualityPhoto } from "@/types/quality";
import type { QueueRecord } from "./db";
import { normalizeLegacyQualityPhoto, normalizeLegacyQualityQueueRecord } from "./quality-photo-queue-normalizer";

export type Raw = Record<string, unknown>;
export type RecoveryPhotoType = "Before" | "After" | "Issue";

function object(value: unknown): Raw {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Raw : {};
}
function string(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
function photoRole(field: string, role: string): RecoveryPhotoType {
  if (field === "beforePhotos" || role === "before_photo") return "Before";
  if (field === "afterPhotos" || role === "after_photo") return "After";
  return "Issue";
}

/** Pure inspection of queue payloads; never writes normalized records back. */
export function qualityRecoveryPhotos(rows: QueueRecord[]) {
  const found: { queue: QueueRecord; context: Raw; photo: LocalQualityPhoto; type: RecoveryPhotoType }[] = [];
  const seen = new Set<string>();
  for (const original of rows.filter(row => row.kind.startsWith("quality_") && row.kind !== "quality_evidence_delete")) {
    const queue = normalizeLegacyQualityQueueRecord(original);
    const payload = object(queue.payload);
    const contexts = [payload, ...((Array.isArray(payload.findings) ? payload.findings : []).map(object)), object(payload.firstFinding)].filter(row => Object.keys(row).length);
    for (const context of contexts) {
      for (const field of ["photos", "beforePhotos", "afterPhotos"] as const) {
        const raw = context[field];
        const photos = Array.isArray(raw) ? raw : raw ? [raw] : [];
        for (const value of photos) {
          const photo = normalizeLegacyQualityPhoto(value);
          const type = photoRole(field, string(context.role || payload.role));
          const key = `${queue.id}:${string(context.clientMutationId || context.itemId)}:${type}:${photo.id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          found.push({ queue, context: { ...payload, ...context }, photo, type });
        }
      }
    }
  }
  return found;
}
