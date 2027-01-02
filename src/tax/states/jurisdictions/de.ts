import type { EngineWarning } from "../../core/engine-warning.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeProgressiveTaxCents,
  federalSaltCapCents,
  filerCount,
  isQss,
  optionalScheduleA,
  resolveStateDeduction,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { exemptionCount, stateAgiCents, treasuryInterestCents } from "../northeast-helpers.js";
import { ownStateRefundCents, stateRefundSubtraction } from "../own-state-refund.js";
import { proratedDeductionApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { buildDeApportionment, computeDePensionExclusion, computeDeSeparateSpouseTax } from "./de-separate-tax.js";

const DE_RATES = [0, 22_000, 39_000, 48_000, 52_000, 55_500, 66_000];
const DE_TOPS = [2_000, 5_000, 10_000, 20_000, 25_000, 60_000];

const DE_STANDARD: Record<FilingStatus, number> = { single: 325_000, hoh: 325_000, mfs: 325_000, mfj: 650_000 };

export const DE_PERSONAL_CREDIT_CENTS = 11_000;
export const DE_FORM_NAME = "Form PIT-RES";

const DE_LOCAL_INCOME_TAX_WARNING: EngineWarning = {
  code: "DE_LOCAL_INCOME_TAX",
  message:
    "Delaware local wage taxes (such as the City of Wilmington earned income tax) are not included. Review any applicable local return separately.",
};

const DE_PYNR_SEPARATE_TAX_WARNING: EngineWarning = {
  code: "DE_PYNR_SEPARATE_TAX_ELECTION",
  message:
    "Delaware tax uses separate computation for spouses who file a joint federal return. Form PIT-NON has no combined status: file two Filing Status 3 returns. The estimate applies one household proration decimal; recompute each spouse's own decimal before filing.",
};

const DE_PART_YEAR_CREDITS_RESIDENT_ONLY_WARNING: EngineWarning = {
  code: "DE_PART_YEAR_CREDITS_RESIDENT_ONLY",
  message:
    "Delaware Child and Dependent Care Credit and Earned Income Tax Credit apply only to resident Form PIT-RES returns (30 Del. C. §§ 1114(a), 1117, 1126) and are not claimed on Form PIT-NON (Form 200-02).",
};

function calculateDe(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const muni = stateMuniInterestSummary(input, "DE", math);
  const refund = stateRefundSubtraction(ownStateRefundCents(input, federal, "DE", math));
  const baseAgiCents = Math.max(
    0,
    sumSafeCents([
      stateAgiCents(federal, math),
      muni.outOfStateMuniInterestCents,
      -(federal.socialSecurityTaxableCents ?? 0),
      -refund.cents,
    ]),
  );
  const pSenior = isPrimaryAtLeastAge(input, 65) ? 1 : 0;
  const sSenior = filerCount(input) === 2 && isSpouseAtLeastAge(input, 65) ? 1 : 0;
  const seniors = seniorCount(input);
  const eligibleRetirementInvestmentCents = Math.max(
    0,
    sumSafeCents([
      federal.taxableIraAndPensionCents ?? 0,
      federal.taxableInterestCents,
      federal.ordinaryDividendsCents,
      Math.max(0, federal.combinedCapitalGainLossCents),
      Math.max(0, federal.scheduleEOrdinaryIncomeCents ?? 0),
      -treasuryInterestCents(federal, math),
    ]),
  );
  const pAge60 = isPrimaryAtLeastAge(input, 60) || isPrimaryAtLeastAge(input, 65);
  const sAge60 = filerCount(input) === 2 && (isSpouseAtLeastAge(input, 60) || isSpouseAtLeastAge(input, 65));
  const pensionExclusion = computeDePensionExclusion(input, federal, eligibleRetirementInvestmentCents, pAge60, sAge60, math);
  const agiCents = Math.max(0, sumSafeCents([baseAgiCents, -pensionExclusion.total]));
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  const standardWithSeniorCents = sumSafeCents([
    DE_STANDARD[isQss(input) ? "single" : input.filingStatus],
    d(2_500) * (seniors + blindCount),
  ]);
  const deVolunteerMileageAddOnCents = input.scheduleA ? math.line(Math.max(0, input.scheduleA.charitableVolunteerMiles ?? 0) * 26) : 0;
  const itemizedCents = optionalScheduleA(input, federal)
    ? sumSafeCents([
        stateItemizedDeductionCents(input, agiCents, {
          federal,
          math,
          realEstateTaxCapCents: federalSaltCapCents(input, federal.agiCents, math),
          includeCasualtyAndTheftLosses: true,
        }),
        deVolunteerMileageAddOnCents,
      ])
    : 0;
  const { deductionCents, usedItemized: itemizing } = resolveStateDeduction(input, standardWithSeniorCents, itemizedCents);
  const taxableCents = Math.max(0, sumSafeCents([agiCents, -deductionCents]));
  const taxOn = (amount: number) => computeProgressiveTaxCents(amount, DE_TOPS, DE_RATES, input.roundingMode);
  const jointBeforeCreditCents = taxOn(taxableCents);
  let beforeCreditCents = jointBeforeCreditCents;
  const deResidency = input.partYearStates?.find((entry) => entry.state === "DE")?.residency ?? "full_year";
  const fullYear = deResidency === "full_year";
  const creditCents = DE_PERSONAL_CREDIT_CENTS * (exemptionCount(input) + (pAge60 ? 1 : 0) + (sAge60 ? 1 : 0));
  const sep = computeDeSeparateSpouseTax({
    input,
    federal,
    agiCents,
    baseAgiCents,
    itemizing,
    itemizedCents,
    taxOn,
    math,
    pExclusion: pensionExclusion.pExclusion,
    sExclusion: pensionExclusion.sExclusion,
    singleStandardCents: DE_STANDARD.single,
    pSenior,
    sSenior,
    pAge60,
    sAge60,
    personalCreditCents: DE_PERSONAL_CREDIT_CENTS,
  });
  if (fullYear && sep && sep.combinedTaxCents < jointBeforeCreditCents) beforeCreditCents = sep.combinedTaxCents;
  const effectiveCreditCents = creditCents;
  const appliedPersonalCreditCents = Math.min(beforeCreditCents, effectiveCreditCents);
  const afterPersonalCreditCents = beforeCreditCents - appliedPersonalCreditCents;
  const fullCdccPotentialCents = math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, 50n, 100n);
  const cdccPotentialCents = fullYear ? fullCdccPotentialCents : 0;
  const cdccCents = Math.min(afterPersonalCreditCents, cdccPotentialCents);
  const afterCdccCents = afterPersonalCreditCents - cdccCents;
  const federalEicCents = federal.earnedIncomeCreditCents ?? 0;
  const fullNonrefEitcPotentialCents = math.applyRationalRate(federalEicCents, 20n, 100n);
  const nonrefEitcPotentialCents = fullYear ? fullNonrefEitcPotentialCents : 0;
  const nonrefEitcCents = Math.min(afterCdccCents, nonrefEitcPotentialCents);
  const fullRefEitcCents = math.applyRationalRate(federalEicCents, 45n, 1_000n);
  const refEitcCents = fullYear ? fullRefEitcCents : 0;
  const eitcCents = Math.max(nonrefEitcCents, refEitcCents);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(afterCdccCents, eitcCents);
  const resident = buildCalculatedStateResult(input, math, {
    code: "DE",
    formName: DE_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    appliedCreditsCents: sumSafeCents([appliedPersonalCreditCents, cdccCents, eitcCents]),
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    warnings: [
      DE_LOCAL_INCOME_TAX_WARNING,
      ...muni.muniInterestWarnings,
      ...(pensionExclusion.unattributedWarning
        ? [
            {
              code: "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER" as const,
              message:
                "Delaware age-60+ pension and investment exclusion is capped at $12,500 per qualifying spouse; unattributed retirement/investment income was split across qualifying spouses up to $12,500 each.",
            },
          ]
        : []),
    ],
    lines: [
      { line: "1", label: "Delaware AGI", amountCents: agiCents },
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Delaware taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...stateLines(refund.rows),
      { line: "20", label: itemizing ? "Delaware itemized deduction" : "Delaware standard deduction", amountCents: deductionCents },
      { line: "21", label: "Delaware taxable income", amountCents: taxableCents },
      { line: "27", label: "Personal credit", amountCents: appliedPersonalCreditCents },
      { line: "29", label: "Delaware child and dependent care credit (50%)", amountCents: cdccCents },
      { line: "30", label: "Delaware earned income tax credit", amountCents: eitcCents },
      { line: "28", label: "Delaware income tax", amountCents: taxCents },
    ],
  });
  const makeApportionment = (taxCentsBase: number, creditsCentsBase: number, useSeparate: boolean) =>
    proratedDeductionApportionment(
      {
        code: "DE",
        formName: "Form 200-02",
        totalIncomeCents: agiCents,
        deductionCents,
        ratioScale: 10_000n,
        taxBeforeCredits: (_sourceTaxableCents, prorate) => prorate(taxCentsBase),
        ...(useSeparate && { warnings: [DE_PYNR_SEPARATE_TAX_WARNING] }),
        ...((fullCdccPotentialCents > 0 || fullNonrefEitcPotentialCents > 0) && {
          partYearWarnings: [DE_PART_YEAR_CREDITS_RESIDENT_ONLY_WARNING],
        }),
        credits: { nonrefundableCents: creditsCentsBase, refundableCents: 0 },
        lines: { income: "1", deduction: "20", taxable: "21", tax: "28" },
      },
      math,
    );
  return {
    ...resident,
    apportionment: buildDeApportionment({ agiCents, jointBeforeCreditCents, jointCreditCents: creditCents, sep, math, makeApportionment }),
  };
}

export const DE_STATE_MODULE: StateModule<"DE"> = { code: "DE", calculate: calculateDe };
