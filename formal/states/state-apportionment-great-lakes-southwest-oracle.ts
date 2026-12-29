import assert from "node:assert/strict";
import { calculateReturn } from "../../src/tax/engine.js";
import { TAX_YEARS, type FilingStatus, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import {
  bigBrackets,
  bigDecimalRatio,
  bigLine,
  bigPerBracket,
  bigRational,
  bigRoundRatio,
  isOracleJointSpouse,
  ORACLE_FILING_STATUSES,
  oracleFilingInput,
  oracleSchemaFilingStatus,
  recordFormalCellPass,
  type FormalCellExecutionRecord,
} from "./state-oracle-math.js";

export type GreatLakesSouthwestState = "PA" | "OH" | "MI" | "AZ" | "IN" | "MN";

export const GREAT_LAKES_SOUTHWEST_STATES: readonly GreatLakesSouthwestState[] = ["PA", "OH", "MI", "AZ", "IN", "MN"];
const PA_RECIPROCAL_STATES = ["NJ", "OH", "VA", "MD", "WV", "IN"] as const;
const RATIO_SCALE: Record<GreatLakesSouthwestState, bigint> = {
  PA: 10_000n,
  OH: 10_000n,
  MI: 10_000n,
  AZ: 1_000n,
  IN: 1_000n,
  MN: 100_000n,
};

const MI_RATE: Record<TaxYear, bigint> = { 2022: 42_500n, 2023: 40_500n, 2024: 42_500n, 2025: 42_500n, 2026: 42_500n };
const MI_EX: Record<TaxYear, number> = { 2022: 500_000, 2023: 540_000, 2024: 560_000, 2025: 580_000, 2026: 590_000 };
const IN_RATE: Record<TaxYear, bigint> = { 2022: 32_300n, 2023: 31_500n, 2024: 30_500n, 2025: 30_000n, 2026: 29_500n };

const FED_STD_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfj: 2_590_000, hoh: 1_940_000, mfs: 1_295_000 },
  2023: { single: 1_385_000, mfj: 2_770_000, hoh: 2_080_000, mfs: 1_385_000 },
  2024: { single: 1_460_000, mfj: 2_920_000, hoh: 2_190_000, mfs: 1_460_000 },
  2025: { single: 1_575_000, mfj: 3_150_000, hoh: 2_362_500, mfs: 1_575_000 },
  2026: { single: 1_610_000, mfj: 3_220_000, hoh: 2_415_000, mfs: 1_610_000 },
};

const OH_BANDS: Record<TaxYear, readonly (readonly [number, number, number])[]> = {
  2022: [[2_605_000, 0, 0], [4_610_000, 27_650, 36_069], [9_215_000, 32_260, 91_507], [11_530_000, 36_880, 240_064], [Infinity, 39_900, 325_441]],
  2023: [[2_605_000, 0, 0], [10_000_000, 27_500, 36_069], [11_530_000, 36_880, 239_432], [Infinity, 37_500, 295_858]],
  2024: [[2_605_000, 0, 0], [10_000_000, 27_500, 36_069], [Infinity, 35_000, 239_432]],
  2025: [[2_605_000, 0, 0], [10_000_000, 27_500, 34_200], [Infinity, 31_250, 239_432]],
  2026: [[2_605_000, 0, 0], [Infinity, 27_500, 33_200]],
};

