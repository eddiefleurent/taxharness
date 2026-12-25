import assert from "node:assert/strict";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  FILING_STATUSES,
  TAX_YEARS,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { bigLine, bigRational } from "./state-oracle-math.js";
import { vaPublishedTaxCents } from "./state-thresholds.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

interface CaAmtOracleBand {
  exemptionCents: number;
  thresholdCents: number;
  fullPhaseoutCents: number;
}

const caBand = (exemptionDollars: number, thresholdDollars: number): CaAmtOracleBand => ({
  exemptionCents: exemptionDollars * 100,
  thresholdCents: thresholdDollars * 100,
  fullPhaseoutCents: (thresholdDollars + exemptionDollars * 4) * 100,
});

const CA_AMT_ORACLE_BANDS: Record<TaxYear, Record<FilingStatus, CaAmtOracleBand>> = {
  2022: { single: caBand(84_550, 317_062), hoh: caBand(84_550, 317_062), mfj: caBand(112_734, 422_750), mfs: caBand(56_364, 211_371) },
  2023: { single: caBand(87_171, 326_891), hoh: caBand(87_171, 326_891), mfj: caBand(116_229, 435_855), mfs: caBand(58_111, 217_924) },
  2024: { single: caBand(90_048, 337_678), hoh: caBand(90_048, 337_678), mfj: caBand(120_065, 450_238), mfs: caBand(60_029, 225_115) },
  2025: { single: caBand(92_749, 347_808), hoh: caBand(92_749, 347_808), mfj: caBand(123_667, 463_745), mfs: caBand(61_830, 231_868) },
  2026: { single: caBand(95_902, 359_633), hoh: caBand(95_902, 359_633), mfj: caBand(127_872, 479_512), mfs: caBand(63_932, 239_752) },
};

const WA_ORACLE_DEDUCTION_CENTS: Record<TaxYear, number> = {
  2022: 25_000_000,
  2023: 26_200_000,
  2024: 27_000_000,
  2025: 27_800_000,
  2026: 29_000_000,
};

const OR_WFHDC_ORACLE_PERCENT: readonly (readonly number[])[] = [
  [10, 8, 5, 5],
  [20, 18, 15, 15],
  [30, 28, 25, 25],
  [40, 38, 35, 35],
  [50, 48, 45, 45],
  [55, 53, 50, 50],
  [60, 58, 55, 55],
  [65, 63, 60, 60],
  [70, 68, 65, 65],
  [75, 73, 70, 70],
  [71, 69, 66, 66],
  [66, 64, 61, 61],
  [61, 59, 56, 56],
  [55, 53, 50, 50],
  [50, 48, 45, 45],
  [47, 45, 42, 42],
  [45, 43, 40, 40],
  [40, 38, 35, 35],
  [35, 33, 30, 30],
  [30, 28, 25, 25],
  [20, 18, 15, 15],
  [10, 8, 5, 5],
  [6, 6, 4, 4],
  [4, 4, 4, 4],
  [0, 0, 0, 0],
];

const OR_WFHDC_ORACLE_UNIT_CENTS: Record<TaxYear, readonly number[]> = {
  2022: [183_100, 230_300, 277_500, 324_700, 371_900, 419_100, 466_300],
  2023: [197_200, 248_600, 300_000, 351_400, 402_800, 454_200, 505_600],
  2024: [204_400, 258_200, 312_000, 365_800, 419_600, 473_400, 527_200],
  2025: [211_500, 266_500, 321_500, 376_500, 431_500, 486_500, 541_500],
  2026: [211_500, 266_500, 321_500, 376_500, 431_500, 486_500, 541_500],
};

const OR_WFHDC_ORACLE_ROW_MAX_UNITS: readonly number[] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 20, 21, 22, 23, 24, 25, 26, 28, 30,
];

interface MnOracleLimit {
  startCents: number;
  mfsStartCents: number;
  tenPercentCents?: number;
  mfsTenPercentCents?: number;
  fullReductionAgiCents?: number;
  mfsFullReductionAgiCents?: number;
}

