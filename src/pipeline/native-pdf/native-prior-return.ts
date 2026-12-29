import type { NormalizedPage } from "../../ai/index.js";
import { containsUnmaskedTin } from "../../redaction/index.js";
import type { PriorYearReturnSummary } from "../../tax/prior-return-summary.js";

const PRIOR_1040_VARIANTS = new Set(["1040", "1040-sr"]);

function isAllowedPrior1040Variant(variant: string | null | undefined): boolean {
  return variant === undefined || variant === null || PRIOR_1040_VARIANTS.has(variant);
}

export function isNativePriorYear1040Candidate(page: NormalizedPage | undefined, filingTaxYear: number): boolean {
  const prior = page?.priorYearForm1040;
  if (!prior || !isAllowedPrior1040Variant(prior.variant)) return false;
  return page.taxYear == null || page.taxYear < filingTaxYear;
}

export function isInvalidPriorYear1040TaxYear(page: NormalizedPage | undefined, filingTaxYear: number): boolean {
  const prior = page?.priorYearForm1040;
  if (!prior || !isAllowedPrior1040Variant(prior.variant)) return false;
  return page.taxYear != null && page.taxYear >= filingTaxYear;
}

export function collectDocumentPriorTaxYears(entries: ReadonlyArray<{ page: NormalizedPage }>, filingTaxYear: number): Set<number> {
  const years = new Set<number>();
  for (const { page } of entries) {
    const prior = page.priorYearForm1040;
    if (!prior || !isAllowedPrior1040Variant(prior.variant)) continue;
    if (page.taxYear != null && page.taxYear < filingTaxYear) years.add(page.taxYear);
  }
  return years;
}

export function nativePriorReturnSummary(
  page: NormalizedPage,
  filingTaxYear: number,
  fallbackPriorTaxYear?: number,
): PriorYearReturnSummary | undefined {
  const prior = page.priorYearForm1040;
  if (!prior) return undefined;
  if (!isAllowedPrior1040Variant(prior.variant)) return undefined;
  const priorTaxYear = page.taxYear ?? fallbackPriorTaxYear;
  if (priorTaxYear === undefined || priorTaxYear >= filingTaxYear) return undefined;
  const carry = (cents: number | undefined) => Math.abs(cents ?? 0);
  const shortTermLossCarryforwardCents = carry(prior.shortTermLossCarryforwardCents);
  const longTermLossCarryforwardCents = carry(prior.longTermLossCarryforwardCents);
  return {
    source: "native_pdf",
    priorTaxYear,
    ...(prior.filingStatus ? { filingStatus: prior.filingStatus } : {}),
    ...(prior.dependentCount !== undefined && prior.dependentCount !== null ? { dependentCount: prior.dependentCount } : {}),
    ...(prior.adjustedGrossIncomeCents !== undefined ? { agiCents: prior.adjustedGrossIncomeCents } : {}),
    ...(prior.totalTaxCents !== undefined && prior.totalTaxCents >= 0 ? { totalTaxCents: prior.totalTaxCents } : {}),
    shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents,
    qbiLossCarryforwardCents: carry(prior.qbiLossCarryforwardCents),
    charitableCarryoverCents: carry(prior.charitableCarryoverCents),
    detectedPayers: (prior.detectedPayers ?? []).filter(
      (payer): payer is string => typeof payer === "string" && payer.trim().length > 0 && !containsUnmaskedTin(payer),
    ),
    hadBrokerage:
      prior.hadBrokerage === true ||
      (prior.capitalGainOrLossCents ?? 0) !== 0 ||
      shortTermLossCarryforwardCents > 0 ||
      longTermLossCarryforwardCents > 0,
    hadBankInterest: prior.hadBankInterest === true || (prior.taxableInterestCents ?? 0) > 0,
    hadSideGig: prior.hadSideGig === true,
    hadRetirement:
      prior.hadRetirement === true || (prior.retirementDistributionsCents !== undefined && prior.retirementDistributionsCents !== 0),
  };
}
