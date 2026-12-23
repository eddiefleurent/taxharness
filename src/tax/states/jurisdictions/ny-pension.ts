import type { EngineWarning } from "../../core/engine-warning.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../joint-spouse.js";

const NY_PENSION_EXCLUSION_CAP_CENTS = d(20_000);

const NY_PENSION_AGE_WARNING: EngineWarning = {
  code: "NY_PENSION_EXCLUSION_AGE_CHECK",
  message:
    "NY pension and annuity exclusion (Form IT-201, line 29) requires age 59½ or older; enter age or confirm eligibility because integer ages under 60 are not auto-excluded.",
};

function nyOwnedPensionCents(input: TaxReturnInput, owner: "primary" | "spouse"): number {
  return sumSafeCents(
    input.form1099Rs
      .filter((form) => form.recipientUnderAge59Half !== true && form.box2bTaxableAmountNotDetermined !== true)
      .filter((form) => (owner === "spouse" ? form.owner === "spouse" : form.owner !== "spouse"))
      .map((form) => form.box2aTaxableAmountCents ?? 0),
  );
}

export function nyPensionAnnuityExclusionCents(input: TaxReturnInput, federalTaxableRetirementCents: number): number {
  const primaryCents = isPrimaryAtLeastAge(input, 60) ? Math.min(NY_PENSION_EXCLUSION_CAP_CENTS, nyOwnedPensionCents(input, "primary")) : 0;
  const spouseCents =
    isJointSpouseReturn(input) && isSpouseAtLeastAge(input, 60)
      ? Math.min(NY_PENSION_EXCLUSION_CAP_CENTS, nyOwnedPensionCents(input, "spouse"))
      : 0;
  return Math.min(Math.max(0, federalTaxableRetirementCents), sumSafeCents([primaryCents, spouseCents]));
}

export function nyPensionExclusionWarnings(input: TaxReturnInput, exclusionCents: number): EngineWarning[] {
  if (exclusionCents > 0 || input.form1099Rs.length === 0) return [];
  const primaryUnverified = nyOwnedPensionCents(input, "primary") > 0 && !isPrimaryAtLeastAge(input, 60);
  const spouseUnverified = isJointSpouseReturn(input) && nyOwnedPensionCents(input, "spouse") > 0 && !isSpouseAtLeastAge(input, 60);
  return primaryUnverified || spouseUnverified ? [NY_PENSION_AGE_WARNING] : [];
}
