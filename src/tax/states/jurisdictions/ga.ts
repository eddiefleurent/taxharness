import type { EngineWarning } from "../../core/engine-warning.js";
import { d, form1099MiscOtherIncomeCents, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, RoundingMode, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  computeProgressiveTaxCents,
  dependentCount,
  exemptionCount,
  federalObligationCents,
  federalSaltCapCents,
  filerCount,
  isMfsMandatoryItemized,
  isQss,
  itemizableScheduleA,
  optionalScheduleA,
  seniorCount,
  stateItemizedDeductionCents,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { gaItemizerCreditEligibility } from "./ga-itemizer-credit.js";

const GA_FLAT: Partial<Record<TaxYear, number>> = { 2024: 53_900, 2025: 51_900, 2026: 49_900 };

const GA_JOINT_BOUNDS = [1_000, 3_000, 5_000, 7_000, 10_000];
const GA_BOUNDS: Record<FilingStatus, readonly number[]> = {
  single: [750, 2_250, 3_750, 5_250, 7_000],
  mfj: GA_JOINT_BOUNDS,
  hoh: GA_JOINT_BOUNDS,
  mfs: [500, 1_500, 2_500, 3_500, 5_000],
};
const GA_PROGRESSIVE_RATES = [10_000, 20_000, 30_000, 40_000, 50_000, 57_500];

function gaDeductionCents(year: TaxYear, status: FilingStatus): number {
  if (year >= 2026) return d(status === "mfj" ? 30_000 : 15_000);
  if (year >= 2024) return d(status === "mfj" ? 24_000 : 12_000);
  if (status === "mfj") return d(7_100);
  if (status === "mfs") return d(3_550);
  return d(5_400);
}

const GA_PRE_2024_FILER_EXEMPTION: Record<FilingStatus, number> = { single: d(2_700), hoh: d(2_700), mfj: d(7_400), mfs: d(3_700) };
const GA_PRE_2024_ADDITIONAL_STANDARD_CENTS = d(1_300);

function gaAdditionalStandardDeductionCents(input: TaxReturnInput): number {
  if (input.taxYear >= 2024) return 0;
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  return GA_PRE_2024_ADDITIONAL_STANDARD_CENTS * (seniorCount(input) + blindCount);
}

function gaExemptionCents(input: TaxReturnInput): number {
  const { taxYear, filingStatus } = input;
  const perDep = taxYear >= 2026 ? d(5_000) : taxYear >= 2024 ? d(4_000) : d(3_000);
  const depCents = perDep * dependentCount(input);
  if (taxYear >= 2024) return depCents;
  return sumSafeCents([GA_PRE_2024_FILER_EXEMPTION[isQss(input) ? "hoh" : filingStatus], depCents]);
}

function gaItemizedDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const sch = optionalScheduleA(input, federal);
  if (!sch) return 0;
  const saltCapCents = federalSaltCapCents(input, federal.agiCents, math);
  const nonSaltCents = stateItemizedDeductionCents(input, federal.agiCents, {
    federal,
    math,
    includeRealEstateTaxes: false,
    includeStateAndLocalTaxes: false,
    includeCasualtyAndTheftLosses: true,
  });
  const rawSaltCents = sumSafeCents([
    Math.max(0, sch.realEstateTaxesCents ?? 0),
    Math.max(0, sch.stateAndLocalTaxesCents),
    Math.max(0, sch.personalPropertyTaxesCents ?? 0),
  ]);
  return sumSafeCents([nonSaltCents, Math.min(rawSaltCents, saltCapCents)]);
}

function gaLowIncomeCreditPerExemptionCents(agiCents: number): number {
  if (agiCents < d(6_000)) return d(26);
  if (agiCents < d(8_000)) return d(20);
  if (agiCents < d(10_000)) return d(14);
  if (agiCents < d(15_000)) return d(8);
  if (agiCents < d(20_000)) return d(5);
  return 0;
}

