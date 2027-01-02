import { makeLineMath } from "../../tax/core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { ohBusinessIncome, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import {
  OH_SCHEDULE_FIELDS,
  ohBusinessPairs,
  ohCreditPairs,
  ohCreditTotals,
  ohDeductionPairs,
  ohScheduleField2026,
} from "./oh-schedule-lines.js";
import { ohIt1040Checkboxes } from "./state-checkbox-maps.js";
import {
  mapStandard,
  muniAddbackCentsOf,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const OH_IT1040_FIELDS = {
  federalAgi: "L1",
  additions: "L2A",
  deductions: "L2B",
  ohioAgi: "L3",
  exemption: "L4",
  taxableIncome: "L5",
  businessIncome: "L6",
  nonbusinessIncome: "L7",
  nonbusinessTax: "L8A",
  businessTax: "L8B",
  taxBeforeCredits: "L8C",
  creditsLine9: "L9",
  taxAfterCredits: "L10",
  totalTax: "L13",
  withholding: "L14",
  estimatedPayments: "L15",
  refundableCredits: "L16",
  totalPayments: "L17",
  paymentsNet: "L19",
  taxDue: "L20",
  amountDue: "L22",
  overpayment: "L23",
  refund: "L26",
  ...OH_SCHEDULE_FIELDS,
} as const;

const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;

export const ohTaxBeforeCreditsCents = (s: StateReturnResult): number => stateLineCents(s, "IT 1040 8c") ?? line(s, "8c");

export function ohBusinessSplitCents(input: TaxReturnInputDraft, r: TaxCalculationResult, fullTaxableCents: number) {
  const parsed = parseExportInput(input);
  const business = ohBusinessIncome(parsed, r.federal.scheduleF, r.federal.agiCents, makeLineMath(parsed.roundingMode));
  const taxableBusinessCents = Math.min(Math.max(0, fullTaxableCents), business.excessCents);
  return {
    business,
    taxableBusinessCents,
    nonbusinessCents: Math.max(0, fullTaxableCents - taxableBusinessCents),
    businessTaxCents: mulRateHalfUp(taxableBusinessCents, 30_000, 1_000_000),
  };
}

export function mapOhIt1040Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = OH_IT1040_FIELDS;
  const ostcCents = otherStateCreditCentsOf(s);
  const muniAddbackCents = muniAddbackCentsOf(s);
  const ptetAddbackCents = ptetAddbackCentsOf(s);
  const additionsCents = stateAdditionsCentsOf(s);
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const taxableIncomeCents = stateLineCents(s, "IT 1040 5") ?? s.taxableIncomeCents;
  const prePtetTaxCents = sumSafeCents([s.totalTaxCents, ptetAppliedCents]);
  const taxBeforeCreditsCents = ohTaxBeforeCreditsCents(s);
  const ohioAgiCents = line(s, "3");
  const deductionsCents = Math.max(0, sumSafeCents([r.federal.agiCents, additionsCents, -ohioAgiCents]));
  const totalPaymentsCents = sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0, ptetAppliedCents]);
  const biz = ohBusinessSplitCents(input, r, taxableIncomeCents);
  const businessTaxCents = Math.min(biz.businessTaxCents, Math.max(0, taxBeforeCreditsCents));
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      tax: [F.taxAfterCredits, F.totalTax],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: [F.taxDue, F.amountDue],
    },
    [
      ...(additionsCents > 0
        ? ([
            [F.additions, w(additionsCents)],
            ...(muniAddbackCents > 0 ? ([[F.schedAMuniAddback, w(muniAddbackCents)]] as const) : []),
            ...(ptetAddbackCents > 0 ? ([[F.schedAPtetAddback, w(ptetAddbackCents)]] as const) : []),
            [F.schedATotalAdditions, w(additionsCents)],
          ] as const)
        : []),
      [F.deductions, w(deductionsCents)],
      ...ohDeductionPairs(s, r, deductionsCents),
      [F.ohioAgi, w(ohioAgiCents)],
      [F.exemption, w(line(s, "4"))],
      [F.taxableIncome, w(taxableIncomeCents)],
      [F.businessIncome, w(biz.taxableBusinessCents)],
      [F.nonbusinessIncome, w(biz.nonbusinessCents)],
      [F.nonbusinessTax, w(Math.max(0, sumSafeCents([taxBeforeCreditsCents, -businessTaxCents])))],
      [F.businessTax, w(businessTaxCents)],
      ...ohBusinessPairs(biz.business, biz.taxableBusinessCents, businessTaxCents),
      [F.taxBeforeCredits, w(taxBeforeCreditsCents)],
      [F.creditsLine9, w(ohCreditTotals(s).totalCents)],
      [F.taxAfterCredits, w(prePtetTaxCents)],
      [F.totalTax, w(prePtetTaxCents)],
      ...ohCreditPairs(s, taxBeforeCreditsCents),
      ...(ptetTotalCents > 0
        ? ([
            [F.refundableCredits, w(ptetTotalCents)],
            [F.schedCPtetCredit, w(ptetTotalCents)],
            [F.schedCTotalRefundable, w(ptetTotalCents)],
          ] as const)
        : []),
      [F.totalPayments, w(totalPaymentsCents)],
      [F.paymentsNet, w(totalPaymentsCents)],
    ],
  );
  const is2026OrLater = input.taxYear >= 2026;
  if (is2026OrLater) {
    mapped.text = Object.fromEntries(Object.entries(mapped.text).map(([field, value]) => [ohScheduleField2026(field), value]));
  }
  mapped.checkboxes = ohIt1040Checkboxes(input, residency);
  if (biz.business.totalCents > 0) {
    mapped.warnings.push(
      "OH_SCHEDULE_IT_BUS_REQUIRED: Ohio Schedule of Business Income Parts 1 through 3 are filled on this PDF export, but Part 4 (each business's name, FEIN or SSN, and ownership percentages) must still be completed before filing.",
    );
  }
  if (ostcCents > 0) {
    mapped.warnings.push(
      `OH_SCHEDULE_OF_CREDITS_VERIFY: Ohio resident credit for taxes paid to another state of $${w(ostcCents)} is entered on IT 1040 Line 9 and Ohio Schedule of Credits Lines ${is2026OrLater ? "38-39" : "39-40"} of this PDF export; complete and attach Schedule IT RC before filing.`,
    );
  }
  return mapped;
}
