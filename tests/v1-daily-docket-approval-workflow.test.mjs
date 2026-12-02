import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { submissionStatus, afterInternalApproval, docketApprovalRequirements, docketStatusLabel, finalDeliveryState } from "../lib/dockets/approval-workflow.ts";
import { sendFinalPdfToSubmitter } from "../lib/dockets/final-email-delivery.ts";

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("all four project approval combinations reach the correct next stage", () => {
  const none = { internalReviewRequired: false, clientApprovalRequired: false };
  const internal = { internalReviewRequired: true, clientApprovalRequired: false };
  const client = { internalReviewRequired: false, clientApprovalRequired: true };
  const both = { internalReviewRequired: true, clientApprovalRequired: true };
  assert.equal(submissionStatus(none), "final");
  assert.equal(submissionStatus(internal), "submitted_bc");
  assert.equal(afterInternalApproval(internal), "final");
  assert.equal(submissionStatus(client), "client_pending");
  assert.equal(submissionStatus(both), "submitted_bc");
  assert.equal(afterInternalApproval(both), "client_pending");
  assert.equal(docketStatusLabel("submitted_bc"), "Pending Internal Review");
  assert.equal(docketStatusLabel("final"), "Final");
});

test("submission snapshots remain fixed when project settings change", () => {
  const submitted = { internal_review_required_at_submission: false, client_approval_required_at_submission: true };
  const changedProject = { internalReviewRequired: true, clientApprovalRequired: false };
  assert.deepEqual(docketApprovalRequirements(submitted), { internalReviewRequired: false, clientApprovalRequired: true });
  assert.equal(submissionStatus(docketApprovalRequirements(submitted)), "client_pending");
  assert.equal(submissionStatus(changedProject), "submitted_bc");
  assert.deepEqual(docketApprovalRequirements({}), { internalReviewRequired: true, clientApprovalRequired: true });
});

test("submission, review, PDF and delivery use the approval snapshot", async () => {
  const [submit, review, client, pdf, delivery] = await Promise.all([
    read("app/api/daily-dockets/[docketId]/submit-bc/route.ts"),
    read("app/api/daily-dockets/[docketId]/bc-review/route.ts"),
    read("app/api/daily-dockets/client/[token]/route.ts"),
    read("lib/dockets/daily-docket-pdf.ts"),
    read("lib/dockets/finalise.ts"),
  ]);
  assert.match(submit, /internal_review_required_at_submission: requirements\.internalReviewRequired/);
  assert.match(submit, /client_approval_required_at_submission: requirements\.clientApprovalRequired/);
  assert.match(submit, /nextStatus === "final"[\s\S]*deliverFinalDailyDocket/);
  assert.match(submit, /nextStatus === "client_pending"[\s\S]*sendClientApprovalInvitations/);
  assert.match(review, /!docketApprovalRequirements\(docket\)\.clientApprovalRequired[\s\S]*deliverFinalDailyDocket/);
  assert.match(client, /docketApprovalRequirements\(docket\)\.internalReviewRequired && !bcApprovalData/);
  assert.match(pdf, /internal_review_required_at_submission !== false/);
  assert.match(pdf, /client_approval_required_at_submission !== false/);
  assert.match(delivery, /final_sharepoint_item_id/);
  assert.match(delivery, /sendFinalPdfToSubmitter/);
});

test("optional stages do not demand their disabled reviewer or client contact", async () => {
  const [submit, review, invitations] = await Promise.all([
    read("app/api/daily-dockets/[docketId]/submit-bc/route.ts"),
    read("app/api/daily-dockets/[docketId]/bc-review/route.ts"),
    read("lib/dockets/client-invitations.ts"),
  ]);
  assert.match(submit, /requirements\.internalReviewRequired\s*\? await getBcReviewerRecipients/);
  assert.match(submit, /bearerToken\s*\? \{ internalReviewRequired: true, clientApprovalRequired: true \}/);
  assert.match(submit, /requirements\.internalReviewRequired && reviewers\.length === 0/);
  assert.match(review, /!docketApprovalRequirements\(docket\)\.clientApprovalRequired/);
  assert.match(invitations, /No active client approval contacts are configured/);
});

