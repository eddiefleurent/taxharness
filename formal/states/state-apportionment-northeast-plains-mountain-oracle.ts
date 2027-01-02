import assert from "node:assert/strict";
import { calculateQdcgTax } from "../../src/tax/brackets.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  TAX_YEARS,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { computeResidentBaseline } from "./state-apportionment-plains-mountain-oracle.js";
import {
  ORACLE_FILING_STATUSES,
  bigBrackets,
  bigDecimalRatio,
  bigLine,
  bigPerBracket,
  bigRational,
  bigRoundRatio,
  isOracleJointSpouse,
  oracleFilingInput,
  oracleSchemaFilingStatus,
  recordFormalCellPass,
  type FormalCellExecutionRecord,
} from "./state-oracle-math.js";
import { requireFirstStateReturn } from "./state-oracle-rows.js";
import { oracleCtBaseline } from "./ct-published-tax.js";
import { oracleMeBaseline } from "./state-ratio-and-ostc-oracle.js";
import { oracleMtWholeDollarOrdinaryTax2026 } from "./state-ty2026-rate-oracle.js";

export type NortheastPlainsMountainState =
  | "AR"
  | "CT"
  | "DE"
  | "IA"
  | "KS"
  | "LA"
  | "ME"
  | "MO"
  | "MT"
  | "NC"
  | "ND"
  | "NE"
  | "NM"
  | "OK"
  | "RI"
  | "UT"
  | "VT"
  | "WV";

export const NORTHEAST_PLAINS_MOUNTAIN_STATES: readonly NortheastPlainsMountainState[] = [
  "AR",
  "CT",
  "DE",
  "IA",
  "KS",
  "LA",
  "ME",
  "MO",
  "MT",
  "NC",
  "ND",
  "NE",
  "NM",
  "OK",
  "RI",
  "UT",
  "VT",
  "WV",
];

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];
const RESIDENCIES: readonly ("part_year" | "nonresident")[] = ["part_year", "nonresident"];

const NC_FLAT_RATE_MILLIONTHS: Record<TaxYear, bigint> = {
  2022: 49_900n,
  2023: 47_500n,
  2024: 45_000n,
  2025: 42_500n,
  2026: 39_900n,
};

const MT_TWO_BRACKET_EDGE_CENTS: Record<2024 | 2025 | 2026, Record<FilingStatus, number>> = {
  2024: { single: 2_050_000, mfs: 2_050_000, mfj: 4_100_000, hoh: 3_075_000 },
  2025: { single: 2_110_000, mfs: 2_110_000, mfj: 4_220_000, hoh: 3_170_000 },
  2026: { single: 4_750_000, mfs: 4_750_000, mfj: 9_500_000, hoh: 7_125_000 },
};

const MT_TOP_RATE_MILLIONTHS: Record<2024 | 2025 | 2026, number> = {
  2024: 59_000,
  2025: 59_000,
  2026: 56_500,
};

const DE_TOPS = [200_000, 500_000, 1_000_000, 2_000_000, 2_500_000, 6_000_000];
const DE_RATES = [0, 22_000, 39_000, 48_000, 52_000, 55_500, 66_000];
const DE_STD: Record<FilingStatus, number> = { single: 325_000, hoh: 325_000, mfs: 325_000, mfj: 650_000 };
const LA_SINGLE_DED: Record<TaxYear, number> = {
  2022: 450_000,
  2023: 450_000,
  2024: 450_000,
  2025: 1_250_000,
  2026: 1_283_800,
};

const SCENARIOS = [
  { wages: 3_800_049, interest: 120_051, treasury: 50_049, gain: 0 },
  { wages: 7_500_051, interest: 250_049, treasury: 100_051, gain: 600_049 },
  { wages: 14_200_049, interest: 400_051, treasury: 150_049, gain: 1_200_051 },
  { wages: 26_500_051, interest: 600_049, treasury: 200_051, gain: 2_500_049 },
];

interface OracleRatio {
  num: bigint;
  den: bigint;
}

function hasWarningCode(warnings: readonly { code: string }[], code: string): boolean {
  return warnings.some((warning) => warning.code === code);
}

