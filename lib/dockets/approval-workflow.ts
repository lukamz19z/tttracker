export type DocketApprovalRequirements = {
  internalReviewRequired: boolean;
  clientApprovalRequired: boolean;
};

export function submissionStatus(requirements: DocketApprovalRequirements): "submitted_bc" | "client_pending" | "final" {
  if (requirements.internalReviewRequired) return "submitted_bc";
  if (requirements.clientApprovalRequired) return "client_pending";
  return "final";
}

export function afterInternalApproval(requirements: DocketApprovalRequirements): "client_pending" | "final" {
  return requirements.clientApprovalRequired ? "client_pending" : "final";
}

export function docketApprovalRequirements(docket: {
  internal_review_required_at_submission?: boolean | null;
  client_approval_required_at_submission?: boolean | null;
}): DocketApprovalRequirements {
  // Historical submissions followed both stages. Null is deliberately not
  // resolved against today's project configuration.
  return {
    internalReviewRequired: docket.internal_review_required_at_submission ?? true,
    clientApprovalRequired: docket.client_approval_required_at_submission ?? true,
  };
}

export function docketStatusLabel(status: string | null | undefined) {
  switch (status) {
    case "draft": case "legacy": return "Draft";
    case "submitted_bc": return "Pending Internal Review";
    case "client_pending": return "Pending Client Approval";
    case "final": case "legacy_final": return "Final";
    case "bc_changes_requested": case "client_changes_requested": return "Changes Requested";
    default: return "Submitted";
  }
}

export function finalDeliveryState(docket: {
  final_email_sent_at?: string | null;
  final_sharepoint_item_id?: string | null;
  final_delivery_claimed_at?: string | null;
}, nowMs = Date.now()): "delivered" | "in_progress" | "claim" {
  if (docket.final_email_sent_at) return "delivered";
  const claimedAt = docket.final_delivery_claimed_at ? Date.parse(docket.final_delivery_claimed_at) : NaN;
  if (Number.isFinite(claimedAt) && claimedAt > nowMs - 10 * 60_000) return "in_progress";
  return "claim";
}
