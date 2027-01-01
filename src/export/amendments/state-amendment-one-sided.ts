import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import { type StateAmendmentFilingMode, stateAmendmentFormName, stateAmendmentRuleFor } from "../filing-plan-state-amendments.js";
import { type PdfFillDiagnostic, UNYIELDING_PDF_SAVE } from "../pdf/pdf-merge.js";
import { createDeterministicPdfDocument } from "../pdf/pdf-metadata.js";
import { assertMergedPageLimit } from "../pdf/pdf-packet-limits.js";
import { formatUsd } from "../transfer-sheet.js";
import { appendStateAmendmentWorksheetPages } from "./state-amendment-worksheet-pdf.js";

export interface GeneratedStateAmendmentPacket {
  code: string;
  filename: string;
  tier: "official" | "worksheet";
  filingMode: StateAmendmentFilingMode;
  formName: string;
  templateKeys: string[];
  fallback: boolean;
  fallbackReason?: string;
  pdf: Uint8Array;
  pageCount: number;
  checklist: string[];
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
}

function buildOneSidedChecklist(args: {
  code: string;
  formName: string;
  changeKind: "added" | "removed";
  stateReport: StateAmendmentReport;
  input: TaxReturnInput;
}): string[] {
  const { code, formName, changeKind, stateReport, input } = args;
  const rule = stateAmendmentRuleFor(code);
  const items: string[] = [];
  const settlement = stateReport.settlement;

  if (changeKind === "added") {
    items.push(
      `[ ] File an original (or late original) ${code} state return via the official ${code} state tax portal or paper form using the Corrected column figures — do not file an amended ${code} form if no prior ${code} return was submitted.`,
    );
    items.push("[ ] Attach a copy of federal Form 1040-X and supporting federal schedules if requested by the state.");
    items.push("[ ] Attach state copies of Form W-2/W-2c or Form 1099 showing state wages, income, and state tax withheld.");
    if (rule) items.push(`[ ] Filing window reminder: ${rule.federalChangeWindowNote}`);
    const w2Count = input.w2s?.length ?? 0;
    if (w2Count > 0) {
      items.push(`[ ] Verify ${code} wages and state tax withheld across all ${w2Count} Form W-2 record(s) on the corrected return.`);
    }
    if (settlement && settlement.additionalOwedCents > 0) {
      items.push(
        `[ ] ${code} balance due (${formatUsd(settlement.additionalOwedCents)}): pay via the official ${code} payment portal or enclose a payment voucher/check per agency instructions (check for late-filing or late-payment interest/penalties).`,
      );
    }
    items.push(
      `[ ] Remove this worksheet/checklist before mailing an official ${code} form, keep copies of all submitted pages, and file ${code} separately from federal Form 1040-X.`,
    );
    return items;
  }

  items.push(
    `[ ] If a prior ${code} return was filed in error, file a zeroed ${formName} amended return or formal withdrawal request via the official ${code} state tax portal explaining why ${code} has no ${input.taxYear} filing obligation.`,
  );
  items.push(`[ ] Attach a copy of federal Form 1040-X and supporting residency or income-sourcing documentation showing $0 ${code} tax.`);
  if (rule) items.push(`[ ] Filing window reminder: ${rule.federalChangeWindowNote}`);
  if (settlement && settlement.additionalOwedCents > 0) {
    items.push(
      `[ ] Prior ${code} refund repayment due (${formatUsd(settlement.additionalOwedCents)}): repay the previously issued ${code} overpayment via the official ${code} payment portal or per current agency instructions.`,
    );
  }
  if (settlement && settlement.additionalRefundCents > 0) {
    items.push(
      `[ ] Expected ${code} refund (${formatUsd(settlement.additionalRefundCents)}): confirm prior payment records match your ${code} agency account when requesting a refund.`,
    );
  }
  items.push(
    `[ ] Remove this worksheet/checklist before mailing an official ${code} form, keep copies of all submitted pages, and submit ${code} separately from federal Form 1040-X.`,
  );
  return items;
}

export async function buildOneSidedStateAmendmentPacket(args: {
  input: TaxReturnInput;
  after: TaxCalculationResult;
  report: AmendmentReport;
  stateReport: StateAmendmentReport;
  changeKind: "added" | "removed";
}): Promise<GeneratedStateAmendmentPacket> {
  const { input, after, report, stateReport, changeKind } = args;
  const code = stateReport.code;
  const rule = stateAmendmentRuleFor(code);
  const filingMode: StateAmendmentFilingMode = rule?.filingMode ?? "worksheet_only";
  const formName = stateAmendmentFormName(code, stateReport.residency);
  const filename = `${code.toLowerCase()}-amendment-packet.pdf`;
  const fallbackReason =
    changeKind === "added"
      ? `State ${code} was newly added on the amended return; file an original ${code} state return instead of an amended ${formName}. Generated the structured ${code} worksheet.`
      : `State ${code} was removed from the amended return; file a zeroed ${formName} amendment or withdrawal request with ${code} instead of a two-sided amended form. Generated the structured ${code} worksheet.`;
  const nonFileableNotice = `NOT A FILEABLE TAX FORM: ${fallbackReason}`;
  const checklistOverride = buildOneSidedChecklist({ code, formName, changeKind, stateReport, input });

  const pdf = await createDeterministicPdfDocument(input.taxYear);
  const checklist = await appendStateAmendmentWorksheetPages(pdf, {
    report,
    stateReport,
    after,
    input,
    fallbackNotice: nonFileableNotice,
    hasOfficialForm: false,
    checklistOverride,
  });
  assertMergedPageLimit(pdf.getPageCount());
  const saved = await pdf.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });

  return {
    code,
    filename,
    tier: "worksheet",
    filingMode,
    formName,
    templateKeys: [],
    fallback: true,
    fallbackReason,
    pdf: saved,
    pageCount: pdf.getPageCount(),
    checklist,
    warnings: [nonFileableNotice],
    diagnostics: [],
  };
}
