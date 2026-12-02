import { withoutDeletedPhotos } from "@/lib/offline/quality-photo-tombstones";
import { fetch as binaryFetch } from "expo/fetch";
import { Image as NativeImage } from "react-native";
import { manuallyOffline } from "@/lib/offline/connectivity";
import { getOfflineDirectoryUri, offlineFileExists, persistOfflineFile, removeOfflineFile } from "@/lib/offline/files";
import { listRevisionWorkspaces, reconcileRevisionDetail } from "@/lib/offline/revision-workspaces";
import { effectiveRevisionDetail, type PendingItemState } from "@/lib/offline/revision-item-state";
import { createRevisionRefreshGate, revisionNeedsRefresh } from "./revision-freshness";
import { filterDeletedRevisions, revisionDeletion } from "@/lib/offline/revision-deletions";
import { canonicalCaptureTime } from "../../../lib/quality/date-time";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

import { ApiRequestError, apiFetch, apiJson } from "@/lib/api/client";
import { logMobilePerf } from "@/lib/perf-trace";
import { getCache, setCache, queueRows } from "@/lib/offline/db";
import type {
  DefectAssignee,
  DefectStatus,
  QualityDefect,
  QualityDefectDetailPayload,
  QualityDefectListRow,
  QualityListPage,
  QualityFile,
  QualityPayload,
  QualityRevision,
  QualityRevisionDetailPayload,
  QualityRevisionItem,
  QualityRevisionListRow,
  RevisionItemStatus,
  RevisionStatus,
} from "@/types/quality";

const QUALITY_CACHE_VERSION = 2;

export const qualityCacheKey = (projectId: string) =>
  `quality:v${QUALITY_CACHE_VERSION}:${projectId}`;

const legacyQualityCacheKey = (projectId: string) =>
  `quality:${projectId}`;

function slimPayload(value: QualityPayload): QualityPayload {
  return {
    ...value,
    payloadVersion: QUALITY_CACHE_VERSION,
    members: [],
    revisions: [],
    items: [],
    files: [],
    defects: [],
  };
}

export async function refreshQuality(projectId: string) {
  const data = await apiJson<QualityPayload>(
    `/api/mobile/quality/bootstrap?projectId=${encodeURIComponent(projectId)}`,
    { timeoutMs: 45_000 },
  );

  const slim = slimPayload(data);
  await setCache(qualityCacheKey(projectId), slim);
  return slim;
}

export async function cachedQuality(projectId: string) {
  const current = await getCache<QualityPayload>(
    qualityCacheKey(projectId),
  );
  if (current) return current;

  const legacy = await getCache<QualityPayload>(
    legacyQualityCacheKey(projectId),
  );
  if (!legacy) return null;

  const slim = slimPayload(legacy.value);
  await setCache(qualityCacheKey(projectId), slim);

  return {
    ...legacy,
    value: slim,
  };
}

type QualityListFilters = {
  towerId?: string;
  memberNumber?: string;
  issueTypeId?: string;
  inspectionStage?: string;
};

function listKey(
  kind: "defects" | "revisions",
  projectId: string,
  query: string,
  status: string,
  offset: number,
  filters: QualityListFilters = {},
) {
  const q = query.trim().toLowerCase().slice(0, 80);
  const tower = (filters.towerId ?? "").trim();
  const member = (filters.memberNumber ?? "").trim().toLowerCase();
  const issue = (filters.issueTypeId ?? "").trim();
  const stage = (filters.inspectionStage ?? "").trim().toLowerCase();

  return [
    "quality:list",
    kind,
    projectId,
    status,
    String(offset),
    encodeURIComponent(tower),
    encodeURIComponent(member),
    encodeURIComponent(issue),
    encodeURIComponent(stage),
    encodeURIComponent(q),
  ].join(":");
}

