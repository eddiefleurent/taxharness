import { calculateEducatorExpenses, calculateHsaDeduction, d, sumW2Box12CodeByOwner, taxParamsFor } from "../../core/index.js";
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
import { caFederalDifferences } from "./ca-adjustments.js";
import { applyCaNonrefundableCredits, calculateCaAmt, caPriorYearAmtCreditWarnings } from "./ca-amt.js";
import { californiaDeduction, caTableMidpointCents } from "./ca-deductions.js";
import { caChildCareCreditCents, caNonresidentCareEarnedIncomeCents } from "./ca-dependent-care.js";
import { caExemptionBreakdown } from "./ca-exemptions.js";
import {
  ca540NrWarnings,
  caCalEitcYctc2026Warnings,
  calculateCalEitcCents,
  calculateCaYctcCents,
  caScheduleCNetProfitCents,
} from "./ca-helpers.js";
import {
  ca540NrCreditEligible,
  caNrCreditPercentage,
  caQualifyingChildrenUnder6Count,
  caSourcedEarnedIncomeCents,
} from "./ca-nr-credits.js";
import { CA_PHASEOUT_STEP_DOLLARS, CA_SCHEDULE, CA_YEARS } from "./ca-parameters.js";
import { applyCaUseTaxSettlement } from "./ca-payments.js";
import { caRentersCreditCents, caRentersCreditWarnings } from "./ca-renters-credit.js";

const CA_RATES = [10_000, 20_000, 40_000, 60_000, 80_000, 93_000, 103_000, 113_000, 123_000];
const CA_TABLE_CEILING_CENTS = d(100_000);

export { calculateCalEitcCents, calculateCaYctcCents } from "./ca-helpers.js";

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
    const differences = caFederalDifferences(input.filingStatus, federal);
    const caSubtractionsCents = sumSafeCents([
      treasury.treasuryCents,
      differences.stateRefundCents,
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
      differences.additionsCents,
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
    const caCdccCents = caChildCareCreditCents(input, federal, math);
    const caCredits = applyCaNonrefundableCredits(
      bracketTaxCents,
      allowedCreditCents,
      tentativeMinimumTaxCents,
      caCdccCents,
      caRentersCreditCents(input, agiCents, math),
    );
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
      !differences.claimsSection911 &&
      (input.filingStatus !== "mfs" || (input.earnedIncomeCredit?.mfsSeparatedSpouseException === true && children > 0)) &&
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
      warnings: [
        ...differences.warnings,
        ...caPriorYearAmtCreditWarnings(input),
        ...muni.muniInterestWarnings,
        ...treasury.warnings,
        ...caDeductionWarnings,
        ...caCalEitcYctc2026Warnings(input.taxYear, calEitcCents, yctcCents),
        ...caRentersCreditWarnings(input.taxYear, caCredits.allowedRentersCreditCents),
      ],
      lines: [
        ...exemptions.lines,
        ...stateLines([
          ["13", "Federal adjusted gross income", federal.agiCents],
          ["14", "California subtractions from federal AGI", caSubtractionsCents],
          ...(muni.outOfStateMuniInterestCents > 0
            ? [["Sch CA 2b", "Out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
            : []),
          ...(ptetAddbackCents > 0 ? [["PTET-ADD", "California PTET federal deduction add-back", ptetAddbackCents] as const] : []),
          ...differences.lines,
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
          ...(caCredits.allowedRentersCreditCents > 0
            ? [["46", "Nonrefundable renter's credit", caCredits.allowedRentersCreditCents] as const]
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
    return {
      ...resident,
      state: settledResidentState,
      ostcEligibleTaxCents: math.line(caCredits.regularTaxAfterCreditsCents),
      ptetCreditEligibleTaxCents: math.line(caCredits.regularTaxAfterCreditsCents),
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
          const nrCaCdccCents = caChildCareCreditCents(
            input,
            federal,
            math,
            caNonresidentCareEarnedIncomeCents(input, federal, fedParams.includesSpouseWages, math, prorate),
          );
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
          const nrCredits = applyCaNonrefundableCredits(
            apportionedBracketCents,
            exemptionCreditCents,
            nrTmtCents,
            nrCaCdccCents,
            caRentersCreditCents(input, agiCents, math, entry),
          );
          const regularTaxCents = nrCredits.regularTaxAfterCreditsCents;
          const sourcedSurtaxCents = applyMillionths(Math.max(0, caTaxableCents - d(1_000_000)), 10_000, math);
          const nrAmtCents = math.applyRationalRate(amtCents, exemptionRatio.num, exemptionRatio.den);
          const nrEarlyCents =
            entry.residency === "nonresident" ? 0 : math.applyRationalRate(earlyWithdrawalTaxCents, exemptionRatio.num, exemptionRatio.den);
          const totalTaxBeforeRefundableCents = sumSafeCents([regularTaxCents, sourcedSurtaxCents, nrAmtCents, nrEarlyCents]);
          const nrWarnings = [
            ...ca540NrWarnings(input.taxYear, entry.residency, earlyWithdrawalTaxCents, apportionedCalEitcCents, apportionedYctcCents),
            ...caRentersCreditWarnings(input.taxYear, nrCredits.allowedRentersCreditCents),
          ];
          const nrRate = (Number(effectiveRate.num) / 10_000).toFixed(4);
          return {
            formName: "Form 540NR",
            taxableIncomeCents: caTaxableCents,
            totalTaxCents: totalTaxBeforeRefundableCents,
            ostcEligibleTaxCents: regularTaxCents,
            ptetCreditEligibleTaxCents: regularTaxCents,
            ostcIncomeBaseCents: sourcedAgiCents,
            ...(apportionedRefundableCents > 0 && { refundableCreditsCents: apportionedRefundableCents }),
            ...(useTaxCents > 0 && { paymentsAdjustmentCents: -useTaxCents }),
            ...(nrWarnings.length > 0 && { warnings: nrWarnings }),
            excludeResidentWarningCodes: ["CA_CALEITC_YCTC_2026_ESTIMATE", "CA_RENTERS_CREDIT_2026_AMOUNT_REVIEW"],
            paymentLines: { withholding: "81", estimated: "82", refund: "125", owed: "121" },
            lines: stateLines([
              ["11", "California exemption amount", allowedCreditCents],
              ["14", "California subtractions from federal AGI", caSubtractionsCents],
              ["16", "California additions to federal AGI", caAdditionsCents],
              ["17", "Adjusted gross income from all sources", agiCents],
              ["18", itemized ? "California itemized deductions" : "California standard deduction", deductionCents],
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
              ...(nrCredits.allowedRentersCreditCents > 0
                ? [["61", "Nonrefundable renter's credit", nrCredits.allowedRentersCreditCents] as const]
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
