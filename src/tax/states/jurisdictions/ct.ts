import type { EngineWarning } from "../../core/engine-warning.js";
import { d, steppedPhaseoutCents, taxTableBandMidpointCents } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { buildCalculatedStateResult, computeProgressiveTaxCents, isJointSpouseReturn, splitRefundableCredits } from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { decliningExemptionCents, percentCreditCents, stateAgiCents, steppedCents, treasuryInterestCents } from "../northeast-helpers.js";
import { ratioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import { stateTreasuryDividendSummary } from "../treasury-dividends.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { calculateCtAmt, ctMuniAmtOverlap, ctPriorYearAmtCreditWarnings } from "./ct-amt.js";

function dollarPercentBands(flat: readonly number[]): readonly (readonly [number, number])[] {
  const bands: Array<readonly [number, number]> = [];
  for (let i = 0; i < flat.length; i += 2) bands.push([flat[i] ?? 0, flat[i + 1] ?? 0]);
  return bands;
}

type Step = readonly [number, number, number, number];

const CT_TOPS: Record<FilingStatus, readonly number[]> = {
  single: [10_000, 50_000, 100_000, 200_000, 250_000, 500_000],
  mfs: [10_000, 50_000, 100_000, 200_000, 250_000, 500_000],
  hoh: [16_000, 80_000, 160_000, 320_000, 400_000, 800_000],
  mfj: [20_000, 100_000, 200_000, 400_000, 500_000, 1_000_000],
};

const CT_RATES_LATE = [20_000, 45_000, 55_000, 60_000, 65_000, 69_000, 69_900];
const CT_RATES_EARLY = [30_000, 50_000, 55_000, 60_000, 65_000, 69_000, 69_900];

const CT_EXEMPTION: Record<FilingStatus, readonly [number, number]> = {
  single: [15_000, 30_000],
  mfj: [24_000, 48_000],
  hoh: [19_000, 38_000],
  mfs: [12_000, 24_000],
};

const CT_ADD_EARLY: Record<FilingStatus, Step> = {
  single: [56_500, 5_000, 20, 200],
  mfj: [100_500, 5_000, 40, 400],
  mfs: [50_250, 2_500, 20, 200],
  hoh: [78_500, 4_000, 32, 320],
};

const CT_ADD_LATE: Record<FilingStatus, Step> = {
  single: [56_500, 5_000, 25, 250],
  mfj: [100_500, 5_000, 50, 500],
  mfs: [50_250, 2_500, 25, 250],
  hoh: [78_500, 4_000, 40, 400],
};

const CT_RECAPTURE_BASE: Record<FilingStatus, readonly Step[]> = {
  single: [
    [200_000, 5_000, 90, 2_700],
    [500_000, 5_000, 50, 450],
  ],
  mfs: [
    [200_000, 5_000, 90, 2_700],
    [500_000, 5_000, 50, 450],
  ],
  mfj: [
    [400_000, 10_000, 180, 5_400],
    [1_000_000, 10_000, 100, 900],
  ],
  hoh: [
    [320_000, 8_000, 140, 4_200],
    [800_000, 8_000, 80, 720],
  ],
};

const CT_RECAPTURE_RATE_CUT: Record<FilingStatus, Step> = {
  single: [105_000, 5_000, 25, 250],
  mfs: [105_000, 5_000, 25, 250],
  mfj: [210_000, 10_000, 50, 500],
  hoh: [168_000, 8_000, 40, 400],
};

const band = dollarPercentBands;

const CT_CREDIT: Record<FilingStatus, readonly (readonly [number, number])[]> = {
  single: band([
    18_800, 75, 19_300, 70, 19_800, 65, 20_300, 60, 20_800, 55, 21_300, 50, 21_800, 45, 22_300, 40, 25_000, 35, 25_500, 30, 26_000, 25,
    26_500, 20, 31_300, 15, 31_800, 14, 32_300, 13, 32_800, 12, 33_300, 11, 60_000, 10, 60_500, 9, 61_000, 8, 61_500, 7, 62_000, 6, 62_500,
    5, 63_000, 4, 63_500, 3, 64_000, 2, 64_500, 1,
  ]),
  mfj: band([
    30_000, 75, 30_500, 70, 31_000, 65, 31_500, 60, 32_000, 55, 32_500, 50, 33_000, 45, 33_500, 40, 40_000, 35, 40_500, 30, 41_000, 25,
    41_500, 20, 50_000, 15, 50_500, 14, 51_000, 13, 51_500, 12, 52_000, 11, 96_000, 10, 96_500, 9, 97_000, 8, 97_500, 7, 98_000, 6, 98_500,
    5, 99_000, 4, 99_500, 3, 100_000, 2, 100_500, 1,
  ]),
  mfs: band([
    15_000, 75, 15_500, 70, 16_000, 65, 16_500, 60, 17_000, 55, 17_500, 50, 18_000, 45, 18_500, 40, 20_000, 35, 20_500, 30, 21_000, 25,
    21_500, 20, 25_000, 15, 25_500, 14, 26_000, 13, 26_500, 12, 27_000, 11, 48_000, 10, 48_500, 9, 49_000, 8, 49_500, 7, 50_000, 6, 50_500,
    5, 51_000, 4, 51_500, 3, 52_000, 2, 52_500, 1,
  ]),
  hoh: band([
    24_000, 75, 24_500, 70, 25_000, 65, 25_500, 60, 26_000, 55, 26_500, 50, 27_000, 45, 27_500, 40, 34_000, 35, 34_500, 30, 35_000, 25,
    35_500, 20, 44_000, 15, 44_500, 14, 45_000, 13, 45_500, 12, 46_000, 11, 74_000, 10, 74_500, 9, 75_000, 8, 75_500, 7, 76_000, 6, 76_500,
    5, 77_000, 4, 77_500, 3, 78_000, 2, 78_500, 1,
  ]),
};

function stepDollars(agiCents: number, spec: Step): number {
  return steppedCents(agiCents, spec[0] * 100, spec[1] * 100, spec[2] * 100, spec[3] * 100);
}

function recaptureCents(year: TaxYear, status: FilingStatus, agiCents: number): number {
  const specs: readonly Step[] = year >= 2024 ? [CT_RECAPTURE_RATE_CUT[status], ...CT_RECAPTURE_BASE[status]] : CT_RECAPTURE_BASE[status];
  return sumSafeCents(specs.map((spec) => stepDollars(agiCents, spec)));
}

const CT_TAX_TABLE_BANDS = { bandWidthCents: d(50), tableCeilingCents: d(102_000) };

const CT_SS_EXEMPT_LIMIT: Record<FilingStatus, number> = { single: d(75_000), mfs: d(75_000), mfj: d(100_000), hoh: d(100_000) };

const CT_PROP_TAX_MAX_CREDIT = d(300);

type PropTaxPhase = readonly [startDollars: number, stepDollars: number];

const CT_PROP_TAX_PHASE: Record<FilingStatus, PropTaxPhase> = {
  single: [49_500, 10_000],
  mfj: [70_500, 10_000],
  hoh: [54_500, 10_000],
  mfs: [35_250, 5_000],
};

const CT_IRA_PHASEIN_PERCENT: Record<TaxYear, bigint> = { 2022: 0n, 2023: 25n, 2024: 50n, 2025: 75n, 2026: 100n };

function ctPensionPhaseoutPermille(federalAgiCents: number, joint: boolean): number {
  const bands: readonly (readonly [number, number])[] = joint
    ? [
        [100_000, 850],
        [105_000, 700],
        [110_000, 550],
        [115_000, 400],
        [120_000, 250],
        [125_000, 100],
        [130_000, 50],
        [140_000, 25],
        [150_000, 0],
      ]
    : [
        [75_000, 850],
        [77_500, 700],
        [80_000, 550],
        [82_500, 400],
        [85_000, 250],
        [87_500, 100],
        [90_000, 50],
        [95_000, 25],
        [100_000, 0],
      ];
  for (let index = bands.length - 1; index >= 0; index--) {
    const band = bands[index];
    if (band !== undefined && federalAgiCents >= d(band[0])) return band[1];
  }
  return 1000;
}

function ctPensionSubtractionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const hasSpouse = isJointSpouseReturn(input);
  const nonIraPensionCents = sumSafeCents([
    math.line(federal.primaryTaxableNonIraPensionCents ?? 0),
    hasSpouse ? math.line(federal.spouseTaxableNonIraPensionCents ?? 0) : 0,
  ]);
  const iraCents = sumSafeCents([
    math.line(federal.primaryTaxableIraDistributionCents ?? 0),
    hasSpouse ? math.line(federal.spouseTaxableIraDistributionCents ?? 0) : 0,
  ]);
  if (nonIraPensionCents <= 0 && iraCents <= 0) return 0;
  const iraBaseCents = math.applyRationalRate(Math.max(0, iraCents), CT_IRA_PHASEIN_PERCENT[input.taxYear], 100n);
  const baseCents = sumSafeCents([Math.max(0, nonIraPensionCents), iraBaseCents]);
  if (baseCents <= 0) return 0;
  const joint = input.filingStatus === "mfj";
  if (input.taxYear < 2024) {
    const limitCents = joint ? d(100_000) : d(75_000);
    return federal.agiCents < limitCents ? baseCents : 0;
  }
  const permille = ctPensionPhaseoutPermille(federal.agiCents, joint);
  if (permille <= 0) return 0;
  return math.applyRationalRate(baseCents, BigInt(permille), 1000n);
}