const MN_EDGES: Record<TaxYear, Record<FilingStatus, readonly number[]>> = {
  2022: { single: [2_808_000, 9_223_000, 17_122_000], mfj: [4_105_000, 16_306_000, 28_481_000], hoh: [3_457_000, 13_889_000, 22_760_000], mfs: [2_052_500, 8_153_000, 14_240_500] },
  2023: { single: [3_007_000, 9_876_000, 18_334_000], mfj: [4_395_000, 17_461_000, 30_497_000], hoh: [3_701_000, 14_873_000, 24_372_000], mfs: [2_197_500, 8_730_500, 15_248_500] },
  2024: { single: [3_169_000, 10_409_000, 19_324_000], mfj: [4_633_000, 18_404_000, 32_145_000], hoh: [3_901_000, 15_676_000, 25_688_000], mfs: [2_316_500, 9_202_000, 16_072_500] },
  2025: { single: [3_257_000, 10_699_000, 19_863_000], mfj: [4_762_000, 18_918_000, 33_041_000], hoh: [4_010_000, 16_113_000, 26_405_000], mfs: [2_381_000, 9_459_000, 16_520_500] },
  2026: { single: [3_331_000, 10_943_000, 20_315_000], mfj: [4_870_000, 19_348_000, 33_793_000], hoh: [4_101_000, 16_480_000, 27_006_000], mfs: [2_435_000, 9_674_000, 16_896_500] },
};
const MN_RATES = [53_500, 68_000, 78_500, 98_500] as const;

const MN_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_290_000, mfj: 2_580_000, hoh: 1_940_000, mfs: 1_290_000 },
  2023: { single: 1_382_500, mfj: 2_765_000, hoh: 2_080_000, mfs: 1_382_500 },
  2024: { single: 1_457_500, mfj: 2_915_000, hoh: 2_190_000, mfs: 1_457_500 },
  2025: { single: 1_495_000, mfj: 2_990_000, hoh: 2_250_000, mfs: 1_495_000 },
  2026: { single: 1_530_000, mfj: 3_060_000, hoh: 2_300_000, mfs: 1_530_000 },
};

const MN_DED_LIM: Record<TaxYear, { start: number; mfsStart: number; ten?: number; mfsTen?: number; full?: number }> = {
  2022: { start: 20_605_000, mfsStart: 10_302_500 },
  2023: { start: 22_065_000, mfsStart: 11_032_500, ten: 30_497_000, mfsTen: 15_248_500, full: 100_000_000 },
  2024: { start: 23_250_000, mfsStart: 11_625_000, ten: 32_135_000, mfsTen: 16_067_500, full: 105_375_000 },
  2025: { start: 23_895_000, mfsStart: 11_947_500, ten: 33_030_000, mfsTen: 16_515_000, full: 108_315_000 },
  2026: { start: 24_440_000, mfsStart: 12_220_000, ten: 33_780_000, mfsTen: 16_890_000, full: 110_775_000 },
};

function requireStateReturns(result: ReturnType<typeof calculateReturn>) {
  if (result.stateReturns === undefined) throw new Error("Expected stateReturns to be present");
  return result.stateReturns;
}

function requireStateReturn(result: ReturnType<typeof calculateReturn>, code?: string) {
  const rows = requireStateReturns(result);
  const row = code === undefined ? rows[0] : rows.find((r) => r.code === code);
  if (row === undefined) throw new Error(`Missing stateReturn${code === undefined ? "[0]" : ` for ${code}`}`);
  return row;
}

function bigOhTax(taxableCents: number, year: TaxYear, mode: RoundingMode): number {
  const bands = OH_BANDS[year];
  let lower = 0;
  for (let i = 0; i < bands.length; i++) {
    const band = bands[i];
    if (band === undefined) continue;
    const [upTo, rate, base] = band;
    if (taxableCents <= upTo) {
      const inc = bigRational(Math.max(0, taxableCents - lower), BigInt(rate), 1_000_000n, "cents");
      const raw = base + inc;
      const nextBand = bands[i + 1];
      const capped = nextBand !== undefined ? Math.min(raw, nextBand[2]) : raw;
      return bigLine(capped, mode);
    }
    lower = upTo;
  }
  return 0;
}

function expectedFormName(state: GreatLakesSouthwestState, residency: "part_year" | "nonresident"): string {
  if (state === "PA") return "PA-40 (Schedule NRH)";
  if (state === "OH") return "Ohio IT 1040 (Schedule IT NRC)";
  if (state === "MI") return "MI-1040 (Schedule NR)";
  if (state === "AZ") return residency === "part_year" ? "Form 140PY" : "Form 140NR";
  if (state === "IN") return "Form IT-40PNR (Schedule A)";
  return "Minnesota Form M1 (Schedule M1NR)";
}

