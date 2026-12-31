import type { EngineWarning } from "../../core/engine-warning.js";
import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import {
  buildCalculatedStateResult,
  computeScheduledTaxCents,
  federalSaltCapCents,
  federalStandardDeductionCents,
  federalTreasuryIncomeCents,
  filerCount,
  isJointSpouseReturn,
  isQss,
  stateFicaDeductionCents,
  stateLines,
  type TaxScheduleBand,
  taxSchedule,
} from "../brackets.js";
import { moPropertyTaxCreditWarnings } from "../credit-advisory-warnings.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Missouri MO-1040";

const RATES_BEFORE_TOP = [0, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000];

const BRACKETS: Record<TaxYear, readonly TaxScheduleBand[]> = {
  2022: taxSchedule(
    [1_121, 2_242, 3_363, 4_484, 5_605, 6_726, 7_847, 8_968],
    [15_000, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000, 50_000, 53_000],
    [0, 1_700, 3_900, 6_700, 10_100, 14_000, 18_500, 23_500, 29_100],
  ),
  2023: taxSchedule(
    [1_207, 2_414, 3_621, 4_828, 6_035, 7_242, 8_449],
    [...RATES_BEFORE_TOP, 49_500],
    [0, 0, 2_400, 5_400, 9_000, 13_200, 18_000, 23_400],
  ),
  2024: taxSchedule(
    [1_273, 2_546, 3_819, 5_092, 6_365, 7_638, 8_911],
    [...RATES_BEFORE_TOP, 48_000],
    [0, 0, 2_500, 5_700, 9_500, 14_000, 19_100, 24_800],
  ),
  2025: taxSchedule(
    [1_313, 2_626, 3_939, 5_252, 6_565, 7_878, 9_191],
    [...RATES_BEFORE_TOP, 47_000],
    [0, 0, 2_600, 5_900, 9_800, 14_400, 19_700, 25_600],
  ),
  2026: taxSchedule(
    [1_348, 2_696, 4_044, 5_392, 6_740, 8_088, 9_436],
    [...RATES_BEFORE_TOP, 47_000],
    [0, 0, 2_700, 6_100, 10_100, 14_800, 20_200, 26_300],
  ),
};

const LOCAL_EARNINGS_WARNING = {
  code: "MO_LOCAL_EARNINGS_TAX" as const,
  message: "Kansas City and St. Louis levy a local earnings tax. Review the local return.",
};

const COMBINED_SPOUSE_ESTIMATE_WARNING = {
  code: "MO_COMBINED_SPOUSE_ESTIMATE" as const,
  message:
    "Missouri combined-separate spouse split estimates shares using attributable earned and retirement income; review per-spouse unearned income allocation.",
};

const HOH_QSS_ADDITIONAL_EXEMPTION_CENTS = d(1_400);

const WFTC_RATE_PERCENT: Record<TaxYear, bigint> = { 2022: 0n, 2023: 10n, 2024: 20n, 2025: 20n, 2026: 20n };

const WFTC_ELIGIBLE_STATUS: Record<FilingStatus, boolean> = { single: true, mfj: true, hoh: true, mfs: false };

const WFTC_INVESTMENT_LIMIT_CENTS: Record<TaxYear, number> = { 2022: 0, 2023: d(4_050), 2024: d(4_300), 2025: d(4_400), 2026: d(4_500) };

function moBracketTaxCents(taxableIncomeCents: number, taxYear: TaxYear): number {
  return taxYear === 2022 && taxableIncomeCents < d(112) ? 0 : computeScheduledTaxCents(taxableIncomeCents, BRACKETS[taxYear]);
}

function moJointOwnerShareCents(
  amountCents: number,
  formOwner: "primary" | "spouse" | "joint" | undefined,
  owner: "primary" | "spouse",
  math: LineMath,
): number {
  const resolved = formOwner ?? "primary";
  if (resolved === owner) return amountCents;
  if (resolved !== "joint" || amountCents <= 0) return 0;
  const primaryShare = Math.min(amountCents, math.applyRationalRate(amountCents, 1n, 2n));
  return owner === "primary" ? primaryShare : sumSafeCents([amountCents, -primaryShare]);
}

function moSpouseIncomeCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath, owner: "primary" | "spouse"): number {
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
  const ret = input.form1099Rs
    .filter((f) => (f.owner ?? "primary") === owner)
    .map((f) => f.box2aTaxableAmountCents ?? f.box1GrossDistributionCents);
  const interest = input.form1099Ints.map((f) => moJointOwnerShareCents(f.box1InterestCents, f.owner, owner, math));
  const dividends = input.form1099Divs.map((f) =>
    moJointOwnerShareCents(Math.max(0, sumSafeCents([f.box1aOrdinaryDividendsCents, -f.usTreasuryDividendCents])), f.owner, owner, math),
  );
  const unemployment = input.form1099Gs.filter((f) => f.owner === owner).map((f) => f.box1UnemploymentCents);
  const winnings = input.formW2Gs.filter((f) => f.owner === owner).map((f) => f.box1GrossWinningsCents);
  const capGain =
    input.taxYear < 2025
      ? Math.max(0, (owner === "primary" ? federal.primaryCapitalGainLossCents : federal.spouseCapitalGainLossCents) ?? 0)
      : 0;
  const taxableSsCents = (owner === "primary" ? federal.primarySocialSecurityTaxableCents : federal.spouseSocialSecurityTaxableCents) ?? 0;
  return sumSafeCents([...w2, se, ...misc, ...ret, ...interest, ...dividends, ...unemployment, ...winnings, capGain, taxableSsCents]);
}

const MO_SS_AGI_THRESHOLD_CENTS: Record<FilingStatus, number> = { single: d(85_000), hoh: d(85_000), mfs: d(85_000), mfj: d(100_000) };

interface MoSocialSecurityExemptionResult {
  ssExemptionCents: number;
  warning?: EngineWarning;
}

function moSocialSecurityExemption(
  input: TaxReturnInput,
  federal: StateFederalContext,
  moAgiBeforeSsCents: number,
  math: LineMath,
): MoSocialSecurityExemptionResult {
  const taxableSsCents = federal.socialSecurityTaxableCents ?? 0;
  if (taxableSsCents <= 0) return { ssExemptionCents: 0 };

  const primaryQualified = isPrimaryAtLeastAge(input, 62) || isPrimaryAtLeastAge(input, 65);
  const isJoint = filerCount(input) === 2;
  const spouseQualified = isJoint && (isSpouseAtLeastAge(input, 62) || isSpouseAtLeastAge(input, 65));

  const ssa1099s = includedSsa1099s(input.ssa1099s, isJoint);
  const primaryGrossCents = Math.max(
    0,
    sumSafeCents(ssa1099s.filter((s) => (s.recipient ?? "primary") === "primary").map((s) => s.box5NetBenefitsCents)),
  );
  const spouseGrossCents = Math.max(0, sumSafeCents(ssa1099s.filter((s) => s.recipient === "spouse").map((s) => s.box5NetBenefitsCents)));
  const totalGrossCents = sumSafeCents([primaryGrossCents, spouseGrossCents]);
  const eligibleGrossCents = sumSafeCents([primaryQualified ? primaryGrossCents : 0, spouseQualified ? spouseGrossCents : 0]);
  const ineligibleGrossCents = sumSafeCents([totalGrossCents, -eligibleGrossCents]);

  const eligibleTaxableSsCents =
    totalGrossCents <= 0 || eligibleGrossCents <= 0
      ? 0
      : eligibleGrossCents === totalGrossCents
        ? taxableSsCents
        : math.applyRationalRate(taxableSsCents, BigInt(eligibleGrossCents), BigInt(totalGrossCents));

  const ssExemptionCents =
    input.taxYear >= 2024
      ? eligibleTaxableSsCents
      : Math.max(
          0,
          sumSafeCents([
            eligibleTaxableSsCents,
            -Math.max(0, sumSafeCents([moAgiBeforeSsCents, -MO_SS_AGI_THRESHOLD_CENTS[input.filingStatus]])),
          ]),
        );

  const hasOmittedRecipientMixedAge =
    isJoint && primaryQualified !== spouseQualified && ssa1099s.some((s) => s.box5NetBenefitsCents > 0 && s.recipient === undefined);

  let warning: EngineWarning | undefined;
  if (ineligibleGrossCents > 0 || hasOmittedRecipientMixedAge) {
    const attributionNote = hasOmittedRecipientMixedAge ? " Confirm SSA-1099 recipient attribution between spouses." : "";
    warning = {
      code: "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK",
      message: `Missouri exempts Social Security benefits only for recipients age 62+ or receiving Social Security disability benefits.${attributionNote}`,
    };
  }

  return { ssExemptionCents, warning };
}

const MO_PRIVATE_PENSION_SOURCE_WARNING = {
  code: "MO_PENSION_SOURCE_CHECK" as const,
  message:
    "Missouri private pension exemption was claimed on taxable pension/IRA income; public pensions are exempt under Form MO-A Part 3 Section A up to the maximum Social Security benefit instead. Verify the pension source before filing.",
};

