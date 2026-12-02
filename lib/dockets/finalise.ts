import { createDocketAdminSupabase } from "@/lib/dockets/server";
import { generateDailyDocketPdf, type DailyDocketClientContentKey, type DailyDocketBundleTransfer } from "@/lib/dockets/daily-docket-pdf";
import { loadSystemPdfBranding } from "@/lib/branding/server";
import { docketEmailShell, sendDailyDocketEmail } from "@/lib/email/daily-dockets";
import { sendFinalPdfToSubmitter } from "@/lib/dockets/final-email-delivery";
import { finalDeliveryState } from "@/lib/dockets/approval-workflow";
import { buildDailyDocketPdfFileName, ensureDailyDocketTowerFolder } from "@/lib/sharepoint/daily-dockets";
import { downloadDriveItemContent, ensureDriveFolder, uploadDriveItemContent } from "@/lib/sharepoint/graph";

type Admin = ReturnType<typeof createDocketAdminSupabase>;
type Row = Record<string, unknown>;
const CONTENT_KEYS: DailyDocketClientContentKey[] = [
  "daily_site_summary", "rfi_references", "progress", "workforce", "raw_manhours", "plant",
  "mobilisation", "travel", "delays", "missing_materials", "received_materials", "bundle_transfers", "safety",
];

export async function snapshotDocketPdfContent(admin: Admin, docketId: string, projectId: string, revision: number, selectedBy: string) {
  const { data: existing, error: existingError } = await admin.from("tower_docket_client_content")
    .select("id").eq("docket_id", docketId).eq("revision", revision).limit(1);
  if (existingError) throw new Error(`Docket PDF section snapshot could not be checked: ${existingError.message}`);
  if (existing?.length) return;
  const { data: defaults, error: defaultsError } = await admin.from("project_docket_client_content")
    .select("content_key,included_by_default").eq("project_id", projectId);
  if (defaultsError) throw new Error(`Project PDF section settings could not be loaded: ${defaultsError.message}`);
  const configured = new Map((defaults ?? []).map((row) => [row.content_key, row.included_by_default]));
  const selectedAt = new Date().toISOString();
  const rows = CONTENT_KEYS.map((contentKey) => ({
    docket_id: docketId, project_id: projectId, revision, content_key: contentKey,
    included: configured.get(contentKey) ?? true, selected_by: selectedBy, selected_at: selectedAt,
  }));
  const saved = await admin.from("tower_docket_client_content")
    .upsert(rows, { onConflict: "docket_id,revision,content_key", ignoreDuplicates: true });
  if (saved.error) throw new Error(`Docket PDF section snapshot could not be saved: ${saved.error.message}`);
}

function requireData<T>(result: { data: T | null; error: { message: string } | null }, label: string): T {
  if (result.error || result.data === null) throw new Error(`${label}: ${result.error?.message ?? "No data returned"}`);
  return result.data;
}

async function contentKeys(admin: Admin, docketId: string, projectId: string, revision: number) {
  const [snapshot, defaults] = await Promise.all([
    admin.from("tower_docket_client_content").select("content_key,included").eq("docket_id", docketId).eq("revision", revision),
    admin.from("project_docket_client_content").select("content_key,included_by_default").eq("project_id", projectId),
  ]);
  const saved = requireData(snapshot, "Docket PDF sections");
  const configured = requireData(defaults, "Project PDF sections");
  const rows = saved.length ? saved.map((r) => ({ key: r.content_key, included: r.included })) :
    configured.map((r) => ({ key: r.content_key, included: r.included_by_default }));
  const selected = rows.length ? CONTENT_KEYS.filter((key) => rows.some((row) => row.key === key && row.included)) : CONTENT_KEYS;
  if (!selected.length) throw new Error("No Daily Docket PDF sections are enabled for this revision.");
  return selected;
}

