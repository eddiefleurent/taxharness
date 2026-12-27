import { sumSafeCents } from "../../tax/core/money.js";
import { AZ_140_FIELDS, CO_DR0104_FIELDS, IN_IT40_FIELDS, MD_502_FIELDS } from "./co-az-md-in-field-maps.js";
import { GA_500_FIELDS, IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "./la-ky-or-field-maps.js";
import { NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS } from "./nc-field-maps.js";
import { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
import { NY_IT201_FIELDS, NY_IT203_FIELDS } from "./ny-field-maps.js";
import { OR_40_FIELDS } from "./or-field-map.js";
import {
  apportionmentRatioOf,
  ca540ExportAmounts,
  ca540NrPdfBalance,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  stateLineCents,
  statePaymentsTotal,
} from "./state-field-map-kit.js";
import { CA_540_FIELDS, CA_540NR_FIELDS, MA_FORM1_FIELDS, VA_760_FIELDS } from "./state-field-maps.js";
import type { StateFieldReconcileCheck, StateReconciliationDescriptor } from "./state-pdf-plan.js";
import { IL_SCHEDULE_NR_FIELDS, MA_FORM1_NRPY_FIELDS, NJ_1040NR_FIELDS } from "./state-pynr-field-maps.js";
import { KS_K40_PYNR_FIELDS } from "./state-reconcile-descriptors-c.js";
import {
  AR_AR1000F_OSTC_FIELDS,
  KS_K40_OSTC_FIELDS,
  MD_502_PART_YEAR_FIELDS,
  MD_502_PART_YEAR_TEXT_CHECKS,
  MN_M1_RECONCILE_FIELDS,
  NJ_1040_PART_YEAR_TEXT_CHECKS,
  OH_IT1040_OSTC_FIELDS,
  std,
  UT_TC40_OSTC_FIELDS,
  vaTaxAndCreditChecks,
} from "./state-reconcile-ostc.js";
import { STATE_CHECKBOX_CHECKS, STATE_RADIO_CHECKS } from "./state-reconcile-selections.js";
import { AR_AR1000F_FIELDS } from "./ut-ar-field-maps.js";
import { UT_TC40_FIELDS } from "./ut-ia-ks-field-maps.js";
import { VA_760PY_FIELDS, VA_763_FIELDS } from "./va-pynr-field-maps.js";
import { MN_M1_FIELDS, WI_FORM1_FIELDS, wiForm1AllocatedPaymentCents } from "./wi-mn-field-maps.js";

export { std };

const pair = (label: string, dollarsField: string, centsField: string, expectedCents: StateFieldReconcileCheck["expectedCents"]) => ({
  label,
  dollarsField,
  centsField,
  expectedCents,
});

const prePtetTax: StateFieldReconcileCheck["expectedCents"] = (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]);
const prePtetPair = (taxField: string, payField: string): StateFieldReconcileCheck[] => [
  { field: taxField, expectedCents: prePtetTax },
  { field: payField, expectedCents: (_i, s) => sumSafeCents([statePaymentsTotal(s), ptetCreditAppliedCentsOf(s)]) },
];

export const STATE_RECONCILE_DESCRIPTORS_A = {
  nc_d400: std({
    agi: NC_D400_FIELDS.federalAgi,
    taxable: NC_D400_FIELDS.taxableIncome,
    tax: NC_D400_FIELDS.totalTax,
    withholding: NC_D400_FIELDS.withholding,
    estimated: NC_D400_FIELDS.estimatedPayments,
    totalPayments: NC_D400_FIELDS.totalPayments,
    refund: NC_D400_FIELDS.refund,
    owed: NC_D400_FIELDS.amountDue,
  }),
  nc_d400_pn: {
    fields: [
      {
        field: NC_SCHEDULE_PN_FIELDS.line23AllIncome,
        expectedCents: (_i, s, r) =>
          Math.max(0, sumSafeCents([r.federal.agiCents, -(stateLineCents(s, "9") ?? 0), -(r.federal.socialSecurityTaxableCents ?? 0)])),
      },
      {
        field: NC_SCHEDULE_PN_FIELDS.line22NcIncome,
        expectedCents: (_i, s, r, residency) => {
          const allIncome = Math.max(
            0,
            sumSafeCents([r.federal.agiCents, -(stateLineCents(s, "9") ?? 0), -(r.federal.socialSecurityTaxableCents ?? 0)]),
          );
          return residency?.stateSourceIncomeCents ?? Math.round(allIncome * apportionmentRatioOf(s, residency));
        },
      },
    ],
  },
  ca_540: std({
    agi: CA_540_FIELDS.federalAgi,
    taxable: CA_540_FIELDS.taxableIncome,
    withholding: CA_540_FIELDS.withholding,
    estimated: CA_540_FIELDS.estimatedPayments,
    extra: [
      { field: CA_540_FIELDS.totalTax, expectedCents: (_i, s) => ca540ExportAmounts(s).grossTaxCents },
      { field: CA_540_FIELDS.totalPayments, expectedCents: (_i, s) => ca540ExportAmounts(s).totalPaymentsCents },
    ],
    radios: STATE_RADIO_CHECKS.ca_540,
  }),
  ca_540nr: std({
    agi: CA_540NR_FIELDS.federalAgi,
    taxable: CA_540NR_FIELDS.caTaxableIncome,
    tax: CA_540NR_FIELDS.totalTax,
    withholding: CA_540NR_FIELDS.withholding,
    estimated: CA_540NR_FIELDS.estimatedPayments,
    totalPayments: CA_540NR_FIELDS.totalPayments,
    extra: [
      {
        field: CA_540NR_FIELDS.refund,
        expectedCents: (_i, s) => {
          const bal = ca540NrPdfBalance(s);
          return bal.useTaxCents > 0 ? bal.refundCents : s.refundCents;
        },
      },
      {
        field: CA_540NR_FIELDS.amountOwed,
        expectedCents: (_i, s) => {
          const bal = ca540NrPdfBalance(s);
          return bal.useTaxCents > 0 ? bal.amountOwedCents : s.amountOwedCents;
        },
      },
    ],
    radios: STATE_RADIO_CHECKS.ca_540nr,
  }),
  ny_it201: std({
    agi: NY_IT201_FIELDS.federalAgi,
    taxable: NY_IT201_FIELDS.taxableIncome,
    tax: NY_IT201_FIELDS.totalTax,
    withholding: NY_IT201_FIELDS.withholding,
    estimated: NY_IT201_FIELDS.estimatedPayments,
    refund: NY_IT201_FIELDS.refund,
    owed: NY_IT201_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.ny_it201,
  }),
  ny_it203: std({
    agi: NY_IT203_FIELDS.federalAgi,
    taxable: NY_IT203_FIELDS.taxableIncome,
    tax: NY_IT203_FIELDS.totalTax,
    withholding: NY_IT203_FIELDS.withholding,
    estimated: NY_IT203_FIELDS.estimatedPayments,
    refund: NY_IT203_FIELDS.refund,
    owed: NY_IT203_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.ny_it203,
  }),
  nj_1040: {
    digitBoxes: [
      {
        label: "grossIncome",
        boxes: NJ_1040_DIGIT_BOXES.grossIncome,
        expectedCents: (_i, s, r) => stateLineCents(s, "29") ?? r.federal.agiCents,
      },
      { label: "taxableIncome", boxes: NJ_1040_DIGIT_BOXES.taxableIncome, expectedCents: (_i, s) => s.taxableIncomeCents },
      {
        label: "totalTax",
        boxes: NJ_1040_DIGIT_BOXES.totalTax,
        expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]),
      },
      { label: "withholding", boxes: NJ_1040_DIGIT_BOXES.withholding, expectedCents: (_i, s) => s.withholdingCents },
      { label: "estimatedPayments", boxes: NJ_1040_DIGIT_BOXES.estimatedPayments, expectedCents: (_i, s) => s.estimatedPaymentsCents },
      {
        label: "totalPayments",
        boxes: NJ_1040_DIGIT_BOXES.totalPayments,
        expectedCents: (_i, s) => sumSafeCents([statePaymentsTotal(s), ptetCreditAppliedCentsOf(s)]),
      },
      { label: "balanceDue", boxes: NJ_1040_DIGIT_BOXES.balanceDue, expectedCents: (_i, s) => s.amountOwedCents },
      { label: "refund", boxes: NJ_1040_DIGIT_BOXES.refund, expectedCents: (_i, s) => s.refundCents },
    ],
    radios: STATE_RADIO_CHECKS.nj_1040,
    textFields: NJ_1040_PART_YEAR_TEXT_CHECKS,
  },
  nj_1040nr: {
    dollarCentPairs: [
      pair("totalTaxDue", NJ_1040NR_FIELDS.totalTaxDueDollars, NJ_1040NR_FIELDS.totalTaxDueCents, (_i, s) => s.totalTaxCents),
      pair("withholding", NJ_1040NR_FIELDS.withholdingDollars, NJ_1040NR_FIELDS.withholdingCents, (_i, s) => s.withholdingCents),
      pair("estimated", NJ_1040NR_FIELDS.estimatedDollars, NJ_1040NR_FIELDS.estimatedCents, (_i, s) => s.estimatedPaymentsCents),
      pair("totalPayments", NJ_1040NR_FIELDS.totalPaymentsDollars, NJ_1040NR_FIELDS.totalPaymentsCents, (_i, s) => statePaymentsTotal(s)),
      pair("balanceDue", NJ_1040NR_FIELDS.balanceDueDollars, NJ_1040NR_FIELDS.balanceDueCents, (_i, s) => s.amountOwedCents),
      pair("refund", NJ_1040NR_FIELDS.refundDollars, NJ_1040NR_FIELDS.refundCents, (_i, s) => s.refundCents),
    ],
    radios: STATE_RADIO_CHECKS.nj_1040nr,
  },
  va_760: std({
    agi: VA_760_FIELDS.federalAgi,
    withholding: VA_760_FIELDS.withholding,
    estimated: VA_760_FIELDS.estimatedPayments,
    refund: VA_760_FIELDS.refund,
    owed: VA_760_FIELDS.amountOwed,
    extra: [
      { field: VA_760_FIELDS.netTax, expectedCents: (_i, s) => stateLineCents(s, "18") ?? s.totalTaxCents },
      { field: VA_760_FIELDS.stateRefund, expectedCents: (_i, s) => stateLineCents(s, "6") },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.va_760,
  }),
  va_760py: std({
    agi: VA_760PY_FIELDS.federalAgi,
    taxable: VA_760PY_FIELDS.taxableIncome,
    extra: vaTaxAndCreditChecks(VA_760PY_FIELDS.totalTax, VA_760PY_FIELDS.totalPayments),
    withholding: VA_760PY_FIELDS.withholding,
    estimated: VA_760PY_FIELDS.estimatedPayments,
    refund: VA_760PY_FIELDS.refund,
    owed: VA_760PY_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.va_760py,
  }),
  va_763: std({
    agi: VA_763_FIELDS.federalAgi,
    taxable: VA_763_FIELDS.taxableIncome,
    extra: vaTaxAndCreditChecks(VA_763_FIELDS.tax, VA_763_FIELDS.totalPayments),
    withholding: VA_763_FIELDS.withholding,
    estimated: VA_763_FIELDS.estimatedPayments,
    refund: VA_763_FIELDS.refund,
    owed: VA_763_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.va_763,
  }),
  ma_form1: std({
    agi: MA_FORM1_FIELDS.federalAgi,
    taxable: MA_FORM1_FIELDS.taxableIncome,
    withholding: MA_FORM1_FIELDS.withholding,
    estimated: MA_FORM1_FIELDS.estimatedPayments,
    refund: MA_FORM1_FIELDS.refund,
    owed: MA_FORM1_FIELDS.taxDue,
    extra: prePtetPair(MA_FORM1_FIELDS.totalTaxLine37, MA_FORM1_FIELDS.totalPayments),
    radios: STATE_RADIO_CHECKS.ma_form1,
  }),
  ma_form1_nrpy: std({
    agi: MA_FORM1_NRPY_FIELDS.federalAgi,
    tax: MA_FORM1_NRPY_FIELDS.totalTaxLine41,
    withholding: MA_FORM1_NRPY_FIELDS.withholding,
    estimated: MA_FORM1_NRPY_FIELDS.estimatedPayments,
    totalPayments: MA_FORM1_NRPY_FIELDS.totalPayments,
    refund: MA_FORM1_NRPY_FIELDS.refund,
    owed: MA_FORM1_NRPY_FIELDS.taxDue,
    radios: STATE_RADIO_CHECKS.ma_form1_nrpy,
  }),
  il_1040: std({
    agi: IL_1040_FIELDS.federalAgi,
    taxable: IL_1040_FIELDS.netIncome,
    withholding: IL_1040_FIELDS.withholding,
    estimated: IL_1040_FIELDS.estimatedPayments,
    refund: IL_1040_FIELDS.refund,
    owed: IL_1040_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.il_1040,
  }),
  il_schedule_nr: {
    fields: [
      { field: IL_SCHEDULE_NR_FIELDS.ilNetIncome, expectedCents: (_i, s) => stateLineCents(s, "NR 51") ?? s.taxableIncomeCents },
      {
        field: IL_SCHEDULE_NR_FIELDS.ilTax,
        expectedCents: (_i, s) =>
          stateLineCents(s, "IL 13") ??
          sumSafeCents([s.totalTaxCents, otherStateCreditCentsOf(s), stateLineCents(s, "NR 18") ?? 0, -(stateLineCents(s, "21") ?? 0)]),
      },
    ],
  },
  pa_40: std({
    taxable: PA_40_FIELDS.totalTaxable,
    withholding: PA_40_FIELDS.withholding,
    estimated: PA_40_FIELDS.estimatedPayments,
    refund: PA_40_FIELDS.refund,
    owed: PA_40_FIELDS.totalDue,
    extra: [
      { field: PA_40_FIELDS.taxLiability, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, otherStateCreditCentsOf(s)]) },
      { field: PA_40_FIELDS.totalPayments, expectedCents: (_i, s) => sumSafeCents([statePaymentsTotal(s), otherStateCreditCentsOf(s)]) },
      { field: PA_40_FIELDS.residentCredit, expectedCents: (_i, s) => otherStateCreditCentsOf(s) },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.pa_40,
  }),
  oh_it1040: std({
    agi: OH_IT1040_FIELDS.federalAgi,
    withholding: OH_IT1040_FIELDS.withholding,
    estimated: OH_IT1040_FIELDS.estimatedPayments,
    refund: OH_IT1040_FIELDS.refund,
    owed: OH_IT1040_FIELDS.amountDue,
    extra: [...prePtetPair(OH_IT1040_FIELDS.totalTax, OH_IT1040_FIELDS.totalPayments), ...OH_IT1040_OSTC_FIELDS],
    checkboxes: STATE_CHECKBOX_CHECKS.oh_it1040,
  }),
  ga_500: std({
    agi: GA_500_FIELDS.federalAgi,
    taxable: GA_500_FIELDS.taxableIncome,
    tax: GA_500_FIELDS.balanceAfterCredits,
    withholding: GA_500_FIELDS.withholding,
    estimated: GA_500_FIELDS.estimatedPayments,
    refund: GA_500_FIELDS.overpayment,
    owed: GA_500_FIELDS.balanceDue,
  }),
  mi_1040: std({
    agi: MI_1040_FIELDS.federalAgi,
    withholding: MI_1040_FIELDS.withholding,
    estimated: MI_1040_FIELDS.estimatedPayments,
    refund: MI_1040_FIELDS.refund,
    owed: MI_1040_FIELDS.amountOwed,
  }),
  co_dr0104: std({
    withholdingWithLocal: CO_DR0104_FIELDS.withholding,
    estimated: CO_DR0104_FIELDS.estimatedPayments,
    refund: CO_DR0104_FIELDS.refund,
    owed: CO_DR0104_FIELDS.amountOwed,
    radios: STATE_RADIO_CHECKS.co_dr0104,
  }),
  az_140: std({
    taxable: AZ_140_FIELDS.taxableIncome,
    withholdingWithLocal: AZ_140_FIELDS.withholding,
    estimated: AZ_140_FIELDS.estimatedPayments,
    refund: AZ_140_FIELDS.refund,
    owed: AZ_140_FIELDS.amountOwed,
    radios: STATE_RADIO_CHECKS.az_140,
  }),
  md_502: std({
    taxable: MD_502_FIELDS.taxableIncome,
    withholdingWithLocal: MD_502_FIELDS.withholding,
    estimated: MD_502_FIELDS.estimatedPayments,
    refund: MD_502_FIELDS.refund,
    owed: MD_502_FIELDS.totalAmountDue,
    extra: MD_502_PART_YEAR_FIELDS,
    checkboxes: STATE_CHECKBOX_CHECKS.md_502,
    textFields: MD_502_PART_YEAR_TEXT_CHECKS,
  }),
  in_it40: std({
    taxable: IN_IT40_FIELDS.taxableIncome,
    refund: IN_IT40_FIELDS.refund,
    owed: IN_IT40_FIELDS.amountOwed,
    checkboxes: STATE_CHECKBOX_CHECKS.in_it40,
  }),
  wi_form1: std({
    taxable: WI_FORM1_FIELDS.taxableIncome,
    refund: WI_FORM1_FIELDS.refund,
    owed: WI_FORM1_FIELDS.amountOwed,
    extra: [
      { field: WI_FORM1_FIELDS.withholding, expectedCents: (i, s, r) => wiForm1AllocatedPaymentCents(i, s, r)[0] },
      { field: WI_FORM1_FIELDS.estimatedPayments, expectedCents: (i, s, r) => wiForm1AllocatedPaymentCents(i, s, r)[1] },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.wi_form1,
  }),
  mn_m1: std({
    withholdingWithLocal: MN_M1_FIELDS.withholding,
    estimated: MN_M1_FIELDS.estimatedPayments,
    refund: MN_M1_FIELDS.refund,
    owed: MN_M1_FIELDS.amountOwed,
    extra: MN_M1_RECONCILE_FIELDS,
  }),
  ut_tc40: std({
    withholdingWithLocal: UT_TC40_FIELDS.withholding,
    refund: UT_TC40_FIELDS.refund,
    owed: UT_TC40_FIELDS.totalDue,
    extra: UT_TC40_OSTC_FIELDS,
  }),
  ks_k40: std({
    withholdingWithLocal: KS_K40_FIELDS.withholding,
    estimated: KS_K40_FIELDS.estimatedPayments,
    refund: KS_K40_FIELDS.refund,
    owed: KS_K40_FIELDS.amountOwed,
    extra: [
      { field: KS_K40_FIELDS.totalTaxBalance, expectedCents: prePtetTax },
      {
        field: KS_K40_FIELDS.taxableIncome,
        expectedCents: (_i, s, _r, res) =>
          res && res.residency !== "full_year" ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents,
      },
      ...KS_K40_OSTC_FIELDS,
      ...KS_K40_PYNR_FIELDS,
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.ks_k40,
  }),
  la_it540: std({
    taxable: LA_IT540_FIELDS.taxableIncome,
    tax: LA_IT540_FIELDS.totalTax,
    withholding: LA_IT540_FIELDS.withholding,
    estimated: LA_IT540_FIELDS.estimatedPayments,
    refund: LA_IT540_FIELDS.refund,
    owed: LA_IT540_FIELDS.balanceDue,
  }),
  ky_740: std({
    taxable: KY_740_FIELDS.line11,
    withholding: KY_740_FIELDS.line31a,
    estimated: KY_740_FIELDS.line31b,
    refund: KY_740_FIELDS.line41,
    owed: KY_740_FIELDS.line36,
    extra: prePtetPair(KY_740_FIELDS.line30, KY_740_FIELDS.line32),
    checkboxes: STATE_CHECKBOX_CHECKS.ky_740,
  }),
  or_40: std({
    agi: OR_40_FIELDS.federalAgi,
    taxable: OR_40_FIELDS.taxableIncome,
    withholding: OR_40_FIELDS.withholding33,
    estimated: OR_40_FIELDS.estimated35,
    refund: OR_40_FIELDS.netRefund53,
    owed: OR_40_FIELDS.amountOwed46,
    extra: prePtetPair(OR_40_FIELDS.taxAfterCredits31, OR_40_FIELDS.totalPayments40),
    radios: STATE_RADIO_CHECKS.or_40,
  }),
  ar_ar1000f: std({
    taxable: AR_AR1000F_FIELDS.taxableIncome28,
    tax: AR_AR1000F_FIELDS.netTax38,
    withholding: AR_AR1000F_FIELDS.withholding39a,
    estimated: AR_AR1000F_FIELDS.estimated40,
    totalPayments: AR_AR1000F_FIELDS.totalPayments44,
    refund: AR_AR1000F_FIELDS.refund50,
    owed: AR_AR1000F_FIELDS.totalDue52c,
    extra: AR_AR1000F_OSTC_FIELDS,
    radios: STATE_RADIO_CHECKS.ar_ar1000f,
  }),
} as const satisfies Record<string, StateReconciliationDescriptor>;