const MN_ORACLE_LIMITS: Record<TaxYear, MnOracleLimit> = {
  2022: { startCents: 20_605_000, mfsStartCents: 10_302_500 },
  2023: {
    startCents: 22_065_000,
    mfsStartCents: 11_032_500,
    tenPercentCents: 30_497_000,
    mfsTenPercentCents: 15_248_500,
    fullReductionAgiCents: 100_000_000,
    mfsFullReductionAgiCents: 50_000_000,
  },
  2024: {
    startCents: 23_250_000,
    mfsStartCents: 11_625_000,
    tenPercentCents: 32_135_000,
    mfsTenPercentCents: 16_067_500,
    fullReductionAgiCents: 105_375_000,
    mfsFullReductionAgiCents: 52_687_500,
  },
  2025: {
    startCents: 23_895_000,
    mfsStartCents: 11_947_500,
    tenPercentCents: 33_030_000,
    mfsTenPercentCents: 16_515_000,
    fullReductionAgiCents: 108_315_000,
    mfsFullReductionAgiCents: 54_157_500,
  },
  2026: {
    startCents: 24_440_000,
    mfsStartCents: 12_220_000,
    tenPercentCents: 33_780_000,
    mfsTenPercentCents: 16_890_000,
    fullReductionAgiCents: 110_775_000,
    mfsFullReductionAgiCents: 55_387_500,
  },
};

function lineAmount(res: ReturnType<typeof calculateReturn>, lineId: string): number {
  return res.state.lines.find((line) => line.line === lineId)?.amountCents ?? 0;
}

function hasWarningCode(res: ReturnType<typeof calculateReturn>, code: string): boolean {
  return res.state.warnings.some((warning) => warning.code === code);
}

function caAmtOracle(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  taxableCents: number;
  deductionCents: number;
  itemized: boolean;
  medicalCents: number;
  federalAgiCents: number;
  propertyTaxesCents: number;
  otherTaxesCents: number;
  reductionCents: number;
  isoBargainElementCents: number;
  regularTaxCents: number;
}): number {
  const {
    taxYear,
    filingStatus,
    mode,
    taxableCents,
    deductionCents,
    itemized,
    medicalCents,
    federalAgiCents,
    propertyTaxesCents,
    otherTaxesCents,
    reductionCents,
    isoBargainElementCents,
    regularTaxCents,
  } = params;
  const band = CA_AMT_ORACLE_BANDS[taxYear][filingStatus];
  const mfsBand = CA_AMT_ORACLE_BANDS[taxYear].mfs;
  const itemizedAdj = itemized
    ? Math.min(medicalCents, bigRational(Math.max(0, federalAgiCents), 1n, 40n, mode)) +
      propertyTaxesCents +
      otherTaxesCents -
      reductionCents
    : deductionCents;
  const amti = Math.max(0, taxableCents + itemizedAdj + isoBargainElementCents);
  const exemption =
    amti >= band.fullPhaseoutCents
      ? 0
      : Math.max(0, band.exemptionCents - bigRational(Math.max(0, amti - band.thresholdCents), 1n, 4n, mode));
  const mfsAddBack =
    filingStatus === "mfs" && amti > mfsBand.fullPhaseoutCents
      ? Math.min(mfsBand.exemptionCents, bigRational(amti - mfsBand.fullPhaseoutCents, 1n, 4n, mode))
      : 0;
  const base = Math.max(0, amti + mfsAddBack - exemption);
  const tmt = bigRational(base, 7n, 100n, mode);
  return Math.max(0, tmt - regularTaxCents);
}

