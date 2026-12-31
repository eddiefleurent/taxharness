import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency } from "../../tax/core/schemas.js";
import { AL_FORM40_FIELDS } from "./al-hi-field-maps.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { MO_MO1040_FIELDS } from "./mo-field-map.js";
import { MT_FORM2_FIELDS } from "./mt-form2-field-map.js";
import { NE_1040N_FIELDS } from "./ne-ky-in-field-maps.js";
import { AL_40NR_FIELDS, LA_IT540B_FIELDS, OK_511NR_FIELDS } from "./pynr-al-la-ok-field-maps.js";
import { DE_200_02_FIELDS, de20002WorldwideTaxableCents } from "./pynr-de-field-map.js";
import { HI_N15_FIELDS, ID_43_FIELDS } from "./pynr-hi-id-field-maps.js";
import { IA_126_FIELDS, KS_S_PARTB_FIELDS, MO_NRI_FIELDS } from "./pynr-ia-ks-mo-field-maps.js";
import {
  alPyNrDeductionLines,
  iaPyNrLines,
  ksPyNrDeductionLines,
  laIt540bSourceAndDeduction,
  moPyNrIntermediateLines,
  ok511NrDeductionLines,
  pynrAllSourcesIncomeCents,
} from "./pynr-midwest-south-lines.js";
import { mtPyNrLines, nePyNrLines } from "./pynr-mountain-east-lines.js";
import { MT_FORM2_SCH2_FIELDS, NE_1040N_SCH3_FIELDS } from "./pynr-mt-ne-field-maps.js";
import {
  isoDateToMmDdYyyy,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  stateLineCents,
} from "./state-field-map-kit.js";
import type {
  StateCheckboxReconcileCheck,
  StateDollarCentPairCheck,
  StateFieldReconcileCheck,
  StateReconciliationDescriptor,
  StateTextReconcileCheck,
} from "./state-pdf-plan.js";
import { prePtetPairChecks, prePtetTaxCents, prePtetTaxExpected } from "./state-ptet-export.js";
import { std } from "./state-reconcile-ostc.js";
import { STATE_CHECKBOX_CHECKS } from "./state-reconcile-selections.js";
import { IA_1040_FIELDS } from "./ut-ia-ks-field-maps.js";

const isPyOrNr = (res?: StateResidency): boolean => res !== undefined && res.residency !== "full_year";

const iaPair = (
  label: string,
  dollarsField: string,
  expectedCents: StateDollarCentPairCheck["expectedCents"],
): StateDollarCentPairCheck => ({ label, dollarsField, centsField: `${dollarsField} (cents)`, expectedCents });

export const IA_1040_PYNR_PAIRS: readonly StateDollarCentPairCheck[] = [
  iaPair("iaModifications", IA_1040_FIELDS.iaModifications, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).iaModifications : sumSafeCents([s.taxableIncomeCents, -r.federal.taxableIncomeCents]),
  ),
  iaPair("iaTaxPyNr", IA_1040_FIELDS.iaTax, (i, s, r, res) => (isPyOrNr(res) ? iaPyNrLines(i, s, r).grossIaTax : undefined)),
  iaPair("exemptionCredit", IA_1040_FIELDS.exemptionCredit, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).exemptionTotal : undefined,
  ),
  iaPair("totalCredits", IA_1040_FIELDS.totalCredits, (i, s, r, res) => (isPyOrNr(res) ? iaPyNrLines(i, s, r).exemptionTotal : undefined)),
  iaPair("balanceAfterCredits", IA_1040_FIELDS.balanceAfterCredits, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).fullTax : undefined,
  ),
  iaPair("partYearCredit", IA_1040_FIELDS.partYearCredit, (i, s, r, res) => (isPyOrNr(res) ? iaPyNrLines(i, s, r).pyCredit : undefined)),
  iaPair("balanceAfterPartYear", IA_1040_FIELDS.balanceAfterPartYear, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).balanceAfterPartYear : undefined,
  ),
  iaPair("balanceAfterOtherState", IA_1040_FIELDS.balanceAfterOtherState, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).balanceAfterOtherState : undefined,
  ),
  iaPair("balanceAfterOtherNonrefundable", IA_1040_FIELDS.balanceAfterOtherNonrefundable, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).balanceAfterOtherState : undefined,
  ),
  iaPair("totalStateLocal", IA_1040_FIELDS.totalStateLocal, (i, s, r, res) =>
    isPyOrNr(res) ? iaPyNrLines(i, s, r).totalStateLocal : undefined,
  ),
  iaPair("cdccCredit", IA_1040_FIELDS.cdccCredit, (i, s, r, res) => (isPyOrNr(res) ? iaPyNrLines(i, s, r).cdcc : undefined)),
  iaPair("eitc", IA_1040_FIELDS.eitc, (i, s, r, res) => (isPyOrNr(res) ? iaPyNrLines(i, s, r).eitc : undefined)),
  iaPair("totalPayments", IA_1040_FIELDS.totalPayments, (i, s, r, res) => (isPyOrNr(res) ? iaPyNrLines(i, s, r).totalPayments : undefined)),
];

