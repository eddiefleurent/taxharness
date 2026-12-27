import { z } from "zod";
import type { EngineWarning } from "./engine-warning.js";
import {
  applicableFigureBpsFor,
  FORM_8962_REGIONS,
  FORM_8962_STATUS_RULES,
  FORM_8962_YEAR_PARAMS,
  type Form8962Region,
  repaymentCapCentsFor,
} from "./form-8962-params.js";
import type { LineMath } from "./line-math.js";
import { expectDefined, sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./return-tax-params.js";
import { AlternativeMarriageYearSchema, NonNegativeCentsSchema, SharedPolicyAllocationSchema } from "./schemas-forms.js";

const Form8962MonthSchema = z.object({
  enrollmentPremiumsCents: NonNegativeCentsSchema,
  slcspCents: NonNegativeCentsSchema,
  aptcCents: NonNegativeCentsSchema,
});
export type Form8962Month = z.infer<typeof Form8962MonthSchema>;

export const Form8962InputSchema = z.object({
  familySize: z.number().int().min(1).max(20),
  region: z.enum(FORM_8962_REGIONS).default("contiguous"),
  annual: Form8962MonthSchema.optional(),
  months: z.array(Form8962MonthSchema).min(1).max(12).optional(),
  dependentModifiedAgiCents: NonNegativeCentsSchema.default(0),
  mfsDomesticAbuseOrAbandonmentException: z.boolean().default(false),
  sharedPolicyAllocation: z.boolean().default(false),
  sharedPolicyAllocations: z.array(SharedPolicyAllocationSchema).min(1).max(12).optional(),
  alternativeMarriageCalculation: z.boolean().default(false),
  alternativeMarriageYear: AlternativeMarriageYearSchema.optional(),
});
export type Form8962Input = z.infer<typeof Form8962InputSchema>;

export interface Form8962Result {
  familySize: number;
  region: Form8962Region;
  householdIncomeCents: number;
  fplCents: number;
  fplPercent: number;
  eligible: boolean;
  mfsIneligible: boolean;
  cliffIneligible: boolean;
  applicableFigureBps: number | null;
  annualContributionCents: number;
  monthlyContributionCents: number;
  totalEnrollmentPremiumsCents: number;
  totalSlcspCents: number;
  totalPtcCents: number;
  totalAptcCents: number;
  netPremiumTaxCreditCents: number;
  excessAptcCents: number;
  repaymentCapCents: number | null;
  excessAptcRepaymentCents: number;
  sharedPolicyAllocationApplied?: boolean;
  alternativeMarriageYearPtcCents?: number;
  alternativeMarriageYearUsed?: boolean;
  months?: Form8962MonthResult[];
}

interface Form8962MonthResult {
  enrollmentPremiumsCents: number;
  slcspCents: number;
  contributionCents: number;
  assistanceCents: number;
  ptcCents: number;
  aptcCents: number;
}

function contributionForIncome(
  incomeCents: number,
  familySize: number,
  params: ReturnTaxParams,
  region: Form8962Region,
  math: LineMath,
): { monthlyContributionCents: number; fplPercent: number; eligible: boolean } {
  const guide = FORM_8962_YEAR_PARAMS[params.taxYear].fpl[region];
  const fplCents = sumSafeCents([guide.baseCents, (familySize - 1) * guide.incrementCents]);
  const positive = Math.max(0, incomeCents);
  const fplPercent = BigInt(positive) > BigInt(fplCents) * 4n ? 401 : Number((BigInt(positive) * 100n) / BigInt(fplCents));
  const bps = applicableFigureBpsFor(params.taxYear, fplPercent);
  const eligible = bps !== null && fplPercent >= 100;
  const annual = bps !== null && positive > 0 ? math.applyRationalRate(positive, BigInt(bps), 10_000n) : 0;
  return { monthlyContributionCents: math.roundRational(BigInt(annual), 12n), fplPercent, eligible };
}

function periodPtcCents(enrollmentCents: number, slcspCents: number, contributionCents: number, eligible: boolean): number {
  if (!eligible || slcspCents <= 0) {
    return 0;
  }
  const maxAssistanceCents = Math.max(0, sumSafeCents([slcspCents, -contributionCents]));
  return Math.min(enrollmentCents, maxAssistanceCents);
}

export function calculateForm8962(
  input: Form8962Input,
  params: ReturnTaxParams,
  agiCents: number,
  taxExemptInterestCents: number,
  math: LineMath,
  nontaxableSocialSecurityCents = 0,
  section911AddBackCents = 0,
  repaymentLimitationCents?: number | null,
): { result: Form8962Result; warnings: EngineWarning[] } {
  const warnings: EngineWarning[] = [];
  const yearParams = FORM_8962_YEAR_PARAMS[params.taxYear];
  const statusRule = FORM_8962_STATUS_RULES[params.filingStatus];
  const fplGuide = yearParams.fpl[input.region];
  const fplCents = sumSafeCents([fplGuide.baseCents, (input.familySize - 1) * fplGuide.incrementCents]);
  const householdIncomeCents = sumSafeCents([
    math.line(agiCents),
    math.line(taxExemptInterestCents),
    math.line(nontaxableSocialSecurityCents),
    math.line(section911AddBackCents),
    math.line(input.dependentModifiedAgiCents),
  ]);
  const positiveIncomeCents = Math.max(0, householdIncomeCents);
  const fplPercent =
    BigInt(positiveIncomeCents) > BigInt(fplCents) * 4n ? 401 : Number((BigInt(positiveIncomeCents) * 100n) / BigInt(fplCents));

  const mfsIneligible = !statusRule.eligibleByDefault && !input.mfsDomesticAbuseOrAbandonmentException;
  const cliffIneligible = yearParams.has400Cliff && fplPercent === 401;
  const advanceAptcCents =
    input.months && input.months.length > 0
      ? sumSafeCents(input.months.map((month) => math.line(month.aptcCents)))
      : math.line(input.annual?.aptcCents ?? 0);
  const eligible = !mfsIneligible && !cliffIneligible && (fplPercent >= 100 || advanceAptcCents > 0);

  const table5CapCents = repaymentCapCentsFor(params.taxYear, statusRule.repaymentCapTier, fplPercent);
  const repaymentCapCents = repaymentLimitationCents === undefined ? table5CapCents : repaymentLimitationCents;
  if (mfsIneligible) {
    warnings.push({
      code: "FORM_8962_MFS_INELIGIBLE",
      message:
        repaymentCapCents !== null
          ? "Married filing separately is ineligible for the Premium Tax Credit without the domestic abuse or spousal abandonment exception. Advance PTC must be repaid, subject to the Table 5 repayment limitation below 400% FPL."
          : "Married filing separately is ineligible for the Premium Tax Credit without the domestic abuse or spousal abandonment exception. Advance PTC must be repaid in full; no Table 5 repayment cap applies.",
    });
  }

  const applicableFigureBps = applicableFigureBpsFor(params.taxYear, fplPercent);
  const annualContributionCents =
    applicableFigureBps !== null && positiveIncomeCents > 0
      ? math.applyRationalRate(positiveIncomeCents, BigInt(applicableFigureBps), 10_000n)
      : 0;
  const monthlyContributionCents = math.roundRational(BigInt(annualContributionCents), 12n);

  let totalEnrollmentPremiumsCents = 0;
  let totalSlcspCents = 0;
  let totalPtcCents = 0;
  let totalAptcCents = 0;

  let sharedPolicyAllocationApplied = false;
  let alternativeMarriageYearPtcCents: number | undefined;
  let alternativeMarriageYearUsed = false;
  let monthResults: Form8962MonthResult[] | undefined;
  const partVEligible = params.includesSpouseWages && !params.isQualifyingSurvivingSpouse;
  const allocMonths = (input.sharedPolicyAllocations ?? []).map((a) => a.month);
  if (new Set(allocMonths).size !== allocMonths.length) {
    warnings.push({
      code: "FORM_8962_SHARED_ALLOCATION_DUPLICATE_MONTH",
      message: "Form 8962 Part IV shared policy allocations contain duplicate months. Provide exactly one allocation per month.",
    });
  }
  if (input.months && input.months.length > 0) {
    const enrollments: number[] = [];
    const slcsps: number[] = [];
    const ptcs: number[] = [];
    const aptcs: number[] = [];
    const altPtcs: number[] = [];
    const alt = partVEligible ? input.alternativeMarriageYear : undefined;
    const taxpayerAlt = alt
      ? contributionForIncome(math.line(alt.taxpayerPreMarriageMagiCents), alt.taxpayerPreMarriageFamilySize, params, input.region, math)
      : undefined;
    const spouseAlt = alt
      ? contributionForIncome(math.line(alt.spousePreMarriageMagiCents), alt.spousePreMarriageFamilySize, params, input.region, math)
      : undefined;
    input.months.forEach((month, index) => {
      const allocation = input.sharedPolicyAllocations?.find((entry) => entry.month === index + 1);
      const allocated = (cents: number) =>
        allocation ? math.applyRationalRate(math.line(cents), BigInt(allocation.taxpayerAllocationBps), 10_000n) : math.line(cents);
      if (allocation) sharedPolicyAllocationApplied = true;
      const enrollment = allocated(month.enrollmentPremiumsCents);
      const slcsp = allocated(month.slcspCents);
      const aptc = allocated(month.aptcCents);
      enrollments.push(enrollment);
      slcsps.push(slcsp);
      aptcs.push(aptc);
      const standardPtc = periodPtcCents(enrollment, slcsp, monthlyContributionCents, eligible);
      ptcs.push(standardPtc);
      if (alt && taxpayerAlt && spouseAlt) {
        if (index + 1 < alt.marriageMonth) {
          const taxEnroll = math.applyRationalRate(enrollment, 1n, 2n);
          const taxSlcsp = math.applyRationalRate(slcsp, 1n, 2n);
          altPtcs.push(
            sumSafeCents([
              periodPtcCents(taxEnroll, taxSlcsp, taxpayerAlt.monthlyContributionCents, taxpayerAlt.eligible),
              periodPtcCents(
                sumSafeCents([enrollment, -taxEnroll]),
                sumSafeCents([slcsp, -taxSlcsp]),
                spouseAlt.monthlyContributionCents,
                spouseAlt.eligible,
              ),
            ]),
          );
        } else {
          altPtcs.push(standardPtc);
        }
      }
    });
    totalEnrollmentPremiumsCents = sumSafeCents(enrollments);
    totalSlcspCents = sumSafeCents(slcsps);
    totalPtcCents = sumSafeCents(ptcs);
    totalAptcCents = sumSafeCents(aptcs);
    if (altPtcs.length > 0) {
      alternativeMarriageYearPtcCents = sumSafeCents(altPtcs);
      if (totalPtcCents < totalAptcCents && alternativeMarriageYearPtcCents > totalPtcCents) {
        totalPtcCents = Math.min(alternativeMarriageYearPtcCents, totalAptcCents);
        alternativeMarriageYearUsed = true;
      }
    }
    monthResults = enrollments.map((enrollment, i) => {
      const slcsp = expectDefined(slcsps[i]);
      const aptc = expectDefined(aptcs[i]);
      const effectivePtc = expectDefined((alternativeMarriageYearUsed ? altPtcs : ptcs)[i]);
      const standardAssistance = Math.max(0, sumSafeCents([slcsp, -monthlyContributionCents]));
      const assistance = alternativeMarriageYearUsed && effectivePtc < enrollment ? effectivePtc : standardAssistance;
      const contribution =
        alternativeMarriageYearUsed && effectivePtc < enrollment
          ? Math.max(0, sumSafeCents([slcsp, -assistance]))
          : monthlyContributionCents;
      return {
        enrollmentPremiumsCents: enrollment,
        slcspCents: slcsp,
        contributionCents: contribution,
        assistanceCents: assistance,
        ptcCents: effectivePtc,
        aptcCents: aptc,
      };
    });
  } else if (input.annual) {
    totalEnrollmentPremiumsCents = math.line(input.annual.enrollmentPremiumsCents);
    totalSlcspCents = math.line(input.annual.slcspCents);
    totalAptcCents = math.line(input.annual.aptcCents);
    totalPtcCents = periodPtcCents(totalEnrollmentPremiumsCents, totalSlcspCents, annualContributionCents, eligible);
    monthResults = [
      {
        enrollmentPremiumsCents: totalEnrollmentPremiumsCents,
        slcspCents: totalSlcspCents,
        contributionCents: annualContributionCents,
        assistanceCents: Math.max(0, sumSafeCents([totalSlcspCents, -annualContributionCents])),
        ptcCents: totalPtcCents,
        aptcCents: totalAptcCents,
      },
    ];
  }

  let netPremiumTaxCreditCents = 0;
  let excessAptcCents = 0;
  let excessAptcRepaymentCents = 0;

  if (totalPtcCents >= totalAptcCents) {
    netPremiumTaxCreditCents = sumSafeCents([totalPtcCents, -totalAptcCents]);
  } else {
    excessAptcCents = sumSafeCents([totalAptcCents, -totalPtcCents]);
    excessAptcRepaymentCents = repaymentCapCents !== null ? Math.min(excessAptcCents, repaymentCapCents) : excessAptcCents;
  }

  return {
    result: {
      familySize: input.familySize,
      region: input.region,
      householdIncomeCents,
      fplCents,
      fplPercent,
      eligible,
      mfsIneligible,
      cliffIneligible,
      applicableFigureBps,
      annualContributionCents,
      monthlyContributionCents,
      totalEnrollmentPremiumsCents,
      totalSlcspCents,
      totalPtcCents,
      totalAptcCents,
      netPremiumTaxCreditCents,
      excessAptcCents,
      repaymentCapCents,
      excessAptcRepaymentCents,
      ...(sharedPolicyAllocationApplied ? { sharedPolicyAllocationApplied } : {}),
      ...(monthResults ? { months: monthResults } : {}),
      ...(alternativeMarriageYearPtcCents !== undefined && { alternativeMarriageYearPtcCents, alternativeMarriageYearUsed }),
    },
    warnings,
  };
}
