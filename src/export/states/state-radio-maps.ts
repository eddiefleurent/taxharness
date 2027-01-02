import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { RadioFieldValue } from "../field-format.js";
import { dePitResFieldForYear } from "./de-acroform-fields.js";

type ResolvedFilingStatus = "single" | "mfj" | "mfs" | "hoh" | "qss";

function resolveStatus(input: TaxReturnInputDraft): ResolvedFilingStatus {
  if (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true) return "qss";
  if (input.filingStatus === "mfj") return "mfj";
  if (input.filingStatus === "mfs") return "mfs";
  if (input.filingStatus === "hoh") return "hoh";
  return "single";
}

function mapStatus<T extends RadioFieldValue>(input: TaxReturnInputDraft, table: Record<ResolvedFilingStatus, T>): T {
  return table[resolveStatus(input)];
}

export function ca540Radios(input: TaxReturnInputDraft): Record<string, RadioFieldValue> {
  return {
    "540_form_1036 RB": mapStatus(input, {
      single: "1 . Single.",
      mfj: "2 . Married/R D P filing jointly (even if only one spouse / R D P had income). See instructions.",
      mfs: "3 . Married or R D P filing separately.",
      hoh: "4 . Head of household (with qualifying person). See instructions.",
      qss: "5 . Qualifying surviving spouse or R D P .",
    }),
  };
}

export function ca540NrRadios(input: TaxReturnInputDraft): Record<string, RadioFieldValue> {
  return {
    "540NR_form_1029 RB": mapStatus(input, {
      single: "Line 1 . Single.",
      mfj: "Line 2 . Married or R D P filing jointly (even if only one spouse or R D P had income). See instructions.",
      mfs: "Line 3 . Married or R D P filing separately.",
      hoh: "Line 4 . Head of household (with qualifying person). See instructions.",
      qss: "Line 5 . Qualifying surviving spouse or R D P.",
    }),
  };
}

export function nj1040Radios(input: TaxReturnInputDraft): Record<string, RadioFieldValue> {
  return { Group1: mapStatus(input, { single: "Choice1", mfj: "Choice2", mfs: "Choice3", hoh: "Choice4", qss: "Choice5" }) };
}

export function nj1040NrRadios(input: TaxReturnInputDraft): Record<string, RadioFieldValue> {
  return { Group1fs: mapStatus(input, { single: 0, mfj: 1, mfs: 2, hoh: 3, qss: 4 }) };
}

export function maForm1Radios(input: TaxReturnInputDraft): Record<string, RadioFieldValue> {
  return {
    "line 1 filing status": mapStatus(input, {
      single: "Single",
      mfj: "Married filing jointly",
      mfs: "Married filing separately",
      hoh: "Head of household",
      qss: "Head of household",
    }),
  };
}

