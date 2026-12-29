import { type PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { lotFormName } from "../../tax/core/capital-lot-withholding.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { ApportionedStateReturn, FilingStateCode, OtherStateTaxCreditItem, StateReturnResult } from "../../tax/states/client.js";
import { stampDeterministicPdfMetadata } from "../pdf/pdf-metadata.js";
import { sanitizePdfText, truncatePdfTextToWidth, wrapPdfTextLines } from "../pdf/pdf-text-layout.js";
import { stateFilingPortalsFor } from "../state-filing-portals.js";
import { FILING_STATUS_LABELS, formatUsd, TAX_DISCLAIMER } from "../transfer-sheet.js";
import { ostcAttachmentName } from "./ostc-schedule-names.js";
import type { PlannedStatePdfExport } from "./state-pdf-plan.js";
import { stateScheduleAttachments } from "./state-schedule-attachments.js";

function isApportionedState(s: StateReturnResult): s is ApportionedStateReturn {
  return "apportionmentRatio" in s || "otherStateTaxCredits" in s;
}

interface StateWithholdingRow {
  state?: string;
  withheldCents?: number;
  additionalStates?: readonly { state: string; withheldCents: number }[];
}

function hasStateWithholdingForCode(rows: readonly StateWithholdingRow[] | undefined, code: FilingStateCode): boolean {
  if (!rows || rows.length === 0) return false;
  return rows.some((row) => {
    const primaryState = (row.state ?? "").trim().toUpperCase();
    const primaryMatches = (row.withheldCents ?? 0) > 0 && (primaryState === "" || primaryState === code);
    const additionalMatches = (row.additionalStates ?? []).some(
      (entry) => entry.withheldCents > 0 && entry.state.trim().toUpperCase() === code,
    );
    return primaryMatches || additionalMatches;
  });
}

function formsWithStateWithholding(input: TaxReturnInputDraft | undefined, code: FilingStateCode): string[] {
  if (!input) return [];
  const candidates: Array<[string, readonly StateWithholdingRow[] | undefined]> = [
    [
      "1099-R",
      input.form1099Rs?.map((f) => ({ state: f.state, withheldCents: f.stateWithheldCents, additionalStates: f.additionalStates })),
    ],
    [
      "1099-NEC",
      input.form1099Necs?.map((f) => ({ state: f.state, withheldCents: f.stateWithheldCents, additionalStates: f.additionalStates })),
    ],
    [
      "1099-MISC",
      input.form1099Miscs?.map((f) => ({ state: f.state, withheldCents: f.stateWithheldCents, additionalStates: f.additionalStates })),
    ],
    [
      "1099-G",
      input.form1099Gs?.map((f) => ({ state: f.state, withheldCents: f.box11StateWithholdingCents, additionalStates: f.additionalStates })),
    ],
    [
      "1099-K",
      input.form1099Ks?.map((f) => ({ state: f.state, withheldCents: f.box8StateWithholdingCents, additionalStates: f.additionalStates })),
    ],
    [
      "1099-INT",
      input.form1099Ints?.map((f) => ({
        state: f.state,
        withheldCents: f.box17StateWithholdingCents,
        additionalStates: f.additionalStates,
      })),
    ],
    [
      "1099-DIV",
      input.form1099Divs?.map((f) => ({
        state: f.state,
        withheldCents: f.box16StateWithholdingCents,
        additionalStates: f.additionalStates,
      })),
    ],
    [
      "W-2G",
      input.formW2Gs?.map((f) => ({ state: f.state, withheldCents: f.box15StateWithholdingCents, additionalStates: f.additionalStates })),
    ],
    ...(["1099-B", "1099-DA"] as const).map((form): [string, readonly StateWithholdingRow[] | undefined] => [
      form,
      input.capitalLots
        ?.filter((lot) => lotFormName(lot) === form)
        .map((lot) => ({ state: lot.state, withheldCents: lot.box16StateWithholdingCents, additionalStates: lot.additionalStates })),
    ]),
  ];
  return candidates.filter(([, rows]) => hasStateWithholdingForCode(rows, code)).map(([label]) => label);
}

function buildAttachmentChecklist(
  input: TaxReturnInputDraft | undefined,
  plan: PlannedStatePdfExport,
  credits: readonly OtherStateTaxCreditItem[],
): string[] {
  const items: string[] = ["[ ] Copy of your completed federal Form 1040 and all applicable federal schedules."];
  for (const item of stateScheduleAttachments(plan.stateReturn, input)) items.push(`[ ] ${item.message}`);
  const w2Count = input?.w2s?.length ?? 0;
  if (w2Count > 0) {
    items.push(
      `[ ] State copy of Form W-2 for each employer showing ${plan.code} wages or state tax withheld (${w2Count} W-2${w2Count === 1 ? "" : "s"} on return).`,
    );
  }
  const withheldForms = formsWithStateWithholding(input, plan.code);
  if (withheldForms.length > 0) {
    items.push(`[ ] State copies of Form(s) ${withheldForms.join(", ")} showing ${plan.code} state income tax withheld.`);
  }
  if (credits.length > 0) {
    const otherStates = [...new Set(credits.map((item) => item.otherState))].join(", ");
    items.push(`[ ] Copies of other-state income tax return(s) (${otherStates}) supporting the other-state tax credit.`);
    const attachment = ostcAttachmentName(plan.code, plan.residency);
    if (attachment) items.push(`[ ] Completed ${attachment} for the other-state tax credit.`);
  }
  return items;
}

export async function appendStateWorksheetPages(
  pdf: PDFDocument,
  result: TaxCalculationResult,
  plan: PlannedStatePdfExport,
  fallbackNotice?: string,
  input?: TaxReturnInputDraft,
): Promise<void> {
  stampDeterministicPdfMetadata(pdf, result.federal.taxYear);
  let page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const { stateReturn, residency, code, formName } = plan;
  const apportioned = isApportionedState(stateReturn) ? stateReturn : undefined;
  const apportionmentRatio = apportioned?.apportionmentRatio;
  const statusLabel = FILING_STATUS_LABELS[result.filingStatus];

  let y = 748;
  const titleLines = wrapPdfTextLines(
    `TAXHARNESS — ${result.federal.taxYear} ${stateReturn.name} (${code}) Filing Worksheet`,
    bold,
    14,
    524,
  );
  for (const titleLine of titleLines) {
    page.drawText(titleLine, { x: 44, y, size: 14, font: bold, color: rgb(0.08, 0.08, 0.1) });
    y -= 17;
  }
  const residencyText = residency
    ? residency.residency === "part_year"
      ? "Part-year resident"
      : residency.residency === "nonresident"
        ? "Nonresident"
        : "Full-year resident"
    : "Resident";
  const ratioText = apportionmentRatio !== undefined ? ` · Allocation ${(apportionmentRatio * 100).toFixed(2)}%` : "";
  const daysText = residency?.residentDays !== undefined ? ` (${residency.residentDays} days)` : "";
  const subtitleLines = wrapPdfTextLines(`${formName} · ${statusLabel} · ${residencyText}${ratioText}${daysText}`, font, 9, 524);
  for (const subtitleLine of subtitleLines) {
    page.drawText(subtitleLine, { x: 44, y, size: 9, font, color: rgb(0.35, 0.35, 0.4) });
    y -= 12;
  }
  for (const disclaimerLine of wrapPdfTextLines(TAX_DISCLAIMER, font, 7.5, 524)) {
    page.drawText(disclaimerLine, { x: 44, y, size: 7.5, font, color: rgb(0.45, 0.25, 0.05) });
    y -= 9;
  }
  y -= 8;

  const ensureSpace = (needed: number) => {
    if (y < needed) {
      page = pdf.addPage([612, 792]);
      y = 748;
    }
  };

  if (fallbackNotice) {
    const noticeLines = wrapPdfTextLines(fallbackNotice, bold, 8.5, 508);
    if (noticeLines.length > 0) {
      const boxHeight = 16 + noticeLines.length * 12;
      ensureSpace(44 + boxHeight);
      page.drawRectangle({ x: 44, y: y - boxHeight + 10, width: 524, height: boxHeight, color: rgb(1, 0.95, 0.82) });
      for (const line of noticeLines) {
        page.drawText(line, { x: 52, y: y - 4, size: 8.5, font: bold, color: rgb(0.55, 0.25, 0.05) });
        y -= 12;
      }
      y -= 14;
    }
  }

  const summaryRows: Array<[string, string, number]> = [
    ["Taxable", `${code} taxable income`, stateReturn.taxableIncomeCents],
    ["Tax", `${code} net tax`, stateReturn.totalTaxCents],
    ["Withheld", `${code} withholding`, stateReturn.withholdingCents],
    ["Estimated", `${code} estimated payments`, stateReturn.estimatedPaymentsCents],
    [
      stateReturn.refundCents >= stateReturn.amountOwedCents ? "Refund" : "Owed",
      stateReturn.refundCents >= stateReturn.amountOwedCents ? `${code} refund` : `${code} amount owed`,
      Math.max(stateReturn.refundCents, stateReturn.amountOwedCents),
    ],
  ];

  const rows: Array<[string, string, number]> =
    stateReturn.lines.length > 0 ? stateReturn.lines.map((row) => [row.line, row.label, row.amountCents]) : summaryRows;

  page.drawText("LINE-BY-LINE WORKSHEET", { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
  y -= 16;

  for (const [lineCode, label, amountCents] of rows) {
    const wrappedLabel = wrapPdfTextLines(label, font, 9, 340);
    const wrapped = wrappedLabel.length > 0 ? wrappedLabel : [""];
    ensureSpace(44 + wrapped.length * 12);
    const shortLine = truncatePdfTextToWidth(lineCode, bold, 9, 66);
    page.drawText(shortLine, { x: 44, y, size: 9, font: bold, color: rgb(0.25, 0.25, 0.3) });
    page.drawText(sanitizePdfText(formatUsd(amountCents), bold), { x: 472, y, size: 9, font: bold, color: rgb(0.08, 0.08, 0.1) });
    for (const textLine of wrapped) {
      page.drawText(textLine, { x: 116, y, size: 9, font, color: rgb(0.1, 0.1, 0.12) });
      y -= 12;
    }
    y -= 3;
  }

  if (stateReturn.estimatedPaymentsCents > 0 && !rows.some(([, label]) => /estimated/i.test(label))) {
    ensureSpace(48);
    page.drawText("Est", { x: 44, y, size: 9, font: bold, color: rgb(0.25, 0.25, 0.3) });
    page.drawText(sanitizePdfText(`${code} estimated payments`, font), { x: 116, y, size: 9, font, color: rgb(0.1, 0.1, 0.12) });
    page.drawText(sanitizePdfText(formatUsd(stateReturn.estimatedPaymentsCents), bold), {
      x: 472,
      y,
      size: 9,
      font: bold,
      color: rgb(0.08, 0.08, 0.1),
    });
    y -= 15;
  }

  const credits = apportioned?.otherStateTaxCredits ?? [];
  if (credits.length > 0) {
    ensureSpace(56);
    y -= 6;
    page.drawText("OTHER-STATE TAX CREDITS", { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
    y -= 14;
    for (const item of credits) {
      const creditLines = wrapPdfTextLines(`Credit for tax paid to ${item.otherState}`, font, 9, 420);
      const lines = creditLines.length > 0 ? creditLines : [""];
      ensureSpace(44 + lines.length * 12);
      page.drawText(sanitizePdfText(formatUsd(item.creditCents), bold), { x: 472, y, size: 9, font: bold, color: rgb(0.08, 0.08, 0.1) });
      for (const creditLine of lines) {
        page.drawText(creditLine, { x: 44, y, size: 9, font, color: rgb(0.1, 0.1, 0.12) });
        y -= 12;
      }
      y -= 2;
    }
  }

  const drawWrappedSection = (heading: string, entries: readonly string[]) => {
    if (entries.length === 0) return;
    ensureSpace(74);
    y -= 8;
    page.drawText(sanitizePdfText(heading, bold), { x: 44, y, size: 9.5, font: bold, color: rgb(0.15, 0.25, 0.55) });
    y -= 14;
    for (const entry of entries) {
      const wrapped = wrapPdfTextLines(entry, font, 9, 524);
      const lines = wrapped.length > 0 ? wrapped : [""];
      ensureSpace(44 + lines.length * 12);
      for (const line of lines) {
        ensureSpace(56);
        page.drawText(line, { x: 44, y, size: 9, font, color: rgb(0.1, 0.1, 0.12) });
        y -= 12;
      }
      y -= 2;
    }
  };

  drawWrappedSection("ATTACHMENT CHECKLIST", buildAttachmentChecklist(input, plan, credits));

  const portal = stateFilingPortalsFor([code])[0];
  const portalLines = portal
    ? [
        `Agency: ${portal.agencyName}`,
        `Official e-file portal: ${portal.efileUrl}`,
        `Official payment portal: ${portal.paymentUrl}`,
        `Paper filing reminder: If filing by mail, verify the current ${code} mailing address on the ${portal.agencyName} website before sending.`,
      ]
    : [
        `Paper filing reminder: Verify the current ${code} e-file portal, payment options, and mailing address on the official ${stateReturn.name} tax agency website before submitting.`,
      ];
  drawWrappedSection("SUBMISSION AND PORTAL GUIDANCE", portalLines);
}
