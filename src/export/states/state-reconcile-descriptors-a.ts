import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { IL_1040_FIELDS } from "./il-pa-oh-ga-mi-field-maps.js";
import { NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS } from "./nc-field-maps.js";
import { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
import { NY_IT201_FIELDS, NY_IT203_FIELDS } from "./ny-field-maps.js";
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
import { prePtetPairChecks, prePtetPaymentsExpected, prePtetTaxExpected } from "./state-ptet-export.js";
import { IL_SCHEDULE_NR_FIELDS, MA_FORM1_NRPY_FIELDS, NJ_1040NR_FIELDS } from "./state-pynr-field-maps.js";
import { STATE_RECONCILE_DESCRIPTORS_A2 } from "./state-reconcile-descriptors-a2.js";
import { NJ_1040_PART_YEAR_TEXT_CHECKS, std, vaTaxAndCreditChecks } from "./state-reconcile-ostc.js";
import { STATE_CHECKBOX_CHECKS, STATE_RADIO_CHECKS } from "./state-reconcile-selections.js";
import { VA_760_RECONCILE_FIELDS, VA_760_RECONCILE_TEXT } from "./va-760-reconcile.js";
import { VA_760PY_FIELDS, VA_763_FIELDS } from "./va-pynr-field-maps.js";

export { std };

const pair = (label: string, dollarsField: string, centsField: string, expectedCents: StateFieldReconcileCheck["expectedCents"]) => ({
  label,
  dollarsField,
  centsField,
  expectedCents,
});

const ncAllIncomeCents = (s: StateReturnResult, r: TaxCalculationResult): number =>
  Math.max(0, sumSafeCents([r.federal.totalIncomeCents, stateLineCents(s, "7") ?? 0, -(stateLineCents(s, "9") ?? 0)]));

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
      { field: NC_SCHEDULE_PN_FIELDS.line23AllIncome, expectedCents: (_i, s, r) => ncAllIncomeCents(s, r) },
      {
        field: NC_SCHEDULE_PN_FIELDS.line22NcIncome,
        expectedCents: (_i, s, r, residency) =>
          residency?.stateSourceIncomeCents ?? Math.round(ncAllIncomeCents(s, r) * apportionmentRatioOf(s, residency)),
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
      pair("totalTaxDue", NJ_1040NR_FIELDS.totalTaxDueDollars, NJ_1040NR_FIELDS.totalTaxDueCents, prePtetTaxExpected),
      pair("withholding", NJ_1040NR_FIELDS.withholdingDollars, NJ_1040NR_FIELDS.withholdingCents, (_i, s) => s.withholdingCents),
      pair("estimated", NJ_1040NR_FIELDS.estimatedDollars, NJ_1040NR_FIELDS.estimatedCents, (_i, s) => s.estimatedPaymentsCents),
      pair("totalPayments", NJ_1040NR_FIELDS.totalPaymentsDollars, NJ_1040NR_FIELDS.totalPaymentsCents, prePtetPaymentsExpected),
      pair("balanceDue", NJ_1040NR_FIELDS.balanceDueDollars, NJ_1040NR_FIELDS.balanceDueCents, (_i, s) => s.amountOwedCents),
      pair("refund", NJ_1040NR_FIELDS.refundDollars, NJ_1040NR_FIELDS.refundCents, (_i, s) => s.refundCents),
    ],
    radios: STATE_RADIO_CHECKS.nj_1040nr,
  },
  va_760: std({
    agi: VA_760_FIELDS.federalAgi,
    estimated: VA_760_FIELDS.estimatedPayments,
    refund: VA_760_FIELDS.refund,
    owed: VA_760_FIELDS.amountOwed,
    extra: VA_760_RECONCILE_FIELDS,
    checkboxes: STATE_CHECKBOX_CHECKS.va_760,
    textFields: VA_760_RECONCILE_TEXT,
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
    extra: prePtetPairChecks(MA_FORM1_FIELDS.totalTaxLine37, MA_FORM1_FIELDS.totalPayments),
    radios: STATE_RADIO_CHECKS.ma_form1,
  }),
  ma_form1_nrpy: std({
    agi: MA_FORM1_NRPY_FIELDS.federalAgi,
    withholding: MA_FORM1_NRPY_FIELDS.withholding,
    estimated: MA_FORM1_NRPY_FIELDS.estimatedPayments,
    refund: MA_FORM1_NRPY_FIELDS.refund,
    owed: MA_FORM1_NRPY_FIELDS.taxDue,
    extra: prePtetPairChecks(MA_FORM1_NRPY_FIELDS.totalTaxLine41, MA_FORM1_NRPY_FIELDS.totalPayments),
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
  ...STATE_RECONCILE_DESCRIPTORS_A2,
} as const satisfies Record<string, StateReconciliationDescriptor>;