export async function listQualityDefects(input: {
  projectId: string;
  query?: string;
  status?: string;
  towerId?: string;
  memberNumber?: string;
  issueTypeId?: string;
  offset?: number;
  limit?: number;
}) {
  const query = input.query?.trim() ?? "";
  const status = input.status?.trim() || "All";
  const towerId = input.towerId?.trim() ?? "";
  const memberNumber = input.memberNumber?.trim() ?? "";
  const issueTypeId = input.issueTypeId?.trim() ?? "";
  const offset = Math.max(0, input.offset ?? 0);
  const limit = Math.max(10, Math.min(50, input.limit ?? 25));

  const params = new URLSearchParams({
    projectId: input.projectId,
    q: query,
    status,
    towerId,
    memberNumber,
    issueTypeId,
    offset: String(offset),
    limit: String(limit),
  });

  const payload = await apiJson<
    QualityListPage<QualityDefectListRow>
  >(
    `/api/mobile/quality/lists/defects?${params.toString()}`,
    { timeoutMs: 30_000 },
  );

  await setCache(
    listKey(
      "defects",
      input.projectId,
      query,
      status,
      offset,
      { towerId, memberNumber, issueTypeId },
    ),
    payload,
  );

  return payload;
}

export function cachedQualityDefectList(input: {
  projectId: string;
  query?: string;
  status?: string;
  towerId?: string;
  memberNumber?: string;
  issueTypeId?: string;
  offset?: number;
}) {
  return getCache<QualityListPage<QualityDefectListRow>>(
    listKey(
      "defects",
      input.projectId,
      input.query ?? "",
      input.status ?? "All",
      Math.max(0, input.offset ?? 0),
      {
        towerId: input.towerId,
        memberNumber: input.memberNumber,
        issueTypeId: input.issueTypeId,
      },
    ),
  );
}

export async function listQualityRevisions(input: {
  projectId: string;
  query?: string;
  status?: string;
  towerId?: string;
  memberNumber?: string;
  inspectionStage?: string;
  offset?: number;
  limit?: number;
}) {
  const query = input.query?.trim() ?? "";
  const status = input.status?.trim() || "All";
  const towerId = input.towerId?.trim() ?? "";
  const memberNumber = input.memberNumber?.trim() ?? "";
  const inspectionStage = input.inspectionStage?.trim() ?? "";
  const offset = Math.max(0, input.offset ?? 0);
  const limit = Math.max(10, Math.min(50, input.limit ?? 25));

  const params = new URLSearchParams({
    projectId: input.projectId,
    q: query,
    status,
    towerId,
    memberNumber,
    inspectionStage,
    offset: String(offset),
    limit: String(limit),
  });

  const payload = await apiJson<
    QualityListPage<QualityRevisionListRow>
  >(
    `/api/mobile/quality/lists/revisions?${params.toString()}`,
    { timeoutMs: 30_000 },
  );
  payload.rows=await filterDeletedRevisions(input.projectId,payload.rows);

  const revisionListCacheKey=listKey("revisions",input.projectId,query,status,offset,{towerId,memberNumber,inspectionStage});
  if(payload.rows.length===0){
    const [cached,queued]=await Promise.all([
      getCache<QualityListPage<QualityRevisionListRow>>(revisionListCacheKey),
      queueRows(),
    ]);
    const hasPendingProjectQuality=queued.some(row=>row.kind.startsWith("quality_") &&
      String((row.payload as {projectId?:unknown;project_id?:unknown}).projectId || (row.payload as {project_id?:unknown}).project_id || "")===input.projectId);
    if(hasPendingProjectQuality && (cached?.value.rows?.length||0)>0){
      if(__DEV__)console.debug("[quality-list] retained cached revisions after empty refresh with queued work",{projectId:input.projectId,cachedRows:cached?.value.rows.length||0});
      return cached!.value;
    }
  }

  await setCache(
    revisionListCacheKey,
    payload,
  );

  return payload;
}

export async function cachedQualityRevisionList(input: {
  projectId: string;
  query?: string;
  status?: string;
  towerId?: string;
  memberNumber?: string;
  inspectionStage?: string;
  offset?: number;
}) {
  const cached=await getCache<QualityListPage<QualityRevisionListRow>>(
    listKey(
      "revisions",
      input.projectId,
      input.query ?? "",
      input.status ?? "All",
      Math.max(0, input.offset ?? 0),
      {
        towerId: input.towerId,
        memberNumber: input.memberNumber,
        inspectionStage: input.inspectionStage,
      },
    ),
  );
  if(cached)cached.value.rows=await filterDeletedRevisions(input.projectId,cached.value.rows);
  return cached;
}

