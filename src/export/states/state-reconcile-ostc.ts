import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS, hiN11AdditionsCents } from "./al-hi-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS } from "./id-dc-mt-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { MD_502_FIELDS, md502SubtractionLines } from "./md-502-field-map.js";
import { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
import { OH_IT1040_FIELDS, ohTaxBeforeCreditsCents } from "./oh-field-map.js";
import { ohCreditTotals } from "./oh-schedule-lines.js";
import { PA_40_FIELDS, pa40CreditAmounts, paTotalTaxableCentsOf } from "./pa-40-field-map.js";
import {
  isoDateToMmDdDigits,
  isoDateToMmDdYyyy,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  stateLineCents,
  statePaymentsTotal,
} from "./state-field-map-kit.js";
import type {
  StateCheckboxReconcileCheck,
  StateDollarCentPairCheck,
  StateFieldReconcileCheck,
  StateRadioReconcileCheck,
  StateReconciliationDescriptor,
  StateTextReconcileCheck,
} from "./state-pdf-plan.js";
import { prePtetTaxCents, ptetPaymentExportAmounts } from "./state-ptet-export.js";
import { AR_AR1000F_FIELDS } from "./ut-ar-field-maps.js";
import { IA_1040_FIELDS } from "./ut-ia-ks-field-maps.js";
import { UT_TC40_FIELDS } from "./ut-tc40-fields.js";
import { MN_M1_FIELDS, mnM1AdditionsCents } from "./wi-mn-field-maps.js";

interface StandardStateDescriptorSpec {
  agi?: string;
  taxable?: string;
  tax?: string;
  withholding?: string;
  withholdingWithLocal?: string;
  estimated?: string;
  totalPayments?: string;
  refund?: string;
  owed?: string;
  extra?: readonly StateFieldReconcileCheck[];
  radios?: readonly StateRadioReconcileCheck[];
  checkboxes?: readonly StateCheckboxReconcileCheck[];
  textFields?: readonly StateTextReconcileCheck[];
}

export function std(spec: StandardStateDescriptorSpec): StateReconciliationDescriptor {
  const fields: StateFieldReconcileCheck[] = [];
  if (spec.agi) fields.push({ field: spec.agi, expectedCents: (_i, _s, r) => r.federal.agiCents });
  if (spec.taxable) fields.push({ field: spec.taxable, expectedCents: (_i, s) => s.taxableIncomeCents });
  if (spec.tax) fields.push({ field: spec.tax, expectedCents: (_i, s) => s.totalTaxCents });
  if (spec.withholding) fields.push({ field: spec.withholding, expectedCents: (_i, s) => s.withholdingCents });
  if (spec.withholdingWithLocal) {
    fields.push({
      field: spec.withholdingWithLocal,
      expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
    });
  }
  if (spec.estimated) fields.push({ field: spec.estimated, expectedCents: (_i, s) => s.estimatedPaymentsCents });
  if (spec.totalPayments) fields.push({ field: spec.totalPayments, expectedCents: (_i, s) => statePaymentsTotal(s) });
  if (spec.refund) fields.push({ field: spec.refund, expectedCents: (_i, s) => s.refundCents });
  if (spec.owed) fields.push({ field: spec.owed, expectedCents: (_i, s) => s.amountOwedCents });
  if (spec.extra) fields.push(...spec.extra);
  return {
    fields,
    ...(spec.radios ? { radios: spec.radios } : {}),
    ...(spec.checkboxes ? { checkboxes: spec.checkboxes } : {}),
    ...(spec.textFields ? { textFields: spec.textFields } : {}),
  };
}

export function vaTaxAndCreditChecks(taxField: string, totalPaymentsField: string): readonly StateFieldReconcileCheck[] {
  return [
    {
      field: taxField,
      expectedCents: (_i, s) =>
        stateLineCents(s, "18") ?? sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s), otherStateCreditCentsOf(s)]),
    },
    {
      field: totalPaymentsField,
      expectedCents: (_i, s) => {
        const ptet = ptetPaymentExportAmounts(s);
        return sumSafeCents([
          s.withholdingCents,
          s.localWithholdingCents ?? 0,
          s.estimatedPaymentsCents,
          stateLineCents(s, "21") ?? 0,
          stateLineCents(s, "22") ?? 0,
          stateLineCents(s, "23") ?? ptet.nonPtetRefundableCents,
          Math.max(otherStateCreditCentsOf(s), stateLineCents(s, "24") ?? 0),
          ptet.ptetTotalCents,
        ]);
      },
    },
  ];
}

