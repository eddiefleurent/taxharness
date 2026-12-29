import type { EngineWarning } from "../../core/engine-warning.js";
import { computeForm2441RatePercent } from "../../core/form-2441.js";
import { d, type TaxReturnInput, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  dependentCount,
  federalObligationCents,
  isJointSpouseReturn,
  isQss,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { PostOstcAdjustmentParams, PostOstcAdjustmentResult, StateFederalContext, StateModule } from "../types.js";
import { paIncomeClasses } from "./pa-income.js";

const PA_RATE = 30_700;

const PA_RECIPROCAL_STATES = new Set(["IN", "MD", "NJ", "OH", "VA", "WV"]);

const PA_LOCAL_WARNING: EngineWarning = {
  code: "PA_LOCAL_EIT_NOT_INCLUDED",
  message: "Pennsylvania local earned income tax is not included. Review the local rate before filing PA-40.",
};

const PA_SP_MFS_WARNING: EngineWarning = {
  code: "PA_SP_MFS_SPOUSE_INCOME_REVIEW",
  message:
    "Pennsylvania Schedule SP for married filing separately requires combined marital eligibility income, including your spouse's income and nontaxable income. Verify eligibility before claiming tax forgiveness.",
};

const PA_SP_DEPENDENT_WARNING: EngineWarning = {
  code: "PA_SP_DEPENDENT_CLAIMANT_REVIEW",
  message:
    "Pennsylvania Schedule SP lets a filer who is a dependent on another federal return claim tax forgiveness only when that taxpayer also qualifies, so none was applied. Claim it on Schedule SP if the person who claims you qualifies.",
};

const PA_FROZEN_CARE_CREDIT_YEAR = 2022;

function paCareCreditCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const tentativeCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
  if (tentativeCents <= 0) return 0;
  const frozen = taxParamsFor(PA_FROZEN_CARE_CREDIT_YEAR, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const frozenRatePercent = computeForm2441RatePercent(federal.agiCents, frozen.federal.form2441[input.filingStatus]);
  const baseCents =
    federal.form2441EligibleExpensesCents === undefined
      ? tentativeCents
      : math.applyRationalRate(federal.form2441EligibleExpensesCents, BigInt(frozenRatePercent), 100n);
  return math.applyRationalRate(baseCents, input.taxYear >= 2023 ? 100n : 30n, 100n);
}

function forgivenessAfterResidentCredit(params: PostOstcAdjustmentParams): PostOstcAdjustmentResult {
  const { residency, state, statutory, otherStateTaxCreditCents, ostcEligibleTaxCents, math } = params;
  const source = residency === "part_year" ? statutory : state;
  const forgivenessLine = source?.lines.find((row) => row.line === "SP");
  const pct = Number(/\((\d+)%\)/.exec(forgivenessLine?.label ?? "")?.[1] ?? 0);
  if (!source || !forgivenessLine || pct <= 0 || pct >= 100) return { deltaCents: 0 };
  const netLiabilityCents = Math.max(0, sumSafeCents([ostcEligibleTaxCents, -otherStateTaxCreditCents]));
  const forgivenessCents = math.applyRationalRate(netLiabilityCents, BigInt(pct), 100n);
  const lines = source.lines.map((row) => (row === forgivenessLine ? { ...row, amountCents: forgivenessCents } : row));
  return {
    ...(residency === "part_year" ? { statutoryLines: lines } : { lines }),
    deltaCents: sumSafeCents([forgivenessCents, -forgivenessLine.amountCents]),
  };
}

function paScheduleSpPct(input: TaxReturnInput, worldwideCents: number): number {
  const marriedClaimant = (input.filingStatus === "mfj" && !isQss(input)) || input.filingStatus === "mfs";
  const spBaseLimitCents = sumSafeCents([d(marriedClaimant ? 13_000 : 6_500), d(9_500) * dependentCount(input)]);
  return worldwideCents <= spBaseLimitCents
    ? 100
    : worldwideCents <= sumSafeCents([spBaseLimitCents, d(2_250)])
      ? 100 - 10 * Math.ceil((worldwideCents - spBaseLimitCents) / d(250))
      : 0;
}

const PA_RECIPROCITY_WARNING: EngineWarning = {
  code: "PA_RECIPROCITY_REVIEW",
  message:
    "Pennsylvania has compensation reciprocity agreements with IN, MD, NJ, OH, VA, and WV. Confirm whether W-2 wages are exempt from PA tax under reciprocity before filing PA-40.",
};

export const PA_STATE_MODULE: StateModule<"PA"> = {
  code: "PA",
  adjustAfterOtherStateCredit: forgivenessAfterResidentCredit,
  calculate: (input, federal, math) => {
    const muni = stateMuniInterestSummary(input, "PA", math);
    const {
      compensationCents,
      taxableInterestCents,
      dividendCents,
      businessCents,
      gainCents,
      scheduleECents,
      rentalIncomeOrLossCents,
      otherCents,
    } = paIncomeClasses(input, federal, muni, math);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "PA", math);
    const grossIncomeCents = sumSafeCents([
      compensationCents,
      taxableInterestCents,
      dividendCents,
      businessCents,
      gainCents,
      scheduleECents,
      otherCents,
      ptetAddbackCents,
    ]);
    const hsaDeductionCents = federal.hsaDeductionCents ?? 0;
    const studentLoanInterestCents = input.taxYear >= 2025 ? (federal.studentLoanInterestDeductionCents ?? 0) : 0;
    const taxableIncomeCents = taxableAfter(grossIncomeCents, sumSafeCents([hsaDeductionCents, studentLoanInterestCents]));
    const nonresidentTaxableIncomeCents = taxableAfter(grossIncomeCents, hsaDeductionCents);
    const otherDeductionsCents = sumSafeCents([grossIncomeCents, -taxableIncomeCents]);
    const taxBeforeCreditsCents = computeFlatTaxCents(taxableIncomeCents, PA_RATE, input.roundingMode);
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const spEligibilityCents = sumSafeCents([
      grossIncomeCents,
      muni.inStateExemptInterestCents,
      treasuryCents,
      federal.homeSaleExcludedGainCents ?? 0,
      input.form8815?.nontaxableEducationalBenefitsCents ?? 0,
    ]);
    const scheduleSpPct = paScheduleSpPct(input, spEligibilityCents);
    const dependentClaimant = input.primaryClaimable === true || (isJointSpouseReturn(input) && input.spouseClaimable === true);
    const spPct = dependentClaimant ? 0 : scheduleSpPct;
    const taxForgivenessCents = spPct > 0 ? math.applyRationalRate(taxBeforeCreditsCents, BigInt(spPct), 100n) : 0;
    const forgivenessLines = (forgivenessCents: number) =>
      forgivenessCents > 0
        ? [
            ["SP-INC", "Schedule SP eligibility income", spEligibilityCents] as const,
            ["SP", `Schedule SP tax forgiveness (${spPct}%)`, forgivenessCents] as const,
          ]
        : [];
    const refundableLines = (careCents: number, workingCents: number) => [
      ...(careCents > 0 ? [["DC", "Pennsylvania child and dependent care enhancement tax credit", careCents] as const] : []),
      ...(workingCents > 0
        ? [["WPTC", "Pennsylvania Working Pennsylvanians Tax Credit (10% of federal EITC)", workingCents] as const]
        : []),
    ];
    const cdccCents = paCareCreditCents(input, federal, math);
    const wptcCents = input.taxYear >= 2025 ? math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 10n, 100n) : 0;
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      Math.max(0, sumSafeCents([taxBeforeCreditsCents, -taxForgivenessCents])),
      sumSafeCents([cdccCents, wptcCents]),
    );
    const hasReciprocalPartner =
      PA_RECIPROCAL_STATES.has(input.state) ||
      (input.partYearStates ?? []).some((entry) => PA_RECIPROCAL_STATES.has(entry.state)) ||
      input.w2s.some((w2) => PA_RECIPROCAL_STATES.has(w2.state.trim().toUpperCase()));
    const warnings: EngineWarning[] = [
      PA_LOCAL_WARNING,
      ...(hasReciprocalPartner ? [PA_RECIPROCITY_WARNING] : []),
      ...muni.muniInterestWarnings,
      ...(input.filingStatus === "mfs" && taxForgivenessCents > 0 ? [PA_SP_MFS_WARNING] : []),
      ...(dependentClaimant && scheduleSpPct > 0 && taxBeforeCreditsCents > 0 ? [PA_SP_DEPENDENT_WARNING] : []),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "PA",
      formName: "PA-40",
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents: spPct > 0 && spPct < 100 ? taxBeforeCreditsCents : ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      warnings,
      lines: stateLines([
        ["1", "Compensation", compensationCents],
        ["2", "Taxable interest", taxableInterestCents],
        ["3", "Dividends", dividendCents],
        ["4", "Net business profit", businessCents],
        ["5", "Net gains", gainCents],
        ["6", "Net rents, royalties, and pass-through income", scheduleECents],
        ...(rentalIncomeOrLossCents !== 0 ? [["6-E", "Schedule E rental income or loss", rentalIncomeOrLossCents] as const] : []),
        ["8", "Other taxable income (gambling winnings less wager costs, Form 1099-MISC boxes 3 and 8)", otherCents],
        ...(ptetAddbackCents > 0
          ? [["PTET-OOS-ADD", "Pennsylvania out-of-state PTET federal deduction add-back", ptetAddbackCents] as const]
          : []),
        ["9", "Total Pennsylvania taxable income", grossIncomeCents],
        ...(hsaDeductionCents > 0 ? [["10H", "Health savings account contributions", hsaDeductionCents] as const] : []),
        ...(studentLoanInterestCents > 0 ? [["10S", "Student loan interest", studentLoanInterestCents] as const] : []),
        ...(otherDeductionsCents > 0 ? [["10", "Other deductions (Schedule O)", otherDeductionsCents] as const] : []),
        ["11", "Pennsylvania taxable income", taxableIncomeCents],
        ["12", "Pennsylvania tax liability (3.07%)", taxBeforeCreditsCents],
        ...forgivenessLines(taxForgivenessCents),
        ...refundableLines(cdccCents, wptcCents),
      ]),
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: (entry) => (entry.residency === "nonresident" ? nonresidentTaxableIncomeCents : taxableIncomeCents),
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const worldwideTaxableCents = entry.residency === "nonresident" ? nonresidentTaxableIncomeCents : taxableIncomeCents;
          const paTaxableCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(worldwideTaxableCents);
          const paTaxBeforeForgivenessCents = computeFlatTaxCents(paTaxableCents, PA_RATE, input.roundingMode);
          const taxForgivenessCents = spPct > 0 ? math.applyRationalRate(paTaxBeforeForgivenessCents, BigInt(spPct), 100n) : 0;
          const paTaxAfterForgivenessCents = Math.max(0, sumSafeCents([paTaxBeforeForgivenessCents, -taxForgivenessCents]));
          const pyCdccCents = entry.residency === "part_year" ? cdccCents : 0;
          const pyWptcCents = entry.residency === "part_year" || paTaxableCents > 0 ? wptcCents : 0;
          const {
            totalTaxCents: paTaxCents,
            refundableCreditsCents: paRefundableCreditsCents,
            ostcEligibleTaxCents: paOstcEligibleTaxCents,
            absorbedRefundableCreditsCents: paAbsorbedRefundableCents,
          } = splitRefundableCredits(paTaxAfterForgivenessCents, sumSafeCents([pyCdccCents, pyWptcCents]));
          return {
            formName: "PA-40 (Schedule NRH)",
            taxableIncomeCents: paTaxableCents,
            totalTaxCents: paTaxCents,
            ostcEligibleTaxCents:
              entry.residency === "part_year" && spPct > 0 && spPct < 100 ? paTaxBeforeForgivenessCents : paOstcEligibleTaxCents,
            ...(paRefundableCreditsCents > 0 ? { refundableCreditsCents: paRefundableCreditsCents } : {}),
            ...(paAbsorbedRefundableCents > 0 ? { absorbedRefundableCreditsCents: paAbsorbedRefundableCents } : {}),
            paymentLines: { withholding: "13", estimated: "15", refund: "30", owed: "27" },
            lines: stateLines([
              ["11", "Total Pennsylvania taxable income (all sources)", worldwideTaxableCents],
              ["NRH", `Pennsylvania-source taxable income (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(4)})`, paTaxableCents],
              ["12", "Pennsylvania tax liability (3.07%)", paTaxBeforeForgivenessCents],
              ...forgivenessLines(taxForgivenessCents),
              ...refundableLines(pyCdccCents, pyWptcCents),
            ]),
          };
        },
      },
    };
  },
};
