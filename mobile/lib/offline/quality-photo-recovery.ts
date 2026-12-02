import { Directory, File, Paths } from "expo-file-system";

import { getCache, queueRows } from "./db";
import { qualityRecoveryPhotos, type RecoveryPhotoType } from "./quality-photo-recovery-inventory";
import type { RevisionWorkspace } from "./revision-workspaces";
import type { LocalQualityPhoto, QualityRevisionDetailPayload } from "@/types/quality";

type Candidate = { uri: string; name: string; size: number; modifiedAt: number | null; reason: string };
export type QualityRecoveryRow = {
  queueItemId: string;
  queueKind: string;
  queueStatus: string;
  projectId: string;
  revisionId: string;
  serverRevisionId: string | null;
  findingId: string;
  serverFindingId: string | null;
  fliNumber: string;
  photoId: string;
  photoType: RecoveryPhotoType;
  originalFilename: string;
  queuedUri: string;
  expectedPersistentPath: string;
  capturedAt: string;
  queuedAt: string;
  expectedBytes: number | null;
  knownServerRecordId: string | null;
  serverChecked: false;
  status: "RECOVERED LOCALLY" | "RECOVERABLE CANDIDATE FOUND" | "NOT FOUND YET";
  recoveryCopyUri: string | null;
  recoveryCopyVerified: boolean;
  candidates: Candidate[];
};

export type QualityRecoveryReport = {
  generatedAt: string;
  queuePhotoCount: number;
  queueItemCount: number;
  scannedFileCount: number;
  scanErrors: string[];
  note: string;
  rows: QualityRecoveryRow[];
};

