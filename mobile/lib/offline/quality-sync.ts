import type { DetailValues } from "../../../lib/quality/operational-details";
import { mapWithConcurrency } from "../../../lib/quality/bounded-concurrency";
import { syncQualityPhotoDelete } from "./quality-photo-deletion";
import { photoDeleted, withoutDeletedPhotos } from "./quality-photo-tombstones";
import { DependencyBlockedError } from "./sync-errors";
import { withQualityOperation } from "./quality-operation-lock";
import { revisionDeletion } from "./revision-deletions";
import { createClientId } from "@/lib/client-id";
import { listRevisionWorkspaces, saveRevisionWorkspace } from "./revision-workspaces";
import { queueRows, getCache, setCache,removeCache,replaceQueuePayload } from "./db";
import { apiJson } from "@/lib/api/client";
import { logMobilePerf } from "@/lib/perf-trace";
import { enqueue, type QueueRecord } from "@/lib/offline/db";
import { removeOfflineFile, offlineFileExists, getOfflineDirectoryUri, persistOfflineFile } from "@/lib/offline/files";
import { File } from "expo-file-system";
import { requireOptionalNativeModule } from "expo";
import { normalizeLegacyQualityPhoto, normalizeLegacyQualityQueueRecord } from "./quality-photo-queue-normalizer";
import { uploadQualityPhoto, applyConfirmedQualityRevisionItem, persistPendingQualityRevisionDetail, reconcileQualityRevisionItem, refreshQualityRevisionDetail, refreshQualityDefectDetail, updateDefect } from "@/lib/api/quality";
import type {
  DefectSeverity,
  InspectionStage,
  LocalQualityPhoto,
  QualityRevisionItem,
  RevisionItemStatus,
} from "@/types/quality";

function mutationId(prefix: string) {
  return createClientId(prefix);
}

export type OfflineDefectCreate = {
  clientMutationId: string;
  projectId: string;
  towerId: string;
  leg?: string | null;
  assignedFlag?: string | null;
  issueTypeId: string | null;
  memberNumber: string | null;
  segment: string | null;
  drawingNumber: string | null;
  description: string;
  responsibility: string | null;
  clientReference: string | null;
  severity: DefectSeverity;
  assignedToUserId: string | null;
  notifyUserIds?: string[];
  requiredBy?: string | null;
  workImpact?: string | null;
  affectedActivity?: string | null;
  urgencyNote?: string | null;
  photos: LocalQualityPhoto[];
};
export type OfflineDefectUpdate = {projectId:string;towerId:string;defectId:string;photos:LocalQualityPhoto[];patch?:Parameters<typeof updateDefect>[1]};
export type OfflineRevisionEvidenceUpload = {projectId:string;towerId:string;revisionId:string;itemId:string;role:"before_photo"|"after_photo";photos:LocalQualityPhoto[]};
export async function enqueueDefectUpdate(input:OfflineDefectUpdate) {
  return enqueue("quality_defect_update",input);
}
export async function enqueueRevisionEvidenceUpload(input:OfflineRevisionEvidenceUpload) {
  return enqueue("quality_revision_evidence_upload",input);
}

export type OfflineRevisionCreate = {
  additionalRectConfirmed?: boolean;
  clientMutationId: string;
  projectId: string;
  towerId: string;
  inspectionStage: InspectionStage;
  inspectionDate: string;
  clientInspector: string | null;
  clientCompany: string | null;
  clientReference: string | null;
  notes: string | null;
  findings: {
    clientMutationId: string;
    leg?: string | null;
  assignedFlag?: string | null;
  issueTypeId: string | null;
    otherIssueText: string | null;
    towerSegment: string | null;
    memberNumber: string | null;
    memberNumbers?: string[];
    drawingNumber: string | null;
    finding: string;
    rectificationComment: string | null;
    status: RevisionItemStatus;
    beforePhotos: LocalQualityPhoto[];
    afterPhotos: LocalQualityPhoto[];
  }[];
  /** Backward-compatible with queue records created before the RECT/FLI upgrade. */
  firstFinding?: null | {
    clientMutationId: string;
    leg?: string | null;
  assignedFlag?: string | null;
  issueTypeId: string | null;
    otherIssueText: string | null;
    towerSegment: string | null;
    memberNumber: string | null;
    memberNumbers?: string[];
    drawingNumber: string | null;
    finding: string;
    rectificationComment: string | null;
    status: RevisionItemStatus;
    beforePhotos: LocalQualityPhoto[];
    afterPhotos: LocalQualityPhoto[];
  };
};