function verifyCaAmtOracle(): number {
  let checks = 0;
  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      for (const mode of MODES) {
        for (const [wagesCents, isoCents] of [
          [18_000_049, 15_000_051],
          [22_000_051, 35_000_049],
        ] as const) {
          const res = calculateReturn({
            taxYear,
            filingStatus,
            state: "CA",
            roundingMode: mode,
            isoBargainElementCents: isoCents,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state: "CA", box17StateWithheldCents: 1_000_000 }],
          });
          const expectedAmt = caAmtOracle({
            taxYear,
            filingStatus,
            mode,
            taxableCents: lineAmount(res, "19"),
            deductionCents: lineAmount(res, "18"),
            itemized: false,
            medicalCents: 0,
            federalAgiCents: res.federal.agiCents,
            propertyTaxesCents: 0,
            otherTaxesCents: 0,
            reductionCents: 0,
            isoBargainElementCents: bigLine(isoCents, mode),
            regularTaxCents: lineAmount(res, "31"),
          });
          assert.equal(lineAmount(res, "61"), expectedAmt, `CA AMT standard ${taxYear}/${filingStatus}/${mode}/${wagesCents}/${isoCents}`);
          checks++;
        }

        const itemizedRes = calculateReturn({
          taxYear,
          filingStatus,
          state: "CA",
          roundingMode: mode,
          isoBargainElementCents: 18_000_051,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 16_000_049, box2FedWithheldCents: 0, state: "CA", box17StateWithheldCents: 1_000_000 }],
          scheduleA: {
            mortgageInterestCents: 1_800_049,
            realEstateTaxesCents: 2_400_051,
            stateAndLocalTaxesCents: 1_200_000,
            otherTaxesCents: 150_049,
            charitableCashCents: 400_000,
            charitableNonCashCents: 0,
            medicalExpensesCents: 1_800_051,
            otherItemizedCents: 0,
          },
        });
        const agi = itemizedRes.federal.agiCents;
        const medLine = Math.max(0, bigLine(1_800_051, mode) - bigRational(Math.max(0, agi), 3n, 40n, mode));
        const expectedItemizedAmt = caAmtOracle({
          taxYear,
          filingStatus,
          mode,
          taxableCents: lineAmount(itemizedRes, "19"),
          deductionCents: lineAmount(itemizedRes, "18"),
          itemized: true,
          medicalCents: medLine,
          federalAgiCents: agi,
          propertyTaxesCents: bigLine(2_400_051, mode),
          otherTaxesCents: bigLine(150_049, mode),
          reductionCents: 0,
          isoBargainElementCents: bigLine(18_000_051, mode),
          regularTaxCents: lineAmount(itemizedRes, "31"),
        });
        assert.equal(lineAmount(itemizedRes, "61"), expectedItemizedAmt, `CA AMT itemized ${taxYear}/${filingStatus}/${mode}`);
        checks++;
      }
    }
  }
  return checks;
}

function verifyWaCapGainsOracle(): number {
  let checks = 0;
  interface WaScenario {
    ltGain: number;
    fedLossCf: number;
    waPost2021Cf?: number;
    exempt: number;
    exemptLossOffset: number;
    otherDed: number;
    confirmed: boolean;
  }
  const scenarios: readonly WaScenario[] = [
    {
      ltGain: 24_000_049,
      fedLossCf: 0,
      exempt: 0,
      exemptLossOffset: 0,
      otherDed: 0,
      confirmed: true,
    },
    {
      ltGain: 75_000_051,
      fedLossCf: 5_000_049,
      waPost2021Cf: 3_000_051,
      exempt: 4_000_049,
      exemptLossOffset: 1_000_051,
      otherDed: 2_000_049,
      confirmed: true,
    },
    {
      ltGain: 165_000_049,
      fedLossCf: 2_000_000,
      waPost2021Cf: 4_000_000,
      exempt: 5_000_000,
      exemptLossOffset: 500_049,
      otherDed: 1_500_051,
      confirmed: true,
    },
    {
      ltGain: 150_000_000,
      fedLossCf: 0,
      exempt: 0,
      exemptLossOffset: 0,
      otherDed: 0,
      confirmed: false,
    },
  ];
  for (const taxYear of TAX_YEARS) {
    const deduction = WA_ORACLE_DEDUCTION_CENTS[taxYear];
    for (const mode of MODES) {
      for (const scenario of scenarios) {
        const res = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "WA",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, state: "WA", box17StateWithheldCents: 0 }],
          capitalLots: [
            {
              id: "lt",
              source: "1099-b",
              broker: "B",
              description: "LT",
              term: "long",
              proceedsCents: scenario.ltGain,
              costBasisCents: 0,
            },
          ],
          priorLongTermLossCarryforwardCents: scenario.fedLossCf,
          ...(scenario.waPost2021Cf !== undefined ? { waPost2021LossCarryforwardCents: scenario.waPost2021Cf } : {}),
          waExemptCapitalGainsCents: scenario.exempt,
          waExemptLossOffsetCents: scenario.exemptLossOffset,
          waOtherDeductionsCents: scenario.otherDed,
          waCapitalGainsConfirmed: scenario.confirmed,
        });

        const fedLossLine = bigLine(scenario.fedLossCf, mode);
        const post2021Cf =
          taxYear === 2022 ? 0 : Math.min(fedLossLine, bigLine(scenario.waPost2021Cf ?? 0, mode));
        const currentLt = scenario.ltGain;
        const netLtFed = bigLine(currentLt, mode) - fedLossLine;
        const grossLt =
          scenario.waPost2021Cf === undefined ? Math.max(netLtFed, currentLt) : netLtFed + fedLossLine - post2021Cf;
        const exemptLine = Math.max(0, bigLine(scenario.exempt, mode));
        const exemptLossLine = Math.max(0, bigLine(scenario.exemptLossOffset, mode));
        const netNonExempt = Math.max(0, grossLt - exemptLine + exemptLossLine);
        const otherDedLine = Math.max(0, bigLine(scenario.otherDed, mode));
        const taxable = Math.max(0, netNonExempt - deduction - otherDedLine);
        const baseTax = bigRational(taxable, 7n, 100n, mode);
        const surtaxBase = taxYear >= 2025 ? Math.max(0, taxable - 100_000_000) : 0;
        const surtax = bigRational(surtaxBase, 29n, 1_000n, mode);
        const totalTax = baseTax + surtax;
        const overThreshold = grossLt + exemptLossLine > deduction;

        assert.equal(hasWarningCode(res, "WA_CAPITAL_GAINS_EXCISE_TAX"), !scenario.confirmed && overThreshold, `WA warning ${taxYear}/${mode}/${scenario.ltGain}/${scenario.confirmed}`);
        if (scenario.confirmed) {
          assert.equal(res.state.formName, "Washington Capital Gains Excise Tax Return");
          assert.equal(lineAmount(res, "wa-gross"), bigLine(grossLt, mode), `WA gross ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(lineAmount(res, "wa-carryforward"), bigLine(post2021Cf, mode), `WA carryforward ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(lineAmount(res, "wa-deduction"), bigLine(deduction, mode), `WA deduction ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(lineAmount(res, "wa-taxable"), bigLine(taxable, mode), `WA taxable ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(lineAmount(res, "wa-base"), bigLine(baseTax, mode), `WA base tax ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(lineAmount(res, "wa-surtax"), bigLine(surtax, mode), `WA surtax ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(res.state.totalTaxCents, bigLine(totalTax, mode), `WA total tax ${taxYear}/${mode}/${scenario.ltGain}`);
        } else {
          assert.equal(res.state.totalTaxCents, 0, `WA unconfirmed total tax ${taxYear}/${mode}/${scenario.ltGain}`);
          assert.equal(res.state.formName, null);
        }
        checks++;
      }
    }
  }
  return checks;
}

