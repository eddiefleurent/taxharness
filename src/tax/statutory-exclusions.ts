import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { StatutoryExclusionsInput } from "./core/schemas.js";

export interface StatutoryExclusionsResult {
  personalInjurySettlementCents: number;
  personalInjuryPunitiveOrInterestCents: number;
  vaDisabilityPayCents: number;
  fosterCarePaymentsCents: number;
  accountablePlanTravelStipendsCents: number;
  cardRewardsAndMilesCents: number;
  nonPurchaseBankOrReferralBonusCents: number;
  totalExcludedReceiptsCents: number;
  schedule1ExclusionAdjustmentCents: number;
  reportedInTaxableIncome: boolean;
}

export function evaluateStatutoryExclusions(
  input: StatutoryExclusionsInput | undefined,
  math: LineMath,
): { result: StatutoryExclusionsResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const { line } = math;
  const personalInjurySettlementCents = line(input.personalInjurySettlementCents);
  const personalInjuryPunitiveOrInterestCents = line(input.personalInjuryPunitiveOrInterestCents);
  const vaDisabilityPayCents = line(input.vaDisabilityPayCents);
  const fosterCarePaymentsCents = line(input.fosterCarePaymentsCents);
  const accountablePlanTravelStipendsCents = line(input.accountablePlanTravelStipendsCents);
  const cardRewardsAndMilesCents = line(input.cardRewardsAndMilesCents);
  const nonPurchaseBankOrReferralBonusCents = line(input.nonPurchaseBankOrReferralBonusCents);
  const totalExcludedReceiptsCents = sumSafeCents([
    personalInjurySettlementCents,
    vaDisabilityPayCents,
    fosterCarePaymentsCents,
    accountablePlanTravelStipendsCents,
    cardRewardsAndMilesCents,
  ]);
  if (totalExcludedReceiptsCents === 0 && personalInjuryPunitiveOrInterestCents === 0 && nonPurchaseBankOrReferralBonusCents === 0) {
    return undefined;
  }

  const warnings: EngineWarning[] = [];
  const schedule1ExclusionAdjustmentCents =
    input.reportedInTaxableIncome && totalExcludedReceiptsCents > 0 ? -totalExcludedReceiptsCents : 0;
  if (input.reportedInTaxableIncome && totalExcludedReceiptsCents > 0) {
    const items: string[] = [];
    if (personalInjurySettlementCents > 0)
      items.push(`personal injury settlement (${formatUsd(personalInjurySettlementCents)}, IRC 104(a)(2))`);
    if (vaDisabilityPayCents > 0) items.push(`VA disability pay (${formatUsd(vaDisabilityPayCents)}, IRC 104(a)(4))`);
    if (fosterCarePaymentsCents > 0) items.push(`qualified foster care payments (${formatUsd(fosterCarePaymentsCents)}, IRC 131)`);
    if (accountablePlanTravelStipendsCents > 0) {
      items.push(`accountable-plan travel stipends (${formatUsd(accountablePlanTravelStipendsCents)}, IRC 62(c))`);
    }
    if (cardRewardsAndMilesCents > 0) {
      items.push(`purchase-rebate card rewards/miles (${formatUsd(cardRewardsAndMilesCents)}, Ann. 2002-18)`);
    }
    warnings.push({
      code: "STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE",
      message: `Subtracted ${formatUsd(totalExcludedReceiptsCents)} of statutory tax-free receipts on Schedule 1 because reportedInTaxableIncome is true: ${items.join("; ")}. Confirm these receipts were included in gross income before filing.`,
    });
  }
  if (personalInjuryPunitiveOrInterestCents > 0) {
    warnings.push({
      code: "STATUTORY_EXCLUSION_TAXABLE_COMPONENT",
      message: `Punitive damages and post-judgment interest (${formatUsd(personalInjuryPunitiveOrInterestCents)}) are taxable even when arising from a personal physical injury settlement (IRC 104(a)(2)); confirm they are reported in taxable income.`,
    });
  }
  if (nonPurchaseBankOrReferralBonusCents > 0) {
    warnings.push({
      code: "STATUTORY_EXCLUSION_TAXABLE_COMPONENT",
      message: `Non-purchase bank or referral bonuses (${formatUsd(nonPurchaseBankOrReferralBonusCents)}) are generally taxable income (Form 1099-INT or 1099-MISC), unlike purchase-rebate card rewards under Announcement 2002-18.`,
    });
  }

  return {
    result: {
      personalInjurySettlementCents,
      personalInjuryPunitiveOrInterestCents,
      vaDisabilityPayCents,
      fosterCarePaymentsCents,
      accountablePlanTravelStipendsCents,
      cardRewardsAndMilesCents,
      nonPurchaseBankOrReferralBonusCents,
      totalExcludedReceiptsCents,
      schedule1ExclusionAdjustmentCents,
      reportedInTaxableIncome: input.reportedInTaxableIncome,
    },
    warnings,
  };
}