export const MO_1040_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: MO_MO1040_FIELDS.pensionSsExemption,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? moPyNrIntermediateLines(i, s, r).pensionSsExemption : undefined),
  },
  {
    field: MO_MO1040_FIELDS.totalDeductions,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? moPyNrIntermediateLines(i, s, r).totalDeductions : undefined),
  },
  {
    field: MO_MO1040_FIELDS.subtotal,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? moPyNrIntermediateLines(i, s, r).subtotal : undefined),
  },
  {
    field: MO_MO1040_FIELDS.allocatedY,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? moPyNrIntermediateLines(i, s, r).subtotal : undefined),
  },
  {
    field: MO_MO1040_FIELDS.totalTax,
    expectedCents: (_i, s, _r, res) =>
      isPyOrNr(res) ? sumSafeCents([prePtetTaxCents(s), stateLineCents(s, "PostCredit") ?? 0]) : undefined,
  },
  {
    field: MO_MO1040_FIELDS.workingFamilyCredit,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? (stateLineCents(s, "PostCredit") ?? 0) : undefined),
  },
  { field: MO_MO1040_FIELDS.miscCredits, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? ptetCreditAppliedCentsOf(s) : undefined) },
];

export const KS_K40_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: KS_K40_FIELDS.deduction,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? ksPyNrDeductionLines(i, s, r).deduction : (stateLineCents(s, "3") ?? 0)),
  },
  {
    field: KS_K40_FIELDS.exemptionAllowance,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? ksPyNrDeductionLines(i, s, r).exemption : (stateLineCents(s, "4") ?? 0)),
  },
  {
    field: KS_K40_FIELDS.totalDeductions,
    expectedCents: (i, s, r, res) =>
      isPyOrNr(res)
        ? ksPyNrDeductionLines(i, s, r).totalDeductions
        : sumSafeCents([stateLineCents(s, "3") ?? 0, stateLineCents(s, "4") ?? 0]),
  },
];

export const AL_40_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: AL_FORM40_FIELDS.alAgi,
    expectedCents: (i, s, r, res) =>
      res?.residency === "part_year" ? alPyNrDeductionLines(i, s, r, res, true).alIncome : stateLineCents(s, "10"),
  },
  {
    field: AL_FORM40_FIELDS.deduction,
    expectedCents: (i, s, r, res) =>
      res?.residency === "part_year" ? alPyNrDeductionLines(i, s, r, res, true).deduction : stateLineCents(s, "3"),
  },
  {
    field: AL_FORM40_FIELDS.fedTaxDeduction,
    expectedCents: (i, s, r, res) =>
      res?.residency === "part_year" ? alPyNrDeductionLines(i, s, r, res, true).fedTaxDeduction : stateLineCents(s, "5"),
  },
  {
    field: AL_FORM40_FIELDS.personalExemption,
    expectedCents: (i, s, r, res) =>
      res?.residency === "part_year" ? alPyNrDeductionLines(i, s, r, res, true).personalExemption : undefined,
  },
  {
    field: AL_FORM40_FIELDS.dependentExemption,
    expectedCents: (i, s, r, res) =>
      res?.residency === "part_year" ? alPyNrDeductionLines(i, s, r, res, true).dependentExemption : undefined,
  },
  {
    field: AL_FORM40_FIELDS.totalDeductions,
    expectedCents: (i, s, r, res) =>
      res?.residency === "part_year" ? alPyNrDeductionLines(i, s, r, res, true).totalDeductions : undefined,
  },
];