function orWfhdcOracle(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  agiCents: number;
  childAges: readonly number[];
  careExpensesCents: number;
  nontaxableBenefitsCents: number;
  primaryEarnedCents: number;
  spouseEarnedCents: number;
}): number {
  const { taxYear, filingStatus, mode, agiCents, childAges, careExpensesCents, nontaxableBenefitsCents, primaryEarnedCents, spouseEarnedCents } = params;
  if (filingStatus === "mfs") return 0;
  const qual = childAges.filter((age) => age >= 0 && age < 13);
  if (qual.length === 0) return 0;
  const householdSize = 1 + (filingStatus === "mfj" ? 1 : 0) + childAges.length;
  if (householdSize < 2) return 0;
  const unitCents = OR_WFHDC_ORACLE_UNIT_CENTS[taxYear][Math.min(householdSize, 8) - 2] ?? 0;
  const rowIndex = OR_WFHDC_ORACLE_ROW_MAX_UNITS.findIndex((maxUnits) => agiCents <= unitCents * maxUnits);
  if (rowIndex < 0) return 0;
  const youngest = Math.min(...qual);
  const colIndex = youngest < 3 ? 0 : youngest < 6 ? 1 : 2;
  const pct = OR_WFHDC_ORACLE_PERCENT[rowIndex]?.[colIndex] ?? 0;
  if (pct <= 0) return 0;
  const earnedLimit = filingStatus === "mfj" ? Math.max(0, Math.min(primaryEarnedCents, spouseEarnedCents)) : Math.max(0, primaryEarnedCents);
  if (earnedLimit <= 0) return 0;
  const cap = qual.length >= 2 ? 2_400_000 : 1_200_000;
  const base = Math.max(0, Math.min(careExpensesCents, cap, earnedLimit) - nontaxableBenefitsCents);
  return bigRational(base, BigInt(pct), 100n, mode);
}

