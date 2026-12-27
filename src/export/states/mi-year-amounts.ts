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
