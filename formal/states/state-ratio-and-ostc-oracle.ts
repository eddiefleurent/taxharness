import assert from "node:assert/strict";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  TAX_YEARS,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import {
  bigBrackets,
  bigLine,
  bigRational,
  bigRoundRatio,
  isOracleJointSpouse,
  ORACLE_FILING_STATUSES,
  oracleFilingInput,
  oracleSchemaFilingStatus,
  recordFormalCellPass,
  type FormalCellExecutionRecord,
} from "./state-oracle-math.js";

export type RatioOracleState = "CT" | "ME";

export const RATIO_ORACLE_STATES: readonly RatioOracleState[] = ["CT", "ME"];

type StepSpec = readonly [startDollars: number, widthDollars: number, stepDollars: number, maxDollars: number];

const CT_TOPS: Record<FilingStatus, readonly number[]> = {
  single: [1_000_000, 5_000_000, 10_000_000, 20_000_000, 25_000_000, 50_000_000],
  mfs: [1_000_000, 5_000_000, 10_000_000, 20_000_000, 25_000_000, 50_000_000],
  hoh: [1_600_000, 8_000_000, 16_000_000, 32_000_000, 40_000_000, 80_000_000],
  mfj: [2_000_000, 10_000_000, 20_000_000, 40_000_000, 50_000_000, 100_000_000],
};
const CT_RATES_EARLY = [30_000, 50_000, 55_000, 60_000, 65_000, 69_000, 69_900];
const CT_RATES_LATE = [20_000, 45_000, 55_000, 60_000, 65_000, 69_000, 69_900];
const CT_EXEMPTION: Record<FilingStatus, readonly [number, number]> = {
  single: [1_500_000, 3_000_000],
  mfj: [2_400_000, 4_800_000],
  hoh: [1_900_000, 3_800_000],
  mfs: [1_200_000, 2_400_000],
};
const CT_ADD_EARLY: Record<FilingStatus, StepSpec> = {
  single: [56_500, 5_000, 20, 200],
  mfj: [100_500, 5_000, 40, 400],
  mfs: [50_250, 2_500, 20, 200],
  hoh: [78_500, 4_000, 32, 320],
};
const CT_ADD_LATE: Record<FilingStatus, StepSpec> = {
  single: [56_500, 5_000, 25, 250],
  mfj: [100_500, 5_000, 50, 500],
  mfs: [50_250, 2_500, 25, 250],
  hoh: [78_500, 4_000, 40, 400],
};
const CT_RECAPTURE_BASE: Record<FilingStatus, readonly StepSpec[]> = {
  single: [[200_000, 5_000, 90, 2_700], [500_000, 5_000, 50, 450]],
  mfs: [[200_000, 5_000, 90, 2_700], [500_000, 5_000, 50, 450]],
  mfj: [[400_000, 10_000, 180, 5_400], [1_000_000, 10_000, 100, 900]],
  hoh: [[320_000, 8_000, 140, 4_200], [800_000, 8_000, 80, 720]],
};
const CT_RECAPTURE_RATE_CUT: Record<FilingStatus, StepSpec> = {
  single: [105_000, 5_000, 25, 250],
  mfs: [105_000, 5_000, 25, 250],
  mfj: [210_000, 10_000, 50, 500],
  hoh: [168_000, 8_000, 40, 400],
};

function bigCeilDiv(num: number, den: number): number {
  if (num <= 0) return 0;
  return Number((BigInt(num) + BigInt(den) - 1n) / BigInt(den));
}

function bigStepped(amountCents: number, spec: StepSpec): number {
  const start = spec[0] * 100;
  const width = spec[1] * 100;
  const step = spec[2] * 100;
  const max = spec[3] * 100;
  if (amountCents <= start) return 0;
  return Math.min(max, bigCeilDiv(amountCents - start, width) * step);
}

const CT_CREDIT_FLAT: Record<FilingStatus, readonly number[]> = {
  single: [
    18_800, 75, 19_300, 70, 19_800, 65, 20_300, 60, 20_800, 55, 21_300, 50, 21_800, 45, 22_300, 40, 25_000, 35, 25_500, 30, 26_000, 25,
    26_500, 20, 31_300, 15, 31_800, 14, 32_300, 13, 32_800, 12, 33_300, 11, 60_000, 10, 60_500, 9, 61_000, 8, 61_500, 7, 62_000, 6, 62_500,
    5, 63_000, 4, 63_500, 3, 64_000, 2, 64_500, 1,
  ],
  mfj: [
    30_000, 75, 30_500, 70, 31_000, 65, 31_500, 60, 32_000, 55, 32_500, 50, 33_000, 45, 33_500, 40, 40_000, 35, 40_500, 30, 41_000, 25,
    41_500, 20, 50_000, 15, 50_500, 14, 51_000, 13, 51_500, 12, 52_000, 11, 96_000, 10, 96_500, 9, 97_000, 8, 97_500, 7, 98_000, 6, 98_500,
    5, 99_000, 4, 99_500, 3, 100_000, 2, 100_500, 1,
  ],
  mfs: [
    15_000, 75, 15_500, 70, 16_000, 65, 16_500, 60, 17_000, 55, 17_500, 50, 18_000, 45, 18_500, 40, 20_000, 35, 20_500, 30, 21_000, 25,
    21_500, 20, 25_000, 15, 25_500, 14, 26_000, 13, 26_500, 12, 27_000, 11, 48_000, 10, 48_500, 9, 49_000, 8, 49_500, 7, 50_000, 6, 50_500,
    5, 51_000, 4, 51_500, 3, 52_000, 2, 52_500, 1,
  ],
  hoh: [
    24_000, 75, 24_500, 70, 25_000, 65, 25_500, 60, 26_000, 55, 26_500, 50, 27_000, 45, 27_500, 40, 34_000, 35, 34_500, 30, 35_000, 25,
    35_500, 20, 44_000, 15, 44_500, 14, 45_000, 13, 45_500, 12, 46_000, 11, 74_000, 10, 74_500, 9, 75_000, 8, 75_500, 7, 76_000, 6, 76_500,
    5, 77_000, 4, 77_500, 3, 78_000, 2, 78_500, 1,
  ],
};

