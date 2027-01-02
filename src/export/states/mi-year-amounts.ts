import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";

export const MI_1040_FIELDS = {
  exemptionCount: "Line 9a Number",
  exemptionAmount: "Line 9a",
  specialExemptionCount: "Line 9b Numbers",
  specialExemption: "Line 9b",
  dependentFilerExemption: "Line 9e",
  exemptionTotal: "Line 9f",
  federalAgi: "Line 10",
  additions: "Line 11",
  totalIncome: "Line 12",
  subtractions: "Line 13",
  incomeSubjectToTax: "Line 14",
  exemptionAllowance: "Line 15",
  taxableIncome: "Line 16",
  tax: "Line 17",
  taxAfterCredits: "Line 21",
  totalTaxLiability: "Line 25",
  federalEitc: "Line 28a",
  michiganEitc: "Line 28b",
  ptetCredit: "Line 30",
  withholding: "Line 31",
  estimatedPayments: "Line 32",
  totalPayments: "Line 34",
  amountOwed: "Line 36",
  overpayment: "Line 37",
  refund: "Line 39",
  singleCheckbox: "Line 7a Single Checkbox",
  jointCheckbox: "Line 7b Checkbox",
  separateCheckbox: "Line 7c Checkbox",
  residentCheckbox: "Line 8a Resident Chceckbox",
  nonresidentCheckbox: "Line 8b Nonresident Checkbox",
  partYearCheckbox: "Line 8c Part-Year Resident",
  dependentCheckbox: "Line 9e Checkbox",
} as const;

const mi1040Fields2026 = {
  exemptionCount: "9a. Number of examptions",
  exemptionAmount: "9a. Number of exemptions multipled by $5900",
  specialExemptionCount: "9b. Number of individuals who qualify for a special exemption",
  specialExemption: "9b. Number of individuals who qualify for a special exemption multiplied by $3500",
  dependentFilerExemption: "9e. Enter amount listed in line 9 Exemptions Note",
  exemptionTotal: "9f. Add lines 9a, 9b, 9c, 9d, and 9e",
  federalAgi: "10. Adjusted Gross Income from US form 1040",
  additions: "11. Additions from Schedule 1, line 10",
  totalIncome: "12. Total. Add lines 10 and 11",
  subtractions: "13. Subtractions from Schedule 1, line 35",
  incomeSubjectToTax: "14. Income subject to tax. Subtract line 13 from line 12. If line 13 is greater, enter zero",
  exemptionAllowance: "15. Exemptions allowance. Enter amount from line 9f or Schedule NR, line 19",
  taxableIncome: "16. Taxable income. Subtract line 15 from line 14. If line 15 is greater, enter zero",
  tax: "17. Tax. Multiply kube 16 by 4.25%",
  taxAfterCredits: "22. Income Tax. Subtract the sums of line 18b, 19b, 20, and 21b from line 17. If negative, enter zero",
  totalTaxLiability: "25. Total Tax Liability. Add lines 22, 23 and 24",
  federalEitc: "28a. Federal Earned income tax credit",
  michiganEitc: "28b. Michigan earned income tax credit. Multiply line 28a by 30%",
  ptetCredit: "30. Credit for allocated share of tax paid by an electing flow-though entity",
  withholding: "31. Michigan taxes withheld from Schedule W, line 7. Include Schedule W",
  estimatedPayments: "32. Estimated tax, extension payments, and previous year credit forward",
  totalPayments: "34. Total refundale credits and payments. Add lines 26, 27, 28b, 29, 30, 31, 32, and 33c",
  amountOwed: "36. Tax Due. If line 34 is less than line 25, subtract line 34 from line 25",
  overpayment: "40. Overpayment. If line 34 is greater than line 25, subtract line 25 from line 34",
  refund: "42. Subtract line 41 from line 40",
  singleCheckbox: "7a. Single filing status",
  jointCheckbox: "7b. Married filing jointly filing status",
  separateCheckbox: "7c. Married filing separately filing status",
  residentCheckbox: "8a. Residency Status- Resident",
  nonresidentCheckbox: "8b. Residency Status- Nonresident",
  partYearCheckbox: "8c. Residency Status- Part-Year Resident",
  dependentCheckbox: "9e. Check if claimed as dependent",
} as const satisfies Record<keyof typeof MI_1040_FIELDS, string>;

