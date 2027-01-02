import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency } from "../../tax/core/schemas.js";
import { MD_505_FIELDS } from "./az-md-pynr-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS } from "./az-pynr-field-maps.js";
import { VT_IN111_FIELDS } from "./de-vt-field-maps.js";
import { ME_1040ME_FIELDS } from "./me-mo-field-maps.js";
import { ND_ND1_FIELDS } from "./nd-ri-field-maps.js";
import { AR_AR1000NR_FIELDS, MS_80205_FIELDS } from "./pynr-ar-ms-field-maps.js";
import { ME_1040ME_NR_FIELDS, ND_1NR_FIELDS, VT_IN113_FIELDS } from "./pynr-me-vt-nd-field-maps.js";
import { mePyNrLines, meScheduleNrLines, vtPyNrLines } from "./pynr-mountain-east-lines.js";
import { RI_1040NR_FIELDS, riAllocatedAmounts } from "./pynr-ri-field-map.js";
import {
  apportionmentRatioOf,
  formatRatio4,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  stateLineCents,
} from "./state-field-map-kit.js";
import type { StateFieldReconcileCheck, StateReconciliationDescriptor } from "./state-pdf-plan.js";
import { prePtetPairChecks, prePtetPaymentsExpected, prePtetTaxCents, prePtetTaxExpected } from "./state-ptet-export.js";
import { std } from "./state-reconcile-ostc.js";
import { STATE_CHECKBOX_CHECKS, STATE_RADIO_CHECKS } from "./state-reconcile-selections.js";

const isPyOrNr = (res?: StateResidency): boolean => res !== undefined && res.residency !== "full_year";

const riCentsField = (dollarsField: string): string => {
  const index = dollarsField.lastIndexOf("[0]");
  return `${dollarsField.slice(0, index)}-00[0]`;
};

export const VT_IN111_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: VT_IN111_FIELDS.standardDeduction,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? vtPyNrLines(i, s, r).standardDeduction : undefined),
  },
  {
    field: VT_IN111_FIELDS.personalExemptionAmount,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? vtPyNrLines(i, s, r).personalExemptionAmount : undefined),
  },
  {
    field: VT_IN111_FIELDS.totalExemptionsDeduction,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? vtPyNrLines(i, s, r).totalExemptionsDeduction : undefined),
  },
  {
    field: VT_IN111_FIELDS.taxableIncome,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents),
  },
];

export const ND_ND1_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: ND_ND1_FIELDS.ndTaxableIncome,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents),
  },
];

export const ME_1040ME_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: ME_1040ME_FIELDS.federalAgi,
    expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).federalAgi : r.federal.agiCents),
  },
  { field: ME_1040ME_FIELDS.additions, expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).additions : undefined) },
  { field: ME_1040ME_FIELDS.subtractions, expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).subtractions : undefined) },
  {
    field: ME_1040ME_FIELDS.maineAgi,
    expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).maineAgi : stateLineCents(s, "1")),
  },
  { field: ME_1040ME_FIELDS.deduction, expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).deduction : undefined) },
  { field: ME_1040ME_FIELDS.exemption, expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).exemption : undefined) },
  {
    field: ME_1040ME_FIELDS.taxableIncome,
    expectedCents: (_i, s, r, res) => (isPyOrNr(res) ? mePyNrLines(s, r).taxableIncome : s.taxableIncomeCents),
  },
  { field: ME_1040ME_FIELDS.totalTax, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? s.totalTaxCents : undefined), whenPresent: true },
];

