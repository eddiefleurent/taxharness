import { sumSafeCents } from "../../tax/core/money.js";
import type { calculateReturn } from "../../tax/engine.js";
import { type buildCalculationReceipts, form1040BalanceLines } from "../../tax/index.js";

const HEADLINE_FEDERAL_IDS: ReadonlySet<string> = new Set([
  "f1040.2b",
  "schedule_c.31",
  "schedule_1.13",
  "schedule_1.15",
  "schedule_1.16",
  "schedule_1.17",
  "f1040.11",
  "f1040.12",
  "f1040.15",
  "f1040.16",
  "f1040.24",
  "f1040.34_or_37",
]);

const COMPACT_RECEIPTS_HINT = 'Pass lines: [...] to inspect specific lines, includeAll: true, or detail: "full" for full steps and inputs.';

export function compactReceiptFields(receipt: {
  id: string;
  line: string;
  label: string;
  amountCents: number;
  citation: string;
  evidenceTier: string;
}) {
  return {
    ...("form2210" in receipt ? { form2210: receipt.form2210 } : {}),
    id: receipt.id,
    line: receipt.line,
    label: receipt.label,
    amountCents: receipt.amountCents,
    citation: receipt.citation,
    evidenceTier: receipt.evidenceTier,
  };
}

export function compactReceiptBundle(
  bundle: ReturnType<typeof buildCalculationReceipts>,
  federal: ReturnType<typeof calculateReturn>["federal"],
) {
  const headline = bundle.receipts.filter(
    (receipt) =>
      receipt.id === "f2210.penalty" ||
      (receipt.amountCents !== 0 && (HEADLINE_FEDERAL_IDS.has(receipt.id) || receipt.id.startsWith("state."))),
  );
  const shown = new Set(headline.map((receipt) => receipt.id));
  const availableLines = bundle.receipts.filter((receipt) => !shown.has(receipt.id)).map((receipt) => receipt.id);
  const balance = form1040BalanceLines(federal);
  return {
    ...bundle,
    totals: {
      agiCents: federal.agiCents,
      deductionCents: federal.deductionCents,
      qbiDeductionCents: federal.qbiDeductionCents,
      taxableIncomeCents: federal.taxableIncomeCents,
      totalTaxCents: federal.totalTaxCents,
      totalPaymentsCents: federal.totalPaymentsCents,
      ...(balance.penaltyCents > 0 ? { estimatedTaxPenaltyCents: balance.penaltyCents } : {}),
      refundOrOwedCents: sumSafeCents([balance.refundCents, -balance.owedCents]),
    },
    receipts: headline.map(compactReceiptFields),
    omittedCount: availableLines.length,
    availableLines,
    hint: COMPACT_RECEIPTS_HINT,
  };
}
