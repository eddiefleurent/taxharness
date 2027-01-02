import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { isMdDependentTaxpayer, type StateReturnResult } from "../../tax/states/client.js";
import { stateLineCents } from "./state-field-map-kit.js";

export type ResolvedFilingStatus = "single" | "mfj" | "mfs" | "hoh" | "qss";

export function resolveCheckboxStatus(input: TaxReturnInputDraft): ResolvedFilingStatus {
  if (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true) return "qss";
  if (input.filingStatus === "mfj") return "mfj";
  if (input.filingStatus === "mfs") return "mfs";
  if (input.filingStatus === "hoh") return "hoh";
  return "single";
}

function isJoint(input: TaxReturnInputDraft): boolean {
  return input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
}

function mapStatus(input: TaxReturnInputDraft, table: Record<ResolvedFilingStatus, string>): string {
  return table[resolveCheckboxStatus(input)];
}

export function nyUsesItemized(input: TaxReturnInputDraft, stateReturn: StateReturnResult, result: TaxCalculationResult): boolean {
  const line34 = stateReturn.lines.find((row) => row.line === "34");
  if (line34) return line34.label.toLowerCase().includes("itemized");
  const taxableCents = stateLineCents(stateReturn, "37") ?? stateReturn.taxableIncomeCents;
  if (taxableCents <= 0) return result.federal.deductionUsed === "itemized";
  const agiCents = stateLineCents(stateReturn, "31") ?? result.federal.agiCents;
  const exemptionCents = 100_000 * (input.federalDependentCredits?.dependents?.length ?? 0);
  const status = resolveCheckboxStatus(input);
  const standardCents =
    status === "single" && input.primaryClaimable === true
      ? 310_000
      : status === "mfj" || status === "qss"
        ? 1_605_000
        : status === "hoh"
          ? 1_120_000
          : 800_000;
  return agiCents - exemptionCents - taxableCents > standardCents;
}

export function mdUsesItemized(stateReturn: StateReturnResult, lineKey: "17" | "505NR 10a"): boolean {
  return (stateReturn.lines.find((row) => row.line === lineKey)?.label ?? "").toLowerCase().includes("itemized");
}

const NY_FILING_STATUS_TABLE: Record<ResolvedFilingStatus, string> = {
  single: "1#20Single",
  mfj: "2#20Married#20Filing#20Joint#20Return#20#28enter#20spouse#90s#20social#20security#20number#20above#29",
  mfs: "3#20Married#20Filing#20Seperate#20Return#20#28enter#20spouse#90s#20social#20security#20number#20above#29",
  hoh: "Head#20of#20Household#20#28with#20qualifying#20person#29",
  qss: "Qualifying#20widow#28er#29#20with#20dependent#20child",
};

export function nyIt201Checkboxes(input: TaxReturnInputDraft, fedItemized: boolean, nyItemized: boolean): Record<string, boolean | string> {
  return {
    Filing_status: mapStatus(input, NY_FILING_STATUS_TABLE),
    Itemized: fedItemized ? "yes" : "no",
    "34Deduction": nyItemized ? "Itemized" : "Standard",
  };
}

export function nyIt203Checkboxes(input: TaxReturnInputDraft, nyItemized: boolean): Record<string, boolean | string> {
  return { "Filing Status": mapStatus(input, NY_FILING_STATUS_TABLE), deduction: nyItemized ? "Itemized" : "Standard" };
}