function expectedFormName(state: NortheastPlainsMountainState, residency: "part_year" | "nonresident"): string {
  switch (state) {
    case "AR":
      return "Form AR1000NR";
    case "CT":
      return "Form CT-1040NR/PY";
    case "DE":
      return "Form 200-02";
    case "IA":
      return "IA 1040 (IA 126)";
    case "KS":
      return "Kansas K-40 (Schedule S Part B)";
    case "LA":
      return "Form IT-540B";
    case "ME":
      return "Form 1040ME (Schedule NR)";
    case "MO":
      return "Form MO-1040 (Form MO-NRI)";
    case "MT":
      return "Montana Form 2 (Nonresident/Part-Year Ratio)";
    case "NC":
      return `NC D-400 (${residency === "part_year" ? "Part-Year" : "Nonresident"} / Schedule PN)`;
    case "ND":
      return "Form ND-1 (Schedule ND-1NR)";
    case "NE":
      return "Form 1040N (Schedule III)";
    case "NM":
      return "Form PIT-1 (Schedule PIT-B)";
    case "OK":
      return "Form 511-NR";
    case "RI":
      return "Form RI-1040NR";
    case "UT":
      return "Form TC-40 (Schedule TC-40B)";
    case "VT":
      return "Form IN-111 (Schedule IN-113)";
    case "WV":
      return "Form IT-140 (Schedule A)";
  }
}

function resolveOracleRatio(params: {
  state: NortheastPlainsMountainState;
  worldwideCents: number;
  explicitRatio?: number;
  sourceCents?: number;
}): OracleRatio {
  const { state, worldwideCents, explicitRatio, sourceCents } = params;
  const scale: bigint | undefined = state === "NC" || state === "DE" ? 10_000n : undefined;
  const allowAboveOne = state === "NC";
  if (explicitRatio !== undefined) {
    if (scale !== undefined) return { num: bigDecimalRatio(explicitRatio, scale, allowAboveOne), den: scale };
    const str = String(explicitRatio);
    const dot = str.indexOf(".");
    const num = dot === -1 ? BigInt(str) : BigInt(str.slice(0, dot) + str.slice(dot + 1));
    const den = dot === -1 ? 1n : 10n ** BigInt(str.length - dot - 1);
    if (num <= 0n) return { num: 0n, den: 1n };
    if (!allowAboveOne && num >= den) return { num: 1n, den: 1n };
    return { num, den };
  }
  const src = sourceCents ?? 0;
  if (worldwideCents <= 0 && src > 0) {
    return scale !== undefined ? { num: scale, den: scale } : { num: 1n, den: 1n };
  }
  if (src <= 0) return scale !== undefined ? { num: 0n, den: scale } : { num: 0n, den: 1n };
  if (scale !== undefined) return { num: bigRoundRatio(BigInt(src), BigInt(worldwideCents), scale, allowAboveOne), den: scale };
  if (!allowAboveOne && src >= worldwideCents) return { num: 1n, den: 1n };
  return { num: BigInt(src), den: BigInt(worldwideCents) };
}

function expectedProratedDeOrLa(params: {
  state: "DE" | "LA";
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse: boolean;
  mode: RoundingMode;
  worldwideCents: number;
  ratio: OracleRatio;
  explicitRatio?: number;
  sourceCents?: number;
  excessItemizedCents?: number;
}): { taxable: number; totalTax: number } {
  const { state, taxYear, filingStatus, isJointSpouse, mode, worldwideCents, ratio, explicitRatio, sourceCents } = params;
  const income =
    explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldwideCents, ratio.num, ratio.den, mode);
  if (state === "DE") {
    const filers = isJointSpouse ? 2 : 1;
    const isQss = filingStatus === "mfj" && !isJointSpouse;
    const proratedDed = bigRational(DE_STD[isQss ? "single" : filingStatus], ratio.num, ratio.den, mode);
    const taxableRaw = Math.max(0, income - proratedDed);
    const taxable = bigLine(taxableRaw, mode);
    const fullTaxable = bigLine(Math.max(0, worldwideCents - DE_STD[isQss ? "single" : filingStatus]), mode);
    const fullIncomeTax = bigBrackets(fullTaxable, DE_TOPS, DE_RATES, mode);
    const taxBeforeCredits = bigRational(fullIncomeTax, ratio.num, ratio.den, mode);
    const proratedPersonalCredit = Math.min(taxBeforeCredits, bigRational(11_000 * filers, ratio.num, ratio.den, mode));
    return { taxable, totalTax: bigLine(Math.max(0, taxBeforeCredits - proratedPersonalCredit), mode) };
  }
  const mult = filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 1;
  const stdDed = LA_SINGLE_DED[taxYear] * mult;
  const excessItemized = taxYear <= 2024 ? bigLine(Math.max(0, params.excessItemizedCents ?? 0), mode) : 0;
  const proratedStdDed = bigRational(stdDed, ratio.num, ratio.den, mode);
  const proratedTotalDed = proratedStdDed + bigRational(excessItemized, ratio.num, ratio.den, mode);
  const taxableRaw = Math.max(0, income - proratedTotalDed);
  const taxable = bigLine(taxableRaw, mode);
  if (taxYear <= 2024) {
    const bMult = filingStatus === "mfj" ? 2 : 1;
    const edges = [1_250_000 * bMult, 5_000_000 * bMult];
    const rates = [18_500, 35_000, 42_500];
    const totalTax = bigLine(Math.max(0, bigPerBracket(taxableRaw + proratedStdDed, edges, rates, "cents") - bigPerBracket(proratedStdDed, edges, rates, "cents")), mode);
    return { taxable, totalTax };
  }
  return { taxable, totalTax: bigLine(bigPerBracket(taxableRaw, [], [30_000], "cents"), mode) };
}