export type OfflineRevisionItemCreate = {
  operationalDetails?: DetailValues;
  clientMutationId: string;
  revisionId: string;
  projectId: string;
  towerId: string;
  leg?: string | null;
  assignedFlag?: string | null;
  issueTypeId: string | null;
  otherIssueText: string | null;
  towerSegment: string | null;
  memberNumber: string | null;
  memberNumbers?: string[];
  drawingNumber: string | null;
  finding: string;
  rectificationComment: string | null;
  status: RevisionItemStatus;
  beforePhotos: LocalQualityPhoto[];
  afterPhotos: LocalQualityPhoto[];
};

export type OfflineRevisionItemUpdate = {
  operationalDetails?: DetailValues;
  issueTypeId?: string | null;
  towerSegment?: string | null;
  memberNumber?: string | null;
  memberNumbers?: string[];
  drawingNumber?: string | null;
  beforePhotos?: LocalQualityPhoto[];
  expectedVersion?: number;
  workspaceCreatedAt?: string;
  clientMutationId: string;
  revisionId: string;
  itemId: string;
  projectId: string;
  towerId: string;
  leg?: string | null;
  assignedFlag?: string | null;
  rectificationComment: string;
  status: RevisionItemStatus;
  afterPhotos: LocalQualityPhoto[];
};

/** Upgrade legacy persisted queue shapes without deleting or replacing a mutation. */
export async function normalizeQualityQueueRecord(record:QueueRecord){
  const normalized=normalizeLegacyQualityQueueRecord(record);
  if(JSON.stringify(normalized.payload)!==JSON.stringify(record.payload)){
    await replaceQueuePayload(record.id,normalized.payload);
    if(__DEV__)console.debug("[quality-sync] upgraded queued mutation payload",{
      mutationId:record.id,mutationType:record.kind,projectId:(normalized.payload as {projectId?:string}).projectId||null,
    });
  }
  return normalized;
}

export async function enqueueDefectCreate(
  input: Omit<OfflineDefectCreate, "clientMutationId">,
) {
  const clientMutationId = mutationId("defect");

  await enqueue(
    "quality_defect_create",
    { ...input, clientMutationId },
    clientMutationId,
  );

  return clientMutationId;
}

async function enqueueRectOperation<T extends {projectId:string;revisionId?:string;clientMutationId?:string}>(kind:string,payload:T,id:string) {
  return withQualityOperation(async()=>{
    if(await revisionDeletion(payload.projectId,payload.revisionId,payload.clientMutationId))return;
    if(kind==="quality_revision_item_create" && (await listRevisionWorkspaces(payload.projectId)).some(row=>(row.routeKey===payload.revisionId || row.serverRevisionId===payload.revisionId) && row.reconciledFindingIds?.includes(payload.clientMutationId || "")))return;
    await enqueue(kind,payload,id);
  });
}

export async function enqueueRevisionCreate(
  input: Omit<
    OfflineRevisionCreate,
    "clientMutationId" | "findings" | "firstFinding"
  > & {
    clientMutationId?: string;
    findings?: (Omit<OfflineRevisionCreate["findings"][number], "clientMutationId"> & {
        clientMutationId?: string;
      })[];
  },
) {
  const clientMutationId =
    input.clientMutationId || mutationId("revision");

  const findings = await Promise.all((input.findings ?? []).map(async (finding) => ({
    ...finding,
    clientMutationId:
      finding.clientMutationId || mutationId("revision-item"),
    beforePhotos: finding.beforePhotos, afterPhotos: finding.afterPhotos,
  })));

  await enqueueRectOperation("quality_revision_create",
    {
      ...input,
      clientMutationId,
      findings,
    },
    clientMutationId,
  );

  return clientMutationId;
}

export async function enqueueRevisionItemCreate(
  input: Omit<
    OfflineRevisionItemCreate,
    "clientMutationId"
  > & {
    clientMutationId?: string;
  },
) {
  const clientMutationId =
    input.clientMutationId || mutationId("revision-item");

  await enqueueRectOperation("quality_revision_item_create",
    {
      ...input,
      beforePhotos: input.beforePhotos, afterPhotos: input.afterPhotos,
      clientMutationId,
    },
    clientMutationId,
  );

  return clientMutationId;
}

export async function enqueueRevisionItemUpdate(
  input: Omit<OfflineRevisionItemUpdate, "clientMutationId"> & { clientMutationId?: string },
) {
  const clientMutationId = input.clientMutationId || mutationId("revision-rectification");

  await enqueueRectOperation("quality_revision_item_update",
    {
      ...input,
      beforePhotos: input.beforePhotos || [],
      afterPhotos: input.afterPhotos,
      clientMutationId,
    },
    clientMutationId,
  );

  // Persist the effective finding in the SQLite detail cache before returning
  // to the editor. The queue remains the source of pending status on refresh.
  await persistPendingQualityRevisionDetail(input.projectId, input.revisionId);

  return clientMutationId;
}

