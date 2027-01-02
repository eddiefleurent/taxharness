import type { BaseOfficialStateTemplateKey } from "../acroform-manifest.js";
import { MD_505_FIELDS } from "./az-md-pynr-field-maps.js";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS } from "./az-pynr-field-maps.js";
import { IN_IT40PNR_FIELDS, KY_740NP_FIELDS } from "./ne-ky-in-field-maps.js";
import { NY_IT203_FIELDS } from "./ny-field-maps.js";
import { AL_40NR_FIELDS, LA_IT540B_FIELDS, OK_511NR_FIELDS } from "./pynr-al-la-ok-field-maps.js";
import { AR_AR1000NR_FIELDS, MS_80205_FIELDS } from "./pynr-ar-ms-field-maps.js";
import { DE_200_02_FIELDS } from "./pynr-de-field-map.js";
import { HI_N15_FIELDS, ID_43_FIELDS } from "./pynr-hi-id-field-maps.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "./pynr-or-field-maps.js";
import { CO_DR0104PN_FIELDS } from "./pynr-pa-co-or-field-maps.js";
import { RI_1040NR_FIELDS } from "./pynr-ri-field-map.js";
import { MN_M1NR_FIELDS, WI_1NPR_FIELDS } from "./pynr-wi-mn-ut-field-maps.js";
import { stateLineCents } from "./state-field-map-kit.js";
import type { StateArithmeticReconcileCheck, StateFieldRef } from "./state-pdf-plan.js";
import { MA_FORM1_NRPY_FIELDS, NJ_1040NR_FIELDS } from "./state-pynr-field-maps.js";
import { VA_760PY_FIELDS, VA_763_FIELDS } from "./va-pynr-field-maps.js";

const pair = (dollarsField: string, centsField: string): StateFieldRef => ({ dollarsField, centsField });

const riPair = (dollarsField: string): StateFieldRef => {
  const index = dollarsField.lastIndexOf("[0]");
  return pair(dollarsField, `${dollarsField.slice(0, index)}-00[0]`);
};

const pynrBal = (
  totalPayments: StateFieldRef,
  totalTax: StateFieldRef,
  refund: StateFieldRef,
  owed: StateFieldRef,
  toleranceCents = 100,
  when?: StateArithmeticReconcileCheck["when"],
): StateArithmeticReconcileCheck => ({
  label: "return_balance",
  add: [totalPayments, owed],
  subtract: [totalTax],
  equals: refund,
  toleranceCents,
  ...(when ? { when } : {}),
});

const orColumnChecks = (prefix: string, F: typeof OR_40P_FIELDS | typeof OR_40N_FIELDS): readonly StateArithmeticReconcileCheck[] => [
  pynrBal(F.totalPayments, F.taxAfterCredits, F.netRefund, F.amountOwed),
  {
    label: `${prefix}_fed_additions`,
    add: [F.incomeAfterAdjustmentsFederal, F.additionsFederal],
    equals: F.incomeAfterAdditionsFederal,
    toleranceCents: 100,
  },
  {
    label: `${prefix}_fed_subtractions`,
    add: [F.incomeAfterAdditionsFederal],
    subtract: [F.socialSecuritySubtraction, F.subtractionsFederal],
    equals: F.incomeAfterSubtractionsFederal,
    clampMinZero: true,
    toleranceCents: 100,
  },
  {
    label: `${prefix}_or_additions`,
    add: [F.incomeAfterAdjustmentsOregon, F.additionsOregon],
    equals: F.incomeAfterAdditionsOregon,
    toleranceCents: 100,
  },
  {
    label: `${prefix}_or_subtractions`,
    add: [F.incomeAfterAdditionsOregon],
    subtract: [F.subtractionsOregon],
    equals: F.incomeAfterSubtractionsOregon,
    clampMinZero: true,
    toleranceCents: 100,
  },
  { label: `${prefix}_additions_fed_nonneg`, add: [F.additionsFederal], minCents: 0 },
  { label: `${prefix}_additions_or_nonneg`, add: [F.additionsOregon], minCents: 0 },
  { label: `${prefix}_subtractions_fed_nonneg`, add: [F.subtractionsFederal], minCents: 0 },
  { label: `${prefix}_subtractions_or_nonneg`, add: [F.subtractionsOregon], minCents: 0 },
  {
    label: `${prefix}_additions_fed_min`,
    add: [F.additionsFederal],
    minCents: (_i, s) => stateLineCents(s, "30F") ?? 0,
    toleranceCents: 100,
    when: (_i, s) => (stateLineCents(s, "30F") ?? 0) > 0,
  },
];