function computeFederalBaseline(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  wagesCents: number;
  interestCents: number;
  treasuryCents: number;
  ltcgCents: number;
}): {
  fedAgi: number;
  fedDeduction: number;
  fedTaxable: number;
  fedIncomeTaxAfterCredits: number;
  fedNiit: number;
} {
  const { taxYear, filingStatus, mode, wagesCents, interestCents, treasuryCents, ltcgCents } = params;
  const lineWages = bigLine(wagesCents, mode);
  const lineInterest = bigLine(interestCents + treasuryCents, mode);
  const lineLtcg = bigLine(ltcgCents, mode);
  const fedAgi = lineWages + lineInterest + lineLtcg;
  const fedParams = taxParamsFor(taxYear, filingStatus);
  const fedDeduction = bigLine(fedParams.federal.standardDeductionCents, mode);
  const fedTaxable = Math.max(0, fedAgi - fedDeduction);
  const fedIncomeTaxAfterCredits = calculateQdcgTax(fedTaxable, lineLtcg, fedParams, mode).incomeTaxCents;
  const niitBase = Math.min(lineInterest + lineLtcg, Math.max(0, fedAgi - fedParams.federal.niitThresholdCents));
  const fedNiit = bigRational(niitBase, BigInt(Math.round(fedParams.federal.niitRate * 1_000_000)), 1_000_000n, mode);
  return { fedAgi, fedDeduction, fedTaxable, fedIncomeTaxAfterCredits, fedNiit };
}

function computeNortheastPlainsMountainResidentBaseline(params: {
  state: NortheastPlainsMountainState;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse: boolean;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  wagesCents: number;
  interestCents: number;
  treasuryCents: number;
  ltcgCents: number;
}): { taxable: number; fullTax: number; worldwideCents: number; fedAgi: number } {
  const { state, taxYear, filingStatus, isJointSpouse, mode, residency, wagesCents, interestCents, treasuryCents, ltcgCents } = params;
  const fed = computeFederalBaseline({ taxYear, filingStatus, mode, wagesCents, interestCents, treasuryCents, ltcgCents });
  if (state === "CT") {
    const worldwideCents = Math.max(0, fed.fedAgi - bigLine(treasuryCents, mode));
    const ct = oracleCtBaseline(worldwideCents, taxYear, filingStatus, mode);
    return { taxable: ct.taxable, fullTax: ct.totalTax, worldwideCents, fedAgi: fed.fedAgi };
  }
  if (state === "ME") {
    const worldwideCents = Math.max(0, fed.fedAgi - bigLine(treasuryCents, mode));
    const me = oracleMeBaseline({
      agiCents: worldwideCents,
      fedAgiCents: fed.fedAgi,
      taxYear,
      filingStatus,
      isJointSpouse,
      mode,
      youngChildCount: 0,
      depCreditRefundable: false,
      includeStfc: residency === "part_year",
    });
    return { taxable: me.taxable, fullTax: me.totalTax, worldwideCents, fedAgi: fed.fedAgi };
  }
  const base = computeResidentBaseline({
    state,
    taxYear,
    filingStatus,
    isJointSpouse,
    mode,
    residency,
    fedAgi: fed.fedAgi,
    fedTaxable: fed.fedTaxable,
    fedDeduction: fed.fedDeduction,
    fedIncomeTaxAfterCredits: fed.fedIncomeTaxAfterCredits,
    fedNiit: fed.fedNiit,
    treasuryCents,
    ltcgCents,
  });
  return { ...base, fedAgi: fed.fedAgi };
}