function ctPersonalCreditPct(agiCents: number, filingStatus: FilingStatus): number {
  const flat = CT_CREDIT_FLAT[filingStatus];
  for (let i = 0; i < flat.length; i += 2) {
    const upperDollars = flat[i] ?? 0;
    const pct = flat[i + 1] ?? 0;
    if (agiCents <= upperDollars * 100) return pct;
  }
  return 0;
}

export function oracleCtBaseline(
  agiCents: number,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  mode: RoundingMode,
): { taxable: number; totalTax: number } {
  const [maxEx, exStart] = CT_EXEMPTION[filingStatus];
  const exDrop = agiCents <= exStart ? 0 : bigCeilDiv(agiCents - exStart, 100_000) * 100_000;
  const ex = Math.max(0, maxEx - exDrop);
  const taxable = Math.max(0, agiCents - ex);
  const inTable = taxable < 10_200_000;
  const tableIncome = inTable && taxable > 0 ? Math.floor(taxable / 5_000) * 5_000 + 2_500 : taxable;
  const initial = bigBrackets(
    tableIncome,
    CT_TOPS[filingStatus],
    taxYear >= 2024 ? CT_RATES_LATE : CT_RATES_EARLY,
    inTable ? "wholeDollar" : mode,
  );
  const addBack = bigStepped(agiCents, (taxYear >= 2024 ? CT_ADD_LATE : CT_ADD_EARLY)[filingStatus]);
  const recSpecs = taxYear >= 2024
    ? [CT_RECAPTURE_RATE_CUT[filingStatus], ...CT_RECAPTURE_BASE[filingStatus]]
    : CT_RECAPTURE_BASE[filingStatus];
  const recapture = recSpecs.reduce((sum, spec) => sum + bigStepped(agiCents, spec), 0);
  const beforeCredit = initial + addBack + recapture;
  const pct = ctPersonalCreditPct(agiCents, filingStatus);
  const credit = pct > 0 ? bigRational(beforeCredit, BigInt(pct), 100n, mode) : 0;
  return { taxable, totalTax: beforeCredit - credit };
}

function oracleCtForAgi(
  agiCents: number,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  mode: RoundingMode,
): { taxable: number; totalTax: number } {
  return oracleCtBaseline(agiCents, taxYear, filingStatus, mode);
}

function requireStateReturn(result: ReturnType<typeof calculateReturn>, code?: string) {
  const rows = result.stateReturns;
  if (rows === undefined) throw new Error("Expected stateReturns to be present");
  const row = code === undefined ? rows[0] : rows.find((r) => r.code === code);
  if (row === undefined) throw new Error(`Missing stateReturn${code === undefined ? "[0]" : ` for ${code}`}`);
  return row;
}

function requireOstcItem(row: ReturnType<typeof requireStateReturn>, otherState: string) {
  const item = row.otherStateTaxCredits.find((c) => c.otherState === otherState);
  if (item === undefined) throw new Error(`Missing OSTC item for ${otherState} on ${row.code}`);
  return item;
}

