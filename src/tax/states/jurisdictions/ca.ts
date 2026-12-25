import {
  calculateEducatorExpenses,
  calculateHsaDeduction,
  computeForm2441RatePercent,
  d,
  sumW2Box12CodeByOwner,
  taxParamsFor,
} from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import { roundRatioToFourDecimals } from "../apportionment-ratio.js";
import {
  applyMillionths,
  bracketTable,
  buildCalculatedStateResult,
  communityPropertyMfsStateLines,
  computeBracketTaxCents,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import { stateFederalObligationSummary } from "../treasury-dividends.js";
import type { StateModule } from "../types.js";
import { applyCaExemptionAndSectionACredits, calculateCaAmt, caPriorYearAmtCreditWarnings } from "./ca-amt.js";
import { calEitcFromTable2025Cents } from "./ca-caleitc-table-2025.js";
import { californiaDeduction, caTableMidpointCents } from "./ca-deductions.js";
import { caExemptionBreakdown } from "./ca-exemptions.js";
import { caCdccMultiplierPercent, calculateCaYctcCents, caScheduleCNetProfitCents } from "./ca-helpers.js";
import {
  ca540NrCreditEligible,
  caNrCreditPercentage,
  caQualifyingChildrenUnder6Count,
  caSourcedEarnedIncomeCents,
} from "./ca-nr-credits.js";
import { CA_EITC_RATES, CA_MFS_DISALLOWED, CA_PHASEOUT_STEP_DOLLARS, CA_SCHEDULE, CA_YEARS, type CaliforniaYear } from "./ca-parameters.js";
import { applyCaUseTaxSettlement } from "./ca-payments.js";

const CA_RATES = [10_000, 20_000, 40_000, 60_000, 80_000, 93_000, 103_000, 113_000, 123_000];
const CA_TABLE_CEILING_CENTS = d(100_000);

export function calculateCalEitcCents(
  earnedIncomeCents: number,
  agiCents: number,
  dependents: number,
  year: CaliforniaYear,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): number {
  const maxIncomeCents = d(year.calEitcMaxIncome);
  if (earnedIncomeCents <= 0 || earnedIncomeCents > maxIncomeCents || agiCents > maxIncomeCents) return 0;
  if (year.calEitcOfficialTable) return calEitcFromTable2025Cents(earnedIncomeCents, agiCents, dependents);
  const idx: 0 | 1 | 2 | 3 = dependents <= 0 ? 0 : dependents === 1 ? 1 : dependents === 2 ? 2 : 3;
  const maxCreditCents = d(year.calEitcMaxCredits[idx]);
  const phaseoutStartCents = d(year.calEitcPhaseoutStarts[idx]);
  const incomeForPhaseoutCents = Math.max(earnedIncomeCents, agiCents);
  const rate = CA_EITC_RATES[idx];
  const phaseInCreditCents = Math.min(maxCreditCents, applyRationalRate(earnedIncomeCents, rate, 1_000_000n));
  if (incomeForPhaseoutCents <= phaseoutStartCents) {
    return phaseInCreditCents;
  }
  const plateauCents = d(idx === 0 ? year.calEitcKinkCredits[0] : year.calEitcKinkCredits[1]);
  const kinkOffsetCents = Number((BigInt(maxCreditCents - plateauCents) * 1_000_000n) / rate);
  const kinkCents = phaseoutStartCents + kinkOffsetCents;
  if (incomeForPhaseoutCents <= kinkCents) {
    const reductionCents = applyRationalRate(incomeForPhaseoutCents - phaseoutStartCents, rate, 1_000_000n);
    const stage1ReducedCents = Math.max(plateauCents, sumSafeCents([maxCreditCents, -reductionCents]));
    return Math.min(phaseInCreditCents, stage1ReducedCents);
  }
  const remainingCents = maxIncomeCents - incomeForPhaseoutCents;
  const spanCents = maxIncomeCents - kinkCents;
  const stage2ReducedCents = spanCents <= 0 ? 0 : Math.max(0, applyRationalRate(plateauCents, BigInt(remainingCents), BigInt(spanCents)));
  return Math.min(phaseInCreditCents, stage2ReducedCents);
}

export { calculateCaYctcCents } from "./ca-helpers.js";

export const CA_STATE_MODULE: StateModule<"CA"> = {
  code: "CA",
  calculate(input, federal, math) {
    const year = CA_YEARS[input.taxYear];
    const schedule = CA_SCHEDULE[input.filingStatus];
    const treasury = stateFederalObligationSummary(input, federal.usTreasuryDividendCents, "CA", math);
    const fedParams = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
    const hsaResult = calculateHsaDeduction(input, fedParams, math);
    const employerCodeWCents = sumSafeCents([
      math.line(sumW2Box12CodeByOwner(input.w2s, "primary", "W")),
      fedParams.includesSpouseWages ? math.line(sumW2Box12CodeByOwner(input.w2s, "spouse", "W")) : 0,
    ]);
    const hsaAddbackCents = sumSafeCents([hsaResult?.deductionCents ?? 0, employerCodeWCents]);
    const hsaTaxableDistributionCents = hsaResult
      ? sumSafeCents([
          hsaResult.primary.taxableDistributionCents,
          hsaResult.spouse?.taxableDistributionCents ?? 0,
          hsaResult.part3TotalIncomeCents,
        ])
      : 0;
    const educatorAddbackCents = calculateEducatorExpenses(input.educatorExpenses, fedParams, math)?.deductionCents ?? 0;
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const caSubtractionsCents = sumSafeCents([
      treasury.treasuryCents,
      ssSubtractionCents,
      math.line(federal.unemploymentCompensationCents ?? 0),
      hsaTaxableDistributionCents,
      math.line(input.caScheduleCaSubtractionsCents),
    ]);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "CA", math);
    const muni = stateMuniInterestSummary(input, "CA", math);
    const caAdditionsCents = sumSafeCents([
      hsaAddbackCents,
      educatorAddbackCents,
      math.line(input.caScheduleCaAdditionsCents),
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
    ]);
    const agiCents = sumSafeCents([federal.agiCents, -caSubtractionsCents, caAdditionsCents]);
    const scheduleCForStandard = caScheduleCNetProfitCents(input);
    const rawEarnedForStandardCents =
      federal.eicEarnedIncomeCents ?? sumSafeCents([federal.wagesCents, scheduleCForStandard, -(federal.deductibleHalfSeTaxCents ?? 0)]);
    const claimableForStandard = input.primaryClaimable === true || (input.spouseClaimable === true && fedParams.includesSpouseWages);
    const fullStandardCents = d(year.singleDeduction * (schedule === "single" ? 1 : 2));
    const standard = claimableForStandard
      ? Math.min(
          fullStandardCents,
          Math.max(d(year.dependentMinimum), sumSafeCents([Math.max(0, rawEarnedForStandardCents), d(year.dependentEarnedAddon)])),
        )
      : fullStandardCents;
    const {
      deductionCents,
      itemized,
      medicalCents,
      propertyTaxesCents,
      otherTaxesCents,
      reductionCents,
      warnings: caDeductionWarnings,
    } = californiaDeduction(input, federal, math, standard, d(year.phaseoutStart[schedule]));
    const taxableIncomeCents = Math.max(0, sumSafeCents([agiCents, -deductionCents]));
    const bracketTaxCents = computeBracketTaxCents(
      caTableMidpointCents(taxableIncomeCents),
      bracketTable(year.bracketUpperBounds[schedule], CA_RATES),
      taxableIncomeCents <= CA_TABLE_CEILING_CENTS ? "wholeDollar" : input.roundingMode,
    );
    const { amtCents, tentativeMinimumTaxCents } = calculateCaAmt(
      {
        filingStatus: input.filingStatus,
        taxableIncomeCents: sumSafeCents([agiCents, -deductionCents]),
        deductionCents,
        itemized,
        medicalCents,
        federalAgiCents: federal.agiCents,
        propertyTaxesCents,
        otherTaxesCents,
        reductionCents,
        isoBargainElementCents: math.line(input.isoBargainElementCents),
        regularTaxBeforeCreditsCents: bracketTaxCents,
      },
      math,
      input.taxYear,
    );
    const earlyWithdrawalTaxCents = sumSafeCents([
      math.applyRationalRate(federal.earlyDistribution10PctBaseCents ?? 0, 1n, 40n),
      math.applyRationalRate(federal.earlyDistribution25PctBaseCents ?? 0, 6n, 100n),
    ]);
    const useTaxCents = math.line(input.caUseTaxCents);
    const phaseoutStepCents = d(CA_PHASEOUT_STEP_DOLLARS[input.filingStatus]);
    const excessAgiCents = Math.max(0, sumSafeCents([math.line(federal.agiCents), -d(year.phaseoutStart[schedule])]));
    const step = BigInt(phaseoutStepCents);
    const reduction = 6 * Number((BigInt(excessAgiCents) + step - 1n) / step);
    const exemptions = caExemptionBreakdown(input, fedParams, year);
    const personalAndSeniorExemptions = exemptions.personalCount + exemptions.blindCount + exemptions.seniorCount;
    const dependents = exemptions.dependents;
    const personalCreditCents = d(Math.max(0, year.personalCredit - reduction) * personalAndSeniorExemptions);
    const dependentCreditCents = d(Math.max(0, year.dependentCredit - reduction) * dependents);
    const allowedCreditCents = sumSafeCents([personalCreditCents, dependentCreditCents]);
    const cdccPct = caCdccMultiplierPercent(federal.agiCents);
    const fedCdccRawCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
    const form2441Rate = federal.form2441CreditRatePercent ?? 0;
    const fedCdccBaseCents =
      input.taxYear >= 2026 && fedCdccRawCents > 0 && form2441Rate > 0
        ? math.applyRationalRate(
            fedCdccRawCents,
            BigInt(
              computeForm2441RatePercent(federal.agiCents, taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus]),
            ),
            BigInt(form2441Rate),
          )
        : fedCdccRawCents;
    const caCdccCents = math.applyRationalRate(fedCdccBaseCents, cdccPct, 100n);
    const caCredits = applyCaExemptionAndSectionACredits(bracketTaxCents, allowedCreditCents, tentativeMinimumTaxCents, caCdccCents);
    const surtaxCents = applyMillionths(Math.max(0, taxableIncomeCents - d(1_000_000)), 10_000, math);
    const taxAfterNonrefundableCents = sumSafeCents([
      caCredits.regularTaxAfterCreditsCents,
      surtaxCents,
      amtCents,
      earlyWithdrawalTaxCents,
    ]);
    const scheduleCForEic = caScheduleCNetProfitCents(input);
    const rawEarnedIncomeCents =
      federal.eicEarnedIncomeCents ?? sumSafeCents([federal.wagesCents, scheduleCForEic, -(federal.deductibleHalfSeTaxCents ?? 0)]);
    const caNetLossCents = sumSafeCents([
      Math.max(0, -scheduleCForEic),
      Math.max(0, -federal.combinedCapitalGainLossCents),
      Math.max(0, -(input.scheduleEOrdinaryIncomeCents ?? 0)),
    ]);
    const earnedIncomeCents = Math.max(0, rawEarnedIncomeCents);
    const investmentIncomeCents =
      federal.investmentIncomeCents ??
      sumSafeCents([federal.taxableInterestCents, federal.ordinaryDividendsCents, Math.max(0, federal.combinedCapitalGainLossCents)]);
    const children =
      input.earnedIncomeCredit?.qualifyingChildrenCount ??
      input.federalDependentCredits?.dependents?.filter(
        (dep) => dep.eicDetails?.qualifyingForEic === true || dep.qualifyingChildUnder17 === true,
      ).length ??
      0;
    const calEitcEligible =
      !input.primaryClaimable &&
      !(fedParams.includesSpouseWages && input.spouseClaimable) &&
      input.earnedIncomeCredit?.isQualifyingChildOfAnother !== true &&
      (children > 0 ||
        input.primaryAge === undefined ||
        Math.max(input.primaryAge, fedParams.includesSpouseWages ? (input.spouseAge ?? 0) : 0) >= 18) &&
      !CA_MFS_DISALLOWED[input.filingStatus] &&
      investmentIncomeCents <= d(year.calEitcInvestmentLimit);
    const calEitcCents = calEitcEligible
      ? calculateCalEitcCents(earnedIncomeCents, federal.agiCents, children, year, math.applyRationalRate)
      : 0;
    const childrenUnder6Count = caQualifyingChildrenUnder6Count(input);
    const yctcCents = calEitcEligible
      ? calculateCaYctcCents(
          calEitcCents,
          rawEarnedIncomeCents,
          federal.wagesCents,
          caNetLossCents,
          federal.agiCents,
          childrenUnder6Count,
          year,
          math.applyRationalRate,
        )
      : 0;

    const resident = buildCalculatedStateResult(input, math, {
      code: "CA",
      formName: "Form 540",
      federal,
      taxableIncomeCents,
      totalTaxCents: taxAfterNonrefundableCents,
      refundableCreditsCents: sumSafeCents([calEitcCents, yctcCents]),
      withholdingLine: "71",
      refundLine: "115",
      amountOwedLine: "114",
      warnings: [...caPriorYearAmtCreditWarnings(input), ...muni.muniInterestWarnings, ...treasury.warnings, ...caDeductionWarnings],
      lines: [
        ...exemptions.lines,
        ...stateLines([
          ["13", "Federal adjusted gross income", federal.agiCents],
          ["14", "California subtractions from federal AGI", caSubtractionsCents],
          ...(muni.outOfStateMuniInterestCents > 0
            ? [["Sch CA 2b", "Out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
            : []),
          ...(ptetAddbackCents > 0 ? [["PTET-ADD", "California PTET federal deduction add-back", ptetAddbackCents] as const] : []),
          ["16", "California additions to federal AGI", caAdditionsCents],
          ...(hsaAddbackCents > 0 ? [["16a", "California HSA deduction add-back", hsaAddbackCents] as const] : []),
          ...(educatorAddbackCents > 0 ? [["16b", "California educator expense add-back", educatorAddbackCents] as const] : []),
          ["17", "California adjusted gross income", agiCents],
          ["18", itemized ? "California itemized deductions" : "California standard deduction", deductionCents],
          ["19", "California taxable income", taxableIncomeCents],
          ["31", "California bracket tax", bracketTaxCents],
          ["32", "Exemption credits (personal, blind, senior, dependent)", allowedCreditCents],
          ...(caCredits.allowedCaCdccCents > 0
            ? [["40", "California child and dependent care credit", caCredits.allowedCaCdccCents] as const]
            : []),
          ...(amtCents > 0 ? [["61", "California alternative minimum tax", amtCents] as const] : []),
          ["62", "Behavioral Health Services Tax", surtaxCents],
          ...(earlyWithdrawalTaxCents > 0
            ? [["63", "Additional tax on early retirement distributions", earlyWithdrawalTaxCents] as const]
            : []),
          ...(calEitcCents > 0 ? [["75", "California Earned Income Tax Credit", calEitcCents] as const] : []),
          ...(yctcCents > 0 ? [["76", "Young Child Tax Credit", yctcCents] as const] : []),
          ["64", "California total tax", taxAfterNonrefundableCents],
          ...(useTaxCents > 0 ? [["91", "California use tax", useTaxCents] as const] : []),
        ]),
        ...communityPropertyMfsStateLines(input, "CA", federal, math),
      ],
    });
    const settledResidentState = applyCaUseTaxSettlement(resident.state, useTaxCents);
    const residentOstcTaxCents = sumSafeCents([caCredits.regularTaxAfterCreditsCents, amtCents]);
    return {
      ...resident,
      state: settledResidentState,
      ostcEligibleTaxCents: math.line(residentOstcTaxCents),
      ptetCreditEligibleTaxCents: math.line(residentOstcTaxCents),
      ostcIncomeBaseCents: math.line(agiCents),
      apportionment: {
        worldwideIncomeCents: () => agiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const sourcedAgiCents = entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : prorate(agiCents);
          const sourcedDeductionCents = prorate(deductionCents);
          const caTaxableCents = Math.min(taxableIncomeCents, Math.max(0, sumSafeCents([sourcedAgiCents, -sourcedDeductionCents])));
          const effectiveRate = roundRatioToFourDecimals({ num: BigInt(bracketTaxCents), den: BigInt(taxableIncomeCents || 1) });
          const apportionedBracketCents = math.applyRationalRate(caTaxableCents, effectiveRate.num, effectiveRate.den);
          const exemptionRatio =
            taxableIncomeCents > 0
              ? roundRatioToFourDecimals({ num: BigInt(caTaxableCents), den: BigInt(taxableIncomeCents) })
              : { num: 0n, den: 1n };
          const exemptionCreditCents = math.applyRationalRate(allowedCreditCents, exemptionRatio.num, exemptionRatio.den);
          const apportionedCaCdccCents = math.applyRationalRate(caCdccCents, exemptionRatio.num, exemptionRatio.den);
          const creditPercentage = caNrCreditPercentage(
            sumSafeCents([agiCents, -deductionCents]),
            sumSafeCents([sourcedAgiCents, -sourcedDeductionCents]),
            taxableIncomeCents,
            exemptionRatio,
            ratio,
          );
          let nrCalEitcCents = 0;
          let nrYctcCents = 0;
          if (calEitcEligible && ca540NrCreditEligible(entry, input.taxYear)) {
            const caRawEarnedIncomeCents = caSourcedEarnedIncomeCents(input.w2s, federal.wagesCents, rawEarnedIncomeCents, prorate);
            nrCalEitcCents = calculateCalEitcCents(
              Math.max(0, caRawEarnedIncomeCents),
              federal.agiCents,
              children,
              year,
              math.applyRationalRate,
            );
            nrYctcCents = calculateCaYctcCents(
              nrCalEitcCents,
              caRawEarnedIncomeCents,
              federal.wagesCents,
              prorate(caNetLossCents),
              federal.agiCents,
              childrenUnder6Count,
              year,
              math.applyRationalRate,
            );
          }
          const apportionCredit = (amount: number) => math.line(math.applyRationalRate(amount, creditPercentage.num, creditPercentage.den));
          const apportionedCalEitcCents = apportionCredit(nrCalEitcCents);
          const apportionedYctcCents = apportionCredit(nrYctcCents);
          const apportionedRefundableCents = sumSafeCents([apportionedCalEitcCents, apportionedYctcCents]);
          const nrTmtCents = math.applyRationalRate(tentativeMinimumTaxCents, exemptionRatio.num, exemptionRatio.den);
          const nrCredits = applyCaExemptionAndSectionACredits(
            apportionedBracketCents,
            exemptionCreditCents,
            nrTmtCents,
            apportionedCaCdccCents,
          );
          const regularTaxCents = nrCredits.regularTaxAfterCreditsCents;
          const sourcedSurtaxCents = applyMillionths(Math.max(0, caTaxableCents - d(1_000_000)), 10_000, math);
          const nrAmtCents = math.applyRationalRate(amtCents, exemptionRatio.num, exemptionRatio.den);
          const nrEarlyCents =
            entry.residency === "nonresident" ? 0 : math.applyRationalRate(earlyWithdrawalTaxCents, exemptionRatio.num, exemptionRatio.den);
          const nrEligibleTaxCents = sumSafeCents([regularTaxCents, nrAmtCents]);
          const totalTaxBeforeRefundableCents = sumSafeCents([regularTaxCents, sourcedSurtaxCents, nrAmtCents, nrEarlyCents]);
          const nrWarnings =
            entry.residency === "part_year" && earlyWithdrawalTaxCents > 0
              ? [
                  {
                    code: "CA_540NR_EARLY_DISTRIBUTION_SOURCING" as const,
                    message:
                      "Form 540NR early-distribution tax is prorated; confirm the distribution was California-source during your part-year residency before filing.",
                  },
                ]
              : undefined;
          const nrRate = (Number(effectiveRate.num) / 10_000).toFixed(4);
          return {
            formName: "Form 540NR",
            taxableIncomeCents: caTaxableCents,
            totalTaxCents: totalTaxBeforeRefundableCents,
            ostcEligibleTaxCents: nrEligibleTaxCents,
            ptetCreditEligibleTaxCents: nrEligibleTaxCents,
            ostcIncomeBaseCents: sourcedAgiCents,
            ...(apportionedRefundableCents > 0 && { refundableCreditsCents: apportionedRefundableCents }),
            ...(useTaxCents > 0 && { paymentsAdjustmentCents: -useTaxCents }),
            ...(nrWarnings && { warnings: nrWarnings }),
            paymentLines: { withholding: "81", estimated: "82", refund: "125", owed: "121" },
            lines: stateLines([
              ["19", "Total California taxable income", taxableIncomeCents],
              ["31", "Tax on worldwide income", bracketTaxCents],
              ["32", "California adjusted gross income", sourcedAgiCents],
              ["CA Part IV 4", "Prorated California deduction", sourcedDeductionCents],
              ["35", "California taxable income", caTaxableCents],
              ["37", `California tax before exemption credits (rate ${nrRate})`, apportionedBracketCents],
              ["39", "Prorated exemption credit", exemptionCreditCents],
              ...(nrCredits.allowedCaCdccCents > 0
                ? [["41", "California child and dependent care credit", nrCredits.allowedCaCdccCents] as const]
                : []),
              ["40", "California regular tax", regularTaxCents],
              ["72", "Behavioral Health Services Tax", sourcedSurtaxCents],
              ...(nrAmtCents > 0 ? [["NR AMT", "Apportioned CA AMT", nrAmtCents] as const] : []),
              ...(nrEarlyCents > 0 ? [["NR EARLY", "Apportioned early-distribution tax", nrEarlyCents] as const] : []),
              ...(useTaxCents > 0 ? [["NR USE", "California use tax", useTaxCents] as const] : []),
              ...(apportionedCalEitcCents > 0 ? [["85", "California Earned Income Tax Credit", apportionedCalEitcCents] as const] : []),
              ...(apportionedYctcCents > 0 ? [["86", "Young Child Tax Credit", apportionedYctcCents] as const] : []),
              ["74", "California total tax before refundable credits", totalTaxBeforeRefundableCents],
            ]),
          };
        },
      },
    };
  },
};
