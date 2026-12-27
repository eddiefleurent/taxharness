import type { LineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";

export const UT_TC40_FIELDS = {
  filingStatus: "40 Filing status",
  fedAgi: "40 Line 4",
  additions: "40 Line 5",
  totalIncome: "40 Line 6",
  stateRefund: "40 Line 7",
  subtractions: "40 Line 8",
  taxableIncome: "40 Line 9",
  tax: "40 Line 10",
  personalExemption: "40 Line 11",
  federalDeduction: "40 Line 12",
  afterExemptions: "40 Line 13",
  stateTaxInItemized: "40 Line 14",
  creditBase: "40 Line 15",
  initialCredit: "40 Line 16",
  phaseoutThreshold: "40 Line 17",
  phaseoutIncome: "40 Line 18",
  phaseoutAmount: "40 Line 19",
  taxpayerCredit: "40 Line 20",
  taxAfterCredit: "40 Line 22",
  carryTax: "40 Line 23",
  apportionableNonrefundable: "40 Line 24",
  afterNonrefundable: "40 Line 25",
  nonresidentTax: "40 Line 26",
  afterApportionment: "40 Line 27",
  useTax: "40 Line 31",
  totalTaxUseTax: "40 Line 32",
  withholding: "40 Line 33",
  prepaid: "40 Line 34",
  totalWithholdingRefundable: "40 Line 38",
  taxDue: "40 Line 39",
  penaltyInterest: "40 Line 40",
  totalDue: "40 Line 41",
  refund: "40 Line 42",
  voluntaryFromRefund: "40 Line 43",
} as const;

export function utExportStateTaxInItemizedCents(
  input: TaxReturnInputDraft,
  r: TaxCalculationResult,
  taxYear: number,
  math: LineMath,
): number {
  const sa = r.federal.deductionUsed === "itemized" && input.scheduleA ? r.federal.scheduleA : undefined;
  if (sa?.saltElection !== "income" || sa.stateAndLocalIncomeTaxCents <= 0) return 0;
  if (taxYear <= 2024) return Math.min(sa.stateAndLocalIncomeTaxCents, 1_000_000);
  return Math.min(
    sa.stateAndLocalIncomeTaxCents,
    Math.max(
      0,
      sumSafeCents([
        sa.saltCappedCents,
        -math.line(input.scheduleA?.realEstateTaxesCents ?? 0),
        -math.line(input.scheduleA?.personalPropertyTaxesCents ?? 0),
      ]),
    ),
  );
}