export async function cleanupQualityPhotos(
  photos: LocalQualityPhoto[],
) {
  for (const photo of photos) {
    await removeOfflineFile(photo.originalUri || photo.uri);
    await removeOfflineFile(photo.annotatedUri);
  }
}

function readQualityFileSize(uri:string) {
  try{return new File(uri).size;}catch{return null;}
}

async function sniffQualityImageMimeType(uri:string) {
  let handle:ReturnType<File["open"]>|null=null;
  try{
    handle=new File(uri).open();
    const bytes=handle.readBytes(16);
    handle.close();handle=null;
    if(bytes.length>=3 && bytes[0]===0xff && bytes[1]===0xd8 && bytes[2]===0xff)return "image/jpeg";
    if(bytes.length>=8 && bytes[0]===0x89 && bytes[1]===0x50 && bytes[2]===0x4e && bytes[3]===0x47)return "image/png";
    if(bytes.length>=12 && String.fromCharCode(...bytes.slice(4,8))==="ftyp"){
      const brand=String.fromCharCode(...bytes.slice(8,12)).toLowerCase();
      if(["heic","heix","hevc","hevx","mif1","msf1"].includes(brand))return "image/heic";
      if(brand==="avif" || brand==="avis")return "image/avif";
    }
  }catch{/* The URI may be an older platform-specific content URI. */}
  finally{try{handle?.close();}catch{/* Already closed. */}}
  return null;
}

type NativeImageManipulator={manipulate:(uri:string)=>{renderAsync:()=>Promise<{saveAsync:(options:{compress:number;format:"jpeg"})=>Promise<{uri:string}>}>}};
async function makeJpegDerivative(uri:string){
  const manipulator=requireOptionalNativeModule<NativeImageManipulator>("ExpoImageManipulator");
  if(!manipulator)throw new Error("This queued HEIC photo needs the Quality image repair update. Its original is still saved and queued; update the app and retry.");
  const rendered=await manipulator.manipulate(uri).renderAsync();
  return rendered.saveAsync({compress:0.92,format:"jpeg"});
}

async function prepareQualityPhotoForUpload(raw:LocalQualityPhoto,projectId:string,role:string):Promise<LocalQualityPhoto>{
  const normalized=normalizeLegacyQualityPhoto(raw);
  const candidates=[
    normalized.localUri,normalized.originalUri,normalized.uri,
    String((raw as unknown as Record<string,unknown>).fileUri||""),
    String((raw as unknown as Record<string,unknown>).file_uri||""),
    String((raw as unknown as Record<string,unknown>).localPath||""),
    String((raw as unknown as Record<string,unknown>).local_path||""),
  ].map(value=>typeof value==="string"?value.trim():"").filter((value,index,all)=>Boolean(value)&&all.indexOf(value)===index);
  const cachedUris=await Promise.all([
    getCache<string>(`quality:pending-photo-uri:${projectId}:${normalized.id}`),
    getCache<string>(`quality:offline-photo:${projectId}:${normalized.id}`),
    getCache<string>(`quality:preview:${normalized.id}`),
  ]);
  for(const cached of cachedUris){
    if(cached?.value && offlineFileExists(cached.value))candidates.unshift(cached.value);
  }
  let source=candidates.find(offlineFileExists)||"";
  if(!source){
    const annotation=(await getCache<LocalQualityPhoto>(`quality:photo-annotation:${normalized.id}`))?.value;
    const recovered=[annotation?.originalUri,annotation?.uri].find(offlineFileExists);
    if(recovered)source=recovered;
  }
  if(!source)throw new Error("The saved Quality photo file is missing on this device. Keep this item queued and contact support; do not delete the evidence.");

  // Existing queue rows sometimes point at cache/content URIs. Copy those to
  // Documents once and keep the stable path for subsequent retries/restarts.
  const persistentRoot=getOfflineDirectoryUri();
  if(!source.startsWith(persistentRoot)){
    try{
      source=await persistOfflineFile(source,`quality-pending-${normalized.id}`);
      await setCache(`quality:pending-photo-uri:${projectId}:${normalized.id}`,source);
    }catch(error){
      if(!offlineFileExists(source))throw error;
      // A still-readable legacy content URI may upload now; leave the queue item intact.
    }
  }
  const conversionKey=`quality:pending-photo-conversion:${projectId}:${normalized.id}`;
  const cachedConversion=(await getCache<string>(conversionKey))?.value;
  if(cachedConversion && offlineFileExists(cachedConversion)){
    return {...normalized,uri:source,originalUri:source,localUri:source,uploadUri:cachedConversion,mimeType:"image/jpeg",name:withPhotoExtension(normalized.name,"jpg")};
  }
  const sniffed=await sniffQualityImageMimeType(source);
  const inferred=sniffed||normalized.mimeType;
  if(inferred.startsWith("image/") && !["image/jpeg","image/png"].includes(inferred)){
    // iOS Photos can return original HEIC bytes despite ImagePicker quality.
    // Keep that source untouched; create one persistent JPEG derivative for the
    // existing JPEG/PNG-only upload API and reuse it on retries.
    const converted=await makeJpegDerivative(source);
    const uploadUri=await persistOfflineFile(converted.uri,`quality-upload-${normalized.id}`);
    await removeOfflineFile(converted.uri);
    await setCache(conversionKey,uploadUri);
    if(__DEV__)console.debug("[quality-sync] converted queued image for upload",{
      mutationId:normalized.id,projectId,photoType:role,sourceMimeType:inferred,originalBytes:readQualityFileSize(source),uploadBytes:readQualityFileSize(uploadUri),
    });
    return {...normalized,uri:source,originalUri:source,localUri:source,uploadUri,mimeType:"image/jpeg",name:withPhotoExtension(normalized.name,"jpg")};
  }
  const extension=inferred==="image/png"?"png":"jpg";
  const name=withPhotoExtension(normalized.name,extension);
  const result={...normalized,uri:source,originalUri:source,localUri:source,name,mimeType:inferred};
  if(__DEV__ && inferred!==normalized.mimeType)console.debug("[quality-sync] repaired queued photo metadata",{
    mutationId:result.id,projectId,photoType:role,filename:name,previousMimeType:normalized.mimeType,mimeType:inferred,
    extension,fileExists:offlineFileExists(source),fileSize:readQualityFileSize(source),
  });
  return result;
}