export const AL_40_PYNR_TEXT_CHECKS: readonly StateTextReconcileCheck[] = [
  { field: "PRTYRBEGDATE", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? isoDateToMmDdYyyy(res.startDate) : undefined) },
  { field: "PRTYRENDDTE", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? isoDateToMmDdYyyy(res.endDate) : undefined) },
];

export const NE_1040N_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  { field: NE_1040N_FIELDS.deduction, expectedCents: (i, s, r, res) => (isPyOrNr(res) ? nePyNrLines(i, s, r).deduction : undefined) },
  {
    field: NE_1040N_FIELDS.incomeBeforeAdjustments,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? nePyNrLines(i, s, r).incomeBeforeAdjustments : undefined),
  },
  {
    field: NE_1040N_FIELDS.adjustmentsDecreasing,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? nePyNrLines(i, s, r).decreasing : undefined),
  },
  {
    field: NE_1040N_FIELDS.taxableIncome,
    expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? (stateLineCents(s, "Base") ?? s.taxableIncomeCents) : s.taxableIncomeCents),
  },
];

export const MT_FORM2_PYNR_FIELDS: readonly StateFieldReconcileCheck[] = [
  {
    field: MT_FORM2_FIELDS.deductionPlusQbi,
    expectedCents: (i, s, r, res) => (isPyOrNr(res) ? mtPyNrLines(i, s, r).deductionPlusQbi : undefined),
  },
  { field: MT_FORM2_FIELDS.startingBase, expectedCents: (i, s, r, res) => (isPyOrNr(res) ? mtPyNrLines(i, s, r).startingBase : undefined) },
  { field: MT_FORM2_FIELDS.p2LtcgLowerTax, expectedCents: (i, s, r, res) => (isPyOrNr(res) ? mtPyNrLines(i, s, r).lowerTax : undefined) },
  { field: MT_FORM2_FIELDS.p2LtcgUpperTax, expectedCents: (i, s, r, res) => (isPyOrNr(res) ? mtPyNrLines(i, s, r).upperTax : undefined) },
  { field: MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? prePtetTaxCents(s) : undefined) },
  { field: MT_FORM2_FIELDS.taxAfterCredits, expectedCents: (_i, s, _r, res) => (isPyOrNr(res) ? prePtetTaxCents(s) : undefined) },
];

export const MT_FORM2_PYNR_CHECKBOXES: readonly StateCheckboxReconcileCheck[] = [
  {
    field: MT_FORM2_SCH2_FIELDS.residencyStatusCheckbox,
    expected: (_i, _s, _r, res) => (isPyOrNr(res) ? (res?.residency === "part_year" ? "Part-year#20Resident" : "Nonresident") : undefined),
  },
];