function verifyConnecticutSourceExceedsWorldwide(
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  const ctTiers = [
    { wages: 4_200_049, treasury: 100_051 },
    { wages: 11_000_000, treasury: 500_000 },
    { wages: 26_500_051, treasury: 200_051 },
  ];
  for (const taxYear of TAX_YEARS) {
    for (const oracleStatus of ORACLE_FILING_STATUSES) {
      const filingStatus = oracleSchemaFilingStatus(oracleStatus);
      for (const mode of modes) {
        for (const tier of ctTiers) {
          const base: TaxReturnInputDraft = {
            taxYear,
            ...oracleFilingInput(oracleStatus),
            state: "CT",
            roundingMode: mode,
            w2s: [{ id: "w", owner: "primary", employer: "Co", state: "CT", box1WagesCents: tier.wages, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
            form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: tier.treasury }],
          };
          const fedAgi = bigLine(tier.wages, mode) + bigLine(tier.treasury, mode);
          const ctWorldAgi = fedAgi - bigLine(tier.treasury, mode);
          const expectedWorld = oracleCtForAgi(ctWorldAgi, taxYear, filingStatus, mode);
          const excessSource = ctWorldAgi + 12_000_000;
          const expectedExcess = oracleCtForAgi(excessSource, taxYear, filingStatus, mode);

          for (const residency of ["part_year", "nonresident"] as const) {
            let cellChecks = 0;
            for (const [ratioVal, rNum, rDen] of [[0, 0n, 1n], [0.3487, 3487n, 10_000n], [1, 1n, 1n]] as const) {
              const ratioRow = requireStateReturn(calculateReturn({
                ...base,
                partYearStates: [{ state: "CT", residency, apportionmentRatio: ratioVal }],
              }));
              assert.equal(ratioRow.formName, "Form CT-1040NR/PY");
              assert.equal(ratioRow.taxableIncomeCents, bigRational(expectedWorld.taxable, rNum, rDen, mode), `CT ratio taxable ${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
              assert.equal(ratioRow.totalTaxCents, bigRational(expectedWorld.totalTax, rNum, rDen, mode), `CT ratio tax ${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
              checks++;
              cellChecks++;
            }

            const excessRow = requireStateReturn(calculateReturn({
              ...base,
              partYearStates: [{ state: "CT", residency, stateSourceIncomeCents: excessSource }],
            }));
            assert.equal(excessRow.formName, "Form CT-1040NR/PY");
            assert.equal(excessRow.apportionmentRatio, 1, `CT excess ratio ${taxYear}/${oracleStatus}/${residency}/${mode}`);
            assert.equal(excessRow.taxableIncomeCents, expectedExcess.taxable, `CT excess taxable ${taxYear}/${oracleStatus}/${residency}/${mode}`);
            assert.equal(excessRow.totalTaxCents, expectedExcess.totalTax, `CT excess tax ${taxYear}/${oracleStatus}/${residency}/${mode}`);
            assert.ok(excessRow.totalTaxCents > expectedWorld.totalTax, `CT excess tax > world ${taxYear}/${oracleStatus}/${residency}`);
            assert.ok(excessRow.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW"));

            const partialSource = Math.floor((ctWorldAgi * 4123) / 10_000);
            const partialRow = requireStateReturn(calculateReturn({
              ...base,
              partYearStates: [{ state: "CT", residency, stateSourceIncomeCents: partialSource }],
            }));
            const expectedPartialTax = bigRational(expectedWorld.totalTax, BigInt(partialSource), BigInt(ctWorldAgi), mode);
            assert.equal(partialRow.totalTaxCents, expectedPartialTax, `CT partial tax ${taxYear}/${oracleStatus}/${residency}/${mode}`);
            assert.ok(!partialRow.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW"));
            checks += 2;
            cellChecks += 2;
            recordFormalCellPass(cellCollector, "CT", oracleStatus, residency, "formal/states/state-ratio-and-ostc-oracle.ts", cellChecks);
          }
        }
      }
    }
  }
  return checks;
}

const ME_RATES = [58_000, 67_500, 71_500];
const ME_TOPS: Record<TaxYear, Record<FilingStatus, readonly [number, number]>> = {
  2022: { single: [2_300_000, 5_445_000], mfs: [2_300_000, 5_445_000], hoh: [3_450_000, 8_170_000], mfj: [4_600_000, 10_890_000] },
  2023: { single: [2_450_000, 5_805_000], mfs: [2_450_000, 5_805_000], hoh: [3_675_000, 8_710_000], mfj: [4_905_000, 11_610_000] },
  2024: { single: [2_605_000, 6_160_000], mfs: [2_605_000, 6_160_000], hoh: [3_905_000, 9_245_000], mfj: [5_210_000, 12_325_000] },
  2025: { single: [2_680_000, 6_345_000], mfs: [2_680_000, 6_345_000], hoh: [4_020_000, 9_515_000], mfj: [5_360_000, 12_690_000] },
  2026: { single: [2_740_000, 6_485_000], mfs: [2_740_000, 6_485_000], hoh: [4_110_000, 9_730_000], mfj: [5_485_000, 12_975_000] },
};
const ME_STD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfs: 1_295_000, hoh: 1_940_000, mfj: 2_590_000 },
  2023: { single: 1_385_000, mfs: 1_385_000, hoh: 2_080_000, mfj: 2_770_000 },
  2024: { single: 1_460_000, mfs: 1_460_000, hoh: 2_190_000, mfj: 2_920_000 },
  2025: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
  2026: { single: 1_570_000, mfs: 1_570_000, hoh: 2_355_000, mfj: 3_140_000 },
};
const ME_EX: Record<TaxYear, number> = { 2022: 445_000, 2023: 470_000, 2024: 500_000, 2025: 515_000, 2026: 530_000 };
const ME_DEP_BASE: Record<TaxYear, number> = { 2022: 30_000, 2023: 30_000, 2024: 30_000, 2025: 30_500, 2026: 31_500 };

const ME_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 8_585_000, mfs: 8_585_000, hoh: 12_875_000, mfj: 17_170_000 },
  2023: { single: 9_150_000, mfs: 9_150_000, hoh: 13_730_000, mfj: 18_305_000 },
  2024: { single: 9_715_000, mfs: 9_715_000, hoh: 14_575_000, mfj: 19_430_000 },
  2025: { single: 10_000_000, mfs: 10_000_000, hoh: 15_000_000, mfj: 20_005_000 },
  2026: { single: 10_225_000, mfs: 10_225_000, hoh: 15_340_000, mfj: 20_455_000 },
};
const ME_PHASE_WIDTH: Record<FilingStatus, number> = { single: 7_500_000, mfs: 7_500_000, hoh: 11_250_000, mfj: 15_000_000 };
const ME_EX_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 28_620_000, hoh: 31_480_000, mfj: 34_340_000, mfs: 17_170_000 },
  2023: { single: 30_515_000, hoh: 33_565_000, mfj: 36_610_000, mfs: 18_305_000 },
  2024: { single: 32_390_000, hoh: 35_630_000, mfj: 38_865_000, mfs: 19_432_500 },
  2025: { single: 33_345_000, hoh: 36_675_000, mfj: 40_010_000, mfs: 20_005_000 },
  2026: { single: 34_100_000, hoh: 37_505_000, mfj: 40_915_000, mfs: 20_457_500 },
};
const ME_EX_PHASE_WIDTH: Record<FilingStatus, number> = { single: 12_500_000, hoh: 12_500_000, mfj: 12_500_000, mfs: 6_250_000 };
const ME_SURCHARGE_TOP: Record<FilingStatus, number> = { single: 100_000_000, mfs: 75_000_000, mfj: 150_000_000, hoh: 150_000_000 };
const ME_STFC_BASE: Record<TaxYear, readonly [number, number, number, number]> = {
  2022: [12_500, 17_500, 21_000, 24_000],
  2023: [13_500, 19_000, 22_500, 25_500],
  2024: [15_000, 21_000, 24_000, 27_000],
  2025: [15_500, 21_500, 25_000, 28_000],
  2026: [17_000, 22_500, 26_000, 29_000],
};
const ME_STFC_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 2_185_000, hoh: 3_275_000, mfj: 4_370_000, mfs: 0 },
  2023: { single: 2_330_000, hoh: 3_495_000, mfj: 4_660_000, mfs: 0 },
  2024: { single: 2_475_000, hoh: 3_710_000, mfj: 4_950_000, mfs: 0 },
  2025: { single: 2_545_000, hoh: 3_820_000, mfj: 5_095_000, mfs: 0 },
  2026: { single: 2_615_000, hoh: 3_925_000, mfj: 5_230_000, mfs: 0 },
};

