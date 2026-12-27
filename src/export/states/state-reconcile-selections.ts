import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { RadioFieldValue } from "../field-format.js";
import { azDeductionDetails } from "./co-az-md-in-field-maps.js";
import { MD_505_ITEMIZED_CHECKBOX, MD_505_STANDARD_CHECKBOX, mdUsesItemized, nyUsesItemized } from "./state-checkbox-maps.js";
import { stateLineCents } from "./state-field-map-kit.js";
import type { StateCheckboxReconcileCheck, StateRadioReconcileCheck } from "./state-pdf-plan.js";

type ResolvedFilingStatus = "single" | "mfj" | "mfs" | "hoh" | "qss";

function resolvedStatus(input: TaxReturnInputDraft): ResolvedFilingStatus {
  if (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true) return "qss";
  if (input.filingStatus === "mfj") return "mfj";
  if (input.filingStatus === "mfs") return "mfs";
  if (input.filingStatus === "hoh") return "hoh";
  return "single";
}

function isJointReturn(input: TaxReturnInputDraft): boolean {
  return input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
}

function isPyOrNr(residency?: StateResidency): boolean {
  return residency !== undefined && residency.residency !== "full_year";
}

function statusRadio(field: string, table: Record<ResolvedFilingStatus, RadioFieldValue>): StateRadioReconcileCheck {
  return { field, expected: (input) => table[resolvedStatus(input)] };
}

function statusCheckbox(field: string, table: Record<ResolvedFilingStatus, string>): StateCheckboxReconcileCheck {
  return { field, expected: (input) => table[resolvedStatus(input)] };
}

function azUsesItemized(input: TaxReturnInputDraft, result: TaxCalculationResult): boolean {
  return azDeductionDetails(input, result).usingItemized;
}

function dcUsesItemized(stateReturn: StateReturnResult, result: TaxCalculationResult): boolean {
  return (
    (stateReturn.lines.find((row) => row.line === "2" || row.line === "Deductions")?.label ?? "").toLowerCase().includes("itemized") ||
    result.federal.deductionUsed === "itemized"
  );
}

function arUsesItemized(stateReturn: StateReturnResult): boolean {
  return (stateReturn.lines.find((row) => row.line === "3")?.label ?? "").toLowerCase().includes("itemized");
}

function deUsesItemized(stateReturn: StateReturnResult): boolean {
  return (stateReturn.lines.find((row) => row.line === "20")?.label ?? "").includes("itemized");
}

const OR_STATUS_TABLE: Record<ResolvedFilingStatus, string> = {
  single: "Choice1",
  mfj: "Choice2",
  mfs: "Choice3",
  hoh: "Choice4",
  qss: "Choice5",
};

