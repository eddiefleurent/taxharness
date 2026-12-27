import { sumSafeCents } from "../../tax/core/money.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";

export const NY_IT201_STATE_LINE_FIELDS = {
  taxableStateRefund: "Line25",
  socialSecurity: "Line27",
  usBondInterest: "Line28",
  pensionExclusion: "Line29",
  otherSubtractions: "Line31",
  totalSubtractions: "Line32",
  deduction: "Line34",
  incomeAfterDeduction: "Line35",
  dependentExemptions: "Line36",
} as const;

export const NY_IT203_STATE_LINE_FIELDS = {
  taxableStateRefund: "federal 24 dollars",
  socialSecurity: "federal 26 dollars",
  usBondInterest: "federal 27 dollars",
  pensionExclusion: "federal 28 dollars",
  otherSubtractions: "federal 29 dollars",
  totalSubtractions: "federal 30 dollars",
  federalColumnNyAgi: "32 dollars",
  deduction: "33 dollars",
  incomeAfterDeduction: "34 dollars",
  dependentExemptions: "35 dollars",
  taxBeforeCredits: "38 dollars",
  householdCredit: "39 dollars",
  taxAfterHouseholdCredit: "40 dollars",
  careCredit: "41 dollars",
  taxAfterCareCredit: "42 dollars",
  nyEic: "43 dollars",
  baseTax: "44 dollars",
  percentageNyAmount: "45nys dollars",
  percentageFederalAmount: "45 federal dollars",
  allocatedTax: "46 dollars",
  nonrefundableCredits: "47 dollars",
  taxAfterNonrefundableCredits: "48 dollars",
} as const;

interface SubtractionFields {
  readonly taxableStateRefund: string;
  readonly socialSecurity: string;
  readonly usBondInterest: string;
  readonly pensionExclusion: string;
  readonly otherSubtractions: string;
  readonly totalSubtractions: string;
}

const SUBTRACTION_LINES: Record<"IT-201" | "IT-203", readonly [string, string, string, string, string]> = {
  "IT-201": ["25", "27", "28", "29", "32"],
  "IT-203": ["24", "26", "27", "28", "30"],
};

function applySubtractions(s: StateReturnResult, text: Record<string, string>, form: "IT-201" | "IT-203", fields: SubtractionFields): void {
  const [refundLine, socialSecurityLine, bondLine, pensionLine, totalLine] = SUBTRACTION_LINES[form];
  const named = [
    [fields.taxableStateRefund, stateLineCents(s, refundLine) ?? 0],
    [fields.socialSecurity, stateLineCents(s, socialSecurityLine) ?? 0],
    [fields.usBondInterest, stateLineCents(s, bondLine) ?? 0],
    [fields.pensionExclusion, stateLineCents(s, pensionLine) ?? 0],
  ] as const;
  const totalCents = stateLineCents(s, totalLine) ?? 0;
  const otherCents = sumSafeCents([totalCents, ...named.map(([, cents]) => -cents)]);
  for (const [field, cents] of [...named, [fields.otherSubtractions, otherCents], [fields.totalSubtractions, totalCents]] as const) {
    if (cents > 0) text[field] = wholeDollarDigits(cents);
  }
}

function applyDeductions(
  s: StateReturnResult,
  text: Record<string, string>,
  lines: { agi: string; deduction: string; exemptions: string },
  fields: { deduction: string; incomeAfterDeduction: string; dependentExemptions: string },
): void {
  const deductionCents = stateLineCents(s, lines.deduction);
  if (deductionCents === undefined) return;
  text[fields.deduction] = wholeDollarDigits(deductionCents);
  text[fields.incomeAfterDeduction] = wholeDollarDigits(Math.max(0, sumSafeCents([stateLineCents(s, lines.agi) ?? 0, -deductionCents])));
  const exemptionCents = stateLineCents(s, lines.exemptions) ?? 0;
  if (exemptionCents > 0) text[fields.dependentExemptions] = wholeDollarDigits(exemptionCents);
}

export function applyNyIt201StateLines(s: StateReturnResult, text: Record<string, string>): void {
  applySubtractions(s, text, "IT-201", NY_IT201_STATE_LINE_FIELDS);
  applyDeductions(s, text, { agi: "33", deduction: "34", exemptions: "36" }, NY_IT201_STATE_LINE_FIELDS);
}

export function applyNyIt203StateLines(s: StateReturnResult, text: Record<string, string>, taxAfterCreditsCents: number): void {
  const F = NY_IT203_STATE_LINE_FIELDS;
  applySubtractions(s, text, "IT-203", F);
  applyDeductions(s, text, { agi: "31", deduction: "33", exemptions: "35" }, F);
  const allocatedCents = stateLineCents(s, "46");
  const printed = [
    [F.federalColumnNyAgi, stateLineCents(s, "31")],
    [F.taxBeforeCredits, stateLineCents(s, "38")],
    [F.householdCredit, stateLineCents(s, "39")],
    [F.taxAfterHouseholdCredit, stateLineCents(s, "40")],
    [F.careCredit, stateLineCents(s, "41")],
    [F.taxAfterCareCredit, stateLineCents(s, "42")],
    [F.nyEic, stateLineCents(s, "43")],
    [F.baseTax, stateLineCents(s, "44")],
    [F.percentageNyAmount, stateLineCents(s, "31 NY")],
    [F.percentageFederalAmount, stateLineCents(s, "31")],
    [F.allocatedTax, allocatedCents],
    [F.taxAfterNonrefundableCredits, taxAfterCreditsCents],
  ] as const;
  for (const [field, cents] of printed) if (cents !== undefined) text[field] = wholeDollarDigits(cents);
  const creditCents = sumSafeCents([allocatedCents ?? taxAfterCreditsCents, -taxAfterCreditsCents]);
  if (creditCents > 0) text[F.nonrefundableCredits] = wholeDollarDigits(creditCents);
}
