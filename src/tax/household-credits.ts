import { calculateEarnedIncomeCredit, type EarnedIncomeCreditResult } from "./core/eic.js";
import { calculateForm8863, type Form8863Result } from "./core/form-8863.js";
import { calculateForm8962, type Form8962Result } from "./core/form-8962.js";
import { resolveForm2555MagiContext, resolveTerritoryExclusionMagiContext } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { sumW2Box12CodeByOwner } from "./core/w2-box12-evidence.js";
import type { EngineWarning } from "./guards.js";
import type { ScheduleDSummary } from "./results.js";
import { appliedPtcCoordination, type SeHealthInsuranceResult } from "./se-benefits.js";

interface HouseholdCreditsContext {
  agiCents: number;
  wagesCents: number;
  taxableInterestCents: number;
  taxExemptInterestCents: number;
  ordinaryDividendsCents: number;
  scheduleD: ScheduleDSummary;
  scheduleCNetProfitCents: number;
  scheduleFNetProfitCents?: number;
  deductibleHalfSeTaxCents: number;
  disabilityPensionEarnedIncomeCents?: number;
  scheduleEInvestmentIncomeCents?: number;
}

interface PtcAdjustedIncome {
  agiCents: number;
  socialSecurityGrossCents: number;
  socialSecurityTaxableCents: number;
  seHealthInsurance?: SeHealthInsuranceResult | undefined;
}

interface HouseholdPtcOutcome {
  form8962?: Form8962Result;
  netPremiumTaxCreditCents: number;
  excessAptcRepaymentCents: number;
  warnings: EngineWarning[];
}

interface HouseholdEducationAndEicOutcome {
  form8863?: Form8863Result;
  educationNonrefundableCreditCents: number;
  educationRefundableCreditCents: number;
  earnedIncomeCredit?: EarnedIncomeCreditResult;
  earnedIncomeCreditCents: number;
  warnings: EngineWarning[];
}

export function evaluateForm8962Credits(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  adj: PtcAdjustedIncome,
  taxExemptInterestCents: number,
  math: LineMath,
): HouseholdPtcOutcome {
  if (!input.form8962) {
    return { netPremiumTaxCreditCents: 0, excessAptcRepaymentCents: 0, warnings: [] };
  }
  if (input.primaryClaimable === true) {
    const aptcCents =
      input.form8962.months && input.form8962.months.length > 0
        ? sumSafeCents(input.form8962.months.map((m) => m.aptcCents))
        : (input.form8962.annual?.aptcCents ?? 0);
    return {
      netPremiumTaxCreditCents: 0,
      excessAptcRepaymentCents: 0,
      warnings: [
        {
          code: "FORM_8962_CLAIMABLE_DEPENDENT",
          message:
            aptcCents > 0
              ? "A taxpayer who can be claimed as a dependent cannot claim the Premium Tax Credit under IRC section 36B(c)(1)(D). The person who claims you files Form 8962 to take the PTC and repay any excess APTC; no PTC or repayment is computed on this return."
              : "A taxpayer who can be claimed as a dependent cannot claim the Premium Tax Credit under IRC section 36B(c)(1)(D). No Premium Tax Credit is claimed.",
        },
      ],
    };
  }
  const form2555Magi = resolveForm2555MagiContext(input, math);
  const outcome = calculateForm8962(
    input.form8962,
    params,
    adj.agiCents,
    taxExemptInterestCents,
    math,
    Math.max(0, sumSafeCents([adj.socialSecurityGrossCents, -adj.socialSecurityTaxableCents])),
    form2555Magi.totalSection911AddBackCents,
    appliedPtcCoordination(adj.seHealthInsurance)?.repaymentLimitationCents,
  );
  return {
    form8962: outcome.result,
    netPremiumTaxCreditCents: outcome.result.netPremiumTaxCreditCents,
    excessAptcRepaymentCents: outcome.result.excessAptcRepaymentCents,
    warnings: outcome.warnings,
  };
}

