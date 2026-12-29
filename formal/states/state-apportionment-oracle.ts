import assert from "node:assert/strict";
import { calculateReturn } from "../../src/tax/engine.js";
import { TAX_YEARS, type FilingStatus, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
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
import { orPublishedTaxCents } from "./state-thresholds.js";
import { requireFirstStateReturn } from "./state-oracle-rows.js";

export type StatutoryBaselineState = "MA" | "MD" | "IL" | "GA" | "CO" | "OR";

export const STATUTORY_BASELINE_STATES: readonly StatutoryBaselineState[] = ["MA", "MD", "IL", "GA", "CO", "OR"];

const MA_ST_RATE: Record<TaxYear, bigint> = { 2022: 120_000n, 2023: 85_000n, 2024: 85_000n, 2025: 85_000n, 2026: 85_000n };
const MA_SURTAX_THRESHOLD: Partial<Record<TaxYear, number>> = {
  2023: 100_000_000, 2024: 105_375_000, 2025: 108_315_000, 2026: 110_775_000,
};
const MA_EXEMPTION: Record<FilingStatus, number> = { single: 440_000, mfs: 440_000, hoh: 680_000, mfj: 880_000 };
const MA_NTS: Partial<Record<FilingStatus, number>> = { single: 800_000, hoh: 1_440_000, mfj: 1_640_000 };

const MD_SINGLE_EDGES = [100_000, 200_000, 300_000, 10_000_000, 12_500_000, 15_000_000, 25_000_000, 50_000_000, 100_000_000];
const MD_JOINT_EDGES = [100_000, 200_000, 300_000, 15_000_000, 17_500_000, 22_500_000, 30_000_000, 60_000_000, 120_000_000];
const MD_RATES = [20_000, 30_000, 40_000, 47_500, 50_000, 52_500, 55_000, 57_500, 62_500, 65_000];
const MD_DED_BOUNDS: Record<TaxYear, readonly [readonly [number, number], readonly [number, number]]> = {
  2022: [[160_000, 240_000], [320_000, 485_000]],
  2023: [[170_000, 255_000], [345_000, 515_000]],
  2024: [[180_000, 270_000], [365_000, 545_000]],
  2025: [[335_000, 335_000], [670_000, 670_000]],
  2026: [[340_000, 340_000], [685_000, 685_000]],
};

const MD_POVERTY_GUIDELINE: Record<TaxYear, readonly [number, number]> = {
  2022: [1_359_000, 472_000],
  2023: [1_458_000, 514_000],
  2024: [1_506_000, 538_000],
  2025: [1_565_000, 550_000],
  2026: [1_596_000, 568_000],
};

const IL_EXEMPTION: Record<TaxYear, number> = { 2022: 242_500, 2023: 242_500, 2024: 277_500, 2025: 285_000, 2026: 292_500 };

const GA_FLAT_RATE: Partial<Record<TaxYear, bigint>> = { 2024: 53_900n, 2025: 51_900n, 2026: 49_900n };
const GA_EDGES: Record<FilingStatus, readonly number[]> = {
  single: [75_000, 225_000, 375_000, 525_000, 700_000],
  mfj: [100_000, 300_000, 500_000, 700_000, 1_000_000],
  hoh: [100_000, 300_000, 500_000, 700_000, 1_000_000],
  mfs: [50_000, 150_000, 250_000, 350_000, 500_000],
};
const GA_RATES = [10_000, 20_000, 30_000, 40_000, 50_000, 57_500];

const CO_RATES: Record<TaxYear, bigint> = { 2022: 44_000n, 2023: 44_000n, 2024: 42_500n, 2025: 44_000n, 2026: 44_000n };

const CO_TABOR_BANDS: Partial<Record<TaxYear, readonly (readonly [number, number])[]>> = {
  2022: [[48_000, 153], [95_000, 208], [151_000, 234], [209_000, 285], [268_000, 300], [Number.POSITIVE_INFINITY, 486]],
  2024: [[53_000, 177], [105_000, 240], [166_000, 277], [233_000, 323], [302_000, 350], [Number.POSITIVE_INFINITY, 565]],
  2025: [[52_000, 19], [105_000, 25], [168_000, 29], [233_000, 35], [299_000, 37], [Number.POSITIVE_INFINITY, 59]],
};

function coTaborCents(taxYear: TaxYear, isJointSpouse: boolean, federalAgiCents: number, wagesCents: number, grossTaxCents: number): number {
  const bands = CO_TABOR_BANDS[taxYear];
  const flatCents = taxYear === 2023 ? 80_000 : 0;
  if (!bands && !flatCents) return 0;
  if (wagesCents <= 0 && grossTaxCents <= 0) return 0;
  const perPersonCents = flatCents > 0
    ? flatCents
    : (bands?.find(([maxDollars]) => Math.floor(federalAgiCents / 100 + 0.5) <= maxDollars)?.[1] ?? 0) * 100;
  if (perPersonCents <= 0) return 0;
  const primaryEligible = wagesCents > 0 || grossTaxCents > 0;
  const spouseEligible = isJointSpouse && grossTaxCents > 0;
  return (primaryEligible ? perPersonCents : 0) + (spouseEligible ? perPersonCents : 0);
}

const OR_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 242_000, mfj: 484_000, hoh: 389_500, mfs: 242_000 },
  2023: { single: 260_500, mfj: 521_000, hoh: 419_500, mfs: 260_500 },
  2024: { single: 274_500, mfj: 549_500, hoh: 442_000, mfs: 274_500 },
  2025: { single: 283_500, mfj: 567_000, hoh: 456_000, mfs: 283_500 },
  2026: { single: 291_000, mfj: 582_000, hoh: 468_500, mfs: 291_000 },
};
const OR_FED_CAP: Record<TaxYear, number> = { 2022: 725_000, 2023: 780_000, 2024: 825_000, 2025: 850_000, 2026: 875_000 };
const OR_EX_CREDIT: Record<TaxYear, number> = { 2022: 21_900, 2023: 23_600, 2024: 24_900, 2025: 25_600, 2026: 26_300 };

