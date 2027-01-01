import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";
import { taxParamsFor } from "./params.js";
import { type FilingStatus, normalizeBox12Code, type TaxReturnInputDraft } from "./schemas.js";

export const SECTION_402G_BOX12_CODES = ["D", "E", "F", "S", "AA", "BB", "H"] as const;
export const SECTION_501C18D_BOX12_CODE = "H";
const SECTION_501C18D_ANNUAL_LIMIT_CENTS = 700_000;

export interface Section501c18dResult {
  contributionsCents: number;
  compensationCents: number;
  compensationLimitCents: number;
  preRoundingDeductionCents: number;
  deductionCents: number;
  schedule1Line24fCents: number;
}

interface Section501c18dExcessSource {
  primary?: { section501c18dExcessCents?: number } | number;
  spouse?: { section501c18dExcessCents?: number } | number;
}

export function evaluateSection501c18d(
  w2s: TaxReturnInputDraft["w2s"],
  includesSpouseWages: boolean,
  math: Pick<LineMath, "applyRationalRate"> & Partial<Pick<LineMath, "line">>,
  section501c18dExcess?: Partial<Record<"primary" | "spouse", number>> | Section501c18dExcessSource,
): Section501c18dResult | undefined {
  const roundLine = math.line ?? ((cents: number) => cents);
  const owners: readonly ("primary" | "spouse")[] = includesSpouseWages ? ["primary", "spouse"] : ["primary"];
  let contributionsCents = 0;
  let compensationCents = 0;
  let compensationLimitCents = 0;
  let rawDeductionCents = 0;
  for (const owner of owners) {
    const employers = new Map<string, { wages: number[]; contributions: number[] }>();
    for (const w2 of w2s ?? []) {
      if (w2.owner !== owner) continue;
      const name = w2.employer.trim().toUpperCase();
      const employer = employers.get(name) ?? { wages: [], contributions: [] };
      employer.wages.push(w2.box1WagesCents);
      for (const entry of w2.box12 ?? []) {
        if (normalizeBox12Code(entry.code) === SECTION_501C18D_BOX12_CODE) employer.contributions.push(entry.amountCents);
      }
      employers.set(name, employer);
    }
    let ownerContributionsCents = 0;
    const eligible: number[] = [];
    for (const employer of employers.values()) {
      const contributions = sumSafeCents(employer.contributions);
      if (contributions === 0) continue;
      ownerContributionsCents = sumSafeCents([ownerContributionsCents, contributions]);
      const compensation = sumSafeCents(employer.wages);
      const limit = math.applyRationalRate(compensation, 1n, 4n);
      contributionsCents = sumSafeCents([contributionsCents, contributions]);
      compensationCents = sumSafeCents([compensationCents, compensation]);
      compensationLimitCents = sumSafeCents([compensationLimitCents, limit]);
      eligible.push(Math.min(contributions, limit));
    }
    const excessEntry = section501c18dExcess?.[owner];
    const ownerExcessCents = typeof excessEntry === "number" ? excessEntry : (excessEntry?.section501c18dExcessCents ?? 0);
    const contributionsAfterExcessCents = Math.max(0, sumSafeCents([ownerContributionsCents, -ownerExcessCents]));
    const ownerDeductionCents = Math.min(sumSafeCents(eligible), SECTION_501C18D_ANNUAL_LIMIT_CENTS, contributionsAfterExcessCents);
    rawDeductionCents = sumSafeCents([rawDeductionCents, ownerDeductionCents]);
  }
  if (contributionsCents === 0) return undefined;
  const deductionCents = roundLine(rawDeductionCents);
  return {
    contributionsCents,
    compensationCents,
    compensationLimitCents,
    preRoundingDeductionCents: rawDeductionCents,
    deductionCents,
    schedule1Line24fCents: deductionCents,
  };
}

export function isCombatPayElectionEnabled(
  input: Pick<TaxReturnInputDraft, "includeCombatPayInEarnedIncome"> & {
    earnedIncomeCredit?: { electNontaxableCombatPay?: boolean } | undefined;
  },
): boolean {
  return (input.includeCombatPayInEarnedIncome ?? input.earnedIncomeCredit?.electNontaxableCombatPay) === true;
}

export function sumW2Box12CodeByOwner(w2s: NonNullable<TaxReturnInputDraft["w2s"]>, owner: "primary" | "spouse", code: string): number {
  return sumSafeCents(
    w2s
      .filter((w2) => w2.owner === owner)
      .flatMap((w2) => (w2.box12 ?? []).filter((entry) => normalizeBox12Code(entry.code) === code).map((entry) => entry.amountCents)),
  );
}

type Box12StatusContext = FilingStatus | Pick<NonNullable<TaxReturnInputDraft>, "filingStatus" | "taxYear" | "qualifyingSurvivingSpouse">;

export function includesSpouseWagesFromStatusContext(context: Box12StatusContext, qualifyingSurvivingSpouse?: boolean): boolean {
  if (typeof context === "string") return context === "mfj" && qualifyingSurvivingSpouse !== true;
  if (context.taxYear) {
    return taxParamsFor(context.taxYear, context.filingStatus ?? "mfj", context.qualifyingSurvivingSpouse === true).includesSpouseWages;
  }
  return (context.filingStatus ?? "mfj") === "mfj" && context.qualifyingSurvivingSpouse !== true;
}

export function hasPositiveW2Box12Code(
  w2s: TaxReturnInputDraft["w2s"],
  status: Box12StatusContext,
  code: string,
  qualifyingSurvivingSpouse?: boolean,
): boolean {
  const includesSpouseWages = includesSpouseWagesFromStatusContext(status, qualifyingSurvivingSpouse);
  return (w2s ?? []).some(
    (w2) =>
      (includesSpouseWages || w2.owner !== "spouse") &&
      w2.box12?.some((entry) => normalizeBox12Code(entry.code) === code && entry.amountCents > 0),
  );
}