const defectDetailKey = (
  projectId: string,
  defectId: string,
) => `quality:defect:${projectId}:${defectId}`;

export async function refreshQualityDefectDetail(
  projectId: string,
  defectId: string,
) {
  const payload =
    await apiJson<QualityDefectDetailPayload>(
      `/api/mobile/quality/details/defects/${encodeURIComponent(defectId)}?projectId=${encodeURIComponent(projectId)}`,
      { timeoutMs: 30_000 },
    );

  await setCache(
    defectDetailKey(projectId, defectId),
    payload,
  );
  if(payload.defect.mobile_client_mutation_id) await setCache(`quality:defect-mapping:${projectId}:${payload.defect.mobile_client_mutation_id}`,payload.defect);
  return payload;
}

export function cachedQualityDefectDetail(
  projectId: string,
  defectId: string,
) {
  return getCache<QualityDefectDetailPayload>(
    defectDetailKey(projectId, defectId),
  );
}

const revisionDetailKey = (
  projectId: string,
  revisionId: string,
) => `quality:revision:${projectId}:${revisionId}`;

const offlinePhotoKey=(projectId:string,fileId:string)=>`quality:offline-photo:${projectId}:${fileId}`;

export async function persistQualityPhotoLocalUri(projectId:string,file:QualityFile,uri:string) {
  if(!offlineFileExists(uri) || !uri.startsWith(getOfflineDirectoryUri()))return;
  await setCache(offlinePhotoKey(projectId,file.id),uri);
  if(file.revision_id){
    const cached=await getCache<QualityRevisionDetailPayload>(revisionDetailKey(projectId,file.revision_id));
    if(cached?.value){
      cached.value.files=cached.value.files.map(row=>row.id===file.id?{...row,local_uri:uri}:row);
      await setCache(revisionDetailKey(projectId,file.revision_id),cached.value);
    }
  }
}

async function hydrateQualityPhotoLocalUris(projectId:string,files:QualityFile[]) {
  return Promise.all(files.map(async file=>{
    const scoped=(await getCache<string>(offlinePhotoKey(projectId,file.id)))?.value;
    const legacy=(await getCache<string>(`quality:preview:${file.id}`))?.value;
    const uri=[scoped,legacy].find(candidate=>candidate && offlineFileExists(candidate) && candidate.startsWith(getOfflineDirectoryUri()));
    if(uri && uri!==scoped)await setCache(offlinePhotoKey(projectId,file.id),uri);
    return {...file,local_uri:uri||null};
  }));
}

async function fetchQualityRevisionDetail(
  projectId: string,
  revisionId: string,
) {
  if((await revisionDeletion(projectId,revisionId))?.state==="deleted")throw new Error("This Rectification has been deleted.");
  const payload =
    await apiJson<QualityRevisionDetailPayload>(
      `/api/mobile/quality/details/revisions/${encodeURIComponent(revisionId)}?projectId=${encodeURIComponent(projectId)}`,
      { timeoutMs: 30_000 },
    );

  if(await revisionDeletion(projectId,revisionId,payload.revision.mobile_client_mutation_id))throw new Error("This Rectification is deleted or pending deletion.");

  if (!payload.items.length && !payload.files.length) {
    const [previous, queued, workspaces] = await Promise.all([
      getCache<QualityRevisionDetailPayload>(revisionDetailKey(projectId, revisionId)), queueRows(), listRevisionWorkspaces(projectId),
    ]);
    const workspace = workspaces.find(row => row.routeKey === revisionId || row.serverRevisionId === revisionId);
    const hasPending = queued.some(row => row.kind.startsWith("quality_") &&
      (row.payload as { projectId?: string; revisionId?: string }).projectId === projectId &&
      (row.payload as { revisionId?: string }).revisionId === revisionId) || Boolean(workspace?.findings.length || workspace?.pendingUpdates.length);
    if (hasPending && previous && (previous.value.items.length || previous.value.files.length)) {
      if (__DEV__) console.debug("[REVISION REFRESH] retained cached findings during empty response with pending work", { revisionId });
      return withPendingRevisionItems(projectId, revisionId, previous.value);
    }
  }

  payload.files=await hydrateQualityPhotoLocalUris(projectId,await withoutDeletedPhotos(payload.files));
  const effective = await withPendingRevisionItems(projectId, revisionId, payload);
  await setCache(
    revisionDetailKey(projectId, revisionId),
    effective,
  );
  await reconcileRevisionDetail(projectId,effective);
  return effective;
}

