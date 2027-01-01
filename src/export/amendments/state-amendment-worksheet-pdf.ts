import { type PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "pdf-lib";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import { STATE_NAMES } from "../../tax/states/registry.js";
import { stateAmendmentAttachmentsFor, stateAmendmentFormName, stateAmendmentRuleFor } from "../filing-plan-state-amendments.js";
import { stampDeterministicPdfMetadata } from "../pdf/pdf-metadata.js";
import { assertMergedPageLimit } from "../pdf/pdf-packet-limits.js";
import { sanitizePdfText, truncatePdfTextToWidth, wrapPdfTextLines } from "../pdf/pdf-text-layout.js";
import { stateFilingPortalsFor } from "../state-filing-portals.js";
import { FILING_STATUS_LABELS, formatUsd, TAX_DISCLAIMER } from "../transfer-sheet.js";

export const STATE_AMENDMENT_DRAFT_STAMP = "DRAFT - INCOMPLETE - REVIEW BEFORE FILING - NOT SUBMITTED";

export function stampDraftOnPages(pages: readonly PDFPage[], font: PDFFont): void {
  for (const page of pages) {
    page.drawText(STATE_AMENDMENT_DRAFT_STAMP, { x: 36, y: 12, size: 8, font, color: rgb(0.72, 0.08, 0.08) });
  }
}

export function buildStateAmendmentChecklist(
  code: string,
  stateReport: StateAmendmentReport,
  input?: TaxReturnInputDraft,
  hasOfficialForm = false,
  taxYear?: number,
): string[] {
  const rule = stateAmendmentRuleFor(code);
  const formName = stateAmendmentFormName(code, stateReport.residency);
  const effectiveTaxYear = taxYear ?? input?.taxYear;
  const items: string[] = [];
  if (hasOfficialForm) {
    items.push(
      `[ ] Review every line of the draft ${formName} against your filed original/adjusted ${code} return, complete personal details, and sign before filing.`,
    );
  } else {
    items.push(
      `[ ] Transfer the three-column figures from this worksheet to the official ${formName} or the ${code} state tax portal before submitting.`,
    );
  }
  if (rule) {
    for (const attachment of stateAmendmentAttachmentsFor(code, stateReport.residency, effectiveTaxYear)) items.push(`[ ] ${attachment}`);
    items.push(`[ ] Filing window reminder: ${rule.federalChangeWindowNote}`);
  } else {
    items.push("[ ] Copy of federal Form 1040-X and changed federal schedules.");
    items.push("[ ] Corrected state copies of Form W-2/W-2c or Form 1099 showing changed income or state withholding.");
  }
  const w2Count = input?.w2s?.length ?? 0;
  if (w2Count > 0) {
    items.push(`[ ] Verify ${code} wages and state tax withheld across all ${w2Count} Form W-2 record(s) on the corrected return.`);
  }
  const settlement = stateReport.settlement;
  if (settlement && settlement.additionalOwedCents > 0) {
    items.push(
      `[ ] Additional ${code} balance due (${formatUsd(settlement.additionalOwedCents)}): pay via the official ${code} payment portal or enclose a payment voucher/check per current agency instructions.`,
    );
  }
  items.push(
    `[ ] Remove this worksheet/checklist before mailing an official ${code} form, keep copies of all submitted pages, and mail or upload ${code} separately from federal Form 1040-X.`,
  );
  return items;
}

export async function appendStateAmendmentWorksheetPages(
  pdf: PDFDocument,
  args: {
    report: AmendmentReport;
    stateReport: StateAmendmentReport;
    after: TaxCalculationResult;
    input?: TaxReturnInputDraft;
    fallbackNotice?: string;
    hasOfficialForm?: boolean;
    checklistOverride?: readonly string[];
  },
): Promise<string[]> {
  const { report, stateReport, after, input, fallbackNotice, hasOfficialForm = false, checklistOverride } = args;
  stampDeterministicPdfMetadata(pdf, report.taxYear);
  const code = stateReport.code;
  const rule = stateAmendmentRuleFor(code);
  const stateName = rule?.stateName ?? new Map<string, string>(Object.entries(STATE_NAMES)).get(code) ?? code;
  const formName = stateAmendmentFormName(code, stateReport.residency);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const statusLabel = FILING_STATUS_LABELS[after.filingStatus];
  const residencyLabel =
    stateReport.residency === "part_year"
      ? "Part-year resident"
      : stateReport.residency === "nonresident"
        ? "Nonresident"
        : "Full-year resident";

  const addStampedPage = (): PDFPage => {
    const p = pdf.addPage([612, 792]);
    assertMergedPageLimit(pdf.getPageCount());
    stampDraftOnPages([p], bold);
    return p;
  };

  let page = addStampedPage();
  let y = 754;

  const ensureSpace = (needed: number) => {
    if (y < needed) {
      page = addStampedPage();
      y = 754;
    }
  };

  const heading = hasOfficialForm
    ? `TAXHARNESS - ${report.taxYear} ${stateName} (${code}) Amendment Reconciliation & Checklist`
    : `TAXHARNESS - ${report.taxYear} ${stateName} (${code}) State Amendment Worksheet`;
  for (const line of wrapPdfTextLines(heading, bold, 13.5, 524)) {
    page.drawText(line, { x: 44, y, size: 13.5, font: bold, color: rgb(0.08, 0.08, 0.1) });
    y -= 17;
  }
  const subtitle = `${formName} | ${statusLabel} | ${residencyLabel} | Tax Year ${report.taxYear}`;
  for (const line of wrapPdfTextLines(subtitle, font, 9, 524)) {
    page.drawText(line, { x: 44, y, size: 9, font, color: rgb(0.32, 0.32, 0.38) });
    y -= 12;
  }
  for (const disclaimerLine of wrapPdfTextLines(TAX_DISCLAIMER, font, 7.5, 524)) {
    page.drawText(disclaimerLine, { x: 44, y, size: 7.5, font, color: rgb(0.45, 0.25, 0.05) });
    y -= 9;
  }
  y -= 6;

  if (fallbackNotice) {
    const noticeLines = wrapPdfTextLines(fallbackNotice, bold, 8.5, 508);
    if (noticeLines.length > 0) {
      const boxHeight = 14 + noticeLines.length * 12;
      ensureSpace(48 + boxHeight);
      page.drawRectangle({ x: 44, y: y - boxHeight + 10, width: 524, height: boxHeight, color: rgb(1, 0.95, 0.82) });
      for (const line of noticeLines) {
        page.drawText(line, { x: 52, y: y - 4, size: 8.5, font: bold, color: rgb(0.55, 0.25, 0.05) });
        y -= 12;
      }
      y -= 14;
    }
  }

  ensureSpace(90);
  page.drawText("THREE-COLUMN LINE COMPARISON", { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
  y -= 14;
  page.drawText("Line", { x: 44, y, size: 8.5, font: bold, color: rgb(0.25, 0.25, 0.3) });
  page.drawText("Description", { x: 96, y, size: 8.5, font: bold, color: rgb(0.25, 0.25, 0.3) });
  page.drawText("A Original", { x: 350, y, size: 8.5, font: bold, color: rgb(0.25, 0.25, 0.3) });
  page.drawText("B Change", { x: 424, y, size: 8.5, font: bold, color: rgb(0.25, 0.25, 0.3) });
  page.drawText("C Corrected", { x: 498, y, size: 8.5, font: bold, color: rgb(0.25, 0.25, 0.3) });
  y -= 13;

  for (const row of stateReport.rows) {
    const wrapped = wrapPdfTextLines(row.label, font, 8.5, 244);
    const labelLines = wrapped.length > 0 ? wrapped : [""];
    ensureSpace(48 + labelLines.length * 11);
    page.drawText(truncatePdfTextToWidth(row.line, bold, 8.5, 46), { x: 44, y, size: 8.5, font: bold, color: rgb(0.2, 0.2, 0.26) });
    page.drawText(sanitizePdfText(formatUsd(row.originalCents), font), { x: 350, y, size: 8.5, font, color: rgb(0.1, 0.1, 0.12) });
    page.drawText(sanitizePdfText(formatUsd(row.changeCents), bold), {
      x: 424,
      y,
      size: 8.5,
      font: bold,
      color: row.changeCents === 0 ? rgb(0.35, 0.35, 0.4) : rgb(0.1, 0.2, 0.55),
    });
    page.drawText(sanitizePdfText(formatUsd(row.correctedCents), bold), { x: 498, y, size: 8.5, font: bold, color: rgb(0.08, 0.08, 0.1) });
    for (const labelLine of labelLines) {
      page.drawText(labelLine, { x: 96, y, size: 8.5, font, color: rgb(0.1, 0.1, 0.12) });
      y -= 11;
    }
    y -= 2;
  }

  if (stateReport.settlement) {
    const s = stateReport.settlement;
    ensureSpace(120);
    y -= 6;
    page.drawText("STATE SETTLEMENT RECONCILIATION", { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
    y -= 14;
    const settlementRows: Array<[string, number]> = [
      [`Corrected ${code} total tax`, s.correctedTaxCents],
      [`Corrected ${code} withholding, estimated payments & credits`, s.correctedPaymentsCents],
      [`Prior ${code} tax paid with original/adjusted return`, s.priorPaidCents],
      [`Prior ${code} overpayment from original/adjusted return`, s.priorOverpaymentCents],
      [`Net ${code} payments applied to amended return`, s.netPaymentsCents],
      [`Additional ${code} amount owed`, s.additionalOwedCents],
      [`Additional ${code} refund`, s.additionalRefundCents],
    ];
    for (const [label, cents] of settlementRows) {
      ensureSpace(48);
      page.drawText(sanitizePdfText(label, font), { x: 44, y, size: 9, font, color: rgb(0.1, 0.1, 0.12) });
      page.drawText(sanitizePdfText(formatUsd(cents), bold), { x: 468, y, size: 9, font: bold, color: rgb(0.08, 0.08, 0.1) });
      y -= 13;
    }
  }

  const drawSection = (title: string, entries: readonly string[]) => {
    if (entries.length === 0) return;
    ensureSpace(72);
    y -= 8;
    page.drawText(sanitizePdfText(title, bold), { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
    y -= 14;
    for (const entry of entries) {
      const lines = wrapPdfTextLines(entry, font, 8.5, 524);
      const rendered = lines.length > 0 ? lines : [""];
      ensureSpace(48 + rendered.length * 11);
      for (const line of rendered) {
        ensureSpace(48);
        page.drawText(line, { x: 44, y, size: 8.5, font, color: rgb(0.1, 0.1, 0.12) });
        y -= 11;
      }
      y -= 2;
    }
  };

  drawSection("DRAFT EXPLANATION PROMPT", [
    report.explanation,
    `Replace this draft prompt with the specific ${code} line references and reasons for your amendment before filing.`,
  ]);

  const checklist = checklistOverride
    ? [...checklistOverride]
    : buildStateAmendmentChecklist(code, stateReport, input, hasOfficialForm, report.taxYear);
  drawSection("STATE ATTACHMENT CHECKLIST", checklist);

  const portal = stateFilingPortalsFor([code])[0];
  const portalLines = portal
    ? [
        `Agency: ${portal.agencyName}`,
        `Official e-file / amendment portal: ${portal.efileUrl}`,
        `Official payment portal: ${portal.paymentUrl}`,
        `File ${code} separately from federal Form 1040-X. Verify the current mailing address and filing rules on the ${portal.agencyName} website.`,
      ]
    : [
        `File ${code} separately from federal Form 1040-X. Verify the current portal, payment options, and mailing address on the official ${stateName} tax agency website.`,
      ];
  drawSection("AGENCY PORTAL & SUBMISSION GUIDANCE", portalLines);

  return checklist;
}
