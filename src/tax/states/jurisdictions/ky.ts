import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  federalObligationCents,
  filerCount,
  isJointSpouseReturn,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { GENERIC_PAYMENT_LINES, partYearCreditWarning, type StateApportionment, sourcedIncomeCents } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule, StatutoryStateApportionment } from "../types.js";

const KY_RATE: Record<TaxYear, number> = { 2022: 50_000, 2023: 45_000, 2024: 40_000, 2025: 40_000, 2026: 35_000 };

const KY_DEDUCTION: Record<TaxYear, number> = { 2022: d(2_770), 2023: d(2_980), 2024: d(3_160), 2025: d(3_270), 2026: d(3_360) };

const KY_PENSION_EXCLUSION_CAP_CENTS = d(31_110);

function kyRetirementIncomeCents(federal: StateFederalContext, owner: "primary" | "spouse"): number {
  const pensionCents = owner === "primary" ? federal.primaryTaxableNonIraPensionCents : federal.spouseTaxableNonIraPensionCents;
  const iraCents = owner === "primary" ? federal.primaryTaxableIraDistributionCents : federal.spouseTaxableIraDistributionCents;
  return Math.max(0, sumSafeCents([Math.max(0, pensionCents ?? 0), Math.max(0, iraCents ?? 0)]));
}

function kyPensionExclusionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const primaryCents = Math.min(kyRetirementIncomeCents(federal, "primary"), KY_PENSION_EXCLUSION_CAP_CENTS);
  const spouseCents = isJointSpouseReturn(input) ? Math.min(kyRetirementIncomeCents(federal, "spouse"), KY_PENSION_EXCLUSION_CAP_CENTS) : 0;
  return math.line(sumSafeCents([primaryCents, spouseCents]));
}

function kyItemizedDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return 0;
  const mortgageCents = Math.max(0, components.mortgageInterestCents);
  const investmentCents = Math.max(0, federal.investmentInterestCents ?? components.investmentInterestCents);
  const contributionsCents = Math.max(0, federal.charitableDeductionCents ?? components.charitableDeductibleCents);
  const gamblingCents = Math.max(0, components.gamblingLossesCents);
  return math.line(sumSafeCents([mortgageCents, investmentCents, contributionsCents, gamblingCents]));
}

const KY_POVERTY_THRESHOLDS: Record<TaxYear, readonly [number, number, number, number]> = {
  2022: [d(13_590), d(18_310), d(23_030), d(27_750)],
  2023: [d(14_580), d(19_720), d(24_860), d(30_000)],
  2024: [d(15_060), d(20_440), d(25_820), d(31_200)],
  2025: [d(15_650), d(21_150), d(26_650), d(32_150)],
  2026: [d(15_960), d(21_640), d(27_320), d(33_000)],
};

const KY_FAMILY_SIZE_BANDS: readonly (readonly [bigint, bigint])[] = [
  [100n, 100n],
  [104n, 90n],
  [108n, 80n],
  [112n, 70n],
  [116n, 60n],
  [120n, 50n],
  [124n, 40n],
  [127n, 30n],
  [130n, 20n],
  [133n, 10n],
];

function kyFamilySizeCreditPercent(taxYear: TaxYear, familySize: number, mgiCents: number): bigint {
  const index = Math.min(3, Math.max(0, familySize - 1));
  const thresholdCents = KY_POVERTY_THRESHOLDS[taxYear][index] ?? 0;
  const scaledMgi = BigInt(Math.max(0, mgiCents)) * 100n;
  const thresholdBig = BigInt(thresholdCents);
  for (const [boundPct, creditPct] of KY_FAMILY_SIZE_BANDS) {
    if (scaledMgi <= thresholdBig * boundPct) return creditPct;
  }
  return 0n;
}

const KY_MFS_FAMILY_SIZE_WARNING: Partial<Record<FilingStatus, EngineWarning>> = {
  mfs: {
    code: "KY_MFS_FAMILY_SIZE_COMBINED_MGI",
    message:
      "Kentucky Family Size Tax Credit for Married Filing Separately requires combining both spouses' modified gross income if living in the same household.",
  },
};

const KY_LOCAL_INCOME_TAX_WARNING: EngineWarning = {
  code: "KY_LOCAL_INCOME_TAX",
  message: "Kentucky local occupational license taxes (city and county) are not included. Review any applicable local return separately.",
};

interface KyCredits {
  personalCents: number;
  familySizePct: bigint;
  educationCents: number;
  cdccCents: number;
}

function kyTaxAfterCredits(grossTaxCents: number, credits: KyCredits, math: LineMath) {
  const taxAfterPersonalCents = taxableAfter(grossTaxCents, credits.personalCents);
  const familySizeCreditCents = math.applyRationalRate(taxAfterPersonalCents, credits.familySizePct, 100n);
  const taxAfterEduCents = taxableAfter(taxableAfter(taxAfterPersonalCents, familySizeCreditCents), credits.educationCents);
  const appliedCdccCents = Math.min(taxAfterEduCents, credits.cdccCents);
  return { appliedCdccCents, totalTaxCents: sumSafeCents([taxAfterEduCents, -appliedCdccCents]) };
}

