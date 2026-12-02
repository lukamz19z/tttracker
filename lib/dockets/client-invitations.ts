import { createHash, randomBytes } from "node:crypto";
import { createDocketAdminSupabase } from "@/lib/dockets/server";
import { loadDocketPdfData } from "@/lib/dockets/finalise";
import { generateDailyDocketPdf } from "@/lib/dockets/daily-docket-pdf";
import { buildDailyDocketPdfFileName, ensureDailyDocketTowerFolder } from "@/lib/sharepoint/daily-dockets";
import { ensureDriveFolder, uploadDriveItemContent } from "@/lib/sharepoint/graph";
import { docketEmailShell, sendDailyDocketEmail } from "@/lib/email/daily-dockets";

type Admin = ReturnType<typeof createDocketAdminSupabase>;

export async function sendClientApprovalInvitations(admin: Admin, docketId: string, origin: string) {
  const { data: docket, error: docketError } = await admin.from("tower_daily_dockets").select("*").eq("id", docketId).single();
  if (docketError || !docket) throw new Error(`Client approval docket could not be loaded: ${docketError?.message ?? "Missing docket"}`);
  if (docket.approval_status !== "client_pending") throw new Error("Client approval is not pending.");
  const revision = Math.max(1, Number(docket.approval_revision) || 1);
  const { data: existing, error: existingError } = await admin.from("tower_docket_approvals")
    .select("id,recipient_email").eq("docket_id", docketId).eq("revision", revision).eq("stage", "client").eq("status", "pending");
  if (existingError) throw new Error(existingError.message);
  const { data: contacts, error: contactsError } = await admin.from("project_docket_contacts")
    .select("name,email").eq("project_id", docket.project_id).eq("active", true).eq("receives_approval", true);
  if (contactsError) throw new Error(`Client contacts could not be loaded: ${contactsError.message}`);
  if (!contacts?.length) throw new Error("No active client approval contacts are configured for this project.");
  const pendingEmails = new Set((existing ?? []).map((row) => String(row.recipient_email ?? "").toLowerCase()));
  const contactsToInvite = contacts.filter((contact) => !pendingEmails.has(contact.email.trim().toLowerCase()));
  if (!contactsToInvite.length) return { alreadyInvited: true, recipients: contacts.length, emailsSent: contacts.length };

  const data = await loadDocketPdfData(admin, docket);
  const project = data.project;
  const driveId = String(project.sharepoint_drive_id ?? "");
  const projectFolderId = String(project.sharepoint_folder_id ?? "");
  const towerName = String(data.tower.name ?? "").trim();
  const docketDate = String(docket.docket_date ?? "").slice(0, 10);
  if (!driveId || !projectFolderId || !towerName || !docketDate) throw new Error("Project SharePoint folder, tower or docket date is missing.");
  const pdf = generateDailyDocketPdf(data);
  const { towerFolder } = await ensureDailyDocketTowerFolder({ driveId, projectFolderId, towerName });
  const draftFolder = await ensureDriveFolder({ driveId, parentItemId: towerFolder.id, name: "Draft" });
  const fileName = buildDailyDocketPdfFileName({ towerName, docketDate }).replace(/\.pdf$/i, `-R${String(revision).padStart(2, "0")}-DRAFT.pdf`);
  const item = await uploadDriveItemContent({ driveId, parentItemId: draftFolder.id, fileName, content: pdf, contentType: "application/pdf" });
  const saved = await admin.from("tower_daily_dockets").update({
    draft_pdf_file_name: fileName, draft_pdf_generated_at: new Date().toISOString(),
    draft_sharepoint_site_id: project.sharepoint_site_id ?? null, draft_sharepoint_drive_id: driveId,
    draft_sharepoint_folder_id: draftFolder.id, draft_sharepoint_item_id: item.id,
    draft_sharepoint_web_url: item.webUrl ?? null,
  }).eq("id", docketId).eq("approval_status", "client_pending");
  if (saved.error) throw new Error(`Draft PDF reference could not be saved: ${saved.error.message}`);

  const expiry = new Date(Date.now() + 14 * 24 * 60 * 60_000).toISOString();
  let sent = 0;
  for (const contact of contactsToInvite) {
    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const inserted = await admin.from("tower_docket_approvals").insert({
      docket_id: docketId, project_id: docket.project_id, stage: "client", status: "pending", revision,
      recipient_name: contact.name, recipient_email: contact.email.trim().toLowerCase(),
      token_hash: tokenHash, token_expires_at: expiry, submitted_by: docket.bc_submitted_by,
      submitted_at: docket.bc_submitted_at,
    }).select("id").single();
    if (inserted.error || !inserted.data) throw new Error(`Client approval link could not be saved: ${inserted.error?.message ?? "Missing ID"}`);
    const approvalUrl = `${origin}/docket-approval/${encodeURIComponent(token)}`;
    const pdfUrl = `${origin}/api/daily-dockets/client/${encodeURIComponent(token)}/pdf`;
    try {
      await sendDailyDocketEmail({
        to: [contact.email],
        subject: `Daily Docket approval required - ${towerName} - ${docketDate} - R${String(revision).padStart(2, "0")}`,
        html: docketEmailShell("Daily Docket approval required", `<p>Please review this Daily Docket.</p><p><a href="${approvalUrl}">Review and approve</a> · <a href="${pdfUrl}">View draft PDF</a></p>`),
        idempotencyKey: `daily-docket-client-${docketId}-${revision}-${tokenHash}`,
      });
      sent++;
    } catch (error) {
      console.error("Daily Docket client invitation email failed", { docketId, recipient: contact.email, error });
      const retired = await admin.from("tower_docket_approvals").update({ status: "superseded", token_superseded_at: new Date().toISOString() })
        .eq("id", inserted.data.id).eq("status", "pending");
      if (retired.error) console.error("Failed invitation link could not be retired", { docketId, approvalId: inserted.data.id, error: retired.error });
    }
  }
  return { alreadyInvited: false, recipients: contacts.length, emailsSent: pendingEmails.size + sent };
}