function withPhotoExtension(name:string,extension:"jpg"|"png"){
  const stem=name.replace(/\.[^.]+$/,"" )||"quality-evidence";
  return `${stem}.${extension}`;
}

function qualityUploadValidationFailure(input:{projectId:string;towerId:string;photo:LocalQualityPhoto;role:string;size:number}){
  if(!input.projectId)return "Queued photo is missing its project reference.";
  if(!input.towerId)return "Queued photo is missing its tower reference.";
  if(!input.photo.id)return "Queued photo is missing its stable upload identity.";
  if(!["defect_photo","before_photo","after_photo"].includes(input.role))return "Queued photo has an unsupported Before/After type.";
  if(!["image/jpeg","image/png"].includes(input.photo.mimeType))return input.photo.mimeType==="image/heic"||input.photo.mimeType==="image/avif"
    ? "This saved image is HEIC/AVIF. The original is retained, but this server accepts JPEG or PNG evidence only."
    : `Queued photo has unsupported image type (${input.photo.mimeType||"missing MIME type"}).`;
  if(!Number.isSafeInteger(input.size)||input.size<1)return "Queued photo has an invalid file size.";
  return "";
}

async function uploadPhotos({
  projectId,
  towerId,
  revisionId,
  revisionItemId,
  defectId,
  role,
  photos,
}: {
  projectId: string;
  towerId: string;
  revisionId?: string;
  revisionItemId?: string;
  defectId?: string;
  role:
    | "defect_photo"
    | "before_photo"
    | "after_photo";
  photos: LocalQualityPhoto[];
}) {
  if (!photos.length) return;
  const concurrency=3;
  const failures:{id:string;message:string}[] = [];
  await mapWithConcurrency(photos,concurrency,async (photo,index)=>{
      const startedAt=Date.now();
    try {
      photo = await prepareQualityPhotoForUpload(photo, projectId, role);
      // Persist repaired aliases/paths on the mutation array so a network
      // failure can checkpoint the repair for the next retry.
      photos[index]=photo;
      if(await photoDeleted(photo.id))return;
      const receiptKey = `quality:evidence-receipt:${projectId}:${revisionItemId || defectId}:${role}:${photo.id}`;
      if (await getCache<{ id: string }>(receiptKey)) return;
      const fileUri = photo.uploadUri || photo.originalUri || photo.uri;
      const file = new File(fileUri);
      if (!file.exists || file.size < 1 || !Number.isSafeInteger(file.size)) throw new Error("Local evidence file could not be found or has no readable size.");
      const validationFailure = qualityUploadValidationFailure({projectId,towerId,photo,role,size:file.size});
      if(validationFailure){
        if(__DEV__)console.warn("[QUALITY SYNC INVALID PHOTO]",{
          mutationId:photo.id,mutationType:role,projectId,towerId,revisionId:revisionId||null,itemId:revisionItemId||null,
          photoType:role,localUri:fileUri,filename:photo.name,mimeType:photo.mimeType,
          fileExists:file.exists,fileSize:file.size,validationFailure,
        });
        throw new Error(validationFailure);
      }
      const uploaded = await uploadQualityPhoto({
      projectId,
      towerId,
      revisionId,
      revisionItemId,
      defectId,
      fileRole: role,
      uri: fileUri,
      name: photo.name,
      mimeType: photo.mimeType,
      capturedAt: photo.capturedAt,
      clientMutationId: photo.id,
      watermarkPosition: photo.watermarkPosition,
      evidencePhase: role === "after_photo" ? "AFTER" : String(photo.watermarkContext?.phase || "BEFORE"),
      });
      if (!uploaded.file?.id) throw new Error("Evidence upload returned no server file ID.");
      await setCache(receiptKey, uploaded.file);
      await setCache(`quality:photo-server:${photo.id}`,{...uploaded.file,project_id:projectId,revision_id:revisionId,revision_item_id:revisionItemId});
      logMobilePerf("quality.photo.upload",{module:"quality",operation:"quality.photo.upload",projectId,recordId:revisionItemId||defectId||null,phase:role,durationMs:Date.now()-startedAt,outcome:"success"});
    }catch(error){
      const message=error instanceof Error?error.message:"Quality photo upload failed.";
      failures.push({id:photo.id,message});
      if(__DEV__)console.warn("[QUALITY SYNC INVALID PHOTO]",{
        mutationId:photo.id,mutationType:role,projectId,towerId,revisionId:revisionId||null,itemId:revisionItemId||null,
        photoType:role,localUri:photo.originalUri||photo.uri,filename:photo.name,mimeType:photo.mimeType,
        fileExists:offlineFileExists(photo.originalUri||photo.uri),fileSize:readQualityFileSize(photo.originalUri||photo.uri),
        validationFailure:message,
      });
      logMobilePerf("quality.photo.upload",{module:"quality",operation:"quality.photo.upload",projectId,recordId:revisionItemId||defectId||null,phase:role,durationMs:Date.now()-startedAt,outcome:"failure",errorCategory:"upload_failed"});
    }
  });
  if(failures.length)throw new Error(`${failures.length} of ${photos.length} Quality photos failed. ${failures[0].message} Successful photos remain saved; retry the failed queue item.`);

  // Cleanup happens only after the whole operation and workspace reconciliation.
}

