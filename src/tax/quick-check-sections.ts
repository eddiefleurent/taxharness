import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { nonJointFilingStatus, type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import { federalStandardDeductionFor } from "./core/standard-deduction.js";
import { calculateReturnWithState } from "./core-engine.js";
import {
  evaluateHsaEligibility,
  evaluateIraEligibility,
  hasAvailableObbbOpportunity,
  resolveMagiAddBacks,
} from "./quick-check-eligibility.js";
import { CTC_PHASEOUT_BUFFER_CENTS, ESTIMATED_PAYMENT_DUE_THRESHOLD_CENTS, hasW2Box12Code } from "./quick-check-helpers.js";
import { combinedScheduleCProfit } from "./quick-check-schedule-c.js";
import type { DeductionOpportunity, ItemizedGapSummary, MissingDocCategory, PriorReturnDiffContext } from "./quick-check-types.js";
import type { TaxCalculationResult } from "./results.js";
import { scheduleAWithholdingSources, stateWithholdingCentsForScheduleA } from "./schedule-a-seed.js";

function hasIraContribution(input: TaxReturnInputDraft): boolean {
  const ira = input.iraDeduction;
  if (!ira) return false;
  return (
    (ira.primary?.traditionalContributionCents ?? 0) > 0 ||
    (ira.primary?.rothContributionCents ?? 0) > 0 ||
    (ira.spouse?.traditionalContributionCents ?? 0) > 0 ||
    (ira.spouse?.rothContributionCents ?? 0) > 0
  );
}

function hasSeRetirementContribution(input: TaxReturnInputDraft): boolean {
  const se = input.seRetirement;
  if (!se) return false;
  return (se.employerContributionCents ?? 0) > 0 || (se.employeeDeferralCents ?? 0) > 0;
}

function hasHsaContribution(input: TaxReturnInputDraft): boolean {
  const hsa = input.hsa;
  return Boolean(
    (hsa && ((hsa.directContributionsCents ?? 0) > 0 || (hsa.spouseDirectContributionsCents ?? 0) > 0)) || hasW2Box12Code(input, "W"),
  );
}

function hasSaversContribution(input: TaxReturnInputDraft): boolean {
  const savers = input.saversCredit;
  return (savers?.primary?.contributionsCents ?? 0) > 0 || (savers?.spouse?.contributionsCents ?? 0) > 0;
}

function radarEntry(
  id: MissingDocCategory["id"],
  label: string,
  examples: string,
  matchedCount: number,
  priorYearHad?: boolean,
): MissingDocCategory {
  return {
    id,
    label,
    examples,
    status: matchedCount > 0 ? "present" : "missing",
    matchedCount,
    ...(priorYearHad !== undefined ? { priorYearHad } : {}),
  };
}

export function buildMissingDocRadar(input: TaxReturnInputDraft, prior: PriorReturnDiffContext | null | undefined): MissingDocCategory[] {
  const capitalLots = input.capitalLots ?? [];
  const brokerageCount = capitalLots.filter((l) => l.source === "1099-b").length + (input.form1099Divs?.length ?? 0);
  const bankInterestCount = input.form1099Ints?.length ?? 0;
  const cryptoCount = capitalLots.filter((l) => l.source === "crypto").length;
  const p = taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true);
  const sideGigCount =
    (input.form1099Necs?.length ?? 0) +
    (input.form1099Miscs?.length ?? 0) +
    (combinedScheduleCProfit(input, p) !== 0 ? 1 : 0) +
    (input.qbiTrades?.length ?? 0);
  const retirementHsaCount =
    (input.form1099Rs?.length ?? 0) +
    (input.hsa ? 1 : 0) +
    (input.form1099SAs?.length ?? 0) +
    (input.form8606 ? 1 : 0) +
    (hasW2Box12Code(input, "W") ? 1 : 0) +
    (hasIraContribution(input) ? 1 : 0) +
    (hasSaversContribution(input) ? 1 : 0) +
    (hasSeRetirementContribution(input) ? 1 : 0);
  const schA = input.scheduleA;
  const homeEduCount =
    ((schA?.mortgageInterestCents ?? 0) > 0 ? 1 : 0) +
    ((schA?.stateAndLocalTaxesCents ?? 0) > 0 ? 1 : 0) +
    ((schA?.charitableCashCents ?? 0) > 0 ? 1 : 0) +
    ((schA?.charitableNonCashCents ?? 0) > 0 ? 1 : 0) +
    ((input.itemizedDeductionsCents ?? 0) > 0 ? 1 : 0) +
    (input.form1098s?.length ?? 0);

  return [
    radarEntry("brokerage", "Brokerage & Dividends", "1099-B, 1099-DIV, RSU/ESPP sales", brokerageCount, prior?.hadBrokerage),
    radarEntry("bank_interest", "Bank Interest", "1099-INT from savings or CDs", bankInterestCount, prior?.hadBankInterest),
    radarEntry("crypto", "Crypto & Digital Assets", "1099-DA or exchange transaction CSVs", cryptoCount),
    radarEntry("side_gig", "Side Gig & Freelance", "1099-NEC, 1099-MISC, Schedule C", sideGigCount, prior?.hadSideGig),
    radarEntry("retirement_hsa", "Retirement & HSA", "1099-R, 1099-SA, Form 8606, IRA", retirementHsaCount, prior?.hadRetirement),
    radarEntry("home_education", "Home & Itemized", "1098 mortgage interest, property tax, charity", homeEduCount),
  ];
}