export function oracleMeBaseline(params: {
  agiCents: number;
  fedAgiCents?: number;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse?: boolean;
  mode: RoundingMode;
  youngChildCount: number;
  depCreditRefundable: boolean;
  includeStfc?: boolean;
}): { taxable: number; totalTax: number; refundable: number } {
  const {
    agiCents,
    fedAgiCents = agiCents,
    taxYear,
    filingStatus,
    isJointSpouse = filingStatus === "mfj",
    mode,
    youngChildCount,
    depCreditRefundable,
    includeStfc = false,
  } = params;
  const filers = isJointSpouse ? 2 : 1;
  const baseDed = ME_STD[taxYear][filingStatus];
  const dedPhase = Math.min(ME_PHASE_WIDTH[filingStatus], Math.max(0, agiCents - ME_PHASE_START[taxYear][filingStatus]));
  const ded = baseDed - bigRational(baseDed, BigInt(dedPhase), BigInt(ME_PHASE_WIDTH[filingStatus]), mode);
  const baseEx = ME_EX[taxYear] * filers;
  const exPhase = Math.min(ME_EX_PHASE_WIDTH[filingStatus], Math.max(0, agiCents - ME_EX_PHASE_START[taxYear][filingStatus]));
  const ex = baseEx - bigRational(baseEx, BigInt(exPhase), BigInt(ME_EX_PHASE_WIDTH[filingStatus]), mode);
  const taxable = Math.max(0, agiCents - ded - ex);
  let taxBefore = bigBrackets(taxable, ME_TOPS[taxYear][filingStatus], ME_RATES, mode);
  if (taxYear === 2026) {
    const excess = Math.max(0, taxable - ME_SURCHARGE_TOP[filingStatus]);
    taxBefore += bigRational(excess, 20_000n, 1_000_000n, mode);
  }
  const perChild = taxYear >= 2025 ? 2 * ME_DEP_BASE[taxYear] : ME_DEP_BASE[taxYear];
  const depCredit = perChild * youngChildCount;
  const stfcIdx = filingStatus === "single" ? 0 : filingStatus === "mfj" ? Math.min(3, 1 + youngChildCount) : Math.min(3, youngChildCount);
  const stfcBase = includeStfc && filingStatus !== "mfs" ? (ME_STFC_BASE[taxYear][stfcIdx] ?? 0) : 0;
  const [stfcIntervalDollars, stfcStepDollars] =
    filingStatus === "single" ? [500, 10] : filingStatus === "hoh" ? [750, 15] : [1_000, 20];
  const stfcRed = stfcBase > 0
    ? bigStepped(fedAgiCents, [ME_STFC_PHASE_START[taxYear][filingStatus] / 100, stfcIntervalDollars, stfcStepDollars, stfcBase / 100])
    : 0;
  const stfc = Math.max(0, stfcBase - stfcRed);
  const depNonref = depCreditRefundable ? 0 : Math.min(depCredit, taxBefore);
  const depRef = depCreditRefundable ? depCredit : 0;
  const taxAfterNonref = Math.max(0, taxBefore - depNonref);
  const totalRefundable = depRef + stfc;
  return {
    taxable,
    totalTax: Math.max(0, taxAfterNonref - totalRefundable),
    refundable: Math.max(0, totalRefundable - taxAfterNonref),
  };
}

function oracleMeSimple(params: {
  agiCents: number;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse?: boolean;
  mode: RoundingMode;
  youngChildCount: number;
  depCreditRefundable: boolean;
}): { taxable: number; totalTax: number; refundable: number } {
  return oracleMeBaseline(params);
}

