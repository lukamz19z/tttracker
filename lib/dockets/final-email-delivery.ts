export type FinalEmailInput = {
  docketId: string;
  submittedBy: string | null;
  finalEmailSentAt: string | null;
  fileName: string;
  filePath: string | null;
  pdfBytes: Uint8Array;
  revision: number;
  towerName: string;
  docketDate: string;
  corrected?: boolean;
};

export type FinalEmailDependencies = {
  resolveSubmitterEmail: (userId: string) => Promise<string>;
  send: (message: {
    to: string;
    subject: string;
    html: string;
    fileName: string;
    pdfBytes: Uint8Array;
    idempotencyKey: string;
  }) => Promise<{ id: string }>;
  markSent: (providerId: string) => Promise<void>;
  log: (event: string, details: Record<string, unknown>) => void;
};

export async function sendFinalPdfToSubmitter(input: FinalEmailInput, deps: FinalEmailDependencies) {
  if (input.finalEmailSentAt) return { alreadySent: true };
  const submittedBy = String(input.submittedBy ?? "").trim();
  const baseDetails = {
    docketId: input.docketId,
    submittedBy,
    finalPdfFileName: input.fileName,
    finalPdfPath: input.filePath,
  };

  try {
    if (!submittedBy) throw new Error("The Daily Docket submitting user is missing.");
    const email = (await deps.resolveSubmitterEmail(submittedBy)).trim().toLowerCase();
    if (!email) throw new Error(`The submitting user ${submittedBy} has no email address.`);
    const details = { ...baseDetails, submitterEmail: email };
    deps.log("submitter_resolved", details);
    deps.log("email_send_start", details);
    const provider = await deps.send({
      to: email,
      subject: `${input.corrected ? "Corrected Final Daily Docket" : "Final Daily Docket"} - ${input.towerName} - ${input.docketDate} - R${String(input.revision).padStart(2, "0")}`,
      html: input.corrected ? "Your corrected Daily Docket is final. The revised controlled PDF is attached; the previous revision is retained for audit." : "Your Daily Docket is final. The controlled PDF is attached.",
      fileName: input.fileName,
      pdfBytes: input.pdfBytes,
      idempotencyKey: `daily-docket-final-${input.docketId}-revision-${input.revision}-submitter`,
    });
    if (!provider.id) throw new Error("The email provider did not return a message ID.");
    deps.log("email_provider_response", { ...details, providerId: provider.id, accepted: true });
    await deps.markSent(provider.id);
    deps.log("email_send_success", { ...details, providerId: provider.id });
    return { alreadySent: false, providerId: provider.id, email };
  } catch (error) {
    deps.log("email_send_failure", { ...baseDetails, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}