function kyForm740Np(
  federalAgiCents: number,
  kyAgiCents: number,
  deductionCents: number,
  rate: number,
  credits: KyCredits,
  input: TaxReturnInput,
  math: LineMath,
  prorateDeduction = false,
): StateApportionment {
  return {
    worldwideIncomeCents: () => federalAgiCents,
    calculate(entry, ratio): StatutoryStateApportionment {
      const prorate = (cents: number) => math.applyRationalRate(cents, ratio.num, ratio.den);
      const sourcedCents = sourcedIncomeCents(entry, kyAgiCents, prorate, math);
      const effectiveDeductionCents = prorateDeduction ? prorate(deductionCents) : deductionCents;
      const taxableIncomeCents = math.line(taxableAfter(sourcedCents, effectiveDeductionCents));
      const grossTaxCents = computeFlatTaxCents(taxableIncomeCents, rate, input.roundingMode);
      const prorated = {
        ...credits,
        personalCents: prorate(credits.personalCents),
        educationCents: prorate(credits.educationCents),
        cdccCents: entry.residency === "nonresident" ? 0 : prorate(credits.cdccCents),
      };
      const { totalTaxCents } = kyTaxAfterCredits(grossTaxCents, prorated, math);
      const hasProratedCredit = credits.personalCents > 0 || credits.educationCents > 0 || prorated.cdccCents > 0;
      return {
        formName: "Form 740-NP",
        taxableIncomeCents,
        totalTaxCents,
        paymentLines: GENERIC_PAYMENT_LINES,
        warnings: hasProratedCredit ? [partYearCreditWarning("KY")] : [],
        lines: stateLines([
          ["9", "Kentucky adjusted gross income from Kentucky sources", sourcedCents],
          [
            "10",
            prorateDeduction ? "Kentucky itemized deductions (prorated)" : "Kentucky standard deduction (not prorated)",
            effectiveDeductionCents,
          ],
          ["11", "Kentucky taxable income", taxableIncomeCents],
          ["12", `Kentucky income tax (${(rate / 10_000).toFixed(2)}%)`, grossTaxCents],
          ["Tax", "Kentucky income tax after prorated credits", totalTaxCents],
        ]),
      };
    },
  };
}

export function kyModifiedGrossIncomeCents(federalAgiCents: number, exemptInterestCents: number, kyAgiCents: number): number {
  return Math.max(sumSafeCents([Math.max(0, federalAgiCents), exemptInterestCents]), kyAgiCents);
}

function kySpouseOwnedCents(input: TaxReturnInput, federal: StateFederalContext, owner: "primary" | "spouse"): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const se = Math.max(0, scheduleCProfitForOwner(input, owner, filerCount(input) === 2));
  const retirementCents = kyRetirementIncomeCents(federal, owner);
  const retainedRetirementCents = sumSafeCents([retirementCents, -Math.min(retirementCents, KY_PENSION_EXCLUSION_CAP_CENTS)]);
  const interest = input.form1099Ints.filter((f) => f.owner === owner).map((f) => Math.max(0, f.box1InterestCents));
  const dividends = input.form1099Divs.filter((f) => f.owner === owner).map((f) => Math.max(0, f.box1aOrdinaryDividendsCents));
  return sumSafeCents([...w2, se, retainedRetirementCents, ...interest, ...dividends]);
}