function gaSpouseIncomeCents(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  seProfitCents: number,
  taxableIraCents: number,
  netRentsCents: number,
  nonIraPensionCents: number,
): { earnedCents: number; retirementAndMiscCents: number } {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const misc = input.form1099Miscs
    .filter((m) => miscOwner(m, input) === owner)
    .map((m) => sumSafeCents([m.subjectToSeTax ? 0 : m.box2RoyaltiesCents, form1099MiscOtherIncomeCents(m)]));
  return {
    earnedCents: Math.max(0, sumSafeCents([...w2, seProfitCents])),
    retirementAndMiscCents: sumSafeCents([taxableIraCents, netRentsCents, nonIraPensionCents, ...misc]),
  };
}

function gaPersonRetirementCapCents(age: number | undefined, atLeast65: boolean): number {
  if (atLeast65) return d(65_000);
  if (age !== undefined && age >= 62) return d(35_000);
  return 0;
}

function gaInvestmentByOwnerCents(input: TaxReturnInput): {
  primaryCents: number;
  spouseCents: number;
  jointCents: number;
  unattributedCents: number;
} {
  let primaryCents = 0;
  let spouseCents = 0;
  let jointCents = 0;
  let unattributedCents = 0;
  const add = (owner: "primary" | "spouse" | "joint" | undefined, cents: number) => {
    if (owner === "primary") primaryCents = sumSafeCents([primaryCents, cents]);
    else if (owner === "spouse") spouseCents = sumSafeCents([spouseCents, cents]);
    else if (owner === "joint") jointCents = sumSafeCents([jointCents, cents]);
    else unattributedCents = sumSafeCents([unattributedCents, cents]);
  };
  for (const form of input.form1099Ints) add(form.owner, Math.max(0, form.box1InterestCents));
  for (const form of input.form1099Divs)
    add(form.owner, Math.max(0, sumSafeCents([form.box1aOrdinaryDividendsCents, -form.usTreasuryDividendCents])));
  return { primaryCents, spouseCents, jointCents, unattributedCents };
}

