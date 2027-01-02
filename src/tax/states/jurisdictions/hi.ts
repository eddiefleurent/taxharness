import { d, FILING_STATUS_LABELS, isPrimaryAtLeastAge, isSpouseAtLeastAge, mapTaxYears } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  applyMillionths,
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  itemizableScheduleA,
  type ProgressiveBracket,
  positiveNetLongTermGainCents,
  pre2018MortgageInterestDetail,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  type StateItemizedOptions,
  scaledBrackets,
  splitRefundableCredits,
  stateItemizedDeductionCents,
} from "../brackets.js";
import { pre2018CasualtyLosses } from "../casualty-loss.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { proratedDeductionApportionment } from "../part-year-methods.js";
import { preObbbaDependentCareAdditionCents } from "../pre-obbba-dependent-care.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule, StateModuleOutput } from "../types.js";
import {
  hiCdccCents,
  hiCdccQualifyingPersons,
  hiFoodExciseCreditCents,
  hiFoodExcisePresence,
  hiTaxWithCapitalGainCapCents,
} from "./hi-helpers.js";

interface HiYearParams {
  brackets: Record<FilingStatus, ProgressiveBracket[]>;
  standardDeductionCents: Record<FilingStatus, number>;
}

const HI_RATES = [14_000, 32_000, 55_000, 64_000, 68_000, 72_000, 76_000, 79_000, 82_500, 90_000, 100_000, 110_000] as const;

const HI_NARROW_SINGLE = bracketTable([2_400, 4_800, 9_600, 14_400, 19_200, 24_000, 36_000, 48_000, 150_000, 175_000, 200_000], HI_RATES);

const HI_WIDE_SINGLE = bracketTable([9_600, 14_400, 19_200, 24_000, 36_000, 48_000, 125_000, 175_000, 225_000, 275_000, 325_000], HI_RATES);

const HI_SINGLE_BRACKETS: Record<TaxYear, ProgressiveBracket[]> = {
  2022: HI_NARROW_SINGLE,
  2023: HI_NARROW_SINGLE,
  2024: HI_NARROW_SINGLE,
  2025: HI_WIDE_SINGLE,
  2026: HI_WIDE_SINGLE,
};

const HI_STANDARD_DEDUCTION_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(2_200), mfj: d(4_400), hoh: d(3_212), mfs: d(2_200) },
  2023: { single: d(2_200), mfj: d(4_400), hoh: d(3_212), mfs: d(2_200) },
  2024: { single: d(4_400), mfj: d(8_800), hoh: d(6_424), mfs: d(4_400) },
  2025: { single: d(4_400), mfj: d(8_800), hoh: d(6_424), mfs: d(4_400) },
  2026: { single: d(8_000), mfj: d(16_000), hoh: d(12_000), mfs: d(8_000) },
};

export const HI_PERSONAL_EXEMPTION_CENTS = d(1_144);

export const HI_PARAMS: Record<TaxYear, HiYearParams> = mapTaxYears((year) => {
  const single = HI_SINGLE_BRACKETS[year];
  return {
    brackets: { single, mfs: single, mfj: scaledBrackets(single, 2, 1), hoh: scaledBrackets(single, 3, 2) },
    standardDeductionCents: HI_STANDARD_DEDUCTION_CENTS[year],
  };
});

export const HI_FORM_NAME = "Form N-11";

const HI_FOOD_EXCISE_PRESENCE_WARNING = {
  code: "HI_FOOD_EXCISE_PRESENCE_REQUIRED" as const,
  message:
    "Hawaii refundable food/excise tax credit (Form N-311) requires physical presence in Hawaii for more than 9 months; enter residentDays, residentMonths, or move dates for the Hawaii part-year entry to claim it. $0 food/excise credit applied.",
};

const HI_ITEMIZED_PHASEOUT_THRESHOLD_CENTS: Record<FilingStatus, number> = {
  single: d(166_800),
  mfj: d(166_800),
  hoh: d(166_800),
  mfs: d(83_400),
};