function verifyMaineNonresidentRefundableSuppression(
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  const meTiers = [
    { wages: 3_800_049, treasury: 50_049 },
    { wages: 6_500_000, treasury: 0 },
    { wages: 22_000_051, treasury: 200_051 },
  ];
  for (const taxYear of TAX_YEARS) {
    for (const mode of modes) {

      const base: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfs",
        state: "ME",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "ME", box1WagesCents: 2_600_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [
            { id: "c1", age: 3, tin: "work_ssn", meetsCitizenshipRequirement: true },
            { id: "c2", age: 4, tin: "work_ssn", meetsCitizenshipRequirement: true },
          ],
        },
      };
      const resident = calculateReturn(base);
      const is2024Plus = taxYear >= 2024;
      const expRes = oracleMeSimple({
        agiCents: resident.federal.agiCents, taxYear, filingStatus: "mfs", mode, youngChildCount: 2, depCreditRefundable: is2024Plus,
      });
      assert.equal(resident.state.taxableIncomeCents, expRes.taxable, `ME res taxable ${taxYear}/${mode}`);
      assert.equal(resident.state.totalTaxCents, expRes.totalTax, `ME res tax ${taxYear}/${mode}`);
      assert.equal(resident.state.refundableCreditsCents ?? 0, expRes.refundable, `ME res refundable ${taxYear}/${mode}`);
      if (is2024Plus) {
        assert.ok((resident.state.refundableCreditsCents ?? 0) > 0, `expected positive ME 2024+ resident refundable credit ${taxYear}/${mode}`);
      } else {
        assert.equal(resident.state.refundableCreditsCents ?? 0, 0, `expected 0 ME pre-2024 refundable credit ${taxYear}/${mode}`);
      }

      const pyRow = requireStateReturn(calculateReturn({
        ...base,
        partYearStates: [{ state: "ME", residency: "part_year", apportionmentRatio: 0.6 }],
      }));
      assert.equal(pyRow.totalTaxCents, bigRational(expRes.totalTax, 6n, 10n, mode), `ME PY tax ${taxYear}/${mode}`);
      assert.equal(pyRow.refundableCreditsCents ?? 0, bigRational(expRes.refundable, 6n, 10n, mode), `ME PY refundable ${taxYear}/${mode}`);
      if (is2024Plus) {
        assert.ok((pyRow.refundableCreditsCents ?? 0) > 0, `expected active ME 2024+ part-year refundable credit ${taxYear}/${mode}`);
      }

      const nrRow = requireStateReturn(calculateReturn({
        ...base,
        partYearStates: [{ state: "ME", residency: "nonresident", apportionmentRatio: 0.6 }],
      }));
      const expNrBase = oracleMeSimple({
        agiCents: resident.federal.agiCents, taxYear, filingStatus: "mfs", mode, youngChildCount: 2, depCreditRefundable: false,
      });
      assert.equal(nrRow.totalTaxCents, bigRational(expNrBase.totalTax, 6n, 10n, mode), `ME NR tax ${taxYear}/${mode}`);
      assert.equal(nrRow.refundableCreditsCents ?? 0, 0, `ME NR refundable must drop to 0 ${taxYear}/${mode}`);
      checks += 3;

      for (const oracleStatus of ORACLE_FILING_STATUSES) {
        const filingStatus = oracleSchemaFilingStatus(oracleStatus);
        const isJointSpouse = isOracleJointSpouse(oracleStatus);
        for (const tier of meTiers) {
          const statusBase: TaxReturnInputDraft = {
            taxYear,
            ...oracleFilingInput(oracleStatus),
            state: "ME",
            roundingMode: mode,
            w2s: [{ id: "w", owner: "primary", employer: "Co", state: "ME", box1WagesCents: tier.wages, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
            ...(tier.treasury > 0 ? { form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: tier.treasury }] } : {}),
          };
          const fedAgi = bigLine(tier.wages, mode) + bigLine(tier.treasury, mode);
          const meWorldAgi = fedAgi - bigLine(tier.treasury, mode);
          for (const residency of ["part_year", "nonresident"] as const) {
            let cellChecks = 0;
            const expStatus = oracleMeBaseline({
              agiCents: meWorldAgi,
              fedAgiCents: fedAgi,
              taxYear,
              filingStatus,
              isJointSpouse,
              mode,
              youngChildCount: 0,
              depCreditRefundable: false,
              includeStfc: residency === "part_year",
            });
            for (const [ratioVal, rNum, rDen] of [[0, 0n, 1n], [0.65, 65n, 100n], [1, 1n, 1n]] as const) {
              const row = requireStateReturn(calculateReturn({
                ...statusBase,
                partYearStates: [{ state: "ME", residency, apportionmentRatio: ratioVal }],
              }));
              assert.equal(row.taxableIncomeCents, bigRational(expStatus.taxable, rNum, rDen, mode), `ME taxable ${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
              assert.equal(row.totalTaxCents, bigRational(expStatus.totalTax, rNum, rDen, mode), `ME tax ${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
              checks++;
              cellChecks++;
            }
            const srcVal = Math.floor((meWorldAgi * 4123) / 10_000);
            const srcRow = requireStateReturn(calculateReturn({
              ...statusBase,
              partYearStates: [{ state: "ME", residency, stateSourceIncomeCents: srcVal }],
            }));
            assert.equal(srcRow.taxableIncomeCents, bigRational(expStatus.taxable, BigInt(srcVal), BigInt(meWorldAgi), mode), `ME src taxable ${taxYear}/${oracleStatus}/${residency}/${mode}`);
            assert.equal(srcRow.totalTaxCents, bigRational(expStatus.totalTax, BigInt(srcVal), BigInt(meWorldAgi), mode), `ME src tax ${taxYear}/${oracleStatus}/${residency}/${mode}`);
            checks++;
            cellChecks++;
            recordFormalCellPass(cellCollector, "ME", oracleStatus, residency, "formal/states/state-ratio-and-ostc-oracle.ts", cellChecks);
          }
        }
      }
    }
  }
  return checks;
}