export const STATE_RADIO_CHECKS: Readonly<Record<string, readonly StateRadioReconcileCheck[]>> = {
  ca_540: [
    statusRadio("540_form_1036 RB", {
      single: "1 . Single.",
      mfj: "2 . Married/R D P filing jointly (even if only one spouse / R D P had income). See instructions.",
      mfs: "3 . Married or R D P filing separately.",
      hoh: "4 . Head of household (with qualifying person). See instructions.",
      qss: "5 . Qualifying surviving spouse or R D P .",
    }),
  ],
  ca_540nr: [
    statusRadio("540NR_form_1029 RB", {
      single: "Line 1 . Single.",
      mfj: "Line 2 . Married or R D P filing jointly (even if only one spouse or R D P had income). See instructions.",
      mfs: "Line 3 . Married or R D P filing separately.",
      hoh: "Line 4 . Head of household (with qualifying person). See instructions.",
      qss: "Line 5 . Qualifying surviving spouse or R D P.",
    }),
  ],
  nj_1040: [statusRadio("Group1", { single: "Choice1", mfj: "Choice2", mfs: "Choice3", hoh: "Choice4", qss: "Choice5" })],
  nj_1040nr: [statusRadio("Group1fs", { single: 0, mfj: 1, mfs: 2, hoh: 3, qss: 4 })],
  ma_form1: [
    statusRadio("line 1 filing status", {
      single: "Single",
      mfj: "Married filing jointly",
      mfs: "Married filing separately",
      hoh: "Head of household",
      qss: "Head of household",
    }),
  ],
  ma_form1_nrpy: [
    statusRadio("filing status", {
      single: "Single",
      mfj: "Married filing joint return",
      mfs: "Married filing separate return",
      hoh: "Head of Household",
      qss: "Head of Household",
    }),
    { field: "Resident Status", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "Part Year Resident" : "Nonresident") },
  ],
  az_140: [
    statusRadio("Filing Status", {
      single: "Single",
      mfj: "Married Filing Joint Return",
      mfs: "Married Filing Separate Return",
      hoh: "Head of Household",
      qss: "Married Filing Joint Return",
    }),
    { field: "Itemized/Standard", expected: (input, _s, result) => (azUsesItemized(input, result) ? "Itemized" : "Standard") },
  ],
  az_140py: [
    statusRadio("Filing Status", {
      single: "Single",
      mfj: "Married filing joint return",
      mfs: "Married filing separate return",
      hoh: "Head of household",
      qss: "Married filing joint return",
    }),
    { field: "Res Status", expected: () => "Part-Year resident other than active military" },
    { field: "Itemized/Standard", expected: (input, _s, result) => (azUsesItemized(input, result) ? "Choice1" : "Choice2") },
  ],
  az_140nr: [
    statusRadio("Filing Status", {
      single: "Single",
      mfj: "Married filing joint return",
      mfs: "Married filing separate return",
      hoh: "Head of Household",
      qss: "Married filing joint return",
    }),
    { field: "Res Status", expected: () => "Nonresident" },
    { field: "Itemized/Standard", expected: (input, _s, result) => (azUsesItemized(input, result) ? "Itemized" : "Standard") },
  ],
  dc_d40: [
    statusRadio("FS", { single: "1", mfj: "2", mfs: "3", hoh: "8", qss: "9" }),
    { field: "Deduction_Type", expected: (_i, s, r) => (dcUsesItemized(s, r) ? "I" : "S") },
  ],
  ar_ar1000f: [
    statusRadio("F_NR-1-33", { single: "1", mfj: "2", hoh: "3", mfs: "5", qss: "6" }),
    { field: "F_NR0-2-59", expected: (_i, s) => (arUsesItemized(s) ? "Choice3" : "Choice2") },
  ],
  co_dr0104: [
    { field: "RB1", expected: (_i, _s, _r, res) => (isPyOrNr(res) ? null : "1") },
    { field: "RB2", expected: (_i, _s, _r, res) => (isPyOrNr(res) ? "2" : null) },
  ],
  co_dr0104pn: [
    { field: "RB1", expected: (_i, _s, _r, res) => (res?.residency === "nonresident" ? "Yes" : null) },
    { field: "RB4", expected: (_i, _s, _r, res) => (res?.residency === "nonresident" ? null : "Yes") },
    { field: "RB5", expected: (input, _s, _r, res) => (isJointReturn(input) && res?.residency === "nonresident" ? "Yes" : null) },
    { field: "RB8", expected: (input, _s, _r, res) => (isJointReturn(input) && res?.residency !== "nonresident" ? "Yes" : null) },
    { field: "RB9", expected: () => "Yes" },
  ],
  de_pit_res: [
    statusRadio("filingStatusRadio", { single: "SINGLE", mfj: "JOINT", mfs: "MFS", hoh: "HOH", qss: "SINGLE" }),
    { field: "ln20DeductionType", expected: (_i, s) => (deUsesItemized(s) ? "ITEMIZED" : "STANDARD") },
    {
      field: "eitcRefundable",
      expected: (_i, s) => {
        const eitcTotal = stateLineCents(s, "30") ?? 0;
        if (eitcTotal <= 0) return null;
        return (s.refundableCreditsCents ?? 0) > 0 ? "REFUNDABLE" : "NONREFUNDABLE";
      },
    },
  ],
  vt_in111: [
    statusRadio("Filing Status", {
      single: "Single ($7650)",
      mfj: "Married/ C U Filing Jointly ($15300)",
      mfs: "Married/C U Filing Separately ($7650)",
      hoh: "Head of Household ($11450)",
      qss: "Qualifying Widow(er) ($15300)",
    }),
    {
      field: "Residency",
      expected: (_i, _s, _r, res) =>
        res?.residency === "part_year" ? "Part-Year Resident" : res?.residency === "nonresident" ? "NonResident" : "Resident",
    },
  ],
  ne_1040n: [
    { field: "Single", expected: (input) => (resolvedStatus(input) === "single" ? "Choice1" : null) },
    { field: "Married, filing jointly", expected: (input) => (resolvedStatus(input) === "mfj" ? "Choice2" : null) },
    { field: "Married, filing separately", expected: (input) => (resolvedStatus(input) === "mfs" ? "Choice3" : null) },
    { field: "Head of Household", expected: (input) => (resolvedStatus(input) === "hoh" ? "Choice4" : null) },
    { field: "Qualifying surviving spouse (QSS)", expected: (input) => (resolvedStatus(input) === "qss" ? "Choice5" : null) },
    {
      field: "3_Resident",
      expected: (_i, _s, _r, res) => (res?.residency !== "part_year" && res?.residency !== "nonresident" ? "Choice12" : null),
    },
    { field: "3_Partial-year resident", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "Choice13" : null) },
    { field: "3 Type of Return", expected: (_i, _s, _r, res) => (res?.residency === "nonresident" ? "Choice14" : null) },
    { field: "2a_65 or older", expected: (input) => (isPrimaryAtLeastAge(input, 65) ? "Choice6" : null) },
    { field: "2a_Blind", expected: (input) => (input.primaryBlind === true ? "Choice7" : null) },
    { field: "2a_Spouse_65 or older", expected: (input) => (isJointReturn(input) && isSpouseAtLeastAge(input, 65) ? "Choice8" : null) },
    { field: "2a_Spouse_Blind", expected: (input) => (isJointReturn(input) && input.spouseBlind === true ? "Choice9" : null) },
  ],
  or_40: [statusRadio("or-40_p1_33", OR_STATUS_TABLE)],
  or_40p: [statusRadio("or-40_p2_1", OR_STATUS_TABLE)],
  or_40n: [statusRadio("or-40_n_p1_35", OR_STATUS_TABLE)],
  me_1040me: [
    statusRadio("radStatus", {
      single: "Single",
      mfj: "Married filing jointly",
      mfs: "Married filing seperately",
      hoh: "Qualifying widow(er)",
      qss: "Qualifying surviving spouse",
    }),
    {
      field: "Residency status",
      expected: (_i, _s, _r, res) =>
        res?.residency === "part_year" ? "Part-year resident" : res?.residency === "nonresident" ? "Nonresident" : "Resident",
    },
    { field: "Type of filing", expected: (_i, _s, r) => (r.federal.deductionUsed === "itemized" ? "Itemized" : "Standard") },
  ],
};