export async function loadDocketPdfData(admin: Admin, docket: Row) {
  const id = String(docket.id);
  const projectId = String(docket.project_id);
  const towerId = String(docket.tower_id);
  const [project, tower, towers, labour, plant, delays, progress, hourAllocations, materialEvents, materialHistory, bundleTransfers, branding, sections] = await Promise.all([
    admin.from("projects").select("*").eq("id", projectId).single(),
    admin.from("towers").select("*").eq("id", towerId).single(),
    admin.from("towers").select("id,name,line,extra_data").eq("project_id", projectId),
    admin.from("tower_docket_labour").select("*").eq("docket_id", id).order("worker_name"),
    admin.from("tower_docket_plant").select("*").eq("docket_id", id),
    admin.from("tower_docket_delays").select("*").eq("docket_id", id).order("created_at"),
    admin.from("tower_docket_progress").select("*").eq("docket_id", id),
    admin.from("tower_docket_hour_allocations").select("*").eq("docket_id", id).order("created_at"),
    admin.from("tower_material_events").select("*,tower_material_event_items(*),tower_material_event_people(*),tower_material_event_plant(*)").eq("docket_id", id).order("occurred_at"),
    admin.from("tower_material_events").select("*,tower_material_event_items(*),tower_material_event_people(*),tower_material_event_plant(*)").eq("tower_id", towerId).order("occurred_at"),
    admin.from("tower_material_transfers").select("*").eq("destination_docket_id", id).order("transferred_at"),
    loadSystemPdfBranding(),
    contentKeys(admin, id, projectId, Math.max(1, Number(docket.approval_revision) || 1)),
  ]);
  const transfers = requireData(bundleTransfers, "Bundle transfers") as DailyDocketBundleTransfer[];
  let transferEvents: Row[] = [];
  if (transfers.length) {
    const result = await admin.from("tower_material_events")
      .select("*,tower_material_event_items(*),tower_material_event_people(*),tower_material_event_plant(*)")
      .in("transfer_id", transfers.map((transfer) => transfer.id)).in("event_type", ["missing", "found_received"]);
    transferEvents = requireData(result, "Transfer history") as Row[];
  }
  return {
    project: requireData(project, "Project") as Row,
    tower: requireData(tower, "Tower") as Row,
    docket,
    towers: requireData(towers, "Project towers") as Row[],
    labour: requireData(labour, "Labour") as Row[],
    plant: requireData(plant, "Plant") as Row[],
    delays: requireData(delays, "Delays") as Row[],
    progress: requireData(progress, "Progress") as Row[],
    hourAllocations: requireData(hourAllocations, "Hour allocations") as Row[],
    materialEvents: requireData(materialEvents, "Material events") as Row[],
    materialHistory: requireData(materialHistory, "Material history") as Row[],
    bundleTransfers: transfers,
    transferEvents,
    branding,
    clientContentKeys: sections,
  };
}

/** Complete PDF/email delivery for a docket whose approval status is already final.
 * A persistent claim prevents concurrent attempts; a stale claim can be retried.
 * SharePoint uses the revision's deterministic filename and Resend uses an idempotency key.
 */
