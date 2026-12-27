import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { applyNyIt201LocalFields, applyNyIt203LocalFields, NY_IT201_LOCAL_FIELDS, NY_IT203_LOCAL_FIELDS } from "./ny-local-field-maps.js";
import {
  applyNyIt201StateLines,
  applyNyIt203StateLines,
  NY_IT201_STATE_LINE_FIELDS,
  NY_IT203_STATE_LINE_FIELDS,
} from "./ny-state-line-fields.js";
import { nyIt201Checkboxes, nyIt203Checkboxes, nyUsesItemized } from "./state-checkbox-maps.js";
import {
  apportionmentRatioOf,
  formatRatio4,
  mapStandard,
  muniAddbackCentsOf,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  stateLineCents,
  statePaymentsTotal,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export { NY_IT201_LOCAL_FIELDS, NY_IT201_STATE_LINE_FIELDS, NY_IT203_LOCAL_FIELDS, NY_IT203_STATE_LINE_FIELDS };

export const NY_IT201_FIELDS = {
  federalAgi: "Line19",
  muniBondInterest: "Line20",
  otherAdditions: "Line23",
  totalBeforeSubtractions: "Line24",
  nyAgi: "Line33",
  taxableIncome: "Line37",
  taxableIncomePage3: "Line38",
  taxBeforeCredits: "Line39",
  householdCredit: "Line40",
  residentCredit: "Line41",
  totalNonrefundableCredits: "Line43",
  taxAfterNonrefundableCredits: "Line44",
  totalNysTax: "Line46",
  totalTax: "Line61",
  totalTaxPage4: "Line62",
  esccCredit: "Line63",
  cdccCredit: "Line64",
  nyEic: "Line65",
  realPropertyTaxCredit: "Line67",
  tuitionCredit: "Line68",
  otherRefundableCredits: "Line71",
  withholding: "Line72",
  nycWithholding: "Line73",
  yonkersWithholding: "Line74",
  estimatedPayments: "Line75",
  totalPayments: "Line76",
  overpayment: "Line77",
  refundAvailable: "Line78",
  refund: "Line78b",
  amountOwed: "Line80",
} as const;

export const NY_IT203_FIELDS = {
  federalAgi: "federal 19 dollars",
  nysAgi: "nys 19 dollars",
  federalNyAgi: "federal 31 dollars",
  nysNyAgi: "nys 31 dollars",
  taxableIncome: "36 dollars",
  taxableIncomeLine37: "37 dollars",
  incomePercentage: "45 dollars",
  totalNysTax: "50 dollars",
  totalTax: "58 dollars",
  totalTaxPage4: "59 dollars",
  withholding: "62 dollars",
  estimatedPayments: "65 dollars",
  totalPayments: "66 dollars",
  overpayment: "67 dollars",
  refundAvailable: "68 dollars",
  refund: "68b dollars",
  amountOwed: "70 dollars",
} as const;

export function mapNyIt201Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = NY_IT201_FIELDS;
  const nyAgi = wholeDollarDigits(stateLineCents(s, "33") ?? r.federal.agiCents);
  const refundableLines = (
    [
      [F.esccCredit, stateLineCents(s, "63")],
      [F.cdccCredit, stateLineCents(s, "64")],
      [F.nyEic, stateLineCents(s, "65")],
      [F.realPropertyTaxCredit, stateLineCents(s, "67")],
      [F.tuitionCredit, stateLineCents(s, "68")],
      [F.otherRefundableCredits, stateLineCents(s, "71")],
    ] as const
  ).flatMap(([field, cents]) => (cents && cents > 0 ? [[field, wholeDollarDigits(cents)] as const] : []));
  const otherStateCredit = otherStateCreditCentsOf(s);
  const line39Cents = stateLineCents(s, "39") ?? stateLineCents(s, "46") ?? sumSafeCents([s.totalTaxCents, otherStateCredit]);
  const householdCents = stateLineCents(s, "40") ?? 0;
  const totalNonrefCents = sumSafeCents([householdCents, otherStateCredit]);
  const line44Cents = Math.max(0, sumSafeCents([line39Cents, -totalNonrefCents]));
  const stateCreditLines: Array<readonly [string, string]> = [
    [F.taxBeforeCredits, wholeDollarDigits(line39Cents)],
    ...(householdCents > 0 ? ([[F.householdCredit, wholeDollarDigits(householdCents)]] as const) : []),
    ...(otherStateCredit > 0 ? ([[F.residentCredit, wholeDollarDigits(otherStateCredit)]] as const) : []),
    ...(totalNonrefCents > 0 ? ([[F.totalNonrefundableCredits, wholeDollarDigits(totalNonrefCents)]] as const) : []),
    [F.taxAfterNonrefundableCredits, wholeDollarDigits(line44Cents)],
  ];
  const muniAddbackCents = Math.max(stateLineCents(s, "20") ?? 0, muniAddbackCentsOf(s));
  const line24Cents = stateLineCents(s, "24");
  const ptetAddbackCents = ptetAddbackCentsOf(s);
  const otherAdditionsCents =
    line24Cents !== undefined
      ? Math.max(ptetAddbackCents, sumSafeCents([line24Cents, -r.federal.agiCents, -muniAddbackCents]))
      : ptetAddbackCents;
  const totalBeforeSubtractionsCents = line24Cents ?? sumSafeCents([r.federal.agiCents, muniAddbackCents, otherAdditionsCents]);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: [F.taxableIncome, F.taxableIncomePage3],
      tax: [F.totalTax, F.totalTaxPage4],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refundAvailable, F.refund],
      owed: F.amountOwed,
    },
    [
      ...(muniAddbackCents > 0 ? ([[F.muniBondInterest, wholeDollarDigits(muniAddbackCents)]] as const) : []),
      ...(otherAdditionsCents > 0 ? ([[F.otherAdditions, wholeDollarDigits(otherAdditionsCents)]] as const) : []),
      [F.totalBeforeSubtractions, wholeDollarDigits(totalBeforeSubtractionsCents)],
      [F.nyAgi, nyAgi],
      ...stateCreditLines,
      [F.totalNysTax, wholeDollarDigits(Math.max(0, sumSafeCents([stateLineCents(s, "46") ?? s.totalTaxCents, -otherStateCredit])))],
      [F.totalPayments, wholeDollarDigits(stateLineCents(s, "76") ?? statePaymentsTotal(s))],
      ...refundableLines,
    ],
  );
  const nycWithholding = stateLineCents(s, "73");
  if (stateLineCents(s, "47") !== undefined && nycWithholding !== undefined && nycWithholding > 0) {
    mapped.text[F.nycWithholding] = wholeDollarDigits(nycWithholding);
  }
  const yonkersWithholding = stateLineCents(s, "74");
  if (stateLineCents(s, "55") !== undefined && yonkersWithholding !== undefined && yonkersWithholding > 0) {
    mapped.text[F.yonkersWithholding] = wholeDollarDigits(yonkersWithholding);
  }
  applyNyIt201LocalFields(s, mapped.text);
  applyNyIt201StateLines(s, mapped.text);
  mapped.checkboxes = nyIt201Checkboxes(input, r.federal.deductionUsed === "itemized", nyUsesItemized(input, s, r));
  const localWithholdingUnsupported = [...s.warnings, ...r.warnings].some((warning) => warning.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED");
  if (localWithholdingUnsupported) {
    mapped.warnings.push(
      "NY_LOCAL_WITHHOLDING_UNSUPPORTED: New York City and Yonkers local withholding is not included in this Form IT-201 export; the return is incomplete for filing until local taxes are completed separately.",
    );
  }
  return mapped;
}