const isPyOrNr = (res?: StateResidency): boolean => res !== undefined && res.residency !== "full_year";

function idTaxAfterCreditsCents(s: StateReturnResult): number {
  return Math.max(0, sumSafeCents([stateLineCents(s, "4") ?? 0, -(stateLineCents(s, "4a") ?? 0), -otherStateCreditCentsOf(s)]));
}

function dcAppliedRefundableCents(s: StateReturnResult): number {
  return Math.max(0, sumSafeCents([stateLineCents(s, "27") ?? 0, stateLineCents(s, "28") ?? 0, -(s.refundableCreditsCents ?? 0)]));
}

function hiAppliedRefundableCents(s: StateReturnResult): { claimed: number; applied: number } {
  const claimed = sumSafeCents([stateLineCents(s, "FE") ?? 0, stateLineCents(s, "EITC") ?? 0, stateLineCents(s, "CDCC") ?? 0]);
  const applied = Math.max(0, sumSafeCents([claimed, -(s.refundableCreditsCents ?? 0)]));
  return { claimed, applied };
}

function ksGrossTaxCents(s: StateReturnResult, r: TaxCalculationResult): number {
  const cdccFull = mulRateHalfUp(r.federal.childAndDependentCareCreditCents ?? 0, 50, 100);
  const eitcFull = mulRateHalfUp(r.federal.earnedIncomeCreditCents ?? 0, 17, 100);
  const eitcExcess = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const eitcApplied = Math.max(0, sumSafeCents([eitcFull, -eitcExcess]));
  return sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s), eitcApplied, cdccFull, otherStateCreditCentsOf(s)]);
}

export const ID_40_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: ID_40_FIELDS.otherStateCredit, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : otherStateCreditCentsOf(s)) },
  {
    field: ID_40_FIELDS.totalCredits,
    expectedCents: (_i, s, _r, res) =>
      isPyOrNr(res) ? undefined : sumSafeCents([otherStateCreditCentsOf(s), stateLineCents(s, "4a") ?? 0]),
  },
  { field: ID_40_FIELDS.taxAfterCredits, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : idTaxAfterCreditsCents(s)) },
  {
    field: ID_40_FIELDS.totalTax,
    expectedCents: (_i, s, _r, res) =>
      isPyOrNr(res) ? undefined : sumSafeCents([idTaxAfterCreditsCents(s), stateLineCents(s, "29") ?? 0]),
  },
];

export const IA_1040_OSTC_PAIRS: readonly StateDollarCentPairCheck[] = [
  {
    label: "iaTax",
    dollarsField: IA_1040_FIELDS.iaTax,
    centsField: `${IA_1040_FIELDS.iaTax} (cents)`,
    expectedCents: (_i, s) => stateLineCents(s, "4"),
  },
  {
    label: "otherStateCredit",
    dollarsField: IA_1040_FIELDS.otherStateCredit,
    centsField: `${IA_1040_FIELDS.otherStateCredit} (cents)`,
    expectedCents: (_i, s) => otherStateCreditCentsOf(s),
  },
  {
    label: "overpayment",
    dollarsField: IA_1040_FIELDS.overpayment,
    centsField: `${IA_1040_FIELDS.overpayment} (cents)`,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : s.refundCents),
  },
  {
    label: "amountDueBeforePenalty",
    dollarsField: IA_1040_FIELDS.amountDueBeforePenalty,
    centsField: `${IA_1040_FIELDS.amountDueBeforePenalty} (cents)`,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : s.amountOwedCents),
  },
];

export const UT_TC40_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: UT_TC40_FIELDS.nonresidentTax,
    expectedCents: (_i, s) => sumSafeCents([otherStateCreditCentsOf(s), ptetCreditAppliedCentsOf(s)]),
  },
  { field: UT_TC40_FIELDS.afterApportionment, expectedCents: (_i, s) => s.totalTaxCents },
  { field: UT_TC40_FIELDS.totalTaxUseTax, expectedCents: (_i, s) => s.totalTaxCents },
  { field: UT_TC40_FIELDS.taxDue, expectedCents: (_i, s) => s.amountOwedCents },
];

