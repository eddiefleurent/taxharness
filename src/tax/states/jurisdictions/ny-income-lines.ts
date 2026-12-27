import type { StateReturnLine } from "../types.js";

type NamedLine = readonly [string, string, number];

interface NyIncomeAmounts {
  stateRefundCents: number;
  socialSecurityCents: number;
  treasuryCents: number;
  pensionExclusionCents: number;
  otherSubtractionsCents: number;
  subtractionsCents: number;
  deductionCents: number;
  usedItemized: boolean;
  exemptionCents: number;
  householdCreditCents: number;
}

const positive = (rows: readonly NamedLine[]): NamedLine[] => rows.filter(([, , cents]) => cents > 0);
const deductionLabel = (usedItemized: boolean): string => (usedItemized ? "New York itemized deduction" : "New York standard deduction");

export function nyIt201IncomeLines(amounts: NyIncomeAmounts, agiCents: number): StateReturnLine[] {
  const rows: readonly NamedLine[] = [
    ...positive([
      ["25", "Taxable refunds of state and local income taxes", amounts.stateRefundCents],
      ["27", "Taxable Social Security benefits", amounts.socialSecurityCents],
    ]),
    ["28", "U.S. Treasury interest subtraction", amounts.treasuryCents],
    ...positive([
      ["29", "Pension and annuity income exclusion", amounts.pensionExclusionCents],
      ["31", "Other New York subtractions (Form IT-225)", amounts.otherSubtractionsCents],
    ]),
    ["33", "New York adjusted gross income", agiCents],
    ["34", deductionLabel(amounts.usedItemized), amounts.deductionCents],
    ...positive([["36", "Dependent exemptions", amounts.exemptionCents]]),
  ];
  return rows.map(([line, label, amountCents]) => ({ line, label, amountCents }));
}

export function nyIt203IncomeLines(amounts: NyIncomeAmounts): { subtractions: NamedLine[]; deductions: NamedLine[]; credits: NamedLine[] } {
  return {
    subtractions: positive([
      ["24", "Taxable refunds of state and local income taxes", amounts.stateRefundCents],
      ["26", "Taxable Social Security benefits", amounts.socialSecurityCents],
      ["27", "U.S. government bond interest", amounts.treasuryCents],
      ["28", "Pension and annuity income exclusion", amounts.pensionExclusionCents],
      ["29", "Other New York subtractions (Form IT-225)", amounts.otherSubtractionsCents],
      ["30", "New York subtractions", amounts.subtractionsCents],
    ]),
    deductions: [
      ["33", deductionLabel(amounts.usedItemized), amounts.deductionCents],
      ...positive([["35", "Dependent exemptions", amounts.exemptionCents]]),
    ],
    credits: positive([["39", "New York State household credit", amounts.householdCreditCents]]),
  };
}
