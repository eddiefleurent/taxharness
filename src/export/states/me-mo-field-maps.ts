import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  otherStateCreditCentsOf,
  type StateAmendmentFieldInput,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { me1040meRadios } from "./state-radio-maps.js";

export const ME_1040ME_FIELDS = {
  exemptionCount: "1040ME Total number of exemptions",
  dependentsCount: "1040ME Total qualifying children and dependents",
  federalAgi: "1040ME Federal adjusted gross income",
  additions: "1040ME Income modifications additions",
  subtractions: "1040ME Income modifications subtractions",
  maineAgi: "1040ME Maine adjusted gross income",
  deduction: "1040ME Deduction",
  itemizedFederalCheckbox: "Line 17a",
  exemption: "1040ME Exemption",
  taxableIncome: "1040ME Taxable income",
  incomeTax: "1040ME Income tax",
  recapture: "1040ME Tax credit recapture",
  nonresidentCredit: "1040ME Nonresident credit",
  totalTax: "1040ME Total tax",
  taxCredits: "1040ME Tax credits",
  netTax: "1040ME Net tax",
  withholding: "1040ME Tax payments",
  estimatedPayments: "1040ME 2019 estimated payments and 2018 carry forwards, and real estate withholding payments",
  refundableCredits: "1040ME Refunable tax credit",
  propertyTaxFairnessCredit: "1040ME Property tax fairness credit",
  salesTaxFairnessCredit: "1040ME Sales tax fairness credit",
  totalPayments: "1040ME Total",
  amendedOverpayment: "1040ME If amended return, enter overpayment",
  line27: "1040ME Line 25f minus line 26",
  overpaid: "1040ME Income tax overpaid",
  underpaid: "1040ME Income tax underpaid",
  useTax: "1040ME Use tax (sales tax)",
  casualRentalsTax: "1040ME Sales tax on casual rentals of living quarters",
  charitableParkPasses: "1040ME Charitable contributions and park passes",
  underpaymentEstimated: "1040ME Underpayment of Estimated Tax",
  netOverpayment: "Net overpayment",
  creditedToNextYear: "1040ME Amount to be credited to 2019 estimated tax",
  refund: "1040ME Refund",
  amountDue: "Total amount due",
  age65Checkbox: "65 or over",
  spouseAge65Checkbox: "Spouse 65 or over",
  blindCheckbox: "Blind",
  spouseBlindCheckbox: "Spouse blind",
  amendedCheckbox: "Form 1040ME Check if Amended",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

export function mapMe1040meFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
  amendment?: StateAmendmentFieldInput,
): FormFieldValues {
  const F = ME_1040ME_FIELDS;
  const joint = isJoint(input);
  const fedAgi = r.federal.agiCents;
  const meAgi = lineOf(s, "1");
  const deduction = lineOf(s, "2");
  const exemption = lineOf(s, "3");
  const eitcLine = lineOf(s, "25a");
  const cdccLine = lineOf(s, "25b");
  const stfcLine = lineOf(s, "25c");
  const depLine = lineOf(s, "25d");
  const excess = s.refundableCreditsCents ?? 0;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const math = makeLineMath(r.federal.roundingMode);
  const cdccBase = r.federal.form2441?.tentativeCreditCents ?? r.federal.childAndDependentCareCreditCents ?? 0;
  const cdccRaw = math.applyRationalRate(cdccBase, 25n, 100n);
  const isNonresident = residency?.residency === "nonresident";
  const cdccRefundable = isNonresident ? 0 : Math.min(50_000, cdccRaw);
  const cdccNonrefundable = Math.max(0, sumSafeCents([cdccLine, -cdccRefundable]));
  const depRefundable = !isNonresident && input.taxYear >= 2024 ? depLine : 0;
  const depNonrefundable = Math.max(0, sumSafeCents([depLine, -depRefundable]));
  const nonrefundableCredits = sumSafeCents([cdccNonrefundable, depNonrefundable, otherStateCreditCentsOf(s)]);
  const refundableTotal = sumSafeCents([cdccRefundable, depRefundable, eitcLine, stfcLine]);
  const refundableApplied = Math.max(0, sumSafeCents([refundableTotal, -excess]));
  const netTax = sumSafeCents([s.totalTaxCents, refundableApplied]);
  const totalTax = sumSafeCents([netTax, nonrefundableCredits]);
  const priorPaidCents = amendment?.isAmended ? amendment.priorPaidCents : 0;
  const priorOverpaymentCents = amendment?.isAmended ? amendment.priorOverpaymentCents : 0;
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableTotal, priorPaidCents]);
  const line27Cents = sumSafeCents([totalPayments, -priorOverpaymentCents]);
  const overpaid = Math.max(0, sumSafeCents([line27Cents, -netTax]));
  const underpaid = Math.max(0, sumSafeCents([netTax, -line27Cents]));
  const additions = stateAdditionsCentsOf(s);
  const subtractions = Math.max(0, sumSafeCents([fedAgi, additions, -meAgi]));
  const filers = joint ? 2 : 1;
  const deps = depCount(input);
  const warnings: string[] = [];
  if (subtractions > 0) {
    warnings.push(
      "ME_SUBTRACTIONS_BUNDLED: Social Security, pension, and U.S. Treasury interest subtractions are combined into the Line 15b amount on this PDF export so Line 16 equals Maine AGI; verify Schedules 1A/1S before filing.",
    );
  }
  if (refundableTotal > 0 || nonrefundableCredits > 0) {
    warnings.push(
      "ME_CREDITS_BUNDLED: Maine earned income, dependent exemption, child care, and sales tax fairness credits are combined into Lines 23 and 25c/25e on this PDF export; verify Schedule A and Schedule PTFC/STFC before filing.",
    );
  }
  const text = pairs([
    [F.federalAgi, fedAgi],
    [F.additions, additions],
    [F.subtractions, subtractions],
    [F.maineAgi, meAgi],
    [F.deduction, deduction],
    [F.exemption, exemption],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.incomeTax, totalTax],
    [F.recapture, 0],
    [F.nonresidentCredit, 0],
    [F.totalTax, totalTax],
    [F.taxCredits, nonrefundableCredits],
    [F.netTax, netTax],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.refundableCredits, sumSafeCents([refundableTotal, -stfcLine])],
    [F.propertyTaxFairnessCredit, 0],
    [F.salesTaxFairnessCredit, stfcLine],
    [F.totalPayments, totalPayments],
    [F.amendedOverpayment, priorOverpaymentCents],
    [F.line27, line27Cents],
    [F.overpaid, overpaid],
    [F.underpaid, underpaid],
    [F.useTax, 0],
    [F.casualRentalsTax, 0],
    [F.charitableParkPasses, 0],
    [F.underpaymentEstimated, 0],
    [F.netOverpayment, overpaid],
    [F.creditedToNextYear, 0],
    [F.refund, Math.max(0, overpaid)],
    [F.amountDue, underpaid],
  ]);
  text[F.exemptionCount] = String(filers);
  text[F.dependentsCount] = String(deps);
  return {
    text,
    checkboxes: {
      [F.age65Checkbox]: isPrimaryAtLeastAge(input, 65),
      [F.spouseAge65Checkbox]: joint && isSpouseAtLeastAge(input, 65),
      [F.blindCheckbox]: input.primaryBlind === true,
      [F.spouseBlindCheckbox]: joint && input.spouseBlind === true,
      [F.itemizedFederalCheckbox]: r.federal.deductionUsed === "itemized",
      ...(amendment?.isAmended ? { [F.amendedCheckbox]: true } : {}),
    },
    radios: me1040meRadios(input, r.federal.deductionUsed === "itemized", residency),
    warnings,
  };
}