const miFieldsByKey2026: Readonly<Partial<Record<string, string>>> = mi1040Fields2026;
const renamedMiFields2026 = new Map<string, string>([
  ...Object.entries(MI_1040_FIELDS).map(([key, field]): [string, string] => [field, miFieldsByKey2026[key] ?? field]),
  ["Line 26", "26. Property Tax Credit. Include MI-1040CR or MI-1040CR-2"],
  ["Line 27", "27. Farmland preservation tax credit. Include MI-1040CR-5"],
  ["Line 29", "29. Michigan Historic Preservation Tax Credit. Include form 3581"],
  ["Line 33a Checkbox", "33a. Check box if oyu had a refund and or credit forward on the original return"],
  ["Line 33b Checkbox", "33b. Check box if you paid with the original return"],
  ["Line 33c", "33c. Enter amount from 33a as a negative amount or amount from line 33b as a positive number"],
  ["Line 38", "41. Credit forward. Amount of line 40 to be credited to your 2027 estimated tax for your 2027 tax return"],
  ["Filer's First Name", "1. Filer's First Name"],
  ["Filer's Last Name", "1. Filer's Last Name"],
  ["FSSN1", "2. Filer SSN_1"],
  ["FSSN2", "2. Filer SSN_2"],
  ["FSSN3", "2. Filer SSN_3"],
  ["Spouse's First Name", "1. Spouse's First Name"],
  ["Spouse's Last Name", "1. Spouse's Last Name"],
  ["SpSSN1", "3. Spouse SSN_1"],
  ["SpSSN2", "3. Spouse SSN_2"],
  ["SpSSN3", "3. Spouse SSN_3"],
  ["Line 7c Spouse Name", "7c. Married filing separately spouse name"],
]);

export function mi1040FieldsForYear(taxYear?: number) {
  return taxYear === 2026 ? mi1040Fields2026 : MI_1040_FIELDS;
}

export function mi1040FieldForYear(field: string, taxYear?: number): string {
  return taxYear === 2026 ? (renamedMiFields2026.get(field) ?? field) : field;
}

export function mi1040TotalDueFieldForYear(taxYear?: number): string {
  return taxYear === 2026 ? "39. Add lines 36, 37, and 38" : MI_1040_FIELDS.amountOwed;
}

const MI_PERSONAL_EXEMPTION_CENTS: Record<number, number> = { 2022: 500_000, 2023: 540_000, 2024: 560_000, 2025: 580_000, 2026: 590_000 };

const MI_SPECIAL_EXEMPTION_CENTS: Record<number, number> = { 2022: 290_000, 2023: 310_000, 2024: 330_000, 2025: 340_000, 2026: 350_000 };

const MI_DEPENDENT_FILER_EXEMPTION_CENTS = 150_000;

export function miExemptionAmounts(input: TaxReturnInputDraft): {
  count: number;
  exemptionCents: number;
  blindSpecialCount: number;
  specialCents: number;
  dependentFilerCents: number;
  allowanceCents: number;
  rateBps: number;
} {
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const claimableFilers = (input.primaryClaimable === true ? 1 : 0) + (joint && input.spouseClaimable === true ? 1 : 0);
  const count = (joint ? 2 : 1) - claimableFilers + (input.federalDependentCredits?.dependents?.length ?? 0);
  const taxYear = input.taxYear ?? 2025;
  const exemptionCents = count * (MI_PERSONAL_EXEMPTION_CENTS[taxYear] ?? MI_PERSONAL_EXEMPTION_CENTS[2025] ?? 580_000);
  const blindSpecialCount = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const specialCents = blindSpecialCount * (MI_SPECIAL_EXEMPTION_CENTS[taxYear] ?? 0);
  const dependentFilerCents = claimableFilers * MI_DEPENDENT_FILER_EXEMPTION_CENTS;
  return {
    count,
    exemptionCents,
    blindSpecialCount,
    specialCents,
    dependentFilerCents,
    allowanceCents: sumSafeCents([exemptionCents, specialCents, dependentFilerCents]),
    rateBps: taxYear === 2023 ? 40_500 : 42_500,
  };
}