export function il1040Checkboxes(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, boolean | string> {
  const joint = isJoint(input);
  return {
    filing_status: mapStatus(input, {
      single: "single",
      mfj: "married#20filing#20jointly",
      mfs: "married#20filing#20separately",
      hoh: "head#20of#20household",
      qss: "widowed",
    }),
    residency:
      residency?.residency === "nonresident" ? "nonresident" : residency?.residency === "part_year" ? "part#20year#20resident" : false,
    over_65_you: (input.primaryAge ?? 0) >= 65 || input.obbbDeductions?.primaryAge65OrOlder === true,
    over_65_spouse: joint && ((input.spouseAge ?? 0) >= 65 || input.obbbDeductions?.spouseAge65OrOlder === true),
    blind_you: input.primaryBlind === true,
    blind: joint && input.spouseBlind === true,
    dependent_you: input.primaryClaimable === true,
    dependent_status: joint && input.spouseClaimable === true,
  };
}

export function pa40Checkboxes(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, boolean | string> {
  return {
    "Filing Status": mapStatus(input, { single: "1", hoh: "1", qss: "1", mfj: "2", mfs: "3" }),
    "Residency Status": residency?.residency === "part_year" ? "3" : residency?.residency === "nonresident" ? "2" : "1",
  };
}

export function ohIt1040Checkboxes(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, boolean | string> {
  const resCode = residency?.residency === "part_year" ? "2" : residency?.residency === "nonresident" ? "3" : "1";
  return {
    CHK_FILING_STATUS: mapStatus(input, { single: "1", hoh: "1", qss: "1", mfj: "2", mfs: "3" }),
    CHK_PRIM_RES: resCode,
    CHK_SP_RES: isJoint(input) ? resCode : false,
  };
}

export function md502Checkboxes(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, boolean | string> {
  return {
    "Check Box - 1": mapStatus(input, {
      single: "Single",
      mfj: "Married#20filing#20joint#20return#20or#20spouse#20had#20no#20income",
      mfs: "Married#20filing#20separately",
      hoh: "Head#20of#20household",
      qss: "Surviving#20Spouse#20with#20dependent#20child",
    }),
    "Check Box 34": usingItemized ? "Itemized" : "Standard",
  };
}

export function md502ExemptionCheckboxes(input: TaxReturnInputDraft): Record<string, boolean> {
  const joint = isJoint(input);
  return {
    "Check Box 15": !isMdDependentTaxpayer(input),
    "Check Box 18": joint,
    "Check Box 20": isPrimaryAtLeastAge(input, 65),
    "Check Box 21": joint && isSpouseAtLeastAge(input, 65),
    "B. Check this box if you are blind": input.primaryBlind === true,
    "B. Check this box if your spouse is blind": joint && input.spouseBlind === true,
  };
}

export const MD_505_STANDARD_CHECKBOX = "26. Check here if you are using the STANDARD\u2008DEDUCTION\u2008METHOD";
export const MD_505_ITEMIZED_CHECKBOX = "26b. Check here if you are using the ITEMIZED DEDUCTION\u2008METHOD";
export const MD_505_2026_STANDARD_CHECKBOX = "26. Check here if you are using the STANDARD\u2008DEDUCTION\u2008METHOD 1";
export const MD_505_2026_ITEMIZED_CHECKBOX = "26b. Check here if you are using the ITEMIZED DEDUCTION\u2008METHOD 1";

export function md505Checkboxes(input: TaxReturnInputDraft, usingItemized: boolean): Record<string, boolean | string> {
  const standardBox = input.taxYear >= 2026 ? MD_505_2026_STANDARD_CHECKBOX : MD_505_STANDARD_CHECKBOX;
  const itemizedBox = input.taxYear >= 2026 ? MD_505_2026_ITEMIZED_CHECKBOX : MD_505_ITEMIZED_CHECKBOX;
  return {
    "Check Box 1": mapStatus(input, {
      single: "Single",
      mfj: "Married#20filing#20joint#20return",
      mfs: "Married#20filing#20separately",
      hoh: "Head#20of#20Household",
      qss: "Surviving#20Spouse",
    }),
    [standardBox]: !usingItemized,
    [itemizedBox]: usingItemized,
  };
}

export function wiForm1Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return {
    status: mapStatus(input, {
      single: "Single",
      mfj: "Joint",
      mfs: "Married#20Separate",
      hoh: input.wiMarriedHeadOfHousehold === true ? "Head#20Household#20Married" : "Head#20Household#20NOT#20Married",
      qss: "Head#20Household#20NOT#20Married",
    }),
  };
}

export function wi1NprCheckboxes(input: TaxReturnInputDraft, residency?: StateResidency): Record<string, boolean | string> {
  const resCode = residency?.residency === "part_year" ? "part" : residency?.residency === "full_year" ? "full" : "non";
  return {
    status: mapStatus(input, {
      single: "single",
      mfj: "mfj",
      mfs: "mfs",
      hoh: input.wiMarriedHeadOfHousehold === true ? "Yes" : "hoh",
      qss: "hoh",
    }),
    resident1: resCode,
    residentsp1: isJoint(input) ? resCode : false,
  };
}

export function mnM1NrCheckboxes(residency?: StateResidency): Record<string, boolean | string> {
  const isPartYear = residency?.residency === "part_year";
  return { "Fullyear Nonresident of MN": !isPartYear, PartyearMNResidentFrom: isPartYear };
}

export function utTc40BCheckboxes(residency?: StateResidency): Record<string, boolean | string> {
  const isPartYear = residency?.residency === "part_year";
  return { "40B Nonesidency status": !isPartYear, "40B Residency status": isPartYear };
}

export function ia1040Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return {
    "Filing Status": mapStatus(input, { single: "Single", mfj: "Married#20Joint", mfs: "Married#20Sep", hoh: "Head", qss: "Widow" }),
  };
}

export const OK_511_2026_FILING_STATUS: Readonly<Record<ResolvedFilingStatus, string>> = {
  single: "Filing Status Single",
  mfj: "Filing Status Married Filing Joint Return",
  mfs: "Filing Status Married Filing Separate",
  hoh: "Filing Status Head of Household with Qualifying Person",
  qss: "Filing Status Qualifying Surviving Spouse with Depended Child",
};

export function ok511Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  if (input.taxYear >= 2026) {
    const selected = OK_511_2026_FILING_STATUS[resolveCheckboxStatus(input)];
    return Object.fromEntries(Object.values(OK_511_2026_FILING_STATUS).map((field) => [field, field === selected]));
  }
  return {
    "Filing Status": mapStatus(input, { single: "Single", mfj: "Married#20Joint", mfs: "Married#20Separate", hoh: "HoH", qss: "Widower" }),
  };
}

export function ms80105Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return { "Filing St": mapStatus(input, { mfj: "1", qss: "4", mfs: "3", hoh: "4", single: "5" }) };
}

export function inIt40Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return { "Married Filing Separately": input.filingStatus === "mfs" };
}

export function va760Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return { "Federal Head of household": input.filingStatus === "hoh" };
}

export function va760PyCheckboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return { "Federal head of household  YES": input.filingStatus === "hoh" };
}

export function va763Checkboxes(input: TaxReturnInputDraft): Record<string, boolean | string> {
  return { "Federal head of household YES": input.filingStatus === "hoh" };
}
