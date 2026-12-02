import { NextResponse } from "next/server";
import { createDocketAdminSupabase, requireAuthenticatedProjectUser } from "@/lib/dockets/server";
import { sendClientApprovalInvitations } from "@/lib/dockets/client-invitations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ docketId: string }> }) {
  try {
    const { docketId } = await context.params;
    const admin = createDocketAdminSupabase();
    const { data: docket, error } = await admin.from("tower_daily_dockets")
      .select("id,project_id,approval_status,internal_review_required_at_submission")
      .eq("id", docketId).is("deleted_at", null).maybeSingle();
    if (error || !docket) return NextResponse.json({ error: "Daily Docket not found." }, { status: 404 });
    await requireAuthenticatedProjectUser(docket.project_id);
    if (docket.approval_status !== "client_pending" || docket.internal_review_required_at_submission !== false) {
      return NextResponse.json({ error: "Client-only approval is not pending for this docket." }, { status: 409 });
    }
    const result = await sendClientApprovalInvitations(admin, docketId, process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("DAILY DOCKET CLIENT INVITATION ERROR", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Client invitation failed." }, { status: 500 });
  }
}
