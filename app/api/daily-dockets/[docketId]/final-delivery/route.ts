import { NextResponse } from "next/server";
import { createDocketAdminSupabase, requireAuthenticatedProjectUser } from "@/lib/dockets/server";
import { deliverFinalDailyDocket } from "@/lib/dockets/finalise";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_request: Request, context: { params: Promise<{ docketId: string }> }) {
  try {
    const { docketId } = await context.params;
    const admin = createDocketAdminSupabase();
    const { data: docket, error } = await admin.from("tower_daily_dockets")
      .select("id,project_id,approval_status,internal_review_required_at_submission").eq("id", docketId).is("deleted_at", null).maybeSingle();
    if (error || !docket) return NextResponse.json({ error: "Daily Docket not found." }, { status: 404 });
    await requireAuthenticatedProjectUser(docket.project_id);
    if (docket.approval_status !== "final") return NextResponse.json({ error: "This docket is not final." }, { status: 409 });
    if (docket.internal_review_required_at_submission === null) return NextResponse.json({ error: "Historical final dockets are not redelivered from this workflow." }, { status: 409 });
    const result = await deliverFinalDailyDocket(admin, docketId);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error("DAILY DOCKET FINAL DELIVERY ERROR", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Final delivery failed." }, { status: 500 });
  }
}