const revisionRefreshGate = createRevisionRefreshGate<QualityRevisionDetailPayload>();

export function refreshQualityRevisionDetail(projectId: string, revisionId: string, reason = "explicit_pull") {
  const key = revisionDetailKey(projectId, revisionId);
  const started = Date.now();
  const {promise, inFlight} = revisionRefreshGate.run(key, () => fetchQualityRevisionDetail(projectId, revisionId));
  if (__DEV__) console.debug("[REVISION REFRESH]", { revisionId, reason, source: "server", inFlight });
  if (!inFlight) void promise.then(() => {
    if (__DEV__) console.debug("[REVISION REFRESH]", { revisionId, reason, durationMs: Date.now() - started, stage: "finished" });
  }, () => {
    if (__DEV__) console.debug("[REVISION REFRESH]", { revisionId, reason, durationMs: Date.now() - started, stage: "finished" });
  });
  return promise;
}

export async function refreshStaleQualityRevisionDetail(projectId: string, revisionId: string, generatedAt?: string | null, reason = "stale_background_refresh") {
  const stale = revisionNeedsRefresh(generatedAt);
  if (__DEV__) console.debug("[REVISION REFRESH]", { revisionId, reason, source: "cache", stale });
  return stale ? refreshQualityRevisionDetail(projectId, revisionId, reason) : null;
}

async function withPendingRevisionItems(projectId: string, revisionId: string, detail: QualityRevisionDetailPayload) {
  const [workspaces, queued] = await Promise.all([listRevisionWorkspaces(projectId), queueRows()]);
  const workspace = workspaces.find(row => row.routeKey === revisionId || row.serverRevisionId === revisionId);
  const pending: PendingItemState[] = [
    ...(workspace?.pendingUpdates || []),
    ...queued.filter(row => row.kind === "quality_revision_item_update" &&
      (row.payload as { projectId?: string; revisionId?: string }).projectId === projectId &&
      (row.payload as { revisionId?: string }).revisionId === revisionId)
      .map(row => row.payload as PendingItemState),
  ];
  return effectiveRevisionDetail(detail, pending);
}

export async function cachedQualityRevisionDetail(
  projectId: string,
  revisionId: string,
) {
  if((await revisionDeletion(projectId,revisionId))?.state==="deleted")return null;
  const cached=await getCache<QualityRevisionDetailPayload>(revisionDetailKey(projectId,revisionId));
  if(cached){
    cached.value.files=await hydrateQualityPhotoLocalUris(projectId,await withoutDeletedPhotos(cached.value.files));
    cached.value=await withPendingRevisionItems(projectId,revisionId,cached.value);
  }
  return cached;
}

export async function persistPendingQualityRevisionDetail(projectId: string, revisionId: string) {
  const cached = await cachedQualityRevisionDetail(projectId, revisionId);
  if (cached) await setCache(revisionDetailKey(projectId, revisionId), cached.value);
  return cached?.value ?? null;
}

export async function applyConfirmedQualityRevisionItem(projectId: string, revisionId: string, item: QualityRevisionItem) {
  const cached = await getCache<QualityRevisionDetailPayload>(revisionDetailKey(projectId, revisionId));
  if (!cached) return;
  await setCache(revisionDetailKey(projectId, revisionId), await withPendingRevisionItems(projectId, revisionId, {
    ...cached.value,
    items: cached.value.items.some(row => row.id === item.id)
      ? cached.value.items.map(row => row.id === item.id ? item : row)
      : [...cached.value.items, item],
  }));
}