test("final delivery retries reuse the authoritative PDF and email idempotency key", async () => {
  const [delivery, email, client] = await Promise.all([
    read("lib/dockets/finalise.ts"),
    read("lib/email/daily-dockets.ts"),
    read("app/api/daily-dockets/client/[token]/route.ts"),
  ]);
  assert.match(delivery, /finalDeliveryState\(docket\)/);
  assert.match(delivery, /final_delivery_claimed_at\.is\.null/);
  assert.match(delivery, /downloadDriveItemContent/);
  assert.match(delivery, /docket\.final_sharepoint_item_id[\s\S]*uploadDriveItemContent/);
  assert.match(email, /idempotencyKey \? \{ idempotencyKey \}/);
  assert.match(client, /await deliverFinalDailyDocket\(admin, docket\.id\)/);
});

test("concurrent or repeated final delivery cannot claim a second email", () => {
  const now = Date.parse("2026-12-02T00:00:00Z");
  assert.equal(finalDeliveryState({}, now), "claim");
  assert.equal(finalDeliveryState({ final_delivery_claimed_at: new Date(now - 30_000).toISOString() }, now), "in_progress");
  assert.equal(finalDeliveryState({ final_delivery_claimed_at: new Date(now - 11 * 60_000).toISOString() }, now), "claim");
  assert.equal(finalDeliveryState({ final_email_sent_at: new Date(now - 1000).toISOString(), final_sharepoint_item_id: "stored-pdf" }, now), "delivered");
  assert.equal(finalDeliveryState({ final_email_sent_at: new Date(now - 1000).toISOString() }, now), "delivered");
});

test("no approvals: an already published final PDF goes to the actual submitter exactly once", async () => {
  const requirements = { internalReviewRequired: false, clientApprovalRequired: false };
  assert.equal(submissionStatus(requirements), "final");
  const bytes = new Uint8Array([37, 80, 68, 70, 45, 49]);
  let sentAt = null;
  let sends = 0;
  let marks = 0;
  const logs = [];
  const input = {
    docketId: "docket-1", submittedBy: "actual-submitter-id", finalEmailSentAt: sentAt,
    fileName: "final.pdf", filePath: "stored-sharepoint-path", pdfBytes: bytes,
    revision: 1, towerName: "Tower 1", docketDate: "2026-12-02",
  };
  const deps = {
    resolveSubmitterEmail: async (id) => {
      assert.equal(id, "actual-submitter-id");
      return "submitter@example.com";
    },
    send: async (message) => {
      sends++;
      assert.equal(message.to, "submitter@example.com");
      assert.equal(message.fileName, "final.pdf");
      assert.deepEqual(message.pdfBytes, bytes);
      assert.match(message.idempotencyKey, /docket-1-revision-1-submitter/);
      return { id: "provider-message-1" };
    },
    markSent: async (providerId) => {
      assert.equal(providerId, "provider-message-1");
      marks++;
      sentAt = "2026-12-02T01:00:00Z";
    },
    log: (event, details) => logs.push({ event, details }),
  };
  const first = await sendFinalPdfToSubmitter(input, deps);
  const second = await sendFinalPdfToSubmitter({ ...input, finalEmailSentAt: sentAt }, deps);
  assert.equal(first.providerId, "provider-message-1");
  assert.deepEqual(second, { alreadySent: true });
  assert.equal(sends, 1);
  assert.equal(marks, 1);
  assert.equal(sentAt, "2026-12-02T01:00:00Z");
  assert.ok(logs.some((entry) => entry.event === "email_provider_response" && entry.details.providerId === "provider-message-1"));
});

test("failed submitter email leaves the final delivery marker unset for retry", async () => {
  let marks = 0;
  await assert.rejects(sendFinalPdfToSubmitter({
    docketId: "docket-2", submittedBy: "submitter-id", finalEmailSentAt: null,
    fileName: "final.pdf", filePath: "stored-sharepoint-path", pdfBytes: new Uint8Array([1]),
    revision: 1, towerName: "Tower 1", docketDate: "2026-12-02",
  }, {
    resolveSubmitterEmail: async () => "submitter@example.com",
    send: async () => { throw new Error("provider unavailable"); },
    markSent: async () => { marks++; },
    log: () => {},
  }), /provider unavailable/);
  assert.equal(marks, 0);
});

test("stored final PDF attachment is downloaded without another publication", async () => {
  const delivery = await read("lib/dockets/finalise.ts");
  const storedBranch = delivery.match(/if \(storedItemId && storedDriveId && fileName && activePdfRevision === revision\) \{([\s\S]*?)\n    \} else \{/);
  assert.ok(storedBranch);
  assert.match(storedBranch[1], /downloadDriveItemContent/);
  assert.doesNotMatch(storedBranch[1], /generateDailyDocketPdf|uploadDriveItemContent|ensureDriveFolder/);
});