function gaRetirementExclusion(
  input: TaxReturnInput,
  federal: StateFederalContext,
  gaAgiCents: number,
  treasuryCents: number,
  math: LineMath,
): { exclusionCents: number; warnings: EngineWarning[] } {
  const isJoint = filerCount(input) === 2;
  const primaryCap = gaPersonRetirementCapCents(input.primaryAge, isPrimaryAtLeastAge(input, 65));
  const spouseCap = isJoint ? gaPersonRetirementCapCents(input.spouseAge, isSpouseAtLeastAge(input, 65)) : 0;
  const qualifyingCount = (primaryCap > 0 ? 1 : 0) + (spouseCap > 0 ? 1 : 0);
  if (qualifyingCount === 0) return { exclusionCents: 0, warnings: [] };
  const primaryIraCents = federal.primaryTaxableIraDistributionCents ?? 0;
  const spouseIraCents = federal.spouseTaxableIraDistributionCents ?? 0;
  const primaryRentsCents = federal.primaryNetMiscRentsCents ?? 0;
  const spouseRentsCents = federal.spouseNetMiscRentsCents ?? 0;
  const earnedLimit = d(input.taxYear >= 2024 ? 5_000 : 4_000);
  const otherUnearnedCents = sumSafeCents([
    federal.allowableCapitalGainLossCents ?? 0,
    sumSafeCents([federal.scheduleEOrdinaryIncomeCents ?? 0, -primaryRentsCents, -spouseRentsCents, -(federal.miscRoyaltiesCents ?? 0)]),
  ]);
  const primaryNonIraPensionCents = federal.primaryTaxableNonIraPensionCents ?? 0;
  const spouseNonIraPensionCents = federal.spouseTaxableNonIraPensionCents ?? 0;
  const primarySeProfitCents = federal.primarySeProfitCents ?? 0;
  const spouseSeProfitCents = federal.spouseSeProfitCents ?? 0;
  const jointUnearnedCents = sumSafeCents([
    federal.taxableInterestCents,
    federal.ordinaryDividendsCents,
    -treasuryCents,
    otherUnearnedCents,
  ]);
  const attributedInvestment = gaInvestmentByOwnerCents(input);
  const attributedInvestmentCents = sumSafeCents([
    attributedInvestment.primaryCents,
    attributedInvestment.spouseCents,
    attributedInvestment.jointCents,
  ]);
  const unattributedUnearnedCents = sumSafeCents([jointUnearnedCents, -attributedInvestmentCents]);
  const jointPrimaryShareCents = math.applyRationalRate(attributedInvestment.jointCents, 1n, 2n);
  const jointSpouseShareCents = sumSafeCents([attributedInvestment.jointCents, -jointPrimaryShareCents]);
  if (!isJoint) {
    const primaryIncome = gaSpouseIncomeCents(
      input,
      "primary",
      primarySeProfitCents,
      primaryIraCents,
      primaryRentsCents,
      primaryNonIraPensionCents,
    );
    const unearnedCents = Math.max(0, sumSafeCents([primaryIncome.retirementAndMiscCents, jointUnearnedCents]));
    const eligibleEarnedCents = Math.min(earnedLimit, primaryIncome.earnedCents);
    return { exclusionCents: Math.min(gaAgiCents, primaryCap, sumSafeCents([unearnedCents, eligibleEarnedCents])), warnings: [] };
  }
  if (primaryCap > 0 && spouseCap > 0) {
    const primaryIncome = gaSpouseIncomeCents(
      input,
      "primary",
      primarySeProfitCents,
      primaryIraCents,
      primaryRentsCents,
      primaryNonIraPensionCents,
    );
    const spouseIncome = gaSpouseIncomeCents(
      input,
      "spouse",
      spouseSeProfitCents,
      spouseIraCents,
      spouseRentsCents,
      spouseNonIraPensionCents,
    );
    const primaryUnattributedShareCents = math.applyRationalRate(unattributedUnearnedCents, 1n, 2n);
    const primaryJoint = sumSafeCents([attributedInvestment.primaryCents, jointPrimaryShareCents, primaryUnattributedShareCents]);
    const spouseJoint = sumSafeCents([
      attributedInvestment.spouseCents,
      jointSpouseShareCents,
      sumSafeCents([unattributedUnearnedCents, -primaryUnattributedShareCents]),
    ]);
    const primaryUnearned = Math.max(0, sumSafeCents([primaryIncome.retirementAndMiscCents, primaryJoint]));
    const spouseUnearned = Math.max(0, sumSafeCents([spouseIncome.retirementAndMiscCents, spouseJoint]));
    const primaryExcl = Math.min(primaryCap, sumSafeCents([primaryUnearned, Math.min(earnedLimit, primaryIncome.earnedCents)]));
    const spouseExcl = Math.min(spouseCap, sumSafeCents([spouseUnearned, Math.min(earnedLimit, spouseIncome.earnedCents)]));
    return { exclusionCents: Math.min(gaAgiCents, sumSafeCents([primaryExcl, spouseExcl])), warnings: [] };
  }
  const seniorOwner = primaryCap > 0 ? "primary" : "spouse";
  const qualifyingCapCents = primaryCap > 0 ? primaryCap : spouseCap;
  const seniorSe = seniorOwner === "primary" ? primarySeProfitCents : spouseSeProfitCents;
  const seniorIra = seniorOwner === "primary" ? primaryIraCents : spouseIraCents;
  const seniorRents = seniorOwner === "primary" ? primaryRentsCents : spouseRentsCents;
  const seniorNonIraPension = seniorOwner === "primary" ? primaryNonIraPensionCents : spouseNonIraPensionCents;
  const seniorIncome = gaSpouseIncomeCents(input, seniorOwner, seniorSe, seniorIra, seniorRents, seniorNonIraPension);
  const eligibleEarnedCents = Math.min(earnedLimit, seniorIncome.earnedCents);
  const seniorInvestmentCents =
    seniorOwner === "primary"
      ? sumSafeCents([attributedInvestment.primaryCents, jointPrimaryShareCents])
      : sumSafeCents([attributedInvestment.spouseCents, jointSpouseShareCents]);
  const exclusionCents = Math.min(
    gaAgiCents,
    qualifyingCapCents,
    sumSafeCents([Math.max(0, sumSafeCents([seniorIncome.retirementAndMiscCents, seniorInvestmentCents])), eligibleEarnedCents]),
  );
  const warnings: EngineWarning[] =
    sumSafeCents([attributedInvestment.unattributedCents, otherUnearnedCents]) > 0 && unattributedUnearnedCents > 0
      ? [
          {
            code: "GA_MIXED_AGE_RETIREMENT_EXCLUSION_REVIEW",
            message:
              "Only one spouse qualifies by age (62-64 or 65+); Georgia's retirement exclusion is limited to the qualifying spouse's own allocated wages and retirement income. Verify any unallocated joint investment or retirement income before filing.",
          },
        ]
      : [];
  return { exclusionCents, warnings };
}