/** One finding and its evidence are reconciled without fetching every FLI. */
export async function reconcileQualityRevisionItem(projectId: string, revisionId: string, itemId: string) {
  const started = Date.now();
  const result = await apiJson<{ item: QualityRevisionItem; files: QualityFile[] }>(
    `/api/mobile/quality/revisions/${encodeURIComponent(revisionId)}/items/${encodeURIComponent(itemId)}?projectId=${encodeURIComponent(projectId)}`,
  );
  if (!result.item || result.item.id !== itemId) throw new Error("Finding reconciliation returned the wrong item.");
  const cached = await getCache<QualityRevisionDetailPayload>(revisionDetailKey(projectId, revisionId));
  if (cached) {
    const next = await withPendingRevisionItems(projectId, revisionId, {
      ...cached.value,
      items: cached.value.items.some(item => item.id === itemId)
        ? cached.value.items.map(item => item.id === itemId ? result.item : item)
        : [...cached.value.items, result.item],
      files: [...cached.value.files.filter(file => file.revision_item_id !== itemId), ...await hydrateQualityPhotoLocalUris(projectId, await withoutDeletedPhotos(result.files || []))],
    });
    await setCache(revisionDetailKey(projectId, revisionId), next);
  }
  if (__DEV__) console.debug("[REVISION RECONCILE]", { revisionId, itemId, durationMs: Date.now() - started, source: "finding" });
  return result;
}

export async function resolveQualityRevision(
  projectId: string,
  clientMutationId: string,
) {
  return apiJson<{
    revision: {
      id: string;
      revision_number?: string | null;
      project_id: string;
      tower_id: string;
      mobile_client_mutation_id: string | null;
    } | null;
  }>(
    `/api/mobile/quality/details/revisions/resolve?projectId=${encodeURIComponent(projectId)}&clientMutationId=${encodeURIComponent(clientMutationId)}`,
    { timeoutMs: 20_000 },
  );
}

export async function getDefectAssignees(
  projectId: string,
) {
  const payload = await apiJson<{
    users?: DefectAssignee[];
  }>(
    `/api/quality/defects/notification-settings?projectId=${encodeURIComponent(projectId)}`,
  );

  return payload.users ?? [];
}