async function syncDefect(
  payload: OfflineDefectCreate,
) {
  const known=(await getCache<{id:string}>(`quality:defect-mapping:${payload.projectId}:${payload.clientMutationId}`))?.value;
  const result = known ? {defect:known} : await apiJson<{
    defect: { id: string };
  }>(
    "/api/mobile/quality/defects",
    {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        source:"mobile",
        photos: undefined,
      }),
    },
  );
  if(!result.defect?.id) throw new Error("Defect create did not return its server ID.");
  await setCache(`quality:defect-mapping:${payload.projectId}:${payload.clientMutationId}`,result.defect);
  await uploadPhotos({
    projectId: payload.projectId,
    towerId: payload.towerId,
    defectId: result.defect.id,
    role: "defect_photo",
    photos: payload.photos,
  });
  try { await refreshQualityDefectDetail(payload.projectId,result.defect.id); }
  catch (error) { if (__DEV__) console.warn("Defect synced; cached mapping retained",error instanceof Error?error.message:"Detail refresh deferred"); }
}

async function createRevisionItem(
  payload: OfflineRevisionItemCreate,
) {
  const workspaces = await listRevisionWorkspaces(payload.projectId);
  if(workspaces.some(row=>(row.serverRevisionId===payload.revisionId || row.routeKey===payload.revisionId) && row.reconciledFindingIds?.includes(payload.clientMutationId)))return;
  const known = workspaces.find(row => row.serverRevisionId === payload.revisionId || row.routeKey === payload.revisionId)?.serverItems?.[payload.clientMutationId] || (await getCache<{ id: string; fli_number: string | null; item_number?: number | null }>(`quality:item-mapping:${payload.projectId}:${payload.clientMutationId}`))?.value;
  const result = known ? { item: known } : await apiJson<{
    item: { id: string; fli_number: string | null; item_number?: number | null };
  }>(
    `/api/mobile/quality/revisions/${encodeURIComponent(payload.revisionId)}/items`,
    {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        beforePhotos: undefined,
        afterPhotos: undefined,
      }),
    },
  );

  if (!result.item?.id || !result.item.fli_number || !result.item.item_number) throw new Error("Finding creation returned no canonical server FLI.");
  await setCache(`quality:item-mapping:${payload.projectId}:${payload.clientMutationId}`, result.item);
  // Commit mapping before evidence: retries after a crash reuse this exact FLI.
  for (const workspace of await listRevisionWorkspaces(payload.projectId)) {
    if (workspace.serverRevisionId === payload.revisionId || workspace.routeKey === payload.revisionId) {
      await saveRevisionWorkspace({ ...workspace, serverItems: { ...workspace.serverItems, [payload.clientMutationId]: result.item } });
    }
  }
  if (__DEV__) console.debug("Quality sync stage", { stage: "finding-mapped-before-evidence", clientMutationId: payload.clientMutationId, serverRevisionId: payload.revisionId, serverItemId: result.item.id, fli: result.item.fli_number });
  await uploadPhotos({
    projectId: payload.projectId,
    towerId: payload.towerId,
    revisionId: payload.revisionId,
    revisionItemId: result.item.id,
    role: "before_photo",
    photos: payload.beforePhotos,
  });

  await uploadPhotos({
    projectId: payload.projectId,
    towerId: payload.towerId,
    revisionId: payload.revisionId,
    revisionItemId: result.item.id,
    role: "after_photo",
    photos: payload.afterPhotos,
  });
  if (payload.status === "Rectified") await apiJson(`/api/mobile/quality/revisions/${encodeURIComponent(payload.revisionId)}/items/${encodeURIComponent(result.item.id)}`, { method: "PATCH", body: JSON.stringify({ expectedVersion: 1, clientMutationId: `${payload.clientMutationId}:complete`, status: "Rectified", rectificationComment: payload.rectificationComment }) });

}