function oracleGreatLakesSouthwest(params: {
  state: GreatLakesSouthwestState;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  federalAgi: number;
  isJointSpouse?: boolean;
  treasuryCents: number;
  interestCents: number;
  dividendsCents: number;
  capGainCents: number;
  combinedCapGainCents?: number;
  outOfStateWagesCents?: number;
  explicitRatio?: number;
  sourceCents?: number;
}): { scale: bigint; ratioNum: bigint; taxable: number; totalTax: number } {
  const {
    state, taxYear, filingStatus, isJointSpouse = filingStatus === "mfj", mode, residency, federalAgi, treasuryCents, interestCents, dividendsCents, capGainCents,
    combinedCapGainCents = capGainCents, outOfStateWagesCents = 0, explicitRatio, sourceCents,
  } = params;
  const lineTsy = bigLine(treasuryCents, mode);
  const lineInt = bigLine(interestCents, mode);
  const lineDiv = bigLine(dividendsCents, mode);
  const lineGain = bigLine(capGainCents, mode);
  const filers = isJointSpouse ? 2 : 1;
  const worldAfterTsy = Math.max(0, federalAgi - lineTsy);
  const scale = RATIO_SCALE[state];

  const worldDen = state === "AZ" ? federalAgi : worldAfterTsy;
  const r = explicitRatio !== undefined
    ? bigDecimalRatio(explicitRatio, scale)
    : sourceCents !== undefined
      ? worldDen <= 0 && sourceCents > 0
        ? scale
        : bigRoundRatio(BigInt(sourceCents), BigInt(worldDen), scale)
      : 0n;

  if (state === "PA") {
    const paWorld = worldAfterTsy;
    const spEligibilityCents = paWorld + lineTsy;
    const paTaxable = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(paWorld, r, scale, mode);
    const grossTax = bigRational(paTaxable, 30_700n, 1_000_000n, mode);
    const marriedClaimant = isJointSpouse || filingStatus === "mfs";
    const spBase = marriedClaimant ? 1_300_000 : 650_000;
    const spPct = spEligibilityCents <= spBase
      ? 100n
      : spEligibilityCents <= spBase + 225_000
        ? BigInt(100 - 10 * Math.ceil((spEligibilityCents - spBase) / 25_000))
        : 0n;
    const forgiveness = spPct > 0n ? bigRational(grossTax, spPct, 100n, mode) : 0;
    return { scale, ratioNum: r, taxable: paTaxable, totalTax: Math.max(0, grossTax - forgiveness) };
  }

  if (state === "OH") {
    const magi = federalAgi - lineTsy;
    const exDisallowed = (taxYear === 2025 && magi >= 75_000_000) || (taxYear === 2026 && magi >= 50_000_000);
    const perFiler = magi <= 4_000_000 ? 240_000 : magi <= 8_000_000 ? 215_000 : 190_000;
    const ex = exDisallowed ? 0 : perFiler * filers;
    const fullTaxable = Math.max(0, magi - ex);
    const residentTax = bigOhTax(fullTaxable, taxYear, mode);
    const totalOhAgi = Math.max(0, magi);
    const ohSource = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(totalOhAgi, r, scale, mode);
    const nonOh = Math.max(0, totalOhAgi - ohSource);
    const nrcRatio = totalOhAgi > 0
      ? (BigInt(nonOh) * 10_000n) / BigInt(totalOhAgi)
      : ohSource > 0
        ? 0n
        : 10_000n - r;
    const credit = bigRational(residentTax, nrcRatio, 10_000n, mode);
    return { scale, ratioNum: r, taxable: bigRational(fullTaxable, r, scale, mode), totalTax: Math.max(0, residentTax - credit) };
  }

  if (state === "MI") {
    const ex = MI_EX[taxYear] * filers;
    const miSource = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, r, scale, mode);
    const proratedEx = bigRational(ex, r, scale, mode);
    const miTaxable = Math.max(0, miSource - proratedEx);
    return { scale, ratioNum: r, taxable: miTaxable, totalTax: bigRational(miTaxable, MI_RATE[taxYear], 1_000_000n, mode) };
  }

  if (state === "AZ") {
    const stdDed = FED_STD_DED[taxYear][filingStatus];
    const azSource = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, r, scale, mode);
    const azDed = residency === "part_year" ? stdDed : bigRational(stdDed, r, scale, mode);
    const ltcgBase = Math.max(0, Math.min(lineGain, bigLine(combinedCapGainCents, mode)));
    const ltcgSub = bigRational(ltcgBase, 25n, 100n, mode);
    const azLtcgSub = bigRational(ltcgSub, r, scale, mode);
    const azTaxable = Math.max(0, azSource - azDed - azLtcgSub);
    const edge = filingStatus === "mfj" || filingStatus === "hoh" ? 5_730_500 : 2_865_300;
    const azTax = taxYear === 2022
      ? bigBrackets(azTaxable, [edge], [25_500, 29_800], mode)
      : bigRational(azTaxable, 25_000n, 1_000_000n, mode);
    return { scale, ratioNum: r, taxable: azTaxable, totalTax: azTax };
  }

  if (state === "IN") {
    const ex = 100_000 * filers;
    const inSource = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, r, scale, mode);
    const proratedEx = bigRational(ex, r, scale, mode);
    const inTaxable = Math.max(0, inSource - proratedEx);
    return { scale, ratioNum: r, taxable: inTaxable, totalTax: bigRational(inTaxable, IN_RATE[taxYear], 1_000_000n, mode) };
  }

  const baseDed = MN_DED[taxYear][filingStatus];
  const lim = MN_DED_LIM[taxYear];
  const start = filingStatus === "mfs" ? lim.mfsStart : lim.start;
  const maxRed = bigRational(baseDed, 80n, 100n, "cents");
  let red = 0;
  if (federalAgi > start) {
    if (lim.full !== undefined && federalAgi > lim.full) {
      red = maxRed;
    } else {
      const ten = filingStatus === "mfs" ? lim.mfsTen : lim.ten;
      const b3 = Math.min(federalAgi, ten ?? federalAgi) - start;
      const b10 = ten === undefined ? 0 : Math.max(0, federalAgi - ten);
      red = Math.min(maxRed, bigRational(b3, 3n, 100n, "cents") + bigRational(b10, 10n, 100n, "cents"));
    }
  }
  const stdDed = baseDed - bigLine(red, mode);
  const fullTaxable = Math.max(0, worldAfterTsy - stdDed);
  const regTax = fullTaxable <= 0
    ? 0
    : fullTaxable < 10_000_000
      ? bigBrackets(Math.floor(fullTaxable / 10_000) * 10_000 + 5_000, MN_EDGES[taxYear][filingStatus], MN_RATES, "wholeDollar")
      : mode === "wholeDollar"
        ? bigBrackets(fullTaxable, MN_EDGES[taxYear][filingStatus], MN_RATES, "wholeDollar")
        : bigPerBracket(fullTaxable, MN_EDGES[taxYear][filingStatus], MN_RATES, mode);
  const mnSource = explicitRatio === undefined && sourceCents !== undefined
    ? Math.max(0, bigLine(sourceCents, mode))
    : bigRational(worldAfterTsy, r, scale, mode);
  const belowNrMin = mnSource < MN_DED[taxYear].single;
  const mnTaxable = belowNrMin ? 0 : bigRational(fullTaxable, r, scale, mode);
  const mnRegTax = belowNrMin ? 0 : bigRational(regTax, r, scale, mode);
  const totalNii = Math.max(0, lineInt + lineDiv - lineTsy + Math.max(0, lineGain));
  const excessNii = taxYear >= 2024 ? Math.max(0, totalNii - 100_000_000) : 0;
  const fullSurtax = bigLine(bigRational(excessNii, 10_000n, 1_000_000n, "cents"), mode);
  const totalNonNii = Math.max(0, worldAfterTsy - totalNii);
  const mnNonNii = Math.max(0, totalNonNii - bigLine(outOfStateWagesCents, mode));
  const mnAllocNii = belowNrMin ? 0 : Math.min(totalNii, Math.max(0, mnSource - mnNonNii));
  const mnNiiRatio = totalNii > 0 && mnAllocNii > 0 ? bigRoundRatio(BigInt(mnAllocNii), BigInt(totalNii), 100_000n) : 0n;
  const mnSurtax = excessNii > 0 && mnNiiRatio > 0n ? bigRational(fullSurtax, mnNiiRatio, 100_000n, mode) : 0;
  return { scale, ratioNum: r, taxable: mnTaxable, totalTax: mnRegTax + mnSurtax };
}

