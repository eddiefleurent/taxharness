import { makeLineMath } from "../../tax/core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { ohBusinessIncomeCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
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
  schedAMuniAddback: "SchedA_L1",
  schedAPtetAddback: "SchedA_L2",
  schedATotalAdditions: "SchedA_L12",
  schedCNonresidentCredit: "SchedC_L37",
  schedCResidentCredit: "SchedC_L38",
  schedCTotalNonrefCredits: "SchedC_L39",
  schedCPtetCredit: "SchedC_L42",
  schedCTotalRefundable: "SchedC_L46",
} as const;

const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;

export function ohBusinessSplitCents(input: TaxReturnInputDraft, r: TaxCalculationResult, fullTaxableCents: number) {
  const parsed = parseExportInput(input);
  const totalBusinessIncomeCents = ohBusinessIncomeCents(parsed, r.federal.scheduleF, makeLineMath(parsed.roundingMode));
  const capCents = input.filingStatus === "mfs" ? 12_500_000 : 25_000_000;
  const businessDeductionCents = Math.min(totalBusinessIncomeCents, capCents);
  const taxableBusinessCents = Math.min(Math.max(0, fullTaxableCents), Math.max(0, totalBusinessIncomeCents - businessDeductionCents));
  return {
    totalBusinessIncomeCents,
    businessDeductionCents,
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
  const exemptionCents = line(s, "4");
  const ostcCents = otherStateCreditCentsOf(s);
  const muniAddbackCents = muniAddbackCentsOf(s);
  const ptetAddbackCents = ptetAddbackCentsOf(s);
  const additionsCents = stateAdditionsCentsOf(s);
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const prePtetTaxCents = sumSafeCents([s.totalTaxCents, ptetAppliedCents]);
  const otherCreditsCents = line(s, "9");
  const taxBeforeCreditsCents = sumSafeCents([prePtetTaxCents, ostcCents, otherCreditsCents]);
  const nonrefundableCents = sumSafeCents([ostcCents, otherCreditsCents]);
  const ohioAgiCents = stateLineCents(s, "3") ?? sumSafeCents([s.taxableIncomeCents, exemptionCents]);
  const totalPaymentsCents = sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0, ptetAppliedCents]);
  const biz = ohBusinessSplitCents(input, r, s.taxableIncomeCents);
  const businessTaxCents = Math.min(biz.businessTaxCents, Math.max(0, taxBeforeCreditsCents));
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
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
      [F.deductions, w(Math.max(0, sumSafeCents([line(s, "1"), additionsCents, -ohioAgiCents])))],
      [F.ohioAgi, w(ohioAgiCents)],
      [F.exemption, w(exemptionCents)],
      [F.businessIncome, w(biz.taxableBusinessCents)],
      [F.nonbusinessIncome, w(biz.nonbusinessCents)],
      [F.nonbusinessTax, w(Math.max(0, sumSafeCents([taxBeforeCreditsCents, -businessTaxCents])))],
      [F.businessTax, w(businessTaxCents)],
      [F.taxBeforeCredits, w(taxBeforeCreditsCents)],
      [F.creditsLine9, w(nonrefundableCents)],
      [F.taxAfterCredits, w(prePtetTaxCents)],
      [F.totalTax, w(prePtetTaxCents)],
      ...(ostcCents > 0 ? ([[F.schedCResidentCredit, w(ostcCents)]] as const) : []),
      ...(nonrefundableCents > 0 ? ([[F.schedCTotalNonrefCredits, w(nonrefundableCents)]] as const) : []),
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
  mapped.checkboxes = ohIt1040Checkboxes(input, residency);
  if (biz.totalBusinessIncomeCents > 0) {
    mapped.warnings.push(
      "OH_SCHEDULE_IT_BUS_REQUIRED: Ohio business income is reported on IT 1040 Lines 6 and 8b of this PDF export, but Schedule IT BUS (business income detail and apportionment, including each business's federal income and Ohio apportioned income) must still be completed and attached before filing.",
    );
  }
  if (otherCreditsCents > 0) {
    mapped.warnings.push(
      `OH_NONREFUNDABLE_CREDITS_DETAIL: Ohio nonrefundable credits of $${w(otherCreditsCents)} are included in IT 1040 Line 9 and Ohio Schedule of Credits Line 39 of this PDF export; enter each credit on its own Schedule of Credits line before filing.`,
    );
  }
  if (ostcCents > 0) {
    mapped.warnings.push(
      `OH_SCHEDULE_OF_CREDITS_VERIFY: Ohio resident credit for taxes paid to another state of $${w(ostcCents)} is entered on IT 1040 Line 9 and Ohio Schedule of Credits Lines 38-39 of this PDF export; verify Schedule of Credits Lines 35-39 before filing.`,
    );
  }
  return mapped;
}
