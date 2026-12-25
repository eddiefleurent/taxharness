import { nyBox14PretaxCents } from "../../core/box14-ny.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import {
  applyMillionths,
  buildCalculatedStateResult,
  computeProgressiveTaxCents,
  dependentCount,
  resolveStateDeduction,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import { stateFederalObligationSummary } from "../treasury-dividends.js";
import type { StateModule } from "../types.js";
import { nyCdccCents } from "./ny-cdcc.js";
import {
  ny2026CreditWarnings,
  nyEsccCents,
  nyHouseholdCreditCents,
  nyIt203RefundableCredits,
  nyRealPropertyTaxCreditCents,
  nyTuitionBillsWarnings,
  nyTuitionCreditCents,
} from "./ny-credits.js";
import { nyItemizedDeductionDetail } from "./ny-itemized.js";
import {
  adjustNyYonkersForOtherStateCredit,
  calculateNyLocalTax,
  NY_HOUSEHOLD_DEPENDENT_WARNING,
  NY_MFS_HOUSEHOLD_WARNING,
  nyTableMidpointCents,
} from "./ny-local.js";
import { nyPensionAnnuityExclusionCents, nyPensionExclusionWarnings } from "./ny-pension.js";
import { nyLocalWithholdingSummary } from "./ny-withholding.js";
import { allocateYonkersIncome } from "./ny-yonkers.js";

type Schedule = "single" | "mfj" | "hoh";
type RatePeriod = 2022 | 2023 | 2026;
const NY_SCHEDULE: Record<FilingStatus, Schedule> = { single: "single", mfs: "single", mfj: "mfj", hoh: "hoh" };
const NY_DEDUCTIONS: Record<Schedule, number> = { single: 8_000, mfj: 16_050, hoh: 11_200 };
const NY_DEPENDENT_SINGLE_DEDUCTION_DOLLARS = 3_100;
const NY_BRACKETS: Record<Schedule, readonly number[]> = {
  single: [8_500, 11_700, 13_900, 80_650, 215_400, 1_077_550, 5_000_000, 25_000_000],
  mfj: [17_150, 23_600, 27_900, 161_550, 323_200, 2_155_350, 5_000_000, 25_000_000],
  hoh: [12_800, 17_650, 20_900, 107_650, 269_300, 1_616_450, 5_000_000, 25_000_000],
};
const NY_RATE_PERIOD: Record<TaxYear, RatePeriod> = { 2022: 2022, 2023: 2023, 2024: 2023, 2025: 2023, 2026: 2026 };
const NY_RATES: Record<RatePeriod, readonly number[]> = {
  2022: [40_000, 45_000, 52_500, 58_500, 62_500, 68_500, 96_500, 103_000, 109_000],
  2023: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2026: [39_000, 44_000, 51_500, 54_000, 59_000, 68_500, 96_500, 103_000, 109_000],
};
const NY_TABLE_LOWER_DOLLARS: Record<Schedule, readonly number[]> = {
  single: [0, 8_500, 11_700, 13_900],
  mfj: [0, 17_150, 23_600, 27_900],
  hoh: [0, 12_800, 17_650, 20_900],
};
const NY_TABLE_BASES_CENTS: Record<RatePeriod, Record<Schedule, readonly number[]>> = {
  2022: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2023: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2026: { single: [0, 33_200, 47_200, 58_600], mfj: [0, 66_900, 95_265, 117_400], hoh: [0, 49_900, 71_300, 88_000] },
};
function nyTableTaxCents(taxableIncomeCents: number, period: RatePeriod, schedule: Schedule): number {
  const midpointCents = nyTableMidpointCents(taxableIncomeCents);
  const lowersCents = NY_TABLE_LOWER_DOLLARS[schedule].map((dollars) => d(dollars));
  let segment = 0;
  for (const [index, lowerCents] of lowersCents.entries()) {
    if (midpointCents >= lowerCents) segment = index;
  }
  const baseCents = NY_TABLE_BASES_CENTS[period][schedule][segment] ?? 0;
  const sliceCents = midpointCents - (lowersCents[segment] ?? 0);
  const rateMillionths = NY_RATES[period][segment] ?? 0;
  return roundRationalToWholeDollarsCents(BigInt(baseCents) * 1_000_000n + BigInt(sliceCents) * BigInt(rateMillionths), 1_000_000n);
}
const NY_RECAPTURE_INCREMENT: Record<RatePeriod, Record<Schedule, readonly number[]>> = {
  2022: { single: [536, 1_293], mfj: [430, 646, 1_940], hoh: [752, 1_616] },
  2023: { single: [568, 1_831], mfj: [333, 807, 2_747], hoh: [787, 2_289] },
  2026: { single: [567, 2_047], mfj: [333, 807, 3_071], hoh: [787, 2_559] },
};
const RECAPTURE_START_CENTS = d(107_650);
const RECAPTURE_RANGE_CENTS = d(50_000);

