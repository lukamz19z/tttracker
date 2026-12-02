/* eslint-disable @next/next/no-img-element */
"use client";
import { sourceDateDisplay, sourceDateToDb } from "@/lib/quality/punchlist-import-values";
import { qualityJsonResponse } from "@/lib/quality/http-response";
import { qualityCaptureLabel } from "@/lib/quality/date-time";
import { uploadBrowserEvidence, emptyCaptureDetails, type CaptureDetails } from "@/lib/quality/browser-evidence";
import EvidenceCaptureFields from "@/components/quality/EvidenceCaptureFields";
import { QualityLegCheckboxes } from "@/components/quality/QualityLegCheckboxes";
import { revisionEvidenceState } from "@/lib/quality/revision-evidence-state";
import { qualityDisplayName } from "@/lib/quality/display-name";
import { OperationalDetailEditor } from "@/components/quality/OperationalDetailEditor";
import { populatedDetailEntries, type DetailSchema, type DetailValues } from "@/lib/quality/operational-details";

import {
  Camera,
  BarChart3,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  FileCheck2,
  FileText,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import PunchlistImport from "@/components/quality/PunchlistImport";
import { useAccess } from "@/components/access/access-provider";
import { qualityItemMatches } from "@/lib/quality/punchlist";
import { buildRevisionStats, keepAvailableOptions, type RevisionStatRow } from "@/lib/quality/revision-stats";
import { punchlistFilterSection } from "@/lib/quality/punchlist";
import { normalizeQualityLegAssignment, qualityLegIncludes, qualityLegLabel } from "@/lib/quality/leg";
import IssueTypeManager from "@/components/quality/IssueTypeManager";
import RevisionNotificationManager from "@/components/quality/RevisionNotificationManager";
import TowerMemberFields, { type TowerMaterialMember } from "@/components/quality/TowerMemberFields";
import { MemberMarksField } from "@/components/quality/MemberMarksField";
import { memberMarksFromRecord, normalizeMemberMarks } from "@/lib/quality/member-marks";
import TowerHeader from "@/components/towers/TowerHeader";
import { createSupabaseBrowser } from "@/lib/supabase";

type TowerRow = {
  id: string;
  name?: string | null;
  [key: string]: unknown;
};

type ProjectRow = {
  timezone?: string | null;
  id: string;
  name?: string | null;
  project_number?: string | null;
};

type IssueType = {
  id: string;
  applies_to: "defect" | "revision" | "both";
  name: string;
  active: boolean;
  sort_order: number;
  detail_schema?: DetailSchema | null;
};

type RevisionRow = {
  source_type?: string | null;
  id: string;
  project_id: string;
  tower_id: string;
  sequence_no: number | null;
  fli_number: string;
  revision_number?: string | null;
  inspection_stage: "Post Assembly" | "Post Erection" | "Other";
  inspection_date: string;
  client_inspector: string | null;
  client_company: string | null;
  client_reference: string | null;
  notes: string | null;
  status: "Draft" | "In Progress" | "Ready for Review" | "Closed";
  created_by_label: string | null;
  completed_by_label: string | null;
  completed_at: string | null;
  pdf_revision: number;
  latest_pdf_file_id: string | null;
  created_at: string;
  updated_at: string;
};

type RevisionItem = {
  source_payload?: Record<string, unknown> | null;
  inspector_name?: string | null;
  imported_by_label?: string | null;
  record_version?: number;
  source_type?: string | null;
  external_reference?: string | null;
  source_date?: string | null;
  inspector_comment?: string | null;
  leg?: string | null;
  assigned_flag?: string | null;
  id: string;
  revision_id: string;
  project_id: string;
  tower_id: string;
  item_number: number;
  fli_number?: string | null;
  issue_type_id: string | null;
  other_issue_text: string | null;
  tower_segment: string | null;
  member_number: string | null;
  member_numbers?: string[] | null;
  drawing_number: string | null;
  finding: string;
  rectification_comment: string | null;
  status: "Open" | "Rectified" | "Verified";
  before_taken_at: string | null;
  before_taken_by_label: string | null;
  after_taken_at: string | null;
  after_taken_by_label: string | null;
  sort_order: number;
  operational_details?: DetailValues | null;
  created_at: string;
};

type QualityFile = {
  evidence_metadata?: {capturedBy?:string;capturedDate?:string} | null;
  deletion_pending?: boolean;
  is_outdated?: boolean;
  id: string;
  revision_id: string | null;
  revision_item_id: string | null;
  file_role: "before_photo" | "after_photo" | "supporting" | "revision_pdf";
  file_name: string;
  mime_type: string | null;
  captured_at: string | null;
  uploaded_by_label: string | null;
  created_at: string;
};

type RectifyPreview = {
  revisionId: string;
  canExecute: boolean;
  lockedReason: string | null;
  counts: { eligible: number; alreadyRectified: number; alreadyRectifiedMetadataComplete: number; verified: number; noEvidence: number; beforeOnly: number; afterOnly: number; skipped: number; metadataRepairCandidates: number; metadataRepairable: number; metadataLocked: number; metadataUnavailable: number };
  eligibleItems: Array<{ id: string; fli: string }>;
  metadataRepairItems: Array<{ id: string; fli: string; status: string; fields: string[]; missingFields: string[]; repairable: boolean }>;
  skippedItems: Array<{ id: string; fli: string; reason: string }>;
};

type RevisionDraft = {
  inspection_stage: RevisionRow["inspection_stage"];
  inspection_date: string;
  client_inspector: string;
  client_company: string;
  client_reference: string;
  notes: string;
};

type FindingDraft = {
  clientMutationId?: string;
  revision_id: string;
  issue_type_id: string;
  other_issue_text: string;
  tower_segment: string;
  member_number: string;
  member_numbers: string[];
  drawing_number: string;
  leg: string | null;
  finding: string;
  rectification_comment: string;
  operational_details: DetailValues;
  beforeFiles: File[];
  afterFiles: File[];
};

type FindingEdit = {
  expectedVersion?: number;
  clientMutationId: string;
  id: string;
  revision_id: string;
  issue_type_id: string;
  other_issue_text: string;
  tower_segment: string;
  member_number: string;
  member_numbers: string[];
  drawing_number: string;
  leg: string | null;
  finding: string;
  rectification_comment: string;
  operational_details: DetailValues;
  status: RevisionItem["status"];
};

type EvidenceView = {
  capturedBy?:string; capturedDate?:string;
  recordedAt?: string | null;
  id: string;
  name: string;
  role: "before_photo" | "after_photo";
  url: string;
  capturedAt: string | null;
  uploadedBy: string | null;
  missingMessage?: string;
};

function today() {
  const value = new Date();
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function rectCode(revision: RevisionRow) {
  return revision.revision_number?.trim() || revision.fli_number?.trim() ||
    `RECT-${String(Number(revision.sequence_no ?? 1)).padStart(2, "0")}`;
}

function fliCode(item: RevisionItem) {
  return item.fli_number?.trim() ||
    `FLI-${String(Number(item.item_number ?? 1)).padStart(3, "0")}`;
}

const BLANK_REVISION: RevisionDraft = {
  inspection_stage: "Post Erection",
  inspection_date: sourceDateDisplay(today()),
  client_inspector: "",
  client_company: "",
  client_reference: "",
  notes: "",
};

const BLANK_FINDING: FindingDraft = {
  revision_id: "",
  issue_type_id: "",
  other_issue_text: "",
  tower_segment: "",
  member_number: "",
  member_numbers: [],
  drawing_number: "",
  leg: null,
  finding: "",
  rectification_comment: "",
  operational_details: {},
  beforeFiles: [],
  afterFiles: [],
};

function prettyDate(value: string | null | undefined) {
  if (!value) return "-";
  return sourceDateDisplay(value);
}

function revisionStatusClasses(status: RevisionRow["status"]) {
  if (status === "Closed") return "bg-emerald-100 text-emerald-700";
  if (status === "Ready for Review") return "bg-blue-100 text-blue-700";
  if (status === "In Progress") return "bg-amber-100 text-amber-700";
  return "bg-slate-100 text-slate-700";
}

function itemStatusClasses(status: RevisionItem["status"]) {
  if (status === "Verified") return "bg-emerald-100 text-emerald-700";
  if (status === "Rectified") return "bg-blue-100 text-blue-700";
  return "bg-rose-100 text-rose-700";
}

export default function TowerRevisionsPage() {
  const params = useParams();
  const projectId = params.projectId as string;
  const towerId = params.towerId as string;
  const supabase = useMemo(() => createSupabaseBrowser(), []);

  const [tower, setTower] = useState<TowerRow | null>(null);
  const [project, setProject] = useState<ProjectRow | null>(null);
  const [latestDate, setLatestDate] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<RevisionRow[]>([]);
  const [items, setItems] = useState<RevisionItem[]>([]);
  const [files, setFiles] = useState<QualityFile[]>([]);
  const [issueTypes, setIssueTypes] = useState<IssueType[]>([]);
  const [towerMembers, setTowerMembers] = useState<TowerMaterialMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);

  const [revisionModalOpen, setRevisionModalOpen] = useState(false);
  const [revisionDraft, setRevisionDraft] = useState<RevisionDraft>(BLANK_REVISION);
  const [revisionSaving, setRevisionSaving] = useState(false);
  const [issueManagerOpen, setIssueManagerOpen] = useState(false);
  const [notificationManagerOpen, setNotificationManagerOpen] = useState(false);

  const [findingDraft, setFindingDraft] = useState<FindingDraft | null>(null);
  const [findingSaving, setFindingSaving] = useState(false);
  const [findingEdit, setFindingEdit] = useState<FindingEdit | null>(null);
  const [findingEditSaving, setFindingEditSaving] = useState(false);
  const [rectifyPreview, setRectifyPreview] = useState<RectifyPreview | null>(null);
  const [rectifyPreviewLoading, setRectifyPreviewLoading] = useState(false);
  const [rectifySaving, setRectifySaving] = useState(false);

  const [evidenceItem, setEvidenceItem] = useState<RevisionItem | null>(null);
  const { can } = useAccess();
  const [importOpen,setImportOpen]=useState(false);
  const [itemSearch,setItemSearch]=useState(""),[itemStatus,setItemStatus]=useState("All"),[itemSource,setItemSource]=useState("All"),[itemSection,setItemSection]=useState(""),[itemIssue,setItemIssue]=useState(""),[itemLeg,setItemLeg]=useState("");
  const [statsOpen,setStatsOpen]=useState(false);
  const [statsRevisionId,setStatsRevisionId]=useState("");
  const [additionalConfirmed,setAdditionalConfirmed]=useState(false);
  const [evidenceViews, setEvidenceViews] = useState<EvidenceView[]>([]);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceUploading, setEvidenceUploading] = useState<string | null>(null);
  const [capture,setCapture]=useState(emptyCaptureDetails);
  const [actionComment,setActionComment]=useState("");
  const [preview, setPreview] = useState<EvidenceView | null>(null);
  const [fullPreviewUrl,setFullPreviewUrl]=useState("");

  const apiFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) throw new Error("Your session has expired. Please sign in again.");
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${session.access_token}`);
      return fetch(input, { ...init, headers, cache: "no-store" });
    },
    [supabase],
  );

  const load = useCallback(async () => {
    setLoading(true);
    const [projectRes, towerRes, docketRes, revisionRes, itemRes, fileRes, issueRes, memberRes] = await Promise.all([
      supabase.from("projects").select("id,name,project_number,timezone").eq("id", projectId).single(),
      supabase.from("towers").select("*").eq("id", towerId).single(),
      supabase
        .from("tower_daily_dockets")
        .select("docket_date")
        .eq("tower_id", towerId)
        .is("deleted_at", null)
        .order("docket_date", { ascending: false })
        .limit(1),
      supabase
        .from("tower_revisions")
        .select("*")
        .eq("project_id", projectId)
        .eq("tower_id", towerId)
        .order("created_at", { ascending: false }),
      supabase
        .from("tower_revision_items")
        .select("*")
        .eq("project_id", projectId)
        .eq("tower_id", towerId)
        .order("sort_order")
        .order("item_number"),
      supabase
        .from("tower_quality_files")
        .select("id,revision_id,revision_item_id,file_role,file_name,mime_type,captured_at,uploaded_by_label,created_at,evidence_metadata,deletion_pending,is_outdated").eq("deletion_pending",false)
        .eq("project_id", projectId)
        .eq("tower_id", towerId)
        .order("created_at"),
      supabase
        .from("project_field_issue_types")
        .select("id,applies_to,name,active,sort_order,detail_schema")
        .eq("project_id", projectId)
        .order("sort_order")
        .order("name"),
      supabase
        .from("tower_material_members")
        .select("id,tower_id,bundle_reference,drawing_number,mark_no,qty_per_tower,section,tower_segment")
        .eq("tower_id", towerId)
        .order("tower_segment")
        .order("mark_no"),
    ]);

    if (towerRes.error) console.error(towerRes.error);
    if (revisionRes.error) console.error(revisionRes.error);
    if (itemRes.error) console.error(itemRes.error);
    if (fileRes.error) console.error(fileRes.error);
    if (issueRes.error) console.error(issueRes.error);
    if (memberRes.error) console.error("Tower member load error", memberRes.error);

    setProject((projectRes.data as ProjectRow | null) ?? null);
    setTower((towerRes.data as TowerRow | null) ?? null);
    setLatestDate(docketRes.data?.[0]?.docket_date ?? null);
    setRevisions((revisionRes.data ?? []) as RevisionRow[]);
    setItems((itemRes.data ?? []) as RevisionItem[]);
    setFiles((fileRes.data ?? []) as QualityFile[]);
    setIssueTypes((issueRes.data ?? []) as IssueType[]);
    setTowerMembers((memberRes.data ?? []) as TowerMaterialMember[]);
    setLoading(false);
  }, [projectId, supabase, towerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const revisionIssueTypes = useMemo(() => {
    const seen = new Set<string>();
    return issueTypes.filter((item) => {
      if (!item.active || !["revision", "both"].includes(item.applies_to)) return false;
      const key = item.name.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [issueTypes]);

  const issueName = useCallback(
    (id: string | null, otherIssueText?: string | null) =>
      (id ? issueTypes.find((item) => item.id === id)?.name : null) ||
      otherIssueText?.trim() ||
      "Other",
    [issueTypes],
  );

  const towerItems = useMemo(() => items.filter(item => item.tower_id === towerId), [items,towerId]);
  const sectionOptions = useMemo(() => {
    const base=towerItems.filter(item=>qualityItemMatches(item,itemSearch,itemStatus,itemSource) && (!itemIssue || item.issue_type_id===itemIssue));
    const counts=new Map<string,number>();for(const item of base){const section=punchlistFilterSection(item);if(section)counts.set(section,(counts.get(section)||0)+1);}
    const values=new Set([...towerItems.map(punchlistFilterSection).filter(Boolean),...(itemSection?[itemSection]:[])]);
    return keepAvailableOptions([...values].sort((a,b)=>a.localeCompare(b,undefined,{numeric:true})).map(value=>({value,label:value,count:counts.get(value)||0})),itemSection);
  },[towerItems,itemSearch,itemStatus,itemSource,itemIssue,itemSection]);
  const issueOptions = useMemo(() => {
    const base=towerItems.filter(item=>qualityItemMatches(item,itemSearch,itemStatus,itemSource) && (!itemSection || punchlistFilterSection(item)===itemSection));
    const counts=new Map<string,number>();for(const item of base){const key=item.issue_type_id||`text:${item.other_issue_text?.trim()||"Other"}`;counts.set(key,(counts.get(key)||0)+1);}
    const labels=new Map<string,string>();for(const type of issueTypes.filter(type=>["revision","both"].includes(type.applies_to)))labels.set(type.id,type.name);for(const item of towerItems){if(!item.issue_type_id)labels.set(`text:${item.other_issue_text?.trim()||"Other"}`,item.other_issue_text?.trim()||"Other");else if(!labels.has(item.issue_type_id))labels.set(item.issue_type_id,issueName(item.issue_type_id,item.other_issue_text));}
    if(itemIssue&&!labels.has(itemIssue))labels.set(itemIssue,itemIssue);
    return keepAvailableOptions([...labels].map(([value,label])=>({value,label,count:counts.get(value)||0})).sort((a,b)=>a.label.localeCompare(b.label,undefined,{numeric:true})),itemIssue);
  },[towerItems,itemSearch,itemStatus,itemSource,itemSection,itemIssue,issueTypes,issueName]);
  const legCounts = useMemo(() => {
    const base=towerItems.filter(item=>qualityItemMatches(item,itemSearch,itemStatus,itemSource) && (!itemSection || punchlistFilterSection(item)===itemSection) && (!itemIssue || (item.issue_type_id || `text:${item.other_issue_text?.trim()||"Other"}`)===itemIssue));
    const counts:Record<string,number>={A:0,B:0,C:0,D:0,__none__:0};
    for(const item of base){let assignment:string|null=null;try{assignment=normalizeQualityLegAssignment(item.leg);}catch{continue;}if(!assignment){counts.__none__++;continue;}for(const leg of assignment)counts[leg]++;}
    return counts;
  },[towerItems,itemSearch,itemStatus,itemSource,itemSection,itemIssue]);
  const statsRevisionItems = useMemo(() => items.filter(item=>item.tower_id===towerId && item.revision_id===statsRevisionId), [items,towerId,statsRevisionId]);
  const statsRevision = revisions.find(revision=>revision.id===statsRevisionId) || null;
  const revisionStats = useMemo(() => buildRevisionStats(statsRevisionItems, issueTypes), [statsRevisionItems,issueTypes]);

  const itemMatchesFilters = useCallback((item:RevisionItem) => qualityItemMatches(item,itemSearch,itemStatus,itemSource) && (!itemSection || punchlistFilterSection(item)===itemSection) && (!itemIssue || (item.issue_type_id || `text:${item.other_issue_text?.trim()||"Other"}`)===itemIssue) && (!itemLeg || (itemLeg==="__none__" ? !item.leg : qualityLegIncludes(item.leg,itemLeg))),[itemSearch,itemStatus,itemSource,itemSection,itemIssue,itemLeg]);

  const itemsByRevision = useMemo(() => {
    const map = new Map<string, RevisionItem[]>();
    items.forEach((item) => {
      const list = map.get(item.revision_id) ?? [];
      list.push(item);
      map.set(item.revision_id, list);
    });
    return map;
  }, [items]);

  const filesByItem = useMemo(() => {
    const map = new Map<string, QualityFile[]>();
    files.forEach((file) => {
      if (!file.revision_item_id) return;
      const list = map.get(file.revision_item_id) ?? [];
      list.push(file);
      map.set(file.revision_item_id, list);
    });
    return map;
  }, [files]);

  const pdfsByRevision = useMemo(() => {
    const map = new Map<string, QualityFile[]>();
    files
      .filter((file) => file.file_role === "revision_pdf" && file.revision_id)
      .forEach((file) => {
        const list = map.get(file.revision_id!) ?? [];
        list.push(file);
        map.set(file.revision_id!, list);
      });
    return map;
  }, [files]);

  const stats = useMemo(() => {
    const openFindings = items.filter((item) => item.status === "Open").length;
    const rectified = items.filter((item) => item.status === "Rectified").length;
    const closed = revisions.filter((revision) => revision.status === "Closed").length;
    return { revisions: revisions.length, openFindings, rectified, closed };
  }, [items, revisions]);

  function isHeic(file: File) {
    const name = file.name.toLowerCase();
    return file.type === "image/heic" || file.type === "image/heif" || name.endsWith(".heic") || name.endsWith(".heif");
  }

  async function normalisePhoto(file: File) {
    if (!isHeic(file)) return file;
    const heic2anyModule = await import("heic2any");
    const converted = await heic2anyModule.default({ blob: file, toType: "image/jpeg", quality: 0.9 });
    const blob = Array.isArray(converted) ? converted[0] : converted;
    return new File([blob], file.name.replace(/\.hei[cf]$/i, ".jpg"), {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  }

  async function uploadFindingPhotos({
    revisionId,
    itemId,
    role,
    selectedFiles,
    captureDetails=emptyCaptureDetails,
  }: {
    revisionId: string;
    itemId: string;
    role: "before_photo" | "after_photo";
    selectedFiles: File[];
    captureDetails?: CaptureDetails;
  }) {
    for (const original of selectedFiles) {
      const file = await normalisePhoto(original);
      await uploadBrowserEvidence(apiFetch,file,{projectId,towerId,revisionId,revisionItemId:itemId,fileRole:role},captureDetails,project?.timezone);
    }
  }

  async function createRevision() {
    const inspectionDate=sourceDateToDb(revisionDraft.inspection_date);
    if(!inspectionDate){setMessage({tone:"error",text:"Inspection date must be DD/MM/YYYY."});return;}
    setRevisionSaving(true);
    setMessage(null);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const label = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email || "Unknown User";
      void user;
      void label;
      const response = await apiFetch("/api/quality/revisions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          towerId,
          additionalRectConfirmed: additionalConfirmed,
          inspectionStage: revisionDraft.inspection_stage,
          inspectionDate,
          clientInspector: revisionDraft.client_inspector.trim() || null,
          clientCompany: revisionDraft.client_company.trim() || null,
          clientReference: revisionDraft.client_reference.trim() || null,
          notes: revisionDraft.notes.trim() || null,
        }),
      });
      const payload = (await response.json()) as { revision?: RevisionRow; error?: string };
      if (!response.ok || !payload.revision) throw new Error(payload.error || "Revision could not be created.");
      const data = payload.revision;
      setRevisionDraft(BLANK_REVISION);
      setRevisionModalOpen(false);
      setExpanded((current) => new Set(current).add(data.id));
      setMessage({ tone: "success", text: `${rectCode(data)} created.` });
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Revision could not be created." });
    } finally {
      setRevisionSaving(false);
    }
  }

  function openFinding(revisionId: string) {
    setFindingDraft({ ...BLANK_FINDING, revision_id: revisionId, clientMutationId: crypto.randomUUID() });
  }

  async function saveFinding() {
    if (!findingDraft) return;

    if (!findingDraft.issue_type_id) {
      setMessage({ tone: "error", text: "Select a common issue or choose Other." });
      return;
    }

    const isOtherIssue = findingDraft.issue_type_id === "__other__";
    if (isOtherIssue && !findingDraft.other_issue_text.trim()) {
      setMessage({ tone: "error", text: "Enter the issue details for Other." });
      return;
    }

    setFindingSaving(true);
    setMessage(null);
    try {
      const response=await apiFetch(`/api/quality/revisions/${encodeURIComponent(findingDraft.revision_id)}/items`,{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({
          clientMutationId:findingDraft.clientMutationId,
          issueTypeId:isOtherIssue?null:findingDraft.issue_type_id,
          otherIssueText:isOtherIssue?findingDraft.other_issue_text:null,
          leg:findingDraft.leg,
          towerSegment:findingDraft.tower_segment,memberNumber:findingDraft.member_numbers[0] || null,memberNumbers:findingDraft.member_numbers,
          drawingNumber:findingDraft.drawing_number,finding:findingDraft.finding,
          rectificationComment:findingDraft.rectification_comment,
          operationalDetails:findingDraft.operational_details,
        }),
      });
      const text=await response.text();
      if(!response.headers.get("content-type")?.includes("application/json"))throw new Error(`Finding service returned HTTP ${response.status} instead of JSON.`);
      const result=JSON.parse(text);
      if(!response.ok || !result.item?.id)throw new Error(result.error || "Finding could not be saved.");
      const data=result.item as RevisionItem;
      if (findingDraft.beforeFiles.length) {
        await uploadFindingPhotos({
          revisionId: findingDraft.revision_id,
          itemId: data.id,
          role: "before_photo",
          selectedFiles: findingDraft.beforeFiles,
        });
      }
      if (findingDraft.afterFiles.length) {
        await uploadFindingPhotos({
          revisionId: findingDraft.revision_id,
          itemId: data.id,
          role: "after_photo",
          selectedFiles: findingDraft.afterFiles,
        });
      }

      setFindingDraft(null);
      setMessage({ tone: "success", text: `${fliCode(data as RevisionItem)} added.` });
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Finding could not be saved." });
    } finally {
      setFindingSaving(false);
    }
  }

  function editFinding(item: RevisionItem) {
    setFindingEdit({
      expectedVersion:item.record_version, clientMutationId:crypto.randomUUID(),
      id: item.id,
      revision_id: item.revision_id,
      issue_type_id: item.issue_type_id || "__other__",
      other_issue_text: item.other_issue_text || "",
      tower_segment: item.tower_segment || "",
      member_number: item.member_number || "",
      member_numbers: memberMarksFromRecord(item),
      drawing_number: item.drawing_number || "",
      leg: item.leg || null,
      finding: item.finding,
      rectification_comment: item.rectification_comment || "",
      operational_details: item.operational_details || {},
      status: item.status,
    });
  }

  async function saveFindingEdit(markRectified=false) {
    if (!findingEdit) return;

    if (!findingEdit.issue_type_id) {
      setMessage({ tone: "error", text: "Select a common issue or choose Other." });
      return;
    }

    const isOtherIssue = findingEdit.issue_type_id === "__other__";
    if (isOtherIssue && !findingEdit.other_issue_text.trim()) {
      setMessage({ tone: "error", text: "Enter the issue details for Other." });
      return;
    }

    setFindingEditSaving(true);
    try {
      const response=await apiFetch(`/api/quality/revisions/${findingEdit.revision_id}/items/${findingEdit.id}`,{
        method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({
          expectedVersion:findingEdit.expectedVersion,clientMutationId:findingEdit.clientMutationId,
          issueTypeId:isOtherIssue?null:findingEdit.issue_type_id,otherIssueText:isOtherIssue?findingEdit.other_issue_text:null,
          leg:findingEdit.leg,
          towerSegment:findingEdit.tower_segment,memberNumber:findingEdit.member_numbers[0] || null,memberNumbers:findingEdit.member_numbers,drawingNumber:findingEdit.drawing_number,
          finding:findingEdit.finding,rectificationComment:findingEdit.rectification_comment,operationalDetails:findingEdit.operational_details,status:markRectified?"Rectified":findingEdit.status,
        }),
      });
      const result=await response.json();if(!response.ok)throw new Error(result.error || "Finding update failed.");
      setFindingEdit(null);
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Finding could not be updated." });
    } finally {
      setFindingEditSaving(false);
    }
  }

  async function updateRevisionStatus(revision: RevisionRow, status: RevisionRow["status"]) {
    setBusyId(revision.id);
    const update: Record<string, unknown> = { status };
    if (status !== "Closed") {
      update.completed_by = null;
      update.completed_by_label = null;
      update.completed_at = null;
    }
    const { error } = await supabase.from("tower_revisions").update(update).eq("id", revision.id);
    if (error) setMessage({ tone: "error", text: error.message });
    await load();
    setBusyId(null);
  }

  async function submitRevisionForReview(revision: RevisionRow) {
    setBusyId(`submit-${revision.id}`);
    setMessage(null);
    try {
      const finalised = await apiFetch(`/api/quality/revisions/${encodeURIComponent(revision.id)}/finalise`, { method: "POST" });
      if (!finalised.ok) { const detail = await finalised.json(); throw new Error(detail.error || "Revision could not be finalised."); }
      const response = await apiFetch(
        `/api/quality/revisions/${encodeURIComponent(revision.id)}/submit-review`,
        { method: "POST" },
      );
      const payload = (await response.json()) as {
        revision?: RevisionRow;
        notification?: { recipients?: number; warning?: string | null };
        error?: string;
      };
      if (!response.ok || !payload.revision) {
        throw new Error(payload.error || "Revision could not be submitted for review.");
      }

      const recipients = Number(payload.notification?.recipients ?? 0);
      setMessage({
        tone: payload.notification?.warning ? "error" : "success",
        text: `${rectCode(payload.revision)} submitted for review. ${recipients} configured recipient${recipients === 1 ? "" : "s"} notified.${payload.notification?.warning ? ` ${payload.notification.warning}` : ""}`,
      });
      await load();
    } catch (error) {
      setMessage({
        tone: "error",
        text: error instanceof Error ? error.message : "Revision could not be submitted for review.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function deleteRevision(revision: RevisionRow) {
    const confirmation = window.prompt(
      `Delete ${rectCode(revision)}?\n\nThis permanently removes the Revision, all findings, SharePoint evidence and generated PDFs.\n\nType the full Revision number to confirm:`,
    );

    if (confirmation === null) return;

    if (confirmation.trim() !== rectCode(revision)) {
      setMessage({
        tone: "error",
        text: "Revision was not deleted because the confirmation did not match.",
      });
      return;
    }

    setBusyId(`delete-${revision.id}`);
    setMessage(null);

    try {
      const response = await apiFetch(
        `/api/quality/revisions/${encodeURIComponent(revision.id)}`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirm: rectCode(revision),
            projectId,
            towerId,
          }),
        },
      );

      const payload = (await response.json()) as {
        success?: boolean;
        warning?: string | null;
        error?: string;
      };

      if (!response.ok) {
        throw new Error(payload.error || "Revision could not be deleted.");
      }

      setExpanded((current) => {
        const next = new Set(current);
        next.delete(revision.id);
        return next;
      });

      setMessage({
        tone: "success",
        text: payload.warning
          ? `${rectCode(revision)} deleted. ${payload.warning}`
          : `${rectCode(revision)} deleted successfully.`,
      });

      await load();
    } catch (error) {
      setMessage({
        tone: "error",
        text:
          error instanceof Error
            ? error.message
            : "Revision could not be deleted.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function openFile(fileId: string, popup?: Window | null) {
    const response = await apiFetch(`/api/quality/files/${encodeURIComponent(fileId)}/content`);
    if (!response.ok) {
      let text = "Quality file could not be opened.";
      try {
        const payload = (await response.json()) as { error?: string };
        text = payload.error || text;
      } catch {}
      throw new Error(text);
    }
    const url = URL.createObjectURL(await response.blob());
    if (popup) popup.location.href = url;
    else window.location.href = url;
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  async function viewPdf(file: QualityFile) {
    const popup = window.open("", "_blank");
    try {
      await openFile(file.id, popup);
    } catch (error) {
      popup?.close();
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "PDF could not be opened." });
    }
  }

  async function createPdf(revision: RevisionRow) {
    const popup = window.open("", "_blank");
    setBusyId(`pdf-${revision.id}`);
    setMessage(null);
    try {
      const response = await apiFetch(`/api/quality/revisions/${encodeURIComponent(revision.id)}/pdf`, {
        method: "POST",
      });
      const payload = await qualityJsonResponse< {
        error?: string;
        warning?: string;
        report_revision?: number;
        file?: QualityFile;
      }>(response,"Revision PDF service");
      if (!response.ok || !payload.file) throw new Error(payload.error || "Revision PDF could not be created.");
      await load();
      setMessage({
        tone: payload.warning ? "error" : "success",
        text: payload.warning || `${rectCode(revision)}-R${String(payload.report_revision ?? 1).padStart(2, "0")} created and saved to SharePoint.`,
      });
      await openFile(payload.file.id, popup);
    } catch (error) {
      popup?.close();
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Revision PDF could not be created." });
    } finally {
      setBusyId(null);
    }
  }

  function clearEvidence() {
    evidenceViews.forEach((view) => URL.revokeObjectURL(view.url));
    setEvidenceViews([]);
    setPreview(null);
  }

  async function openEvidence(item: RevisionItem) {
    clearEvidence();
    if(evidenceItem?.id!==item.id) {setActionComment(item.rectification_comment || "");setCapture(emptyCaptureDetails);}
    setEvidenceItem(item);
    setEvidenceLoading(true);
    try {
      // Read the current evidence rows directly so the modal always reflects
      // the latest SharePoint uploads, including files added moments ago.
      const { data, error } = await supabase
        .from("tower_quality_files")
        .select(
          "id,revision_id,revision_item_id,file_role,file_name,mime_type,captured_at,uploaded_by_label,created_at,evidence_metadata",
        )
        .eq("deletion_pending",false)
        .eq("revision_item_id", item.id)
        .in("file_role", ["before_photo", "after_photo"])
        .order("created_at", { ascending: true });

      if (error) throw error;

      const itemFiles = ((data ?? []) as QualityFile[]).filter(
        (file): file is QualityFile & { file_role: "before_photo" | "after_photo" } =>
          file.file_role === "before_photo" || file.file_role === "after_photo",
      );

      const views = await Promise.all(itemFiles.map(async (file) => {
        const base = {
          id: file.id,
          name: `${file.file_role === "before_photo" ? "Before" : "After"} · ${revisions.find(row=>row.id===item.revision_id)?.revision_number || "RECT"} · ${item.fli_number || `FLI-${String(item.item_number).padStart(3,"0")}`}`,
          role: file.file_role,
          capturedAt: file.captured_at,
          recordedAt: file.created_at,
          uploadedBy: qualityDisplayName(file.uploaded_by_label),
          capturedBy:file.evidence_metadata?.capturedBy,capturedDate:file.evidence_metadata?.capturedDate,
        } as const;
        try {
          const response = await apiFetch(`/api/quality/files/${encodeURIComponent(file.id)}/content?preview=1`);
          if (!response.ok) {
            const payload = await response.json().catch(() => ({})) as {error?:string};
            return {...base,url:"",missingMessage:response.status===404?"Evidence file missing from SharePoint":payload.error || "Evidence could not be loaded."} as EvidenceView;
          }
          return {...base,url:URL.createObjectURL(await response.blob())} as EvidenceView;
        } catch {
          return {...base,url:"",missingMessage:"Evidence could not be loaded. Retry when connected."} as EvidenceView;
        }
      }));
      setEvidenceViews(views);
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Evidence could not be loaded." });
    } finally {
      setEvidenceLoading(false);
    }
  }

  async function deleteEvidence(view:EvidenceView) {
    if(!evidenceItem)return;
    try {const response=await apiFetch(`/api/quality/files/${view.id}`,{method:"DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({confirm:true,reason:"Duplicate or unwanted evidence"})});const result=await response.json();if(!response.ok)throw new Error(result.error || "Photo deletion failed.");await load();await openEvidence(evidenceItem);}
    catch(error){setMessage({tone:"error",text:error instanceof Error?error.message:"Photo deletion failed; retry to finish."});}
  }

  async function addEvidence(item: RevisionItem, role: "before_photo" | "after_photo", selectedFiles: File[]) {
    if (!selectedFiles.length) return;
    setEvidenceUploading(`${item.id}-${role}`);
    try {
      await uploadFindingPhotos({
        revisionId: item.revision_id,
        itemId: item.id,
        role,
        selectedFiles,
        captureDetails:capture,
      });
      await load();
      await openEvidence(item);
      setMessage({ tone: "success", text: `${role === "before_photo" ? "Before" : "After"} evidence saved to SharePoint.` });
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Evidence could not be uploaded." });
    } finally {
      setEvidenceUploading(null);
    }
  }

  async function saveEvidenceAction(markRectified:boolean) {
    if(!evidenceItem)return;
    const current=evidenceItem; // Keep the version the operator opened; never silently adopt concurrent edits.
    setFindingEditSaving(true);
    try {
      const response=await apiFetch(`/api/quality/revisions/${current.revision_id}/items/${current.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({expectedVersion:current.record_version,clientMutationId:crypto.randomUUID(),rectificationComment:actionComment,status:markRectified?"Rectified":current.status})});
      const result=await response.json();if(!response.ok || !result.item)throw new Error(result.error || "Rectification could not be saved.");
      setEvidenceItem(result.item);await load();setMessage({tone:"success",text:markRectified?"Rectified. Action and audit saved.":"Action saved."});
    }catch(error){setMessage({tone:"error",text:error instanceof Error?error.message:"Rectification could not be saved."});}
    finally{setFindingEditSaving(false);}
  }
  function completeness(item:RevisionItem) {
    const itemFiles=filesByItem.get(item.id) || [];
    return revisionEvidenceState(item,itemFiles);
  }
  async function openRectifyPreview(revision: RevisionRow) {
    setRectifyPreviewLoading(true);
    setBusyId(`rectify-preview-${revision.id}`);
    try {
      const response = await apiFetch(`/api/quality/revisions/${revision.id}/rectify-eligible`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Rectification preview could not be loaded.");
      setRectifyPreview(result as RectifyPreview);
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Rectification preview could not be loaded." });
    } finally {
      setRectifyPreviewLoading(false);
      setBusyId(null);
    }
  }
  async function rectifyEligible() {
    if (!rectifyPreview || rectifySaving || (!rectifyPreview.counts.eligible && !rectifyPreview.counts.metadataRepairable)) return;
    setRectifySaving(true);
    try {
      const response = await apiFetch(`/api/quality/revisions/${rectifyPreview.revisionId}/rectify-eligible`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ operationId: crypto.randomUUID() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Eligible findings could not be reconciled.");
      setRectifyPreview(null);
      setMessage({ tone: result.failedCount || result.metadataFailedCount ? "error" : "success", text: `${result.updatedCount} findings marked Rectified; ${result.metadataRepairedCount} findings had historical capture metadata repaired. ${result.failedCount} status transitions failed; ${result.metadataFailedCount} metadata repairs failed or need retry. ${result.remainingIncompleteCount} incomplete findings left Open.` });
      await load();
    } catch (error) {
      setMessage({ tone: "error", text: error instanceof Error ? error.message : "Eligible findings could not be reconciled." });
      // Refresh the preview after a conflict so the confirmation never relies on stale counts.
      const revision = revisions.find(row => row.id === rectifyPreview?.revisionId);
      if (revision) void openRectifyPreview(revision);
    } finally {
      setRectifySaving(false);
    }
  }

  if (loading) return <div className="p-8 text-sm text-slate-500">Loading Revisions…</div>;
  if (!tower) return <div className="p-8">Tower not found.</div>;

  return (
    <div className="min-h-screen space-y-4 bg-slate-50 p-3 md:p-6">
      <TowerHeader projectId={projectId} tower={tower} latestDate={latestDate} />

      <section className="overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 p-5 md:p-6">
          <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
            <div className="flex gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-blue-50 text-blue-700"><ClipboardCheck size={21} /></div>
              <div>
                <h1 className="text-2xl font-black tracking-tight text-slate-950">Revisions</h1>
                <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-500">
                  Create a Revision (RECT) for the tower, add each flagged issue as its own FLI, track rectification evidence, then submit the Revision for review.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setIssueManagerOpen(true)} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><Settings2 size={16} /> Common Issues</button>
              <button type="button" onClick={() => setNotificationManagerOpen(true)} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><Settings2 size={16} /> Revision Notifications</button>
              <button type="button" onClick={() => void load()} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50"><RefreshCw size={16} /> Refresh</button>
              <button type="button" onClick={() => setRevisionModalOpen(true)} className="inline-flex items-center gap-2 rounded-xl bg-slate-950 px-4 py-2 text-sm font-bold text-white hover:bg-slate-800"><Plus size={16} /> Manual Rectification</button>
              {can("quality.import_punchlist")?<button className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-bold text-white" onClick={()=>setImportOpen(true)}>Import / Use Punchlist</button>:null}
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
            <Stat label="Revisions" value={stats.revisions} />
            <Stat label="Open Findings" value={stats.openFindings} tone="rose" />
            <Stat label="Rectified" value={stats.rectified} tone="blue" />
            <Stat label="Closed Reports" value={stats.closed} tone="green" />
          </div>
        </div>

        {message ? <div className={`mx-5 mt-5 rounded-xl border px-4 py-3 text-sm ${message.tone === "error" ? "border-rose-200 bg-rose-50 text-rose-700" : "border-emerald-200 bg-emerald-50 text-emerald-700"}`}>{message.text}</div> : null}

        <div className="space-y-4 p-5">
          {revisions.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-10 text-center">
              <FileCheck2 className="mx-auto text-slate-300" size={30} />
              <div className="mt-3 font-bold text-slate-700">No Revisions yet</div>
              <p className="mt-1 text-sm text-slate-500">Create the first RECT record, then add one or more FLIs.</p>
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2"><input aria-label="Search findings" className="input max-w-xs" placeholder="Search FLI, reference, member, segment, leg" value={itemSearch} onChange={e=>setItemSearch(e.target.value)}/><select aria-label="Filter by status" className="input max-w-40" value={itemStatus} onChange={e=>setItemStatus(e.target.value)}>{["All","Open","Rectified"].map(value=><option key={value}>{value}</option>)}</select><select aria-label="Filter by source" className="input max-w-40" value={itemSource} onChange={e=>setItemSource(e.target.value)}>{["All","Imported","Manual"].map(value=><option key={value}>{value}</option>)}</select><select aria-label="Filter by leg" className="input max-w-40" value={itemLeg} onChange={e=>setItemLeg(e.target.value)}><option value="">All legs</option><option value="__none__">No Leg Assigned ({legCounts.__none__})</option>{["A","B","C","D"].map(leg=><option key={leg} value={leg}>Leg {leg} ({legCounts[leg]})</option>)}</select><select aria-label="Filter by section" className="input max-w-48" value={itemSection} onChange={e=>setItemSection(e.target.value)}><option value="">All sections</option>{sectionOptions.map(option=><option key={option.value} value={option.value}>{option.label} {option.count}</option>)}</select><select aria-label="Filter by issue type" className="input max-w-48" value={itemIssue} onChange={e=>setItemIssue(e.target.value)}><option value="">All issue types</option>{issueOptions.map(option=><option key={option.value} value={option.value}>{option.label} {option.count}</option>)}</select><button type="button" disabled={!revisions.length} onClick={()=>{setStatsRevisionId([...expanded].find(id=>revisions.some(revision=>revision.id===id)) || revisions[0]?.id || "");setStatsOpen(true);}} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-bold text-slate-700 disabled:opacity-50"><BarChart3 size={16}/> Stats</button></div>
          {statsOpen?<Modal title="Revision / Rectification Stats" subtitle={`${statsRevision?rectCode(statsRevision):"Select a revision"} · independent of search and list filters.`} onClose={()=>setStatsOpen(false)}><label className="mb-4 block max-w-sm text-xs font-bold text-slate-600">Revision<select className="input mt-1" value={statsRevisionId} onChange={event=>setStatsRevisionId(event.target.value)}>{revisions.map(revision=><option key={revision.id} value={revision.id}>{rectCode(revision)}</option>)}</select></label><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"><Stat label="Total issues" value={revisionStats.total}/><Stat label="Open" value={revisionStats.open} tone="rose"/><Stat label="Completed" value={revisionStats.completed} tone="green"/><Stat label="Most common issue" value={revisionStats.mostCommonIssue?`${revisionStats.mostCommonIssue.label} · ${formatStatPercent(revisionStats.mostCommonIssue.percent)}`:"—"}/></div><div className="mt-5 grid gap-6 md:grid-cols-2"><StatsTable title="Issue type" rows={revisionStats.issueTypes} total={revisionStats.total}/><StatsTable title="Tower section" rows={revisionStats.sections} total={revisionStats.total}/><StatsTable title="Status" rows={revisionStats.statuses} total={revisionStats.total}/></div></Modal>:null}
          {revisions.map((revision) => {
            const revisionItems = itemsByRevision.get(revision.id) ?? [];
            const completeCount = revisionItems.filter((item) => completeness(item).state === "complete").length;
            const openCount = revisionItems.filter((item) => item.status === "Open").length;
            const pdfs = pdfsByRevision.get(revision.id) ?? [];
            const latestPdf = revision.latest_pdf_file_id
              ? files.find((file) => file.id === revision.latest_pdf_file_id) || pdfs[pdfs.length - 1]
              : pdfs[pdfs.length - 1];
            const isExpanded = expanded.has(revision.id);

            return (
              <article key={revision.id} className="overflow-hidden rounded-2xl border border-slate-200">
                <div className="p-4 md:p-5">
                  <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                    <button type="button" onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(revision.id)) next.delete(revision.id); else next.add(revision.id); return next; })} className="min-w-0 flex-1 text-left">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-black text-blue-700">{[project?.project_number || project?.name, tower?.name, rectCode(revision)].filter(Boolean).join(" ")}</span>
                        <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${revisionStatusClasses(revision.status)}`}>{revision.status}</span>
                        {revision.pdf_revision > 0 ? <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-600">PDF R{String(revision.pdf_revision).padStart(2, "0")}</span> : null}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-600">
                        <span><b>Stage:</b> {revision.inspection_stage}</span>
                        <span><b>Inspection:</b> {prettyDate(revision.inspection_date)}</span>
                        <span><b>Client:</b> {revision.client_company || "-"}</span>
                        <span><b>Reference:</b> {revision.client_reference || "-"}</span>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2 text-xs"><span className="rounded-lg bg-slate-100 px-2.5 py-1.5 font-bold text-slate-600">{revisionItems.length} findings</span><span className="rounded-lg bg-emerald-50 px-2.5 py-1.5 font-bold text-emerald-700">{completeCount} evidence complete</span>{openCount > 0 ? <span className="rounded-lg bg-rose-50 px-2.5 py-1.5 font-bold text-rose-700">{openCount} open</span> : null}</div>
                    </button>

                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" onClick={() => openFinding(revision.id)} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700"><Plus size={14} /> Finding</button>
                      <button type="button" onClick={() => void openRectifyPreview(revision)} disabled={rectifyPreviewLoading || rectifySaving || !revisionItems.length || revision.status === "Closed"} className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 disabled:opacity-50"><ClipboardCheck size={14} />{rectifyPreviewLoading && busyId === `rectify-preview-${revision.id}` ? "Checking…" : "Rectify eligible"}</button>
                      {latestPdf ? <button type="button" onClick={() => void viewPdf(latestPdf)} className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-bold text-blue-700"><FileText size={14} /> View PDF</button> : null}
                      <button type="button" onClick={() => void createPdf(revision)} disabled={busyId === `pdf-${revision.id}` || revisionItems.length === 0} className="inline-flex items-center gap-1.5 rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{busyId === `pdf-${revision.id}` ? <Loader2 size={14} className="animate-spin" /> : <FileCheck2 size={14} />} Create PDF</button>
                      <button
                        type="button"
                        onClick={() => void deleteRevision(revision)}
                        disabled={busyId === `delete-${revision.id}`}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        title={`Delete ${rectCode(revision)}`}
                      >
                        {busyId === `delete-${revision.id}` ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Trash2 size={14} />
                        )}
                        Delete
                      </button>
                      <button type="button" onClick={() => setExpanded((current) => { const next = new Set(current); if (next.has(revision.id)) next.delete(revision.id); else next.add(revision.id); return next; })} className="rounded-xl border border-slate-200 p-2 text-slate-500">{isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}</button>
                    </div>
                  </div>

                  {revision.notes ? <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">{revision.notes}</div> : null}
                </div>

                {isExpanded ? (
                  <div className="border-t border-slate-200 bg-slate-50/60 p-4 md:p-5">
                    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="text-sm font-black text-slate-800">Inspection Findings</div>
                      <div className="flex flex-wrap gap-2">
                        {revision.status !== "Ready for Review" && revision.status !== "Closed" ? <button type="button" onClick={() => void submitRevisionForReview(revision)} disabled={busyId === `submit-${revision.id}`} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-bold text-blue-700">{busyId === `submit-${revision.id}` ? "Submitting…" : "Finalise & Submit for Review"}</button> : null}
                        {revision.status === "Closed" ? <button type="button" onClick={() => void updateRevisionStatus(revision, "In Progress")} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-600">Reopen</button> : null}
                      </div>
                    </div>

                    <div className="space-y-3">
                      {revisionItems.filter(itemMatchesFilters).map((item) => {
                        const complete = completeness(item);
                        const beforeCount = complete.beforeCount;
                        const afterCount = complete.afterCount;
                        return (
                          <div key={item.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                              <div className="min-w-0 flex-1">
                                {(()=>{const thumb=files.find(file=>file.revision_item_id===item.id&&(file.file_role==="before_photo"||file.file_role==="after_photo")&&!file.deletion_pending&&!file.is_outdated);return thumb?<img loading="lazy" decoding="async" src={`/api/quality/files/${encodeURIComponent(thumb.id)}/content?variant=thumbnail`} alt={`${fliCode(item)} thumbnail`} className="mb-2 h-14 w-14 rounded-lg bg-slate-100 object-contain"/>:null;})()}
                                <div className="flex flex-wrap items-center gap-2"><span className="text-xs font-black text-blue-700">{fliCode(item)}</span>{item.source_type==="punchlist"?<span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs">Punchlist</span>:null}{item.external_reference?<span className="text-xs text-slate-500">{item.external_reference}</span>:null}<span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${itemStatusClasses(item.status)}`}>{item.status}</span>{item.status === "Open" ? <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${complete.state === "complete" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>{complete.label}</span> : null}<span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px]">{complete.state === "complete"?"Photos Complete":"Photos Incomplete"}</span></div>
                                <div className="mt-1 font-bold text-slate-900">{issueName(item.issue_type_id,item.other_issue_text)}</div>
                                {item.source_type==="punchlist"?<div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-500"><span>Inspector: {item.inspector_name || "Not supplied"}</span>{item.source_date?<span>Source Date: {sourceDateDisplay(item.source_date)}</span>:null}<span>Imported By: {qualityDisplayName(item.imported_by_label)}</span></div>:null}
                                <div className="mt-2 grid gap-1 text-xs text-slate-500 sm:grid-cols-3">{item.source_type==="punchlist"&&typeof item.source_payload?.sourceSection==="string"?<span>Source Section: <b className="text-slate-700">{item.source_payload.sourceSection}</b></span>:null}<span>Tower Segment: <b className="text-slate-700">{item.tower_segment || "-"}</b></span><span>Members: <b className="text-slate-700">{memberMarksFromRecord(item).join(", ") || "Not Assigned"}</b></span><span>Drawing: <b className="text-slate-700">{item.drawing_number || "-"}</b></span></div>
                                {populatedDetailEntries(issueTypes.find(type=>type.id===item.issue_type_id)?.detail_schema,item.operational_details).length?<div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">{populatedDetailEntries(issueTypes.find(type=>type.id===item.issue_type_id)?.detail_schema,item.operational_details).map(entry=><span key={entry.key}>{entry.label}: <b className="text-slate-800">{entry.value}</b></span>)}</div>:null}
                                <div className="mt-3 grid gap-3 lg:grid-cols-2"><div><div className="text-[10px] font-black uppercase tracking-wide text-slate-400">Client Finding</div><div className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{[item.assigned_flag && `Flag: ${item.assigned_flag}`, qualityLegLabel(item.leg), item.finding || "No additional client comment."].filter(Boolean).join(" / ")}</div></div><div><div className="text-[10px] font-black uppercase tracking-wide text-slate-400">Rectification Comment</div><div className="mt-1 whitespace-pre-wrap text-sm text-slate-700">{item.rectification_comment || "No additional rectification comment."}</div></div></div>
                                <div className="mt-3 flex flex-wrap gap-3 text-xs"><span>Before: {beforeCount}</span><span>After: {afterCount}</span></div>
                              </div>
                              <div className="flex shrink-0 gap-2"><button type="button" onClick={() => void openEvidence(item)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-bold text-slate-700"><Camera size={14} /> Add Evidence</button><button type="button" onClick={() => editFinding(item)} className="rounded-lg border border-slate-200 p-2 text-slate-600"><Pencil size={14} /></button></div>
                            </div>
                          </div>
                        );
                      })}
                      {revisionItems.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">No findings recorded. Add the first client inspection item.</div> : null}
                    </div>

                    {pdfs.length > 0 ? <div className="mt-5 border-t border-slate-200 pt-4"><div className="mb-2 text-xs font-black uppercase tracking-wide text-slate-400">Controlled PDF History</div><div className="flex flex-wrap gap-2">{pdfs.map((file) => <button key={file.id} type="button" onClick={() => void viewPdf(file)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-700">{file.file_name}</button>)}</div></div> : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      </section>

      <IssueTypeManager open={issueManagerOpen} onClose={() => setIssueManagerOpen(false)} projectId={projectId} defaultScope="revision" onChanged={load} />

      {importOpen?<PunchlistImport projectId={projectId} timeZone={project?.timezone} apiFetch={apiFetch} onClose={()=>setImportOpen(false)} onSaved={load}/>:null}
      {notificationManagerOpen ? <RevisionNotificationManager projectId={projectId} apiFetch={apiFetch} onClose={() => setNotificationManagerOpen(false)} /> : null}

      {rectifyPreview ? (
        <Modal title="Rectify eligible findings" subtitle={revisions.find(row => row.id === rectifyPreview.revisionId)?.fli_number || "Revision"} onClose={() => { if (!rectifySaving) setRectifyPreview(null); }}>
          <p className="text-sm text-slate-700">{rectifyPreview.counts.eligible} findings can be marked Rectified from existing active Before + After evidence.</p>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Stat label="Eligible" value={rectifyPreview.counts.eligible} tone="green" />
            <Stat label="Already Rectified" value={rectifyPreview.counts.alreadyRectified} tone="blue" />
            <Stat label="Rectified · metadata complete" value={rectifyPreview.counts.alreadyRectifiedMetadataComplete} tone="blue" />
            <Stat label="Already Verified" value={rectifyPreview.counts.verified} />
            <Stat label="Metadata repair required" value={rectifyPreview.counts.metadataRepairCandidates} tone={rectifyPreview.counts.metadataRepairable ? "green" : undefined} />
            <Stat label="Verified · repair locked" value={rectifyPreview.counts.metadataLocked} />
            <Stat label="Missing · no source values" value={rectifyPreview.counts.metadataUnavailable} tone={rectifyPreview.counts.metadataUnavailable ? "rose" : undefined} />
            <Stat label="No evidence" value={rectifyPreview.counts.noEvidence} tone="rose" />
            <Stat label="Before only" value={rectifyPreview.counts.beforeOnly} tone="rose" />
            <Stat label="After only" value={rectifyPreview.counts.afterOnly} tone="rose" />
          </div>
          <p className="mt-2 text-xs text-slate-500">Metadata repair counts can overlap the status counts above: each finding is counted once in its workflow category. Verified findings with missing metadata are shown as locked and will not be changed.</p>
          {rectifyPreview.metadataRepairItems.some(item => item.repairable) ? <p className="mt-2 text-xs font-semibold text-amber-800">Metadata repair required: {rectifyPreview.metadataRepairItems.filter(item => item.repairable).slice(0, 12).map(item => item.fli).join(", ")}{rectifyPreview.metadataRepairItems.filter(item => item.repairable).length > 12 ? `, +${rectifyPreview.metadataRepairItems.filter(item => item.repairable).length - 12} more` : ""}</p> : null}
          {rectifyPreview.metadataRepairItems.some(item => !item.repairable) ? <p className="mt-1 text-xs font-semibold text-rose-700">Metadata missing with no source values: {rectifyPreview.metadataRepairItems.filter(item => !item.repairable).map(item => item.fli).join(", ")}</p> : null}
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-5 text-amber-950">
            Only Open findings with active Before and After evidence can change status. Missing capture metadata can be repaired independently from active evidence for Open or Rectified findings. Verified records and locked revisions are not changed. Findings with incomplete evidence remain Open. Existing non-null capture details are preserved; the reconciliation user is recorded only as the status actioner.
          </div>
          {rectifyPreview.lockedReason ? <p className="mt-3 text-sm font-semibold text-rose-700">{rectifyPreview.lockedReason}</p> : null}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" onClick={() => setRectifyPreview(null)} disabled={rectifySaving} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold">Cancel</button>
            <button type="button" onClick={() => void rectifyEligible()} disabled={rectifySaving || !rectifyPreview.canExecute || (!rectifyPreview.counts.eligible && !rectifyPreview.counts.metadataRepairable)} className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{rectifySaving ? "Reconciling…" : rectifyPreview.counts.eligible ? `Mark ${rectifyPreview.counts.eligible} as Rectified · repair ${rectifyPreview.counts.metadataRepairable} metadata` : `Repair ${rectifyPreview.counts.metadataRepairable} capture metadata`}</button>
          </div>
        </Modal>
      ) : null}

      {revisionModalOpen ? (
        <Modal title="Manual Rectification" subtitle="Creates the parent RECT record. Add each flagged issue as an FLI after creation." onClose={() => setRevisionModalOpen(false)}>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Inspection stage"><select value={revisionDraft.inspection_stage} onChange={(event) => setRevisionDraft((current) => ({ ...current, inspection_stage: event.target.value as RevisionRow["inspection_stage"] }))} className="input"><option>Post Assembly</option><option>Post Erection</option><option>Other</option></select></Field>
            <Field label="Inspection date (DD/MM/YYYY)"><input type="text" inputMode="numeric" placeholder="DD/MM/YYYY" value={revisionDraft.inspection_date} onChange={(event) => setRevisionDraft((current) => ({ ...current, inspection_date: event.target.value }))} className="input" /></Field>
            <Field label="Client inspector"><input value={revisionDraft.client_inspector} onChange={(event) => setRevisionDraft((current) => ({ ...current, client_inspector: event.target.value }))} placeholder="Name" className="input" /></Field>
            <Field label="Client / company"><input value={revisionDraft.client_company} onChange={(event) => setRevisionDraft((current) => ({ ...current, client_company: event.target.value }))} placeholder="Transgrid / UGL / etc." className="input" /></Field>
            <div className="md:col-span-2"><Field label="Client inspection / punchlist reference"><input value={revisionDraft.client_reference} onChange={(event) => setRevisionDraft((current) => ({ ...current, client_reference: event.target.value }))} placeholder="Optional reference" className="input" /></Field></div>
            <div className="md:col-span-2"><Field label="Notes"><textarea rows={3} value={revisionDraft.notes} onChange={(event) => setRevisionDraft((current) => ({ ...current, notes: event.target.value }))} placeholder="Inspection context or general notes" className="input" /></Field></div>
          </div>
          {revisions.filter(row=>row.status!=="Closed").map(row=><div key={row.id} className="rounded-xl bg-amber-50 p-3 mt-3"><b>Tower {String(tower?.name || "")} already has {rectCode(row)} with {(itemsByRevision.get(row.id) || []).filter(item=>item.status==="Open").length} open FLIs.</b><button className="ml-3 underline" onClick={()=>{setExpanded(current=>new Set(current).add(row.id));setRevisionModalOpen(false);}}>Open {rectCode(row)}</button></div>)}
          {revisions.some(row=>row.status!=="Closed")?<label className="block mt-3"><input type="checkbox" checked={additionalConfirmed} onChange={e=>setAdditionalConfirmed(e.target.checked)}/> Create another anyway</label>:null}
          <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setRevisionModalOpen(false)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold">Cancel</button><button type="button" onClick={() => void createRevision()} disabled={revisionSaving || (revisions.some(row=>row.status!=="Closed") && !additionalConfirmed)} className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{revisionSaving ? "Creating…" : "Create Revision"}</button></div>
        </Modal>
      ) : null}

      {findingDraft ? (
        <Modal title="Add Flagged Issue" subtitle={revisions.find((revision) => revision.id === findingDraft.revision_id)?.fli_number} onClose={() => setFindingDraft(null)} wide>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
            <Field label="Common issue"><select value={findingDraft.issue_type_id} onChange={(event) => setFindingDraft((current) => current ? { ...current, issue_type_id: event.target.value, other_issue_text: event.target.value === "__other__" ? current.other_issue_text : "" } : current)} className="input"><option value="">Select common issue...</option>{revisionIssueTypes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}<option value="__other__">Other</option></select></Field>
          <OperationalDetailEditor schema={revisionIssueTypes.find(type=>type.id===findingDraft.issue_type_id)?.detail_schema} values={findingDraft.operational_details} onChange={operational_details=>setFindingDraft(current=>current?{...current,operational_details}:current)}/>
            {findingDraft.issue_type_id === "__other__" ? <Field label="Other issue details"><input value={findingDraft.other_issue_text} onChange={(event) => setFindingDraft((current) => current ? { ...current, other_issue_text: event.target.value } : current)} placeholder="Describe the issue identified by the inspector" className="input" /></Field> : null}
            <TowerMemberFields
              members={towerMembers}
              segment={findingDraft.tower_segment}
              memberNumber={findingDraft.member_number}
              onSegmentChange={(tower_segment) =>
                setFindingDraft((current) => {
                  if (!current) return current;
                  const currentMemberStillMatches =
                    !current.member_number ||
                    towerMembers.some(
                      (member) =>
                        member.mark_no === current.member_number &&
                        (member.tower_segment ?? "") === tower_segment,
                    );
                  return {
                    ...current,
                    tower_segment,
                    member_number: currentMemberStillMatches
                      ? current.member_number
                      : "",
                    drawing_number: currentMemberStillMatches
                      ? current.drawing_number
                      : "",
                  };
                })
              }
              onMemberNumberChange={(member_number) =>
                setFindingDraft((current) =>
                  current
                    ? { ...current, member_number, drawing_number: "" }
                    : current,
                )
              }
              onSelectMember={(member) =>
                setFindingDraft((current) =>
                  current
                    ? {
                        ...current,
                        member_number: member.mark_no,
                        member_numbers: normalizeMemberMarks([...current.member_numbers, member.mark_no]),
                        tower_segment:
                          member.tower_segment || current.tower_segment,
                        drawing_number: member.drawing_number || "",
                      }
                    : current,
                )
              }
            />
            <div className="md:col-span-2"><MemberMarksField value={findingDraft.member_numbers} onChange={member_numbers=>setFindingDraft(current=>current?{...current,member_numbers}:current)}/></div>
            <Field label="Drawing"><input value={findingDraft.drawing_number} onChange={(event) => setFindingDraft((current) => current ? { ...current, drawing_number: event.target.value } : current)} placeholder="Optional" className="input" /></Field>
            <QualityLegCheckboxes value={findingDraft.leg} onChange={leg=>setFindingDraft(current=>current?{...current,leg}:current)}/>
          </div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2"><Field label="Client finding (optional)"><textarea rows={5} value={findingDraft.finding} onChange={(event) => setFindingDraft((current) => current ? { ...current, finding: event.target.value } : current)} placeholder="What was flagged during the inspection?" className="input" /></Field><Field label="Rectification / Action Taken (optional)"><textarea rows={5} value={findingDraft.rectification_comment} onChange={(event) => setFindingDraft((current) => current ? { ...current, rectification_comment: event.target.value } : current)} placeholder="What was changed / rectified? Can be added later." className="input" /></Field></div>
          <div className="mt-3 grid gap-3 lg:grid-cols-2"><PhotoChooser label="Before photo(s)" help="Evidence of the client finding before rectification." files={findingDraft.beforeFiles} onChange={(selected) => setFindingDraft((current) => current ? { ...current, beforeFiles: selected } : current)} /><PhotoChooser label="After photo(s)" help="Evidence after BC rectification. Can be added later." files={findingDraft.afterFiles} onChange={(selected) => setFindingDraft((current) => current ? { ...current, afterFiles: selected } : current)} /></div>
          <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setFindingDraft(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold">Cancel</button><button type="button" onClick={() => void saveFinding()} disabled={findingSaving} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{findingSaving ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />} Save Finding</button></div>
        </Modal>
      ) : null}

      {findingEdit ? (
        <Modal title="Edit Flagged Issue" subtitle={fliCode(items.find((item) => item.id === findingEdit.id) ?? ({ item_number: 0 } as RevisionItem))} onClose={() => setFindingEdit(null)}>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Common issue"><select value={findingEdit.issue_type_id} onChange={(event) => setFindingEdit((current) => current ? { ...current, issue_type_id: event.target.value, other_issue_text: event.target.value === "__other__" ? current.other_issue_text : "" } : current)} className="input"><option value="">Select common issue...</option>{revisionIssueTypes.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}<option value="__other__">Other</option></select></Field>
            {findingEdit.issue_type_id === "__other__" ? <Field label="Other issue details"><input value={findingEdit.other_issue_text} onChange={(event) => setFindingEdit((current) => current ? { ...current, other_issue_text: event.target.value } : current)} placeholder="Describe the issue identified by the inspector" className="input" /></Field> : null}
            <Field label="Status"><select value={findingEdit.status} onChange={(event) => setFindingEdit((current) => current ? { ...current, status: event.target.value as RevisionItem["status"] } : current)} className="input"><option>Open</option><option>Rectified</option><option>Verified</option></select></Field>
            <OperationalDetailEditor schema={revisionIssueTypes.find(type=>type.id===findingEdit.issue_type_id)?.detail_schema} values={findingEdit.operational_details} onChange={operational_details=>setFindingEdit(current=>current?{...current,operational_details}:current)}/>
            <TowerMemberFields
              members={towerMembers}
              segment={findingEdit.tower_segment}
              memberNumber={findingEdit.member_number}
              onSegmentChange={(tower_segment) =>
                setFindingEdit((current) => {
                  if (!current) return current;
                  const currentMemberStillMatches =
                    !current.member_number ||
                    towerMembers.some(
                      (member) =>
                        member.mark_no === current.member_number &&
                        (member.tower_segment ?? "") === tower_segment,
                    );
                  return {
                    ...current,
                    tower_segment,
                    member_number: currentMemberStillMatches
                      ? current.member_number
                      : "",
                    drawing_number: currentMemberStillMatches
                      ? current.drawing_number
                      : "",
                  };
                })
              }
              onMemberNumberChange={(member_number) =>
                setFindingEdit((current) =>
                  current
                    ? { ...current, member_number, drawing_number: "" }
                    : current,
                )
              }
              onSelectMember={(member) =>
                setFindingEdit((current) =>
                  current
                    ? {
                        ...current,
                        member_number: member.mark_no,
                        member_numbers: normalizeMemberMarks([...current.member_numbers, member.mark_no]),
                        tower_segment:
                          member.tower_segment || current.tower_segment,
                        drawing_number: member.drawing_number || "",
                      }
                    : current,
                )
              }
            />
            <div className="md:col-span-2"><MemberMarksField value={findingEdit.member_numbers} onChange={member_numbers=>setFindingEdit(current=>current?{...current,member_numbers}:current)}/></div>
            <div className="md:col-span-2"><Field label="Drawing"><input value={findingEdit.drawing_number} onChange={(event) => setFindingEdit((current) => current ? { ...current, drawing_number: event.target.value } : current)} className="input" /></Field></div>
            <div className="md:col-span-2"><QualityLegCheckboxes value={findingEdit.leg} onChange={leg=>setFindingEdit(current=>current?{...current,leg}:current)}/></div>
            <div className="md:col-span-2"><Field label="Client finding (optional)"><textarea rows={4} value={findingEdit.finding} onChange={(event) => setFindingEdit((current) => current ? { ...current, finding: event.target.value } : current)} className="input" /></Field></div>
            <div className="md:col-span-2"><Field label="Rectification / Action Taken (optional)"><textarea rows={4} value={findingEdit.rectification_comment} onChange={(event) => setFindingEdit((current) => current ? { ...current, rectification_comment: event.target.value } : current)} className="input" /></Field></div>
          </div>
          <div className="mt-5 flex justify-end gap-2"><button type="button" onClick={() => setFindingEdit(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-bold">Cancel</button><button type="button" onClick={() => void saveFindingEdit()} disabled={findingEditSaving} className="rounded-xl bg-slate-950 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{findingEditSaving ? "Saving…" : "Save Only"}</button><button type="button" disabled={findingEditSaving} onClick={()=>void saveFindingEdit(true)} className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-bold text-white">Save &amp; Mark Rectified</button></div>
        </Modal>
      ) : null}

      {evidenceItem ? (
        <Modal title="Before / After Evidence" subtitle={`${fliCode(evidenceItem)} · ${issueName(evidenceItem.issue_type_id)}`} onClose={() => { clearEvidence(); setEvidenceItem(null); }} wide>
          <fieldset disabled={Boolean(evidenceUploading)} className="mb-4"><EvidenceCaptureFields value={capture} onChange={setCapture} timeZone={project?.timezone}/></fieldset>
          <div className="grid gap-4 lg:grid-cols-2">
            {(["before_photo", "after_photo"] as const).map((role) => {
              const roleViews = evidenceViews.filter((view) => view.role === role);
              const label = role === "before_photo" ? "Before" : "After";
              return <div key={role} className="rounded-2xl border border-slate-200 p-4"><div className="mb-3 flex items-center justify-between gap-3"><div><div className="font-black text-slate-900">{label}</div><div className="text-xs text-slate-500">{role === "before_photo" ? "Condition identified during inspection." : "Condition following rectification."}</div></div><label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-950 px-3 py-2 text-xs font-bold text-white"><Camera size={14} />{evidenceUploading === `${evidenceItem.id}-${role}` ? "Uploading…" : `Add ${label}`}<input type="file" multiple disabled={Boolean(evidenceUploading)} accept="image/jpeg,image/png,image/heic,image/heif,.jpg,.jpeg,.png,.heic,.heif" className="hidden" onChange={(event) => { const selected = Array.from(event.target.files ?? []); event.currentTarget.value = ""; void addEvidence(evidenceItem, role, selected); }} /></label></div>{evidenceLoading ? <div className="py-10 text-center text-sm text-slate-500">Loading…</div> : <div className="grid grid-cols-2 gap-2">{roleViews.map((view,viewIndex) => <div key={view.id}><div className="flex justify-between text-xs p-1"><span className="inline-flex gap-2"><span>{label.toUpperCase()}</span><span>{viewIndex+1} of {roleViews.length}</span></span><button type="button" aria-label="Delete Photo" className="inline-flex items-center gap-1" onClick={()=>{if(window.confirm(`Delete this ${label} photo?`))void deleteEvidence(view);}}><Trash2 size={14}/> Delete Photo</button></div><button key={view.id} type="button" disabled={!view.url} onClick={() => setPreview(view)} className="overflow-hidden rounded-xl border border-slate-200 text-left disabled:cursor-default"><div className="flex aspect-square w-full items-center justify-center bg-slate-100">{view.url?<img loading="lazy" src={view.url} alt={view.name} className="h-full w-full object-cover" />:<span className="p-3 text-center text-xs font-semibold text-amber-800">{view.missingMessage || "Evidence file missing from SharePoint"}</span>}</div><div className="p-2"><div className="truncate text-[11px] font-bold text-slate-700">{view.name}</div><div className="mt-1 text-[10px] text-slate-400">{!view.capturedAt && view.capturedDate?`Captured ${sourceDateDisplay(view.capturedDate)} (time unknown)`:qualityCaptureLabel(view.capturedAt,project?.timezone,view.recordedAt)}<br />Captured By: {view.capturedBy || "Unknown"}<br />Uploaded By: {view.uploadedBy || "TTTracker User"}</div></div></button></div>)}{roleViews.length === 0 ? <div className="col-span-2 rounded-xl border border-dashed border-slate-300 py-10 text-center text-xs text-slate-500">No {label.toLowerCase()} evidence yet.</div> : null}</div>}</div>;
            })}
          </div>
          <div className="mt-4 space-y-3"><Field label="Rectification / Action Taken (optional)"><textarea className="input" rows={3} value={actionComment} onChange={event=>setActionComment(event.target.value)}/></Field><div className="flex gap-2"><button disabled={findingEditSaving || Boolean(evidenceUploading)} onClick={()=>void saveEvidenceAction(false)} className="rounded-xl border px-4 py-2">Save Only</button><button disabled={findingEditSaving || Boolean(evidenceUploading)} onClick={()=>void saveEvidenceAction(true)} className="rounded-xl bg-emerald-700 text-white px-4 py-2">Save &amp; Mark Rectified</button></div>{message?<p role="status" className={message.tone==="error"?"text-red-700":"text-emerald-700"}>{message.text}</p>:null}</div>
        </Modal>
      ) : null}

      {preview ? <div className="fixed inset-0 z-100 flex items-center justify-center bg-black/90 p-4" onClick={() => {setPreview(null);setFullPreviewUrl("");}}><div onClick={(event) => event.stopPropagation()}><div className="flex justify-between text-white"><button onClick={()=>{setFullPreviewUrl("");const ordered=[...evidenceViews.filter(v=>v.role==="before_photo"),...evidenceViews.filter(v=>v.role==="after_photo")];const i=ordered.findIndex(v=>v.id===preview.id);if(i>0)setPreview(ordered[i-1]);}}>Previous</button><button onClick={()=>{setPreview(null);setFullPreviewUrl("");}}>Close</button><button onClick={()=>{setFullPreviewUrl("");const ordered=[...evidenceViews.filter(v=>v.role==="before_photo"),...evidenceViews.filter(v=>v.role==="after_photo")];const i=ordered.findIndex(v=>v.id===preview.id);if(i<ordered.length-1)setPreview(ordered[i+1]);}}>Next</button></div>{preview.url?<img onClick={()=>{if(!fullPreviewUrl)void apiFetch(`/api/quality/files/${encodeURIComponent(preview.id)}/content`).then(async response=>{if(response.ok)setFullPreviewUrl(URL.createObjectURL(await response.blob()));});}} src={fullPreviewUrl||preview.url} alt={preview.name} className="max-h-[90vh] max-w-[92vw] rounded-2xl object-contain" />:<div className="flex min-h-48 min-w-72 items-center justify-center rounded-xl bg-slate-800 p-8 text-center text-sm text-white">{preview.missingMessage || "Evidence file missing from SharePoint"}</div>}<div className="mt-2 text-center text-sm text-white">{preview.role === "before_photo" ? "Before" : "After"} · {preview.name}{!fullPreviewUrl&&preview.url?<span className="ml-2 text-xs text-slate-300">Tap image for full resolution</span>:null}</div></div></div> : null}

      <style jsx global>{`
        .input { width: 100%; border: 1px solid rgb(226 232 240); border-radius: 0.75rem; background: white; padding: 0.625rem 0.75rem; font-size: 0.875rem; outline: none; }
        .input:focus { box-shadow: 0 0 0 2px rgb(226 232 240); }
      `}</style>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-1 block text-xs font-bold uppercase tracking-wide text-slate-500">{label}</span>{children}</label>;
}

function PhotoChooser({ label, help, files, onChange }: { label: string; help: string; files: File[]; onChange: (files: File[]) => void }) {
  return <label className="block rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4"><div className="flex items-center gap-2 font-bold text-slate-800"><Camera size={16} />{label}</div><div className="mt-1 text-xs text-slate-500">{help}</div><input type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,.jpg,.jpeg,.png,.heic,.heif" onChange={(event) => onChange(Array.from(event.target.files ?? []))} className="mt-3 block w-full text-xs" />{files.length ? <div className="mt-2 text-xs font-semibold text-blue-700">{files.length} photo(s) selected</div> : null}</label>;
}

function Stat({ label, value, tone = "slate" }: { label: string; value: number | string; tone?: "slate" | "rose" | "blue" | "green" }) {
  const classes = tone === "rose" ? "bg-rose-50 text-rose-700" : tone === "blue" ? "bg-blue-50 text-blue-700" : tone === "green" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-700";
  return <div className={`rounded-2xl px-3 py-3 ${classes}`}><div className="text-[10px] font-bold uppercase tracking-wide opacity-70">{label}</div><div className="mt-1 text-xl font-black">{value}</div></div>;
}

function formatStatPercent(value:number){return `${Number.isInteger(value)?value:value.toFixed(1)}%`;}

function StatsTable({title,rows,total}:{title:string;rows:RevisionStatRow[];total:number}){
  return <section><h3 className="mb-2 text-xs font-black uppercase tracking-wide text-slate-500">{title}</h3>{rows.length?<div className="divide-y divide-slate-100">{rows.map(row=><div key={row.label} className="flex items-center justify-between gap-3 py-2 text-sm"><span className="min-w-0 truncate font-semibold text-slate-700">{row.label}</span><span className="shrink-0 text-slate-600">{row.count} / {total} · {formatStatPercent(row.percent)}</span></div>)}</div>:<p className="text-sm text-slate-500">No records</p>}</section>;
}

function Modal({ title, subtitle, onClose, children, wide = false }: { title: string; subtitle?: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return <div className="fixed inset-0 z-70 flex items-center justify-center bg-slate-950/70 p-4"><div className={`max-h-[92vh] w-full overflow-hidden rounded-3xl bg-white shadow-2xl ${wide ? "max-w-6xl" : "max-w-3xl"}`}><div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4"><div><div className="text-lg font-black text-slate-950">{title}</div>{subtitle ? <div className="text-xs text-slate-500">{subtitle}</div> : null}</div><button type="button" onClick={onClose} className="rounded-xl border border-slate-200 p-2 hover:bg-slate-50"><X size={17} /></button></div><div className="max-h-[calc(92vh-74px)] overflow-y-auto p-5">{children}</div></div></div>;
}
