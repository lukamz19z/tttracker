import { jsPDF } from "jspdf";
import { formatQualityDateTime, qualityCaptureLabel } from "./date-time";
import { sourceDateDisplay } from "./punchlist-import-values";
import type { DetailValues } from "./operational-details";
import { qualityLegLabel } from "./leg";

export type RevisionPdfBranding = {
  logoDataUrl?: string | null;
  companyName?: string | null;
  abn?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  suburb?: string | null;
  state?: string | null;
  postcode?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
};

export type RevisionPdfPhoto = {
  id: string;
  fileName: string;
  mimeType: string;
  imageBuffer?: Uint8Array | null;
  /** Used only for branding assets, never for evidence photos. */
  dataUrl?: string;
  capturedAt?: string | null;
  recordedAt?: string | null;
  capturedBy?:string|null; capturedDate?:string|null;
  uploadedByLabel?: string | null;
  missingFromSharePoint?: boolean;
  unavailableMessage?: string;
};

function photoCaptureLabel(photo:RevisionPdfPhoto|undefined,timeZone?:unknown) {
  return !photo?.capturedAt && photo?.capturedDate ? `Captured ${sourceDateDisplay(photo.capturedDate)} (time unknown)` : qualityCaptureLabel(photo?.capturedAt,timeZone,photo?.recordedAt);
}

export type RevisionPdfItem = {
  sourceDate?: string | null;
  sourceType?: string | null;
  externalReference?: string | null;
  inspectorComment?: string | null;
  inspectorName?:string|null; importedByLabel?:string|null;
  actionedBy?: string | null;
  actionedAt?: string | null;
  assignedFlag?: string | null;
  leg?: string | null;
  itemReference?: string | null;
  itemNumber: number;
  issueType: string;
  towerSegment?: string | null;
  memberNumber?: string | null;
  memberNumbers?: string[] | null;
  drawingNumber?: string | null;
  operationalDetails?: DetailValues | null;
  operationalDetailFields?: {key:string;label:string;value:string}[];
  finding?: string | null;
  rectificationComment?: string | null;
  status: string;
  beforeTakenAt?: string | null;
  beforeTakenByLabel?: string | null;
  afterTakenAt?: string | null;
  afterTakenByLabel?: string | null;
  beforePhotos: RevisionPdfPhoto[];
  afterPhotos: RevisionPdfPhoto[];
};

export type RevisionPdfData = {
  timeZone?: string | null;
  projectName: string;
  projectNumber: string;
  towerName: string;
  fliNumber: string;
  reportRevision: number;
  reportState?:string;
  inspectionStage: string;
  inspectionDate: string;
  clientInspector?: string | null;
  clientCompany?: string | null;
  clientReference?: string | null;
  notes?: string | null;
  generatedBy: string;
  generatedAt: string;
  branding?: RevisionPdfBranding | null;
  items: RevisionPdfItem[];
};

const C = {
  navy: [15, 23, 42] as const,
  slate: [71, 85, 105] as const,
  muted: [100, 116, 139] as const,
  border: [203, 213, 225] as const,
  soft: [248, 250, 252] as const,
  white: [255, 255, 255] as const,
  green: [4, 120, 87] as const,
};

function text(value: unknown) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function date(value: string | null | undefined, withTime = false) {
  if (!value) return "-";
  if (!withTime && /^\d{4}-\d{2}-\d{2}$/.test(value)) return sourceDateDisplay(value);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en-AU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(withTime
      ? { hour: "2-digit", minute: "2-digit", hour12: true }
      : {}),
  }).format(parsed);
}

function imageFormat(mimeType: string, dataUrl = "") {
  const type = mimeType.toLowerCase();
  if (type.includes("png") || dataUrl.startsWith("data:image/png")) return "PNG";
  return "JPEG";
}