function moPrivatePensionExemptionCents(input: TaxReturnInput, federal: StateFederalContext, moAgiCents: number, math: LineMath): number {
  const primaryCents = sumSafeCents([
    math.line(federal.primaryTaxableIraDistributionCents ?? 0),
    math.line(federal.primaryTaxableNonIraPensionCents ?? 0),
  ]);
  const spouseCents = isJointSpouseReturn(input)
    ? sumSafeCents([math.line(federal.spouseTaxableIraDistributionCents ?? 0), math.line(federal.spouseTaxableNonIraPensionCents ?? 0)])
    : 0;
  const cappedCents = sumSafeCents([Math.min(primaryCents, d(6_000)), Math.min(spouseCents, d(6_000))]);
  if (cappedCents <= 0) return 0;
  const thresholdCents = isJointSpouseReturn(input) ? d(32_000) : input.filingStatus === "mfs" ? d(16_000) : d(25_000);
  const excessCents = Math.max(0, sumSafeCents([moAgiCents, -(federal.socialSecurityTaxableCents ?? 0), -thresholdCents]));
  return Math.max(0, sumSafeCents([cappedCents, -excessCents]));
}

function moItemizedDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (!federal.usedItemizedDeduction) return 0;
  const sch = input.scheduleA;
  let netStateTaxesCents = 0;
  if (sch) {
    const stateIncomeTaxCents = math.line(sch.stateAndLocalTaxesCents);
    const salesTaxCents = math.line(sch.stateAndLocalGeneralSalesTaxCents ?? 0);
    if (stateIncomeTaxCents > 0 && salesTaxCents <= stateIncomeTaxCents) {
      const saltPaidCents = sumSafeCents([
        stateIncomeTaxCents,
        math.line(sch.realEstateTaxesCents ?? 0),
        math.line(sch.personalPropertyTaxesCents ?? 0),
      ]);
      const saltCapCents = federalSaltCapCents(input, federal.agiCents, math);
      if (saltPaidCents > saltCapCents && saltPaidCents > 0) {
        netStateTaxesCents = math.applyRationalRate(saltCapCents, BigInt(stateIncomeTaxCents), BigInt(saltPaidCents));
      } else {
        netStateTaxesCents = stateIncomeTaxCents;
      }
    }
  }
  const nonDeductibleSeTaxCents = Math.max(
    0,
    sumSafeCents([math.line(federal.seTaxCents ?? 0), -math.line(federal.deductibleHalfSeTaxCents ?? 0)]),
  );
  const totalCents = sumSafeCents([
    math.line(federal.deductionCents),
    stateFicaDeductionCents(input, math),
    Math.max(0, math.line(federal.additionalMedicareTaxCents ?? 0)),
    nonDeductibleSeTaxCents,
    -netStateTaxesCents,
  ]);
  return Math.max(0, totalCents);
}

function moModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ptetAddbackCents = ptetAddbackForStateCents(input, "MO", math);
  const muni = stateMuniInterestSummary(input, "MO", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const capGainDeductionCents = input.taxYear >= 2025 ? Math.max(0, federal.combinedCapitalGainLossCents) : 0;
  const moAgiBeforeSsCents = Math.max(
    0,
    sumSafeCents([
      federal.agiCents,
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
      -treasuryCents,
      -refund.cents,
      -capGainDeductionCents,
    ]),
  );
  const { ssExemptionCents, warning: ssWarning } = moSocialSecurityExemption(input, federal, moAgiBeforeSsCents, math);
  const privatePensionCents = moPrivatePensionExemptionCents(input, federal, moAgiBeforeSsCents, math);
  const moAgiCents = Math.max(0, sumSafeCents([moAgiBeforeSsCents, -ssExemptionCents, -privatePensionCents]));
  return {
    treasuryCents,
    refund,
    ptetAddbackCents,
    muni,
    capGainDeductionCents,
    moAgiBeforeSsCents,
    ssExemptionCents,
    ssWarning,
    privatePensionCents,
    moAgiCents,
  };
}

