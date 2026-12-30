import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import type { StateFederalContext } from "../types.js";

export const OR_FEDERAL_TAX_SUBTRACTION_CAP_CENTS: Record<TaxYear, number> = {
  2022: d(7_250),
  2023: d(7_800),
  2024: d(8_250),
  2025: d(8_500),
  2026: d(8_750),
};

export function orFederalTaxSubtractionBaseCents(federal: StateFederalContext): number {
  return Math.max(
    0,
    sumSafeCents([
      federal.federalIncomeTaxAfterCreditsCents,
      -(federal.earnedIncomeCreditCents ?? 0),
      -(federal.additionalChildTaxCreditCents ?? 0),
      -(federal.educationRefundableCreditCents ?? 0),
      -(federal.adoptionRefundableCreditCents ?? 0),
      -(federal.netPremiumTaxCreditCents ?? 0),
    ]),
  );
}

export function orFederalTaxSubtractionCents(agiCents: number, year: TaxYear, filingStatus: FilingStatus): number {
  const capCents =
    filingStatus === "mfs" ? Math.floor(OR_FEDERAL_TAX_SUBTRACTION_CAP_CENTS[year] / 2) : OR_FEDERAL_TAX_SUBTRACTION_CAP_CENTS[year];
  const splitSchedule = filingStatus === "single" || filingStatus === "mfs";
  const thresholdCents = splitSchedule ? d(125_000) : d(250_000);
  if (agiCents < thresholdCents) return capCents;
  const bandCents = splitSchedule ? d(5_000) : d(10_000);
  const band = Math.floor((agiCents - thresholdCents) / bandCents) + 1;
  if (band >= 5) return 0;
  return Math.max(0, capCents - band * Math.floor(capCents / 5));
}
