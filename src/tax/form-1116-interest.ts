import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxBracket } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";

export const FORM_1116_INTEREST_DE_MINIMIS_CENTS = 500_000;

export interface Form1116QdcgInputs {
  foreignQdcgCents: number;
  worldwideNetCapitalGainCents: number;
  ltcgBrackets: readonly TaxBracket[];
  exception?: {
    regularOrdinaryIncomeCents: number;
    ordinaryTop24CeilingCents: number;
    allBasketForeignQdcgCents: number;
    amtOrdinaryCeilingCents: number;
  };
  topRatePercent?: 37 | 28;
  stackingBaseCents?: number;
  worldwide25Cents?: number;
  worldwide28Cents?: number;
  amtRateGroups?: { line17: number; line30: number; line33: number };
}

export interface Form1116CategoryIncome {
  foreignIncomeCents: number;
  relatedExpensesCents?: number;
  grossForeignIncomeCents?: number;
}

export interface AmtForm1116BasketInputs extends Form1116CategoryIncome {
  foreignTaxPaidCents: number;
  priorCarryforwardCents?: number;
  worldwideGrossIncomeCents: number;
  totalGrossForeignIncomeCents?: number;
  foreignAssetsCents?: number;
  worldwideTotalAssetsCents?: number;
  qdcg?: Form1116QdcgInputs;
}

export interface AmtForm1116BasketsInputs {
  passive?: AmtForm1116BasketInputs;
  general?: AmtForm1116BasketInputs;
  foreignBranch?: AmtForm1116BasketInputs;
  section951a?: AmtForm1116BasketInputs;
}

export interface Form1116BasketSummary {
  passiveAllowedCreditCents: number;
  generalAllowedCreditCents: number;
  foreignBranchAllowedCreditCents?: number;
  section951aAllowedCreditCents?: number;
  regularTaxCapCents: number;
  regularTaxCapAppliedCents: number;
}

export type Form1116InterestBasketKey = "passive" | "general" | "foreignBranch" | "section951a";

export interface Form1116ItemizedInterestContext {
  mortgageInterestCents: number;
  investmentInterestCents: number;
  regularMortgageInterestCents?: number;
  regularInvestmentInterestCents?: number;
}

export interface Form1116InterestInputs {
  homeMortgageInterestCents?: number;
  investmentInterestCents?: number;
  totalGrossForeignIncomeCents?: number;
  foreignAssetsCents?: number;
  worldwideTotalAssetsCents?: number;
}

interface Form1116InterestApportionment {
  line4aInterestCents: number;
  line4bInterestCents: number;
}

export function scaleItemizedInterestForSection68(
  rawInterestCents: number,
  section68ReductionCents: number,
  itemizedBeforeSection68Cents: number,
  roundRational: LineMath["roundRational"],
): number {
  const interestCents = Math.max(0, rawInterestCents);
  if (interestCents <= 0 || section68ReductionCents <= 0 || itemizedBeforeSection68Cents <= 0) return interestCents;
  const reductionCents = Math.min(
    interestCents,
    roundRational(BigInt(section68ReductionCents) * BigInt(interestCents), BigInt(itemizedBeforeSection68Cents)),
  );
  return sumSafeCents([interestCents, -reductionCents]);
}

export function apportionForm1116Interest(
  grossForeignIncomeCents: number,
  effectiveGrossIncomeCents: number,
  interest: Form1116InterestInputs | undefined,
  { line, roundRational }: LineMath,
): Form1116InterestApportionment {
  if (!interest) return { line4aInterestCents: 0, line4bInterestCents: 0 };
  const totalGrossForeignIncomeCents = Math.max(grossForeignIncomeCents, line(Math.max(0, interest.totalGrossForeignIncomeCents ?? 0)));
  if (totalGrossForeignIncomeCents <= FORM_1116_INTEREST_DE_MINIMIS_CENTS) {
    return { line4aInterestCents: 0, line4bInterestCents: 0 };
  }
  const homeMortgageInterestCents = line(Math.max(0, interest.homeMortgageInterestCents ?? 0));
  const line4aInterestCents =
    homeMortgageInterestCents > 0 && grossForeignIncomeCents > 0 && effectiveGrossIncomeCents > 0
      ? Math.min(
          homeMortgageInterestCents,
          roundRational(BigInt(homeMortgageInterestCents) * BigInt(grossForeignIncomeCents), BigInt(effectiveGrossIncomeCents)),
        )
      : 0;
  const investmentInterestCents = line(Math.max(0, interest.investmentInterestCents ?? 0));
  const foreignAssetsCents = Math.max(0, interest.foreignAssetsCents ?? 0);
  const worldwideAssetsInputCents = Math.max(0, interest.worldwideTotalAssetsCents ?? 0);
  const effectiveWorldwideAssetsCents = worldwideAssetsInputCents > 0 ? Math.max(foreignAssetsCents, worldwideAssetsInputCents) : 0;
  const line4bInterestCents =
    investmentInterestCents > 0 && foreignAssetsCents > 0 && effectiveWorldwideAssetsCents > 0
      ? Math.min(
          investmentInterestCents,
          roundRational(BigInt(investmentInterestCents) * BigInt(foreignAssetsCents), BigInt(effectiveWorldwideAssetsCents)),
        )
      : 0;
  return { line4aInterestCents, line4bInterestCents };
}

export function basketForeignAssetsCents(input: TaxReturnInput, basket: Form1116InterestBasketKey): number | undefined {
  if (basket === "passive") return input.foreignPassiveAssetsCents;
  if (basket === "general") return input.foreignGeneralAssetsCents;
  if (basket === "foreignBranch") return input.foreignBranchAssetsCents;
  return input.foreignSection951aAssetsCents;
}

export function buildBasketInterestInputs(
  basket: Form1116InterestBasketKey,
  input: TaxReturnInput,
  itemized: Form1116ItemizedInterestContext | undefined,
  totalGrossForeignIncomeCents: number,
): Form1116InterestInputs | undefined {
  if (!itemized) return undefined;
  const homeMortgageInterestCents = itemized.regularMortgageInterestCents ?? itemized.mortgageInterestCents;
  const investmentInterestCents = itemized.regularInvestmentInterestCents ?? itemized.investmentInterestCents;
  if (homeMortgageInterestCents <= 0 && investmentInterestCents <= 0) return undefined;
  const foreignAssetsCents = basketForeignAssetsCents(input, basket);
  return {
    homeMortgageInterestCents,
    investmentInterestCents,
    totalGrossForeignIncomeCents,
    ...(foreignAssetsCents !== undefined && { foreignAssetsCents }),
    ...(input.worldwideTotalAssetsCents !== undefined && { worldwideTotalAssetsCents: input.worldwideTotalAssetsCents }),
  };
}

export function hasIncompleteLine4bAssetInputs(input: TaxReturnInput, activeBaskets: readonly Form1116InterestBasketKey[]): boolean {
  if ((input.worldwideTotalAssetsCents ?? 0) <= 0) return true;
  return activeBaskets.some((basket) => basketForeignAssetsCents(input, basket) === undefined);
}
