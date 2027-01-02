import { type AbleJurisdiction, HEALTH_GIVING_PARAMS } from "./health-giving-params.js";
import { sumSafeCents } from "./money.js";
import type { TaxYear } from "./tax-year.js";

export function ltcAnnualCapForAgeCents(taxYear: TaxYear, age: number | undefined): number {
  const caps = HEALTH_GIVING_PARAMS[taxYear].ltcAgeCaps;
  if (age === undefined || age <= 40) return caps.age40OrUnderCents;
  if (age <= 50) return caps.age41To50Cents;
  if (age <= 60) return caps.age51To60Cents;
  if (age <= 70) return caps.age61To70Cents;
  return caps.ageOver70Cents;
}

export function capLtcPremiumsCents(
  premiumsPaidCents: number,
  age: number | undefined,
  taxYear: TaxYear,
  qualifiedContract = true,
  priorUsedCapCents = 0,
): { annualCapCents: number; remainingCapCents: number; allowedCents: number; disallowedCents: number } {
  const paid = Math.max(0, premiumsPaidCents);
  const annualCapCents = ltcAnnualCapForAgeCents(taxYear, age);
  if (!qualifiedContract || paid <= 0) {
    return {
      annualCapCents,
      remainingCapCents: Math.max(0, sumSafeCents([annualCapCents, -priorUsedCapCents])),
      allowedCents: 0,
      disallowedCents: paid,
    };
  }
  const remainingCapCents = Math.max(0, sumSafeCents([annualCapCents, -Math.max(0, priorUsedCapCents)]));
  const allowedCents = Math.min(paid, remainingCapCents);
  const disallowedCents = sumSafeCents([paid, -allowedCents]);
  return { annualCapCents, remainingCapCents, allowedCents, disallowedCents };
}

export function ablePovertyLineCapCents(taxYear: TaxYear, jurisdiction: AbleJurisdiction = "contiguous"): number {
  const table = HEALTH_GIVING_PARAMS[taxYear].ablePovertyLine;
  if (jurisdiction === "alaska") return table.alaskaCents;
  if (jurisdiction === "hawaii") return table.hawaiiCents;
  return table.contiguousCents;
}