function nyRecaptureCents(
  agiCents: number,
  taxableIncomeCents: number,
  bracketTaxCents: number,
  period: RatePeriod,
  schedule: Schedule,
  math: LineMath,
): number {
  if (agiCents <= RECAPTURE_START_CENTS) return 0;
  if (agiCents > d(25_000_000)) {
    return Math.max(0, sumSafeCents([applyMillionths(taxableIncomeCents, 109_000, math), -bracketTaxCents]));
  }
  const brackets = NY_BRACKETS[schedule];
  const rates = NY_RATES[period];
  const increments = NY_RECAPTURE_INCREMENT[period][schedule];
  const tierRecapture = (thresholdCents: number, priorRate: number, targetRate: number, floorBaseTaxCents: number): number => {
    const flatTargetCents = applyMillionths(taxableIncomeCents, targetRate, math);
    const spreadCents = applyMillionths(Math.min(taxableIncomeCents, thresholdCents), targetRate - priorRate, math);
    const baseTaxCents = Math.max(sumSafeCents([flatTargetCents, -spreadCents]), Math.min(flatTargetCents, floorBaseTaxCents));
    const phaseCents = Math.min(RECAPTURE_RANGE_CENTS, sumSafeCents([agiCents, -thresholdCents]));
    const phaseTenThousandths = mulRateHalfUp(phaseCents, 10_000, RECAPTURE_RANGE_CENTS);
    const phaseInCents = math.applyRationalRate(sumSafeCents([flatTargetCents, -baseTaxCents]), BigInt(phaseTenThousandths), 10_000n);
    return Math.max(0, sumSafeCents([baseTaxCents, phaseInCents, -bracketTaxCents]));
  };
  const tier1030Cents = d(brackets[6] ?? 0);
  if (agiCents > tier1030Cents) {
    return tierRecapture(tier1030Cents, rates[6] ?? 0, rates[7] ?? 0, applyMillionths(taxableIncomeCents, rates[6] ?? 0, math));
  }
  const tier965Cents = d(brackets[5] ?? 0);
  if (agiCents > tier965Cents) {
    const lowerFloorCents =
      taxableIncomeCents > d(brackets[4] ?? 0) ? sumSafeCents([bracketTaxCents, ...increments.map((dollars) => d(dollars))]) : 0;
    return tierRecapture(tier965Cents, rates[5] ?? 0, rates[6] ?? 0, lowerFloorCents);
  }
  const startingBracket = schedule === "mfj" ? 3 : 4;
  let index = 0;
  let baseCents = 0;
  while (index < increments.length - 1 && taxableIncomeCents > d(brackets[startingBracket + index] ?? 0)) {
    baseCents = sumSafeCents([baseCents, d(increments[index] ?? 0)]);
    index++;
  }
  const phaseStartCents = index === 0 ? RECAPTURE_START_CENTS : d(brackets[startingBracket + index - 1] ?? 0);
  const phaseCents = Math.min(RECAPTURE_RANGE_CENTS, agiCents - phaseStartCents);
  const benefitCents =
    index === 0
      ? sumSafeCents([applyMillionths(taxableIncomeCents, rates[startingBracket] ?? 0, math), -bracketTaxCents])
      : d(increments[index] ?? 0);
  const phaseTenThousandths = mulRateHalfUp(phaseCents, 10_000, RECAPTURE_RANGE_CENTS);
  const incrementCents = math.applyRationalRate(benefitCents, BigInt(phaseTenThousandths), 10_000n);
  return sumSafeCents([baseCents, incrementCents]);
}