const CO_DR0104PN_CHECKS: readonly StateArithmeticReconcileCheck[] = [
  {
    label: "co_pn_fed_additions",
    add: [CO_DR0104PN_FIELDS.agiFederal, CO_DR0104PN_FIELDS.additionsFederal],
    equals: CO_DR0104PN_FIELDS.totalFederal28,
    toleranceCents: 100,
  },
  {
    label: "co_pn_fed_modified",
    add: [CO_DR0104PN_FIELDS.totalFederal28],
    subtract: [CO_DR0104PN_FIELDS.subtractionsFederal],
    equals: CO_DR0104PN_FIELDS.modifiedFederal,
    clampMinZero: true,
    toleranceCents: 100,
  },
  {
    label: "co_pn_co_additions",
    add: [CO_DR0104PN_FIELDS.agiColorado, CO_DR0104PN_FIELDS.additionsColorado],
    equals: CO_DR0104PN_FIELDS.totalColorado29,
    toleranceCents: 100,
  },
  {
    label: "co_pn_co_modified",
    add: [CO_DR0104PN_FIELDS.totalColorado29],
    subtract: [CO_DR0104PN_FIELDS.subtractionsColorado],
    equals: CO_DR0104PN_FIELDS.modifiedColorado,
    clampMinZero: true,
    toleranceCents: 100,
  },
  { label: "co_pn_additions_fed_nonneg", add: [CO_DR0104PN_FIELDS.additionsFederal], minCents: 0 },
  { label: "co_pn_additions_co_nonneg", add: [CO_DR0104PN_FIELDS.additionsColorado], minCents: 0 },
  { label: "co_pn_subtractions_fed_nonneg", add: [CO_DR0104PN_FIELDS.subtractionsFederal], minCents: 0 },
  { label: "co_pn_subtractions_co_nonneg", add: [CO_DR0104PN_FIELDS.subtractionsColorado], minCents: 0 },
  {
    label: "co_pn_additions_fed_min",
    add: [CO_DR0104PN_FIELDS.additionsFederal],
    minCents: (_i, s) => stateLineCents(s, "PN 26") ?? 0,
    toleranceCents: 100,
    when: (_i, s) => (stateLineCents(s, "PN 26") ?? 0) > 0,
  },
];