function verifyOrWfhdcOracle(): number {
  let checks = 0;
  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      for (const scenario of [
        { status: "hoh" as const, primaryWages: 2_400_049, spouseWages: 0, ages: [2], care: 1_400_049, box10: 150_051, box1Included: 50_000, employerBenefits: 0 },
        { status: "mfj" as const, primaryWages: 4_500_051, spouseWages: 1_100_049, ages: [4, 8], care: 2_600_051, box10: 0, box1Included: 0, employerBenefits: 0 },
        { status: "hoh" as const, primaryWages: 6_500_049, spouseWages: 0, ages: [7], care: 900_049, box10: 0, box1Included: 0, employerBenefits: 0 },
        { status: "mfs" as const, primaryWages: 2_400_049, spouseWages: 0, ages: [2], care: 800_000, box10: 0, box1Included: 0, employerBenefits: 0 },
      ]) {
        const w2s: TaxReturnInputDraft["w2s"] =
          scenario.status === "mfj"
            ? [
                {
                  id: "w1",
                  owner: "primary",
                  employer: "E1",
                  box1WagesCents: scenario.primaryWages,
                  box2FedWithheldCents: 0,
                  state: "OR",
                  box17StateWithheldCents: 0,
                  box10DependentCareBenefitsCents: scenario.box10,
                  dependentCareBenefitsIncludedInBox1Cents: scenario.box1Included,
                },
                { id: "w2", owner: "spouse", employer: "E2", box1WagesCents: scenario.spouseWages, box2FedWithheldCents: 0, state: "OR", box17StateWithheldCents: 0 },
              ]
            : [
                {
                  id: "w1",
                  owner: "primary",
                  employer: "E1",
                  box1WagesCents: scenario.primaryWages,
                  box2FedWithheldCents: 0,
                  state: "OR",
                  box17StateWithheldCents: 0,
                  box10DependentCareBenefitsCents: scenario.box10,
                  dependentCareBenefitsIncludedInBox1Cents: scenario.box1Included,
                },
              ];
        const nontaxableBenefitsCents = scenario.employerBenefits + Math.max(0, scenario.box10 - scenario.box1Included);
        const res = calculateReturn({
          taxYear,
          filingStatus: scenario.status,
          state: "OR",
          roundingMode: mode,
          w2s,
          dependentCareExpensesCents: scenario.care,
          employerDependentCareBenefitsCents: scenario.employerBenefits,
          dependentCareQualifyingPersons: scenario.ages.length,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            dependents: scenario.ages.map((age) => ({
              age,
              qualifyingChildUnder17: true,
              tin: "work_ssn" as const,
              meetsCitizenshipRequirement: true,
            })),
          },
        });
        const expected = orWfhdcOracle({
          taxYear,
          filingStatus: scenario.status,
          mode,
          agiCents: res.federal.agiCents,
          childAges: scenario.ages,
          careExpensesCents: scenario.care,
          nontaxableBenefitsCents,
          primaryEarnedCents: scenario.primaryWages,
          spouseEarnedCents: scenario.spouseWages,
        });
        assert.equal(lineAmount(res, "36"), expected, `OR WFHDC ${taxYear}/${scenario.status}/${mode}/${scenario.primaryWages}`);
        const maxUnitCents = (OR_WFHDC_ORACLE_UNIT_CENTS[taxYear][Math.min(1 + (scenario.status === "mfj" ? 1 : 0) + scenario.ages.length, 8) - 2] ?? 0) * 30;
        const nearMax = Math.floor((maxUnitCents * 105) / 100);
        const expected2026Warning = taxYear === 2026 && scenario.status !== "mfs" && (expected > 0 || res.federal.agiCents <= nearMax);
        assert.equal(hasWarningCode(res, "OR_WFHDC_2026_ESTIMATE"), expected2026Warning, `OR WFHDC 2026 warning ${taxYear}/${scenario.status}/${mode}`);
        checks++;
      }
    }
  }
  return checks;
}

