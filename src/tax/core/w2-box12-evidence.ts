import { sumSafeCents } from "./money.js";
import { taxParamsFor } from "./params.js";
import { type FilingStatus, normalizeBox12Code, type TaxReturnInputDraft } from "./schemas.js";

export const SECTION_402G_BOX12_CODES = ["D", "E", "F", "S", "AA", "BB", "H"] as const;
export const SECTION_501C18D_BOX12_CODE = "H";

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
