import { isPrimaryAtLeastAge, isSpouseAtLeastAge, makeLineMath } from "../../tax/core/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { azDeductionOutcome, positiveNetLongTermGainCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  ptetCreditCarryforwardCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetCreditExportAmounts } from "./state-ptet-export.js";
import { az140NrRadios, az140PyRadios } from "./state-radio-maps.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

export const AZ_140PY_FIELDS = {
  azGrossIncome26: "26",
  incomeRatio27: "27",
  modifiedAzGross29: "29",
  subtotal32: "32",
  ltcgSubtraction37: "37",
  afterCapitalGain39: "39",
  usObligations42: "42",
  socialSecurity43: "43",
  otherSubtractions44: "44",
  afterSubtractions45: "45",
  seniorExemption46: "46",
  blindExemption47: "47",
  charitableAddOn54: "54",
  charitableCheckbox54C: "54C",
  exemptionsTotal50: "50",
  exemptionsProrated51: "51",
  azAgi52: "52",
  deduction53: "53",
  taxableIncome55: "55",
  tax56: "56",
  taxSubtotal58: "58",
  dependentCredit59: "59",
  balanceOfTax62: "62",
  withholding63: "63",
  estimatedPayments64a: "64a",
  estimatedTotal64c: "64c",
  exciseCredit66: "66",
  totalPayments68: "68",
  taxDue69: "69",
  overpayment70: "70",
  appliedToNextYear71: "71",
  balanceOverpayment72: "72",
  refund88: "88",
  amountOwed89: "89",
} as const;

export const AZ_140NR_FIELDS = {
  azGrossIncome26: "26",
  incomeRatio27: "27",
  modifiedAzGross29: "29",
  subtotal33: "33",
  ltcgSubtraction38: "38",
  afterCapitalGain42: "42",
  usObligations43: "43",
  otherSubtractions45: "45",
  afterSubtractions46: "46",
  seniorExemption47: "47",
  blindExemption48: "48",
  charitableAddOn54: "54",
  charitableCheckbox54C: "54C",
  exemptionsTotal50: "50",
  exemptionsProrated51: "51",
  azAgi52: "52",
  deduction53: "53",
  taxableIncome55: "55",
  tax56: "56",
  taxSubtotal58: "58",
  dependentCredit59: "59",
  balanceOfTax61: "61",
  withholding62: "62",
  estimatedPayments63a: "63a",
  estimatedTotal63c: "63c",
  otherRefundable65: "65",
  totalPayments66: "66",
  taxDue67: "67",
  overpayment68: "68",
  appliedToNextYear69: "69",
  balanceOverpayment70: "70",
  refund86: "86",
  amountOwed87: "87",
} as const;

export function azDeductionDetails(input: TaxReturnInputDraft, r: TaxCalculationResult) {
  const parsed = parseExportInput(input);
  const outcome = azDeductionOutcome(
    parsed,
    { agiCents: r.federal.agiCents, scheduleA: r.federal.stateScheduleA },
    makeLineMath(parsed.roundingMode),
  );
  return {
    basicStd: outcome.basicStandardCents,
    azItemized: outcome.itemizedCents,
    charitablePotential: outcome.charitableIncreaseCents,
    usingItemized: outcome.usedItemized,
  };
}

interface AzPyNrSpec {
  afterCapitalGain: string;
  usObligations: string;
  socialSecurity?: string;
  otherSubtractions: string;
  afterSubtractions: string;
  seniorExemption: string;
  blindExemption: string;
  charitableAddOn: string;
  charitableCheckbox: string;
  charitableProrated: boolean;
  subtotal: string;
  ltcgSubtraction: string;
  balanceOfTax: string;
  withholding: string;
  estimatedPayments: string;
  estimatedTotal: string;
  otherRefundable?: string;
  exciseCredit?: string;
  totalPayments: string;
  taxDue: string;
  overpayment: string;
  appliedToNextYear: string;
  balanceOverpayment: string;
  refund: string;
  amountOwed: string;
  radios: (input: TaxReturnInputDraft, usingItemized: boolean) => Record<string, RadioFieldValue>;
}

function mapAzPyNrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency: StateResidency | undefined,
  spec: AzPyNrSpec,
): FormFieldValues {
  const azGross = lineOf(s, "26");
  const ratio = apportionmentRatioOf(s, residency);
  const deduction = lineOf(s, "34");
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const seniorCount = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const seniorFull = seniorCount * 210_000;
  const seniorProrated = apportionedCentsByRatio(seniorFull, ratio);
  const blindCount = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const blindFull = blindCount * 150_000;
  const blindProrated = apportionedCentsByRatio(blindFull, ratio);
  const exemptionsFull = sumSafeCents([seniorFull, blindFull]);
  const exemptionsProrated = sumSafeCents([seniorProrated, blindProrated]);
  const { charitablePotential, usingItemized } = azDeductionDetails(input, r);
  const charitableForm = usingItemized
    ? 0
    : spec.charitableProrated
      ? Math.min(apportionedCentsByRatio(charitablePotential, ratio), deduction)
      : Math.min(charitablePotential, deduction);
  const deduction53 = Math.max(0, sumSafeCents([deduction, -charitableForm]));
  const ltcgFull = Math.round((r.federal.scheduleD ? positiveNetLongTermGainCents(r.federal.scheduleD) : 0) / 4);
  const ltcgProrated = apportionedCentsByRatio(ltcgFull, ratio);
  const ssProrated = apportionedCentsByRatio(r.federal.socialSecurityTaxableCents ?? 0, ratio);
  const afterCap = Math.max(0, sumSafeCents([azGross, -ltcgProrated]));
  const azAgiTarget = sumSafeCents([s.taxableIncomeCents, deduction, exemptionsProrated]);
  const afterSubTarget = azAgiTarget;
  const afterSub = Math.min(afterCap, afterSubTarget);
  let ssField = spec.socialSecurity ? Math.min(ssProrated, Math.max(0, sumSafeCents([afterCap, -afterSub]))) : 0;
  const otherSub = Math.max(0, sumSafeCents([afterCap, -ssField, -afterSub]));
  ssField = Math.max(0, sumSafeCents([afterCap, -otherSub, -afterSub]));
  const azAgi52 = Math.max(0, sumSafeCents([afterSub, -exemptionsProrated]));
  const grossTax = mulRateHalfUp(s.taxableIncomeCents, 25, 1000);
  const depCredit = stateLineCents(s, "59") ?? stateLineCents(s, "49") ?? 0;
  const ptet = ptetCreditExportAmounts(
    s,
    depCredit,
    `AZ_PYNR_PTET_BUNDLED: Arizona Pass-Through Entity Tax credit of $${w(s.ptetCreditAppliedCents ?? 0)} (Form 355 / Form 301) is combined with Line 59 nonrefundable credits on this PDF export so the balance of tax equals the engine tax; enter it on the Form 301 nonrefundable credits line and attach Form 355/301 before filing.`,
  );
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const refundable = s.refundableCreditsCents ?? 0;
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundable]);
  const taxDue = Math.max(0, sumSafeCents([s.totalTaxCents, -totalPayments]));
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -s.totalTaxCents]));
  const warnings: string[] = [];
  if (otherSub > 0) {
    warnings.push(
      "AZ_PYNRC_SUBTRACTIONS_BUNDLED: Other subtractions on this PDF export are a reconciling plug so Arizona AGI reconciles to taxable income; verify the Other Subtractions schedule before filing.",
    );
  }
  if (charitablePotential > 0 && usingItemized) {
    warnings.push(
      "AZ_PYNRC_CHARITABLE_ITEMIZED_BUNDLED: Arizona charitable standard-deduction add-on is $0 on Line 54 of this PDF export because itemized deductions are claimed instead; verify Line 53 against the Arizona itemized worksheet before filing.",
    );
  }
  if (ptet.warning) warnings.push(ptet.warning);
  const azPtetCf = ptetCreditCarryforwardCentsOf(s);
  if (azPtetCf > 0) {
    warnings.push(`AZ_PTET_CARRYFORWARD: $${w(azPtetCf)} unused Arizona PTET credit (Form 355) carries forward.`);
  }
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(AZ_140PY_FIELDS.azGrossIncome26, azGross);
  text[AZ_140PY_FIELDS.incomeRatio27] = Math.min(1, Math.max(0, ratio)).toFixed(3);
  put(AZ_140PY_FIELDS.modifiedAzGross29, azGross);
  put(spec.subtotal, azGross);
  put(spec.ltcgSubtraction, ltcgProrated);
  put(spec.afterCapitalGain, afterCap);
  put(spec.usObligations, 0);
  if (spec.socialSecurity) put(spec.socialSecurity, ssField);
  put(spec.otherSubtractions, otherSub);
  put(spec.afterSubtractions, afterSub);
  put(spec.seniorExemption, seniorFull);
  put(spec.blindExemption, blindFull);
  put(spec.charitableAddOn, charitableForm);
  text["8"] = String(seniorCount);
  text["9"] = String(blindCount);
  put(AZ_140PY_FIELDS.exemptionsTotal50, exemptionsFull);
  put(AZ_140PY_FIELDS.exemptionsProrated51, exemptionsProrated);
  put(AZ_140PY_FIELDS.azAgi52, azAgi52);
  put(AZ_140PY_FIELDS.deduction53, deduction53);
  put(AZ_140PY_FIELDS.taxableIncome55, s.taxableIncomeCents);
  put(AZ_140PY_FIELDS.tax56, grossTax);
  put(AZ_140PY_FIELDS.taxSubtotal58, grossTax);
  put(AZ_140PY_FIELDS.dependentCredit59, ptet.combinedNonrefundableCents);
  put(spec.balanceOfTax, s.totalTaxCents);
  put(spec.withholding, withholding);
  put(spec.estimatedPayments, s.estimatedPaymentsCents);
  put(spec.estimatedTotal, s.estimatedPaymentsCents);
  if (spec.exciseCredit) put(spec.exciseCredit, refundable);
  if (spec.otherRefundable) put(spec.otherRefundable, refundable);
  put(spec.totalPayments, totalPayments);
  put(spec.taxDue, taxDue);
  put(spec.overpayment, overpayment);
  put(spec.appliedToNextYear, 0);
  put(spec.balanceOverpayment, overpayment);
  put(spec.refund, s.refundCents);
  put(spec.amountOwed, s.amountOwedCents);
  return { text, checkboxes: { [spec.charitableCheckbox]: charitableForm > 0 }, radios: spec.radios(input, usingItemized), warnings };
}