function mnItemizedOracle(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  agiCents: number;
  medical: number;
  realEstateTax: number;
  personalPropertyTax: number;
  otherTaxes: number;
  mortgage: number;
  investInt: number;
  charityCash: number;
  charityNonCash: number;
  disaster: number;
  gamblingLosses: number;
  gamblingWinnings: number;
}): number {
  const { taxYear, filingStatus, mode } = params;
  const agi = Math.max(0, bigLine(params.agiCents, mode));
  const med = Math.max(0, bigLine(params.medical, mode) - bigRational(agi, 10n, 100n, mode));
  const propCap = filingStatus === "mfs" ? 500_000 : 1_000_000;
  const propTax = Math.min(propCap, bigLine(params.realEstateTax, mode) + bigLine(params.personalPropertyTax, mode));
  const taxes = propTax + bigLine(params.otherTaxes, mode);
  const mort = bigLine(params.mortgage, mode);
  const inv = bigLine(params.investInt, mode);
  const rawCash = bigLine(params.charityCash, mode);
  const rawNonCash = bigLine(params.charityNonCash, mode);
  const charityFloor = taxYear >= 2026 ? bigRational(agi, 1n, 100n, mode) : 0;
  const nonCashAfterFloor = Math.max(0, rawNonCash - charityFloor);
  const cashAfterFloor = Math.max(0, rawCash - Math.max(0, charityFloor - rawNonCash));
  const cashDed = Math.min(cashAfterFloor, bigRational(agi, 3n, 5n, mode));
  const nonCashDed = Math.min(nonCashAfterFloor, bigRational(agi, 3n, 10n, mode), Math.max(0, bigRational(agi, 1n, 2n, mode) - cashDed));
  const charity = cashDed + nonCashDed;
  const casualty = bigLine(params.disaster, mode);
  const gambling = Math.min(bigLine(params.gamblingLosses, mode), bigLine(params.gamblingWinnings, mode));
  const total = med + taxes + mort + inv + charity + casualty + gambling;
  const exempt = med + inv + casualty;
  const subject = Math.max(0, total - exempt);

  const limit = MN_ORACLE_LIMITS[taxYear];
  const mfs = filingStatus === "mfs";
  const start = mfs ? limit.mfsStartCents : limit.startCents;
  const maxRed = bigRational(subject, 80n, 100n, "cents");
  let reduction = 0;
  if (agi > start) {
    const fullReductionAgi = mfs ? limit.mfsFullReductionAgiCents : limit.fullReductionAgiCents;
    if (fullReductionAgi !== undefined && agi > fullReductionAgi) {
      reduction = maxRed;
    } else {
      const tenStart = mfs ? limit.mfsTenPercentCents : limit.tenPercentCents;
      const base3 = Math.min(agi, tenStart ?? agi) - start;
      const base10 = tenStart === undefined ? 0 : Math.max(0, agi - tenStart);
      reduction = Math.min(maxRed, bigRational(base3, 3n, 100n, "cents") + bigRational(base10, 10n, 100n, "cents"));
    }
  }
  return bigLine(Math.max(0, total - reduction), mode);
}

function verifyMnItemizedOracle(): number {
  let checks = 0;
  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      for (const mode of MODES) {
        const wageLevels =
          filingStatus === "mfs"
            ? [8_000_049, 14_000_051, 20_000_049, 60_000_051]
            : [15_000_049, 28_000_051, 45_000_049, 115_000_051];
        for (const wagesCents of wageLevels) {
          const scheduleA = {
            mortgageInterestCents: 2_800_049,
            realEstateTaxesCents: 900_051,
            personalPropertyTaxesCents: 300_049,
            stateAndLocalTaxesCents: 1_500_000,
            otherTaxesCents: 120_049,
            charitableCashCents: 1_200_051,
            charitableNonCashCents: 300_049,
            medicalExpensesCents: 3_500_051,
            otherItemizedCents: 0,
            gamblingLossesCents: 400_049,
          };
          const res = calculateReturn({
            taxYear,
            filingStatus,
            state: "MN",
            roundingMode: mode,
            gamblingWinningsCents: 250_051,
            qualifiedDisasterLossCents: 500_049,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state: "MN", box17StateWithheldCents: 0 }],
            scheduleA,
          });
          const expected = mnItemizedOracle({
            taxYear,
            filingStatus,
            mode,
            agiCents: res.federal.agiCents,
            medical: scheduleA.medicalExpensesCents,
            realEstateTax: scheduleA.realEstateTaxesCents,
            personalPropertyTax: scheduleA.personalPropertyTaxesCents,
            otherTaxes: scheduleA.otherTaxesCents,
            mortgage: scheduleA.mortgageInterestCents,
            investInt: 0,
            charityCash: scheduleA.charitableCashCents,
            charityNonCash: scheduleA.charitableNonCashCents,
            disaster: 500_049,
            gamblingLosses: scheduleA.gamblingLossesCents,
            gamblingWinnings: 250_051,
          });
          const dedLine = res.state.lines.find((line) => line.line === "4");
          assert.ok(dedLine, `Expected MN line 4 for ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          const m1mCharity = res.state.lines.find((line) => line.line === "3b")?.amountCents ?? 0;
          if (dedLine.label.includes("M1SA")) {
            assert.equal(dedLine.amountCents, expected, `MN M1SA itemized ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          } else {
            assert.ok(
              dedLine.amountCents + m1mCharity >= expected,
              `MN standard + M1M charity >= itemized ${taxYear}/${filingStatus}/${mode}/${wagesCents}`,
            );
          }
          checks++;
        }
      }
    }
  }
  return checks;
}