function verifyStateSpecificApportionmentCases(state: NortheastPlainsMountainState): number {
  let checks = 0;
  if (state === "NC") {
    for (const taxYear of TAX_YEARS) {
      for (const mode of MODES) {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "NC",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state: "NC", box1WagesCents: 8_000_051, box2FedWithheldCents: 0, box17StateWithheldCents: 200_000 }],
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 200_049, box3UsTreasuryInterestCents: 100_051 }],
        };
        const baseline = computeNortheastPlainsMountainResidentBaseline({
          state: "NC",
          taxYear,
          filingStatus: "single",
          isJointSpouse: false,
          mode,
          residency: "nonresident",
          wagesCents: 8_000_051,
          interestCents: 200_049,
          treasuryCents: 100_051,
          ltcgCents: 0,
        });
        const world = baseline.worldwideCents;
        const overSource = world + 2_000_000;
        const row = requireFirstStateReturn(calculateReturn({
          ...base,
          partYearStates: [{ state: "NC", residency: "nonresident", stateSourceIncomeCents: overSource }],
        }));
        const ratioNum = bigRoundRatio(BigInt(overSource), BigInt(world), 10_000n, true);
        const expectedTaxable = bigRational(baseline.taxable, ratioNum, 10_000n, mode);
        const expectedTax = bigRational(expectedTaxable, NC_FLAT_RATE_MILLIONTHS[taxYear], 1_000_000n, mode);
        assert.equal(row.taxableIncomeCents, expectedTaxable, `NC above-one taxable ${taxYear}/${mode}`);
        assert.equal(row.totalTaxCents, expectedTax, `NC above-one tax ${taxYear}/${mode}`);
        checks++;
      }
    }
  } else if (state === "CT") {
    for (const taxYear of TAX_YEARS) {
      for (const mode of MODES) {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "CT",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state: "CT", box1WagesCents: 9_000_049, box2FedWithheldCents: 0, box17StateWithheldCents: 250_000 }],
          capitalLots: [{ id: "l", source: "1099-b", broker: "B", description: "Loss", term: "long", proceedsCents: 100_000, costBasisCents: 500_000 }],
        };
        const sourceCents = 9_000_049;
        const expectedAtSource = oracleCtBaseline(bigLine(sourceCents, mode), taxYear, "single", mode);
        const row = requireFirstStateReturn(calculateReturn({
          ...base,
          partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: sourceCents }],
        }));
        assert.equal(row.taxableIncomeCents, expectedAtSource.taxable, `CT source>world taxable ${taxYear}/${mode}`);
        assert.equal(row.totalTaxCents, expectedAtSource.totalTax, `CT source>world tax ${taxYear}/${mode}`);
        assert.equal(hasWarningCode(row.warnings, "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW"), true, `CT out-of-state loss warning ${taxYear}/${mode}`);
        checks++;
      }
    }
  } else if (state === "IA") {
    for (const taxYear of TAX_YEARS) {
      for (const mode of MODES) {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "IA",
          roundingMode: mode,
          iaSchoolDistrictSurtaxRate: 0.05,
          iaEmsSurtaxRate: 0.01,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state: "IA", box1WagesCents: 9_500_049, box2FedWithheldCents: 0, box17StateWithheldCents: 250_000 }],
        };
        for (const residency of RESIDENCIES) {
          const baseline = computeNortheastPlainsMountainResidentBaseline({
            state: "IA",
            taxYear,
            filingStatus: "single",
            isJointSpouse: false,
            mode,
            residency,
            wagesCents: 9_500_049,
            interestCents: 0,
            treasuryCents: 0,
            ltcgCents: 0,
          });
          const row = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state: "IA", residency, apportionmentRatio: 0.45 }],
          }));
          const expectedStateTax = bigRational(baseline.fullTax, 45n, 100n, mode);
          const expectedLocal = residency === "part_year" ? bigRational(expectedStateTax, 60_000n, 1_000_000n, mode) : 0;
          assert.equal(row.localTaxCents, expectedLocal, `IA local surtax ${taxYear}/${residency}/${mode}`);
          assert.equal(row.totalTaxCents, expectedStateTax + expectedLocal, `IA total tax with surtax ${taxYear}/${residency}/${mode}`);
          checks++;
        }
      }
    }
  } else if (state === "MT") {
    const mtDualYears: readonly (2024 | 2025 | 2026)[] = [2024, 2025, 2026];
    for (const taxYear of mtDualYears) {
      for (const oracleStatus of ORACLE_FILING_STATUSES) {
        const filingStatus = oracleSchemaFilingStatus(oracleStatus);
        const isJointSpouse = isOracleJointSpouse(oracleStatus);
        for (const mode of MODES) {
          const wagesCents = 8_500_049;
          const ltcgCents = 3_500_051;
          const base: TaxReturnInputDraft = {
            taxYear,
            ...oracleFilingInput(oracleStatus),
            state: "MT",
            roundingMode: mode,
            w2s: [{ id: "w", owner: "primary", employer: "Co", state: "MT", box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 200_000 }],
            capitalLots: [{ id: "lt", source: "1099-b", broker: "B", description: "LT", term: "long", proceedsCents: ltcgCents, costBasisCents: 0 }],
          };
          const baseline = computeNortheastPlainsMountainResidentBaseline({
            state: "MT",
            taxYear,
            filingStatus,
            isJointSpouse,
            mode,
            residency: "part_year",
            wagesCents,
            interestCents: 0,
            treasuryCents: 0,
            ltcgCents,
          });
          const fedAgi = baseline.fedAgi;
          const netLtcg = bigLine(ltcgCents, mode);
          const mtSourceIncome = 6_200_049;
          const mtSourceLtcg = 2_100_051;
          const row = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{
              state: "MT",
              residency: "part_year",
              stateSourceIncomeCents: mtSourceIncome,
              stateSourceLongTermCapitalGainCents: mtSourceLtcg,
            }],
          }));
          const taxable = baseline.taxable;
          const ltcgTaxable = Math.min(taxable, netLtcg);
          const ordTaxable = taxable - ltcgTaxable;
          const edge = MT_TWO_BRACKET_EDGE_CENTS[taxYear][filingStatus];
          const topRate = MT_TOP_RATE_MILLIONTHS[taxYear];
          const ordTax = taxYear === 2026 && mode === "wholeDollar" ? oracleMtWholeDollarOrdinaryTax2026(ordTaxable, filingStatus) : bigBrackets(ordTaxable, [edge], [47_000, topRate], "cents");
          const lowerRoom = Math.max(0, edge - ordTaxable);
          const ltcgLower = Math.min(ltcgTaxable, lowerRoom);
          const ltcgUpper = ltcgTaxable - ltcgLower;
          const ltcgTax = bigRational(ltcgLower, 30_000n, 1_000_000n, "cents") + bigRational(ltcgUpper, 41_000n, 1_000_000n, "cents");

          const mtTotalLine = bigLine(mtSourceIncome, mode);
          const mtLtcgLine = bigLine(mtSourceLtcg, mode);
          const mtOrd = Math.max(0, mtTotalLine - mtLtcgLine);
          const worldOrd = Math.max(0, fedAgi - netLtcg);
          const ordRatio = mtOrd >= worldOrd ? 1_000_000n : bigRoundRatio(BigInt(mtOrd), BigInt(worldOrd), 1_000_000n);
          const ltcgRatio = mtLtcgLine >= netLtcg ? 1_000_000n : bigRoundRatio(BigInt(mtLtcgLine), BigInt(netLtcg), 1_000_000n);
          const expectedOrd = bigRational(ordTax, ordRatio, 1_000_000n, mode);
          const expectedLtcg = bigRational(ltcgTax, ltcgRatio, 1_000_000n, mode);
          const expectedTotal = bigLine(expectedOrd + expectedLtcg, mode);
          const resolvedRatio = resolveOracleRatio({ state: "MT", worldwideCents: fedAgi, sourceCents: mtSourceIncome });
          const expectedTaxable = bigRational(taxable, resolvedRatio.num, resolvedRatio.den, mode);
          assert.equal(row.taxableIncomeCents, expectedTaxable, `MT Schedule II taxable ${taxYear}/${oracleStatus}/${mode}`);
          assert.equal(row.totalTaxCents, expectedTotal, `MT Schedule II tax ${taxYear}/${oracleStatus}/${mode}`);
          checks++;
        }
      }
    }
  } else if (state === "ME" || state === "VT") {
    for (const taxYear of TAX_YEARS) {
      for (const mode of MODES) {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state,
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: 2_200_049, box2FedWithheldCents: 0, box17StateWithheldCents: 50_000 }],
          earnedIncomeCredit: { qualifyingChildrenCount: 2 },
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [
              { age: 3, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
              { age: 5, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            ],
          },
        };
        const resident = calculateReturn(base);
        const pyRow = requireFirstStateReturn(calculateReturn({
          ...base,
          partYearStates: [{ state, residency: "part_year", apportionmentRatio: 0.6 }],
        }));
        const nrRow = requireFirstStateReturn(calculateReturn({
          ...base,
          partYearStates: [{ state, residency: "nonresident", apportionmentRatio: 0.6 }],
        }));
        assert.equal(pyRow.refundableCreditsCents ?? 0, bigRational(resident.state.refundableCreditsCents ?? 0, 6n, 10n, mode), `${state} PY refundable ${taxYear}/${mode}`);
        const expectedNrRefundable = 0;
        assert.equal(nrRow.refundableCreditsCents ?? 0, expectedNrRefundable, `${state} NR refundable ${taxYear}/${mode}`);
        checks += 2;
      }
    }
  } else if (state === "WV") {
    const wvCdccYears: readonly TaxYear[] = [2024, 2025, 2026];
    for (const taxYear of wvCdccYears) {
      for (const mode of MODES) {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state: "WV",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state: "WV", box1WagesCents: 6_500_049, box2FedWithheldCents: 0, box17StateWithheldCents: 150_000 }],
          dependentCareExpensesCents: 300_000,
          dependentCareQualifyingPersons: 1,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [{ age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
          },
        };
        const resident = calculateReturn(base);
        const cdccLine = resident.state.lines.find((line) => line.line === "9");
        const cdccAmount = cdccLine?.amountCents ?? 0;
        assert.ok(cdccAmount > 0, `Expected positive WV CDCC for ${taxYear}/${mode}`);
        const row = requireFirstStateReturn(calculateReturn({
          ...base,
          partYearStates: [{ state: "WV", residency: "part_year", apportionmentRatio: 0.5 }],
        }));
        const expectedTax = bigRational(resident.state.totalTaxCents, 1n, 2n, mode);
        assert.equal(row.totalTaxCents, expectedTax, `WV part-year prorated CDCC ${taxYear}/${mode}`);
        checks++;
      }
    }
  }
  return checks;
}

