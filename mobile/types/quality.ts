import type { DetailSchema, DetailValues } from "../../lib/quality/operational-details";
export type DefectSeverity = "Minor" | "Major" | "Critical";

export type DefectStatus = "Open" | "In Progress" | "Fixed" | "Closed";

export type RevisionStatus =
  | "Draft"
  | "In Progress"
  | "Ready for Review"
  | "Closed";

export type RevisionItemStatus = "Open" | "Rectified" | "Verified";

export type InspectionStage =
  | "Post Assembly"
  | "Post Erection"
  | "Other";

export type QualityProject = {
  timezone?: string | null;
  id: string;
  name: string;
  project_number: string | null;
  status: string | null;
};

export type QualityTower = {
  id: string;
  project_id: string;
  name: string | null;
  line: string | null;
  status: string | null;
  progress: number | null;
  extra_data: Record<string, unknown> | null;
};

export type QualityIssueType = {
  detail_schema?: DetailSchema | null;
  id: string;
  project_id: string;
  applies_to: "defect" | "revision" | "both";
  name: string;
  active: boolean;
  sort_order: number;
};

export type QualityMember = {
  id: string;
  tower_id: string;
  bundle_reference: string | null;
  drawing_number: string | null;
  mark_no: string | null;
  qty_per_tower: number | null;
  section: string | null;
  tower_segment: string | null;
};

export type QualityDefect = {
  leg?:string|null;
  id: string;
  project_id: string;
  tower_id: string;
  sequence_no: number | null;
  defect_number: string | null;
  issue_type_id: string | null;
  member_number: string | null;
  segment: string | null;
  drawing_number: string | null;
  description: string;
  responsibility: string | null;
  client_reference: string | null;
  severity: DefectSeverity;
  status: DefectStatus;
  source: string | null;
  identified_at: string | null;
  identified_by_label: string | null;
  resolution_notes: string | null;
  assigned_to_user_id: string | null;
  assigned_to_label: string | null;
  required_by?: string | null;
  work_impact?: string | null;
  affected_activity?: string | null;
  urgency_note?: string | null;
  notify_user_ids?: string[] | null;
  completed_by: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string | null;
  mobile_client_mutation_id?: string | null;
};

export type QualityRevision = {
  source_type?: "manual" | "punchlist" | null;
  finalised_at?: string | null;
  id: string;
  project_id: string;
  tower_id: string;
  sequence_no: number | null;
  revision_number: string | null;
  fli_number: string | null;
  inspection_stage: InspectionStage;
  inspection_date: string;
  client_inspector: string | null;
  client_company: string | null;
  client_reference: string | null;
  notes: string | null;
  status: RevisionStatus;
  created_by_label: string | null;
  completed_by_label: string | null;
  completed_at: string | null;
  submitted_for_review_at?: string | null;
  submitted_for_review_by?: string | null;
  pdf_revision: number | null;
  latest_pdf_file_id: string | null;
  created_at: string;
  updated_at: string | null;
  mobile_client_mutation_id?: string | null;
};

export type QualityRevisionItem = {
  source_payload?: Record<string, unknown> | null;
  source_date?: string | null;
  operational_details?: DetailValues | null;
  record_version?: number;
  source_type?: "manual" | "punchlist" | null;
  external_reference?: string | null;
  inspector_name?: string | null;
  imported_by_label?: string | null;
  inspector_comment?: string | null;
  actioned_by_label?: string | null;
  actioned_at?: string | null;
  leg?: string | null;
  assigned_flag?: string | null;
  id: string;
  revision_id: string;
  project_id: string;
  tower_id: string;
  item_number: number | null;
  fli_number: string | null;
  issue_type_id: string | null;
  other_issue_text: string | null;
  tower_segment: string | null;
  member_number: string | null;
  member_numbers?: string[];
  drawing_number: string | null;
  finding: string | null;
  rectification_comment: string | null;
  status: RevisionItemStatus;
  before_taken_at: string | null;
  before_taken_by_label: string | null;
  after_taken_at: string | null;
  after_taken_by_label: string | null;
  sort_order: number | null;
  created_at: string;
  mobile_client_mutation_id?: string | null;
};

export type QualityFile = {
  /** Project-scoped persistent device path, hydrated from the offline photo cache. */
  local_uri?: string | null;
  deletion_pending?: boolean;
  is_outdated?: boolean;
  id: string;
  project_id: string;
  tower_id: string;
  defect_id: string | null;
  revision_id: string | null;
  revision_item_id: string | null;
  file_role:
    | "defect_photo"
    | "before_photo"
    | "after_photo"
    | "supporting"
    | "revision_pdf";
  file_name: string;
  mime_type: string | null;
  captured_at: string | null;
  uploaded_by_label: string | null;
  created_at: string;
};

export type QualityWorkflowOptions = {
  defectSeverities: DefectSeverity[];
  defectStatuses: DefectStatus[];
  revisionStatuses: RevisionStatus[];
  revisionItemStatuses: RevisionItemStatus[];
  inspectionStages: InspectionStage[];
};

export type QualityPayload = {
  payloadVersion?: number;
  projectId: string;
  generatedAt: string;
  project?: QualityProject | null;
  towers: QualityTower[];
  issueTypes: QualityIssueType[];

  /*
   * Compatibility arrays. Quality bootstrap v2 deliberately returns these
   * empty. Large registers are loaded through paginated list/detail APIs.
   */
  members: QualityMember[];
  revisions: QualityRevision[];
  items: QualityRevisionItem[];
  files: QualityFile[];
  defects: QualityDefect[];

  workflow: QualityWorkflowOptions;
};

export type QualityDefectListRow = QualityDefect & {
  evidenceCount: number;
  thumbnailFileId?: string | null;
};

export type QualityRevisionListRow = QualityRevision & {
  itemCount: number;
};

export type QualityListPage<T> = {
  projectId: string;
  rows: T[];
  nextOffset: number | null;
  generatedAt: string;
};

export type QualityDefectDetailPayload = {
  towerLabel?:string;
  projectId: string;
  generatedAt: string;
  defect: QualityDefect;
  files: QualityFile[];
};

export type QualityRevisionDetailPayload = {
  towerLabel?:string;
  projectId: string;
  generatedAt: string;
  revision: QualityRevision;
  items: QualityRevisionItem[];
  files: QualityFile[];
};

export type LocalQualityPhoto = {
  /** uri remains the original for backward compatibility; never watermark it. */
  originalUri?: string;
  /** JPEG repair derivative used only when a legacy source format is unsupported by the API. */
  uploadUri?: string;
  annotatedUri?: string;
  annotationKey?: string;
  watermarkContext?: Record<string, unknown>;
  width?: number; height?: number;
  watermarkPosition?: "top-left" | "top-right" | "bottom-left" | "bottom-right";
  id: string;
  uri: string;
  /** Legacy file URI alias retained while persisted queue payloads are normalized. */
  localUri?: string;
  name: string;
  mimeType: string;
  capturedAt: string;
};

export type DefectAssignee = {
  id: string;
  name: string;
  role: string;
};
