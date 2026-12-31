import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

function pairs(pairsList: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairsList) text[field] = w(cents);
  return text;
}

export const MT_FORM2_FIELDS = {
  federalAgi: "Page 1 Line 1",
  deductionPlusQbi: "Page 1 Line 2",
  startingBase: "Page 1 Line 3",
  additions: "Page 1 Line 4",
  subtractions: "Page 1 Line 5",
  seniorExemption: "Page 1 Line 6",
  taxableIncome: "Page 1 Line 7",
  taxBeforeCredits: "Page 1 Line 8",
  nonrefCredits: "Page 1 Line 9",
  taxAfterCredits: "Page 1 Line 10",
  withholdingW2: "Page 1 Line 11a",
  ptetCredit: "Page 1 Line 11c",
  totalWithholding: "Page 1 Line 11",
  estimatedPayments: "Page 1 Line 12",
  federalEic: "Page 1 Line 15 EIC",
  earnedIncomeCredit: "Page 1 Line 15",
  totalPayments: "Page 1 Line 21",
  taxDue: "Page 1 Line 22",
  overpaid: "Page 1 Line 23",
  appliedToNextYear: "Page 1 Line 24",
  educationDeposit: "Page 1 Line 25",
  refund: "Page 1 Line 26",
  p2TaxableIncome: "Page 2 Line 1",
  p2NetLtcg: "Page 2 Line 2",
  p2LesserLtcg: "Page 2 Line 3",
  p2OrdinaryIncome: "Page 2 Line 4",
  p2Threshold: "Page 2 Line 5",
  p2ThresholdRoom: "Page 2 Line 6",
  p2LtcgLowerBase: "Page 2 Line 7",
  p2LtcgLowerTax: "Page 2 Line 8",
  p2LtcgUpperBase: "Page 2 Line 9",
  p2LtcgUpperTax: "Page 2 Line 10",
  p2LtcgTax: "Page 2 Line 11",
  p2OrdinaryTax: "Page 2 Line 12",
  p2ResidentTax: "Page 2 Line 13",
} as const;

export const MT_FORM2_2026_FIELD_OVERRIDES = {
  startingBase: "Page 1 Line 4",
  additions: "Page 1 Line 5",
  subtractions: "Page 1 Line 6",
  seniorExemption: "Page 1 Line 7",
  taxableIncome: "Page 1 Line 8",
  taxBeforeCredits: "Page 1 Line 9",
  nonrefCredits: "Page 1 Line 10",
  taxAfterCredits: "Page 1 Line 11",
  withholdingW2: "Page 1 Line 12a",
  ptetCredit: "Page 1 Line 12c",
  totalWithholding: "Page 1 Line 12",
  estimatedPayments: "Page 1 Line 13",
  federalEic: "Page 1 Line 16 EIC",
  earnedIncomeCredit: "Page 1 Line 16",
  totalPayments: "Page 1 Line 22",
  taxDue: "Page 1 Line 23",
  overpaid: "Page 1 Line 24",
  appliedToNextYear: "Page 1 Line 25",
  educationDeposit: "Page 1 Line 26",
  refund: "Page 1 Line 27",
  p2OrdinaryIncome: "Page 2 Line 6",
  p2Threshold: "Page 2 Line 7",
  p2ThresholdRoom: "Page 2 Line 8",
  p2LtcgLowerBase: "Page 2 Line 9",
  p2LtcgLowerTax: "Page 2 Line 10",
  p2LtcgUpperBase: "Page 2 Line 11",
  p2LtcgUpperTax: "Page 2 Line 12",
  p2LtcgTax: "Page 2 Line 13",
  p2OrdinaryTax: "Page 2 Line 14",
  p2ResidentTax: "Page 2 Line 15",
} as const;

export const MT_FORM2_2026_EXTRA_OVERRIDES = {
  additionalDeductions: "Page 1 Line 3",
  p2EntrepreneurMagnetGains: "Page 2 Line 4",
  p2NetLtcgAfterMagnet: "Page 2 Line 5",
} as const;

const MT_FORM2_2026_MAP = { ...MT_FORM2_FIELDS, ...MT_FORM2_2026_FIELD_OVERRIDES, ...MT_FORM2_2026_EXTRA_OVERRIDES } as const;

export function mtForm2FieldsForYear(taxYear?: number): Record<keyof typeof MT_FORM2_FIELDS, string> {
  return (taxYear ?? 2025) >= 2026 ? MT_FORM2_2026_MAP : MT_FORM2_FIELDS;
}