const NY_STATUS_CHECKBOX_TABLE: Record<ResolvedFilingStatus, string> = {
  single: "1#20Single",
  mfj: "2#20Married#20Filing#20Joint#20Return#20#28enter#20spouse#90s#20social#20security#20number#20above#29",
  mfs: "3#20Married#20Filing#20Seperate#20Return#20#28enter#20spouse#90s#20social#20security#20number#20above#29",
  hoh: "Head#20of#20Household#20#28with#20qualifying#20person#29",
  qss: "Qualifying#20widow#28er#29#20with#20dependent#20child",
};

const WI_FORM1_STATUS: Record<ResolvedFilingStatus, string> = {
  single: "Single",
  mfj: "Joint",
  mfs: "Married#20Separate",
  hoh: "Head#20Household#20NOT#20Married",
  qss: "Head#20Household#20NOT#20Married",
};
const WI_1NPR_STATUS: Record<ResolvedFilingStatus, string> = { single: "single", mfj: "mfj", mfs: "mfs", hoh: "hoh", qss: "hoh" };

export const STATE_CHECKBOX_CHECKS: Readonly<Record<string, readonly StateCheckboxReconcileCheck[]>> = {
  ky_740: [statusCheckbox("740FilingStatus", { single: "Single", hoh: "Single", mfj: "Joint", qss: "Joint", mfs: "Separate" })],
  ky_740np: [
    statusCheckbox("740NPFilingStatus", { single: "Single", hoh: "Single", mfj: "Combined", qss: "Combined", mfs: "Joint" }),
    { field: "740NPResidencyStatus", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "5" : "4") },
  ],
  ny_it201: [
    statusCheckbox("Filing_status", NY_STATUS_CHECKBOX_TABLE),
    { field: "Itemized", expected: (_i, _s, r) => (r.federal.deductionUsed === "itemized" ? "yes" : "no") },
    { field: "34Deduction", expected: (input, s, r) => (nyUsesItemized(input, s, r) ? "Itemized" : "Standard") },
  ],
  ny_it203: [
    statusCheckbox("Filing Status", NY_STATUS_CHECKBOX_TABLE),
    { field: "deduction", expected: (input, s, r) => (nyUsesItemized(input, s, r) ? "Itemized" : "Standard") },
  ],
  il_1040: [
    statusCheckbox("filing_status", {
      single: "single",
      mfj: "married#20filing#20jointly",
      mfs: "married#20filing#20separately",
      hoh: "head#20of#20household",
      qss: "widowed",
    }),
    {
      field: "residency",
      expected: (_i, _s, _r, res) =>
        res?.residency === "nonresident" ? "nonresident" : res?.residency === "part_year" ? "part#20year#20resident" : false,
    },
  ],
  pa_40: [
    statusCheckbox("Filing Status", { single: "1", hoh: "1", qss: "1", mfj: "2", mfs: "3" }),
    {
      field: "Residency Status",
      expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "3" : res?.residency === "nonresident" ? "2" : "1"),
    },
  ],
  oh_it1040: [
    statusCheckbox("CHK_FILING_STATUS", { single: "1", hoh: "1", qss: "1", mfj: "2", mfs: "3" }),
    {
      field: "CHK_PRIM_RES",
      expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "2" : res?.residency === "nonresident" ? "3" : "1"),
    },
    {
      field: "CHK_SP_RES",
      expected: (input, _s, _r, res) =>
        isJointReturn(input) ? (res?.residency === "part_year" ? "2" : res?.residency === "nonresident" ? "3" : "1") : false,
    },
  ],
  md_502: [
    statusCheckbox("Check Box - 1", {
      single: "Single",
      mfj: "Married#20filing#20joint#20return#20or#20spouse#20had#20no#20income",
      mfs: "Married#20filing#20separately",
      hoh: "Head#20of#20household",
      qss: "Surviving#20Spouse#20with#20dependent#20child",
    }),
    { field: "Check Box 34", expected: (_i, s) => (mdUsesItemized(s, "17") ? "Itemized" : "Standard") },
  ],
  md_505: [
    statusCheckbox("Check Box 1", {
      single: "Single",
      mfj: "Married#20filing#20joint#20return",
      mfs: "Married#20filing#20separately",
      hoh: "Head#20of#20Household",
      qss: "Surviving#20Spouse",
    }),
    { field: MD_505_STANDARD_CHECKBOX, expected: (_i, s) => !mdUsesItemized(s, "505NR 10a") },
    { field: MD_505_ITEMIZED_CHECKBOX, expected: (_i, s) => mdUsesItemized(s, "505NR 10a") },
  ],
  wi_form1: [
    {
      field: "status",
      expected: (input) =>
        input.filingStatus === "hoh" && input.wiMarriedHeadOfHousehold === true
          ? "Head#20Household#20Married"
          : WI_FORM1_STATUS[resolvedStatus(input)],
    },
  ],
  wi_form1npr: [
    {
      field: "status",
      expected: (input) =>
        input.filingStatus === "hoh" && input.wiMarriedHeadOfHousehold === true ? "Yes" : WI_1NPR_STATUS[resolvedStatus(input)],
    },
    {
      field: "resident1",
      expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "part" : res?.residency === "full_year" ? "full" : "non"),
    },
    {
      field: "residentsp1",
      expected: (input, _s, _r, res) =>
        isJointReturn(input) ? (res?.residency === "part_year" ? "part" : res?.residency === "full_year" ? "full" : "non") : false,
    },
  ],
  mn_m1nr: [
    { field: "Fullyear Nonresident of MN", expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
    { field: "PartyearMNResidentFrom", expected: (_i, _s, _r, res) => res?.residency === "part_year" },
  ],
  ut_tc40b: [
    { field: "40B Nonesidency status", expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
    { field: "40B Residency status", expected: (_i, _s, _r, res) => res?.residency === "part_year" },
  ],
  ia_1040: [statusCheckbox("Filing Status", { single: "Single", mfj: "Married#20Joint", mfs: "Married#20Sep", hoh: "Head", qss: "Widow" })],
  ia_126: [
    { field: "Residency Status", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "Part#20Year" : "Nonresident") },
    {
      field: "Spouse's Residency Status",
      expected: (input, _s, _r, res) => (isJointReturn(input) ? (res?.residency === "part_year" ? "Part#20Year" : "Nonresident") : false),
    },
  ],
  mo_nri: [
    { field: "Check Box1", expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
    { field: "Check Box2", expected: (_i, _s, _r, res) => res?.residency === "part_year" },
    { field: "Check Box3", expected: (input, _s, _r, res) => isJointReturn(input) && res?.residency !== "part_year" },
    { field: "Check Box4", expected: (input, _s, _r, res) => isJointReturn(input) && res?.residency === "part_year" },
  ],
  ks_k40: [
    { field: "residency status - resident", expected: (_i, _s, _r, res) => !isPyOrNr(res) },
    { field: "residency status - nonresident", expected: (_i, _s, _r, res) => res?.residency === "nonresident" },
    { field: "residency status - part-year resident", expected: (_i, _s, _r, res) => res?.residency === "part_year" },
  ],
  al_40: [
    { field: "CHKFULLYRRES", expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
    { field: "CHKPRTYRRES", expected: (_i, _s, _r, res) => res?.residency === "part_year" },
  ],
  la_it540b: [
    { field: "PartYear", expected: (_i, _s, _r, res) => res?.residency === "part_year" },
    { field: "Nonres", expected: (_i, _s, _r, res) => res?.residency !== "part_year" },
  ],
  ok_511: [
    statusCheckbox("Filing Status", { single: "Single", mfj: "Married#20Joint", mfs: "Married#20Separate", hoh: "HoH", qss: "Widower" }),
  ],
  ok_511nr: [
    statusCheckbox("Filing Status", { single: "Single", mfj: "Married#20Joint", mfs: "Married#20Separate", hoh: "HoH", qss: "Widower" }),
    { field: "Residency Status", expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? "partyear" : "noresident") },
  ],
  ms_80105: [statusCheckbox("Filing St", { mfj: "1", qss: "4", mfs: "3", hoh: "4", single: "5" })],
  in_it40: [{ field: "Married Filing Separately", expected: (input) => input.filingStatus === "mfs" }],
  va_760: [{ field: "Federal Head of household", expected: (input) => input.filingStatus === "hoh" }],
  va_760py: [{ field: "Federal head of household  YES", expected: (input) => input.filingStatus === "hoh" }],
  va_763: [{ field: "Federal head of household YES", expected: (input) => input.filingStatus === "hoh" }],
};