export const AR_AR1000F_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: AR_AR1000F_FIELDS.totalTax33, expectedCents: (_i, s) => stateLineCents(s, "6") },
  { field: AR_AR1000F_FIELDS.otherStateCredit35, expectedCents: (_i, s) => otherStateCreditCentsOf(s) },
  {
    field: AR_AR1000F_FIELDS.totalCredits37,
    expectedCents: (_i, s) => sumSafeCents([stateLineCents(s, "7") ?? 0, otherStateCreditCentsOf(s)]),
  },
];

export const KS_K40_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: KS_K40_FIELDS.tax,
    expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? (stateLineCents(s, "Full") ?? prePtetTaxCents(s)) : ksGrossTaxCents(s, r)),
  },
  { field: KS_K40_FIELDS.totalIncomeTax, expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? prePtetTaxCents(s) : ksGrossTaxCents(s, r)) },
  { field: KS_K40_FIELDS.otherStateCredit, expectedCents: (_i, s) => otherStateCreditCentsOf(s) },
];

export const PA_40_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: PA_40_FIELDS.totalTaxable, expectedCents: (_i, s) => paTotalTaxableCentsOf(s) },
  { field: PA_40_FIELDS.taxLiability, expectedCents: (_i, s) => pa40CreditAmounts(s).grossTaxCents },
  { field: PA_40_FIELDS.forgivenessCredit, expectedCents: (_i, s) => stateLineCents(s, "SP") ?? 0 },
  { field: PA_40_FIELDS.otherCredits, expectedCents: (_i, s) => pa40CreditAmounts(s).otherCreditsCents },
  { field: PA_40_FIELDS.totalPayments, expectedCents: (_i, s) => pa40CreditAmounts(s).totalPaymentsCents },
  { field: PA_40_FIELDS.residentCredit, expectedCents: (_i, s) => otherStateCreditCentsOf(s) },
];

export const OH_IT1040_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: OH_IT1040_FIELDS.taxableIncome, expectedCents: (_i, s) => stateLineCents(s, "IT 1040 5") ?? s.taxableIncomeCents },
  { field: OH_IT1040_FIELDS.taxBeforeCredits, expectedCents: (_i, s) => ohTaxBeforeCreditsCents(s) },
  { field: OH_IT1040_FIELDS.creditsLine9, expectedCents: (_i, s) => ohCreditTotals(s).totalCents },
  { field: OH_IT1040_FIELDS.taxAfterCredits, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]) },
  { field: OH_IT1040_FIELDS.schedCNonresidentCredit, expectedCents: (_i, s) => ohCreditTotals(s).nonresidentCents },
  { field: OH_IT1040_FIELDS.schedCResidentCredit, expectedCents: (_i, s) => otherStateCreditCentsOf(s) },
  { field: OH_IT1040_FIELDS.schedCTotalNonrefCredits, expectedCents: (_i, s) => ohCreditTotals(s).totalCents },
];

export const DC_D40_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: DC_D40_FIELDS.tax,
    expectedCents: (_i, s, _r, res) =>
      isPyOrNr(res)
        ? undefined
        : sumSafeCents([s.totalTaxCents, dcAppliedRefundableCents(s), stateLineCents(s, "22") ?? 0, otherStateCreditCentsOf(s)]),
  },
  { field: DC_D40_FIELDS.nonrefChildCare, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : otherStateCreditCentsOf(s)) },
  {
    field: DC_D40_FIELDS.totalNonrefCredits,
    expectedCents: (_i, s, _r, res) =>
      isPyOrNr(res) ? undefined : sumSafeCents([stateLineCents(s, "22") ?? 0, otherStateCreditCentsOf(s)]),
  },
  {
    field: DC_D40_FIELDS.taxAfterCredits,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : sumSafeCents([s.totalTaxCents, dcAppliedRefundableCents(s)])),
  },
  {
    field: DC_D40_FIELDS.totalTax,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? undefined : sumSafeCents([s.totalTaxCents, dcAppliedRefundableCents(s)])),
  },
];

export const HI_N11_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: HI_N11_FIELDS.totalAdditions, expectedCents: (_i, s) => hiN11AdditionsCents(s) },
  { field: HI_N11_FIELDS.hiAgi, expectedCents: (_i, s) => ((stateLineCents(s, "20") ?? 0) > 0 ? stateLineCents(s, "20") : undefined) },
  {
    field: HI_N11_FIELDS.tax,
    expectedCents: (_i, s) =>
      sumSafeCents([s.totalTaxCents, hiAppliedRefundableCents(s).applied, otherStateCreditCentsOf(s), ptetCreditAppliedCentsOf(s)]),
  },
  {
    field: HI_N11_FIELDS.nonrefundableCredits,
    expectedCents: (_i, s) => sumSafeCents([otherStateCreditCentsOf(s), ptetCreditAppliedCentsOf(s)]),
  },
  {
    field: HI_N11_FIELDS.balance,
    expectedCents: (_i, s) => {
      const { claimed, applied } = hiAppliedRefundableCents(s);
      return sumSafeCents([s.totalTaxCents, applied, -claimed]);
    },
  },
];