export function verifyNortheastPlainsMountainApportionmentOracleState(
  state: NortheastPlainsMountainState,
  startIdx: number,
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  let idx = startIdx;
  for (const taxYear of TAX_YEARS) {
    for (const oracleStatus of ORACLE_FILING_STATUSES) {
      const filingStatus = oracleSchemaFilingStatus(oracleStatus);
      const isJointSpouse = isOracleJointSpouse(oracleStatus);
      for (const mode of MODES) {
        const scenario = SCENARIOS[idx % SCENARIOS.length];
        if (scenario === undefined) throw new Error(`Missing scenario at index ${idx}`);
        const base: TaxReturnInputDraft = {
          taxYear,
          ...oracleFilingInput(oracleStatus),
          state,
          roundingMode: mode,
          w2s: [
            {
              id: "w",
              owner: "primary",
              employer: "Co",
              state,
              box1WagesCents: scenario.wages,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 200_000,
            },
          ],
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: scenario.interest, box3UsTreasuryInterestCents: scenario.treasury }],
          ...(scenario.gain > 0
            ? {
                capitalLots: [
                  {
                    id: "g",
                    source: "1099-b",
                    broker: "B",
                    description: "LT",
                    term: "long",
                    proceedsCents: scenario.gain,
                    costBasisCents: 0,
                  },
                ],
              }
            : {}),
        };
        const fracRatio = [0.3147, 0.5, 0.6853][idx % 3] ?? 0.5;

        for (const residency of RESIDENCIES) {
          let cellChecks = 0;
          const baseline = computeNortheastPlainsMountainResidentBaseline({
            state,
            taxYear,
            filingStatus,
            isJointSpouse,
            mode,
            residency,
            wagesCents: scenario.wages,
            interestCents: scenario.interest,
            treasuryCents: scenario.treasury,
            ltcgCents: scenario.gain,
          });
          const worldwideCents = baseline.worldwideCents;

          for (const ratioVal of [0, fracRatio, 1]) {
            const row = requireFirstStateReturn(calculateReturn({
              ...base,
              partYearStates: [{ state, residency, apportionmentRatio: ratioVal }],
            }));
            assert.equal(row.formName, expectedFormName(state, residency), `formName ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
            const ratio = resolveOracleRatio({ state, worldwideCents, explicitRatio: ratioVal });
            let expectedTaxable: number;
            let expectedTax: number;
            if (state === "DE" || state === "LA") {
              const prorated = expectedProratedDeOrLa({
                state,
                taxYear,
                filingStatus,
                isJointSpouse,
                mode,
                worldwideCents,
                ratio,
                explicitRatio: ratioVal,
              });
              expectedTaxable = prorated.taxable;
              expectedTax = prorated.totalTax;
            } else {
              expectedTaxable = bigRational(baseline.taxable, ratio.num, ratio.den, mode);
              expectedTax =
                state === "NC"
                  ? bigRational(expectedTaxable, NC_FLAT_RATE_MILLIONTHS[taxYear], 1_000_000n, mode)
                  : bigRational(baseline.fullTax, ratio.num, ratio.den, mode);
            }
            assert.equal(row.taxableIncomeCents, expectedTaxable, `ratio taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
            assert.equal(row.totalTaxCents, expectedTax, `ratio tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
            checks++;
            cellChecks++;
          }

          const srcVal = Math.floor((worldwideCents * 4123) / 10_000);
          const srcRow = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state, residency, stateSourceIncomeCents: srcVal }],
          }));
          assert.equal(srcRow.formName, expectedFormName(state, residency), `source formName ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          const srcRatio = resolveOracleRatio({ state, worldwideCents, sourceCents: srcVal });
          let expectedSrcTaxable: number;
          let expectedSrcTax: number;
          if (state === "DE" || state === "LA") {
            const prorated = expectedProratedDeOrLa({
              state,
              taxYear,
              filingStatus,
              isJointSpouse,
              mode,
              worldwideCents,
              ratio: srcRatio,
              sourceCents: srcVal,
            });
            expectedSrcTaxable = prorated.taxable;
            expectedSrcTax = prorated.totalTax;
          } else {
            expectedSrcTaxable = bigRational(baseline.taxable, srcRatio.num, srcRatio.den, mode);
            expectedSrcTax =
              state === "NC"
                ? bigRational(expectedSrcTaxable, NC_FLAT_RATE_MILLIONTHS[taxYear], 1_000_000n, mode)
                : bigRational(baseline.fullTax, srcRatio.num, srcRatio.den, mode);
          }
          assert.equal(srcRow.taxableIncomeCents, expectedSrcTaxable, `source taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          assert.equal(srcRow.totalTaxCents, expectedSrcTax, `source tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          checks++;
          cellChecks++;
          recordFormalCellPass(cellCollector, state, oracleStatus, residency, "formal/states/state-apportionment-northeast-plains-mountain-oracle.ts", cellChecks);
        }
        idx++;
      }
    }
  }
  return checks + verifyStateSpecificApportionmentCases(state);
}

export function verifyNortheastPlainsMountainApportionmentOracles(
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const perState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length * MODES.length;
  for (const [i, state] of NORTHEAST_PLAINS_MOUNTAIN_STATES.entries()) {
    checks += verifyNortheastPlainsMountainApportionmentOracleState(state, i * perState, cellCollector);
  }
  return checks;
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyNortheastPlainsMountainApportionmentOracles();
  console.log(`Checked ${checks} northeast, plains, and mountain statutory apportionment oracle cases`);
  console.log("RESULT ok");
}
