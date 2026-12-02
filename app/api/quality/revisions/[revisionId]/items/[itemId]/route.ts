import { validateDetailValues, type DetailSchema } from "@/lib/quality/operational-details";
import { NextResponse } from "next/server";
import { qualityWorkflowAccess } from "@/lib/quality/workflow-access";
import { qualityApiError, assertQualityProjectAccess } from "@/lib/quality/server";
import { atomicQualityError } from "@/lib/quality/atomic-error";
import { normalizeQualityLegAssignment } from "@/lib/quality/leg";
import { normalizeMemberMarks } from "@/lib/quality/member-marks";

export async function PATCH(request: Request, context: { params: Promise<{ revisionId: string; itemId: string }> }) {
  try {
    const { service, user, role, label } = await qualityWorkflowAccess(request);
    const { revisionId, itemId } = await context.params;
    const item = await service.from("tower_revision_items").select("project_id,issue_type_id,operational_details").eq("id", itemId).eq("revision_id", revisionId).maybeSingle();
    if (item.error) throw new Error(item.error.message);
    if (!item.data) return NextResponse.json({ error: "Finding not found." }, { status: 404 });
    await assertQualityProjectAccess({ service, userId: user.id, role, projectId: item.data.project_id });
    const body = await request.json();
    const mapping: Record<string, string> = { leg: "leg", assignedFlag: "assigned_flag", issueTypeId: "issue_type_id", otherIssueText: "other_issue_text", towerSegment: "tower_segment", drawingNumber: "drawing_number", finding: "finding", rectificationComment: "rectification_comment", status: "status" };
    const patch: Record<string, unknown> = {};
    for (const [key, column] of Object.entries(mapping)) if (Object.hasOwn(body, key)) {
      if (body[key] !== null && (typeof body[key] !== "string" || body[key].length > 10000)) return NextResponse.json({ error: `Invalid ${key}.` }, { status: 400 });
      if(key === "leg") {
        try { patch[column]=normalizeQualityLegAssignment(body[key]); }
        catch(error) { return NextResponse.json({error:error instanceof Error?error.message:"Enter valid tower legs A, B, C or D."},{status:400}); }
      } else patch[column] = body[key]?.trim() || null;
    }
    if (Object.hasOwn(body,"memberNumbers") || Object.hasOwn(body,"memberNumber")) {
      if (Object.hasOwn(body,"memberNumbers") && body.memberNumbers !== null && !Array.isArray(body.memberNumbers)) return NextResponse.json({error:"Member marks must be a list of text values."},{status:400});
      if (Array.isArray(body.memberNumbers) && body.memberNumbers.some((value:unknown)=>typeof value!=="string")) return NextResponse.json({error:"Member marks must be text values."},{status:400});
      const marks=normalizeMemberMarks(Object.hasOwn(body,"memberNumbers")?body.memberNumbers:body.memberNumber);
      patch.member_numbers=marks;
      patch.member_number=marks[0]??null;
    }
    if (Object.hasOwn(body, "operationalDetails") || Object.hasOwn(body, "issueTypeId")) {
      const issueId = Object.hasOwn(body, "issueTypeId") ? body.issueTypeId : item.data.issue_type_id;
      const issue = issueId ? await service.from("project_field_issue_types").select("detail_schema,active,applies_to").eq("project_id", item.data.project_id).eq("id", issueId).maybeSingle() : null;
      if (issue?.error) throw new Error(issue.error.message);
      if (issueId && (!issue?.data || !["revision", "both"].includes(issue.data.applies_to) || (issueId !== item.data.issue_type_id && !issue.data.active))) return NextResponse.json({ error: "Select a configured issue type for this project." }, { status: 400 });
      const values = Object.hasOwn(body, "operationalDetails") ? body.operationalDetails : item.data.operational_details || {};
      const validation = validateDetailValues((issue?.data?.detail_schema || { fields: [] }) as DetailSchema, values);
      if (validation) return NextResponse.json({ error: validation }, { status: 400 });
      if (Object.hasOwn(body, "operationalDetails")) patch.operational_details = values;
    }
    if (!Number.isSafeInteger(body.expectedVersion) || !body.clientMutationId) return NextResponse.json({ error: "Refresh this FLI before saving; its version and edit request ID are required.", code: "RECONCILIATION_REQUIRED" }, { status: 409 });
    if (patch.status === "Rectified") {
      const evidence = await service.from("tower_quality_files")
        .select("file_role")
        .eq("revision_id", revisionId)
        .eq("revision_item_id", itemId)
        .eq("deletion_pending", false)
        .eq("is_outdated", false)
        .in("file_role", ["before_photo", "after_photo"]);
      if (evidence.error) throw new Error(evidence.error.message);
      const roles = new Set((evidence.data || []).map(row => row.file_role));
      if (!roles.has("before_photo") || !roles.has("after_photo")) {
        return NextResponse.json({ error: "An active Before and After photo are required to mark this finding Rectified." }, { status: 409 });
      }
    }
    const result = await service.rpc("update_v1_quality_item", { p_item: itemId, p_actor: user.id, p_version: body.expectedVersion, p_mutation: body.clientMutationId, p_patch: patch, p_label: label });
    if (result.error) { const error = atomicQualityError(result.error); return NextResponse.json({ error: error.message, code: error.status === 409 ? "RECONCILIATION_REQUIRED" : undefined }, { status: error.status }); }
    return NextResponse.json({ item: result.data });
  } catch (error) { const result = qualityApiError(error); return NextResponse.json({ error: result.message }, { status: result.status }); }
}