export function maForm1NrPyRadios(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, RadioFieldValue> {
  return {
    "filing status": mapStatus(input, {
      single: "Single",
      mfj: "Married filing joint return",
      mfs: "Married filing separate return",
      hoh: "Head of Household",
      qss: "Head of Household",
    }),
    "Resident Status": residency?.residency === "part_year" ? "Part Year Resident" : "Nonresident",
  };
}

export function az140Radios(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, RadioFieldValue> {
  return {
    "Filing Status": mapStatus(input, {
      single: "Single",
      mfj: "Married Filing Joint Return",
      mfs: "Married Filing Separate Return",
      hoh: "Head of Household",
      qss: "Married Filing Joint Return",
    }),
    "Itemized/Standard": usingItemized ? "Itemized" : "Standard",
  };
}

export function az140PyRadios(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, RadioFieldValue> {
  return {
    "Filing Status": mapStatus(input, {
      single: "Single",
      mfj: "Married filing joint return",
      mfs: "Married filing separate return",
      hoh: "Head of household",
      qss: "Married filing joint return",
    }),
    "Res Status": "Part-Year resident other than active military",
    "Itemized/Standard": usingItemized ? "Choice1" : "Choice2",
  };
}

export function az140NrRadios(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, RadioFieldValue> {
  return {
    "Filing Status": mapStatus(input, {
      single: "Single",
      mfj: "Married filing joint return",
      mfs: "Married filing separate return",
      hoh: "Head of Household",
      qss: "Married filing joint return",
    }),
    "Res Status": "Nonresident",
    "Itemized/Standard": usingItemized ? "Itemized" : "Standard",
  };
}

export function dcD40Radios(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, RadioFieldValue> {
  return { FS: mapStatus(input, { single: "1", mfj: "2", mfs: "3", hoh: "8", qss: "9" }), Deduction_Type: usingItemized ? "I" : "S" };
}

export function ar1000fRadios(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, RadioFieldValue> {
  return {
    "F_NR-1-33": mapStatus(input, { single: "1", mfj: "2", hoh: "3", mfs: "5", qss: "6" }),
    "F_NR0-2-59": usingItemized ? "Choice3" : "Choice2",
  };
}

export function coDr0104Radios(isPyNr: boolean): Record<string, RadioFieldValue> {
  return isPyNr ? { RB2: "2" } : { RB1: "1" };
}

export function coDr0104PnRadios(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, RadioFieldValue> {
  const isNonresident = residency?.residency === "nonresident";
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  return { [isNonresident ? "RB1" : "RB4"]: "Yes", ...(joint ? { [isNonresident ? "RB5" : "RB8"]: "Yes" } : {}), RB9: "Yes" };
}

export function dePitResRadios(
  input: TaxReturnInputDraft,
  itemizing: boolean,
  eitcTotalCents: number,
  refundableExcessCents: number,
): Record<string, RadioFieldValue> {
  return {
    [dePitResFieldForYear("filingStatusRadio", input.taxYear)]: mapStatus(input, {
      single: "SINGLE",
      mfj: "JOINT",
      mfs: "MFS",
      hoh: "HOH",
      qss: "SINGLE",
    }),
    ln20DeductionType: itemizing ? "ITEMIZED" : "STANDARD",
    ...(eitcTotalCents > 0
      ? { [dePitResFieldForYear("eitcRefundable", input.taxYear)]: refundableExcessCents > 0 ? "REFUNDABLE" : "NONREFUNDABLE" }
      : {}),
  };
}

export function vtIn111Radios(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, RadioFieldValue> {
  const residencyOption =
    residency?.residency === "part_year" ? "Part-Year Resident" : residency?.residency === "nonresident" ? "NonResident" : "Resident";
  return {
    "Filing Status": mapStatus(input, {
      single: "Single ($7650)",
      mfj: "Married/ C U Filing Jointly ($15300)",
      mfs: "Married/C U Filing Separately ($7650)",
      hoh: "Head of Household ($11450)",
      qss: "Qualifying Widow(er) ($15300)",
    }),
    Residency: residencyOption,
  };
}

export function ne1040nRadios(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, RadioFieldValue> {
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const statusEntry: readonly [string, RadioFieldValue] = {
    single: ["Single", "Choice1"] as const,
    mfj: ["Married, filing jointly", "Choice2"] as const,
    mfs: ["Married, filing separately", "Choice3"] as const,
    hoh: ["Head of Household", "Choice4"] as const,
    qss: ["Qualifying surviving spouse (QSS)", "Choice5"] as const,
  }[resolveStatus(input)];
  const residencyEntry: readonly [string, RadioFieldValue] =
    residency?.residency === "part_year"
      ? ["3_Partial-year resident", "Choice13"]
      : residency?.residency === "nonresident"
        ? ["3 Type of Return", "Choice14"]
        : ["3_Resident", "Choice12"];
  const radios: Record<string, RadioFieldValue> = { [statusEntry[0]]: statusEntry[1], [residencyEntry[0]]: residencyEntry[1] };
  if (isPrimaryAtLeastAge(input, 65)) radios["2a_65 or older"] = "Choice6";
  if (input.primaryBlind === true) radios["2a_Blind"] = "Choice7";
  if (joint && isSpouseAtLeastAge(input, 65)) radios["2a_Spouse_65 or older"] = "Choice8";
  if (joint && input.spouseBlind === true) radios["2a_Spouse_Blind"] = "Choice9";
  return radios;
}

export function orFilingStatusRadios(
  fieldName: "or-40_p1_33" | "or-40_p2_1" | "or-40_n_p1_35",
  input: TaxReturnInputDraft,
): Record<string, RadioFieldValue> {
  return { [fieldName]: mapStatus(input, { single: "Choice1", mfj: "Choice2", mfs: "Choice3", hoh: "Choice4", qss: "Choice5" }) };
}

export function me1040meRadios(
  input: TaxReturnInputDraft,
  usingItemized: boolean,
  residency?: StateResidency,
): Record<string, RadioFieldValue> {
  const residencyOption =
    residency?.residency === "part_year" ? "Part-year resident" : residency?.residency === "nonresident" ? "Nonresident" : "Resident";
  return {
    radStatus: mapStatus(input, {
      single: "Single",
      mfj: "Married filing jointly",
      mfs: "Married filing seperately",
      hoh: "Qualifying widow(er)",
      qss: "Qualifying surviving spouse",
    }),
    "Residency status": residencyOption,
    "Type of filing": usingItemized ? "Itemized" : "Standard",
  };
}

export function ky740Checkboxes(input: TaxReturnInputDraft): Record<string, string> {
  return { "740FilingStatus": mapStatus(input, { single: "Single", hoh: "Single", mfj: "Joint", qss: "Joint", mfs: "Separate" }) };
}

export function ky740NpCheckboxes(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, string> {
  return {
    "740NPFilingStatus": mapStatus(input, { single: "Single", hoh: "Single", mfj: "Combined", qss: "Combined", mfs: "Joint" }),
    "740NPResidencyStatus": residency?.residency === "part_year" ? "5" : "4",
  };
}
