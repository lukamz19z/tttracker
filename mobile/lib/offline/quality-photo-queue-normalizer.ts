import type { LocalQualityPhoto } from "@/types/quality";
import type { QueueRecord } from "./db";

type Row = Record<string, unknown>;

const object = (value: unknown): Row =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};

function firstString(row: Row, names: string[]) {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function hash(value: string) {
  let result = 2166136261;
  for (let index = 0; index < value.length; index++) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return (result >>> 0).toString(36);
}

function extensionFrom(value: string) {
  const clean = value.split(/[?#]/, 1)[0] || "";
  return clean.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() || "";
}

export function inferQualityImageMimeType(mimeType: unknown, filenameOrUri: string) {
  const normalized = typeof mimeType === "string" ? mimeType.trim().toLowerCase().split(";", 1)[0] : "";
  if (["image/jpeg", "image/png"].includes(normalized)) return normalized;
  if (["image/jpg", "image/pjpeg", "image/x-jpeg"].includes(normalized)) return "image/jpeg";
  const extension = extensionFrom(filenameOrUri);
  if (["jpg", "jpeg", "jpe"].includes(extension)) return "image/jpeg";
  if (extension === "png") return "image/png";
  if (["heic", "heif"].includes(extension) || ["image/heic", "image/heif"].includes(normalized)) return "image/heic";
  return normalized;
}

export function normalizeLegacyQualityPhoto(value: unknown): LocalQualityPhoto & { localUri: string } {
  const row = typeof value === "string" ? { uri: value } : object(value);
  const uri = firstString(row, [
    "originalUri", "original_uri", "localUri", "local_uri", "fileUri", "file_uri",
    "uri", "localPath", "local_path", "filePath", "file_path", "path",
  ]);
  const filename = firstString(row, ["name", "filename", "fileName", "file_name", "originalName", "original_name"])
    || uri.split(/[?#]/, 1)[0]?.split(/[\\/]/).pop()
    || "quality-evidence.jpg";
  const mimeType = inferQualityImageMimeType(
    row.mimeType ?? row.mime_type ?? row.contentType ?? row.content_type ?? row.type,
    filename || uri,
  );
  const capturedAt = firstString(row, ["capturedAt", "captured_at", "captureTime", "capture_time", "takenAt", "taken_at"]);
  const rawId = firstString(row, ["id", "photoId", "photo_id", "clientMutationId", "client_mutation_id", "mutationId", "mutation_id"]);
  // A legacy payload may gain inferred metadata on the first retry. Prefer its
  // stable local path so normalization cannot change the id between attempts.
  const stableKey = uri || [filename, capturedAt, mimeType].join("|");
  const id = rawId || `legacy-quality-photo-${hash(stableKey || JSON.stringify(row))}`;
  const watermarkPosition = firstString(row, ["watermarkPosition", "watermark_position"]);
  const watermarkContext = object(row.watermarkContext ?? row.watermark_context);

  return {
    ...row,
    id,
    uri,
    originalUri: firstString(row, ["originalUri", "original_uri"]) || uri,
    localUri: uri,
    name: filename,
    mimeType,
    capturedAt,
    annotatedUri: firstString(row, ["annotatedUri", "annotated_uri"]) || undefined,
    watermarkContext: Object.keys(watermarkContext).length ? watermarkContext : undefined,
    watermarkPosition: ["top-left", "top-right", "bottom-left", "bottom-right"].includes(watermarkPosition)
      ? watermarkPosition as LocalQualityPhoto["watermarkPosition"]
      : undefined,
  } as LocalQualityPhoto & { localUri: string };
}

function photoList(value: unknown) {
  if (Array.isArray(value)) return value;
  return value && typeof value === "object" ? [value] : [];
}

function normalizeRole(value: string) {
  const normalized=value.trim().toLowerCase().replace(/[ -]/g,"_");
  if(["before","before_photo","original","reference","issue"].includes(normalized))return "before_photo";
  if(["after","after_photo","rectification","rectification_photo"].includes(normalized))return "after_photo";
  if(["defect","defect_photo","issue_photo"].includes(normalized))return "defect_photo";
  return normalized;
}

function normalizePhotoFields(row: Row, role?: "before_photo" | "after_photo" | "defect_photo") {
  const aliases: [string, string[]][] = [
    ["photos", ["photos", "evidencePhotos", "evidence_photos", "evidence", "files"]],
    ["beforePhotos", ["beforePhotos", "before_photos", "beforeEvidence", "before_evidence"]],
    ["afterPhotos", ["afterPhotos", "after_photos", "afterEvidence", "after_evidence"]],
  ];
  const result = { ...row };
  for (const [target, names] of aliases) {
    const source = names.find(name => row[name] !== undefined);
    if (!source) continue;
    result[target] = photoList(row[source]).map(normalizeLegacyQualityPhoto);
  }
  if (role && !result.photos && row.photo !== undefined) {
    result.photos = photoList(row.photo).map(normalizeLegacyQualityPhoto);
  }
  return result;
}

export function normalizeLegacyQualityQueueRecord(record: QueueRecord): QueueRecord {
  const raw = object(record.payload);
  const normalized: Row = { ...raw };
  const aliases: [string, string[]][] = [
    ["projectId", ["projectId", "project_id"]],
    ["towerId", ["towerId", "tower_id"]],
    ["revisionId", ["revisionId", "revision_id", "rectificationId", "rectification_id"]],
    ["itemId", ["itemId", "item_id", "revisionItemId", "revision_item_id", "qualityRecordId", "quality_record_id"]],
    ["defectId", ["defectId", "defect_id"]],
    ["clientMutationId", ["clientMutationId", "client_mutation_id", "mutationId", "mutation_id"]],
  ];
  for (const [target, names] of aliases) {
    if (firstString(normalized, [target])) continue;
    const alias = firstString(raw, names);
    if (alias) normalized[target] = alias;
  }

  const role = normalizeRole(firstString(raw, ["role", "fileRole", "file_role", "photoType", "photo_type", "evidenceType", "evidence_type", "type"]));
  if (!normalized.role && ["before_photo", "after_photo", "defect_photo"].includes(role)) normalized.role = role;

  let payload = normalizePhotoFields(normalized, role === "before_photo" || role === "after_photo" || role === "defect_photo" ? role : undefined);
  if (Array.isArray(raw.findings)) {
    payload.findings = raw.findings.map(value => normalizePhotoFields(object(value)));
  }
  if (raw.firstFinding && typeof raw.firstFinding === "object") payload.firstFinding = normalizePhotoFields(object(raw.firstFinding));
  if (record.kind === "quality_revision_evidence_upload" && !payload.role && ["before_photo", "after_photo"].includes(role)) payload.role = role;
  return { ...record, payload };
}