export async function updateDefect(
  defectId: string,
  patch: {
    leg?:string|null;
    issueTypeId?: string | null;
    memberNumber?: string | null;
    memberNumbers?: string[];
    segment?: string | null;
    drawingNumber?: string | null;
    description?: string;
    responsibility?: string | null;
    clientReference?: string | null;
    severity?: "Minor" | "Major" | "Critical";
    status?: DefectStatus;
    resolutionNotes?: string | null;
    assignedToUserId?: string | null;
    notifyUserIds?: string[];
    requiredBy?: string | null;
    workImpact?: string | null;
    affectedActivity?: string | null;
    urgencyNote?: string | null;
  },
) {
  return apiJson<{
    defect: QualityDefect;
    warning?: string | null;
  }>(
    `/api/quality/defects/${encodeURIComponent(defectId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export async function addDefectAction(
  defectId: string,
  action: string,
) {
  return apiJson<{
    action: Record<string, unknown>;
    warning?: string | null;
  }>(
    `/api/quality/defects/${encodeURIComponent(defectId)}/actions`,
    {
      method: "POST",
      body: JSON.stringify({ action }),
    },
  );
}

export async function updateRevision(
  revisionId: string,
  patch: {
    inspectionStage?: string;
    inspectionDate?: string;
    clientInspector?: string | null;
    clientCompany?: string | null;
    clientReference?: string | null;
    notes?: string | null;
    status?: RevisionStatus;
  },
) {
  return apiJson<{ revision: QualityRevision }>(
    `/api/mobile/quality/revisions/${encodeURIComponent(revisionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export async function updateRevisionItem(
  revisionId: string,
  itemId: string,
  patch: {
    issueTypeId?: string | null;
    otherIssueText?: string | null;
    towerSegment?: string | null;
    memberNumber?: string | null;
    memberNumbers?: string[];
    drawingNumber?: string | null;
    finding?: string | null;
    rectificationComment?: string | null;
    status?: RevisionItemStatus;
  },
) {
  return apiJson<{ item: QualityRevisionItem }>(
    `/api/mobile/quality/revisions/${encodeURIComponent(revisionId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
}

export async function uploadQualityPhoto(input: {
  projectId: string;
  towerId: string;
  defectId?: string;
  revisionId?: string;
  revisionItemId?: string;
  fileRole:
    | "defect_photo"
    | "before_photo"
    | "after_photo";
  uri: string;
  annotatedUri?: string;
  name: string;
  mimeType: string;
  clientMutationId?: string;
  watermarkPosition?: string;
  capturedAt?: string;
  evidencePhase?: string;
}) {
  if (!offlineFileExists(input.uri)) throw new Error("Local evidence file could not be found.");
  const capturedAt=canonicalCaptureTime(input.capturedAt);
  if(input.capturedAt && !capturedAt) throw new Error("The photo's capture timestamp is invalid. The original remains saved in the sync queue.");
  const original = new File(input.uri);
  const clientMutationId = input.clientMutationId || input.name;
  // Dimensions are diagnostic only; older Android content URIs and some iOS
  // file URLs cannot be resolved by Image.getSize even though File can read them.
  const dimensions = await new Promise<{width:number;height:number}>((resolve) => NativeImage.getSize(input.uri,(width,height)=>resolve({width,height}),()=>resolve({width:0,height:0})));
  const annotatedSize = input.annotatedUri && new File(input.annotatedUri).exists ? new File(input.annotatedUri).size : null;
  if (__DEV__) console.debug("Quality upload payload", { operation: "quality_evidence_upload", method: "PUT", endpoint: "scoped SharePoint upload session", contentType: input.mimeType, transport: "binary chunks", originalBytes: original.size, localAnnotatedBytes: annotatedSize, uploadBytes: original.size, ...dimensions, clientMutationId });
  const sessionStarted=Date.now();
  const session = await apiJson<{uploadUrl?:string;ticket?:string;file?:{id:string}}>("/api/quality/files/upload-session", {
    method: "POST", body: JSON.stringify({ ...input, capturedAt:capturedAt||"", uri: undefined, annotatedUri: undefined, size: original.size, clientMutationId }),
    qualityDiagnostic: { operation: "quality_evidence_upload_session", stage: input.fileRole, clientMutationId },
  });
  logMobilePerf("quality.photo.metadata",{module:"quality",operation:"quality.photo.metadata",projectId:input.projectId,recordId:input.revisionItemId||input.defectId||null,phase:input.fileRole,durationMs:Date.now()-sessionStarted,outcome:"success"});
  if (session.file) return {file:session.file};
  if (!session.uploadUrl || !session.ticket) throw new Error("Evidence upload session did not return its scoped capability.");
  if (!session.uploadUrl.startsWith("https://")) throw new Error("Invalid evidence upload destination.");
  const handle=original.open();
  const transferStarted=Date.now();
  // Graph ranges (except the final range) must be multiples of 320 KiB.
  const chunkSize=320*1024*5;
  try {
    for(let offset=0;offset<original.size;offset+=chunkSize) {
      if(manuallyOffline()) throw new Error("This action requires a connection.");
      handle.offset=offset;
      const bytes=handle.readBytes(Math.min(chunkSize,original.size-offset));
      const started=Date.now(),controller=new AbortController();
      const timer=setTimeout(()=>controller.abort(),60_000);
      let response: Response;
      try {
        // No TTTracker/Graph Authorization header: uploadUrl is narrowly scoped.
        response=await binaryFetch(session.uploadUrl,{method:"PUT",headers:{"Content-Type":"application/octet-stream","Content-Range":`bytes ${offset}-${offset+bytes.length-1}/${original.size}`},body:bytes,signal:controller.signal});
      } finally { clearTimeout(timer); }
      if(__DEV__) console.debug("Quality binary upload",{operation:"quality_evidence_upload",method:"PUT",endpoint:"scoped SharePoint upload session",clientMutationId,offset,bytes:bytes.length,status:response.status,durationMs:Date.now()-started});
      if(!response.ok) throw new ApiRequestError(`Quality binary evidence upload failed (${response.status}).`,response.status);
      if(offset+bytes.length===original.size && ![200,201].includes(response.status)) throw new Error("Quality evidence upload is not complete. Retry this photo.");
    }
  } finally {handle.close();}
  logMobilePerf("quality.photo.sharepoint",{module:"quality",operation:"quality.photo.sharepoint",projectId:input.projectId,recordId:input.revisionItemId||input.defectId||null,phase:input.fileRole,durationMs:Date.now()-transferStarted,outcome:"success",fileSizeBytes:original.size});
  const finalizeStarted=Date.now();
  const result=await apiJson<{file:{id:string}}>("/api/quality/files/upload",{method:"POST",body:JSON.stringify({ticket:session.ticket}),timeoutMs:120_000,qualityDiagnostic:{operation:"quality_evidence_associate",stage:input.fileRole,clientMutationId}});
  logMobilePerf("quality.photo.finalize",{module:"quality",operation:"quality.photo.finalize",projectId:input.projectId,recordId:input.revisionItemId||input.defectId||null,phase:input.fileRole,durationMs:Date.now()-finalizeStarted,outcome:"success"});
  return result;
}

export async function shareQualityFile(
  fileId: string,
  fileName: string,
  preview = false,
) {
  const cacheKey=`quality:${preview?"preview":"file"}:${fileId}`;
  const cached=(await getCache<string>(cacheKey))?.value;
  if(cached && new File(cached).exists)return cached;
  const response = await apiFetch(
    `/api/quality/files/${encodeURIComponent(fileId)}/content${preview?"?preview=1":""}`,
    { timeoutMs: 120_000 },
  );

  if (!response.ok) {
    throw new Error(
      "Quality evidence could not be opened.",
    );
  }

  const bytes = new Uint8Array(
    await response.arrayBuffer(),
  );
  const safe = (
    fileName || "quality-evidence"
  ).replace(/[^a-zA-Z0-9._-]/g, "_");
  const file = new File(
    Paths.cache,
    `quality-${preview?"preview":"file"}-${fileId}-${safe}`,
  );

  file.create({
    overwrite: true,
    intermediates: true,
  });
  file.write(bytes);

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri);
  }

  return file.uri;
}

export async function submitRevisionForReview(
  revisionId: string,
) {
  return apiJson<{
    revision: QualityRevision;
    notification?: {
      recipients?: number;
      inApp?: number;
      email?: number;
      push?: number;
      warning?: string | null;
    };
  }>(
    `/api/quality/revisions/${encodeURIComponent(revisionId)}/submit-review`,
    { method: "POST", timeoutMs: 120_000 },
  );
}

export async function downloadQualityFile(
  fileId: string,
  fileName: string,
  preview = false,
  durable = false,
  previewQuality = 78,
) {
  const cacheKey=`quality:${preview?"preview":"file"}:${fileId}`;
  const cached=(await getCache<string>(cacheKey))?.value;
  if(cached && new File(cached).exists){
    if(!durable || cached.startsWith(getOfflineDirectoryUri()))return cached;
    const persistent=await persistOfflineFile(cached,`quality-preview-${fileId}`);await setCache(cacheKey,persistent);await removeOfflineFile(cached);return persistent;
  }
  const response = await apiFetch(
    `/api/quality/files/${encodeURIComponent(fileId)}/content${preview?`?preview=1&quality=${Math.max(45,Math.min(88,Math.round(previewQuality)))}`:""}`,
    { timeoutMs: 120_000 },
  );

  if (!response.ok) {
    throw new Error(
      "Quality evidence could not be opened.",
    );
  }

  const bytes = new Uint8Array(
    await response.arrayBuffer(),
  );
  const safe = (
    fileName || "quality-evidence"
  ).replace(/[^a-zA-Z0-9._-]/g, "_");
  const file = new File(
    Paths.cache,
    `quality-${preview?"preview":"file"}-${fileId}-${safe}`,
  );

  file.create({
    overwrite: true,
    intermediates: true,
  });
  file.write(bytes);
  const localUri=durable?await persistOfflineFile(file.uri,`quality-preview-${fileId}`):file.uri;
  if(durable)await removeOfflineFile(file.uri);
  await setCache(cacheKey,localUri);
  return localUri;
}

export type QualityImageVariant = "thumbnail" | "preview" | "full";
function persistentPhotoUri(uri:string|null|undefined) {
  return Boolean(uri && offlineFileExists(uri) && uri.startsWith(getOfflineDirectoryUri()));
}

/** Resolve revision evidence from durable storage first; never make an offline request. */
export async function resolveQualityEvidenceUri(projectId:string,file:QualityFile,variant:QualityImageVariant,online:boolean) {
  const requestedKey=`quality-image:${projectId}:${variant}:${file.id}`;
  const offlineKey=offlinePhotoKey(projectId,file.id);
  const localCandidates=variant==="full"
    ? [file.local_uri,(await getCache<string>(offlineKey))?.value,(await getCache<string>(requestedKey))?.value,(await getCache<string>(`quality:file:${file.id}`))?.value,(await getCache<string>(`quality:preview:${file.id}`))?.value]
    : [file.local_uri,(await getCache<string>(offlineKey))?.value,(await getCache<string>(requestedKey))?.value,(await getCache<string>(`quality:preview:${file.id}`))?.value];
  for(const candidate of localCandidates){
    if(!persistentPhotoUri(candidate))continue;
    await persistQualityPhotoLocalUri(projectId,file,candidate!);
    await setCache(requestedKey,candidate);
    return candidate!;
  }

  // The old variant cache is under Paths.cache and may disappear after restart;
  // it is deliberately not used as proof that an item is available offline.
  if(!online || manuallyOffline())return null;
  const uri=await downloadQualityFile(file.id,file.file_name,variant!=="full",true);
  await persistQualityPhotoLocalUri(projectId,file,uri);
  await setCache(requestedKey,uri);
  return uri;
}

export async function cachedQualityImageVariant(projectId: string,fileId: string,variant: QualityImageVariant) {
  const cached=(await getCache<string>(`quality-image:${projectId}:${variant}:${fileId}`))?.value;
  return cached&&new File(cached).exists?cached:null;
}
export async function downloadQualityImageVariant(projectId: string, fileId: string, fileName: string, variant: QualityImageVariant) {
  const cacheKey = `quality-image:${projectId}:${variant}:${fileId}`;
  const cached = (await getCache<string>(cacheKey))?.value;
  if (cached && new File(cached).exists) return cached;
  if(variant==="preview") {
    const legacy=(await getCache<string>(`quality:preview:${fileId}`))?.value;
    if(legacy&&new File(legacy).exists){await setCache(cacheKey,legacy);return legacy;}
  }
  const query = variant === "full" ? "" : `?variant=${variant}`;
  const response = await apiFetch(`/api/quality/files/${encodeURIComponent(fileId)}/content${query}`, { timeoutMs: 120_000 });
  if (!response.ok) throw new Error(response.status === 404 ? "Evidence file missing from SharePoint." : "Quality evidence could not be opened.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const safe = (fileName || "quality-evidence").replace(/[^a-zA-Z0-9._-]/g, "_");
  const file = new File(Paths.cache, `quality-${projectId}-${variant}-${fileId}-${safe}`);
  file.create({ overwrite: true, intermediates: true });
  file.write(bytes);
  await setCache(cacheKey, file.uri);
  return file.uri;
}

export type QualityMemberCatalogRow = {
  id: string;
  towerId: string;
  bundleReference: string | null;
  drawingNumber: string | null;
  memberNumber: string;
  alternateMemberNumber: string | null;
  qtyPerTower: number | null;
  section: string | null;
  towerSegment: string | null;
};

const qualityMemberCacheKey = (
  projectId: string,
  towerId: string,
) => `quality:members:${projectId}:${towerId}`;

export async function cachedQualityMemberCatalog(
  projectId: string,
  towerId: string,
) {
  return getCache<QualityMemberCatalogRow[]>(
    qualityMemberCacheKey(projectId, towerId),
  );
}

export async function refreshQualityMemberCatalog(
  projectId: string,
  towerId: string,
) {
  const payload = await apiJson<{
    members?: QualityMemberCatalogRow[];
  }>(
    `/api/mobile/quality/members?projectId=${encodeURIComponent(projectId)}&towerId=${encodeURIComponent(towerId)}`,
    { timeoutMs: 45_000 },
  );

  const members = payload.members ?? [];

  await setCache(
    qualityMemberCacheKey(projectId, towerId),
    members,
  );

  return members;
}

export async function createQualityRevision(input: {
  projectId: string;
  towerId: string;
  inspectionStage: string;
  inspectionDate: string;
  clientInspector?: string | null;
  clientCompany?: string | null;
  clientReference?: string | null;
  notes?: string | null;
  clientMutationId?: string | null;
}) {
  return apiJson<{
    revision: QualityRevision;
    notification?: {
      recipients?: number;
      inApp?: number;
      email?: number;
      push?: number;
      warning?: string | null;
    };
  }>("/api/mobile/quality/revisions", {
    method: "POST",
    body: JSON.stringify(input),
    timeoutMs: 60_000,
  });
}