export function generateRevisionPdf(data: RevisionPdfData): Uint8Array {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  const pageWidth = 210;
  const margin = 13;
  const contentWidth = pageWidth - margin * 2;

  const setText = (rgb: readonly [number, number, number]) =>
    doc.setTextColor(rgb[0], rgb[1], rgb[2]);
  const setFill = (rgb: readonly [number, number, number]) =>
    doc.setFillColor(rgb[0], rgb[1], rgb[2]);
  const setDraw = (rgb: readonly [number, number, number]) =>
    doc.setDrawColor(rgb[0], rgb[1], rgb[2]);

  function businessLine() {
    const branding = data.branding;
    if (!branding) return "";
    const address = [
      [branding.addressLine1, branding.addressLine2].filter(Boolean).join(", "),
      [branding.suburb, branding.state, branding.postcode].filter(Boolean).join(" "),
    ].filter(Boolean);
    return [
      branding.abn ? `ABN ${branding.abn}` : "",
      ...address,
      branding.phone || "",
      branding.email || "",
      branding.website || "",
    ]
      .filter(Boolean)
      .join("  •  ");
  }

  function drawHeader() {
    setFill(C.white);
    doc.rect(0, 0, pageWidth, 34, "F");

    const logo = data.branding?.logoDataUrl;
    if (logo?.startsWith("data:image/")) {
      try {
        doc.addImage(
          logo,
          imageFormat("", logo),
          margin,
          6,
          24,
          14,
          undefined,
          "FAST",
        );
      } catch {
        // Fall back to company text below.
      }
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    setText(C.navy);
    doc.text("FIELD INSPECTION / RECTIFICATION REPORT", 43, 11.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    setText(C.slate);
    doc.text(
      [data.projectNumber, data.projectName].filter(Boolean).join(" - ") || "Project",
      43,
      17.5,
    );
    doc.text(`${data.towerName}  •  ${data.fliNumber}`, 43, 22.5);

    const details = businessLine();
    if (details) {
      doc.setFontSize(6.2);
      setText(C.muted);
      const lines = doc.splitTextToSize(details, 145) as string[];
      doc.text(lines.slice(0, 2), 43, 27.2);
    }

    setFill([236, 253, 245]);
    doc.roundedRect(168, 7, 29, 13, 2, 2, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    setText(C.green);
    doc.text(`R${String(data.reportRevision).padStart(2, "0")}`, 182.5, 15, {
      align: "center",
    });

    setDraw(C.border);
    doc.line(margin, 34, pageWidth - margin, 34);
  }

  function drawFooter() {
    const total = doc.getNumberOfPages();
    for (let page = 1; page <= total; page += 1) {
      doc.setPage(page);
      setDraw(C.border);
      doc.line(margin, 283, pageWidth - margin, 283);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(6.5);
      setText(C.muted);
      doc.text(
        "TTTracker · BC Contracting · Controlled Quality Record · Uncontrolled when printed",
        margin,
        288,
      );
      doc.text(`Page ${page} of ${total}`, pageWidth - margin, 288, {
        align: "right",
      });
    }
  }

  function keyValue(x: number, y: number, label: string, value: string, width = 84) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.5);
    setText(C.muted);
    doc.text(label.toUpperCase(), x, y);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    setText(C.navy);
    const lines = doc.splitTextToSize(value || "-", width) as string[];
    doc.text(lines.slice(0, 2), x, y + 4.5);
  }

  function drawPhoto(
    photo: RevisionPdfPhoto | undefined,
    x: number,
    y: number,
    width: number,
    height: number,
    title: string,
  ) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    setText(C.navy);
    doc.text(title.toUpperCase(), x, y - 2.5);

    setFill(C.soft);
    setDraw(C.border);
    doc.roundedRect(x, y, width, height, 2, 2, "FD");

    if (!photo?.imageBuffer?.byteLength) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8);
      setText(C.muted);
      doc.text(photo?.unavailableMessage || (photo?.missingFromSharePoint ? "Evidence unavailable / missing from SharePoint" : title.toLowerCase().includes("after") ? "After evidence pending" : "Before evidence not available"), x + width / 2, y + height / 2, { align: "center", maxWidth: width - 8 });
      return;
    }

    try {
      const props = doc.getImageProperties(photo.imageBuffer);
      const ratio = props.width / props.height;
      let drawWidth = width - 4;
      let drawHeight = drawWidth / ratio;
      if (drawHeight > height - 14) {
        drawHeight = height - 14;
        drawWidth = drawHeight * ratio;
      }
      const drawX = x + (width - drawWidth) / 2;
      const drawY = y + (height - 10 - drawHeight) / 2;
      doc.addImage(
        photo.imageBuffer,
        imageFormat(photo.mimeType),
        drawX,
        drawY,
        drawWidth,
        drawHeight,
        undefined,
        "FAST",
      );
      doc.setFont("helvetica","normal"); doc.setFontSize(6); setText(C.slate);
      doc.text(doc.splitTextToSize(photoCaptureLabel(photo,data.timeZone),width-6),x+3,y+height-6);
    } catch {
      throw new Error(`Quality PDF could not render evidence: ${photo.fileName}.`);
    }
  }

  // Cover / register summary.
  drawHeader();
  let y = 43;

  setFill(C.soft);
  setDraw(C.border);
  doc.roundedRect(margin, y, contentWidth, 49, 2, 2, "FD");
  keyValue(margin + 4, y + 7, "Inspection stage", data.inspectionStage, 52);
  keyValue(margin + 63, y + 7, "Inspection date", date(data.inspectionDate), 45);
  keyValue(margin + 112, y + 7, "Client reference", text(data.clientReference) || "-", 64);
  keyValue(margin + 4, y + 25, "Client inspector", text(data.clientInspector) || "-", 52);
  keyValue(margin + 63, y + 25, "Client / company", text(data.clientCompany) || "-", 45);
  keyValue(margin + 112, y + 25, "Findings", String(data.items.length), 64);

  y += 58;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  setText(C.navy);
  doc.text(`Inspection / Rectification Summary${data.reportState ? ` - ${data.reportState}` : ""}`, margin, y);
  y += 6;

  const headers = ["Item", "Issue", "Segment", "Member", "Status"];
  const widths = [14, 68, 38, 36, 28];
  const headerHeight = 8;
  let x = margin;
  setFill([241, 245, 249]);
  setDraw(C.border);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.5);
  setText(C.slate);
  headers.forEach((header, index) => {
    setFill([241, 245, 249]);
    doc.rect(x, y, widths[index], headerHeight, "FD");
    doc.text(header, x + 2, y + 5);
    x += widths[index];
  });
  y += headerHeight;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  for (const item of data.items) {
    const memberText = (item.memberNumbers?.length ? item.memberNumbers : item.memberNumber ? [item.memberNumber] : []).join(", ") || "Not Assigned";
    const cells = [
      String(item.itemNumber).padStart(3, "0"),
      item.issueType || "Other",
      text(item.towerSegment) || "-",
      memberText,
      item.status,
    ];
    const wrappedCells = cells.map((cell, index) => doc.splitTextToSize(cell, widths[index] - 3) as string[]);
    const rowHeight = Math.max(8, ...wrappedCells.map(lines => lines.length * 3.2 + 2));
    if (y + rowHeight > 270) {
      doc.addPage();
      drawHeader();
      y = 43;
    }
    x = margin;
    wrappedCells.forEach((wrapped, index) => {
      doc.rect(x, y, widths[index], rowHeight);
      doc.text(wrapped, x + 1.5, y + 4);
      x += widths[index];
    });
    y += rowHeight;
  }

  if (data.notes) {
    y += 8;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    setText(C.slate);
    doc.text("NOTES", margin, y);
    y += 4;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    setText(C.navy);
    doc.text((doc.splitTextToSize(data.notes, contentWidth) as string[]).slice(0, 8), margin, y);
  }

  // One controlled before/after sheet per finding.
  for (const item of data.items) {
    doc.addPage();
    drawHeader();
    let iy = 42;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    setText(C.navy);
    doc.text(
      `ITEM ${String(item.itemNumber).padStart(3, "0")} · ${item.issueType || "Other"}`,
      margin,
      iy,
    );
    iy += 8;

    setFill(C.soft);
    setDraw(C.border);
    doc.roundedRect(margin, iy, contentWidth, 44, 2, 2, "FD");
    keyValue(margin + 4, iy + 7, "Tower segment", text(item.towerSegment) || "-", 50);
    keyValue(margin + 59, iy + 7, item.memberNumbers?.length && item.memberNumbers.length > 1 ? "Members" : "Member", (item.memberNumbers?.length ? item.memberNumbers : item.memberNumber ? [item.memberNumber] : []).join(", ") || "Not Assigned", 38);
    keyValue(margin + 103, iy + 7, "Drawing", text(item.drawingNumber) || "-", 70);
    keyValue(
      margin + 4,
      iy + 24,
      "Client Finding",
      [text(item.finding),text(item.inspectorComment)].filter(Boolean).join(" / ") || "No additional client comment.",
      82,
    );
    keyValue(margin + 96, iy + 24, "Status", item.status, 70);
    iy += 53;

    doc.setFontSize(8);
    doc.text([item.itemReference && `FLI # ${item.itemReference}`, item.assignedFlag && `Flag: ${item.assignedFlag}`, item.leg && qualityLegLabel(item.leg)].filter(Boolean).join(" / "), margin, iy - 3);
    iy += 3;
    const audit=[item.sourceType==="punchlist"?"Punchlist":"Manual",item.externalReference && `External: ${item.externalReference}`,item.sourceDate && `Source Date: ${sourceDateDisplay(item.sourceDate)}`,item.inspectorName && `Inspector: ${item.inspectorName}`,item.importedByLabel && `Imported By: ${item.importedByLabel}`,item.actionedBy && `Actioned by: ${item.actionedBy}`,item.actionedAt && formatQualityDateTime(item.actionedAt,data.timeZone)].filter(Boolean).join(" / ");
    const auditLines=doc.splitTextToSize(audit,contentWidth) as string[];doc.text(auditLines,margin,iy);iy+=auditLines.length*3.5+5;
    const detailLines=item.operationalDetailFields||[];
    if(detailLines.length){doc.setFont("helvetica","bold");doc.setFontSize(8);setText(C.slate);doc.text("OPERATIONAL DETAILS",margin,iy);iy+=4;doc.setFont("helvetica","normal");doc.setFontSize(8);setText(C.navy);for(const entry of detailLines.slice(0,12)){const line=`${entry.label}: ${entry.value}`;const wrapped=doc.splitTextToSize(line,contentWidth) as string[];doc.text(wrapped,margin,iy);iy+=wrapped.length*3.7;}iy+=3;}
    drawPhoto(item.beforePhotos[0], margin, iy, 88, 76, `BEFORE - ${item.beforePhotos.length?1:0} of ${item.beforePhotos.length}`);
    drawPhoto(item.afterPhotos[0], margin + 96, iy, 88, 76, `AFTER - ${item.afterPhotos.length?1:0} of ${item.afterPhotos.length}`);
    iy += 84;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    setText(C.muted);
    doc.text("BEFORE CAPTURE", margin, iy);
    doc.text("AFTER CAPTURE", margin + 96, iy);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    setText(C.slate);
    const beforeCaption=doc.splitTextToSize(`${photoCaptureLabel(item.beforePhotos[0],data.timeZone)} · ${text(item.beforePhotos[0]?.capturedBy) || "Unknown photographer"}`,88) as string[];
    const afterCaption=doc.splitTextToSize(`${photoCaptureLabel(item.afterPhotos[0],data.timeZone)} · ${text(item.afterPhotos[0]?.capturedBy) || "Unknown photographer"}`,88) as string[];
    doc.text(
      beforeCaption,
      margin,
      iy + 4.5,
    );
    doc.text(
      afterCaption,
      margin + 96,
      iy + 4.5,
    );
    iy += Math.max(14,Math.max(beforeCaption.length,afterCaption.length)*3+8);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    setText(C.navy);
    doc.text("RECTIFICATION", margin, iy);
    iy += 5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    setText(C.slate);
    const rectification = doc.splitTextToSize(
      text(item.rectificationComment) || "No additional rectification comment.",
      contentWidth,
    ) as string[];
    doc.text(rectification.slice(0, 7), margin, iy);

    const extraBefore = item.beforePhotos.slice(1);
    const extraAfter = item.afterPhotos.slice(1);
    const extraCount = Math.max(extraBefore.length, extraAfter.length);

    for (let index = 0; index < extraCount; index += 1) {
      doc.addPage();
      drawHeader();
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      setText(C.navy);
      doc.text(
        `ITEM ${String(item.itemNumber).padStart(3, "0")} · ADDITIONAL EVIDENCE ${index + 1}`,
        margin,
        43,
      );
      drawPhoto(extraBefore[index], margin, 55, 88, 165, extraBefore[index]?`BEFORE - ${index+2} of ${item.beforePhotos.length}`:"BEFORE - no additional photo");
      drawPhoto(extraAfter[index], margin + 96, 55, 88, 165, extraAfter[index]?`AFTER - ${index+2} of ${item.afterPhotos.length}`:"AFTER - no additional photo");
    }
  }

  doc.addPage();
  drawHeader();
  y = 48;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  setText(C.navy);
  doc.text("REPORT CONTROL", margin, y);
  y += 10;
  keyValue(margin, y, "Report", data.fliNumber, 82);
  keyValue(margin + 96, y, "Revision", `R${String(data.reportRevision).padStart(2, "0")}`, 82);
  y += 18;
  keyValue(margin, y, "Generated by", data.generatedBy, 82);
  keyValue(margin + 96, y, "Generated", formatQualityDateTime(data.generatedAt,data.timeZone), 82);
  y += 22;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  setText(C.slate);
  const statement =
    "This report records field inspection findings and the before/after evidence retained by BC Contracting in TTTracker and SharePoint. It is a controlled record at the revision shown above.";
  doc.text(doc.splitTextToSize(statement, contentWidth), margin, y);

  drawFooter();
  return new Uint8Array(doc.output("arraybuffer"));
}