export const STATE_RECONCILE_DESCRIPTORS_C = {
  mo_nri: {
    fields: [
      { field: MO_NRI_FIELDS.totalAgiY, expectedCents: (_i, s, r) => pynrAllSourcesIncomeCents(s, r) },
      {
        field: MO_NRI_FIELDS.moIncomeY,
        expectedCents: (_i, s, r, res) =>
          stateLineCents(s, "Ratio") ?? res?.stateSourceIncomeCents ?? Math.round(r.federal.agiCents * (res?.apportionmentRatio ?? 0)),
      },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.mo_nri,
  },
  al_40nr: std({
    taxable: AL_40NR_FIELDS.taxableIncome18,
    withholdingWithLocal: AL_40NR_FIELDS.withholding21,
    estimated: AL_40NR_FIELDS.estimated22,
    refund: AL_40NR_FIELDS.refund33,
    owed: AL_40NR_FIELDS.amountOwed29,
    extra: [
      ...prePtetPairChecks(AL_40NR_FIELDS.netTaxDue20, AL_40NR_FIELDS.adjustedTotalPayments28),
      { field: AL_40NR_FIELDS.alAgi12c, expectedCents: (i, s, r, res) => alPyNrDeductionLines(i, s, r, res, false).alIncome },
      { field: AL_40NR_FIELDS.deduction13, expectedCents: (i, s, r, res) => alPyNrDeductionLines(i, s, r, res, false).deduction },
      {
        field: AL_40NR_FIELDS.fedTaxDeduction14,
        expectedCents: (i, s, r, res) => alPyNrDeductionLines(i, s, r, res, false).fedTaxDeduction,
      },
      {
        field: AL_40NR_FIELDS.personalExemption15,
        expectedCents: (i, s, r, res) => alPyNrDeductionLines(i, s, r, res, false).personalExemption,
      },
      {
        field: AL_40NR_FIELDS.dependentExemption16,
        expectedCents: (i, s, r, res) => alPyNrDeductionLines(i, s, r, res, false).dependentExemption,
      },
      {
        field: AL_40NR_FIELDS.totalDeductions17,
        expectedCents: (i, s, r, res) => alPyNrDeductionLines(i, s, r, res, false).totalDeductions,
      },
    ],
  }),
  la_it540b: {
    ...std({
      agi: LA_IT540B_FIELDS.federalAgi,
      taxable: LA_IT540B_FIELDS.taxableIncome,
      tax: LA_IT540B_FIELDS.totalTax,
      withholdingWithLocal: LA_IT540B_FIELDS.withholding,
      estimated: LA_IT540B_FIELDS.estimatedPayments,
      refund: LA_IT540B_FIELDS.refund,
      owed: LA_IT540B_FIELDS.balanceDue,
      extra: [
        { field: LA_IT540B_FIELDS.laAgi, expectedCents: (_i, s, r, res) => laIt540bSourceAndDeduction(s, r, res).laSource },
        {
          field: LA_IT540B_FIELDS.standardDeduction,
          expectedCents: (_i, s, r, res) => laIt540bSourceAndDeduction(s, r, res).standardDeduction,
        },
        { field: LA_IT540B_FIELDS.excessItemized, expectedCents: (_i, s, r, res) => laIt540bSourceAndDeduction(s, r, res).excessItemized },
        {
          field: LA_IT540B_FIELDS.allowableDeductions,
          expectedCents: (_i, s, r, res) => laIt540bSourceAndDeduction(s, r, res).allowableDeductions,
        },
      ],
      checkboxes: STATE_CHECKBOX_CHECKS.la_it540b,
    }),
    arithmetic: [
      {
        label: "la_it540b_net_income",
        add: [LA_IT540B_FIELDS.laAgi],
        subtract: [LA_IT540B_FIELDS.standardDeduction, LA_IT540B_FIELDS.allowableDeductions],
        equals: LA_IT540B_FIELDS.taxableIncome,
        clampMinZero: true,
        toleranceCents: 100,
      },
    ],
  },
  ok_511nr: std({
    agi: OK_511NR_FIELDS.federalAgiB1,
    tax: OK_511NR_FIELDS.balance23,
    withholdingWithLocal: OK_511NR_FIELDS.withholding24,
    estimated: OK_511NR_FIELDS.estimated25,
    refund: OK_511NR_FIELDS.refund38,
    owed: OK_511NR_FIELDS.totalDue43,
    extra: [
      { field: OK_511NR_FIELDS.line8, expectedCents: () => 0 },
      { field: OK_511NR_FIELDS.line9, expectedCents: (i, s, r) => ok511NrDeductionLines(i, s, r).okAgi },
      { field: OK_511NR_FIELDS.line10, expectedCents: (i, s, r) => ok511NrDeductionLines(i, s, r).deduction },
      { field: OK_511NR_FIELDS.exemptions11, expectedCents: (i, s, r) => ok511NrDeductionLines(i, s, r).exemptions },
      { field: OK_511NR_FIELDS.totalDeductions12, expectedCents: (i, s, r) => ok511NrDeductionLines(i, s, r).totalDeductions },
      { field: OK_511NR_FIELDS.taxableIncome13, expectedCents: (_i, s) => stateLineCents(s, "Base") ?? s.taxableIncomeCents },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.ok_511nr,
  }),
  ia_126: {
    dollarCentPairs: [
      {
        label: "allSourceAgi",
        dollarsField: IA_126_FIELDS.allSourceAgi,
        centsField: `${IA_126_FIELDS.allSourceAgi} (cents)`,
        expectedCents: (_i, _s, r) => r.federal.agiCents,
      },
      {
        label: "nonresidentCredit",
        dollarsField: IA_126_FIELDS.nonresidentCreditLine34,
        centsField: `${IA_126_FIELDS.nonresidentCreditLine34} (cents)`,
        expectedCents: (i, s, r) => iaPyNrLines(i, s, r).pyCredit,
      },
    ],
    checkboxes: STATE_CHECKBOX_CHECKS.ia_126,
  },
  ks_s_partb: {
    fields: [
      { field: KS_S_PARTB_FIELDS.b1FedTotal, expectedCents: (_i, _s, r) => r.federal.agiCents },
      { field: KS_S_PARTB_FIELDS.b22KsAgi, expectedCents: (_i, s, r) => pynrAllSourcesIncomeCents(s, r) },
    ],
  },
  id_43: std({
    agi: ID_43_FIELDS.fedAgi28A,
    taxable: ID_43_FIELDS.taxableIncome41,
    withholdingWithLocal: ID_43_FIELDS.withholding66,
    estimated: ID_43_FIELDS.estimatedPayments67,
    refund: ID_43_FIELDS.refund76,
    owed: ID_43_FIELDS.totalDue74,
    extra: [
      {
        field: ID_43_FIELDS.totalPayments70,
        expectedCents: (_i, s) =>
          sumSafeCents([
            s.withholdingCents,
            s.localWithholdingCents ?? 0,
            s.estimatedPaymentsCents,
            stateLineCents(s, "4b") ?? 0,
            ptetCreditTotalCentsOf(s),
          ]),
      },
    ],
    checkboxes: [
      { field: ID_43_FIELDS.yourselfPartYearCheckbox, expected: (_i, _s, _r, res) => res?.residency === "part_year" },
      { field: ID_43_FIELDS.yourselfNonresidentCheckbox, expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
    ],
  }),
  hi_n15: std({
    agi: HI_N15_FIELDS.federalAgi36,
    taxable: HI_N15_FIELDS.taxableIncome43,
    withholdingWithLocal: HI_N15_FIELDS.withholding54,
    estimated: HI_N15_FIELDS.estimatedPayments55,
    refund: HI_N15_FIELDS.refund64a,
    owed: HI_N15_FIELDS.amountOwed65,
    extra: [
      {
        field: HI_N15_FIELDS.nonrefundableCredits52,
        expectedCents: (_i, s) => sumSafeCents([otherStateCreditCentsOf(s), ptetCreditAppliedCentsOf(s)]),
      },
      { field: HI_N15_FIELDS.balance53, expectedCents: (_i, s) => sumSafeCents([s.totalTaxCents, -(s.refundableCreditsCents ?? 0)]) },
    ],
    textFields: [
      { field: HI_N15_FIELDS.partYearMark, expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "X" : "") },
      { field: HI_N15_FIELDS.nonresidentMark, expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "" : "X") },
    ],
  }),
  ne_1040n_sch3: {
    fields: [
      { field: NE_1040N_SCH3_FIELDS.ratioFedAgi, expectedCents: (_i, _s, r) => r.federal.agiCents },
      { field: NE_1040N_SCH3_FIELDS.neTaxableIncome5, expectedCents: (_i, s) => stateLineCents(s, "Base") ?? s.taxableIncomeCents },
      { field: NE_1040N_SCH3_FIELDS.neIncomeTax9, expectedCents: prePtetTaxExpected },
    ],
  },
  de_200_02: std({
    agi: DE_200_02_FIELDS.fedAgiColA,
    tax: DE_200_02_FIELDS.balance48,
    withholdingWithLocal: DE_200_02_FIELDS.withholding49,
    estimated: DE_200_02_FIELDS.estimatedPayments50,
    refund: DE_200_02_FIELDS.netRefund61,
    owed: DE_200_02_FIELDS.netBalanceDue60,
    extra: [{ field: DE_200_02_FIELDS.taxableIncome42, expectedCents: (_i, s, r, res) => de20002WorldwideTaxableCents(s, r, res) }],
    checkboxes: [{ field: DE_200_02_FIELDS.fullYearNonResidentCheckbox, expected: (_i, _s, _r, res) => res?.residency !== "part_year" }],
    radios: [
      {
        field: "filingStatus",
        expected: (i) =>
          i.filingStatus === "mfj" && i.qualifyingSurvivingSpouse !== true
            ? "Choice2"
            : i.filingStatus === "mfs"
              ? "marriedFilingSeparate"
              : i.filingStatus === "hoh"
                ? "headOfHousehold"
                : "Choice1",
      },
      {
        field: "ln39RadioDeduction",
        expected: (_i, s) => ((s.lines.find((row) => row.line === "20")?.label ?? "").includes("itemized") ? "itemized" : "standard"),
      },
    ],
  }),
} as const satisfies Record<string, StateReconciliationDescriptor>;