export const AL_40_OSTC_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: AL_FORM40_FIELDS.taxLine17,
    expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s), otherStateCreditCentsOf(s)]),
  },
  { field: AL_FORM40_FIELDS.netTaxDue, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]) },
];

export const AL_40_OSTC_CHECKBOXES: readonly StateCheckboxReconcileCheck[] = [
  { field: AL_FORM40_FIELDS.scheduleOcCheckbox, expected: (_i, s) => otherStateCreditCentsOf(s) > 0 },
];

export const MD_502_PART_YEAR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: MD_502_FIELDS.nonresidenceIncome,
    expectedCents: (_i, s, r, res) => (res?.residency === "part_year" ? md502SubtractionLines(s, r, res).nonresidenceIncome12 : undefined),
  },
  { field: MD_502_FIELDS.otherSubtractions, expectedCents: (_i, s, r, res) => md502SubtractionLines(s, r, res).otherSubtractions13 },
  { field: MD_502_FIELDS.taxableRefunds, expectedCents: (_i, s) => stateLineCents(s, "8") },
  { field: MD_502_FIELDS.povertyCredit, expectedCents: (_i, s) => stateLineCents(s, "23") },
];

export const MD_502_PART_YEAR_TEXT_CHECKS: readonly StateTextReconcileCheck[] = [
  { field: MD_502_FIELDS.partYearIndicator, expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "P" : undefined) },
  {
    field: MD_502_FIELDS.residenceFrom,
    expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? isoDateToMmDdYyyy(res.startDate) : undefined),
  },
  {
    field: MD_502_FIELDS.residenceTo,
    expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? isoDateToMmDdYyyy(res.endDate) : undefined),
  },
];

export const NJ_1040_PART_YEAR_TEXT_CHECKS: readonly StateTextReconcileCheck[] = [
  ...NJ_1040_DIGIT_BOXES.residencyFrom.map(
    (field, index): StateTextReconcileCheck => ({
      field,
      expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? isoDateToMmDdDigits(res.startDate)?.[index] : undefined),
    }),
  ),
  ...NJ_1040_DIGIT_BOXES.residencyTo.map(
    (field, index): StateTextReconcileCheck => ({
      field,
      expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? isoDateToMmDdDigits(res.endDate)?.[index] : undefined),
    }),
  ),
];

function mnM1TotalTaxCents(s: StateReturnResult, res?: StateResidency): number {
  const ostcCents = otherStateCreditCentsOf(s);
  if (isPyOrNr(res)) {
    const apportionedRegular = stateLineCents(s, "M1NR 32") ?? 0;
    const taxBeforeCredits = sumSafeCents([apportionedRegular, stateLineCents(s, "M1MT") ?? 0, stateLineCents(s, "M1NI 12") ?? 0]);
    const marriage = stateLineCents(s, "M1MA") ?? 0;
    return Math.max(0, sumSafeCents([taxBeforeCredits, -marriage, -ostcCents]));
  }
  const regular = stateLineCents(s, "10") ?? 0;
  const taxBeforeCredits = sumSafeCents([regular, stateLineCents(s, "M1MT") ?? 0, stateLineCents(s, "8") ?? 0]);
  const marriage = stateLineCents(s, "M1MA") ?? 0;
  return Math.max(0, sumSafeCents([taxBeforeCredits, -marriage, -ostcCents]));
}

export const MN_M1_RECONCILE_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: MN_M1_FIELDS.additions, expectedCents: (_i, s) => mnM1AdditionsCents(s) },
  { field: MN_M1_FIELDS.amt, expectedCents: (_i, s, _r, res) => stateLineCents(s, isPyOrNr(res) ? "M1 11" : "M1MT") ?? 0 },
  { field: MN_M1_FIELDS.totalTax, expectedCents: (_i, s, _r, res) => mnM1TotalTaxCents(s, res) },
];