export function evaluateEducationAndEicCredits(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  taxAfterCareCreditCents: number,
  ctx: HouseholdCreditsContext,
  math: LineMath,
): HouseholdEducationAndEicOutcome {
  const warnings: EngineWarning[] = [];
  const form2555Magi = resolveForm2555MagiContext(input, math);
  const claimableDependent = input.primaryClaimable === true || (params.includesSpouseWages && input.spouseClaimable === true);
  let form8863: Form8863Result | undefined;
  if (input.form8863 && claimableDependent) {
    warnings.push({
      code: "EDUCATION_CREDIT_CLAIMABLE_DEPENDENT",
      message:
        "A taxpayer who can be claimed as a dependent cannot claim the American opportunity or lifetime learning credit under IRC section 25A(g)(3). No education credit is claimed.",
    });
  } else if (input.form8863) {
    const territoryAddBackCents = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
    const educationMagiCents = sumSafeCents([ctx.agiCents, form2555Magi.totalSection911AddBackCents, territoryAddBackCents]);
    const ed = calculateForm8863(
      input.form8863,
      params,
      educationMagiCents,
      taxAfterCareCreditCents,
      math,
      form2555Magi.totalSection911AddBackCents,
    );
    form8863 = ed.result;
    warnings.push(...ed.warnings);
  }
  let earnedIncomeCredit: EarnedIncomeCreditResult | undefined;
  const filesForm2555 = form2555Magi.hasSection911Benefit;
  if (input.earnedIncomeCredit && filesForm2555) {
    warnings.push({
      code: "EIC_FORM_2555",
      message:
        "A return that claims the foreign earned income exclusion, foreign housing exclusion, or foreign housing deduction on Form 2555 cannot claim the earned income credit under IRC section 32(c)(1)(C). It is not claimed.",
    });
  } else if (input.earnedIncomeCredit) {
    const primaryCombat = sumW2Box12CodeByOwner(input.w2s, "primary", "Q");
    const spouseCombat = params.includesSpouseWages ? sumW2Box12CodeByOwner(input.w2s, "spouse", "Q") : 0;
    const combatPayCents = math.line(sumSafeCents([primaryCombat, spouseCombat]));
    const scheduleCForEic = !params.includesSpouseWages && input.scheduleCOwner === "spouse" ? 0 : ctx.scheduleCNetProfitCents;
    const medicaidWaiverCents =
      input.includeMedicaidWaiverInEarnedIncome === true
        ? sumSafeCents([
            sumW2Box12CodeByOwner(input.w2s, "primary", "II"),
            params.includesSpouseWages ? sumW2Box12CodeByOwner(input.w2s, "spouse", "II") : 0,
          ])
        : 0;
    const earnedIncomeCents = sumSafeCents([
      ctx.wagesCents,
      ctx.disabilityPensionEarnedIncomeCents ?? 0,
      math.line(medicaidWaiverCents),
      scheduleCForEic,
      ctx.scheduleFNetProfitCents ?? 0,
      -ctx.deductibleHalfSeTaxCents,
    ]);
    const investmentIncomeCents = sumSafeCents([
      ctx.taxableInterestCents,
      ctx.taxExemptInterestCents,
      ctx.ordinaryDividendsCents,
      Math.max(
        0,
        sumSafeCents([ctx.scheduleD.allowableCapitalGainLossCents, -Math.max(0, ctx.scheduleD.form4797Section1231GainLossCents)]),
      ),
      Math.max(0, ctx.scheduleEInvestmentIncomeCents ?? 0),
    ]);
    const childless = input.earnedIncomeCredit.qualifyingChildrenCount === 0;
    const inEicRange = (age: number) => age >= 25 && age < 65;
    const childlessAgeIneligible =
      childless &&
      (params.includesSpouseWages
        ? input.primaryAge !== undefined && input.spouseAge !== undefined && !inEicRange(input.primaryAge) && !inEicRange(input.spouseAge)
        : input.primaryAge !== undefined && !inEicRange(input.primaryAge));
    const eic = calculateEarnedIncomeCredit(
      {
        ...input.earnedIncomeCredit,
        meetsAgeAndResidencyRules: input.earnedIncomeCredit.meetsAgeAndResidencyRules && !childlessAgeIneligible,
        electNontaxableCombatPay: input.includeCombatPayInEarnedIncome ?? input.earnedIncomeCredit.electNontaxableCombatPay,
        canBeClaimedAsDependent: claimableDependent || input.earnedIncomeCredit.canBeClaimedAsDependent,
      },
      params,
      { earnedIncomeCents, combatPayCents, agiCents: ctx.agiCents, investmentIncomeCents },
      math,
    );
    earnedIncomeCredit = eic.result;
    warnings.push(...eic.warnings);
  }
  return {
    form8863,
    educationNonrefundableCreditCents: form8863?.nonrefundableCreditCents ?? 0,
    educationRefundableCreditCents: form8863?.refundableAotcCents ?? 0,
    earnedIncomeCredit,
    earnedIncomeCreditCents: earnedIncomeCredit?.creditCents ?? 0,
    warnings,
  };
}