function bigGaDedEx(year: TaxYear, status: FilingStatus, isJointSpouse: boolean): number {
  const effectiveStatus: FilingStatus = status === "mfj" && !isJointSpouse ? "hoh" : status;
  const ded = year >= 2026 ? (effectiveStatus === "mfj" ? 3_000_000 : 1_500_000)
    : year >= 2024 ? (effectiveStatus === "mfj" ? 2_400_000 : 1_200_000)
      : effectiveStatus === "mfj" ? 710_000 : effectiveStatus === "mfs" ? 355_000 : 540_000;
  const ex = year >= 2024 ? 0 : effectiveStatus === "mfj" ? 740_000 : effectiveStatus === "mfs" ? 370_000 : 270_000;
  return ded + ex;
}

function bigMdExemption(agiCents: number, large: boolean, filers: number): number {
  const limit = large ? 15_000_000 : 10_000_000;
  if (agiCents <= limit) return 320_000 * filers;
  if (agiCents <= limit + 2_500_000) return 160_000 * filers;
  if (agiCents <= limit + 5_000_000) return 80_000 * filers;
  return 0;
}

function expectedFormName(state: StatutoryBaselineState, residency: "part_year" | "nonresident"): string {
  if (state === "MA") return "Form 1-NR/PY";
  if (state === "MD") return residency === "part_year" ? "Form 502" : "Form 505";
  if (state === "IL") return "Form IL-1040 (Schedule NR)";
  if (state === "GA") return "Form 500 (Schedule 3)";
  if (state === "CO") return "Form DR 0104PN";
  return residency === "part_year" ? "Form OR-40-P" : "Form OR-40-N";
}

