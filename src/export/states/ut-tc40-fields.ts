import { type LineMath, makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents } from "../../tax/states/client.js";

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

export const UT_RATES: Record<TaxYear, number> = { 2022: 48_500, 2023: 46_500, 2024: 45_500, 2025: 45_000, 2026: 44_500 };

const UT_DEP_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 180_200, 2023: 194_100, 2024: 204_600, 2025: 211_100, 2026: 216_700 };

const UT_PHASEOUT_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_554_800, mfs: 1_554_800, hoh: 2_332_200, mfj: 3_109_600 },
  2023: { single: 1_674_200, mfs: 1_674_200, hoh: 2_511_400, mfj: 3_348_400 },
  2024: { single: 1_765_200, mfs: 1_765_200, hoh: 2_647_800, mfj: 3_530_400 },
  2025: { single: 1_821_300, mfs: 1_821_300, hoh: 2_732_000, mfj: 3_642_600 },
  2026: { single: 1_869_600, mfs: 1_869_600, hoh: 2_804_500, mfj: 3_739_200 },
};

function utExportStateTaxInItemizedCents(input: TaxReturnInputDraft, r: TaxCalculationResult, taxYear: number, math: LineMath): number {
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

export function utTc40CreditCents(input: TaxReturnInputDraft, r: TaxCalculationResult) {
  const mode = r.federal.roundingMode;
  const math = makeLineMath(mode);
  const taxYear: TaxYear =
    input.taxYear === 2022 || input.taxYear === 2023 || input.taxYear === 2024 || input.taxYear === 2026 ? input.taxYear : 2025;
  const depExemption = (input.federalDependentCredits?.dependents?.length ?? 0) * (UT_DEP_EXEMPTION_CENTS[taxYear] ?? 211_100);
  const afterExemptions = sumSafeCents([depExemption, r.federal.deductionCents]);
  const utStatus = input.filingStatus ?? "single";
  const threshold = UT_PHASEOUT_CENTS[taxYear]?.[utStatus] ?? UT_PHASEOUT_CENTS[2025][utStatus] ?? 0;
  const stateTaxInItemized = utExportStateTaxInItemizedCents(input, r, taxYear, math);
  const creditBase = Math.max(0, sumSafeCents([afterExemptions, -stateTaxInItemized]));
  const initialCredit = computeFlatTaxCents(creditBase, 60_000, mode);
  return { taxYear, threshold, depExemption, afterExemptions, stateTaxInItemized, creditBase, initialCredit };
}
