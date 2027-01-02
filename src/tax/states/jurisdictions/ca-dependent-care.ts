import { computeForm2441RatePercent, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { preObbbaForm2441EligibleExpensesCents } from "../pre-obbba-dependent-care.js";
import type { StateFederalContext } from "../types.js";
import { caCdccMultiplierPercent } from "./ca-helpers.js";
import { caSourcedEarnedIncomeCents } from "./ca-nr-credits.js";

function californiaRatePercent(input: TaxReturnInput, federal: StateFederalContext): number {
  if (input.taxYear < 2026) return federal.form2441CreditRatePercent ?? 0;
  return computeForm2441RatePercent(federal.agiCents, taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus]);
}

export function caChildCareCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  californiaEarnedIncomeCents = Number.MAX_SAFE_INTEGER,
): number {
  const eligibleCents = Math.max(0, Math.min(preObbbaForm2441EligibleExpensesCents(input, federal, math), californiaEarnedIncomeCents));
  const line8Cents = math.applyRationalRate(eligibleCents, BigInt(californiaRatePercent(input, federal)), 100n);
  return math.applyRationalRate(line8Cents, caCdccMultiplierPercent(federal.agiCents), 100n);
}

export function caNonresidentCareEarnedIncomeCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  includesSpouse: boolean,
  math: LineMath,
  prorate: (amountCents: number) => number,
): number {
  const ownerEarnedCents = (owner: "primary" | "spouse", profitCents: number, halfSeTaxCents: number, deemedMonths: number): number => {
    if (deemedMonths > 0) return Number.MAX_SAFE_INTEGER;
    const w2s = input.w2s.filter((w2) => w2.owner === owner);
    const wagesCents = math.line(sumSafeCents(w2s.map((w2) => w2.box1WagesCents)));
    return caSourcedEarnedIncomeCents(w2s, wagesCents, sumSafeCents([wagesCents, profitCents, -halfSeTaxCents]), prorate);
  };
  const primaryCents = ownerEarnedCents(
    "primary",
    federal.primarySeProfitCents ?? 0,
    federal.primaryDeductibleHalfSeTaxCents ?? 0,
    input.dependentCarePrimaryStudentOrDisabledMonths,
  );
  if (!includesSpouse) return primaryCents;
  return Math.min(
    primaryCents,
    ownerEarnedCents(
      "spouse",
      federal.spouseSeProfitCents ?? 0,
      federal.spouseDeductibleHalfSeTaxCents ?? 0,
      input.dependentCareSpouseStudentOrDisabledMonths,
    ),
  );
}