const MO_RESIDENT_MODULE: StateModule<"MO"> = {
  code: "MO",
  calculate: (input, federal, math) => {
    const {
      treasuryCents,
      refund,
      ptetAddbackCents,
      muni,
      capGainDeductionCents,
      moAgiBeforeSsCents,
      ssWarning,
      privatePensionCents,
      moAgiCents,
    } = moModifiedAgiComponents(input, federal, math);
    const hohQssAdditionalExemptionCents = input.filingStatus === "hoh" || isQss(input) ? HOH_QSS_ADDITIONAL_EXEMPTION_CENTS : 0;
    const standardAmtCents = sumSafeCents([federalStandardDeductionCents(input, federal), hohQssAdditionalExemptionCents]);
    const moItemizedCents = sumSafeCents([moItemizedDeductionCents(input, federal, math), hohQssAdditionalExemptionCents]);
    const forcedItemized = input.filingStatus === "mfs" && input.spouseItemizes === true && Boolean(federal.usedItemizedDeduction);
    const useItemized = forcedItemized || moItemizedCents > standardAmtCents;
    const standardDeductionCents = useItemized ? moItemizedCents : standardAmtCents;
    const rate =
      moAgiBeforeSsCents <= d(25_000)
        ? 350_000
        : moAgiBeforeSsCents <= d(50_000)
          ? 250_000
          : moAgiBeforeSsCents <= d(100_000)
            ? 150_000
            : moAgiBeforeSsCents <= d(125_000)
              ? 50_000
              : 0;
    const federalDeductionCents = Math.min(
      d(5_000) * filerCount(input),
      math.applyRationalRate(federal.federalIncomeTaxAfterCreditsCents, BigInt(rate), 1_000_000n),
    );
    const taxableIncomeCents = Math.max(0, sumSafeCents([moAgiCents, -standardDeductionCents, -federalDeductionCents]));
    let taxBeforeCreditsCents: number;
    let splitApproximated = false;
    if (filerCount(input) === 2) {
      const primaryIncome = moSpouseIncomeCents(input, federal, math, "primary");
      const spouseIncome = moSpouseIncomeCents(input, federal, math, "spouse");
      if (primaryIncome > 0 && spouseIncome > 0) {
        const totalAttributed = sumSafeCents([primaryIncome, spouseIncome]);
        splitApproximated = true;
        const primaryTaxable = math.applyRationalRate(taxableIncomeCents, BigInt(primaryIncome), BigInt(totalAttributed));
        const spouseTaxable = sumSafeCents([taxableIncomeCents, -primaryTaxable]);
        taxBeforeCreditsCents = sumSafeCents([
          moBracketTaxCents(primaryTaxable, input.taxYear),
          moBracketTaxCents(spouseTaxable, input.taxYear),
        ]);
      } else {
        taxBeforeCreditsCents = moBracketTaxCents(taxableIncomeCents, input.taxYear);
      }
    } else {
      taxBeforeCreditsCents = moBracketTaxCents(taxableIncomeCents, input.taxYear);
    }
    const moResidency = input.partYearStates?.find((entry) => entry.state === "MO")?.residency ?? "full_year";
    const wftcEligible =
      moResidency !== "nonresident" &&
      WFTC_ELIGIBLE_STATUS[input.filingStatus] &&
      (federal.investmentIncomeCents ?? 0) <= WFTC_INVESTMENT_LIMIT_CENTS[input.taxYear];
    const wftcCents = wftcEligible
      ? Math.min(
          taxBeforeCreditsCents,
          math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, WFTC_RATE_PERCENT[input.taxYear], 100n),
        )
      : 0;
    const taxCents = sumSafeCents([taxBeforeCreditsCents, -wftcCents]);
    const hasWages = input.w2s.some((w2) => w2.box1WagesCents > 0);
    const warnings: EngineWarning[] = [
      ...(hasWages ? [LOCAL_EARNINGS_WARNING] : []),
      ...(splitApproximated ? [COMBINED_SPOUSE_ESTIMATE_WARNING] : []),
      ...(ssWarning ? [ssWarning] : []),
      ...(privatePensionCents > 0 ? [MO_PRIVATE_PENSION_SOURCE_WARNING] : []),
      ...moPropertyTaxCreditWarnings(input, federal),
      ...muni.muniInterestWarnings,
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "MO",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      appliedCreditsCents: wftcCents,
      postApportionmentCreditCents: math.line(wftcCents),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Missouri PTET add-back", amountCents: ptetAddbackCents }] : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Missouri taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        ...stateLines(refund.rows),
        { line: "2b", label: "Missouri net capital gain deduction (HB 594)", amountCents: capGainDeductionCents },
        {
          line: "3",
          label: useItemized ? "Missouri itemized deductions (Form MO-A Part 2)" : "Missouri standard deduction",
          amountCents: standardDeductionCents,
        },
        ...(privatePensionCents > 0
          ? [{ line: "8", label: "Missouri private pension exemption (Form MO-A Part 3)", amountCents: privatePensionCents }]
          : []),
        { line: "13", label: "Federal income tax deduction", amountCents: federalDeductionCents },
        { line: "6", label: "Missouri taxable income", amountCents: taxableIncomeCents },
        { line: "7", label: "Missouri income tax before credits", amountCents: taxBeforeCreditsCents },
        { line: "8", label: "Missouri Working Family Tax Credit", amountCents: wftcCents },
        { line: "9", label: "Missouri income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "15", refund: "21", owed: "20" },
      warnings,
    });
    return { ...resident, ostcIncomeBaseCents: math.line(moAgiBeforeSsCents) };
  },
};

export const MO_STATE_MODULE = withRatioOfTaxApportionment(
  MO_RESIDENT_MODULE,
  "Form MO-1040 (Form MO-NRI)",
  (input, federal, math) => moModifiedAgiComponents(input, federal, math).moAgiBeforeSsCents,
);