async function syncRevision(
  payload: OfflineRevisionCreate,
) {
  const existingWorkspace = (await listRevisionWorkspaces(payload.projectId)).find(row => row.clientMutationId === payload.clientMutationId);
  const cachedParent = (await getCache<{ id: string; revision_number?: string | null }>(`quality:parent-mapping:${payload.projectId}:${payload.clientMutationId}`))?.value;
  const result = existingWorkspace?.serverRevisionId ? { revision: { id: existingWorkspace.serverRevisionId, revision_number: existingWorkspace.serverRevisionNumber } } : cachedParent ? { revision: cachedParent } : await apiJson<{
    revision: { id: string; revision_number?: string | null };
  }>(
    "/api/mobile/quality/revisions",
    {
      method: "POST",
      body: JSON.stringify({
        ...payload,
        findings: undefined,
        firstFinding: undefined,
      }),
    },
  );

  if (!result.revision?.id) throw new Error("Revision creation returned no server ID.");
  await setCache(`quality:parent-mapping:${payload.projectId}:${payload.clientMutationId}`, result.revision);
  const workspaces = await listRevisionWorkspaces(payload.projectId);
  for (const workspace of workspaces.filter(row => row.clientMutationId === payload.clientMutationId)) {
    await saveRevisionWorkspace({ ...workspace, serverRevisionId: result.revision.id, serverRevisionNumber: result.revision.revision_number });
  }
  const findings =
    payload.findings?.length
      ? payload.findings
      : payload.firstFinding
        ? [payload.firstFinding]
        : [];

  for (const finding of findings) {
    await createRevisionItem({
      ...finding,
      revisionId: result.revision.id,
      projectId: payload.projectId,
      towerId: payload.towerId,
    });
  }
}

async function syncRevisionItemUpdate(
  payload: OfflineRevisionItemUpdate,
) {
  // Save details with the version captured by the editor, never a freshly fetched version.
  // Stable command IDs make both phases safe after an uncertain network response.
  const endpoint=`/api/mobile/quality/revisions/${encodeURIComponent(payload.revisionId)}/items/${encodeURIComponent(payload.itemId)}`;
  const details=await apiJson<{item:{record_version:number}}>(endpoint,{method:"PATCH",body:JSON.stringify({
    expectedVersion:payload.expectedVersion,clientMutationId:`${payload.clientMutationId}:details`,
    leg:payload.leg,assignedFlag:payload.assignedFlag,rectificationComment:payload.rectificationComment,
    towerSegment:payload.towerSegment,memberNumber:payload.memberNumber,memberNumbers:payload.memberNumbers,drawingNumber:payload.drawingNumber,
    operationalDetails:payload.operationalDetails,issueTypeId:payload.issueTypeId,
  })});
  await uploadPhotos({projectId:payload.projectId,towerId:payload.towerId,revisionId:payload.revisionId,revisionItemId:payload.itemId,role:"before_photo",photos:payload.beforePhotos || []});
  await uploadPhotos({projectId:payload.projectId,towerId:payload.towerId,revisionId:payload.revisionId,revisionItemId:payload.itemId,role:"after_photo",photos:payload.afterPhotos});
  const confirmed=await apiJson<{item:QualityRevisionItem}>(endpoint,{method:"PATCH",body:JSON.stringify({expectedVersion:details.item.record_version,clientMutationId:`${payload.clientMutationId}:status`,status:payload.status})});
  if(confirmed.item?.id!==payload.itemId || confirmed.item.status!==payload.status)throw new Error("Finding status update was not confirmed by the server.");
  await applyConfirmedQualityRevisionItem(payload.projectId,payload.revisionId,confirmed.item);

}