export const NY_STATE_MODULE: StateModule<"NY"> = {
  code: "NY",
  adjustAfterOtherStateCredit(params) {
    return adjustNyYonkersForOtherStateCredit(params);
  },
  calculate(input, federal, math) {
    const schedule = NY_SCHEDULE[input.filingStatus];
    const period = NY_RATE_PERIOD[input.taxYear];
    const treasury = stateFederalObligationSummary(input, federal.usTreasuryDividendCents, "NY", math);
    const treasuryCents = treasury.treasuryCents;
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const mods = input.nyModifications;
    const pensionExclusionCents = math.line(nyPensionAnnuityExclusionCents(input, federal.taxableIraAndPensionCents ?? 0));
    const ptetAddbackCents = ptetAddbackForStateCents(input, "NY", math);
    const muni = stateMuniInterestSummary(input, "NY", math);
    const additions = sumSafeCents([
      math.line(mods?.welfareSurchargeCents ?? 0),
      math.line(mods?.businessTaxAddbackCents ?? 0),
      math.line(input.nyPretaxBenefitsAdditionCents),
      math.line(sumSafeCents(input.w2s.map((w) => nyBox14PretaxCents(w)))),
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
    ]);
    const subtotal = sumSafeCents([federal.agiCents, additions]);
    const subtractions = sumSafeCents([
      treasuryCents,
      ssSubtractionCents,
      pensionExclusionCents,
      math.line(mods?.helpInterestCents ?? 0),
      math.line(input.nyAlimonyPaidSubtractionCents),
    ]);
    const agiCents = Math.max(0, sumSafeCents([subtotal, -subtractions]));
    const { nycCents: nyc, yonkersCents: yonkers, warnings: localWithholdingWarnings } = nyLocalWithholdingSummary(input, math);
    const standardCents =
      input.filingStatus === "single" && input.primaryClaimable === true
        ? d(NY_DEPENDENT_SINGLE_DEDUCTION_DOLLARS)
        : d(NY_DEDUCTIONS[schedule]);
    const nyItemized = nyItemizedDeductionDetail(input, federal, agiCents, math);
    const { deductionCents, usedItemized } = resolveStateDeduction(input, standardCents, nyItemized.itemizedCents);
    const nyMortgageOriginationChanges =
      nyItemized.hasUnverifiedPre1987Debt &&
      resolveStateDeduction(input, standardCents, nyItemized.uncappedItemizedCents).deductionCents !== deductionCents;
    const exemptionCents = d(1_000) * dependentCount(input);
    const taxableIncomeCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -exemptionCents]));
    const useTaxTable = agiCents <= RECAPTURE_START_CENTS && taxableIncomeCents < d(65_000);
    const bracketTaxCents = useTaxTable
      ? nyTableTaxCents(taxableIncomeCents, period, schedule)
      : computeProgressiveTaxCents(taxableIncomeCents, NY_BRACKETS[schedule], NY_RATES[period], input.roundingMode);
    const recaptureCents = nyRecaptureCents(agiCents, taxableIncomeCents, bracketTaxCents, period, schedule, math);
    const taxBeforeCreditsCents = sumSafeCents([bracketTaxCents, recaptureCents]);
    const householdCreditCents = input.primaryClaimable ? 0 : nyHouseholdCreditCents(input, federal.agiCents);
    const appliedHousehold = Math.min(taxBeforeCreditsCents, householdCreditCents);
    const taxAfterHouseholdCents = sumSafeCents([taxBeforeCreditsCents, -appliedHousehold]);
    const esccCents = nyEsccCents(input, federal.agiCents);
    const tentativeEic = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 30n, 100n);
    const eitcCents = Math.max(0, sumSafeCents([tentativeEic, -appliedHousehold]));
    const cdccCents = nyCdccCents(input, federal, agiCents, math);
    const tuitionCreditCents = nyTuitionCreditCents(input, math);
    const realPropertyTaxCreditCents = nyRealPropertyTaxCreditCents(input, federal.agiCents, math);
    const starCreditCents = input.taxYear >= 2025 ? math.line(input.nyStarCreditCents) : 0;
    const local = calculateNyLocalTax({
      input,
      federal,
      math,
      schedule,
      nyAgiCents: agiCents,
      taxableIncomeCents,
      nysTaxLine46Cents: taxAfterHouseholdCents,
      nysEsccCents: esccCents,
      nysCdccCents: cdccCents,
      nysEitcCents: eitcCents,
      nysTuitionCreditCents: tuitionCreditCents,
      nycWithholdingCents: nyc,
      yonkersWithholdingCents: yonkers,
    });
    const totalCdccCents = sumSafeCents([cdccCents, local.nycCdccCents]);
    const refundableCreditsTotalCents = sumSafeCents([
      esccCents,
      eitcCents,
      cdccCents,
      tuitionCreditCents,
      realPropertyTaxCreditCents,
      starCreditCents,
      local.localRefundableCreditsCents,
    ]);
    const totalTaxLine62Cents = sumSafeCents([taxAfterHouseholdCents, local.totalLocalTaxCents, local.useTaxCents]);
    const mfsHouseholdWarning = federal.agiCents <= d(32_000) ? NY_MFS_HOUSEHOLD_WARNING[input.filingStatus] : undefined;
    const builtResident = buildCalculatedStateResult(input, math, {
      code: "NY",
      formName: "Form IT-201",
      taxableIncomeCents,
      totalTaxCents: totalTaxLine62Cents,
      ...(local.totalLocalTaxCents > 0 ? { localTaxCents: local.totalLocalTaxCents } : {}),
      refundableCreditsCents: refundableCreditsTotalCents,
      additionalWithholdingCents: local.creditedLocalWithholdingCents,
      withholdingLine: "72",
      refundLine: "78",
      amountOwedLine: "80",
      warnings: [
        ...local.warnings,
        ...localWithholdingWarnings,
        ...muni.muniInterestWarnings,
        ...treasury.warnings,
        ...(mfsHouseholdWarning ? [mfsHouseholdWarning] : []),
        ...(householdCreditCents > 0 || local.nycHouseholdCreditCents > 0 ? [NY_HOUSEHOLD_DEPENDENT_WARNING] : []),
        ...nyTuitionBillsWarnings(input),
        ...nyPensionExclusionWarnings(input, pensionExclusionCents),
        ...(nyMortgageOriginationChanges
          ? [
              {
                code: "NY_MORTGAGE_ORIGINATION_REVIEW" as const,
                message:
                  "New York Form IT-196 capped mortgage interest at the 2017 $1,000,000 ($500,000 MFS) limit, but loan origination dates were not provided to verify October 13, 1987 grandfathering or home-equity rules.",
              },
            ]
          : []),
        ...ny2026CreditWarnings(input, realPropertyTaxCreditCents, starCreditCents),
      ],
      lines: [
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "20",
                label: "Interest income on state and local bonds and obligations (but not NY)",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        ...(ptetAddbackCents > 0
          ? [{ line: "PTET-ADD", label: "New York PTET federal deduction add-back", amountCents: ptetAddbackCents }]
          : []),
        { line: "24", label: "Federal AGI plus New York additions", amountCents: subtotal },
        { line: "32", label: "New York subtractions", amountCents: subtractions },
        { line: "73", label: "New York City tax withheld", amountCents: nyc },
        { line: "74", label: "Yonkers tax withheld", amountCents: yonkers },
        { line: "28", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
        ...(pensionExclusionCents > 0
          ? [{ line: "29", label: "Pension and annuity income exclusion", amountCents: pensionExclusionCents }]
          : []),
        { line: "33", label: "New York adjusted gross income", amountCents: agiCents },
        { line: "34", label: usedItemized ? "New York itemized deduction" : "New York standard deduction", amountCents: deductionCents },
        { line: "38", label: "New York taxable income", amountCents: taxableIncomeCents },
        { line: "39", label: "New York State tax before credits", amountCents: taxBeforeCreditsCents },
        ...(householdCreditCents > 0 ? [{ line: "40", label: "New York State household credit", amountCents: householdCreditCents }] : []),
        { line: "46", label: "New York State income tax", amountCents: taxAfterHouseholdCents },
        ...local.lines,
        ...(esccCents > 0 ? [{ line: "63", label: "Empire State Child Credit", amountCents: esccCents }] : []),
        ...(totalCdccCents > 0 ? [{ line: "64", label: "Child and dependent care credit", amountCents: totalCdccCents }] : []),
        ...(eitcCents > 0 ? [{ line: "65", label: "New York earned income credit", amountCents: eitcCents }] : []),
        ...(realPropertyTaxCreditCents > 0
          ? [{ line: "67", label: "Real property tax credit (IT-214)", amountCents: realPropertyTaxCreditCents }]
          : []),
        ...(tuitionCreditCents > 0 ? [{ line: "68", label: "College tuition credit", amountCents: tuitionCreditCents }] : []),
        ...(starCreditCents > 0
          ? [{ line: "71", label: "Other refundable credits (STAR credit adjustment, IT-201-ATT)", amountCents: starCreditCents }]
          : []),
      ],
    });
    const totalPaymentsCents = sumSafeCents([
      builtResident.state.withholdingCents,
      local.creditedLocalWithholdingCents,
      builtResident.state.estimatedPaymentsCents,
      math.line(refundableCreditsTotalCents),
    ]);
    const { absorbedRefundableCreditsCents: _nyAbsorbed, ...nyBaseState } = builtResident.state;
    const { absorbedRefundableCreditsCents: _nyOutAbsorbed, ...nyBaseResident } = builtResident;
    const resident: typeof builtResident = {
      ...nyBaseResident,
      state: {
        ...nyBaseState,
        totalTaxCents: math.line(totalTaxLine62Cents),
        ...(refundableCreditsTotalCents > 0 ? { refundableCreditsCents: math.line(refundableCreditsTotalCents) } : {}),
        ...(local.creditedLocalWithholdingCents > 0 ? { localWithholdingCents: math.line(local.creditedLocalWithholdingCents) } : {}),
        lines: [...builtResident.state.lines, { line: "76", label: "Total payments", amountCents: math.line(totalPaymentsCents) }],
      },
    };
    return {
      ...resident,
      ostcEligibleTaxCents: math.line(taxAfterHouseholdCents),
      ptetCreditEligibleTaxCents: 0,
      ostcIncomeBaseCents: math.line(agiCents),
      apportionment: {
        worldwideIncomeCents: () => agiCents,
        ratioScale: 10_000n,
        allowsAboveOne: true,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const sourcedAgiCents = entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : prorate(agiCents);
          const isNonresident = entry.residency === "nonresident";
          const localPartYearActive = local.nycPartYear || local.yonkersPartYear;
          const it203Credits = nyIt203RefundableCredits({
            isNonresident,
            prorate,
            taxAfterHouseholdCents,
            cdccCents,
            eitcCents,
            starCreditCents,
            localRefundableCreditsCents: localPartYearActive ? local.localRefundableCreditsCents : 0,
          });
          const apportionedTaxCents = prorate(it203Credits.baseTaxCents);
          const partYearYonkersBaseCents = Math.max(
            0,
            sumSafeCents([
              it203Credits.baseTaxCents,
              -it203Credits.partYearCdccCents,
              -it203Credits.partYearEitcCents,
              -local.nycSchoolFixedCents,
              -local.nycSchoolRateReductionCents,
            ]),
          );
          const yonkersTax =
            local.yonkersPartYear && input.nyLocalResidency?.yonkersPartYearNetStateTaxCents === undefined
              ? math.applyRationalRate(allocateYonkersIncome(input, math, partYearYonkersBaseCents), 1_675n, 10_000n)
              : local.yonkersTaxCents;
          const localPartYearCents = localPartYearActive ? sumSafeCents([local.totalLocalTaxCents, -local.yonkersTaxCents, yonkersTax]) : 0;
          const totalWithLocalCents = sumSafeCents([apportionedTaxCents, localPartYearCents]);
          const apportionedRefundableCents = it203Credits.refundableCreditsCents;
          return {
            formName: "Form IT-203",
            taxableIncomeCents: taxableIncomeCents,
            totalTaxCents: totalWithLocalCents,
            localTaxCents: localPartYearCents,
            ostcEligibleTaxCents: apportionedTaxCents,
            ptetCreditEligibleTaxCents: 0,
            ostcIncomeBaseCents: sourcedAgiCents,
            ...(localPartYearActive && local.creditedLocalWithholdingCents > 0
              ? { paymentsAdjustmentCents: local.creditedLocalWithholdingCents }
              : {}),
            ...(apportionedRefundableCents > 0 ? { refundableCreditsCents: apportionedRefundableCents } : {}),
            paymentLines: { withholding: "62", estimated: "65", refund: "68", owed: "70" },
            lines: stateLines([
              ["31", "Worldwide income after adjustments", agiCents],
              ["31 NY", "New York income after adjustments", sourcedAgiCents],
              ["37", "New York taxable income", taxableIncomeCents],
              ["38", "New York State tax before credits", taxBeforeCreditsCents],
              ...it203Credits.lines,
              ["46", `Allocated New York tax (income fraction ${(Number(ratio.num) / 10_000).toFixed(4)})`, apportionedTaxCents],
              ...(localPartYearCents > 0
                ? [
                    ["360.1-nyc", "New York City part-year tax (Form IT-360.1)", local.netNycTaxCents] as const,
                    ["360.1-yonkers", "Yonkers part-year surcharge (Form IT-360.1)", yonkersTax] as const,
                    ["360.1-total", "Form IT-360.1 local tax", localPartYearCents] as const,
                  ]
                : []),
              ...(local.nycPartYear && nyc > 0 ? ([["63", "New York City tax withheld", nyc]] as const) : []),
              ...(local.yonkersPartYear && yonkers > 0 ? ([["64", "Yonkers tax withheld", yonkers]] as const) : []),
            ]),
          };
        },
      },
    };
  },
};
