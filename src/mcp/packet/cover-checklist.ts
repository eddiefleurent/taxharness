import { breakTextIntoLines, rgb, StandardFonts } from "pdf-lib";
import { type buildFilingPlan, MFS_SPOUSE_HAND_FILL_FIELD, TAX_DISCLAIMER } from "../../export/index.js";
import { createDeterministicPdfDocument } from "../../export/pdf/pdf-metadata.js";
import { formatUsd } from "../../tax/core/money.js";
import type { ApportionedStateReturn, MultiStateSummary, StateReturnResult } from "../../tax/core/state-types.js";

interface CoverStateOutput {
  code: string;
  isOfficialForm: boolean;
  otherStateTaxCreditCents?: number;
  warnings?: readonly string[];
}

interface CoverChecklistOptions {
  filerProvided: boolean;
  missingMfsSpouse?: boolean;
  stateHandFillPiiFields?: readonly string[];
  attachedForms: readonly string[];
  voucherFiles?: readonly string[];
  multiStateSummary?: MultiStateSummary;
}

const FORM_LABELS: Readonly<Record<string, string>> = {
  f1040: "Form 1040",
  f1040s1: "Schedule 1",
  f1040s1a: "Schedule 1-A",
  f1040s2: "Schedule 2",
  f1040s3: "Schedule 3",
  f1040sa: "Schedule A",
  f1040sb: "Schedule B",
  f1040sc: "Schedule C",
  f1040sd: "Schedule D",
  f1040se: "Schedule E",
  f1040sei: "Schedule EIC",
  f1040sse: "Schedule SE",
  f1040s8: "Schedule 8812",
  f1040sr: "Schedule R",
  f5695: "Form 5695",
  f8958: "Form 8958",
  f8606_spouse: "Form 8606 (Spouse)",
};

const FILER_PREFILLED_NOTICE =
  "Identity fields pre-filled locally: verify Name, SSN, address, and direct-deposit details on each form, then sign and date before mailing.";

export function formLabel(key: string): string {
  return FORM_LABELS[key] ?? `Form ${key.replace(/^f/, "").toUpperCase()}`;
}

export function buildCoverStateOutputs(
  stateExports: readonly { code: string; isOfficialForm: boolean }[],
  stateReturns: readonly ApportionedStateReturn[] | undefined,
  fallbackState: StateReturnResult | undefined,
  stateWarningsByCode: Readonly<Record<string, readonly string[]>>,
): CoverStateOutput[] {
  return stateExports.map((entry) => {
    const matched = stateReturns?.find((s) => s.code === entry.code) ?? (fallbackState?.code === entry.code ? fallbackState : undefined);
    const otherStateTaxCreditCents =
      matched && "otherStateTaxCreditCents" in matched && typeof matched.otherStateTaxCreditCents === "number"
        ? matched.otherStateTaxCreditCents
        : 0;
    const warnings = stateWarningsByCode[entry.code];
    return {
      code: entry.code,
      isOfficialForm: entry.isOfficialForm,
      otherStateTaxCreditCents,
      ...(warnings && warnings.length > 0 ? { warnings } : {}),
    };
  });
}