const HI_SALT_AGI_GATE_CENTS: Record<FilingStatus, number> = { single: d(100_000), mfs: d(100_000), hoh: d(150_000), mfj: d(200_000) };

const HI_PENSION_CONTRIBUTORY_WARNING = {
  code: "HI_PENSION_CONTRIBUTORY_REVIEW" as const,
  message:
    "Hawaii subtracts distributions from employer-funded pension plans only when the employee did not contribute to the plan; contributory plans, deferred compensation plans (such as 401(k) plans), and hybrid plans are partially or fully taxable and require Schedule J. The subtraction applied here assumes an employer-funded qualifying pension; verify plan contributions before filing.",
};

const HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES = {
  code: "HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES" as const,
  message:
    "Hawaii Form N-15 Schedule X Part II allows part-year residents only child and dependent care expenses incurred and paid during the Hawaii residency period, with earned income limited to the residency period; this estimate uses full-year expenses and earned income. Enter only residency-period amounts before filing.",
};

const HI_PART_YEAR_LTCG_SOURCE_REVIEW = {
  code: "HI_PART_YEAR_LTCG_SOURCE_REVIEW" as const,
  message:
    "Hawaii-source capital gains must be identified separately on Form N-15; the 7.25% capital gains rate was not applied to federal long-term gains, so Hawaii taxable income was taxed at ordinary rates.",
};