export const STATE_RECONCILE_DESCRIPTORS_D = {
  md_505: {
    fields: [
      { field: MD_505_FIELDS.taxableIncome31, expectedCents: (_i, s) => s.taxableIncomeCents },
      { field: MD_505_FIELDS.povertyCredit33, expectedCents: (_i, s) => stateLineCents(s, "33") },
      { field: MD_505_FIELDS.totalTaxContributions43, expectedCents: prePtetTaxExpected },
    ],
    dollarCentPairs: [
      {
        label: "withholding",
        dollarsField: MD_505_FIELDS.withholdingDollars44,
        centsField: MD_505_FIELDS.withholdingCents44,
        expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
      },
      {
        label: "estimated",
        dollarsField: MD_505_FIELDS.estimatedDollars46,
        centsField: MD_505_FIELDS.estimatedCents46,
        expectedCents: (_i, s) => s.estimatedPaymentsCents,
      },
      {
        label: "totalPayments",
        dollarsField: MD_505_FIELDS.totalPaymentsDollars49,
        centsField: MD_505_FIELDS.totalPaymentsCents49,
        expectedCents: prePtetPaymentsExpected,
      },
      {
        label: "refund",
        dollarsField: MD_505_FIELDS.refundDollars53,
        centsField: MD_505_FIELDS.refundCents53,
        expectedCents: (_i, s) => s.refundCents,
      },
      {
        label: "totalDue",
        dollarsField: MD_505_FIELDS.totalDueDollars55,
        centsField: MD_505_FIELDS.totalDueCents55,
        expectedCents: (_i, s) => s.amountOwedCents,
      },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.md_505,
  },
  az_140py: std({
    tax: AZ_140PY_FIELDS.balanceOfTax62,
    withholdingWithLocal: AZ_140PY_FIELDS.withholding63,
    estimated: AZ_140PY_FIELDS.estimatedPayments64a,
    totalPayments: AZ_140PY_FIELDS.totalPayments68,
    refund: AZ_140PY_FIELDS.refund88,
    owed: AZ_140PY_FIELDS.amountOwed89,
    extra: [
      {
        field: AZ_140PY_FIELDS.dependentCredit59,
        expectedCents: (_i, s) => sumSafeCents([stateLineCents(s, "59") ?? stateLineCents(s, "49") ?? 0, ptetCreditAppliedCentsOf(s)]),
      },
    ],
    radios: STATE_RADIO_CHECKS.az_140py,
  }),
  az_140nr: std({
    tax: AZ_140NR_FIELDS.balanceOfTax61,
    withholdingWithLocal: AZ_140NR_FIELDS.withholding62,
    estimated: AZ_140NR_FIELDS.estimatedPayments63a,
    totalPayments: AZ_140NR_FIELDS.totalPayments66,
    refund: AZ_140NR_FIELDS.refund86,
    owed: AZ_140NR_FIELDS.amountOwed87,
    extra: [
      {
        field: AZ_140NR_FIELDS.dependentCredit59,
        expectedCents: (_i, s) => sumSafeCents([stateLineCents(s, "59") ?? stateLineCents(s, "49") ?? 0, ptetCreditAppliedCentsOf(s)]),
      },
    ],
    radios: STATE_RADIO_CHECKS.az_140nr,
  }),
  ar_ar1000nr: std({
    agi: AR_AR1000NR_FIELDS.agi25ColA,
    tax: AR_AR1000NR_FIELDS.apportionedTax38D,
    withholdingWithLocal: AR_AR1000NR_FIELDS.withholding39a,
    estimated: AR_AR1000NR_FIELDS.estimated40,
    refund: AR_AR1000NR_FIELDS.refund50,
    owed: AR_AR1000NR_FIELDS.totalDue52c,
    extra: [{ field: AR_AR1000NR_FIELDS.taxableIncome28ColA, expectedCents: (_i, s) => stateLineCents(s, "Base") ?? s.taxableIncomeCents }],
    radios: [
      { field: "ARNR-21", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "Part" : "Non") },
      {
        field: "ARNR-34",
        expected: (i) =>
          i.filingStatus === "mfj" && i.qualifyingSurvivingSpouse === true
            ? "6"
            : i.filingStatus === "mfj"
              ? "2"
              : i.filingStatus === "hoh"
                ? "3"
                : i.filingStatus === "mfs"
                  ? "5"
                  : "1",
      },
      { field: "ARNR-2-59", expected: (_i, s) => (s.deductionUsed === "itemized" ? "Choice3" : "Choice2") },
    ],
  }),
  me_1040me_nr: {
    fields: [
      { field: ME_1040ME_NR_FIELDS.federalIncome1a, expectedCents: (_i, s, r, res) => meScheduleNrLines(s, r, res).federalIncome },
      { field: ME_1040ME_NR_FIELDS.maineIncome1b, expectedCents: (_i, s, r, res) => meScheduleNrLines(s, r, res).maineIncome },
      { field: ME_1040ME_NR_FIELDS.nonMaineIncome1c, expectedCents: (_i, s, r, res) => meScheduleNrLines(s, r, res).nonMaineIncome },
      { field: ME_1040ME_NR_FIELDS.nonMaineFedAgi4, expectedCents: (_i, s, r, res) => meScheduleNrLines(s, r, res).nonMaineIncome },
      {
        field: ME_1040ME_NR_FIELDS.nonMaineModsTotal5c,
        expectedCents: (_i, s, r, res) => meScheduleNrLines(s, r, res).nonMaineModifications,
      },
      { field: ME_1040ME_NR_FIELDS.nonMaineAgi6, expectedCents: (_i, s, r, res) => meScheduleNrLines(s, r, res).nonMaineAgi },
      { field: ME_1040ME_NR_FIELDS.maineIncomeTax8, expectedCents: (_i, s) => stateLineCents(s, "Full") ?? s.totalTaxCents },
      {
        field: ME_1040ME_NR_FIELDS.nonresidentCredit9,
        expectedCents: (_i, s) => Math.max(0, sumSafeCents([stateLineCents(s, "Full") ?? s.totalTaxCents, -s.totalTaxCents])),
      },
    ],
    textFields: [
      {
        field: ME_1040ME_NR_FIELDS.incomeRatio2,
        expected: (_i, s, r, res) => {
          const { federalIncome, nonMaineIncome } = meScheduleNrLines(s, r, res);
          return formatRatio4(federalIncome > 0 ? nonMaineIncome / federalIncome : 0);
        },
      },
      {
        field: ME_1040ME_NR_FIELDS.maineAgiRatio7,
        expected: (_i, s, _r, res) => formatRatio4(Math.max(0, Math.min(1, 1 - apportionmentRatioOf(s, res)))),
      },
    ],
  },
  vt_in113: {
    fields: [
      { field: VT_IN113_FIELDS.agi27, expectedCents: (_i, _s, r) => r.federal.agiCents },
      { field: VT_IN113_FIELDS.agiPart2Line30, expectedCents: (_i, _s, r) => r.federal.agiCents },
    ],
  },
  nd_1nr: {
    fields: [
      { field: ND_1NR_FIELDS.agiFed16a, expectedCents: (_i, _s, r) => r.federal.agiCents },
      { field: ND_1NR_FIELDS.ndTaxableIncome21a, expectedCents: (_i, s) => stateLineCents(s, "Base") ?? s.taxableIncomeCents },
      { field: ND_1NR_FIELDS.fullYearTax22, expectedCents: (_i, s) => stateLineCents(s, "Full") ?? s.totalTaxCents },
      { field: ND_1NR_FIELDS.ndSourceTax23, expectedCents: (_i, s) => s.totalTaxCents },
    ],
    checkboxes: [
      { field: ND_1NR_FIELDS.nonresidentPrimaryCheckbox, expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
      { field: ND_1NR_FIELDS.partYearPrimaryCheckbox, expected: (_i, _s, _r, res) => res?.residency === "part_year" },
    ],
  },
  ms_80205: std({
    withholdingWithLocal: MS_80205_FIELDS.withholding26,
    estimated: MS_80205_FIELDS.estimatedPayments27,
    refund: MS_80205_FIELDS.refund35,
    owed: MS_80205_FIELDS.totalDue38,
    extra: [
      { field: MS_80205_FIELDS.taxableTaxpayer19A, expectedCents: (_i, s) => stateLineCents(s, "Taxable A") ?? s.taxableIncomeCents },
      { field: MS_80205_FIELDS.taxableSpouse19B, expectedCents: (_i, s) => stateLineCents(s, "Taxable B") ?? 0 },
      { field: MS_80205_FIELDS.incomeTaxDue20, expectedCents: (_i, s) => sumSafeCents([prePtetTaxCents(s), otherStateCreditCentsOf(s)]) },
      { field: MS_80205_FIELDS.otherCredits21, expectedCents: (_i, s) => otherStateCreditCentsOf(s) },
      { field: MS_80205_FIELDS.netIncomeTax22, expectedCents: prePtetTaxExpected },
      ...prePtetPairChecks(MS_80205_FIELDS.totalTaxDue25, MS_80205_FIELDS.totalPayments30),
    ],
    checkboxes: [
      { field: MS_80205_FIELDS.nonresidentCheckbox, expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
      { field: MS_80205_FIELDS.partYearCheckbox, expected: (_i, _s, _r, res) => res?.residency === "part_year" },
    ],
  }),
  ri_1040nr: {
    dollarCentPairs: [
      {
        label: "taxableIncome",
        dollarsField: RI_1040NR_FIELDS.taxableIncome,
        centsField: riCentsField(RI_1040NR_FIELDS.taxableIncome),
        expectedCents: (_i, s) => stateLineCents(s, "Base") ?? s.taxableIncomeCents,
        rounding: "cents",
      },
      {
        label: "allocatedTax11",
        dollarsField: RI_1040NR_FIELDS.allocatedTax11,
        centsField: riCentsField(RI_1040NR_FIELDS.allocatedTax11),
        expectedCents: (i, s, r, res) => riAllocatedAmounts(s, r, res, i.taxYear).allocatedTax,
        rounding: "cents",
      },
      {
        label: "totalTax16a",
        dollarsField: RI_1040NR_FIELDS.totalTax16a,
        centsField: riCentsField(RI_1040NR_FIELDS.totalTax16a),
        expectedCents: (i, s, r, res) => riAllocatedAmounts(s, r, res, i.taxYear).allocatedTax,
        rounding: "cents",
      },
      {
        label: "totalTax16b",
        dollarsField: RI_1040NR_FIELDS.totalTax16b,
        centsField: riCentsField(RI_1040NR_FIELDS.totalTax16b),
        expectedCents: (i, s, r, res) => riAllocatedAmounts(s, r, res, i.taxYear).allocatedTax,
        rounding: "cents",
      },
      {
        label: "withholding17a",
        dollarsField: RI_1040NR_FIELDS.withholding17a,
        centsField: riCentsField(RI_1040NR_FIELDS.withholding17a),
        expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
        rounding: "cents",
      },
      {
        label: "estimatedPayments17b",
        dollarsField: RI_1040NR_FIELDS.estimatedPayments17b,
        centsField: riCentsField(RI_1040NR_FIELDS.estimatedPayments17b),
        expectedCents: (_i, s) => s.estimatedPaymentsCents,
        rounding: "cents",
      },
      {
        label: "otherPayments17e",
        dollarsField: RI_1040NR_FIELDS.otherPayments17e,
        centsField: riCentsField(RI_1040NR_FIELDS.otherPayments17e),
        expectedCents: (_i, s) => ptetCreditTotalCentsOf(s),
        rounding: "cents",
      },
      {
        label: "totalPayments17f",
        dollarsField: RI_1040NR_FIELDS.totalPayments17f,
        centsField: riCentsField(RI_1040NR_FIELDS.totalPayments17f),
        expectedCents: (i, s, r, res) => {
          const { applied, ptet } = riAllocatedAmounts(s, r, res, i.taxYear);
          return sumSafeCents([ptet.totalPaymentsCents, applied]);
        },
        rounding: "cents",
      },
      {
        label: "refund20",
        dollarsField: RI_1040NR_FIELDS.refund20,
        centsField: riCentsField(RI_1040NR_FIELDS.refund20),
        expectedCents: (_i, s) => s.refundCents,
        rounding: "cents",
      },
      {
        label: "totalAmountDue18c",
        dollarsField: RI_1040NR_FIELDS.totalAmountDue18c,
        centsField: riCentsField(RI_1040NR_FIELDS.totalAmountDue18c),
        expectedCents: (_i, s) => s.amountOwedCents,
        rounding: "cents",
      },
    ],
    checkboxes: [
      { field: RI_1040NR_FIELDS.nonresidentCheckbox, expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
      { field: RI_1040NR_FIELDS.partYearCheckbox, expected: (_i, _s, _r, res) => res?.residency === "part_year" },
    ],
  },
} as const satisfies Record<string, StateReconciliationDescriptor>;