function ctSocialSecuritySubtractionCents(status: FilingStatus, federal: StateFederalContext, math: LineMath): number {
  const taxableSs = math.line(federal.socialSecurityTaxableCents ?? 0);
  if (taxableSs <= 0) return 0;
  if (federal.agiCents < CT_SS_EXEMPT_LIMIT[status]) return taxableSs;
  const maxTaxableSs = math.applyRationalRate(math.line(federal.socialSecurityGrossCents ?? 0), 25n, 100n);
  return Math.max(0, sumSafeCents([taxableSs, -maxTaxableSs]));
}

function ctPropertyTaxCreditCents(input: TaxReturnInput, ctAgiCents: number, maxTaxCents: number, math: LineMath): number {
  if (maxTaxCents <= 0) return 0;
  const residency = input.partYearStates?.find((entry) => entry.state === "CT")?.residency ?? "full_year";
  if (residency !== "full_year") return 0;
  const realEstateCents = Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0);
  if (realEstateCents <= 0) return 0;
  const baseCreditCents = Math.min(CT_PROP_TAX_MAX_CREDIT, realEstateCents);
  const [startDollars, stepDollars] = CT_PROP_TAX_PHASE[input.filingStatus];
  const startCents = d(startDollars);
  if (ctAgiCents <= startCents) return Math.min(maxTaxCents, baseCreditCents);
  const remainingPct = steppedPhaseoutCents({
    maxCents: 100,
    floorCents: 0,
    incomeCents: ctAgiCents,
    startCents,
    stepCents: d(stepDollars),
    dropPerStepCents: 15,
  });
  if (remainingPct === 0) return 0;
  return Math.min(maxTaxCents, math.applyRationalRate(baseCreditCents, BigInt(remainingPct), 100n));
}