export function mapAz140PyFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = AZ_140PY_FIELDS;
  return mapAzPyNrFields(input, s, r, residency, {
    afterCapitalGain: F.afterCapitalGain39,
    usObligations: F.usObligations42,
    socialSecurity: F.socialSecurity43,
    otherSubtractions: F.otherSubtractions44,
    afterSubtractions: F.afterSubtractions45,
    seniorExemption: F.seniorExemption46,
    blindExemption: F.blindExemption47,
    charitableAddOn: F.charitableAddOn54,
    charitableCheckbox: F.charitableCheckbox54C,
    charitableProrated: false,
    subtotal: F.subtotal32,
    ltcgSubtraction: F.ltcgSubtraction37,
    balanceOfTax: F.balanceOfTax62,
    withholding: F.withholding63,
    estimatedPayments: F.estimatedPayments64a,
    estimatedTotal: F.estimatedTotal64c,
    exciseCredit: F.exciseCredit66,
    totalPayments: F.totalPayments68,
    taxDue: F.taxDue69,
    overpayment: F.overpayment70,
    appliedToNextYear: F.appliedToNextYear71,
    balanceOverpayment: F.balanceOverpayment72,
    refund: F.refund88,
    amountOwed: F.amountOwed89,
    radios: az140PyRadios,
  });
}

export function mapAz140NrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = AZ_140NR_FIELDS;
  return mapAzPyNrFields(input, s, r, residency, {
    afterCapitalGain: F.afterCapitalGain42,
    usObligations: F.usObligations43,
    otherSubtractions: F.otherSubtractions45,
    afterSubtractions: F.afterSubtractions46,
    seniorExemption: F.seniorExemption47,
    blindExemption: F.blindExemption48,
    charitableAddOn: F.charitableAddOn54,
    charitableCheckbox: F.charitableCheckbox54C,
    charitableProrated: true,
    subtotal: F.subtotal33,
    ltcgSubtraction: F.ltcgSubtraction38,
    balanceOfTax: F.balanceOfTax61,
    withholding: F.withholding62,
    estimatedPayments: F.estimatedPayments63a,
    estimatedTotal: F.estimatedTotal63c,
    otherRefundable: F.otherRefundable65,
    totalPayments: F.totalPayments66,
    taxDue: F.taxDue67,
    overpayment: F.overpayment68,
    appliedToNextYear: F.appliedToNextYear69,
    balanceOverpayment: F.balanceOverpayment70,
    refund: F.refund86,
    amountOwed: F.amountOwed87,
    radios: az140NrRadios,
  });
}
