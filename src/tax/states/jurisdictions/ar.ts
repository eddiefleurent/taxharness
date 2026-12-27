import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import {
  buildCalculatedStateResult,
  dependentCount,
  federalTreasuryIncomeCents,
  filerCount,
  isJointSpouseReturn,
  isQss,
  itemizableScheduleA,
  positiveNetLongTermGainCents,
  pre2018MortgageInterestDetail,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  seniorCount,
  stateItemizedDeductionCents,
  taxableAfter,
} from "../brackets.js";
import { pre2018CasualtyLosses } from "../casualty-loss.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { taxBeforeCreditCents } from "./ar-regular-tax.js";
import {
  AR_ADDITIONAL_CREDIT_FULL_DOLLARS,
  AR_LOW_INCOME_TABLES,
  arAdditionalCreditPerPersonCents,
  arAdditionalQualifiedCreditCents,
  arLowIncomeTableTaxCents,
  arLowIncomeTier,
} from "./ar-tables.js";

const FORM_NAME = "Arkansas AR1000F";

const LOW_INCOME_ALL_SOURCES_WARNING = {
  code: "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW" as const,
  message:
    "Arkansas Low-Income Tax Table eligibility requires total income from all sources, including nontaxable Social Security benefits if any.",
};

const AR_LOW_INCOME_2026_BUFFER_CENTS = d(1_500);
const AR_ADDITIONAL_CREDIT_2026_BUFFER_CENTS = d(1_500);

const STANDARD_DEDUCTION_DOLLARS: Record<TaxYear, number> = { 2022: 2_270, 2023: 2_340, 2024: 2_410, 2025: 2_470, 2026: 2_470 };

const PERSONAL_TAX_CREDIT_CENTS = d(29);

function arLowIncomeCreditCents(
  input: TaxReturnInput,
  allSourcesIncomeCents: number,
  netAgiCents: number,
  taxAfterRegularCreditsCents: number,
  itemizing: boolean,
  regularCreditsAvailableCents: number,
): number {
  if (itemizing || taxAfterRegularCreditsCents <= 0) return 0;
  const tier = arLowIncomeTier(isQss(input) ? "hoh" : input.filingStatus, dependentCount(input));
  if (tier === null) return 0;
  const ceilingCents = d(AR_LOW_INCOME_TABLES[input.taxYear][tier].ceilingDollars);
  if (allSourcesIncomeCents > ceilingCents) return 0;
  const tableTaxCents = arLowIncomeTableTaxCents(input.taxYear, tier, netAgiCents);
  const lowIncomeTaxAfterCreditsCents = Math.max(0, sumSafeCents([tableTaxCents, -regularCreditsAvailableCents]));
  return Math.max(0, sumSafeCents([taxAfterRegularCreditsCents, -lowIncomeTaxAfterCreditsCents]));
}

function arSpouseEarnedCents(input: TaxReturnInput, owner: "primary" | "spouse"): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const se = Math.max(0, scheduleCProfitForOwner(input, owner, filerCount(input) === 2));
  const misc = input.form1099Miscs
    .filter((f) => miscOwner(f, input) === owner)
    .map((f) =>
      sumSafeCents([
        ...(f.subjectToSeTax ? [] : [f.box1RentsCents, f.box2RoyaltiesCents, f.box3OtherIncomeCents]),
        f.box6SubjectToSeTax === false ? f.box6MedicalHealthCarePaymentsCents : 0,
      ]),
    );
  const interest = input.form1099Ints.filter((f) => f.owner === owner).map((f) => Math.max(0, f.box1InterestCents));
  const dividends = input.form1099Divs.filter((f) => f.owner === owner).map((f) => Math.max(0, f.box1aOrdinaryDividendsCents));
  return sumSafeCents([...w2, se, ...misc, ...interest, ...dividends]);
}

function arProrationPercent(primaryAgiCents: number, totalAgiCents: number): number {
  if (totalAgiCents <= 0) return 50;
  const clamped = Math.min(totalAgiCents, Math.max(0, primaryAgiCents));
  return Math.floor((clamped * 200 + totalAgiCents) / (2 * totalAgiCents));
}