const ITEMIZED_CLOSE_THRESHOLD_CENTS = 500_000;
const SALT_OFFSET_BY_AMT_NOTE =
  "Adding your unentered state/local tax withholding to Schedule A would not lower federal tax: the alternative minimum tax (Form 6251) adds those taxes back.";

function scheduleAStateWithheldCents(input: TaxReturnInputDraft): number {
  return stateWithholdingCentsForScheduleA(
    scheduleAWithholdingSources(input),
    input.filingStatus ?? "mfj",
    input.scheduleCOwner ?? "primary",
  );
}

const NO_UNENTERED_WITHHOLDING = { deductionCents: 0, offsetByAmt: false };

function unenteredWithholding(input: TaxReturnInputDraft, result: TaxCalculationResult | null): typeof NO_UNENTERED_WITHHOLDING {
  const schA = input.scheduleA;
  if (!result || (schA?.stateAndLocalTaxesCents ?? 0) > 0 || (!schA && (input.itemizedDeductionsCents ?? 0) > 0))
    return NO_UNENTERED_WITHHOLDING;
  const withheldCents = scheduleAStateWithheldCents(input);
  if (withheldCents <= 0) return NO_UNENTERED_WITHHOLDING;
  const seeded = calculateReturnWithState({ ...input, scheduleA: { ...schA, stateAndLocalTaxesCents: withheldCents } });
  const seededCents = seeded.federal.scheduleA?.itemizedDeductionsCents ?? 0;
  const deductionCents = Math.max(0, sumSafeCents([seededCents, -(result.federal.scheduleA?.itemizedDeductionsCents ?? 0)]));
  const offsetByAmt =
    deductionCents > 0 &&
    seeded.federal.deductionUsed === "itemized" &&
    seeded.federal.amtCents > 0 &&
    seeded.federal.totalTaxCents >= result.federal.totalTaxCents;
  return { deductionCents, offsetByAmt };
}