function verifyVaOstcRules(): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

  for (const mode of modes) {

    const minShareRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "VA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 1_000, doubleTaxedIncomeCents: 1_000, actualOtherStateTaxPaidCents: 50_000 },
      ],
    });
    const vaMinRow = requireStateReturn(minShareRes, "VA");
    const minItem = requireOstcItem(vaMinRow, "NY");
    const expMinCap = bigRational(vaMinRow.apportionedTaxBeforeCreditsCents, 1n, 1_000n, mode);
    assert.ok(expMinCap > 0);
    assert.equal(minItem.residentTaxOnOverlapCents, expMinCap, `VA 1/1000 min share ${mode}`);
    assert.equal(minItem.creditCents, Math.min(expMinCap, 50_000), `VA 1/1000 min credit ${mode}`);
    checks++;


    const vaBaseRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "VA", box1WagesCents: 12_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
    });
    const vaTaxable = vaBaseRes.state.taxableIncomeCents;
    const doubleTaxedBoundary = Math.floor(vaTaxable * 0.3334);
    const scaleRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "VA", box1WagesCents: 12_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        {
          state: "NY",
          residency: "nonresident",
          stateSourceIncomeCents: doubleTaxedBoundary,
          doubleTaxedIncomeCents: doubleTaxedBoundary,
          actualOtherStateTaxPaidCents: 500_000,
        },
      ],
    });
    const vaScaleRow = requireStateReturn(scaleRes, "VA");
    const scaleItem = requireOstcItem(vaScaleRow, "NY");
    const vaScaleShare = bigRoundRatio(BigInt(doubleTaxedBoundary), BigInt(vaTaxable), 1_000n);
    const expScaleCap = bigRational(vaScaleRow.apportionedTaxBeforeCreditsCents, vaScaleShare, 1_000n, mode);
    assert.equal(scaleItem.residentTaxOnOverlapCents, expScaleCap, `VA 1_000n scale cap ${mode}`);
    assert.equal(scaleItem.creditCents, Math.min(expScaleCap, 500_000), `VA 1_000n scale credit ${mode}`);
    checks++;


    const dcRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "DC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        { state: "DC", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 },
      ],
    });
    const vaDcRow = requireStateReturn(dcRes, "VA");
    assert.equal(vaDcRow.otherStateTaxCreditCents, 0, `VA DC exclusion ${mode}`);
    assert.equal(vaDcRow.otherStateTaxCredits.length, 0, `VA DC exclusion items ${mode}`);
    checks++;


    for (const border of ["KY", "MD", "NC", "WV"] as const) {
      const doubleTaxed = 4_000_000;
      const otherPaid = 350_000;
      const activeRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "VA",
        roundingMode: mode,
        w2s: [
          { id: "w1", owner: "primary", employer: "VA Co", state: "VA", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
          { id: "w2", owner: "primary", employer: "Border Co", state: border, box1WagesCents: doubleTaxed, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
        ],
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: border, residency: "nonresident", stateSourceIncomeCents: doubleTaxed, doubleTaxedIncomeCents: doubleTaxed, actualOtherStateTaxPaidCents: otherPaid },
        ],
      });
      const vaBorderRow = requireStateReturn(activeRes, "VA");
      const borderItem = requireOstcItem(vaBorderRow, border);
      const vaTax = vaBorderRow.apportionedTaxBeforeCreditsCents;
      const propShare = bigRoundRatio(BigInt(doubleTaxed), BigInt(vaBorderRow.taxableIncomeCents), 1_000n);
      const propCap = bigRational(vaTax, propShare, 1_000n, mode);
      assert.ok(otherPaid > propCap && otherPaid < vaTax, `test setup must distinguish worksheet from proportional cap for ${border}`);
      assert.equal(borderItem.overlapRatio, 1, `VA border worksheet overlapRatio ${border}/${mode}`);
      assert.equal(borderItem.residentTaxOnOverlapCents, vaTax, `VA border worksheet full VA tax cap ${border}/${mode}`);
      assert.equal(borderItem.creditCents, otherPaid, `VA border worksheet credit ${border}/${mode}`);
      checks++;


      const investRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "VA",
        roundingMode: mode,
        w2s: [
          { id: "w1", owner: "primary", employer: "VA Co", state: "VA", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
          { id: "w2", owner: "primary", employer: "Border Co", state: border, box1WagesCents: doubleTaxed, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
        ],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 100_000, box3UsTreasuryInterestCents: 0 }],
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: border, residency: "nonresident", stateSourceIncomeCents: doubleTaxed, doubleTaxedIncomeCents: doubleTaxed, actualOtherStateTaxPaidCents: otherPaid },
        ],
      });
      const vaInvRow = requireStateReturn(investRes, "VA");
      const invItem = requireOstcItem(vaInvRow, border);
      const invShare = bigRoundRatio(BigInt(doubleTaxed), BigInt(vaInvRow.taxableIncomeCents), 1_000n);
      const invExpCap = bigRational(vaInvRow.apportionedTaxBeforeCreditsCents, invShare, 1_000n, mode);
      assert.equal(invItem.residentTaxOnOverlapCents, invExpCap, `VA border non-activation (investment) ${border}/${mode}`);
      assert.equal(invItem.creditCents, Math.min(invExpCap, otherPaid), `VA border non-activation credit (investment) ${border}/${mode}`);
      checks++;


      const noEvidRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "VA",
        roundingMode: mode,
        w2s: [
          { id: "w1", owner: "primary", employer: "VA Co", state: "VA", box1WagesCents: 9_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
          { id: "w2", owner: "primary", employer: "Border Co", state: border, box1WagesCents: 1_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
        ],
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: border, residency: "nonresident", stateSourceIncomeCents: doubleTaxed, doubleTaxedIncomeCents: doubleTaxed, actualOtherStateTaxPaidCents: otherPaid },
        ],
      });
      const vaNoEvidRow = requireStateReturn(noEvidRes, "VA");
      const noEvidItem = requireOstcItem(vaNoEvidRow, border);
      assert.equal(noEvidItem.residentTaxOnOverlapCents, propCap, `VA border non-activation (W-2 evidence) ${border}/${mode}`);
      assert.equal(noEvidItem.creditCents, Math.min(propCap, otherPaid), `VA border non-activation credit (W-2 evidence) ${border}/${mode}`);
      checks++;
    }


    const multiNrRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [
        { id: "w1", owner: "primary", employer: "VA Co", state: "VA", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
        { id: "w2", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 4_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
      ],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        { state: "NC", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 350_000 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 1_000_000, doubleTaxedIncomeCents: 1_000_000, actualOtherStateTaxPaidCents: 40_000 },
      ],
    });
    const vaMultiRow = requireStateReturn(multiNrRes, "VA");
    const ncMultiItem = requireOstcItem(vaMultiRow, "NC");
    const ncMultiShare = bigRoundRatio(4_000_000n, BigInt(vaMultiRow.taxableIncomeCents), 1_000n);
    const ncMultiCap = bigRational(vaMultiRow.apportionedTaxBeforeCreditsCents, ncMultiShare, 1_000n, mode);
    assert.equal(ncMultiItem.residentTaxOnOverlapCents, ncMultiCap, `VA border non-activation (multi-NR) ${mode}`);
    checks++;

    const pyVaRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: mode,
      w2s: [
        { id: "w1", owner: "primary", employer: "VA Co", state: "VA", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
        { id: "w2", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 4_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
      ],
      partYearStates: [
        { state: "VA", residency: "part_year", apportionmentRatio: 0.8, residentDays: 292 },
        { state: "NC", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 350_000 },
      ],
    });
    const vaPyRow = requireStateReturn(pyVaRes, "VA");
    const ncPyItem = requireOstcItem(vaPyRow, "NC");
    const ncPyShare = bigRoundRatio(4_000_000n, BigInt(vaPyRow.taxableIncomeCents), 1_000n);
    const ncPyCap = bigRational(vaPyRow.apportionedTaxBeforeCreditsCents, ncPyShare, 1_000n, mode);
    assert.equal(ncPyItem.residentTaxOnOverlapCents, ncPyCap, `VA border non-activation (part-year VA) ${mode}`);
    checks++;
  }
  return checks;
}