export function mapMtForm2Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const is2026Plus = (input.taxYear ?? 2025) >= 2026;
  const F = mtForm2FieldsForYear(input.taxYear);
  const fedAgi = r.federal.agiCents;
  const startingBase = lineOf(s, "1");
  const totalFedDeductions = Math.max(0, sumSafeCents([fedAgi, -startingBase]));
  const stdOrItemized = is2026Plus ? Math.min(totalFedDeductions, Math.max(0, r.federal.deductionCents)) : totalFedDeductions;
  const additionalDeductions = is2026Plus ? Math.max(0, sumSafeCents([totalFedDeductions, -stdOrItemized])) : 0;
  const stateAdditions = stateAdditionsCentsOf(s);
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const line4 = lineOf(s, "4");
  const senior6 = lineOf(s, "6");
  const taxable = s.taxableIncomeCents;
  const additions4 = sumSafeCents([line4, stateAdditions]);
  const subtractions5 = Math.max(0, sumSafeCents([startingBase, additions4, -senior6, -taxable]));
  const taxable7 = Math.max(0, sumSafeCents([startingBase, additions4, -subtractions5, -senior6]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const fullEitc = lineOf(s, "15");
  const nonPtetRefundable = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const grossTax = sumSafeCents([s.totalTaxCents, ptetApplied, fullEitc, -nonPtetRefundable]);
  const eitc = stateLineCents(s, "15") ?? nonPtetRefundable;
  const totalWithholding = sumSafeCents([withholding, ptetTotal]);
  const totalPayments21 = sumSafeCents([totalWithholding, s.estimatedPaymentsCents, eitc]);
  const combinedCapitalGainLoss = r.federal.scheduleD?.combinedCapitalGainLossCents ?? 0;
  const netLongTerm = r.federal.scheduleD?.netLongTermGainLossCents ?? 0;
  const netLtcg = Math.max(0, Math.min(netLongTerm, combinedCapitalGainLoss));
  const p2Lesser = Math.min(taxable, netLtcg);
  const p2Ordinary = Math.max(0, sumSafeCents([taxable, -p2Lesser]));
  const jointOrQssThreshold = is2026Plus
    ? input.filingStatus === "mfj"
      ? 9_500_000
      : input.filingStatus === "hoh"
        ? 7_125_000
        : 4_750_000
    : input.filingStatus === "mfj"
      ? 4_220_000
      : input.filingStatus === "hoh"
        ? 3_170_000
        : 2_110_000;
  const room6 = Math.max(0, sumSafeCents([jointOrQssThreshold, -p2Ordinary]));
  const lowerBase7 = Math.min(p2Lesser, room6);
  const lowerTax8 = Math.round((lowerBase7 * 30_000) / 1_000_000);
  const upperBase9 = Math.max(0, sumSafeCents([p2Lesser, -room6]));
  const upperTax10 = Math.round((upperBase9 * 41_000) / 1_000_000);
  const ltcgTax11 = sumSafeCents([lowerTax8, upperTax10]);
  const ordinaryTax12 = Math.max(0, sumSafeCents([grossTax, -ltcgTax11]));
  const warnings: string[] = [
    "MT_FORM2_STATUS_BUNDLED: Federal filing status and residency checkboxes on Form 2 are not set by this PDF export; verify them before filing.",
  ];
  if (subtractions5 > 0) {
    warnings.push(
      "MT_SUBTRACTIONS_BUNDLED: Montana subtractions on Line 5 of this PDF export are a reconciling plug so Line 7 equals Montana taxable income; verify Schedule I before filing.",
    );
  }
  const text: Record<string, string> = pairs([
    [F.federalAgi, fedAgi],
    [F.deductionPlusQbi, stdOrItemized],
    ...(is2026Plus ? ([[MT_FORM2_2026_EXTRA_OVERRIDES.additionalDeductions, additionalDeductions]] as const) : []),
    [F.startingBase, startingBase],
    [F.additions, additions4],
    [F.subtractions, subtractions5],
    [F.seniorExemption, senior6],
    [F.taxableIncome, taxable7],
    [F.taxBeforeCredits, grossTax],
    [F.nonrefCredits, 0],
    [F.taxAfterCredits, grossTax],
    [F.withholdingW2, withholding],
    ...(ptetTotal > 0 ? ([[F.ptetCredit, ptetTotal]] as const) : []),
    [F.totalWithholding, totalWithholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.federalEic, r.federal.earnedIncomeCreditCents ?? 0],
    [F.earnedIncomeCredit, eitc],
    [F.totalPayments, totalPayments21],
    [F.taxDue, s.amountOwedCents],
    [F.overpaid, s.refundCents],
    [F.appliedToNextYear, 0],
    [F.educationDeposit, 0],
    [F.refund, s.refundCents],
    [F.p2TaxableIncome, taxable],
    [F.p2NetLtcg, netLtcg],
    [F.p2LesserLtcg, p2Lesser],
    ...(is2026Plus
      ? ([
          [MT_FORM2_2026_EXTRA_OVERRIDES.p2EntrepreneurMagnetGains, 0],
          [MT_FORM2_2026_EXTRA_OVERRIDES.p2NetLtcgAfterMagnet, p2Lesser],
        ] as const)
      : []),
    [F.p2OrdinaryIncome, p2Ordinary],
    [F.p2Threshold, jointOrQssThreshold],
    [F.p2ThresholdRoom, room6],
    [F.p2LtcgLowerBase, lowerBase7],
    [F.p2LtcgLowerTax, lowerTax8],
    [F.p2LtcgUpperBase, upperBase9],
    [F.p2LtcgUpperTax, upperTax10],
    [F.p2LtcgTax, ltcgTax11],
    [F.p2OrdinaryTax, ordinaryTax12],
    [F.p2ResidentTax, grossTax],
  ]);
  return { text, checkboxes: {}, warnings };
}