function status4SplitTaxCents(
  input: TaxReturnInput,
  netAgiCents: number,
  stdDedPerFilerCents: number,
  itemizedDeductionCents: number | undefined,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
  primaryRetirementAfterExemptionCents: number,
  spouseRetirementAfterExemptionCents: number,
): { taxCents: number; additionalCreditCents: number; primaryTaxableCents: number; spouseTaxableCents: number } | null {
  if (filerCount(input) !== 2) return null;
  const primaryAttributed = sumSafeCents([arSpouseEarnedCents(input, "primary"), primaryRetirementAfterExemptionCents]);
  const spouseAttributed = sumSafeCents([arSpouseEarnedCents(input, "spouse"), spouseRetirementAfterExemptionCents]);
  if (primaryAttributed <= 0 || spouseAttributed <= 0) return null;
  const totalAttributed = sumSafeCents([primaryAttributed, spouseAttributed]);
  const unearned = sumSafeCents([netAgiCents, -totalAttributed]);
  const primaryAgi =
    unearned >= 0
      ? sumSafeCents([primaryAttributed, Math.floor(unearned / 2)])
      : applyRate(netAgiCents, BigInt(primaryAttributed), BigInt(totalAttributed));
  const spouseAgi = sumSafeCents([netAgiCents, -primaryAgi]);
  const primaryDeductionCents =
    itemizedDeductionCents === undefined
      ? stdDedPerFilerCents
      : applyRate(itemizedDeductionCents, BigInt(arProrationPercent(primaryAgi, netAgiCents)), 100n);
  const spouseDeductionCents =
    itemizedDeductionCents === undefined ? stdDedPerFilerCents : sumSafeCents([itemizedDeductionCents, -primaryDeductionCents]);
  const primaryTaxable = taxableAfter(primaryAgi, primaryDeductionCents);
  const spouseTaxable = taxableAfter(spouseAgi, spouseDeductionCents);
  return {
    taxCents: sumSafeCents([taxBeforeCreditCents(primaryTaxable, input.taxYear), taxBeforeCreditCents(spouseTaxable, input.taxYear)]),
    additionalCreditCents: sumSafeCents([
      arAdditionalCreditPerPersonCents(input.taxYear, primaryTaxable),
      arAdditionalCreditPerPersonCents(input.taxYear, spouseTaxable),
    ]),
    primaryTaxableCents: primaryTaxable,
    spouseTaxableCents: spouseTaxable,
  };
}

function arModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const netLtcgCents = positiveNetLongTermGainCents(federal);
  const halfExemptCents = math.applyRationalRate(Math.min(netLtcgCents, d(10_000_000)), 1n, 2n);
  const excessExemptCents = Math.max(0, sumSafeCents([netLtcgCents, -d(10_000_000)]));
  const ltcgExemptionCents = sumSafeCents([halfExemptCents, excessExemptCents]);
  const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
  const jointSpouse = isJointSpouseReturn(input);
  const primaryPensionCents = Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0);
  const primaryIraEligibleCents = isPrimaryAtLeastAge(input, 60) ? Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0) : 0;
  const spousePensionCents = jointSpouse ? Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0) : 0;
  const spouseIraEligibleCents =
    jointSpouse && isSpouseAtLeastAge(input, 60) ? Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0) : 0;
  const primaryExemptionCents = Math.min(d(6_000), sumSafeCents([primaryPensionCents, primaryIraEligibleCents]));
  const spouseExemptionCents = Math.min(d(6_000), sumSafeCents([spousePensionCents, spouseIraEligibleCents]));
  const retirementExemptionCents = sumSafeCents([primaryExemptionCents, spouseExemptionCents]);
  const primaryRetirementAfterExemptionCents = Math.max(
    0,
    sumSafeCents([primaryPensionCents, Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0), -primaryExemptionCents]),
  );
  const spouseRetirementAfterExemptionCents = Math.max(
    0,
    sumSafeCents([
      spousePensionCents,
      jointSpouse ? Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0) : 0,
      -spouseExemptionCents,
    ]),
  );
  const ptetExclusionCents = ptetExclusionForStateCents(input, "AR", math);
  const muni = stateMuniInterestSummary(input, "AR", math);
  const netAgiCents = Math.max(
    0,
    sumSafeCents([
      federal.agiCents,
      Math.max(0, federal.deductibleHalfSeTaxCents ?? 0),
      muni.outOfStateMuniInterestCents,
      -treasuryCents,
      -ssSubtractionCents,
      -ltcgExemptionCents,
      -retirementExemptionCents,
      -ptetExclusionCents,
    ]),
  );
  return {
    treasuryCents,
    ltcgExemptionCents,
    ssSubtractionCents,
    jointSpouse,
    primaryExemptionCents,
    spouseExemptionCents,
    retirementExemptionCents,
    primaryRetirementAfterExemptionCents,
    spouseRetirementAfterExemptionCents,
    ptetExclusionCents,
    muni,
    netAgiCents,
  };
}

