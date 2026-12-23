import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const MD_PENSION_EXCLUSION_MAX_CENTS: Record<TaxYear, number> = {
  2022: d(34_300),
  2023: d(36_200),
  2024: d(39_500),
  2025: d(41_200),
  2026: d(40_600),
};

function mdPensionExclusionForOwner(qualifyingPensionCents: number, grossSsCents: number, eligible: boolean, taxYear: TaxYear): number {
  if (!eligible || qualifyingPensionCents <= 0) return 0;
  return Math.min(qualifyingPensionCents, Math.max(0, sumSafeCents([MD_PENSION_EXCLUSION_MAX_CENTS[taxYear], -grossSsCents])));
}

export function mdPensionExclusionCents(input: TaxReturnInput, federal: StateFederalContext): number {
  const isJoint = isJointSpouseReturn(input);
  const grossSsByOwner = (["primary", "spouse"] as const).map((owner) =>
    Math.max(
      0,
      sumSafeCents(
        includedSsa1099s(input.ssa1099s, isJoint)
          .filter((ssa) => (ssa.recipient ?? "primary") === owner)
          .map((ssa) => ssa.box5NetBenefitsCents),
      ),
    ),
  );
  return sumSafeCents([
    mdPensionExclusionForOwner(
      federal.primaryTaxableNonIraPensionCents ?? 0,
      grossSsByOwner[0] ?? 0,
      isPrimaryAtLeastAge(input, 65),
      input.taxYear,
    ),
    isJoint
      ? mdPensionExclusionForOwner(
          federal.spouseTaxableNonIraPensionCents ?? 0,
          grossSsByOwner[1] ?? 0,
          isSpouseAtLeastAge(input, 65),
          input.taxYear,
        )
      : 0,
  ]);
}