function computeGaTaxCents(
  taxableIncomeCents: number,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
): { totalTaxCents: number; rateLabel: string } {
  const flatRate = GA_FLAT[taxYear];
  const totalTaxCents =
    flatRate === undefined
      ? computeProgressiveTaxCents(taxableIncomeCents, GA_BOUNDS[filingStatus], GA_PROGRESSIVE_RATES, roundingMode)
      : computeFlatTaxCents(taxableIncomeCents, flatRate, roundingMode);
  const rateLabel = flatRate === undefined ? "Georgia income tax" : `Georgia income tax (${(flatRate / 10_000).toFixed(2)}%)`;
  return { totalTaxCents, rateLabel };
}

export const GA_STATE_MODULE: StateModule<"GA"> = {
  code: "GA",
  calculate: (input, federal, math) => {
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ssCents = federal.socialSecurityTaxableCents ?? 0;
    const ptetExclusionCents = ptetExclusionForStateCents(input, "GA", math);
    const muni = stateMuniInterestSummary(input, "GA", math);
    const gaAgiCents = taxableAfter(
      sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents]),
      sumSafeCents([treasuryCents, ssCents, ptetExclusionCents]),
    );
    const usingItemized =
      isMfsMandatoryItemized(input) || (federal.usedItemizedDeduction === true && Boolean(itemizableScheduleA(input, federal)));
    const deductionCents = usingItemized
      ? gaItemizedDeductionCents(input, federal, math)
      : sumSafeCents([
          gaDeductionCents(input.taxYear, isQss(input) ? "hoh" : input.filingStatus),
          gaAdditionalStandardDeductionCents(input),
        ]);
    const exemptionCents = gaExemptionCents(input);
    const { exclusionCents: retirementExclusionCents, warnings } = gaRetirementExclusion(input, federal, gaAgiCents, treasuryCents, math);
    warnings.push(...muni.muniInterestWarnings);
    const gaOvertimeRawCents =
      (input.obbbDeductions?.qualifiedOvertimeCents ?? 0) > 0
        ? (input.obbbDeductions?.qualifiedOvertimeCents ?? 0)
        : sumSafeCents([
            input.obbbDeductions?.primaryQualifiedOvertimeCents ?? 0,
            input.filingStatus === "mfj" && !isQss(input) ? (input.obbbDeductions?.spouseQualifiedOvertimeCents ?? 0) : 0,
          ]);
    const tipsOvertimeExclusionCents =
      input.taxYear >= 2026 && input.taxYear <= 2028
        ? sumSafeCents([
            Math.min(d(1_750), Math.max(0, input.obbbDeductions?.qualifiedTipsCents ?? 0)),
            Math.min(d(1_750), Math.max(0, gaOvertimeRawCents)),
          ])
        : 0;
    const totalDedExempCents = sumSafeCents([deductionCents, exemptionCents, retirementExclusionCents, tipsOvertimeExclusionCents]);
    const subtraction = math.line(sumSafeCents([treasuryCents, ssCents, ptetExclusionCents, totalDedExempCents]));
    const taxableIncomeCents = taxableAfter(sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents]), subtraction);
    const { totalTaxCents: grossTaxCents, rateLabel } = computeGaTaxCents(
      taxableIncomeCents,
      input.taxYear,
      input.filingStatus,
      input.roundingMode,
    );
    const cdccPct = input.taxYear >= 2025 ? 50n : 30n;
    const gaCdccCents = math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, cdccPct, 100n);
    const youngChildCount =
      input.taxYear >= 2026
        ? (input.federalDependentCredits?.dependents?.filter((dep) => dep.age !== undefined && dep.age < 6).length ?? 0)
        : 0;
    const youngChildCreditCents = d(250) * youngChildCount;
    const gaEntry = input.partYearStates?.find((entry) => entry.state === "GA");
    const gaResidency = gaEntry?.residency ?? "full_year";
    const isFullYear = gaResidency === "full_year";
    const litcExemptions = sumSafeCents([exemptionCount(input), seniorCount(input)]);
    const lowIncomeCreditCents = isFullYear ? gaLowIncomeCreditPerExemptionCents(federal.agiCents) * litcExemptions : 0;
    if (input.filingStatus === "mfs" && lowIncomeCreditCents > 0) {
      warnings.push({
        code: "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI",
        message:
          "Georgia's low-income credit (O.C.G.A. § 48-7A-3) for Married Filing Separately is limited to the credit that would have been allowed on a joint return, using both spouses' combined federal AGI and joint-return exemptions; verify eligibility before claiming.",
      });
    }
    const itemizerCredit =
      usingItemized && input.taxYear >= 2024 ? gaItemizerCreditEligibility(gaEntry, input.taxYear) : { eligible: false, warnings: [] };
    warnings.push(...itemizerCredit.warnings);
    const itemizerCreditCents = itemizerCredit.eligible ? d(300) * filerCount(input) : 0;
    const proratableCreditsCents = sumSafeCents([gaCdccCents, youngChildCreditCents, lowIncomeCreditCents]);
    const totalNonrefCreditsCents = sumSafeCents([proratableCreditsCents, itemizerCreditCents]);
    const totalTaxCents = Math.max(0, sumSafeCents([grossTaxCents, -totalNonrefCreditsCents]));
    const resident = buildCalculatedStateResult(input, math, {
      code: "GA",
      formName: "Form 500",
      taxableIncomeCents,
      totalTaxCents,
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Georgia taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetExclusionCents > 0 ? [["PTET-EXCL", "Georgia PTET pass-through income exclusion", ptetExclusionCents] as const] : []),
        ["2", "Georgia deductions and U.S. obligation subtraction", subtraction],
        ["3", "Georgia taxable income", taxableIncomeCents],
        ["4", rateLabel, totalTaxCents],
      ]),
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => gaAgiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const gaSourceAgiCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(gaAgiCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(gaAgiCents);
          const proratedDedExempCents = prorate(totalDedExempCents);
          const gaTaxableCents = Math.min(taxableIncomeCents, taxableAfter(gaSourceAgiCents, proratedDedExempCents));
          const { totalTaxCents: grossGaTaxCents } = computeGaTaxCents(
            gaTaxableCents,
            input.taxYear,
            input.filingStatus,
            input.roundingMode,
          );
          const partYearItemizerCreditCents = entry.residency === "nonresident" ? 0 : itemizerCreditCents;
          const proratedCreditsCents = sumSafeCents([prorate(proratableCreditsCents), partYearItemizerCreditCents]);
          const gaTaxCents = Math.max(0, sumSafeCents([grossGaTaxCents, -proratedCreditsCents]));
          return {
            formName: "Form 500 (Schedule 3)",
            taxableIncomeCents: gaTaxableCents,
            totalTaxCents: gaTaxCents,
            paymentLines: { withholding: "24", estimated: "25", refund: "35", owed: "34" },
            lines: stateLines([
              ["Sch 3 8A", "Total adjusted gross income", gaAgiCents],
              ["Sch 3 8C", "Georgia adjusted gross income", gaSourceAgiCents],
              ["Sch 3 10", "Total Georgia standard deduction and exemptions", totalDedExempCents],
              ["Sch 3 12", `Prorated deductions and exemptions (ratio ${(Number(ratio.num) / 10_000).toFixed(4)})`, proratedDedExempCents],
              ["Sch 3 13", "Georgia taxable income", gaTaxableCents],
              ["16", rateLabel, gaTaxCents],
            ]),
          };
        },
      },
    };
  },
};