export const CT_FORM_NAME = "Form CT-1040";

function calculateCtForAgi(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  agiCents: number,
  treasuryCents: number,
  ssSubtractionCents: number,
  pensionSubtractionCents: number,
  ptetAddbackCents = 0,
  muniAddbackCents = 0,
  muniWarnings: readonly EngineWarning[] = [],
) {
  const status = input.filingStatus;
  const [maxExemption, exemptionStart] = CT_EXEMPTION[status];
  const exemptionCents = decliningExemptionCents(agiCents, maxExemption * 100, exemptionStart * 100, 100_000);
  const taxableCents = Math.max(0, agiCents - exemptionCents);
  const inTable = taxableCents < CT_TAX_TABLE_BANDS.tableCeilingCents;
  const tableIncomeCents = taxTableBandMidpointCents(taxableCents, CT_TAX_TABLE_BANDS);
  const initialCents = computeProgressiveTaxCents(
    tableIncomeCents,
    CT_TOPS[status],
    input.taxYear >= 2024 ? CT_RATES_LATE : CT_RATES_EARLY,
    inTable ? "wholeDollar" : input.roundingMode,
  );
  const addBackCents = stepDollars(agiCents, (input.taxYear >= 2024 ? CT_ADD_LATE : CT_ADD_EARLY)[status]);
  const recapture = recaptureCents(input.taxYear, status, agiCents);
  const beforeCreditCents = sumSafeCents([initialCents, addBackCents, recapture]);
  const creditCents = percentCreditCents(beforeCreditCents, agiCents, CT_CREDIT[status], math);
  const taxAfterPersonalCreditCents = beforeCreditCents - creditCents;
  const propTaxCreditCents = ctPropertyTaxCreditCents(input, agiCents, taxAfterPersonalCreditCents, math);
  const taxAfterPropCreditCents = sumSafeCents([taxAfterPersonalCreditCents, -propTaxCreditCents]);
  const overlap = ctMuniAmtOverlap(input, federal.form6251?.privateActivityBondInterestCents ?? 0, math);
  const ctAdditionsCents = sumSafeCents([ptetAddbackCents, muniAddbackCents, -Math.min(overlap, muniAddbackCents)]);
  const ctSubtractionsCents = sumSafeCents([treasuryCents, ssSubtractionCents, pensionSubtractionCents]);
  const ctAmtCents = calculateCtAmt(
    {
      adjustedTmt: federal.form6251?.adjustedTmt ?? (() => 0),
      federalAmtiCents: federal.form6251?.amtiCents ?? 0,
      federalTentativeMinimumTaxCents: federal.form6251?.tentativeMinimumTaxCents ?? 0,
      federalAmtCents: federal.form6251?.amtCents ?? 0,
      ctAdditionsCents,
      ctSubtractionsCents,
      ctRegularTaxCents: taxAfterPersonalCreditCents,
    },
    math,
  ).amtCents;
  const taxBeforeRefundableCents = sumSafeCents([taxAfterPropCreditCents, ctAmtCents]);
  const ctResidency = input.partYearStates?.find((entry) => entry.state === "CT")?.residency ?? "full_year";
  const federalEicCents = federal.earnedIncomeCreditCents ?? 0;
  const ctEitcBaseCents = math.applyRationalRate(federalEicCents, input.taxYear === 2022 ? 415n : 400n, 1_000n);
  const ctEitcBonusCents =
    input.taxYear >= 2025 && federalEicCents > 0 && (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) > 0 ? d(250) : 0;
  const ctEitcCents = ctResidency === "full_year" ? sumSafeCents([ctEitcBaseCents, ctEitcBonusCents]) : 0;
  const split = splitRefundableCredits(taxBeforeRefundableCents, ctEitcCents);
  const realEstateCents = Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0);
  const warnings: EngineWarning[] = [...ctPriorYearAmtCreditWarnings(input), ...muniWarnings];
  if (ctResidency !== "full_year" && federalEicCents > 0) {
    warnings.push({
      code: "CT_EITC_FULL_YEAR_ONLY",
      message:
        "Connecticut earned income tax credit is available only to full-year Connecticut residents; $0 applied on this part-year/nonresident return (Schedule CT-EITC).",
    });
  }
  if (ctResidency === "part_year" && realEstateCents > 0) {
    warnings.push({
      code: "CT_PART_YEAR_PROP_TAX_NOT_MODELED",
      message: "Part-year Connecticut property tax credit proration is not modeled; conservative $0 applied.",
    });
  }
  if (propTaxCreditCents > 0) {
    warnings.push({
      code: "CT_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
      message:
        "Connecticut property tax credit used the federal Schedule A real-estate tax total; only taxes paid on an eligible Connecticut primary residence or motor vehicle qualify.",
    });
  }
  return buildCalculatedStateResult(input, math, {
    code: "CT",
    formName: CT_FORM_NAME,
    taxableIncomeCents: taxableCents,
    ...split,
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    ...(warnings.length > 0 && { warnings }),
    lines: [
      { line: "1", label: "Connecticut AGI", amountCents: agiCents },
      ...(ptetAddbackCents > 0
        ? [{ line: "PTET-ADD", label: "Connecticut PTET federal deduction add-back", amountCents: ptetAddbackCents }]
        : []),
      ...(muniAddbackCents > 0
        ? [{ line: "MUNI-ADD", label: "Connecticut taxable out-of-state municipal bond interest", amountCents: muniAddbackCents }]
        : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      ...(ssSubtractionCents > 0 ? [{ line: "1s", label: "Social Security benefits subtraction", amountCents: ssSubtractionCents }] : []),
      ...(pensionSubtractionCents > 0
        ? [{ line: "48b", label: "Pension, annuity and IRA subtraction", amountCents: pensionSubtractionCents }]
        : []),
      { line: "2", label: "Personal exemption", amountCents: exemptionCents },
      { line: "3", label: "Connecticut taxable income", amountCents: taxableCents },
      { line: "5", label: "3% or 2% phase-out add-back", amountCents: addBackCents },
      { line: "6", label: "Tax recapture", amountCents: recapture },
      { line: "8", label: "Personal tax credit", amountCents: creditCents },
      ...(propTaxCreditCents > 0 ? [{ line: "11", label: "Property tax credit", amountCents: propTaxCreditCents }] : []),
      ...(ctAmtCents > 0 ? [{ line: "CT-6251", label: "Connecticut alternative minimum tax", amountCents: ctAmtCents }] : []),
      { line: "20a", label: `Connecticut earned income tax credit (${input.taxYear === 2022 ? "41.5" : "40"}%)`, amountCents: ctEitcCents },
      { line: "10", label: "Connecticut income tax", amountCents: split.totalTaxCents },
    ],
  });
}