const PYNR_BALANCE_CHECKS: Partial<Record<BaseOfficialStateTemplateKey, readonly StateArithmeticReconcileCheck[]>> = {
  al_40nr: [
    pynrBal(AL_40NR_FIELDS.adjustedTotalPayments28, AL_40NR_FIELDS.netTaxDue20, AL_40NR_FIELDS.refund33, AL_40NR_FIELDS.amountOwed29),
  ],
  ar_ar1000nr: [
    pynrBal(
      AR_AR1000NR_FIELDS.totalPayments44,
      AR_AR1000NR_FIELDS.apportionedTax38D,
      AR_AR1000NR_FIELDS.refund50,
      AR_AR1000NR_FIELDS.totalDue52c,
    ),
  ],
  az_140py: [
    pynrBal(AZ_140PY_FIELDS.totalPayments68, AZ_140PY_FIELDS.balanceOfTax62, AZ_140PY_FIELDS.refund88, AZ_140PY_FIELDS.amountOwed89),
  ],
  az_140nr: [
    pynrBal(AZ_140NR_FIELDS.totalPayments66, AZ_140NR_FIELDS.balanceOfTax61, AZ_140NR_FIELDS.refund86, AZ_140NR_FIELDS.amountOwed87),
  ],
  co_dr0104pn: CO_DR0104PN_CHECKS,
  de_200_02: [
    pynrBal(DE_200_02_FIELDS.totalRefundable54, DE_200_02_FIELDS.balance48, DE_200_02_FIELDS.netRefund61, DE_200_02_FIELDS.netBalanceDue60),
  ],
  hi_n15: [pynrBal(HI_N15_FIELDS.totalPayments58, HI_N15_FIELDS.balance53, HI_N15_FIELDS.refund64a, HI_N15_FIELDS.amountOwed65)],
  id_43: [pynrBal(ID_43_FIELDS.totalPayments70, ID_43_FIELDS.totalTax53, ID_43_FIELDS.refund76, ID_43_FIELDS.totalDue74)],
  in_it40pnr: [
    pynrBal(IN_IT40PNR_FIELDS.totalCredits, IN_IT40PNR_FIELDS.totalTaxes, IN_IT40PNR_FIELDS.refund, IN_IT40PNR_FIELDS.amountOwed),
  ],
  ky_740np: [pynrBal(KY_740NP_FIELDS.totalPayments32, KY_740NP_FIELDS.totalTax30, KY_740NP_FIELDS.refund41, KY_740NP_FIELDS.amountOwed36)],
  la_it540b: [pynrBal(LA_IT540B_FIELDS.totalPayments, LA_IT540B_FIELDS.totalTax, LA_IT540B_FIELDS.refund, LA_IT540B_FIELDS.balanceDue)],
  ma_form1_nrpy: [
    pynrBal(
      MA_FORM1_NRPY_FIELDS.totalPayments,
      MA_FORM1_NRPY_FIELDS.totalTaxLine41,
      MA_FORM1_NRPY_FIELDS.refund,
      MA_FORM1_NRPY_FIELDS.taxDue,
    ),
  ],
  md_505: [
    pynrBal(
      pair(MD_505_FIELDS.totalPaymentsDollars49, MD_505_FIELDS.totalPaymentsCents49),
      MD_505_FIELDS.totalTaxContributions43,
      pair(MD_505_FIELDS.refundDollars53, MD_505_FIELDS.refundCents53),
      pair(MD_505_FIELDS.totalDueDollars55, MD_505_FIELDS.totalDueCents55),
    ),
  ],
  mn_m1nr: [
    {
      label: "mn_m1nr_col_a_total",
      add: [MN_M1NR_FIELDS.otherIncomeA, MN_M1NR_FIELDS.bondInterestA],
      equals: MN_M1NR_FIELDS.totalIncomeA,
      toleranceCents: 100,
    },
    {
      label: "mn_m1nr_worldwide_agi",
      add: [MN_M1NR_FIELDS.totalIncomeA],
      subtract: [MN_M1NR_FIELDS.totalAdjustmentsA],
      equals: MN_M1NR_FIELDS.worldwideAgi,
      clampMinZero: true,
      toleranceCents: 100,
      when: (_i, _s, r) => r.federal.agiCents >= 0,
    },
  ],
  ms_80205: [
    pynrBal(MS_80205_FIELDS.totalPayments30, MS_80205_FIELDS.totalTaxDue25, MS_80205_FIELDS.refund35, MS_80205_FIELDS.totalDue38),
    {
      label: "ms_net_tax",
      add: [MS_80205_FIELDS.incomeTaxDue20],
      subtract: [MS_80205_FIELDS.otherCredits21],
      equals: MS_80205_FIELDS.netIncomeTax22,
      clampMinZero: true,
      toleranceCents: 100,
    },
    {
      label: "ms_agi_split",
      add: [MS_80205_FIELDS.msAgiTaxpayer16A, MS_80205_FIELDS.msAgiSpouse16B],
      equals: MS_80205_FIELDS.msAgi13a,
      toleranceCents: 100,
    },
    {
      label: "ms_taxable_a",
      add: [MS_80205_FIELDS.msAgiTaxpayer16A],
      subtract: [MS_80205_FIELDS.deductionTaxpayer17A, MS_80205_FIELDS.exemptionsTaxpayer18A],
      equals: MS_80205_FIELDS.taxableTaxpayer19A,
      clampMinZero: true,
      toleranceCents: 100,
    },
    {
      label: "ms_taxable_b",
      add: [MS_80205_FIELDS.msAgiSpouse16B],
      subtract: [MS_80205_FIELDS.deductionSpouse17B, MS_80205_FIELDS.exemptionsSpouse18B],
      equals: MS_80205_FIELDS.taxableSpouse19B,
      clampMinZero: true,
      toleranceCents: 100,
    },
    {
      label: "ms_taxable_total",
      add: [MS_80205_FIELDS.taxableTaxpayer19A, MS_80205_FIELDS.taxableSpouse19B],
      expectedCents: (_i, s) => s.taxableIncomeCents,
      toleranceCents: 100,
    },
  ],
  nj_1040nr: [
    pynrBal(
      pair(NJ_1040NR_FIELDS.totalPaymentsDollars, NJ_1040NR_FIELDS.totalPaymentsCents),
      pair(NJ_1040NR_FIELDS.totalTaxDueDollars, NJ_1040NR_FIELDS.totalTaxDueCents),
      pair(NJ_1040NR_FIELDS.refundDollars, NJ_1040NR_FIELDS.refundCents),
      pair(NJ_1040NR_FIELDS.balanceDueDollars, NJ_1040NR_FIELDS.balanceDueCents),
    ),
  ],
  ny_it203: [
    pynrBal(
      NY_IT203_FIELDS.totalPayments,
      NY_IT203_FIELDS.totalTax,
      NY_IT203_FIELDS.refund,
      NY_IT203_FIELDS.amountOwed,
      100,
      (_i, s, r) => ![...s.warnings, ...r.warnings].some((w) => w.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED"),
    ),
  ],
  ok_511nr: [pynrBal(OK_511NR_FIELDS.totalPayments33, OK_511NR_FIELDS.balance23, OK_511NR_FIELDS.refund38, OK_511NR_FIELDS.totalDue43)],
  or_40p: orColumnChecks("or_40p", OR_40P_FIELDS),
  or_40n: orColumnChecks("or_40n", OR_40N_FIELDS),
  ri_1040nr: [
    pynrBal(
      riPair(RI_1040NR_FIELDS.totalPayments17f),
      riPair(RI_1040NR_FIELDS.totalTax16b),
      riPair(RI_1040NR_FIELDS.refund20),
      riPair(RI_1040NR_FIELDS.totalAmountDue18c),
    ),
  ],
  va_760py: [
    {
      label: "return_balance",
      add: [VA_760PY_FIELDS.totalPayments, VA_760PY_FIELDS.amountOwed],
      subtract: [VA_760PY_FIELDS.totalTax, VA_760PY_FIELDS.useTax],
      equals: VA_760PY_FIELDS.refund,
      toleranceCents: 100,
    },
  ],
  va_763: [
    {
      label: "return_balance",
      add: [VA_763_FIELDS.totalPayments, VA_763_FIELDS.amountOwed],
      subtract: [VA_763_FIELDS.tax, VA_763_FIELDS.useTax],
      equals: VA_763_FIELDS.refund,
      toleranceCents: 100,
    },
  ],
  wi_form1npr: [pynrBal(WI_1NPR_FIELDS.totalPayments, WI_1NPR_FIELDS.totalTax, WI_1NPR_FIELDS.refund, WI_1NPR_FIELDS.amountOwed)],
};

export function pynrBalanceChecksFor(key: BaseOfficialStateTemplateKey): readonly StateArithmeticReconcileCheck[] {
  return PYNR_BALANCE_CHECKS[key] ?? [];
}