function string(value: unknown) { return typeof value === "string" ? value.trim() : ""; }
function filename(uri: string) {
  const value = uri.split(/[?#]/, 1)[0].split("/").pop() || "";
  try { return decodeURIComponent(value); } catch { return value; }
}
function safe(value: string) { return value.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 72) || "photo"; }
function fileCandidate(uri: string, reason: string): Candidate | null {
  if (!uri) return null;
  try {
    const file = new File(uri);
    if (!file.exists || file.size < 1) return null;
    return { uri: file.uri, name: file.name, size: file.size, modifiedAt: file.modificationTime, reason };
  } catch { return null; }
}

function rebasedUris(uri: string): string[] {
  if (!uri) return [];
  const result = [uri];
  for (const [marker, root] of [["/Documents/", Paths.document.uri], ["/Library/Caches/", Paths.cache.uri]] as const) {
    const offset = uri.indexOf(marker);
    if (offset >= 0) result.push(`${root.replace(/\/$/, "")}/${uri.slice(offset + marker.length)}`);
  }
  const appRoot = Paths.document.uri.replace(/\/Documents\/?$/, "");
  const temporary = uri.indexOf("/tmp/");
  if (temporary >= 0) result.push(`${appRoot}/tmp/${uri.slice(temporary + 5)}`);
  return result;
}

async function scanDirectory(root: Directory, output: Candidate[], errors: string[]) {
  const pending = [root];
  const visited = new Set<string>();
  while (pending.length) {
    const directory = pending.pop()!;
    if (visited.has(directory.uri)) continue;
    visited.add(directory.uri);
    try {
      if (!directory.exists) continue;
      for (const entry of directory.list()) {
        if (entry instanceof Directory) pending.push(entry);
        else if (entry instanceof File && entry.exists && entry.size > 0) {
          output.push({ uri: entry.uri, name: entry.name, size: entry.size, modifiedAt: entry.modificationTime, reason: "storage scan" });
        }
      }
    } catch (error) {
      errors.push(`${directory.uri}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function scoreCandidate(candidate: Candidate, row: QualityRecoveryRow) {
  const path = candidate.uri.toLowerCase();
  const name = candidate.name.toLowerCase();
  let score = 0;
  if (candidate.uri === row.queuedUri) score += 100;
  if (row.queuedUri && filename(row.queuedUri).toLowerCase() === name) score += 80;
  if (row.photoId && path.includes(row.photoId.toLowerCase())) score += 80;
  if (row.originalFilename && row.originalFilename.toLowerCase() === name) score += 60;
  if (row.findingId && path.includes(row.findingId.toLowerCase())) score += 15;
  if (row.revisionId && path.includes(row.revisionId.toLowerCase())) score += 10;
  if (row.fliNumber && path.includes(row.fliNumber.toLowerCase())) score += 8;
  if (row.expectedBytes && candidate.size === row.expectedBytes) score += 20;
  const captured = Date.parse(row.capturedAt || row.queuedAt);
  if (candidate.modifiedAt && Number.isFinite(captured) && Math.abs(candidate.modifiedAt - captured) < 86_400_000) score += 8;
  return score;
}

function verifiedRecoveryCopy(sourceUri: string, queueId: string, photoId: string) {
  const source = new File(sourceUri);
  const recovery = new Directory(Paths.document, "quality-photo-recovery");
  recovery.create({ idempotent: true, intermediates: true });
  const stem = `${safe(queueId)}-${safe(photoId)}-${safe(source.name)}`;
  let destination = new File(recovery, stem);
  if (destination.exists && (destination.size !== source.size || source.md5 !== destination.md5)) {
    destination = new File(recovery, `${Date.now()}-${stem}`);
  }
  if (!destination.exists) source.copy(destination);
  const sourceHash = source.md5;
  const destinationHash = destination.md5;
  let bytesMatch = false;
  if (destination.exists && destination.size === source.size) {
    if (sourceHash && destinationHash) bytesMatch = sourceHash === destinationHash;
    else {
      const original = source.bytesSync();
      const copy = destination.bytesSync();
      bytesMatch = original.length === copy.length && original.every((byte, index) => byte === copy[index]);
    }
  }
  const verified = destination.exists && destination.size === source.size && bytesMatch;
  return { uri: destination.uri, verified };
}

/** Manual rescue scan. Reads queue/cache; writes only verified copies and a report under Documents. */
export async function createQualityPhotoRecoveryReport(): Promise<{ report: QualityRecoveryReport; reportUri: string }> {
  const queued = qualityRecoveryPhotos(await queueRows());
  const scanErrors: string[] = [];
  const files: Candidate[] = [];
  const appRoot = Paths.document.uri.replace(/\/Documents\/?$/, "");
  await scanDirectory(new Directory(appRoot), files, scanErrors);
  await scanDirectory(new Directory(Paths.document), files, scanErrors);
  await scanDirectory(new Directory(Paths.cache), files, scanErrors);
  const uniqueFiles = [...new Map(files.map(file => [file.uri, file])).values()];
  const readCache = async <T,>(key: string) => {
    try { return await getCache<T>(key); }
    catch (error) {
      scanErrors.push(`Cache lookup ${key} failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };
  const rows: QualityRecoveryRow[] = [];
  for (const entry of queued) {
    const { queue, context, photo, type } = entry;
    const projectId = string(context.projectId);
    const revisionId = string(context.revisionId);
    const findingId = string(context.itemId || context.defectId || context.clientMutationId);
    const workspaces = projectId ? await readCache<RevisionWorkspace[]>(`quality:revision-workspaces:${projectId}`) : null;
    const workspace = workspaces?.value.find(value => value.routeKey === revisionId || value.serverRevisionId === revisionId || value.legacyRouteKeys?.includes(revisionId));
    const mappedFinding = workspace?.serverItems?.[findingId];
    const serverRevisionId = workspace?.serverRevisionId || null;
    const cachedRevision = projectId && revisionId
      ? await readCache<QualityRevisionDetailPayload>(`quality:revision:${projectId}:${revisionId}`)
      : null;
    const cachedFinding = cachedRevision?.value.items.find(item => item.id === findingId || item.mobile_client_mutation_id === findingId || item.id === mappedFinding?.id)
      || workspace?.cachedDetail?.items.find(item => item.id === findingId || item.mobile_client_mutation_id === findingId || item.id === mappedFinding?.id);
    const queuedUri = string(photo.originalUri || photo.localUri || photo.uri);
    const originalFilename = string(photo.name) || filename(queuedUri);
    const row: QualityRecoveryRow = {
      queueItemId: queue.id, queueKind: queue.kind, queueStatus: queue.status,
      projectId, revisionId, serverRevisionId, findingId, serverFindingId: mappedFinding?.id || cachedFinding?.id || null,
      fliNumber: string(context.fliNumber || context.fli_number || cachedFinding?.fli_number || mappedFinding?.fli_number),
      photoId: photo.id, photoType: type, originalFilename, queuedUri,
      expectedPersistentPath: queuedUri.includes("/tttracker-offline/")
        ? `Documents/tttracker-offline/${queuedUri.split("/tttracker-offline/").pop()}`
        : `Documents/tttracker-offline/(unknown filename; photo ${photo.id})`,
      capturedAt: string(photo.capturedAt), queuedAt: queue.createdAt,
      expectedBytes: typeof (photo as LocalQualityPhoto & { fileSize?: unknown }).fileSize === "number"
        ? (photo as LocalQualityPhoto & { fileSize: number }).fileSize
        : typeof context.fileSize === "number" ? context.fileSize : null,
      knownServerRecordId: null, serverChecked: false,
      status: "NOT FOUND YET", recoveryCopyUri: null, recoveryCopyVerified: false, candidates: [],
    };
    const [server, receipt, pendingUri, offlineUri, annotation, conversion] = await Promise.all([
      readCache<{ id?: string }>(`quality:photo-server:${photo.id}`),
      readCache<{ id?: string }>(`quality:evidence-receipt:${projectId}:${findingId}:${type === "After" ? "after_photo" : type === "Before" ? "before_photo" : "defect_photo"}:${photo.id}`),
      readCache<string>(`quality:pending-photo-uri:${projectId}:${photo.id}`),
      readCache<string>(`quality:offline-photo:${projectId}:${photo.id}`),
      readCache<LocalQualityPhoto>(`quality:photo-annotation:${photo.id}`),
      readCache<string>(`quality:pending-photo-conversion:${projectId}:${photo.id}`),
    ]);
    row.knownServerRecordId = server?.value.id || receipt?.value.id || null;
    const directUris = [queuedUri, photo.uri, photo.localUri, photo.uploadUri, photo.annotatedUri, pendingUri?.value, offlineUri?.value, annotation?.value.originalUri, annotation?.value.uri, conversion?.value]
      .filter((uri): uri is string => Boolean(uri)).flatMap(rebasedUris);
    const direct = [...new Set(directUris)].map(uri => fileCandidate(uri, "saved URI or rebased sandbox URI")).filter((value): value is Candidate => Boolean(value));
    const ranked = [...new Map([...direct, ...uniqueFiles].map(file => [file.uri, file])).values()]
      .map(file => ({ file, score: scoreCandidate(file, row) }))
      .filter(value => value.score >= 15 || direct.some(file => file.uri === value.file.uri))
      .sort((a, b) => b.score - a.score);
    row.candidates = ranked.slice(0, 12).map(value => ({ ...value.file, reason: direct.some(file => file.uri === value.file.uri) ? "saved URI exists" : `storage match score ${value.score}` }));
    const best = ranked[0];
    const strong = best && (direct.some(file => file.uri === best.file.uri) ||
      (best.file.uri.toLowerCase().includes(photo.id.toLowerCase()) && best.score >= 80 && (!ranked[1] || ranked[1].score < best.score)) ||
      (best.file.uri.includes("/tttracker-offline/") && best.score >= 88 && (!ranked[1] || ranked[1].score < best.score)));
    if (strong) {
      try {
        const copy = verifiedRecoveryCopy(best.file.uri, queue.id, photo.id);
        row.recoveryCopyUri = copy.uri;
        row.recoveryCopyVerified = copy.verified;
        if (copy.verified) row.status = "RECOVERED LOCALLY";
        else scanErrors.push(`Recovery copy verification failed for ${queue.id}/${photo.id}`);
      } catch (error) { scanErrors.push(`Recovery copy failed for ${queue.id}/${photo.id}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (row.status !== "RECOVERED LOCALLY" && row.candidates.length) row.status = "RECOVERABLE CANDIDATE FOUND";
    rows.push(row);
  }
  const report: QualityRecoveryReport = {
    generatedAt: new Date().toISOString(), queuePhotoCount: rows.length,
    queueItemCount: new Set(rows.map(row => row.queueItemId)).size,
    scannedFileCount: uniqueFiles.length, scanErrors,
    note: "Queue rows were not changed. Server matches have not been confirmed. Recovery copies are preserved in Documents/quality-photo-recovery.", rows,
  };
  const directory = new Directory(Paths.document, "quality-photo-recovery");
  directory.create({ idempotent: true, intermediates: true });
  const reportFile = new File(directory, `recovery-report-${Date.now()}.json`);
  reportFile.write(JSON.stringify(report, null, 2));
  return { report, reportUri: reportFile.uri };
}