async function applyQualityQueueRecord(record: QueueRecord) {
  if(record.kind==="quality_evidence_delete"){await syncQualityPhotoDelete(record.payload as {fileId:string});return;}
  record={...record,payload:await withoutDeletedPhotos(record.payload)};
  const payload = { ...(record.payload as OfflineRevisionItemCreate & OfflineRevisionItemUpdate) };
  const workspaces = await listRevisionWorkspaces(payload.projectId);
  const workspace = workspaces.find(row => row.routeKey === payload.revisionId || row.serverRevisionId === payload.revisionId || row.clientMutationId === payload.clientMutationId);
  const mappedItem = workspace?.serverItems?.[payload.itemId] || (payload.itemId ? (await getCache<{ id: string }>(`quality:item-mapping:${payload.projectId}:${payload.itemId}`))?.value : null);
  if (mappedItem) payload.itemId = mappedItem.id;
  if (payload.itemId?.startsWith("revision-item-") && !mappedItem) throw new DependencyBlockedError("Finding must sync before its rectification.");
  if (payload.revisionId?.startsWith("local-")) {
    if (!workspace?.serverRevisionId) throw new DependencyBlockedError("Parent Revision must sync before its findings.");
    payload.revisionId = workspace.serverRevisionId;
  }
  if (record.kind === "quality_revision_item_update") {
    const dependencies = await queueRows();
    if (dependencies.some(row => row.kind === "quality_revision_item_create" &&
      ((row.payload as OfflineRevisionItemCreate).clientMutationId === (record.payload as OfflineRevisionItemUpdate).itemId ||
       workspace?.serverItems?.[(row.payload as OfflineRevisionItemCreate).clientMutationId]?.id === payload.itemId))) {
      throw new DependencyBlockedError("Finding and Before evidence must sync before its rectification.");
    }
  }
  if (record.kind === "quality_revision_finalise") {
    const dependencies = (await queueRows()).filter(row => row.id !== record.id && row.kind.startsWith("quality_") && ((row.payload as { revisionId?: string }).revisionId === (record.payload as { revisionId: string }).revisionId || (workspace?.clientMutationId && (row.payload as { clientMutationId?: string }).clientMutationId === workspace.clientMutationId)));
    if (dependencies.length || workspace?.findings.length || workspace?.pendingUpdates.length) throw new DependencyBlockedError("Finalisation is waiting for all findings and evidence to sync.");
    const result = await apiJson<{ revision: { finalised_at: string } }>(`/api/quality/revisions/${encodeURIComponent(payload.revisionId)}/finalise`, { method: "POST" });
    if (workspace) await saveRevisionWorkspace({ ...workspace, finalisedAt: result.revision.finalised_at, finaliseRequested: false });
    return;
  }
  if (record.kind === "quality_defect_update") {
    const update=record.payload as OfflineDefectUpdate;
    await uploadPhotos({...update,role:"defect_photo"});
    if(update.patch) await apiJson(`/api/quality/defects/${encodeURIComponent(update.defectId)}`,{method:"PATCH",body:JSON.stringify(update.patch)});
  }
  else if (record.kind === "quality_defect_create") await syncDefect(record.payload as OfflineDefectCreate);
  else if (record.kind === "quality_revision_create") { await syncRevision(record.payload as OfflineRevisionCreate); return; }
  else if (record.kind === "quality_revision_item_create") await createRevisionItem(payload);
  else if (record.kind === "quality_revision_item_update") await syncRevisionItemUpdate(payload);
  else if (record.kind === "quality_revision_evidence_upload") {
    const evidence = record.payload as OfflineRevisionEvidenceUpload;
    await uploadPhotos({projectId:evidence.projectId,towerId:evidence.towerId,revisionId:evidence.revisionId,revisionItemId:evidence.itemId,role:evidence.role,photos:evidence.photos});
    return;
  }
  else throw new Error(`Unsupported Quality queue item: ${record.kind}`);
  if (workspace) await saveRevisionWorkspace({ ...workspace,
    reconciledFindingIds: [...(workspace.reconciledFindingIds || []), payload.clientMutationId],
    reconciledUpdateKeys: [...(workspace.reconciledUpdateKeys || []), ...workspace.pendingUpdates.filter(row => row.itemId === (record.payload as OfflineRevisionItemUpdate).itemId && (!payload.workspaceCreatedAt || row.createdAt === payload.workspaceCreatedAt)).map(row => `${row.itemId}:${row.createdAt}`)],
    findings: workspace.findings.filter(row => row.clientMutationId !== payload.clientMutationId),
    pendingUpdates: workspace.pendingUpdates.filter(row => row.itemId !== (record.payload as OfflineRevisionItemUpdate).itemId || (payload.workspaceCreatedAt && row.createdAt !== payload.workspaceCreatedAt)),
  });
  // Files are cleaned by SyncContext only after queue deletion succeeds.
}
export async function cleanupQualityRecord(record: QueueRecord) {
  const photos: LocalQualityPhoto[] = [];
  function collect(value: unknown) {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(collect); return; }
    const row = value as Record<string, unknown>;
    if (typeof row.uri === "string" && typeof row.mimeType === "string") photos.push(row as LocalQualityPhoto);
    else Object.values(row).forEach(collect);
  }
  collect(record.payload);
  const referenced = new Set<string>();
  const findReferences = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(findReferences); return; }
    const row = value as Record<string, unknown>;
    if (typeof row.uri === "string") referenced.add(row.uri);
    else Object.values(row).forEach(findReferences);
  };
  (await queueRows()).forEach(row => findReferences(row.payload));
  const projectId=(record.payload as {projectId?:string}).projectId;
  if(projectId) (await listRevisionWorkspaces(projectId)).forEach(row=>findReferences([row.findings,row.pendingUpdates]));
  const removable=photos.filter(photo=>!referenced.has(photo.uri));
  for(const photo of removable) {
    const cached=(await getCache<LocalQualityPhoto>(`quality:photo-annotation:${photo.id}`))?.value;
    if(cached) await cleanupQualityPhotos([cached]);
    await removeCache(`quality:photo-annotation:${photo.id}`);
  }
  await cleanupQualityPhotos(removable);
}