export const CT_STATE_MODULE: StateModule<"CT"> = {
  code: "CT",
  calculate(input, federal, math) {
    const treasury = stateTreasuryDividendSummary(input, "CT", federal.usTreasuryDividendCents);
    const treasuryCents = treasuryInterestCents(federal, math, input, "CT");
    const ssSubtractionCents = ctSocialSecuritySubtractionCents(input.filingStatus, federal, math);
    const pensionSubtractionCents = ctPensionSubtractionCents(input, federal, math);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "CT", math);
    const muni = stateMuniInterestSummary(input, "CT", math);
    const ctAgiCents = Math.max(
      0,
      sumSafeCents([
        stateAgiCents(federal, math, input, "CT"),
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
        -ssSubtractionCents,
        -pensionSubtractionCents,
      ]),
    );
    const resident = calculateCtForAgi(
      input,
      federal,
      math,
      ctAgiCents,
      treasuryCents,
      ssSubtractionCents,
      pensionSubtractionCents,
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
      [...muni.muniInterestWarnings, ...treasury.warnings],
    );
    const residentAmtCents = resident.state.lines.find((line) => line.line === "CT-6251")?.amountCents ?? 0;
    const baseApportionment = ratioOfTaxApportionment("CT", "Form CT-1040NR/PY", resident, ctAgiCents, math, undefined, (sourceCents) =>
      calculateCtForAgi(
        input,
        federal,
        math,
        sourceCents,
        treasuryCents,
        ssSubtractionCents,
        pensionSubtractionCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
      ),
    );
    return {
      ...resident,
      apportionment: {
        ...baseApportionment,
        calculate(entry, ratio) {
          const result = baseApportionment.calculate(entry, ratio);
          if (residentAmtCents <= 0) return result;
          const apportionedAmtCents = math.applyRationalRate(residentAmtCents, ratio.num, ratio.den);
          return apportionedAmtCents > 0
            ? {
                ...result,
                lines: [
                  ...result.lines,
                  { line: "CT-6251", label: "Apportioned Connecticut alternative minimum tax", amountCents: apportionedAmtCents },
                ],
              }
            : result;
        },
      },
    };
  },
};