function verifyVaStaOracle(): number {
  let checks = 0;
  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const singleEarner = calculateReturn({
        taxYear,
        filingStatus: "mfj",
        state: "VA",
        roundingMode: mode,
        w2s: [{ id: "w1", owner: "primary", employer: "E1", box1WagesCents: 8_000_049, box2FedWithheldCents: 0, state: "VA", box17StateWithheldCents: 0 }],
      });
      assert.equal(lineAmount(singleEarner, "17"), 0, `VA STA single earner ${taxYear}/${mode}`);
      checks++;

      for (const [primaryWages, spouseWages, jointInt] of [
        [2_500_049, 1_100_051, 200_049],
        [4_200_051, 1_500_049, 100_051],
        [6_500_049, 3_200_051, 300_049],
      ] as const) {
        const res = calculateReturn({
          taxYear,
          filingStatus: "mfj",
          state: "VA",
          roundingMode: mode,
          w2s: [
            { id: "w1", owner: "primary", employer: "E1", box1WagesCents: primaryWages, box2FedWithheldCents: 0, state: "VA", box17StateWithheldCents: 0 },
            { id: "w2", owner: "spouse", employer: "E2", box1WagesCents: spouseWages, box2FedWithheldCents: 0, state: "VA", box17StateWithheldCents: 0 },
          ],
          form1099Ints: [{ id: "i1", owner: "joint", payer: "Bank", box1InterestCents: jointInt, box3UsTreasuryInterestCents: 0 }],
        });
        const vagi = lineAmount(res, "9");
        const taxable = lineAmount(res, "15");
        const jointTax = lineAmount(res, "16");
        const jointLine = bigLine(jointInt, mode);
        const primaryJointShare = bigRational(jointLine, 1n, 2n, mode);
        const spouseJointShare = jointLine - primaryJointShare;
        const primaryPre = bigLine(primaryWages, mode) + primaryJointShare;
        const spousePre = bigLine(spouseWages, mode) + spouseJointShare;
        const residual = vagi - primaryPre - spousePre;
        const primaryVagi = primaryPre + bigRational(residual, 1n, 2n, mode);
        const spouseVagi = vagi - primaryVagi;
        const primaryLine3 = primaryVagi - 93_000;
        const spouseLine3 = spouseVagi - 93_000;
        let expectedSta = 0;
        if (taxable > 300_000 && jointTax > 0 && primaryLine3 > 0 && spouseLine3 > 0) {
          const smaller = Math.min(primaryLine3, spouseLine3);
          if (smaller > 1_700_000 && taxable > 3_400_000) {
            expectedSta = 25_900;
          } else {
            const half = bigRational(taxable, 1n, 2n, mode);
            const line7 = Math.min(smaller, half);
            const line8 = Math.max(0, taxable - line7);
            const combined =
              bigLine(vaPublishedTaxCents(taxYear, "mfj", line7), mode) +
              bigLine(vaPublishedTaxCents(taxYear, "mfj", line8), mode);
            expectedSta = Math.min(25_900, Math.max(0, jointTax - combined));
          }
        }
        assert.equal(lineAmount(res, "17"), expectedSta, `VA STA ${taxYear}/${mode}/${primaryWages}/${spouseWages}`);
        checks++;
      }
    }
  }
  return checks;
}