export async function syncQualityQueueRecord(record: QueueRecord) {
  // Photo-only uploads do not mutate workflow state and must be able to use
  // the bounded upload pool instead of being serialized by the mutation lock.
  return record.kind === "quality_revision_evidence_upload"
    ? syncQualityRecord(record)
    : withQualityOperation(()=>syncQualityRecord(record));
}
async function syncQualityRecord(record:QueueRecord) {
  const payload = record.payload as Partial<OfflineRevisionItemUpdate>;
  const startedAt = Date.now();
  const workspace = (await listRevisionWorkspaces(payload.projectId || "")).find(row => row.routeKey === payload.revisionId || row.serverRevisionId === payload.revisionId || row.clientMutationId === payload.clientMutationId);
  if(payload.projectId && await revisionDeletion(payload.projectId,payload.revisionId,payload.clientMutationId,workspace?.routeKey,workspace?.serverRevisionId,workspace?.clientMutationId))return;
  if(record.kind==="quality_revision_item_create" && workspace?.reconciledFindingIds?.includes(payload.clientMutationId || ""))return;
  const details = { operation: record.kind, clientMutationId: payload.clientMutationId || record.id, localRevisionId: payload.revisionId || workspace?.routeKey, serverRevisionId: workspace?.serverRevisionId, localItemId: payload.itemId, serverItemId: workspace?.serverItems?.[payload.itemId || payload.clientMutationId || ""]?.id, retryCount: record.attempts };
  if (__DEV__) console.debug("Quality sync operation", { ...details, stage: "start" });
  try {
    await applyQualityQueueRecord(record);
    const current = (await listRevisionWorkspaces(payload.projectId || "")).find(row => row.routeKey === payload.revisionId || row.serverRevisionId === payload.revisionId || row.clientMutationId === payload.clientMutationId);
    const revisionId = current?.serverRevisionId || payload.revisionId;
    if (payload.projectId && revisionId && !revisionId.startsWith("local-")) {
      try {
        const itemId = record.kind === "quality_revision_item_create" ? current?.serverItems?.[payload.clientMutationId || ""]?.id : payload.itemId;
        if (["quality_revision_item_update", "quality_revision_item_create", "quality_revision_evidence_upload", "quality_evidence_delete"].includes(record.kind) && itemId) {
          await reconcileQualityRevisionItem(payload.projectId, revisionId, itemId);
        } else if (["quality_revision_create", "quality_revision_finalise"].includes(record.kind)) {
          await refreshQualityRevisionDetail(payload.projectId, revisionId, "mutation_reconcile");
        }
      } catch (error) { if (__DEV__) console.warn("Quality sync confirmed; targeted reconciliation deferred", error instanceof Error ? error.message : "Refresh unavailable"); }
    }
    if (__DEV__) console.debug("Quality sync operation", { ...details, stage: "complete", durationMs: Date.now() - startedAt });
  } catch (error) {
    if (__DEV__) console.warn("Quality sync operation", { ...details, stage: "failed", durationMs: Date.now() - startedAt, error: error instanceof Error ? error.message : "Quality sync failed" });
    throw error;
  }
}
