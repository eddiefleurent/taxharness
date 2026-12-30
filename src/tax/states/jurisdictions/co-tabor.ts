import { d, includedSsa1099s } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const CO_TABOR_BANDS: Partial<Record<TaxYear, readonly (readonly [maxModifiedAgiDollars: number, perPersonDollars: number])[]>> = {
  2022: [
    [48_000, 153],
    [95_000, 208],
    [151_000, 234],
    [209_000, 285],
    [268_000, 300],
    [Number.POSITIVE_INFINITY, 486],
  ],
  2024: [
    [53_000, 177],
    [105_000, 240],
    [166_000, 277],
    [233_000, 323],
    [302_000, 350],
    [Number.POSITIVE_INFINITY, 565],
  ],
  2025: [
    [52_000, 19],
    [105_000, 25],
    [168_000, 29],
    [233_000, 35],
    [299_000, 37],
    [Number.POSITIVE_INFINITY, 59],
  ],
};

const CO_TABOR_FLAT_2023_CENTS = d(800);

function coTaborPersonEligible(age: number | undefined, hasEmploymentIncome: boolean, hasTaxLiability: boolean): boolean {
  const ageEligible = age !== undefined && age >= 19;
  return ageEligible || hasEmploymentIncome || hasTaxLiability;
}

export function coTaborRefund(
  input: TaxReturnInput,
  federal: StateFederalContext,
  grossTaxCents: number,
  math: Pick<LineMath, "line">,
): { refundCents: number; excludedSsCents: number; taxExemptInterestCents: number } {
  const bands = CO_TABOR_BANDS[input.taxYear];
  const flatCents = input.taxYear === 2023 ? CO_TABOR_FLAT_2023_CENTS : 0;
  if (!bands && !flatCents) return { refundCents: 0, excludedSsCents: 0, taxExemptInterestCents: 0 };
  const grossSsCents = sumSafeCents(includedSsa1099s(input.ssa1099s, isJointSpouseReturn(input)).map((ssa) => ssa.box5NetBenefitsCents));
  const excludedSsCents = math.line(Math.max(0, sumSafeCents([grossSsCents, -(federal.socialSecurityTaxableCents ?? 0)])));
  const taxExemptInterestCents = math.line(
    sumSafeCents([
      ...input.form1099Ints.map((form) => form.box8TaxExemptInterestCents),
      ...input.form1099Divs.map((form) => form.exemptInterestDividendsCents),
    ]),
  );
  const modifiedAgiDollars = Math.floor(sumSafeCents([federal.agiCents, excludedSsCents, taxExemptInterestCents]) / 100 + 0.5);
  const perPersonCents = flatCents > 0 ? flatCents : d(bands?.find(([maxDollars]) => modifiedAgiDollars <= maxDollars)?.[1] ?? 0);
  if (perPersonCents <= 0) return { refundCents: 0, excludedSsCents, taxExemptInterestCents };
  const hasTaxLiability = grossTaxCents > 0;
  const primaryEmployed =
    input.w2s.some((w2) => w2.owner === "primary" && w2.box1WagesCents > 0) ||
    ((input.scheduleCOwner ?? "primary") === "primary" && (input.scheduleCNetProfitCents ?? 0) > 0);
  const spouseEmployed =
    input.w2s.some((w2) => w2.owner === "spouse" && w2.box1WagesCents > 0) ||
    (input.scheduleCOwner === "spouse" && (input.scheduleCNetProfitCents ?? 0) > 0);
  const primaryEligible = coTaborPersonEligible(input.primaryAge, primaryEmployed, hasTaxLiability);
  const spouseEligible = isJointSpouseReturn(input) && coTaborPersonEligible(input.spouseAge, spouseEmployed, hasTaxLiability);
  const eligibleCount = (primaryEligible ? 1 : 0) + (spouseEligible ? 1 : 0);
  return { refundCents: eligibleCount * perPersonCents, excludedSsCents, taxExemptInterestCents };
}
