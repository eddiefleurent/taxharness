import type { EngineWarning } from "../../core/engine-warning.js";
import { computePrintedTariffTaxCents, d, summarizeNecAndMisc, taxParamsFor } from "../../core/index.js";
import { roundRationalHalfUpToCents, sumSafeCents } from "../../core/money.js";
import type { FederalDependent, StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  filerCount,
  seniorCount,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { currentYearDispositionGainCents } from "../dispositions.js";
import { isJointSpouseReturn } from "../joint-spouse.js";
import { daysInTaxYear, residentMonthsAtLeast15Days } from "../move-dates.js";
import { outOfStateMuniInterestCents, stateMuniInterestSummary } from "../muni-interest.js";
import { percentCreditCents } from "../northeast-helpers.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import { structuredScheduleEStateAmounts } from "../schedule-e-structured.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { NJ_PROP_TAX_PRINCIPAL_RESIDENCE_WARNING, njPartYearOutcome, njPropertyTaxOutcome } from "./nj-credits.js";
import { njW2WagesCents, njWagesCents } from "./nj-wages.js";

const NJ_SINGLE_BRACKETS = [20_000, 35_000, 40_000, 75_000, 500_000, 1_000_000];
const NJ_SINGLE_RATES = [14_000, 17_500, 35_000, 55_250, 63_700, 89_700, 107_500];
const NJ_JOINT_BRACKETS = [20_000, 50_000, 70_000, 80_000, 150_000, 500_000, 1_000_000];
const NJ_JOINT_RATES = [14_000, 17_500, 24_500, 35_000, 55_250, 63_700, 89_700, 107_500];
const NJ_CDCC_BANDS: readonly (readonly [number, number])[] = [
  [30_000, 50],
  [60_000, 40],
  [90_000, 30],
  [120_000, 20],
  [150_000, 10],
];
const NJ_CTC_TIER_TOPS_CENTS = [d(30_000), d(40_000), d(50_000), d(60_000), d(80_000)];
const NJ_CTC_PER_CHILD_DOLLARS: Record<TaxYear, readonly number[]> = {
  2022: [500, 400, 300, 200, 100],
  2023: [1_000, 800, 600, 400, 200],
  2024: [1_000, 800, 600, 400, 200],
  2025: [1_000, 800, 600, 400, 200],
  2026: [1_250, 1_000, 750, 500, 250],
};

function njDependentAgeYears(dependent: FederalDependent, taxYear: TaxYear): number | undefined {
  const birthYear = dependent.eicDetails?.birthYear;
  return dependent.age ?? (birthYear === undefined ? undefined : taxYear - birthYear);
}

function njCtcEligibleChildCount(input: TaxReturnInput): number {
  if (input.filingStatus === "mfs") return 0;
  return (
    input.federalDependentCredits?.dependents?.filter((dependent) => {
      const age = njDependentAgeYears(dependent, input.taxYear);
      return age !== undefined && age >= 0 && age <= 5;
    }).length ?? 0
  );
}

function njCtcFullYearCents(input: TaxReturnInput, taxableIncomeCents: number): number {
  const count = njCtcEligibleChildCount(input);
  if (count === 0) return 0;
  const tier = NJ_CTC_TIER_TOPS_CENTS.findIndex((topCents) => taxableIncomeCents <= topCents);
  if (tier < 0) return 0;
  return count * d(NJ_CTC_PER_CHILD_DOLLARS[input.taxYear][tier] ?? 0);
}

function njRetirementEligible(input: TaxReturnInput, owner: "primary" | "spouse"): boolean {
  if (owner === "primary") return (input.primaryAge ?? 0) >= 62 || input.primaryBlind === true;
  return filerCount(input) === 2 && ((input.spouseAge ?? 0) >= 62 || input.spouseBlind === true);
}

function njOtherRetirementEligible(input: TaxReturnInput, owner: "primary" | "spouse"): boolean {
  if (owner === "primary") return (input.primaryAge ?? 0) >= 62;
  return filerCount(input) === 2 && (input.spouseAge ?? 0) >= 62;
}

function njPensionCentsForOwner(federal: StateFederalContext, owner: "primary" | "spouse"): number {
  const pensionCents =
    owner === "primary"
      ? sumSafeCents([federal.primaryTaxableNonIraPensionCents ?? 0, federal.primaryTaxableIraDistributionCents ?? 0])
      : sumSafeCents([federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0]);
  return Math.max(0, pensionCents);
}

function njMonthsAreEstimated(entry: StateResidency | undefined, taxYear: TaxYear): boolean {
  if (!entry || entry.residentMonths !== undefined) return false;
  return residentMonthsAtLeast15Days(entry.startDate, entry.endDate, taxYear) === null;
}

const NJ_PART_YEAR_MONTHS_ESTIMATED_WARNING = {
  code: "NJ_PART_YEAR_MONTHS_ESTIMATED" as const,
  message:
    "New Jersey EITC and Child Tax Credit for a part-year resident are prorated by qualifying calendar months in New Jersey (a month counts only with at least 15 resident days, so Jan 18–Feb 14 qualifies for 0 months). " +
    "No explicit move dates or resident-month count was provided, so months were estimated from resident days or the apportionment ratio; enter actual dates or months to remove this estimate.",
};

function njEffectiveResidentMonths(entry: StateResidency | undefined, taxYear: TaxYear): number | undefined {
  if (!entry) return undefined;
  if (entry.residentMonths !== undefined) return entry.residentMonths;
  const fromDates = residentMonthsAtLeast15Days(entry.startDate, entry.endDate, taxYear);
  if (fromDates !== null) return fromDates;
  if (entry.residentDays !== undefined) {
    const estimatedMonths = roundRationalHalfUpToCents(BigInt(entry.residentDays) * 12n, BigInt(daysInTaxYear(taxYear)));
    return Math.min(12, Math.max(0, estimatedMonths));
  }
  return undefined;
}

export const NJ_STATE_MODULE: StateModule<"NJ"> = {
  code: "NJ",
  calculate(input, federal, math) {
    const { line } = math;
    const useJointSchedule = input.filingStatus === "mfj" || input.filingStatus === "hoh";
    const wagesCents = njWagesCents(input, federal, math);
    const muni = stateMuniInterestSummary(input, "NJ", math);
    const interestCents = line(sumSafeCents([...input.form1099Ints.map((form) => form.box1InterestCents), muni.taxableIntCents]));
    const dividendsCents = taxableAfter(
      line(sumSafeCents([...input.form1099Divs.map((form) => form.box1aOrdinaryDividendsCents), muni.taxableDivCents])),
      line(federal.usTreasuryDividendCents),
    );
    const gainsCents = currentYearDispositionGainCents(input, math);
    const imported = summarizeNecAndMisc(
      input,
      taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true),
      math,
    );
    const businessCents = Math.max(0, imported.scheduleCNetProfitCents);
    const structuredScheduleE = structuredScheduleEStateAmounts(input, math);
    const supplementalCents = line(
      sumSafeCents([
        Math.max(0, sumSafeCents([input.scheduleEOrdinaryIncomeCents, imported.miscScheduleECents])),
        Math.max(0, structuredScheduleE.k1PartnershipCents),
        Math.max(0, structuredScheduleE.k1SCorpCents),
        Math.max(0, structuredScheduleE.rentalNetCents),
      ]),
    );
    const pensionCents = line(federal.taxableIraAndPensionCents ?? 0);
    const otherCents = line(Math.max(0, federal.otherIncomeCents ?? 0));
    const ptetAddbackCents = ptetAddbackForStateCents(input, "NJ", math);
    const grossIncomeCents = sumSafeCents([
      wagesCents,
      interestCents,
      dividendsCents,
      gainsCents,
      businessCents,
      supplementalCents,
      pensionCents,
      otherCents,
      ptetAddbackCents,
    ]);
    const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
    const exemptionCents = d(filerCount(input) * 1_000 + dependentCount(input) * 1_500 + seniorCount(input) * 1_000 + blindCount * 1_000);
    const filingThresholdCents = d(useJointSchedule ? 20_000 : 10_000);
    const taxOn = (base: number) =>
      grossIncomeCents <= filingThresholdCents
        ? 0
        : computePrintedTariffTaxCents({
            taxableIncomeCents: base,
            brackets: bracketTable(
              useJointSchedule ? NJ_JOINT_BRACKETS : NJ_SINGLE_BRACKETS,
              useJointSchedule ? NJ_JOINT_RATES : NJ_SINGLE_RATES,
            ),
            bandWidthCents: d(50),
            tableCeilingCents: d(100_000),
            aboveCeilingRounding: input.roundingMode,
            evaluateBracketTax: computeBracketTaxCents,
          });
    const njEntry = input.partYearStates?.find((entry) => entry.state === "NJ");
    const njResidency = njEntry?.residency ?? "full_year";
    const njMonths = njEffectiveResidentMonths(njEntry, input.taxYear);
    const njProrateByResidency = (amountCents: number) =>
      njMonths !== undefined
        ? math.applyRationalRate(amountCents, BigInt(njMonths), 12n)
        : njEntry?.apportionmentRatio !== undefined
          ? math.applyRate(amountCents, njEntry.apportionmentRatio)
          : amountCents;
    const jointSpouse = isJointSpouseReturn(input);
    const retirementCapCents = d(jointSpouse ? 100_000 : input.filingStatus === "mfs" ? 50_000 : 75_000);
    const retirementPct: readonly [bigint, bigint] =
      grossIncomeCents > d(125_000)
        ? jointSpouse
          ? [1n, 4n]
          : input.filingStatus === "mfs"
            ? [1n, 8n]
            : [3n, 16n]
        : jointSpouse
          ? [1n, 2n]
          : input.filingStatus === "mfs"
            ? [1n, 4n]
            : [3n, 8n];
    const eligibleOwners = (["primary", "spouse"] as const).filter((owner) => njRetirementEligible(input, owner));
    const eligiblePensionCents = sumSafeCents(eligibleOwners.map((owner) => njPensionCentsForOwner(federal, owner)));
    const prorateRetirementCap = (amountCents: number) =>
      njResidency === "part_year" && grossIncomeCents <= d(100_000) ? njProrateByResidency(amountCents) : amountCents;
    let pensionExclusionCents = 0;
    if (eligibleOwners.length > 0 && grossIncomeCents <= d(150_000) && eligiblePensionCents > 0) {
      pensionExclusionCents =
        grossIncomeCents <= d(100_000)
          ? Math.min(eligiblePensionCents, prorateRetirementCap(retirementCapCents))
          : math.applyRationalRate(eligiblePensionCents, retirementPct[0], retirementPct[1]);
    }
    const worksheetMaxExclusionCents =
      grossIncomeCents <= d(100_000)
        ? prorateRetirementCap(retirementCapCents)
        : math.applyRationalRate(grossIncomeCents, retirementPct[0], retirementPct[1]);
    let otherRetirementExclusionCents = 0;
    const otherEligibleOwners = (["primary", "spouse"] as const).filter((owner) => njOtherRetirementEligible(input, owner));
    const retirementEarningsCents = sumSafeCents([
      Math.max(0, wagesCents),
      businessCents,
      Math.max(0, structuredScheduleE.k1PartnershipCents),
      Math.max(0, structuredScheduleE.k1SCorpCents),
    ]);
    if (
      otherEligibleOwners.length > 0 &&
      grossIncomeCents <= d(150_000) &&
      retirementEarningsCents <= d(3_000) &&
      worksheetMaxExclusionCents > pensionExclusionCents
    ) {
      const allFilersEligible = filerCount(input) === 1 ? otherEligibleOwners.includes("primary") : otherEligibleOwners.length === 2;
      let excludableIncomeCents = 0;
      if (allFilersEligible) {
        excludableIncomeCents = Math.max(0, sumSafeCents([grossIncomeCents, -pensionExclusionCents]));
      } else {
        const attributedCents = sumSafeCents(
          otherEligibleOwners.flatMap((owner) => [
            sumSafeCents(input.w2s.filter((w2) => w2.owner === owner).map(njW2WagesCents)),
            sumSafeCents(input.form1099Ints.filter((form) => form.owner === owner).map((form) => form.box1InterestCents)),
            sumSafeCents(
              input.form1099Divs
                .filter((form) => form.owner === owner)
                .map((form) => sumSafeCents([form.box1aOrdinaryDividendsCents, -form.usTreasuryDividendCents])),
            ),
            outOfStateMuniInterestCents(
              {
                ...input,
                form1099Ints: input.form1099Ints.filter((form) => form.owner === owner),
                form1099Divs: input.form1099Divs.filter((form) => form.owner === owner),
              },
              "NJ",
              math,
            ),
            njPensionCentsForOwner(federal, owner),
          ]),
        );
        excludableIncomeCents = Math.max(0, sumSafeCents([attributedCents, -pensionExclusionCents]));
      }
      otherRetirementExclusionCents = Math.min(sumSafeCents([worksheetMaxExclusionCents, -pensionExclusionCents]), excludableIncomeCents);
    }
    const retirementExclusionCents = sumSafeCents([pensionExclusionCents, otherRetirementExclusionCents]);
    const njGrossIncomeCents = Math.max(0, sumSafeCents([grossIncomeCents, -retirementExclusionCents]));
    const taxableBeforePropTaxCents = Math.max(0, sumSafeCents([njGrossIncomeCents, -exemptionCents]));
    const realEstateCents = Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0);
    const eligibleForPropTax = grossIncomeCents > filingThresholdCents || seniorCount(input) > 0 || blindCount > 0;
    const { propTaxDeductionCents, propTaxCreditCents, taxableIncomeCents, taxBeforeCreditsCents } = njPropertyTaxOutcome({
      realEstateCents: njResidency === "full_year" ? realEstateCents : 0,
      eligible: eligibleForPropTax,
      filingStatus: input.filingStatus,
      taxableBeforePropTaxCents,
      taxOn,
      mfsLivedApartAllYear: input.mfsLivedApartAllYear,
    });
    const cdccBaseCents = federal.childAndDependentCareCreditCents ?? 0;
    const cdccCents = njResidency === "nonresident" ? 0 : percentCreditCents(cdccBaseCents, taxableIncomeCents, NJ_CDCC_BANDS, math);
    const fedEicCents = federal.earnedIncomeCreditCents ?? 0;
    const eitcCents =
      njResidency === "nonresident"
        ? 0
        : math.applyRationalRate(njResidency === "part_year" ? njProrateByResidency(fedEicCents) : fedEicCents, 40n, 100n);
    const ctcFullYearCents = njCtcFullYearCents(input, taxableIncomeCents);
    const ctcCents =
      njResidency === "nonresident" ? 0 : njResidency === "part_year" ? njProrateByResidency(ctcFullYearCents) : ctcFullYearCents;
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      taxBeforeCreditsCents,
      sumSafeCents([cdccCents, eitcCents, ctcCents, propTaxCreditCents]),
    );
    const warnings: EngineWarning[] = [...muni.muniInterestWarnings];
    if (njResidency === "part_year" && njMonthsAreEstimated(njEntry, input.taxYear) && (fedEicCents > 0 || ctcFullYearCents > 0)) {
      warnings.push(NJ_PART_YEAR_MONTHS_ESTIMATED_WARNING);
    }
    if (propTaxDeductionCents > 0 || propTaxCreditCents > 0) {
      warnings.push(NJ_PROP_TAX_PRINCIPAL_RESIDENCE_WARNING);
    }
    const calculatedResident = buildCalculatedStateResult(input, math, {
      code: "NJ",
      formName: "Form NJ-1040",
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      withholdingLine: "55",
      refundLine: "80",
      amountOwedLine: "79",
      ...(warnings.length > 0 && { warnings }),
      lines: [
        { line: "15", label: "Wages, salaries, tips, and other employee compensation", amountCents: wagesCents },
        { line: "16a", label: "New Jersey taxable interest", amountCents: interestCents },
        ...(dividendsCents > 0 ? [{ line: "17", label: "New Jersey taxable dividends", amountCents: dividendsCents }] : []),
        { line: "19", label: "Net gains from disposition of property", amountCents: gainsCents },
        { line: "20a", label: "Taxable pensions, annuities, and IRA withdrawals", amountCents: pensionCents },
        { line: "25", label: "Other income", amountCents: otherCents },
        ...(ptetAddbackCents > 0
          ? [{ line: "PTET-ADD", label: "New Jersey PTET federal deduction add-back", amountCents: ptetAddbackCents }]
          : []),
        ...(retirementExclusionCents > 0 ? [{ line: "27", label: "Total income", amountCents: grossIncomeCents }] : []),
        ...(pensionExclusionCents > 0 ? [{ line: "28a", label: "Pension/retirement exclusion", amountCents: pensionExclusionCents }] : []),
        ...(otherRetirementExclusionCents > 0
          ? [{ line: "28b", label: "Other retirement income exclusion", amountCents: otherRetirementExclusionCents }]
          : []),
        ...(retirementExclusionCents > 0 ? [{ line: "28c", label: "Total exclusion amount", amountCents: retirementExclusionCents }] : []),
        { line: "29", label: "New Jersey gross income", amountCents: njGrossIncomeCents },
        { line: "30", label: "Personal exemptions", amountCents: exemptionCents },
        ...(propTaxDeductionCents > 0 ? [{ line: "41", label: "Property tax deduction", amountCents: propTaxDeductionCents }] : []),
        { line: "42", label: "New Jersey taxable income", amountCents: taxableIncomeCents },
        { line: "43", label: "New Jersey income tax", amountCents: taxBeforeCreditsCents },
        ...(propTaxCreditCents > 0 ? [{ line: "56", label: "Property tax credit", amountCents: propTaxCreditCents }] : []),
        ...(eitcCents > 0
          ? [{ line: "58", label: "New Jersey earned income tax credit (40% of federal EIC)", amountCents: eitcCents }]
          : []),
        ...(ctcCents > 0 ? [{ line: "65", label: "New Jersey Child Tax Credit", amountCents: ctcCents }] : []),
      ],
    });
    const resident = {
      ...calculatedResident,
      state: {
        ...calculatedResident.state,
        lines: calculatedResident.state.lines.map((row) => (row.line === "est" ? { ...row, line: "57" } : row)),
      },
    };
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => grossIncomeCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const sourcedGrossCents =
            entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : prorate(grossIncomeCents);
          if (entry.residency === "part_year") {
            const months = njEffectiveResidentMonths(entry, input.taxYear);
            const prorateByMonths = (amountCents: number) =>
              months !== undefined ? math.applyRationalRate(amountCents, BigInt(months), 12n) : prorate(amountCents);
            const exemption = prorateByMonths(exemptionCents);
            const partYear = njPartYearOutcome({
              input,
              taxOn,
              prorateByMonths,
              sourcedGrossCents,
              retirementExclusionCents,
              exemptionCents: exemption,
              realEstateCents,
              eligibleForPropTax,
              fullYearCdccCents: cdccCents,
              fedEicCents,
              ctcFullYearCents,
              months,
              math,
            });
            return {
              formName: "Form NJ-1040 (Part-Year)",
              taxableIncomeCents: partYear.taxableIncomeCents,
              totalTaxCents: partYear.totalTaxCents,
              ostcEligibleTaxCents: partYear.totalTaxCents,
              ...(partYear.refundableCreditsCents > 0 ? { refundableCreditsCents: partYear.refundableCreditsCents } : {}),
              paymentLines: { withholding: "55", estimated: "57", refund: "80", owed: "79" },
              lines: partYear.lines,
              ...(partYear.warnings.length > 0 && { warnings: partYear.warnings }),
            };
          }
          const nrSettled = splitRefundableCredits(taxBeforeCreditsCents, propTaxCreditCents);
          const apportionedTaxCents = prorate(nrSettled.totalTaxCents);
          const apportionedOstcTaxCents = prorate(nrSettled.ostcEligibleTaxCents);
          const apportionedRefundableCents = prorate(nrSettled.refundableCreditsCents);
          const apportionedAbsorbedCents = prorate(nrSettled.absorbedRefundableCreditsCents);
          return {
            formName: "Form NJ-1040NR",
            taxableIncomeCents,
            totalTaxCents: apportionedTaxCents,
            ostcEligibleTaxCents: apportionedOstcTaxCents,
            ...(apportionedRefundableCents > 0 ? { refundableCreditsCents: apportionedRefundableCents } : {}),
            ...(apportionedAbsorbedCents > 0 ? { absorbedRefundableCreditsCents: apportionedAbsorbedCents } : {}),
            paymentLines: { withholding: "50", estimated: "51", refund: "64", owed: "58" },
            lines: stateLines([
              ["29 A", "Gross income from all sources", grossIncomeCents],
              ["29 B", "Gross income from New Jersey sources", sourcedGrossCents],
              ["39", "New Jersey taxable income from all sources", taxableIncomeCents],
              ["40", "Tax on worldwide income", taxBeforeCreditsCents],
              ["42", `New Jersey income tax (income fraction ${(Number(ratio.num) / 10_000).toFixed(4)})`, apportionedTaxCents],
            ]),
          };
        },
      },
    };
  },
};