function verifyPaOstcRules(): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

  for (const mode of modes) {

    const paSingle = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_123, doubleTaxedIncomeCents: 4_000_123, actualOtherStateTaxPaidCents: 300_000 },
      ],
    });
    const paRow = requireStateReturn(paSingle, "PA");
    const expFlat = bigRational(4_000_123, 307n, 10_000n, mode);
    assert.equal(paRow.otherStateTaxCreditCents, expFlat, `PA flat 3.07% cap ${mode}`);
    checks++;

    const paExceed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 10_000_000, doubleTaxedIncomeCents: 12_000_000, actualOtherStateTaxPaidCents: 500_000 },
      ],
    });
    const paExRow = requireStateReturn(paExceed, "PA");
    const expMaxFlat = bigRational(paExRow.taxableIncomeCents, 307n, 10_000n, mode);
    assert.equal(paExRow.otherStateTaxCreditCents, expMaxFlat, `PA flat 3.07% capped at taxable ${mode}`);
    checks++;


    const sameIncExhaust = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 },
      ],
    });
    const paExhaustRow = requireStateReturn(sameIncExhaust, "PA");
    const incCap = bigRational(4_000_000, 307n, 10_000n, mode);
    assert.equal(paExhaustRow.otherStateTaxCredits.length, 2, `PA distinct-state equal-dollar count ${mode}`);
    assert.equal(paExhaustRow.otherStateTaxCreditCents, 2 * incCap, `PA distinct-state equal-dollar total ${mode}`);
    checks++;


    const sameIncPartial = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 80_000 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000, doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 },
      ],
    });
    const paPartialRow = requireStateReturn(sameIncPartial, "PA");
    const caPartial = requireOstcItem(paPartialRow, "CA");
    const nyPartial = requireOstcItem(paPartialRow, "NY");
    assert.equal(caPartial.creditCents, 80_000, `PA ledger partial CA ${mode}`);
    assert.equal(nyPartial.creditCents, incCap, `PA ledger distinct NY ${mode}`);
    assert.equal(paPartialRow.otherStateTaxCreditCents, 80_000 + incCap, `PA ledger partial sum ${mode}`);
    checks++;


    const totalCapRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      partYearStates: [
        { state: "PA", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 7_000_000, doubleTaxedIncomeCents: 7_000_000, actualOtherStateTaxPaidCents: 400_000 },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 6_000_000, doubleTaxedIncomeCents: 6_000_000, actualOtherStateTaxPaidCents: 400_000 },
      ],
    });
    const paTotalRow = requireStateReturn(totalCapRes, "PA");
    const expCa = bigRational(7_000_000, 307n, 10_000n, mode);
    const expTotalCap = bigRational(paTotalRow.taxableIncomeCents, 307n, 10_000n, mode);
    const caTotItem = requireOstcItem(paTotalRow, "CA");
    const nyTotItem = requireOstcItem(paTotalRow, "NY");
    assert.equal(caTotItem.creditCents, expCa, `PA ledger totalCap CA ${mode}`);
    assert.equal(nyTotItem.creditCents, expTotalCap - expCa, `PA ledger totalCap NY ${mode}`);
    assert.equal(paTotalRow.otherStateTaxCreditCents, expTotalCap, `PA ledger totalCap sum ${mode}`);
    checks++;
  }
  return checks;
}

