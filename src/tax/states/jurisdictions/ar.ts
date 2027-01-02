import {
  computeForm2441RatePercent,
  d,
  includedSsa1099s,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  taxParamsFor,
} from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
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
import { preObbbaDependentCareAdditionCents, preObbbaForm2441EligibleExpensesCents } from "../pre-obbba-dependent-care.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { taxBeforeCreditCents } from "./ar-regular-tax.js";
import { arPrimaryShareOfOtherIncomeCents, status4SplitTaxCents } from "./ar-status4.js";
import {
  AR_ADDITIONAL_CREDIT_FULL_DOLLARS,
  AR_LOW_INCOME_TABLES,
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

const STANDARD_DEDUCTION_DOLLARS: Record<TaxYear, number> = { 2022: 2_270, 2023: 2_340, 2024: 2_410, 2025: 2_470, 2026: 2_540 };

const PERSONAL_TAX_CREDIT_CENTS = d(29);

function arCdccBaseCents(input: TaxReturnInput, federal: StateFederalContext, dependentCareAddbackCents: number, math: LineMath): number {
  const cdccBaseCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
  if (input.taxYear < 2026) return cdccBaseCents;
  const preObbbaCdccAgiCents = sumSafeCents([federal.agiCents, dependentCareAddbackCents]);
  const preObbbaRate = computeForm2441RatePercent(
    preObbbaCdccAgiCents,
    taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus],
  );
  if (dependentCareAddbackCents > 0 || federal.form2441EligibleExpensesCents !== undefined) {
    return math.applyRationalRate(preObbbaForm2441EligibleExpensesCents(input, federal, math), BigInt(preObbbaRate), 100n);
  }
  if (cdccBaseCents <= 0) return cdccBaseCents;
  const form2441Rate = federal.form2441CreditRatePercent ?? 0;
  return form2441Rate > 0 ? math.applyRationalRate(cdccBaseCents, BigInt(preObbbaRate), BigInt(form2441Rate)) : cdccBaseCents;
}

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
  const dependentCareAddbackCents = preObbbaDependentCareAdditionCents(input, federal, math);
  const muni = stateMuniInterestSummary(input, "AR", math);
  const netAgiCents = Math.max(
    0,
    sumSafeCents([
      federal.agiCents,
      Math.max(0, federal.deductibleHalfSeTaxCents ?? 0),
      dependentCareAddbackCents,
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
    dependentCareAddbackCents,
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
            charitableMode: "noFloor",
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
      federal.primaryCapitalGainLossCents ?? 0,
      federal.spouseCapitalGainLossCents ?? 0,
      ar.ltcgExemptionCents,
      ar.dependentCareAddbackCents,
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
    const cdccCents = math.applyRationalRate(arCdccBaseCents(input, federal, ar.dependentCareAddbackCents, math), 20n, 100n);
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
    const allSourcesIncomeCents = sumSafeCents([
      federal.totalIncomeCents ?? federal.agiCents,
      ar.dependentCareAddbackCents,
      taxExemptInterestCents,
      nontaxableSsCents,
    ]);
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
    const resident = buildCalculatedStateResult(input, math, {
      code: "AR",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      deductionUsed: itemizing ? "itemized" : "standard",
      appliedCreditsCents: creditCents,
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(ar.dependentCareAddbackCents > 0
          ? [
              {
                line: "IRC129-ADD",
                label: "Dependent care benefits above Arkansas exclusion limit",
                amountCents: ar.dependentCareAddbackCents,
              },
            ]
          : []),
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
    const otherStatesIncomeTaxCents = (entries: readonly { otherState: string; incomeCents: number }[]) => {
      const totalIncomeCents = sumSafeCents(entries.map((entry) => entry.incomeCents));
      const jointCents = taxBeforeCreditCents(taxableAfter(taxableIncomeCents, totalIncomeCents), input.taxYear);
      if (!useSplit) return sumSafeCents([math.line(bracketTaxCents), -math.line(jointCents)]);
      const rawPrimaryCents = sumSafeCents(
        entries.map((entry) =>
          arPrimaryShareOfOtherIncomeCents(
            input,
            entry.otherState,
            entry.incomeCents,
            split.primaryAgiCents,
            netAgiCents,
            math.applyRationalRate,
          ),
        ),
      );
      const primaryCents = Math.min(totalIncomeCents, Math.max(0, rawPrimaryCents));
      const splitCents = split.taxWithoutCents(primaryCents, sumSafeCents([totalIncomeCents, -primaryCents]));
      return sumSafeCents([math.line(bracketTaxCents), -math.line(Math.min(jointCents, splitCents))]);
    };
    return {
      ...resident,
      otherStateIncomeTaxCents: (incomeCents, otherState) => otherStatesIncomeTaxCents([{ otherState, incomeCents }]),
      otherStatesIncomeTaxCents,
    };
  },
};

export const AR_STATE_MODULE = withRatioOfTaxApportionment(
  AR_RESIDENT_MODULE,
  "Form AR1000NR",
  (input, federal, math) => arModifiedAgiComponents(input, federal, math).netAgiCents,
);