export async function buildCoverChecklistPdf(
  taxYear: number,
  plan: ReturnType<typeof buildFilingPlan>,
  stateOutputs: readonly CoverStateOutput[],
  options: CoverChecklistOptions = { filerProvided: false, attachedForms: ["f1040"] },
): Promise<Uint8Array> {
  const pdf = await createDeterministicPdfDocument(taxYear);
  let page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);

  let y = 748;
  const ensureSpace = (needed: number) => {
    if (y < needed) {
      page = pdf.addPage([612, 792]);
      y = 748;
    }
  };
  const drawWrapped = (text: string, size: number, useBold = false, color = rgb(0.1, 0.1, 0.12)) => {
    const activeFont = useBold ? bold : font;
    const lines = breakTextIntoLines(text, [" "], 524, (line) => activeFont.widthOfTextAtSize(line, size));
    for (const line of lines) {
      ensureSpace(48);
      page.drawText(line, { x: 44, y, size, font: activeFont, color });
      y -= size + 4;
    }
  };

  page.drawRectangle({ x: 44, y: y - 10, width: 524, height: 24, color: rgb(0.98, 0.9, 0.88) });
  page.drawText("DO NOT MAIL TO IRS — TAXPAYER COVER CHECKLIST ONLY", {
    x: 52,
    y: y - 3,
    size: 11,
    font: bold,
    color: rgb(0.65, 0.1, 0.08),
  });
  y -= 32;

  drawWrapped(`TAXHARNESS — ${taxYear} Paper Filing Cover Checklist (${plan.filingStatus.toUpperCase()})`, 14, true);
  drawWrapped(TAX_DISCLAIMER, 8.5, false, rgb(0.45, 0.25, 0.05));
  y -= 8;

  const f = plan.expectedTotals.federal;
  drawWrapped("1. FEDERAL SUMMARY CHECKPOINTS", 10.5, true, rgb(0.15, 0.25, 0.55));
  drawWrapped(
    `Wages: ${formatUsd(f.wagesCents)} | AGI: ${formatUsd(f.agiCents)} | Taxable Income: ${formatUsd(f.taxableIncomeCents)}`,
    9.5,
  );
  drawWrapped(
    `Total Tax: ${formatUsd(f.totalTaxCents)} | Withheld: ${formatUsd(f.totalWithheldCents)} | Refund/(Owed): ${formatUsd(f.refundOrOwedCents)}`,
    9.5,
  );
  y -= 6;

  if (options.filerProvided) {
    drawWrapped("2. IDENTITY FIELDS", 10.5, true, rgb(0.15, 0.25, 0.55));
    drawWrapped(FILER_PREFILLED_NOTICE, 9.5);
    if (options.missingMfsSpouse) drawWrapped(`[ ] ${MFS_SPOUSE_HAND_FILL_FIELD}`, 9.5);
    for (const field of options.stateHandFillPiiFields ?? []) drawWrapped(`[ ] ${field}`, 9.5);
  } else if (options.attachedForms.length === 0) {
    drawWrapped("2. TRANSFER SHEET & PII FIELDS", 10.5, true, rgb(0.15, 0.25, 0.55));
    drawWrapped(
      "No official IRS AcroForm templates are attached for this tax year. Use 01-federal-transfer-sheet-DO-NOT-MAIL.pdf to transcribe amounts onto official forms or file electronically, and enter these PII fields on your return:",
      9.5,
    );
    for (const field of plan.paperPacket.handFillPiiFields) drawWrapped(`[ ] ${field}`, 9.5);
  } else {
    drawWrapped("2. PII FIELDS TO HAND-WRITE BEFORE MAILING", 10.5, true, rgb(0.15, 0.25, 0.55));
    drawWrapped(`Write on every attached form: ${options.attachedForms.map(formLabel).join(", ")}.`, 9.5);
    for (const field of plan.paperPacket.handFillPiiFields) drawWrapped(`[ ] ${field}`, 9.5);
  }
  for (const field of options.stateHandFillPiiFields ?? []) {
    if (!options.filerProvided) drawWrapped(`[ ] ${field}`, 9.5);
  }
  y -= 6;

  drawWrapped("3. PHYSICAL ATTACHMENTS CHECKLIST", 10.5, true, rgb(0.15, 0.25, 0.55));
  if (plan.paperPacket.requiredAttachments.length === 0) {
    drawWrapped("No W-2 or withholding attachments required.", 9.5);
  } else {
    for (const item of plan.paperPacket.requiredAttachments) drawWrapped(`[ ] ${item}`, 9.5);
  }
  y -= 6;

  drawWrapped("4. IRS MAILING ADDRESS & ELECTRONIC PAYMENT", 10.5, true, rgb(0.15, 0.25, 0.55));
  drawWrapped(
    `If refund, $0 due, or paying via IRS Direct Pay: ${plan.paperPacket.irsMailingAddress.mailWithoutPaymentEnclosed}`,
    9.5,
    true,
  );
  drawWrapped(`ONLY if enclosing a check/money order (Form 1040-V): ${plan.paperPacket.irsMailingAddress.mailWithPaymentEnclosed}`, 9.5);
  drawWrapped(plan.paperPacket.irsMailingAddress.note, 9);
  drawWrapped(`IRS Direct Pay (recommended if paying online): ${plan.paperPacket.directPayUrl}`, 9.5);

  if (stateOutputs.length > 0) {
    y -= 6;
    drawWrapped("5. STATE SUMMARY", 10.5, true, rgb(0.15, 0.25, 0.55));
    for (const output of stateOutputs) {
      const totals = plan.expectedTotals.states.find((entry) => entry.code === output.code);
      const refundableCreditsCents = totals?.refundableCreditsCents ?? 0;
      const money = totals
        ? refundableCreditsCents > 0
          ? `Form Tax: ${formatUsd(totals.taxBeforeRefundableCreditsCents ?? totals.totalTaxCents)} | Refundable Credits: ${formatUsd(refundableCreditsCents)} | Net Tax: ${formatUsd(totals.totalTaxCents)} | Withheld: ${formatUsd(totals.withholdingCents)} | Refund/(Owed): ${formatUsd(totals.refundOrOwedCents)}`
          : `Tax: ${formatUsd(totals.totalTaxCents)} | Withheld: ${formatUsd(totals.withholdingCents)} | Refund/(Owed): ${formatUsd(totals.refundOrOwedCents)}`
        : "Totals not available";
      drawWrapped(`${output.code}: ${money}`, 9.5, true);
      drawWrapped(
        output.isOfficialForm
          ? `02-state-${output.code}-packet.pdf uses the official state form.`
          : `02-state-${output.code}-worksheet-DO-NOT-MAIL.pdf is a calculation worksheet only. Do not mail it; transcribe amounts onto the official state form or file through the state portal.`,
        9,
      );
      const warnings = [...new Set((output.warnings ?? []).map((warning) => warning.trim()).filter((warning) => warning.length > 0))];
      for (const warning of warnings) {
        drawWrapped(`${output.code} state export warning: ${warning}`, 9, false, rgb(0.55, 0.2, 0.05));
      }
      const portal = plan.statePortals.find((entry) => entry.code === output.code);
      if (portal) {
        drawWrapped(`${output.code} official portal (${portal.agencyName}): ${portal.efileUrl}`, 9);
        drawWrapped(`${output.code} official online payment: ${portal.paymentUrl}`, 9);
      }
      if ((output.otherStateTaxCreditCents ?? 0) > 0) {
        drawWrapped(
          output.code === "CA"
            ? "[ ] CA Other State Tax Credit (code 187): complete and attach California Schedule S and a copy of the other state's return."
            : `[ ] ${output.code} Other State Tax Credit: attach the required credit schedule and a copy of the other state's return.`,
          9,
        );
      }
    }
    if (options.multiStateSummary && stateOutputs.length > 1) {
      const summary = options.multiStateSummary;
      y -= 4;
      drawWrapped("MULTI-STATE SUMMARY", 9.5, true, rgb(0.15, 0.25, 0.55));
      const creditNote =
        summary.totalOtherStateTaxCreditCents > 0 ? ` | Other-State Credits: ${formatUsd(summary.totalOtherStateTaxCreditCents)}` : "";
      drawWrapped(`Gross Tax Before Credits: ${formatUsd(summary.totalTaxBeforeCreditsCents)}${creditNote}`, 9.5);
      drawWrapped(
        `Combined Tax: ${formatUsd(summary.totalTaxCents)} | Payments: ${formatUsd(summary.totalPaymentsCents)} | ${
          summary.netBalanceCents >= 0 ? "Net Refund" : "Net Owed"
        }: ${formatUsd(Math.abs(summary.netBalanceCents))}`,
        9.5,
        true,
      );
    }
    drawWrapped(
      options.filerProvided
        ? "State forms: identity fields are pre-filled where the official template supports them. Verify them, add any bank account details, then sign and date."
        : "State PII to hand-write on each official state form: names, SSN/ITIN, address, signature and date, and any bank account details.",
      9.5,
    );
    drawWrapped(
      "Mailing address and online payment: use your state revenue department website (official portal URLs above) and the instructions for your state form. This checklist does not list state addresses.",
      9.5,
    );
  }

  if ((options.voucherFiles?.length ?? 0) > 0) {
    y -= 6;
    drawWrapped("6. PAYMENT, EXTENSION & QUARTERLY VOUCHERS", 10.5, true, rgb(0.15, 0.25, 0.55));
    for (const filename of options.voucherFiles ?? []) drawWrapped(`[ ] ${filename}`, 9.5);
    drawWrapped(
      options.filerProvided
        ? "Vouchers: identity fields are pre-filled where the official template supports them. Verify them, sign, and mail each voucher separately as its instructions direct; never mail all vouchers together."
        : "Vouchers: hand-write name, SSN, and mailing address on each voucher, then mail each voucher separately as its instructions direct; never mail all vouchers together.",
      9.5,
    );
  }

  return pdf.save();
}