export const KY_STATE_MODULE: StateModule<"KY"> = {
  code: "KY",
  calculate: (input, federal, math) => {
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const pensionExclusionCents = kyPensionExclusionCents(input, federal, math);
    const singleDeductionCents = KY_DEDUCTION[input.taxYear];
    const ptetAddbackCents = ptetAddbackForStateCents(input, "KY", math);
    const muni = stateMuniInterestSummary(input, "KY", math);
    const refund = everyStateRefundSubtraction(federal, math);
    const kyAgiCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      math.line(sumSafeCents([treasuryCents, refund.cents, ssSubtractionCents, pensionExclusionCents])),
    );
    let standardDeductionCents = singleDeductionCents;
    if (filerCount(input) === 2) {
      const primaryEarned = kySpouseOwnedCents(input, federal, "primary");
      const spouseEarned = kySpouseOwnedCents(input, federal, "spouse");
      const totalEarned = sumSafeCents([primaryEarned, spouseEarned]);
      const unearned = sumSafeCents([kyAgiCents, -totalEarned]);
      const primaryIncome =
        unearned >= 0 ? sumSafeCents([primaryEarned, Math.floor(unearned / 2)]) : Math.max(0, sumSafeCents([kyAgiCents, -spouseEarned]));
      const spouseIncome = Math.max(0, sumSafeCents([kyAgiCents, -primaryIncome]));
      const combinedDeduction = sumSafeCents([Math.min(primaryIncome, singleDeductionCents), Math.min(spouseIncome, singleDeductionCents)]);
      standardDeductionCents = Math.max(singleDeductionCents, combinedDeduction);
    }
    const itemizedDeductionCents = kyItemizedDeductionCents(input, federal, math);
    const { deductionCents, usedItemized: useItemizedCents } = resolveStateDeduction(input, standardDeductionCents, itemizedDeductionCents);
    const subtraction = math.line(sumSafeCents([treasuryCents, refund.cents, ssSubtractionCents, pensionExclusionCents, deductionCents]));
    const taxableIncomeCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      subtraction,
    );
    const rate = KY_RATE[input.taxYear];
    const grossTaxCents = computeFlatTaxCents(taxableIncomeCents, rate, input.roundingMode);
    const fedEduTotalCents = sumSafeCents([federal.educationNonrefundableCreditCents ?? 0, federal.educationRefundableCreditCents ?? 0]);
    const exemptInterestCents = sumSafeCents([
      ...input.form1099Ints.map((form) => Math.max(0, form.box8TaxExemptInterestCents)),
      ...input.form1099Divs.map((form) => Math.max(0, form.exemptInterestDividendsCents)),
    ]);
    const kyMgiCents = kyModifiedGrossIncomeCents(federal.agiCents, exemptInterestCents, kyAgiCents);
    const qualifyingChildCount = (input.federalDependentCredits?.dependents ?? []).filter((dep) => {
      if (dep.isDisabled === true || dep.eicDetails?.disabled === true) return true;
      const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
      if (age !== undefined) return age < 19 || (age < 24 && dep.eicDetails?.studentUnder24 === true);
      return dep.qualifyingChildUnder17 === true;
    }).length;
    const familySize = filerCount(input) + qualifyingChildCount;
    const credits: KyCredits = {
      personalCents:
        d(40) *
        (seniorCount(input) + (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0)),
      familySizePct: kyFamilySizeCreditPercent(input.taxYear, familySize, kyMgiCents),
      educationCents: math.applyRationalRate(fedEduTotalCents, 25n, 100n),
      cdccCents: math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, 20n, 100n),
    };
    const { appliedCdccCents, totalTaxCents } = kyTaxAfterCredits(grossTaxCents, credits, math);
    const mfsWarning = KY_MFS_FAMILY_SIZE_WARNING[input.filingStatus];
    const kyWarnings: EngineWarning[] = [
      KY_LOCAL_INCOME_TAX_WARNING,
      ...muni.muniInterestWarnings,
      ...(mfsWarning ? [mfsWarning] : []),
      ...(kyRetirementIncomeCents(federal, "primary") > KY_PENSION_EXCLUSION_CAP_CENTS ||
      (isJointSpouseReturn(input) && kyRetirementIncomeCents(federal, "spouse") > KY_PENSION_EXCLUSION_CAP_CENTS)
        ? [
            {
              code: "KY_SCHEDULE_P_REVIEW" as const,
              message:
                "Kentucky Schedule P may exclude pension income attributable to federal, Commonwealth of Kentucky, or Kentucky local government service earned before January 1, 1998 (and supplemental Tier 2 railroad benefits) in addition to the $31,110 exclusion computed here; complete Schedule P if that service applies.",
            },
          ]
        : []),
      ...(exemptInterestCents > 0
        ? [
            {
              code: "KY_MGI_MUNICIPAL_BOND_REVIEW" as const,
              message:
                "Kentucky modified gross income for the Family Size Tax Credit includes tax-exempt interest from non-Kentucky municipal bonds; this estimate includes all reported tax-exempt interest. Verify the non-Kentucky portion before filing.",
            },
          ]
        : []),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "KY",
      formName: "Form 740",
      taxableIncomeCents,
      totalTaxCents,
      ...(kyWarnings.length > 0 ? { warnings: kyWarnings } : {}),
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Out-of-state municipal bond interest addition (Schedule M)", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Kentucky PTET federal deduction add-back", ptetAddbackCents] as const] : []),
        [
          "2",
          useItemizedCents
            ? "Itemized deductions, pension exclusion, Social Security and U.S. obligation subtraction"
            : "Standard deduction, pension exclusion, Social Security and U.S. obligation subtraction",
          subtraction,
        ],
        ...refund.rows,
        ["3", "Kentucky taxable income", taxableIncomeCents],
        ["4", `Kentucky income tax (${(rate / 10_000).toFixed(2)}%)`, totalTaxCents],
        ...(appliedCdccCents > 0 ? [["24", "Kentucky child and dependent care credit (20%)", appliedCdccCents] as const] : []),
      ]),
    });
    return {
      ...resident,
      otherStateIncomeTaxCents: (incomeCents) =>
        sumSafeCents([grossTaxCents, -computeFlatTaxCents(taxableAfter(taxableIncomeCents, incomeCents), rate, input.roundingMode)]),
      ostcIncomeBaseCents: math.line(kyAgiCents),
      apportionment: kyForm740Np(federal.agiCents, kyAgiCents, deductionCents, rate, credits, input, math, useItemizedCents),
    };
  },
};