export function mapNyIt203Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = NY_IT203_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const worldwideNyAgiCents = stateLineCents(s, "31") ?? r.federal.agiCents;
  const sourcedNyAgi = wholeDollarDigits(stateLineCents(s, "31 NY") ?? Math.round(worldwideNyAgiCents * ratio));
  const stateOnlyTaxCents = sumSafeCents([s.totalTaxCents, -(s.localTaxCents ?? 0)]);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: [F.taxableIncome, F.taxableIncomeLine37],
      tax: [F.totalTax, F.totalTaxPage4],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refundAvailable, F.refund],
      owed: F.amountOwed,
    },
    [
      [F.nysAgi, sourcedNyAgi],
      [F.federalNyAgi, wholeDollarDigits(worldwideNyAgiCents)],
      [F.nysNyAgi, sourcedNyAgi],
      [F.incomePercentage, formatRatio4(ratio, true)],
      [F.totalNysTax, wholeDollarDigits(Math.max(0, stateOnlyTaxCents))],
      [
        F.totalPayments,
        wholeDollarDigits(
          sumSafeCents([
            s.withholdingCents,
            s.estimatedPaymentsCents,
            s.refundableCreditsCents ?? 0,
            (s.localWithholdingCents ?? 0) > 0 ? (s.localWithholdingCents ?? 0) : (s.paymentsAdjustmentCents ?? 0),
          ]),
        ),
      ],
    ],
  );
  applyNyIt203LocalFields(s, mapped.text);
  applyNyIt203StateLines(s, mapped.text, Math.max(0, stateOnlyTaxCents));
  mapped.checkboxes = nyIt203Checkboxes(input, nyUsesItemized(input, s, r));
  return mapped;
}
