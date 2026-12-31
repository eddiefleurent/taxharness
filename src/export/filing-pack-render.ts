import { type PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { TaxCalculationResult } from "../tax/engine.js";
import type { FilingReadiness } from "../tax/index.js";
import { createDeterministicPdfDocument } from "./pdf/pdf-metadata.js";
import { sanitizePdfText, truncatePdfTextToWidth, wrapPdfTextLines } from "./pdf/pdf-text-layout.js";
import { buildFilingTransferSheet, FILING_STATUS_LABELS, formatUsd, TAX_DISCLAIMER } from "./transfer-sheet.js";

const US_LETTER_WIDTH = 612;
const US_LETTER_HEIGHT = 792;

export async function markDraftDocument(
  pdf: PDFDocument,
  readiness: Pick<FilingReadiness, "status" | "reasons">,
  manualSteps: FilingReadiness["manualSteps"] = [],
): Promise<void> {
  if (readiness.status !== "draft" && manualSteps.length === 0) return;
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const existingPages = [...pdf.getPages()];
  const isDraft = readiness.status === "draft";
  const accentColor = isDraft ? rgb(0.55, 0.12, 0.05) : rgb(0.15, 0.25, 0.55);
  const bannerFill = isDraft ? rgb(1, 0.92, 0.75) : rgb(0.91, 0.94, 0.99);

  let coverInsertIndex = 0;
  const createCoverPage = (continuationHeading?: string) => {
    const page = pdf.insertPage(coverInsertIndex, [US_LETTER_WIDTH, US_LETTER_HEIGHT]);
    coverInsertIndex += 1;
    page.setMediaBox(0, 0, US_LETTER_WIDTH, US_LETTER_HEIGHT);
    page.setCropBox(0, 0, US_LETTER_WIDTH, US_LETTER_HEIGHT);
    if (continuationHeading) {
      page.drawRectangle({ x: 44, y: 734, width: 524, height: 24, color: bannerFill });
      page.drawText(sanitizePdfText(continuationHeading, bold), { x: 52, y: 742, size: 10, font: bold, color: accentColor });
      return { page, y: 716 };
    }
    return { page, y: 748 };
  };

  let { page: coverPage, y } = createCoverPage();
  const ensureCoverSpace = (needed: number, continuationHeading: string) => {
    if (y < needed) {
      const next = createCoverPage(continuationHeading);
      coverPage = next.page;
      y = next.y;
    }
  };

  const sections = [
    ...(isDraft
      ? [
          {
            heading: "DRAFT - NOT READY TO FILE",
            continuation: "DRAFT - NOT READY TO FILE (continued)",
            color: rgb(0.55, 0.12, 0.05),
            fill: rgb(1, 0.92, 0.75),
            items: readiness.reasons.map((reason) => reason.message),
          },
        ]
      : []),
    ...(manualSteps.length > 0
      ? [
          {
            heading: "MANUAL COMPLETION REQUIRED",
            continuation: "MANUAL COMPLETION REQUIRED (continued)",
            color: rgb(0.15, 0.25, 0.55),
            fill: rgb(0.91, 0.94, 0.99),
            items: manualSteps.map((step) => step.message),
          },
        ]
      : []),
  ];

  for (const section of sections) {
    ensureCoverSpace(96, section.continuation);
    coverPage.drawRectangle({ x: 44, y: y - 10, width: 524, height: 28, color: section.fill });
    coverPage.drawText(sanitizePdfText(section.heading, bold), { x: 52, y: y, size: 12, font: bold, color: section.color });
    y -= 28;
    for (const message of section.items) {
      const wrapped = wrapPdfTextLines(message, font, 9.5, 516);
      const lines = wrapped.length > 0 ? wrapped : [""];
      for (const line of lines) {
        ensureCoverSpace(56, section.continuation);
        coverPage.drawText(line, { x: 48, y, size: 9.5, font, color: section.color });
        y -= 13;
      }
      y -= 4;
    }
    y -= 12;
  }

  const stampLabel = isDraft ? "DRAFT - NOT READY TO FILE (see cover page)" : "MANUAL COMPLETION REQUIRED (see cover page)";
  for (const page of existingPages) {
    const box = page.getMediaBox();
    const maxStampWidth = Math.max(1, box.width - 24);
    const stampText = truncatePdfTextToWidth(stampLabel, bold, 7.5, maxStampWidth);
    page.drawText(stampText, { x: box.x + 12, y: box.y + box.height - 12, size: 7.5, font: bold, color: accentColor, opacity: 0.75 });
  }
}

export async function buildTransferSheetDocument(
  res: TaxCalculationResult,
  readiness: FilingReadiness,
  includeStates = true,
): Promise<PDFDocument> {
  const pdf = await createDeterministicPdfDocument(res.federal.taxYear);
  let page = pdf.addPage([US_LETTER_WIDTH, US_LETTER_HEIGHT]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  const statusLabel = FILING_STATUS_LABELS[res.filingStatus];
  const stateList = res.stateReturns && res.stateReturns.length > 0 ? res.stateReturns : [res.state];
  const calculatedStates = includeStates ? stateList.filter((entry) => entry.status === "calculated" && entry.formName !== null) : [];
  const destination =
    calculatedStates.length > 0
      ? `IRS Free File Fillable Forms & ${calculatedStates.map((entry) => (entry.code === "NC" ? "NCDOR D-400" : entry.formName)).join(", ")}`
      : "IRS Free File Fillable Forms (Federal-only)";

  let y = 754;
  const titleLines = wrapPdfTextLines(`TAXHARNESS — ${res.federal.taxYear} Tax Transfer Sheet (${statusLabel})`, bold, 15, 524);
  for (const titleLine of titleLines) {
    page.drawText(titleLine, { x: 44, y, size: 15, font: bold, color: rgb(0.08, 0.08, 0.1) });
    y -= 16;
  }
  const subtitleLines = wrapPdfTextLines(`Deterministic line-by-line transfer sheet for ${destination}`, font, 9, 524);
  for (const subtitleLine of subtitleLines) {
    page.drawText(subtitleLine, { x: 44, y, size: 9, font, color: rgb(0.4, 0.4, 0.45) });
    y -= 10;
  }
  const disclaimerLines = wrapPdfTextLines(TAX_DISCLAIMER, font, 7.5, 524);
  for (const disclaimerLine of disclaimerLines) {
    page.drawText(disclaimerLine, { x: 44, y, size: 7.5, font, color: rgb(0.45, 0.25, 0.05) });
    y -= 9;
  }
  y -= 6;

  const ensureSpace = (needed: number) => {
    if (y < needed) {
      page = pdf.addPage([US_LETTER_WIDTH, US_LETTER_HEIGHT]);
      y = 748;
      return true;
    }
    return false;
  };

  if (readiness.manualSteps.length > 0) {
    page.drawText("MANUAL COMPLETION REQUIRED", { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
    y -= 14;
    for (const step of readiness.manualSteps) {
      for (const line of wrapPdfTextLines(step.message, font, 9, 524)) {
        ensureSpace(58);
        page.drawText(line, { x: 44, y, size: 9, font, color: rgb(0.15, 0.25, 0.55) });
        y -= 12;
      }
    }
    y -= 6;
  }

  const seenCodes = new Set([...readiness.reasons.map((item) => item.code), ...readiness.manualSteps.map((item) => item.code)]);
  const advisoryWarnings = res.warnings.filter((warning) => !seenCodes.has(warning.code));
  if (advisoryWarnings.length > 0) {
    ensureSpace(80);
    const color = rgb(0.45, 0.25, 0.05);
    page.drawText("ADVISORY WARNINGS", { x: 44, y, size: 9.5, font: bold, color });
    y -= 14;
    for (const warning of advisoryWarnings) {
      const wrapped = wrapPdfTextLines(warning.message, font, 9, 524);
      for (const line of wrapped) {
        ensureSpace(58);
        page.drawText(line, { x: 44, y, size: 9, font, color });
        y -= 12;
      }
    }
    y -= 6;
  }

  const lines = buildFilingTransferSheet(res, { includeStates });
  let lastForm = "";

  for (const row of lines) {
    const lineText = truncatePdfTextToWidth(row.line, bold, 9, 84);
    const labelX = bold.widthOfTextAtSize(lineText, 9) > 52 ? 132 : 100;
    const wrappedLabel = wrapPdfTextLines(row.label, font, 9, 460 - labelX);
    const labelLines = wrappedLabel.length > 0 ? wrappedLabel : [""];
    const rowHeight = labelLines.length * 12 + 2;
    if (ensureSpace(row.form !== lastForm ? 64 + rowHeight : 40 + rowHeight)) lastForm = "";
    if (row.form !== lastForm) {
      y -= 8;
      page.drawText(truncatePdfTextToWidth(row.form.toUpperCase(), bold, 9.5, 524), {
        x: 44,
        y,
        size: 9.5,
        font: bold,
        color: rgb(0.15, 0.25, 0.55),
      });
      y -= 14;
      lastForm = row.form;
    }

    page.drawText(lineText, { x: 44, y, size: 9, font: bold, color: rgb(0.25, 0.25, 0.3) });
    page.drawText(sanitizePdfText(formatUsd(row.amountCents), bold), { x: 470, y, size: 9, font: bold, color: rgb(0.08, 0.08, 0.1) });
    for (const labelLine of labelLines) {
      page.drawText(labelLine, { x: labelX, y, size: 9, font, color: rgb(0.1, 0.1, 0.12) });
      y -= 12;
    }
    y -= 2;
  }

  return pdf;
}