function calculateHi(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateModuleOutput {
  const { line } = math;
  const params = HI_PARAMS[input.taxYear];
  const brackets = params.brackets[input.filingStatus];
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const standardDeductionCents = params.standardDeductionCents[input.filingStatus];
  const joint = isJointSpouseReturn(input);
  const primaryClaimable = input.primaryClaimable === true;
  const spouseClaimable = joint && input.spouseClaimable === true;
  const claimable = primaryClaimable || spouseClaimable;
  const eligiblePrimary = !primaryClaimable;
  const eligibleSpouse = joint && !spouseClaimable;
  const earnedIncomeCents = Math.max(
    0,
    sumSafeCents([
      federal.wagesCents,
      federal.primarySeProfitCents ?? 0,
      joint ? (federal.spouseSeProfitCents ?? 0) : 0,
      -(federal.deductibleHalfSeTaxCents ?? 0),
    ]),
  );
  const effectiveStandardDeductionCents = claimable
    ? Math.min(standardDeductionCents, Math.max(d(500), earnedIncomeCents))
    : standardDeductionCents;
  const eligibleSeniorCount =
    (eligiblePrimary && isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (eligibleSpouse && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const totalExemptions = (eligiblePrimary ? 1 : 0) + (eligibleSpouse ? 1 : 0) + dependentCount(input) + eligibleSeniorCount;
  const primaryBlind = eligiblePrimary && input.primaryBlind === true;
  const spouseBlind = eligibleSpouse && input.spouseBlind === true;
  const blindCount = (primaryBlind ? 1 : 0) + (spouseBlind ? 1 : 0);
  const personalExemptionCents =
    blindCount > 0
      ? sumSafeCents([
          d(7_000) * blindCount,
          joint && primaryBlind && !spouseBlind && eligibleSpouse
            ? HI_PERSONAL_EXEMPTION_CENTS * (1 + (isSpouseAtLeastAge(input, 65) ? 1 : 0))
            : 0,
          joint && spouseBlind && !primaryBlind && eligiblePrimary
            ? HI_PERSONAL_EXEMPTION_CENTS * (1 + (isPrimaryAtLeastAge(input, 65) ? 1 : 0))
            : 0,
        ])
      : totalExemptions * HI_PERSONAL_EXEMPTION_CENTS;
  const pensionSubtractionCents = Math.max(
    0,
    sumSafeCents([
      math.line(federal.primaryTaxableNonIraPensionCents ?? 0),
      isJointSpouseReturn(input) ? math.line(federal.spouseTaxableNonIraPensionCents ?? 0) : 0,
    ]),
  );
  const ptetAddbackCents = ptetAddbackForStateCents(input, "HI", math);
  const dependentCareAddbackCents = preObbbaDependentCareAdditionCents(input, federal, math);
  const muni = stateMuniInterestSummary(input, "HI", math);
  const hiAgiCents = Math.max(
    0,
    sumSafeCents([
      federal.agiCents,
      ptetAddbackCents,
      dependentCareAddbackCents,
      muni.outOfStateMuniInterestCents,
      -treasuryCents,
      -(federal.socialSecurityTaxableCents ?? 0),
      -pensionSubtractionCents,
    ]),
  );
  const incomeOrSalesTaxCents =
    federal.agiCents < HI_SALT_AGI_GATE_CENTS[input.filingStatus]
      ? Math.max(
          math.line(input.scheduleA?.stateAndLocalTaxesCents ?? 0),
          math.line(input.scheduleA?.stateAndLocalGeneralSalesTaxCents ?? 0),
        )
      : 0;
  const casualtyLossCents = pre2018CasualtyLosses(input, federal, hiAgiCents, math).totalCents;
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  const hiMortgageDetail = components ? pre2018MortgageInterestDetail(input, components, math, true) : undefined;
  const hiItemizedCents = (options: StateItemizedOptions): number =>
    itemizableScheduleA(input, federal)
      ? stateItemizedDeductionCents(input, hiAgiCents, { federal, math, gamblingMode: "uncapped90", ...options })
      : 0;
  const rawItemizedCents = sumSafeCents([hiItemizedCents({ mortgageMode: "pre2018" }), incomeOrSalesTaxCents, casualtyLossCents]);
  const exemptFromPeaseCents = sumSafeCents([
    hiItemizedCents({
      includeRealEstateTaxes: false,
      includeOtherTaxes: false,
      mortgageCapCents: 0,
      includeCharitable: false,
      includeOtherItemized: false,
    }),
    casualtyLossCents,
  ]);
  const hiApplyPease = (rawTotal: number): number => {
    const subjectCents = Math.max(0, sumSafeCents([rawTotal, -exemptFromPeaseCents]));
    const excessCents = Math.max(0, sumSafeCents([hiAgiCents, -HI_ITEMIZED_PHASEOUT_THRESHOLD_CENTS[input.filingStatus]]));
    const reductionCents =
      subjectCents > 0 && excessCents > 0
        ? Math.min(math.applyRationalRate(subjectCents, 80n, 100n), math.applyRationalRate(excessCents, 3n, 100n))
        : 0;
    return Math.max(0, sumSafeCents([rawTotal, -reductionCents]));
  };
  const itemizedDeductionCents = hiApplyPease(rawItemizedCents);
  const { deductionCents, usedItemized } = resolveStateDeduction(input, effectiveStandardDeductionCents, itemizedDeductionCents);
  const hiUncappedItemizedCents = hiMortgageDetail
    ? hiApplyPease(sumSafeCents([rawItemizedCents, hiMortgageDetail.uncappedCents, -hiMortgageDetail.allowedCents]))
    : itemizedDeductionCents;
  const hiMortgageOriginationChanges =
    Boolean(hiMortgageDetail?.hasUnverifiedPre1987Debt) &&
    resolveStateDeduction(input, effectiveStandardDeductionCents, hiUncappedItemizedCents).deductionCents !== deductionCents;
  const taxableIncomeCents = Math.max(0, sumSafeCents([hiAgiCents, -deductionCents, -personalExemptionCents]));
  const taxOn = (taxableCents: number, capitalGainCents: number) =>
    hiTaxWithCapitalGainCapCents(taxableCents, capitalGainCents, input.filingStatus, brackets);
  const regularTaxCents = computeBracketTaxCents(taxableIncomeCents, brackets, "cents");
  const taxBeforeCreditsCents = line(taxOn(taxableIncomeCents, positiveNetLongTermGainCents(federal)));
  const capSavingsCents = Math.max(0, sumSafeCents([line(regularTaxCents), -taxBeforeCreditsCents]));
  const eitcRateMillionths = input.taxYear >= 2023 ? 400_000 : 200_000;
  const hiEitcCents = applyMillionths(federal.earnedIncomeCreditCents ?? 0, eitcRateMillionths, math);
  const taxAfterNonrefundableCents =
    input.taxYear >= 2023 ? taxBeforeCreditsCents : Math.max(0, sumSafeCents([taxBeforeCreditsCents, -hiEitcCents]));
  const refundableEitcCents = input.taxYear >= 2023 ? hiEitcCents : 0;
  const rawFoodExciseCents = hiFoodExciseCreditCents(input, federal.agiCents);
  const foodPresence = hiFoodExcisePresence(input);
  const foodExciseCents = foodPresence.eligible ? rawFoodExciseCents : 0;
  const foodPresenceWarning = foodPresence.needsWarning && rawFoodExciseCents > 0 ? [HI_FOOD_EXCISE_PRESENCE_WARNING] : [];
  const { count: qualifyingPersons, hasDepAges } = hiCdccQualifyingPersons(input);
  const hiEntry = input.partYearStates?.find((item) => item.state === "HI");
  const cdccCents = hiEntry?.residency === "nonresident" ? 0 : hiCdccCents(input, federal, hiAgiCents, qualifyingPersons, math);
  const warnings = [
    ...(input.dependentCareExpensesCents > 0 && input.dependentCareQualifyingPersons === undefined && !hasDepAges && qualifyingPersons === 0
      ? [
          {
            code: "HI_CDCC_QUALIFYING_PERSONS_REQUIRED" as const,
            message:
              "Hawaii child and dependent care credit requires qualifying persons under age 13 or incapable of self-care; enter dependentCareQualifyingPersons to claim the credit.",
          },
        ]
      : []),
    ...foodPresenceWarning,
    ...(hiMortgageOriginationChanges
      ? [
          {
            code: "HI_MORTGAGE_ORIGINATION_REVIEW" as const,
            message:
              "Hawaii Form N-11 Worksheet A-3 capped mortgage interest at the 2017 $1,000,000 ($500,000 MFS) limit, but loan origination dates were not provided to verify October 13, 1987 grandfathering or home-equity rules.",
          },
        ]
      : []),
    ...(pensionSubtractionCents > 0 ? [HI_PENSION_CONTRIBUTORY_WARNING] : []),
    ...muni.muniInterestWarnings,
  ];
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
  } = splitRefundableCredits(taxAfterNonrefundableCents, sumSafeCents([refundableEitcCents, foodExciseCents, cdccCents]));
  const resident = buildCalculatedStateResult(input, math, {
    code: "HI",
    formName: HI_FORM_NAME,
    taxableIncomeCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents: sumSafeCents([ostcEligibleTaxCents, -taxCents]),
    refundableCreditsCents,
    ...(warnings.length > 0 && { warnings }),
    lines: [
      { line: "AGI", label: "Federal AGI", amountCents: federal.agiCents },
      ...(ptetAddbackCents > 0
        ? [{ line: "PTET-ADD", label: "Hawaii PTET federal deduction add-back", amountCents: ptetAddbackCents }]
        : []),
      ...(dependentCareAddbackCents > 0
        ? [{ line: "IRC129-ADD", label: "Dependent care benefits above Hawaii exclusion limit", amountCents: dependentCareAddbackCents }]
        : []),
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Hawaii taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      { line: "Sub", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      ...(pensionSubtractionCents > 0
        ? [{ line: "13", label: "Hawaii employer-funded pension subtraction", amountCents: pensionSubtractionCents }]
        : []),
      {
        line: "SD",
        label: usedItemized ? "Hawaii itemized deductions" : `Hawaii standard deduction (${FILING_STATUS_LABELS[input.filingStatus]})`,
        amountCents: deductionCents,
      },
      {
        line: "PE",
        label:
          blindCount > 0
            ? "Hawaii disability exemption (blind/deaf/disabled, in lieu of regular personal exemption)"
            : `Hawaii personal exemptions (${totalExemptions})`,
        amountCents: personalExemptionCents,
      },
      { line: "TI", label: "Hawaii taxable income", amountCents: taxableIncomeCents },
      { line: "20", label: "Hawaii AGI", amountCents: hiAgiCents },
      { line: "CG", label: "Hawaii capital gains tax savings (7.25% cap)", amountCents: capSavingsCents },
      { line: "FE", label: "Hawaii refundable food/excise tax credit", amountCents: foodExciseCents },
      { line: "EITC", label: "Hawaii earned income credit", amountCents: hiEitcCents },
      { line: "CDCC", label: "Hawaii child and dependent care credit", amountCents: cdccCents },
      { line: "Tax", label: "Hawaii income tax", amountCents: taxCents },
    ],
    stateNamedPaymentLines: { withholding: "Payments", refund: "Refund", owed: "Balance due" },
  });
  const rawHiSourceLtcgCents = hiEntry?.stateSourceLongTermCapitalGainCents;
  const hasSourcedLtcg = rawHiSourceLtcgCents !== undefined;
  const hiSourceLtcgCents = rawHiSourceLtcgCents !== undefined ? Math.max(0, math.line(rawHiSourceLtcgCents)) : 0;
  const baseApportionment = proratedDeductionApportionment(
    {
      code: "HI",
      formName: "Form N-15",
      totalIncomeCents: hiAgiCents,
      deductionCents: sumSafeCents([deductionCents, personalExemptionCents]),
      ratioScale: 100n,
      taxBeforeCredits: (taxableCents) => taxOn(taxableCents, hiSourceLtcgCents),
      warnings:
        positiveNetLongTermGainCents(federal) > 0 && !hasSourcedLtcg
          ? [...foodPresenceWarning, HI_PART_YEAR_LTCG_SOURCE_REVIEW]
          : foodPresenceWarning,
      ...(cdccCents > 0 && { partYearWarnings: [HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES] }),
      credits: {
        nonrefundableCents: sumSafeCents([taxBeforeCreditsCents, -taxAfterNonrefundableCents]),
        refundableCents: refundableEitcCents,
      },
      lines: { income: "35B", deduction: "40b/42b", taxable: "43", tax: "Tax" },
    },
    math,
  );
  return {
    ...resident,
    apportionment: {
      ...baseApportionment,
      calculate(entry, ratio) {
        const result = baseApportionment.calculate(entry, ratio);
        const unproratedRefundableCents = sumSafeCents([foodExciseCents, entry.residency === "part_year" ? cdccCents : 0]);
        if (unproratedRefundableCents <= 0) return result;
        const { totalTaxCents: netTax, refundableCreditsCents: netRefundable } = splitRefundableCredits(
          result.totalTaxCents,
          sumSafeCents([result.refundableCreditsCents ?? 0, unproratedRefundableCents]),
        );
        const unproratedAbsorbed = sumSafeCents([result.totalTaxCents, -netTax]);
        const totalAbsorbed = sumSafeCents([result.absorbedRefundableCreditsCents ?? 0, unproratedAbsorbed]);
        return {
          ...result,
          totalTaxCents: netTax,
          ...(result.ptetCreditEligibleTaxCents !== undefined || totalAbsorbed > 0
            ? { ptetCreditEligibleTaxCents: result.ptetCreditEligibleTaxCents ?? result.ostcEligibleTaxCents }
            : {}),
          ...(totalAbsorbed > 0 ? { absorbedRefundableCreditsCents: totalAbsorbed } : {}),
          ...(netRefundable > 0 ? { refundableCreditsCents: netRefundable } : {}),
        };
      },
    },
  };
}

export const HI_STATE_MODULE: StateModule<"HI"> = { code: "HI", calculate: calculateHi };