function verifyWiRetirementOracle(): number {
  let checks = 0;
  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const lowIncomeBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "WI",
        roundingMode: mode,
        primaryAge: 66,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 600_049, box2FedWithheldCents: 0, state: "WI", box17StateWithheldCents: 0 }],
        form1099Rs: [{ id: "r1", owner: "primary", payer: "Plan", box1GrossDistributionCents: 700_051, box2aTaxableAmountCents: 700_051, box7DistributionCode: "7" }],
      };
      const pyLow = calculateReturn({
        ...lowIncomeBase,
        partYearStates: [{ state: "WI", residency: "part_year", stateSourceIncomeCents: 800_049 }],
      });
      const nrLow = calculateReturn({
        ...lowIncomeBase,
        partYearStates: [{ state: "WI", residency: "nonresident", stateSourceIncomeCents: 800_049 }],
      });
      const pyLowRow = pyLow.stateReturns?.[0];
      const nrLowRow = nrLow.stateReturns?.[0];
      assert.ok(pyLowRow && nrLowRow, `Expected WI 1NPR rows ${taxYear}/${mode}`);
      const pyRetSub = pyLowRow.lines.find((line) => line.line === "RetSub")?.amountCents ?? 0;
      const nrRetSub = nrLowRow.lines.find((line) => line.line === "RetSub")?.amountCents ?? 0;
      assert.equal(pyRetSub, 500_000, `WI 1NPR line 51 PY retirement subtraction ${taxYear}/${mode}`);
      assert.equal(nrRetSub, 0, `WI 1NPR NR retirement subtraction suppressed ${taxYear}/${mode}`);
      assert.equal(pyLowRow.warnings.some((w) => w.code === "WI_1NPR_SUBTRACTION_SOURCING_REVIEW"), true, `WI 1NPR sourcing review warning ${taxYear}/${mode}`);
      const expectedPyRatioTaxable = bigRational(
        pyLowRow.lines.find((line) => line.line === "Base")?.amountCents ?? 0,
        BigInt(800_049 - 500_000),
        BigInt(pyLow.federal.agiCents),
        mode,
      );
      assert.equal(pyLowRow.taxableIncomeCents, expectedPyRatioTaxable, `WI 1NPR line 51 recomputed ratio taxable ${taxYear}/${mode}`);
      checks += 2;

      if (taxYear >= 2025) {
        const act15Base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "mfj",
          state: "WI",
          roundingMode: mode,
          primaryAge: 68,
          spouseAge: 67,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 4_000_049, box2FedWithheldCents: 0, state: "WI", box17StateWithheldCents: 0 }],
          form1099Rs: [
            { id: "r1", owner: "primary", payer: "Plan1", box1GrossDistributionCents: 3_000_051, box2aTaxableAmountCents: 3_000_051, box7DistributionCode: "7" },
            { id: "r2", owner: "spouse", payer: "Plan2", box1GrossDistributionCents: 2_600_049, box2aTaxableAmountCents: 2_600_049, box7DistributionCode: "7" },
          ],
        };
        const wiSource = 5_400_049;
        const pyAct15 = calculateReturn({
          ...act15Base,
          partYearStates: [{ state: "WI", residency: "part_year", stateSourceIncomeCents: wiSource }],
        });
        const pyAct15Row = pyAct15.stateReturns?.[0];
        assert.ok(pyAct15Row, `Expected WI Act 15 row ${taxYear}/${mode}`);
        const fedAgi = pyAct15.federal.agiCents;
        const expectedProratedMax = bigRational(4_800_000, BigInt(Math.min(wiSource, fedAgi)), BigInt(fedAgi), mode);
        const qualified = bigLine(3_000_051, mode) + bigLine(2_600_049, mode);
        const expectedSub = Math.min(expectedProratedMax, qualified, wiSource);
        assert.equal(pyAct15Row.lines.find((line) => line.line === "RetSub")?.amountCents ?? 0, expectedSub, `WI Act 15 line 50 prorated subtraction ${taxYear}/${mode}`);
        const grossBase = pyAct15Row.lines.find((line) => line.line === "Gross")?.amountCents ?? 0;
        const expectedApportioned = bigLine(bigRational(grossBase, BigInt(wiSource - expectedSub), BigInt(fedAgi), mode), mode);
        assert.equal(pyAct15Row.lines.find((line) => line.line === "Apportioned")?.amountCents ?? 0, expectedApportioned, `WI Act 15 apportioned gross tax ${taxYear}/${mode}`);
        checks++;
      }

      const creditWarnRes = calculateReturn({
        taxYear,
        filingStatus: "hoh",
        state: "WI",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_500_049, box2FedWithheldCents: 0, state: "WI", box17StateWithheldCents: 0 }],
        dependentCareExpensesCents: 300_000,
        dependentCareQualifyingPersons: 1,
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [{ age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
        },
        partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: 0.5 }],
      });
      const creditRow = creditWarnRes.stateReturns?.[0];
      assert.ok(creditRow, `Expected WI credit warning row ${taxYear}/${mode}`);
      assert.equal(creditRow.warnings.some((w) => w.code === "WI_CDCC_FULL_YEAR_ONLY"), true, `WI CDCC full-year warning ${taxYear}/${mode}`);
      assert.equal(creditRow.warnings.some((w) => w.code === "WI_EITC_FULL_YEAR_ONLY"), true, `WI EITC full-year warning ${taxYear}/${mode}`);
      checks++;
    }
  }
  return checks;
}

export function verifySpecializedCalculatorsOracles(): number {
  return (
    verifyCaAmtOracle() +
    verifyWaCapGainsOracle() +
    verifyOrWfhdcOracle() +
    verifyMnItemizedOracle() +
    verifyVaStaOracle() +
    verifyWiRetirementOracle()
  );
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifySpecializedCalculatorsOracles();
  console.log(`Checked ${checks} specialized state calculator oracle cases`);
  console.log("RESULT ok");
}