function oracleStatutoryBaseline(params: {
  state: StatutoryBaselineState;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse?: boolean;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  federalAgi: number;
  federalIncomeTax: number;
  treasuryCents: number;
  wagesCents: number;
  stcgCents: number;
  ltcgCents: number;
  residentTaxable: number;
  residentTax: number;
  ratioNum: bigint;
  ratioDen: bigint;
  sourceCents?: number;
  residentDays?: number;
}): { scale: bigint; ratioNum: bigint; taxable: number; totalTax: number } {
  const {
    state, taxYear, filingStatus, isJointSpouse = filingStatus === "mfj", mode, residency, federalAgi, federalIncomeTax,
    treasuryCents, wagesCents, stcgCents, ltcgCents, residentTaxable, residentTax, ratioNum, ratioDen, sourceCents, residentDays,
  } = params;
  const filers = isJointSpouse ? 2 : 1;
  const lineTreasury = bigLine(treasuryCents, mode);

  if (state === "MA") {
    const scale = 10_000n;
    const maAgi = Math.max(0, federalAgi - lineTreasury);
    const r = sourceCents !== undefined ? bigRoundRatio(BigInt(sourceCents), BigInt(maAgi), scale) : bigRoundRatio(ratioNum, ratioDen, scale);
    const allDays = taxYear % 4 === 0 ? 366 : 365;
    const exRatio = residency === "part_year" && residentDays !== undefined
      ? bigRoundRatio(BigInt(Math.min(allDays, residentDays)), BigInt(allDays), scale)
      : r;
    const ex = MA_EXEMPTION[filingStatus];
    const fica = Math.min(200_000, bigRational(wagesCents, 62_000n, 1_000_000n, mode) + bigRational(wagesCents, 14_500n, 1_000_000n, mode));
    const sourcedAgi = sourceCents !== undefined ? Math.min(maAgi, Math.max(0, bigLine(sourceCents, mode))) : bigRational(maAgi, r, scale, mode);
    const proratedEx = bigRational(ex, exRatio, scale, mode);
    const proratedFica = bigRational(fica, r, scale, mode);
    const sourcedTaxable = Math.max(0, sourcedAgi - proratedEx - proratedFica);
    const combinedGain = stcgCents + ltcgCents;
    const fullPartA = Math.min(Math.max(0, stcgCents), Math.max(0, combinedGain));
    const partA = Math.min(bigRational(fullPartA, r, scale, mode), sourcedTaxable);
    const partB = sourcedTaxable - partA;
    const surtaxThresh = MA_SURTAX_THRESHOLD[taxYear];
    const surtax = surtaxThresh === undefined ? 0 : bigRational(Math.max(0, sourcedTaxable - surtaxThresh), 40_000n, 1_000_000n, mode);
    let tax = bigRational(partB, 50_000n, 1_000_000n, mode) + bigRational(partA, MA_ST_RATE[taxYear], 1_000_000n, mode) + surtax;
    const nts = MA_NTS[filingStatus];
    if (nts !== undefined) {
      const lic = (nts * 7) / 4;
      if (maAgi <= nts) tax = 0;
      else if (maAgi <= lic) tax = Math.min(tax, bigRational(maAgi - nts, 100_000n, 1_000_000n, mode));
    }
    return { scale, ratioNum: r, taxable: sourcedTaxable, totalTax: tax };
  }

  if (state === "MD") {
    const scale = 1_000_000n;
    const large = filingStatus === "mfj" || filingStatus === "hoh";
    const ex = bigMdExemption(federalAgi, large, filers);
    const agiBeforeAdj = federalAgi - treasuryCents;
    const exAdj = bigMdExemption(agiBeforeAdj, large, filers) - ex;
    const mdWorldAgi = agiBeforeAdj - exAdj;
    const r = sourceCents !== undefined ? bigRoundRatio(BigInt(sourceCents), BigInt(mdWorldAgi), scale) : bigRoundRatio(ratioNum, ratioDen, scale);
    const [minD, maxD] = MD_DED_BOUNDS[taxYear][large ? 1 : 0];
    const standardDeduction = (income: number) =>
      minD === maxD ? minD : Math.max(minD, Math.min(maxD, bigRational(income, 150_000n, 1_000_000n, mode)));
    const ded = standardDeduction(mdWorldAgi);
    const fullTaxable = Math.max(0, mdWorldAgi - ded - ex);
    const recent = taxYear >= 2025;
    const edges = large ? MD_JOINT_EDGES : MD_SINGLE_EDGES;
    const tableEnd = residency === "part_year" ? 10_000_000 : 5_000_000;
    const mdBracketTax = (taxable: number) => {
      const mdTaxInput = taxable <= 0
        ? 0
        : taxable >= tableEnd
          ? taxable
          : taxable < 5_000
            ? 0
            : taxable < 7_500
              ? 6_250
              : taxable < 10_000
                ? 8_750
                : taxable - (taxable % 5_000) + 2_500;
      return bigBrackets(
        mdTaxInput,
        recent ? edges : edges.slice(0, 7),
        recent ? MD_RATES : MD_RATES.slice(0, 8),
        taxable < tableEnd ? "wholeDollar" : mode,
      );
    };
    const mdAgi = sourceCents !== undefined ? Math.min(mdWorldAgi, Math.max(0, bigLine(sourceCents, mode))) : bigRational(mdWorldAgi, r, scale, mode);
    const factor = sourceCents !== undefined
      ? (federalAgi > 0 ? (mdAgi >= federalAgi ? scale : bigRoundRatio(BigInt(mdAgi), BigInt(federalAgi), scale)) : 0n)
      : r;
    const guideline = MD_POVERTY_GUIDELINE[taxYear][0] + MD_POVERTY_GUIDELINE[taxYear][1] * (filers - 1);
    const lineWages = bigLine(wagesCents, mode);
    const poverty = (qualifies: boolean) =>
      qualifies ? bigRational(bigRational(lineWages, 5n, 100n, mode), factor, scale, mode) : 0;
    const mdEx = bigRational(ex, factor, scale, mode);
    const netCap = Math.max(0, ltcgCents + Math.min(0, stcgCents));
    const surtax = recent && federalAgi > 35_000_000 ? bigRational(bigRational(netCap, r, scale, mode), 20_000n, 1_000_000n, mode) : 0;
    if (residency === "part_year") {
      const taxable = Math.min(fullTaxable, Math.max(0, mdAgi - bigRational(ded, factor, scale, mode) - mdEx));
      const credit = poverty(Math.max(lineWages, federalAgi) < guideline);
      return { scale, ratioNum: r, taxable, totalTax: Math.max(0, mdBracketTax(taxable) + surtax - credit) };
    }
    const agiFactor = federalAgi > 0 ? bigRoundRatio(BigInt(mdWorldAgi), BigInt(federalAgi), scale) : 0n;
    const line1 = Math.max(0, mdWorldAgi - bigRational(ded, agiFactor, scale, mode) - bigRational(ex, agiFactor, scale, mode));
    const line9 = standardDeduction(mdAgi);
    const taxable = Math.max(0, mdAgi - bigRational(line9, factor, scale, mode) - mdEx);
    const nonresidentFactor = line1 > 0 ? bigRoundRatio(BigInt(taxable), BigInt(line1), scale) : 0n;
    const bracketTax = bigRational(mdBracketTax(line1), nonresidentFactor, scale, mode);
    const specialTax = bigRational(taxable, 22_500n, 1_000_000n, mode);
    const credit = poverty(Math.max(lineWages, federalAgi) <= guideline);
    return { scale, ratioNum: r, taxable, totalTax: Math.max(0, bracketTax + specialTax + surtax - credit) };
  }

  if (state === "IL") {
    const scale = 1_000n;
    const totalBase = Math.max(0, federalAgi - lineTreasury);
    const r = sourceCents !== undefined ? bigRoundRatio(BigInt(sourceCents), BigInt(totalBase), scale) : bigRoundRatio(ratioNum, ratioDen, scale);
    const phaseout = isJointSpouse ? 50_000_000 : 25_000_000;
    const allowance = federalAgi > phaseout ? 0 : IL_EXEMPTION[taxYear] * filers;
    const ilBase = sourceCents !== undefined ? Math.min(totalBase, Math.max(0, bigLine(sourceCents, mode))) : bigRational(totalBase, r, scale, mode);
    const proratedEx = bigRational(allowance, r, scale, mode);
    const ilNet = Math.min(Math.max(0, totalBase - allowance), Math.max(0, ilBase - proratedEx));
    const tax = bigRational(ilNet, 49_500n, 1_000_000n, mode);
    return { scale, ratioNum: r, taxable: ilNet, totalTax: tax };
  }

  if (state === "GA") {
    const scale = 10_000n;
    const gaAgi = Math.max(0, federalAgi - lineTreasury);
    const r = sourceCents !== undefined ? bigRoundRatio(BigInt(sourceCents), BigInt(gaAgi), scale) : bigRoundRatio(ratioNum, ratioDen, scale);
    const dedEx = bigGaDedEx(taxYear, filingStatus, isJointSpouse);
    const gaSource = sourceCents !== undefined ? Math.min(gaAgi, Math.max(0, bigLine(sourceCents, mode))) : bigRational(gaAgi, r, scale, mode);
    const proratedDedEx = bigRational(dedEx, r, scale, mode);
    const gaTaxable = Math.min(Math.max(0, gaAgi - dedEx), Math.max(0, gaSource - proratedDedEx));
    const flat = GA_FLAT_RATE[taxYear];
    const tax = flat === undefined ? bigBrackets(gaTaxable, GA_EDGES[filingStatus], GA_RATES, mode) : bigRational(gaTaxable, flat, 1_000_000n, mode);
    return { scale, ratioNum: r, taxable: gaTaxable, totalTax: tax };
  }

  if (state === "CO") {
    const scale = 1_000_000n;
    const modAgi = Math.max(0, federalAgi - lineTreasury);
    const r = sourceCents !== undefined ? bigRoundRatio(BigInt(sourceCents), BigInt(modAgi), scale) : bigRoundRatio(ratioNum, ratioDen, scale);
    const coTaxable = bigRational(residentTaxable, r, scale, mode);
    const grossTax = bigRational(residentTaxable, CO_RATES[taxYear], 1_000_000n, mode);
    const taborTotal = coTaborCents(taxYear, isJointSpouse, federalAgi, wagesCents, grossTax);
    assert.equal(residentTax, Math.max(0, grossTax - taborTotal));
    const grossProrated = bigRational(grossTax, r, scale, mode);
    return { scale, ratioNum: r, taxable: coTaxable, totalTax: grossProrated };
  }

  const scale = 1_000n;
  const orTotal = Math.max(0, federalAgi - lineTreasury);
  const r = sourceCents !== undefined ? bigRoundRatio(BigInt(sourceCents), BigInt(orTotal), scale) : bigRoundRatio(ratioNum, ratioDen, scale);
  const split = filingStatus === "single" || filingStatus === "mfs";
  const cap = filingStatus === "mfs" ? Math.floor(OR_FED_CAP[taxYear] / 2) : OR_FED_CAP[taxYear];
  const subThresh = split ? 12_500_000 : 25_000_000;
  let maxFedSub = cap;
  if (federalAgi >= subThresh) {
    const band = Math.floor((federalAgi - subThresh) / (split ? 500_000 : 1_000_000)) + 1;
    maxFedSub = band >= 5 ? 0 : Math.max(0, cap - band * Math.floor(cap / 5));
  }
  const fedSub = Math.min(bigLine(federalIncomeTax, mode), maxFedSub);
  const stdDed = OR_DED[taxYear][filingStatus];
  const fullTaxable = Math.max(0, orTotal - fedSub - stdDed);
  const fullBracketTax = bigLine(orPublishedTaxCents(taxYear, filingStatus, fullTaxable), mode);
  const exLimit = split ? 10_000_000 : 20_000_000;
  const exCredit = federalAgi > exLimit ? 0 : OR_EX_CREDIT[taxYear] * filers;
  const proratedCredit = bigRational(exCredit, r, scale, mode);
  if (residency === "part_year") {
    const orTaxable = bigRational(fullTaxable, r, scale, mode);
    const appTax = bigRational(fullBracketTax, r, scale, mode);
    return { scale, ratioNum: r, taxable: orTaxable, totalTax: Math.max(0, appTax - proratedCredit) };
  }
  const orSource = sourceCents !== undefined ? Math.max(0, bigLine(sourceCents, mode)) : bigRational(orTotal, r, scale, mode);
  const proratedDed = bigRational(fedSub + stdDed, r, scale, mode);
  const orTaxable = Math.max(0, orSource - proratedDed);
  const orTax = bigLine(orPublishedTaxCents(taxYear, filingStatus, orTaxable), mode);
  return { scale, ratioNum: r, taxable: orTaxable, totalTax: Math.max(0, orTax - proratedCredit) };
}