export async function deliverFinalDailyDocket(admin: Admin, docketId: string) {
  const docket = requireData(await admin.from("tower_daily_dockets").select("*").eq("id", docketId).single(), "Final docket") as Row;
  if (docket.approval_status !== "final") throw new Error("The Daily Docket has not reached Final.");
  const state = finalDeliveryState(docket);
  if (state === "delivered") {
    console.info("[DAILY DOCKET FINAL EMAIL]", { event: "already_marked_sent", docketId, submittedBy: docket.bc_submitted_by, finalEmailSentAt: docket.final_email_sent_at });
    return { delivered: true, alreadyDelivered: true };
  }
  if (state === "in_progress") {
    console.info("[DAILY DOCKET FINAL EMAIL]", { event: "delivery_in_progress", docketId, submittedBy: docket.bc_submitted_by, claimedAt: docket.final_delivery_claimed_at });
    return { delivered: false, inProgress: true };
  }
  const now = new Date().toISOString();
  const staleBefore = new Date(Date.now() - 10 * 60_000).toISOString();
  const claim = await admin.from("tower_daily_dockets").update({ final_delivery_claimed_at: now, final_delivery_error: null })
    .eq("id", docketId).eq("approval_status", "final").or(`final_delivery_claimed_at.is.null,final_delivery_claimed_at.lt.${staleBefore}`)
    .select("id").maybeSingle();
  if (claim.error) throw new Error(`Final delivery claim failed: ${claim.error.message}`);
  if (!claim.data) return { delivered: false, inProgress: true };
  try {
    const storedItemId = String(docket.final_sharepoint_item_id ?? "").trim();
    const storedDriveId = String(docket.final_sharepoint_drive_id ?? "").trim();
    let fileName = String(docket.final_pdf_file_name ?? "").trim();
    let filePath = String(docket.final_sharepoint_web_url ?? "").trim() || null;
    let towerName = "Tower";
    let pdf: Uint8Array;
    const docketDate = String(docket.docket_date ?? "").slice(0, 10);
    const revision = Math.max(1, Number(docket.approval_revision) || 1);
    const activePdfRevision = Number(docket.final_pdf_revision ?? 0) || 0;
    if (storedItemId && storedDriveId && fileName && activePdfRevision === revision) {
      // The final PDF already exists. Do not rebuild it or touch its folder or
      // SharePoint metadata just to deliver the email attachment.
      pdf = (await downloadDriveItemContent({ driveId: storedDriveId, itemId: storedItemId })).content;
      const towerResult = await admin.from("towers").select("name").eq("id", String(docket.tower_id)).maybeSingle();
      if (!towerResult.error) towerName = String(towerResult.data?.name ?? "Tower").trim() || "Tower";
      filePath ??= `drive:${storedDriveId}/item:${storedItemId}`;
    } else {
      const data = await loadDocketPdfData(admin, docket);
      const project = data.project;
      const driveId = String(project.sharepoint_drive_id ?? "");
      const projectFolderId = String(project.sharepoint_folder_id ?? "");
      towerName = String(data.tower.name ?? "").trim();
      if (!driveId || !projectFolderId || !towerName || !docketDate) throw new Error("Project SharePoint folder, tower or docket date is missing.");
      pdf = generateDailyDocketPdf(data);
      const { towerFolder } = await ensureDailyDocketTowerFolder({ driveId, projectFolderId, towerName });
      const finalFolder = await ensureDriveFolder({ driveId, parentItemId: towerFolder.id, name: "Final" });
      fileName = buildDailyDocketPdfFileName({ towerName, docketDate }).replace(/\.pdf$/i, `-R${String(revision).padStart(2, "0")}-FINAL.pdf`);
      const item = await uploadDriveItemContent({ driveId, parentItemId: finalFolder.id, fileName, content: pdf, contentType: "application/pdf" });
      filePath = item.webUrl ?? `drive:${driveId}/item:${item.id}`;
      const published = await admin.from("tower_daily_dockets").update({
        final_pdf_file_name: fileName, final_pdf_generated_at: now,
        final_pdf_revision: revision,
        final_sharepoint_site_id: project.sharepoint_site_id ?? null, final_sharepoint_drive_id: driveId,
        final_sharepoint_folder_id: finalFolder.id, final_sharepoint_item_id: item.id,
        final_sharepoint_web_url: item.webUrl ?? null,
        pdf_file_name: fileName, pdf_generated_at: now,
        sharepoint_site_id: project.sharepoint_site_id ?? null, sharepoint_drive_id: driveId,
        sharepoint_folder_id: finalFolder.id, sharepoint_item_id: item.id,
        sharepoint_web_url: item.webUrl ?? null, docket_file_url: item.webUrl ?? null,
        sharepoint_synced_at: now, sharepoint_sync_status: "published", sharepoint_sync_error: null,
      }).eq("id", docketId).eq("approval_status", "final").select("id").single();
      requireData(published, "Final PDF reference");
    }
    const delivery = await sendFinalPdfToSubmitter({
      docketId, submittedBy: String(docket.bc_submitted_by ?? "") || null,
      finalEmailSentAt: docket.final_email_sent_at ? String(docket.final_email_sent_at) : null,
      fileName, filePath, pdfBytes: pdf, revision, towerName, docketDate,
      corrected: Boolean(docket.correction_state),
    }, {
      resolveSubmitterEmail: async (userId) => {
        const result = await admin.auth.admin.getUserById(userId);
        if (result.error) throw new Error(`Submitting user email lookup failed: ${result.error.message}`);
        return result.data?.user?.email ?? "";
      },
      send: async (message) => sendDailyDocketEmail({
        to: [message.to], subject: message.subject,
        html: docketEmailShell("Final Daily Docket", `<p>${message.html}</p>`),
        attachments: [{ name: message.fileName, contentType: "application/pdf", contentBytes: Buffer.from(message.pdfBytes).toString("base64") }],
        idempotencyKey: message.idempotencyKey,
      }),
      markSent: async (providerId) => {
        const sent = await admin.from("tower_daily_dockets").update({
          final_email_sent_at: new Date().toISOString(), final_delivery_claimed_at: null, final_delivery_error: null,
          correction_state: false,
        }).eq("id", docketId).eq("approval_status", "final").select("id").maybeSingle();
        if (sent.error || !sent.data) throw new Error(`Final email ${providerId} was accepted but the delivery marker could not be saved: ${sent.error?.message ?? "Docket status changed"}`);
      },
      log: (event, details) => console.info("[DAILY DOCKET FINAL EMAIL]", { event, ...details }),
    });
    return { delivered: true, alreadyDelivered: false, fileName, webUrl: filePath, providerId: delivery.providerId };
  } catch (error) {
    const failed = await admin.from("tower_daily_dockets").update({ final_delivery_claimed_at: null, final_delivery_error: error instanceof Error ? error.message : String(error) })
      .eq("id", docketId).eq("approval_status", "final");
    if (failed.error) console.error("Daily Docket final delivery error could not be recorded", { docketId, error: failed.error });
    throw error;
  }
}