const AR_RESIDENT_MODULE: StateModule<"AR"> = {
  code: "AR",
  calculate: (input, federal, math) => {
    const ar = arModifiedAgiComponents(input, federal, math);
    const { netAgiCents, muni } = ar;
    const stdDedPerFilerCents = d(STANDARD_DEDUCTION_DOLLARS[input.taxYear]);
    const standardDeductionCents = stdDedPerFilerCents * filerCount(input);
    const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
    const arMortgageDetail = components ? pre2018MortgageInterestDetail(input, components, math, true) : undefined;
    const itemizedDeductionCents = sumSafeCents([
      itemizableScheduleA(input, federal)
        ? stateItemizedDeductionCents(input, netAgiCents, {
            federal,
            math,
            medicalFloorPercent: 10,
            mortgageMode: "pre2018",
            gamblingMode: "uncapped90",
          })
        : 0,
      pre2018CasualtyLosses(input, federal, netAgiCents, math).totalCents,
    ]);
    const { deductionCents, usedItemized: itemizing } = resolveStateDeduction(input, standardDeductionCents, itemizedDeductionCents);
    const arMortgageOriginationChanges =
      Boolean(arMortgageDetail?.hasUnverifiedPre1987Debt) &&
      resolveStateDeduction(
        input,
        standardDeductionCents,
        sumSafeCents([itemizedDeductionCents, arMortgageDetail?.uncappedCents ?? 0, -(arMortgageDetail?.allowedCents ?? 0)]),
      ).deductionCents !== deductionCents;
    const taxableIncomeCents = taxableAfter(netAgiCents, deductionCents);
    const mfjTaxCents = taxBeforeCreditCents(taxableIncomeCents, input.taxYear);
    const mfjAdditionalCreditCents = arAdditionalQualifiedCreditCents(input.taxYear, filerCount(input), taxableIncomeCents);
    const split = status4SplitTaxCents(
      input,
      netAgiCents,
      stdDedPerFilerCents,
      itemizing ? deductionCents : undefined,
      math.applyRationalRate,
      ar.primaryRetirementAfterExemptionCents,
      ar.spouseRetirementAfterExemptionCents,
    );
    const useSplit =
      split !== null &&
      sumSafeCents([split.taxCents, -split.additionalCreditCents]) < sumSafeCents([mfjTaxCents, -mfjAdditionalCreditCents]);
    const bracketTaxCents = useSplit ? split.taxCents : mfjTaxCents;
    const agedSpecialCount =
      (isPrimaryAtLeastAge(input, 65) && ar.primaryExemptionCents === 0 ? 1 : 0) +
      (ar.jointSpouse && isSpouseAtLeastAge(input, 65) && ar.spouseExemptionCents === 0 ? 1 : 0);
    const blindCount = (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0);
    const personalCreditCount =
      (input.filingStatus === "mfj" || input.filingStatus === "hoh" ? 2 : 1) +
      dependentCount(input) +
      seniorCount(input) +
      blindCount +
      agedSpecialCount;
    const personalCreditCents = PERSONAL_TAX_CREDIT_CENTS * personalCreditCount;
    const additionalQualifiedCreditCents = useSplit ? split.additionalCreditCents : mfjAdditionalCreditCents;
    const cdccBaseCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
    const cdccCents = math.applyRationalRate(cdccBaseCents, 20n, 100n);
    const regularCreditsAvailableCents = sumSafeCents([personalCreditCents, additionalQualifiedCreditCents, cdccCents]);
    const regularCreditsCents = Math.min(bracketTaxCents, regularCreditsAvailableCents);
    const taxAfterRegularCreditsCents = sumSafeCents([bracketTaxCents, -regularCreditsCents]);
    const lowIncomeAdditionalCents = arAdditionalQualifiedCreditCents(input.taxYear, filerCount(input), netAgiCents);
    const lowIncomeRegularCreditsCents = sumSafeCents([personalCreditCents, lowIncomeAdditionalCents, cdccCents]);
    const taxExemptInterestCents = sumSafeCents([
      ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
      ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
    ]);
    const nontaxableSsCents = Math.max(0, sumSafeCents([federal.socialSecurityGrossCents ?? 0, -ar.ssSubtractionCents]));
    const allSourcesIncomeCents = sumSafeCents([federal.totalIncomeCents ?? federal.agiCents, taxExemptInterestCents, nontaxableSsCents]);
    const lowIncomeCreditCents =
      ar.retirementExemptionCents > 0
        ? 0
        : arLowIncomeCreditCents(
            input,
            allSourcesIncomeCents,
            netAgiCents,
            taxAfterRegularCreditsCents,
            itemizing,
            lowIncomeRegularCreditsCents,
          );
    const creditCents = sumSafeCents([regularCreditsCents, lowIncomeCreditCents]);
    const taxCents = sumSafeCents([bracketTaxCents, -creditCents]);
    const lowIncomeTier = arLowIncomeTier(isQss(input) ? "hoh" : input.filingStatus, dependentCount(input));
    const nearLowIncomeCeiling =
      !itemizing &&
      ar.retirementExemptionCents === 0 &&
      lowIncomeTier !== null &&
      allSourcesIncomeCents > 0 &&
      allSourcesIncomeCents <=
        sumSafeCents([d(AR_LOW_INCOME_TABLES[input.taxYear][lowIncomeTier].ceilingDollars), AR_LOW_INCOME_2026_BUFFER_CENTS]);
    const additionalFullCents = d(AR_ADDITIONAL_CREDIT_FULL_DOLLARS[input.taxYear]);
    const additionalPhaseoutMaxCents = sumSafeCents([additionalFullCents, d(1_100), AR_ADDITIONAL_CREDIT_2026_BUFFER_CENTS]);
    const inAdditionalCreditPhaseout = (cents: number) => cents >= additionalFullCents && cents <= additionalPhaseoutMaxCents;
    const nearAdditionalCreditPhaseout =
      useSplit && split !== null
        ? inAdditionalCreditPhaseout(split.primaryTaxableCents) || inAdditionalCreditPhaseout(split.spouseTaxableCents)
        : inAdditionalCreditPhaseout(taxableIncomeCents);
    return buildCalculatedStateResult(input, math, {
      code: "AR",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      appliedCreditsCents: creditCents,
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(muni.outOfStateMuniInterestCents > 0
          ? [{ line: "MUNI-ADD", label: "Out-of-state municipal bond interest addition", amountCents: muni.outOfStateMuniInterestCents }]
          : []),
        ...(ar.ptetExclusionCents > 0
          ? [{ line: "PTET-EXCL", label: "Arkansas PTET pass-through income exclusion", amountCents: ar.ptetExclusionCents }]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: ar.treasuryCents },
        { line: "2b", label: "Arkansas net capital gain exemption (50%, 100% over $10M)", amountCents: ar.ltcgExemptionCents },
        ...(ar.retirementExemptionCents > 0
          ? [{ line: "2c", label: "Arkansas retirement income exemption ($6,000 per taxpayer)", amountCents: ar.retirementExemptionCents }]
          : []),
        { line: "3", label: itemizing ? "Arkansas itemized deductions" : "Arkansas standard deduction", amountCents: deductionCents },
        { line: "5", label: "Arkansas taxable income", amountCents: taxableIncomeCents },
        { line: "6", label: "Arkansas income tax before credit", amountCents: bracketTaxCents },
        { line: "7", label: "Arkansas personal, child care, and low-income credits", amountCents: creditCents },
        { line: "8", label: "Arkansas income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "15", refund: "21", owed: "20" },
      warnings: [
        ...muni.muniInterestWarnings,
        ...(arMortgageOriginationChanges
          ? [
              {
                code: "AR_MORTGAGE_ORIGINATION_REVIEW" as const,
                message:
                  "Arkansas Form AR3 capped mortgage interest at the pre-2018 $1,000,000 ($500,000 MFS) limit (Ark. Code 26-51-415), but loan origination dates were not provided to verify October 13, 1987 grandfathering or home-equity rules.",
              },
            ]
          : []),
        ...(lowIncomeCreditCents > 0 &&
        includedSsa1099s(
          input.ssa1099s,
          taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages,
        ).length === 0
          ? [LOW_INCOME_ALL_SOURCES_WARNING]
          : []),
        ...provisional2026WarningsIf(input.taxYear, true, "AR_TAX_TABLES_2026_ESTIMATE"),
        ...provisional2026WarningsIf(input.taxYear, lowIncomeCreditCents > 0 || nearLowIncomeCeiling, "AR_LOW_INCOME_TABLE_2026_ESTIMATE"),
        ...provisional2026WarningsIf(input.taxYear, nearAdditionalCreditPhaseout, "AR_ADDITIONAL_CREDIT_2026_ESTIMATE"),
      ],
    });
  },
};

export const AR_STATE_MODULE = withRatioOfTaxApportionment(
  AR_RESIDENT_MODULE,
  "Form AR1000NR",
  (input, federal, math) => arModifiedAgiComponents(input, federal, math).netAgiCents,
);