function verifyBoundariesAndWarnings(): number {
  let checks = 0;
  for (const state of GREAT_LAKES_SOUTHWEST_STATES) {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 200_000 }],
    };
    const resident = calculateReturn(base);
    const scale = RATIO_SCALE[state];

    const excess = requireStateReturn(calculateReturn({
      ...base,
      partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: 15_000_000 }],
    }));
    assert.equal(excess.apportionmentRatio, 1, `excess clamp ratio ${state}`);
    if (state === "OH" || state === "MN") {
      assert.equal(excess.taxableIncomeCents, resident.state.taxableIncomeCents, `excess taxable ${state}`);
      assert.equal(excess.totalTaxCents, resident.state.totalTaxCents, `excess tax ${state}`);
    } else {
      assert.ok(excess.totalTaxCents >= resident.state.totalTaxCents, `excess source not capped ${state}`);
    }

    const third = requireStateReturn(calculateReturn({
      ...base,
      partYearStates: [{ state, residency: "part_year", apportionmentRatio: 1 / 3 }],
    }));
    const expectedThird = Number(bigDecimalRatio(1 / 3, scale)) / Number(scale);
    assert.equal(third.apportionmentRatio, expectedThird, `1/3 ratio ${state}`);

    const negAgiPosSource = calculateReturn({
      ...base,
      adjustmentsToIncomeCents: 15_000_000,
      partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: 3_000_000 }],
    });
    assert.equal(requireStateReturns(negAgiPosSource).length, 1, `neg AGI pos source ${state}`);
    assert.equal(
      requireStateReturn(negAgiPosSource).apportionmentRatio,
      state === "PA" ? 0.3 : 1,
      `neg AGI pos source ratio ${state}`,
    );

    const negAgiZeroSource = calculateReturn({
      ...base,
      adjustmentsToIncomeCents: 15_000_000,
      partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: 0 }],
    });
    const negAgiZeroRow = requireStateReturn(negAgiZeroSource);
    assert.equal(negAgiZeroRow.apportionmentRatio, 0);
    assert.equal(negAgiZeroRow.totalTaxCents, 0);

    const zeroWorldPosSource = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state,
      w2s: [],
      partYearStates: [{ state, residency: "part_year", stateSourceIncomeCents: 2_000_000 }],
    });
    assert.equal(requireStateReturns(zeroWorldPosSource).length, 1, `zero world pos source ${state}`);
    assert.equal(requireStateReturn(zeroWorldPosSource).apportionmentRatio, 1, `zero world pos source ratio ${state}`);

    const zeroWorldZeroSource = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state,
      w2s: [],
      partYearStates: [{ state, residency: "part_year", stateSourceIncomeCents: 0 }],
    });
    assert.equal(requireStateReturn(zeroWorldZeroSource).totalTaxCents, 0);
    checks += 6;
  }

  for (const partner of PA_RECIPROCAL_STATES) {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: partner,
      w2s: [
        { id: "b", owner: "primary", employer: "B", state: "PA", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
      ],
      partYearStates: [
        { state: "PA", residency: "nonresident", stateSourceIncomeCents: 5_000_000 },
      ],
    });
    const paRow = requireStateReturn(res, "PA");
    assert.ok(paRow.warnings.some((w) => w.code === "PA_RECIPROCITY_REVIEW"), `missing PA reciprocity warning with ${partner}`);
    checks++;
  }

  const mnOutOfStateNii = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: "MN",
    w2s: [{ id: "w", owner: "primary", employer: "Co", state: "MN", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 120_000_000, box3UsTreasuryInterestCents: 0 }],
    partYearStates: [{ state: "MN", residency: "nonresident", stateSourceIncomeCents: 5_000_000 }],
  });
  const mnOutRow = requireStateReturn(mnOutOfStateNii);
  assert.equal(mnOutRow.lines.find((l) => l.line === "M1NI 12")?.amountCents ?? 0, 0);
  assert.ok(mnOutRow.warnings.some((w) => w.code === "MN_NIIT_APPORTIONMENT_REVIEW"));

  const mnNiitRes = calculateReturn({
    taxYear: 2024,
    filingStatus: "single",
    state: "MN",
    w2s: [{ id: "w", owner: "primary", employer: "Co", state: "MN", box1WagesCents: 20_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 120_000_000, box3UsTreasuryInterestCents: 10_000_000 }],
    partYearStates: [{ state: "MN", residency: "nonresident", apportionmentRatio: 0.5 }],
  });
  const mnRow = requireStateReturn(mnNiitRes);
  const mnOracle = oracleGreatLakesSouthwest({
    state: "MN", taxYear: 2024, filingStatus: "single", mode: "cents", residency: "nonresident",
    federalAgi: mnNiitRes.federal.agiCents, treasuryCents: 10_000_000,
    interestCents: 130_000_000, dividendsCents: 0, capGainCents: 0, explicitRatio: 0.5,
  });
  assert.equal(mnRow.totalTaxCents, mnOracle.totalTax);
  assert.ok(mnRow.warnings.some((w) => w.code === "MN_NIIT_APPORTIONMENT_REVIEW"));

  const ohTrunc = requireStateReturn(calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: "OH",
    w2s: [
      { id: "a", owner: "primary", employer: "OH", state: "OH", box1WagesCents: 3_333_310, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
      { id: "b", owner: "primary", employer: "MI", state: "MI", box1WagesCents: 6_666_690, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
    ],
    partYearStates: [{ state: "OH", residency: "nonresident", stateSourceIncomeCents: 3_333_310 }],
  }));
  const nrcLine = ohTrunc.lines.find((l) => l.line === "NRC 20");
  if (nrcLine === undefined) throw new Error("Missing NRC 20 line");
  assert.ok(nrcLine.label.includes("0.6666"), `expected truncated 0.6666, got ${nrcLine.label}`);

  for (const businessCents of [10_000_000, 25_000_000, 60_000_000]) {
    for (const ohioBusinessCents of [-4_000_000, 0, 9_000_000, businessCents]) {
      const wagesCents = 5_000_000;
      const deductionCents = Math.min(businessCents, 25_000_000);
      const agiAfterDeductionCents = wagesCents + businessCents - deductionCents;
      const taxableCents = agiAfterDeductionCents - 190_000;
      const taxableBusinessCents = Math.min(taxableCents, businessCents - deductionCents);
      const taxCents = bigOhTax(taxableCents - taxableBusinessCents, 2025, "wholeDollar")
        + bigRational(taxableBusinessCents, 3n, 100n, "wholeDollar");
      const ohioTaxableBusinessCents = ohioBusinessCents <= 0 ? ohioBusinessCents : Math.max(0, ohioBusinessCents - deductionCents);
      const ohioIncomeCents = Math.max(0, wagesCents + ohioTaxableBusinessCents);
      const outsideCents = Math.max(0, agiAfterDeductionCents - ohioIncomeCents);
      const creditCents = bigRational(
        taxCents,
        (BigInt(outsideCents) * 10_000n) / BigInt(agiAfterDeductionCents),
        10_000n,
        "wholeDollar",
      );
      const row = requireStateReturn(calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "OH",
        roundingMode: "wholeDollar",
        w2s: [
          { id: "a", owner: "primary", employer: "OH", state: "OH", box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
        ],
        k1s: [{ id: "k", entityType: "S", entityName: "Synthetic S", nonpassiveIncomeCents: businessCents }],
        ohioScheduleEBusinessCents: businessCents,
        partYearStates: [{
          state: "OH",
          residency: "nonresident",
          stateSourceIncomeCents: wagesCents + ohioBusinessCents,
          ohioApportionedBusinessIncomeCents: ohioBusinessCents,
        }],
      }));
      assert.equal(row.totalTaxCents, taxCents - creditCents, `OH business ${businessCents} with Ohio share ${ohioBusinessCents}`);
      checks += 1;
    }
  }

  const reciprocalRes = calculateReturn({
    taxYear: 2025,
    filingStatus: "mfj",
    state: "OH",
    w2s: [
      { id: "a", owner: "primary", employer: "OH Co", state: "OH", box1WagesCents: 8_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 100_000 },
      { id: "b", owner: "primary", employer: "MI Co", state: "MI", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 100_000 },
    ],
    partYearStates: [
      { state: "OH", residency: "full_year" },
      { state: "MI", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
    ],
  });
  const ohRecipRow = requireStateReturn(reciprocalRes, "OH");
  const miRecipRow = requireStateReturn(reciprocalRes, "MI");
  assert.equal(miRecipRow.otherStateTaxCreditCents, 0);
  assert.equal(ohRecipRow.otherStateTaxCreditCents, 0);

  const ostcRes = calculateReturn({
    taxYear: 2025,
    filingStatus: "mfj",
    state: "OH",
    w2s: [
      { id: "a", owner: "primary", employer: "OH Co", state: "OH", box1WagesCents: 8_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 100_000 },
      { id: "b", owner: "primary", employer: "MN Co", state: "MN", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 100_000 },
    ],
    partYearStates: [
      { state: "OH", residency: "full_year" },
      { state: "MN", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
    ],
  });
  const ohRow = requireStateReturn(ostcRes, "OH");
  const mnOstcRow = requireStateReturn(ostcRes, "MN");
  assert.equal(mnOstcRow.otherStateTaxCreditCents, 0);
  const expectedOhOverlap = bigRational(ohRow.apportionedTaxBeforeCreditsCents, (6_000_000n * 10_000n) / 14_000_000n, 10_000n, "cents");
  assert.equal(ohRow.otherStateTaxCreditCents, Math.min(expectedOhOverlap, mnOstcRow.totalTaxCents));
  assert.equal(ohRow.totalTaxCents, ohRow.apportionedTaxBeforeCreditsCents - ohRow.otherStateTaxCreditCents);
  checks += 6;
  return checks;
}

export function verifyGreatLakesSouthwestBoundariesAndWarnings(): number {
  return verifyBoundariesAndWarnings();
}

export function verifyGreatLakesSouthwestApportionmentOracleState(
  state: GreatLakesSouthwestState,
  startIdx: number,
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  const scenarios = [
    { wages: 900_000, interest: 0, treasury: 0, gain: 0 },
    { wages: 8_500_000, interest: 300_000, treasury: 150_000, gain: 1_200_000 },
    { wages: 38_000_000, interest: 500_000, treasury: 500_000, gain: 4_000_000 },
    { wages: 25_000_000, interest: 125_000_000, treasury: 5_000_000, gain: 2_000_000 },
  ];
  let idx = startIdx;
  for (const taxYear of TAX_YEARS) {
    for (const oracleStatus of ORACLE_FILING_STATUSES) {
      const filingStatus = state === "AZ" && oracleStatus === "qss" ? "hoh" : oracleSchemaFilingStatus(oracleStatus);
      const isJointSpouse = isOracleJointSpouse(oracleStatus);
      for (const mode of modes) {
        const s = scenarios[idx % scenarios.length];
        if (s === undefined) throw new Error(`Missing scenario at index ${idx}`);
        const base: TaxReturnInputDraft = {
          taxYear,
          ...oracleFilingInput(oracleStatus),
          state,
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: s.wages, box2FedWithheldCents: 0, box17StateWithheldCents: 400_000 }],
          ...(s.interest + s.treasury > 0
            ? { form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: s.interest, box3UsTreasuryInterestCents: s.treasury }] }
            : {}),
          ...(s.gain !== 0
            ? { capitalLots: [{ id: "g", source: "1099-b" as const, broker: "B", description: "G", term: "long" as const, proceedsCents: s.gain, costBasisCents: 0 }] }
            : {}),
        };
        const resident = calculateReturn(base);
        const fedAgi = resident.federal.agiCents;
        const totInt = s.interest + s.treasury;

        for (const residency of ["part_year", "nonresident"] as const) {
          let cellChecks = 0;
          for (const ratioVal of [0, 1 / 3, 0.5, 1]) {
            const res = calculateReturn({
              ...base,
              partYearStates: [{ state, residency, apportionmentRatio: ratioVal }],
            });
            const row = requireStateReturn(res);
            assert.equal(row.formName, expectedFormName(state, residency));
            const oracle = oracleGreatLakesSouthwest({
              state, taxYear, filingStatus, isJointSpouse, mode, residency, federalAgi: fedAgi, treasuryCents: s.treasury,
              interestCents: totInt, dividendsCents: 0, capGainCents: s.gain, explicitRatio: ratioVal,
            });
            assert.equal(row.apportionmentRatio, Number(oracle.ratioNum) / Number(oracle.scale));
            assert.equal(row.taxableIncomeCents, oracle.taxable, `ratio taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
            assert.equal(row.totalTaxCents, oracle.totalTax, `ratio tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
            if (state === "OH") {
              for (const code of ["IT 1040 8c", "NRC 14", "NRC 15", "NRC 16", "NRC 17", "NRC 20", "IT 1040 9"]) {
                assert.ok(row.lines.some((l) => l.line === code), `missing OH line ${code}`);
              }
            }
            if (state === "AZ") {
              for (const code of ["55", "56"]) {
                assert.ok(row.lines.some((l) => l.line === code), `missing AZ line ${code}`);
              }
            }
            if (state === "MN") {
              assert.ok(row.lines.some((l) => l.line === "M1NR 32"), "missing MN line M1NR 32");
            }
            if (state === "IN") {
              assert.ok(row.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED"));
            }
            checks++;
            cellChecks++;
          }

          const worldDen = state === "AZ" ? fedAgi : Math.max(0, fedAgi - bigLine(s.treasury, mode));
          const srcVal = Math.floor((worldDen * 4123) / 10_000);
          const srcRow = requireStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state, residency, stateSourceIncomeCents: srcVal }],
          }));
          const srcOracle = oracleGreatLakesSouthwest({
            state, taxYear, filingStatus, isJointSpouse, mode, residency, federalAgi: fedAgi, treasuryCents: s.treasury,
            interestCents: totInt, dividendsCents: 0, capGainCents: s.gain, sourceCents: srcVal,
          });
          assert.equal(srcRow.taxableIncomeCents, srcOracle.taxable, `source taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          assert.equal(srcRow.totalTaxCents, srcOracle.totalTax, `source tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          checks++;
          cellChecks++;
          recordFormalCellPass(cellCollector, state, oracleStatus, residency, "formal/states/state-apportionment-great-lakes-southwest-oracle.ts", cellChecks);
        }
        idx++;
      }
    }
  }
  return checks;
}