export function verifyStatutoryApportionmentOracleState(
  state: StatutoryBaselineState,
  startIdx: number,
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  const scenarios = [
    { wages: 900_000, treasury: 0, stcg: 0, ltcg: 0 },
    { wages: 8_500_000, treasury: 250_000, stcg: 600_000, ltcg: 1_200_000 },
    { wages: 38_000_000, treasury: 500_000, stcg: -150_000, ltcg: 4_000_000 },
    { wages: 115_000_000, treasury: 1_000_000, stcg: 2_000_000, ltcg: 3_000_000 },
  ];
  let idx = startIdx;
  for (const taxYear of TAX_YEARS) {
    for (const oracleStatus of ORACLE_FILING_STATUSES) {
      const filingStatus = state === "MA" && oracleStatus === "qss" ? "single" : oracleSchemaFilingStatus(oracleStatus);
      const isJointSpouse = isOracleJointSpouse(oracleStatus);
      const s = scenarios[idx % scenarios.length];
      if (s === undefined) throw new Error(`Missing scenario at index ${idx}`);
      for (const mode of modes) {
        const base: TaxReturnInputDraft = {
          taxYear,
          ...oracleFilingInput(oracleStatus),
          state,
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: s.wages, box2FedWithheldCents: 0, box17StateWithheldCents: 400_000 }],
          ...(s.treasury > 0 ? { form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: s.treasury }] } : {}),
          capitalLots: [
            ...(s.stcg !== 0 ? [{ id: "st", source: "1099-b" as const, broker: "B", description: "ST", term: "short" as const, proceedsCents: Math.max(0, s.stcg), costBasisCents: Math.max(0, -s.stcg) }] : []),
            ...(s.ltcg !== 0 ? [{ id: "lt", source: "1099-b" as const, broker: "B", description: "LT", term: "long" as const, proceedsCents: Math.max(0, s.ltcg), costBasisCents: Math.max(0, -s.ltcg) }] : []),
          ],
        };
        const resident = calculateReturn(base);
        const fedAgi = resident.federal.agiCents;
        const fedIncTax = resident.federal.totalTaxCents - resident.federal.seTaxCents;
        const allDays = taxYear % 4 === 0 ? 366 : 365;
        for (const residency of ["part_year", "nonresident"] as const) {
          const bp = [3487, 5000, 6513, 10000][idx % 4] ?? 3487;
          const residentDays = state === "MA" && residency === "part_year" ? Math.floor((allDays * bp) / 10_000) : undefined;
          const res = calculateReturn({
            ...base,
            partYearStates: [{ state, residency, apportionmentRatio: bp / 10_000, ...(residentDays !== undefined ? { residentDays } : {}) }],
          });
          const row = requireFirstStateReturn(res);
          assert.equal(row.formName, expectedFormName(state, residency));
          assert.ok(row.apportionmentRatio >= 0 && row.apportionmentRatio <= 1);
          const oracle = oracleStatutoryBaseline({
            state, taxYear, filingStatus, isJointSpouse, mode, residency, federalAgi: fedAgi, federalIncomeTax: fedIncTax,
            treasuryCents: s.treasury, wagesCents: s.wages, stcgCents: bigLine(s.stcg, mode), ltcgCents: bigLine(s.ltcg, mode),
            residentTaxable: resident.state.taxableIncomeCents, residentTax: resident.state.totalTaxCents,
            ratioNum: BigInt(bp), ratioDen: 10_000n, residentDays,
          });
          assert.equal(row.taxableIncomeCents, oracle.taxable, `oracle taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          assert.equal(row.totalTaxCents, oracle.totalTax, `oracle tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);

          const worldIncome = Math.max(0, fedAgi - bigLine(s.treasury, mode));
          const srcVal = Math.floor((worldIncome * 4123) / 10_000);
          const srcRes = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state, residency, stateSourceIncomeCents: srcVal, ...(residentDays !== undefined ? { residentDays } : {}) }],
          }));
          const srcOracle = oracleStatutoryBaseline({
            state, taxYear, filingStatus, isJointSpouse, mode, residency, federalAgi: fedAgi, federalIncomeTax: fedIncTax,
            treasuryCents: s.treasury, wagesCents: s.wages, stcgCents: bigLine(s.stcg, mode), ltcgCents: bigLine(s.ltcg, mode),
            residentTaxable: resident.state.taxableIncomeCents, residentTax: resident.state.totalTaxCents,
            ratioNum: 0n, ratioDen: 1n, sourceCents: srcVal, residentDays,
          });
          assert.equal(srcRes.taxableIncomeCents, srcOracle.taxable, `source oracle taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          assert.equal(srcRes.totalTaxCents, srcOracle.totalTax, `source oracle tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);

          const fullRes = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state, residency, apportionmentRatio: 1, ...(state === "MA" && residency === "part_year" ? { residentDays: allDays } : {}) }],
          }));
          assert.equal(fullRes.apportionmentRatio, 1);
          assert.equal(fullRes.taxableIncomeCents, resident.state.taxableIncomeCents, `ratio=1 taxable ${state}/${taxYear}/${oracleStatus}/${residency}`);
          const fullOracle = oracleStatutoryBaseline({
            state, taxYear, filingStatus, isJointSpouse, mode, residency, federalAgi: fedAgi, federalIncomeTax: fedIncTax,
            treasuryCents: s.treasury, wagesCents: s.wages, stcgCents: bigLine(s.stcg, mode), ltcgCents: bigLine(s.ltcg, mode),
            residentTaxable: resident.state.taxableIncomeCents, residentTax: resident.state.totalTaxCents,
            ratioNum: 1n, ratioDen: 1n, ...(state === "MA" && residency === "part_year" ? { residentDays: allDays } : {}),
          });
          assert.equal(
            fullRes.totalTaxCents,
            state === "GA" || state === "CO" || (state === "MD" && residency === "nonresident")
              ? fullOracle.totalTax
              : resident.state.totalTaxCents,
            `ratio=1 tax ${state}/${taxYear}/${oracleStatus}/${residency}`,
          );

          const zeroRes = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state, residency, apportionmentRatio: 0 }],
          }));
          assert.equal(zeroRes.apportionmentRatio, 0);
          assert.equal(zeroRes.taxableIncomeCents, 0);
          assert.equal(zeroRes.totalTaxCents, 0);
          checks += 4;
          recordFormalCellPass(cellCollector, state, oracleStatus, residency, "formal/states/state-apportionment-oracle.ts", 4);
        }
      }
      idx++;
    }
  }
  return checks;
}