function verifyWiOstcRules(): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

  for (const mode of modes) {

    const wiNyRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "WI", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_000 }],
      partYearStates: [
        { state: "WI", residency: "full_year" },
        {
          state: "NY",
          residency: "nonresident",
          stateSourceIncomeCents: 6_000_000,
          doubleTaxedIncomeCents: 2_333_300,
          actualOtherStateTaxPaidCents: 311_111,
        },
      ],
    });
    const wiNyRow = requireStateReturn(wiNyRes, "WI");
    const nyItem = requireOstcItem(wiNyRow, "NY");
    const wiIncomeBeforeDed = wiNyRes.federal.agiCents - bigLine(1_000_000, mode);
    const wiShare = bigRoundRatio(2_333_300n, BigInt(wiIncomeBeforeDed), 10_000n);
    const expWiCap = bigRational(wiNyRow.apportionedTaxBeforeCreditsCents, wiShare, 10_000n, mode);
    const otherShare = bigRoundRatio(2_333_300n, 6_000_000n, 10_000n);
    const expOtherProrated = bigRational(bigLine(311_111, mode), otherShare, 10_000n, mode);
    assert.equal(nyItem.residentTaxOnOverlapCents, expWiCap, `WI NY 10_000n WI cap ${mode}`);
    assert.equal(nyItem.nonresidentTaxPaidOnOverlapCents, expOtherProrated, `WI NY 10_000n other prorated ${mode}`);
    assert.equal(nyItem.creditCents, Math.min(expWiCap, expOtherProrated), `WI NY credit ${mode}`);
    checks++;


    for (const partner of ["IA", "IL", "MI", "MN"] as const) {
      const doubleTaxed = 3_000_000;
      const otherSource = 6_000_000;
      const otherPaid = 450_000;
      const posRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "WI",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "WI", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        partYearStates: [
          { state: "WI", residency: "full_year" },
          {
            state: partner,
            residency: "nonresident",
            stateSourceIncomeCents: otherSource,
            doubleTaxedIncomeCents: doubleTaxed,
            actualOtherStateTaxPaidCents: otherPaid,
          },
        ],
      });
      const wiRow = requireStateReturn(posRes, "WI");
      const item = requireOstcItem(wiRow, partner);
      const wiTax = wiRow.apportionedTaxBeforeCreditsCents;
      const propWiCap = bigRational(wiTax, bigRoundRatio(BigInt(doubleTaxed), 10_000_000n, 10_000n), 10_000n, mode);
      const proratedOther = bigRational(bigLine(otherPaid, mode), bigRoundRatio(BigInt(doubleTaxed), BigInt(otherSource), 10_000n), 10_000n, mode);
      assert.ok(proratedOther > propWiCap && proratedOther < wiTax, `test setup must distinguish otherStateTaxOnly for ${partner}`);
      assert.equal(item.residentTaxOnOverlapCents, wiTax, `WI otherStateTaxOnly full WI tax ${partner}/${mode}`);
      assert.equal(item.nonresidentTaxPaidOnOverlapCents, proratedOther, `WI otherStateTaxOnly prorated other ${partner}/${mode}`);
      assert.equal(item.creditCents, proratedOther, `WI otherStateTaxOnly credit ${partner}/${mode}`);
      checks++;


      const zeroRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "WI",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "WI", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        partYearStates: [
          { state: "WI", residency: "full_year" },
          {
            state: partner,
            residency: "nonresident",
            stateSourceIncomeCents: otherSource,
            doubleTaxedIncomeCents: 0,
            actualOtherStateTaxPaidCents: otherPaid,
          },
        ],
      });
      const wiZeroRow = requireStateReturn(zeroRes, "WI");
      assert.equal(wiZeroRow.otherStateTaxCreditCents, 0, `WI otherStateTaxOnly zero doubleTaxed ${partner}/${mode}`);
      assert.equal(wiZeroRow.otherStateTaxCredits.length, 0, `WI otherStateTaxOnly zero items ${partner}/${mode}`);
      checks++;
    }
  }
  return checks;
}

export function verifyRatioAndOstcOracles(
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  return (
    verifyConnecticutSourceExceedsWorldwide(cellCollector) +
    verifyMaineNonresidentRefundableSuppression(cellCollector) +
    verifyVaOstcRules() +
    verifyPaOstcRules() +
    verifyWiOstcRules()
  );
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyRatioAndOstcOracles();
  console.log(`Checked ${checks} ratio-of-tax and OSTC oracle cases`);
  console.log("RESULT ok");
}
