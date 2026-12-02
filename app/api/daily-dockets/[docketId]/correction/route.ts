import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { hasV1FullAccess, userHasAccess } from "@/lib/access/server";
import { isConfiguredBcReviewer } from "@/lib/dockets/reviewers";

type Context = { params: Promise<{ docketId: string }> };
function serviceClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Daily Docket server configuration is missing.");
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

export async function POST(request: Request, context: Context) {
  try {
    const { docketId } = await context.params;
    const reason = String((await request.json().catch(() => ({})) as { reason?: string }).reason ?? "").trim();
    if (!reason) return NextResponse.json({ error: "A correction reason is required." }, { status: 400 });
    const service = serviceClient();
    const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
    let user = null;
    if (bearer) {
      const result = await service.auth.getUser(bearer);
      if (!result.error) user = result.data.user;
    } else {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!url || !anon) throw new Error("Supabase public configuration is missing.");
      const jar = await cookies();
      const client = createServerClient(url, anon, { cookies: {
        getAll: () => jar.getAll(),
        setAll: values => { try { values.forEach(({ name, value, options }) => jar.set(name, value, options)); } catch {} },
      } });
      const result = await client.auth.getUser();
      if (!result.error) user = result.data.user;
    }
    if (!user) return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
    const { data: docket, error } = await service.from("tower_daily_dockets")
      .select("id,project_id,approval_status,approval_revision,finalised_at,final_pdf_file_name,final_sharepoint_site_id,final_sharepoint_drive_id,final_sharepoint_folder_id,final_sharepoint_item_id,final_sharepoint_web_url,sharepoint_site_id,sharepoint_drive_id,sharepoint_folder_id,sharepoint_item_id,sharepoint_web_url,bc_submitted_at,bc_submitted_by,correction_state,final_email_sent_at,final_delivery_claimed_at,final_delivery_error,deleted_at")
      .eq("id", docketId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!docket || docket.deleted_at) return NextResponse.json({ error: "Daily Docket not found." }, { status: 404 });
    const [{ data: access, error: accessError }, fullAccess, approvalPermission, reviewer] = await Promise.all([
      service.from("project_access").select("user_id").eq("project_id", docket.project_id).eq("user_id", user.id).maybeSingle(),
      hasV1FullAccess(service, user.id), userHasAccess(service, user.id, "daily_dockets.approve"),
      isConfiguredBcReviewer(service, docket.project_id, user.id),
    ]);
    if (accessError) throw new Error(accessError.message);
    if (!access && !fullAccess) return NextResponse.json({ error: "You do not have access to this project." }, { status: 403 });
    if (!(fullAccess || approvalPermission || reviewer)) return NextResponse.json({ error: "You are not authorised to reopen this docket." }, { status: 403 });
    if (docket.approval_status !== "final") return NextResponse.json({ error: "Only a Final Daily Docket can be reopened for correction." }, { status: 409 });
    const now = new Date().toISOString();
    const updated = await service.from("tower_daily_dockets").update({
      approval_status: "draft", correction_state: true, reopened_at: now, reopened_by: user.id,
      correction_reason: reason, previous_finalised_at: docket.finalised_at,
      correction_previous_revision: Math.max(1, Number(docket.approval_revision) || 1),
      final_delivery_claimed_at: null, final_email_sent_at: null, final_delivery_error: null,
    }).eq("id", docketId).eq("approval_status", "final").select("id").maybeSingle();
    if (updated.error) throw new Error(updated.error.message);
    if (!updated.data) return NextResponse.json({ error: "The docket changed before it could be reopened." }, { status: 409 });
    const event = await service.from("tower_docket_workflow_events").insert({
      docket_id: docketId, project_id: docket.project_id, event_type: "reopened_for_correction",
      performed_by: user.id, performed_by_name: String(user.user_metadata?.full_name || user.user_metadata?.name || "").trim() || null,
      performed_by_email: user.email ?? null, comments: reason, revision: Math.max(1, Number(docket.approval_revision) || 1), created_at: now,
      metadata: { correction_reason: reason, reopened_at: now, previous_finalised_at: docket.finalised_at,
        previous_submitted_at: docket.bc_submitted_at, previous_submitted_by: docket.bc_submitted_by,
        previous_final_email_sent_at: docket.final_email_sent_at,
        previous_revision: docket.approval_revision, previous_final_pdf: {
          file_name: docket.final_pdf_file_name, site_id: docket.final_sharepoint_site_id, drive_id: docket.final_sharepoint_drive_id,
          folder_id: docket.final_sharepoint_folder_id, item_id: docket.final_sharepoint_item_id, web_url: docket.final_sharepoint_web_url,
        }, previous_active_pdf: { site_id: docket.sharepoint_site_id, drive_id: docket.sharepoint_drive_id,
          folder_id: docket.sharepoint_folder_id, item_id: docket.sharepoint_item_id, web_url: docket.sharepoint_web_url },
      },
    });
    if (event.error) {
      const restored = await service.from("tower_daily_dockets").update({
        approval_status: "final", correction_state: false, reopened_at: null, reopened_by: null,
        correction_reason: null, previous_finalised_at: null, correction_previous_revision: null,
        final_delivery_claimed_at: docket.final_delivery_claimed_at ?? null,
        final_email_sent_at: docket.final_email_sent_at ?? null, final_delivery_error: docket.final_delivery_error ?? null,
      }).eq("id", docketId).eq("approval_status", "draft").eq("reopened_at", now);
      if (restored.error) console.error("Correction audit rollback failed", { docketId, error: restored.error.message });
      throw new Error(`Correction audit history could not be recorded: ${event.error.message}`);
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Daily Docket correction reopen failed", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not reopen docket." }, { status: 500 });
  }
}