export function computeItemizedGap(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  params: ReturnTaxParams,
): ItemizedGapSummary {
  const forcedItemizing = params.federal.spouseItemizingForcesItemized === true && input.spouseItemizes === true;
  const standardDeductionCents = forcedItemizing
    ? 0
    : result?.federal.deductionUsed === "standard"
      ? result.federal.deductionCents
      : federalStandardDeductionFor(input, params);
  const schA = input.scheduleA;
  const enteredCents =
    result?.federal.scheduleA?.itemizedDeductionsCents ??
    (result?.federal.deductionUsed === "itemized"
      ? result.federal.deductionCents
      : sumSafeCents([
          input.itemizedDeductionsCents ?? 0,
          schA?.stateAndLocalTaxesCents ?? 0,
          schA?.mortgageInterestCents ?? 0,
          schA?.charitableCashCents ?? 0,
          schA?.charitableNonCashCents ?? 0,
          schA?.medicalExpensesCents ?? 0,
          schA?.otherItemizedCents ?? 0,
        ]));
  const { deductionCents: unenteredStateWithholdingCents, offsetByAmt } = unenteredWithholding(input, result);
  const currentItemizedCents = sumSafeCents([enteredCents, offsetByAmt ? 0 : unenteredStateWithholdingCents]);
  const remainingToBeatStandardCents = Math.max(0, sumSafeCents([standardDeductionCents, -currentItemizedCents]));
  return {
    standardDeductionCents,
    currentItemizedCents,
    remainingToBeatStandardCents,
    likelyItemizing: forcedItemizing || currentItemizedCents > standardDeductionCents,
    ...(unenteredStateWithholdingCents > 0 && { unenteredStateWithholdingCents }),
    ...(offsetByAmt && { note: SALT_OFFSET_BY_AMT_NOTE }),
  };
}

function obbbReason(result: TaxCalculationResult | null): string {
  const base = "New deductions for qualified tips, overtime, auto loan interest, and seniors 65+.";
  const seniorCents = result?.federal.obbbDeductions?.seniorDeductionCents ?? 0;
  return seniorCents > 0
    ? `The ${formatUsd(seniorCents)} senior 65+ deduction is already applied. Tips, overtime, and auto loan interest are separate; enter them only if they apply.`
    : base;
}

