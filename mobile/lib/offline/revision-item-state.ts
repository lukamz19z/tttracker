import type { QualityRevisionDetailPayload, QualityRevisionItem } from "@/types/quality";

export type PendingItemState = {
  itemId: string;
  status: QualityRevisionItem["status"];
  rectificationComment?: string | null;
  operationalDetails?: QualityRevisionItem["operational_details"];
  issueTypeId?: string | null;
  memberNumbers?: string[];
};

/** Queue and workspace edits are the device's current finding state until confirmed. */
export function effectiveRevisionItems(items: QualityRevisionItem[], updates: PendingItemState[]): QualityRevisionItem[] {
  const latest = new Map(updates.map(update => [update.itemId, update]));
  return items.map(item => {
    const update = latest.get(item.id);
    return update ? {
      ...item,
      status: update.status,
      rectification_comment: update.rectificationComment === undefined ? item.rectification_comment : update.rectificationComment,
      operational_details: update.operationalDetails === undefined ? item.operational_details : update.operationalDetails,
      issue_type_id: update.issueTypeId === undefined ? item.issue_type_id : update.issueTypeId,
      member_numbers: update.memberNumbers === undefined ? item.member_numbers : update.memberNumbers,
      member_number: update.memberNumbers === undefined ? item.member_number : update.memberNumbers[0] ?? null,
    } : item;
  });
}

export function effectiveRevisionDetail(detail: QualityRevisionDetailPayload, updates: PendingItemState[]): QualityRevisionDetailPayload {
  return { ...detail, items: effectiveRevisionItems(detail.items, updates) };
}
