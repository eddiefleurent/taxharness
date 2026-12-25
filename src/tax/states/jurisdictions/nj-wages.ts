import { evaluateElectiveDeferrals, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import { normalizeBox12Code, type TaxReturnInput, type W2 } from "../../core/schemas.js";
import type { StateFederalContext } from "../types.js";

const NJ_TAXABLE_BOX12_CODES = new Set(["E", "F", "G", "S", "W"]);
const NJ_TAXABLE_PRETAX_DEFERRAL_CODES = new Set(["E", "F", "S"]);

export function njW2WagesCents(w2: W2): number {
  if (w2.state.trim().toUpperCase() === "NJ" && w2.box16StateWagesCents > 0) {
    return w2.box16StateWagesCents;
  }
  const taxableAddbacksCents = sumSafeCents(
    (w2.box12 ?? []).filter((entry) => NJ_TAXABLE_BOX12_CODES.has(normalizeBox12Code(entry.code))).map((entry) => entry.amountCents),
  );
  return sumSafeCents([w2.box1WagesCents, taxableAddbacksCents]);
}

function njAlreadyIncludedExcessCents(input: TaxReturnInput, math: LineMath): number {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const deferrals = evaluateElectiveDeferrals(input, params, math).result;
  if (!deferrals) return 0;
  const ownerOverlap = (owner: "primary" | "spouse", taxableExcessAddBackCents: number): number => {
    if (taxableExcessAddBackCents <= 0) return 0;
    const njTaxablePretaxCents = sumSafeCents(
      input.w2s
        .filter((w2) => (owner === "spouse" ? w2.owner === "spouse" : w2.owner !== "spouse"))
        .flatMap((w2) =>
          (w2.box12 ?? [])
            .filter((entry) => entry.amountCents > 0 && NJ_TAXABLE_PRETAX_DEFERRAL_CODES.has(normalizeBox12Code(entry.code)))
            .map((entry) => entry.amountCents),
        ),
    );
    return Math.min(taxableExcessAddBackCents, math.line(njTaxablePretaxCents));
  };
  return sumSafeCents([
    ownerOverlap("primary", deferrals.primary?.taxableExcessAddBackCents ?? 0),
    ownerOverlap("spouse", deferrals.spouse?.taxableExcessAddBackCents ?? 0),
  ]);
}

export function njWagesCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (input.w2s.length === 0) {
    return math.line(federal.wagesCents);
  }
  const federalBox1Cents = math.line(sumSafeCents(input.w2s.map((w2) => w2.box1WagesCents)));
  const alreadyIncludedExcessCents = njAlreadyIncludedExcessCents(input, math);
  const nonW2FederalWagesCents = Math.max(0, sumSafeCents([federal.wagesCents, -federalBox1Cents, -alreadyIncludedExcessCents]));
  const njW2TotalCents = math.line(sumSafeCents(input.w2s.map(njW2WagesCents)));
  return sumSafeCents([njW2TotalCents, nonW2FederalWagesCents]);
}