export function buildOpportunities(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  params: ReturnTaxParams,
  itemizedGap: ItemizedGapSummary,
): DeductionOpportunity[] {
  const opportunities: DeductionOpportunity[] = [];
  const agiCents = result?.federal.agiCents ?? 0;
  const { f2555, terr } = resolveMagiAddBacks(input, result);
  const dependentCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const ctcCeilingCents = sumSafeCents([params.federal.dependentCreditsPhaseoutThresholdCents, CTC_PHASEOUT_BUFFER_CENTS]);
  const addOpp = (id: string, title: string, reason: string, targetAnchor: string, entered: boolean) =>
    opportunities.push({ id, title, reason, targetAnchor, status: entered ? "entered" : "available" });

  if (dependentCount > 0 || (input.federalDependentCredits?.dependents === undefined && agiCents < ctcCeilingCents)) {
    addOpp(
      "dependents",
      "Child Tax Credit & Dependents",
      "Qualifying children and other dependents can reduce tax dollar-for-dollar.",
      "#review-section-dependents",
      dependentCount > 0,
    );
  }
  if (dependentCount > 0 || (input.w2s ?? []).some((w2) => (w2.box10DependentCareBenefitsCents ?? 0) > 0)) {
    addOpp(
      "care",
      "Child & Dependent Care Credit (Form 2441)",
      "Childcare or daycare expenses unlock Form 2441 credit and offset Box 10 FSA benefits.",
      "#review-section-obbb",
      (input.dependentCareExpensesCents ?? 0) > 0,
    );
  }
  const hasHsaOrIra = hasHsaContribution(input) || Boolean(input.form8606) || hasIraContribution(input);
  const hsaElig = evaluateHsaEligibility(input, params);
  const earnedIncomeCents = result
    ? Math.max(0, sumSafeCents([result.federal.wagesCents, result.federal.seNetEarningsCents, -result.federal.deductibleHalfSeTaxCents]))
    : 1;
  const iraElig =
    earnedIncomeCents > 0
      ? evaluateIraEligibility(input, result, params, agiCents, f2555)
      : { primaryEligible: false, spouseEligible: false, iraMagiCents: agiCents };
  if (hasHsaOrIra || hsaElig.primaryEligible || hsaElig.spouseEligible || iraElig.primaryEligible || iraElig.spouseEligible) {
    addOpp(
      "hsa_ira",
      "HSA & IRA Contributions",
      "Pre-tax HSA and deductible IRA contributions lower AGI directly.",
      "#review-section-breaks-iraDeduction",
      hasHsaOrIra,
    );
  }

  const studentLoanCeiling = individualBreaksParamsFor(input.taxYear).studentLoanPhaseout[nonJointFilingStatus(params)]?.endCents ?? 0;
  if (studentLoanCeiling > 0 && agiCents < studentLoanCeiling) {
    addOpp(
      "student_loan",
      "Student Loan Interest Deduction",
      "Up to $2,500 of student loan interest may be deductible at your AGI.",
      "#review-section-breaks-studentLoanInterest",
      (input.adjustmentsToIncomeCents ?? 0) > 0 ||
        (input.studentLoanInterest?.interestPaidCents ?? 0) > 0 ||
        (input.form1098Es ?? []).some((row) => (row.box1StudentLoanInterestCents ?? 0) > 0),
    );
  }
  if (
    params.federal.obbbDeductions &&
    (Boolean(input.obbbDeductions) || hasAvailableObbbOpportunity(input, result, params, agiCents, f2555, terr))
  ) {
    addOpp(
      "obbb",
      "2025+ OBBB Deductions (Tips, Overtime, Auto, Senior)",
      obbbReason(result),
      "#review-section-obbb",
      Boolean(input.obbbDeductions),
    );
  }
  const forcedItemizing = params.federal.spouseItemizingForcesItemized === true && input.spouseItemizes === true;
  const unenteredCents = itemizedGap.unenteredStateWithholdingCents ?? 0;
  const countedUnenteredCents = itemizedGap.note ? 0 : unenteredCents;
  const isCloseToStandard =
    itemizedGap.currentItemizedCents > 0 && itemizedGap.remainingToBeatStandardCents <= ITEMIZED_CLOSE_THRESHOLD_CENTS;
  if (forcedItemizing || itemizedGap.likelyItemizing || isCloseToStandard) {
    const baseReason = forcedItemizing
      ? "Your spouse itemizes on a Married Filing Separately return, so your standard deduction is $0 and you must itemize."
      : itemizedGap.likelyItemizing
        ? "Your itemized deductions exceed the standard deduction."
        : "Your itemized deductions are close to the standard deduction.";
    const reason =
      countedUnenteredCents > 0
        ? `${baseReason} This counts state/local tax withholding not yet on Schedule A; enter the full ${formatUsd(scheduleAStateWithheldCents(input))} withheld in scheduleA.stateAndLocalTaxesCents to claim it.`
        : [baseReason, itemizedGap.note].filter(Boolean).join(" ");
    const entered = itemizedGap.currentItemizedCents > countedUnenteredCents;
    addOpp("itemized", "Schedule A Itemized Deductions", reason, "#review-section-obbb-scheduleA", entered);
  }
  const balanceDueCents = result ? Math.max(0, -result.federal.refundOrOwedCents) : 0;
  if (
    balanceDueCents >= ESTIMATED_PAYMENT_DUE_THRESHOLD_CENTS ||
    (input.form1099Necs?.length ?? 0) > 0 ||
    combinedScheduleCProfit(input, params) > 0
  ) {
    addOpp(
      "estimated_payments",
      "Quarterly Estimated Tax Payments",
      "Enter any Form 1040-ES payments already made to reduce your balance due.",
      "#review-section-manual",
      (input.fedEstimatedPaymentsCents ?? 0) > 0,
    );
  }
  return opportunities;
}
