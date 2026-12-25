import assert from "node:assert/strict";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  FILING_STATUSES,
  IN_COUNTIES,
  MD_COUNTIES,
  TAX_YEARS,
  type FilingStatus,
  type InCounty,
  type MdCounty,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { bigBrackets, bigLine, bigRational } from "./state-oracle-math.js";
import { verifyIowaLocalSurtaxOracle } from "./state-ia-local-surtax-oracle.js";
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const MD_FLAT_ORACLE_2025: Record<Exclude<MdCounty, "Anne Arundel" | "Frederick">, number> = {
  Allegany: 30_300,
  "Baltimore City": 32_000,
  "Baltimore County": 32_000,
  Calvert: 32_000,
  Caroline: 32_000,
  Carroll: 30_300,
  Cecil: 27_400,
  Charles: 30_300,
  Dorchester: 33_000,
  Garrett: 26_500,
  Harford: 30_600,
  Howard: 32_000,
  Kent: 32_000,
  Montgomery: 32_000,
  "Prince George's": 32_000,
  "Queen Anne's": 32_000,
  "St. Mary's": 32_000,
  Somerset: 32_000,
  Talbot: 24_000,
  Washington: 29_500,
  Wicomico: 32_000,
  Worcester: 22_500,
};

const MD_FLAT_ORACLE_OVERRIDES: Partial<Record<TaxYear, Partial<Record<MdCounty, number>>>> = {
  2022: { Allegany: 30_500, Calvert: 30_000, Cecil: 30_000, Dorchester: 32_000, "St. Mary's": 30_000 },
  2023: { Calvert: 30_000, Cecil: 28_000, Dorchester: 32_000, "St. Mary's": 30_000 },
  2024: { Calvert: 30_000, Cecil: 27_500, Dorchester: 32_000, "St. Mary's": 30_000 },
  2026: { Allegany: 32_000, Kent: 33_000 },
};

const IN_COUNTY_ORACLE_2025: Record<InCounty, number> = {
  Adams: 16_000,
  Allen: 15_900,
  Bartholomew: 17_500,
  Benton: 17_900,
  Blackford: 25_000,
  Boone: 17_000,
  Brown: 25_234,
  Carroll: 22_733,
  Cass: 29_500,
  Clark: 20_000,
  Clay: 23_500,
  Clinton: 26_500,
  Crawford: 16_500,
  Daviess: 15_000,
  Dearborn: 14_000,
  Decatur: 24_500,
  DeKalb: 21_300,
  Delaware: 15_000,
  Dubois: 12_000,
  Elkhart: 20_000,
  Fayette: 28_200,
  Floyd: 18_900,
  Fountain: 21_000,
  Franklin: 17_000,
  Fulton: 28_800,
  Gibson: 13_000,
  Grant: 25_500,
  Greene: 21_500,
  Hamilton: 11_000,
  Hancock: 19_400,
  Harrison: 10_000,
  Hendricks: 17_000,
  Henry: 20_200,
  Howard: 19_500,
  Huntington: 19_500,
  Jackson: 21_000,
  Jasper: 28_640,
  Jay: 25_000,
  Jefferson: 10_300,
  Jennings: 25_000,
  Johnson: 14_000,
  Knox: 17_000,
  Kosciusko: 10_000,
  LaGrange: 16_500,
  Lake: 15_000,
  LaPorte: 14_500,
  Lawrence: 17_500,
  Madison: 22_500,
  Marion: 20_200,
  Marshall: 12_500,
  Martin: 25_000,
  Miami: 25_400,
  Monroe: 21_400,
  Montgomery: 26_500,
  Morgan: 27_200,
  Newton: 10_000,
  Noble: 17_500,
  Ohio: 20_000,
  Orange: 17_500,
  Owen: 25_000,
  Parke: 26_500,
  Perry: 14_000,
  Pike: 12_000,
  Porter: 5_000,
  Posey: 14_500,
  Pulaski: 28_500,
  Putnam: 23_000,
  Randolph: 30_000,
  Ripley: 23_800,
  Rush: 21_500,
  "St. Joseph": 17_500,
  Scott: 21_600,
  Shelby: 16_000,
  Spencer: 8_000,
  Starke: 17_100,
  Steuben: 19_900,
  Sullivan: 17_000,
  Switzerland: 14_500,
  Tippecanoe: 12_800,
  Tipton: 26_000,
  Union: 20_000,
  Vanderburgh: 12_500,
  Vermillion: 15_000,
  Vigo: 20_000,
  Wabash: 29_000,
  Warren: 21_200,
  Warrick: 10_000,
  Washington: 20_000,
  Wayne: 12_500,
  Wells: 21_000,
  White: 23_200,
  Whitley: 16_829,
};

const IN_COUNTY_ORACLE_OVERRIDES: Partial<Record<TaxYear, Partial<Record<InCounty, number>>>> = {
  2022: {
    Adams: 16_240,
    Allen: 14_800,
    Blackford: 15_000,
    Boone: 15_500,
    Clinton: 24_500,
    Crawford: 10_000,
    Dearborn: 12_000,
    Decatur: 25_000,
    Fayette: 25_700,
    Floyd: 13_500,
    Fulton: 26_800,
    Gibson: 9_000,
    Greene: 19_500,
    Henry: 17_000,
    Howard: 17_500,
    Jay: 24_500,
    Jefferson: 9_000,
    Johnson: 12_500,
    Knox: 13_250,
    LaPorte: 10_750,
    Monroe: 15_175,
    Montgomery: 23_000,
    Ohio: 15_000,
    Perry: 18_100,
    Pike: 7_500,
    Posey: 12_500,
    Putnam: 21_000,
    Ripley: 13_800,
    Rush: 21_000,
    Steuben: 17_900,
    Switzerland: 12_500,
    Vanderburgh: 12_000,
  },
  2023: {
    Adams: 16_180,
    Allen: 14_800,
    Blackford: 15_000,
    Clinton: 25_000,
    Crawford: 10_000,
    Dearborn: 12_500,
    Decatur: 25_000,
    Fayette: 25_700,
    Floyd: 13_500,
    Fulton: 26_800,
    Gibson: 9_000,
    Henry: 17_250,
    Howard: 17_500,
    Jay: 24_500,
    Jefferson: 9_000,
    Monroe: 20_350,
    Ohio: 15_000,
    Pike: 7_500,
    Posey: 12_500,
    Putnam: 21_000,
    Ripley: 13_800,
    Rush: 21_000,
    Steuben: 17_900,
    Switzerland: 12_500,
    Vanderburgh: 12_125,
  },
  2024: {
    Decatur: 24_875,
    Fayette: 26_325,
    Floyd: 13_900,
    Fulton: 27_300,
    Gibson: 9_000,
    Henry: 18_550,
    Jay: 24_500,
    Monroe: 20_350,
    Rush: 21_000,
    Switzerland: 12_500,
  },
  2026: { Boone: 17_025, Carroll: 24_733, Grant: 27_500, Greene: 23_500, Howard: 23_500, Shelby: 17_000, Union: 27_500 },
};

const MCTMT_ZONE1_ORACLE: Record<TaxYear, bigint> = {
  2022: 3_400n,
  2023: 4_700n,
  2024: 6_000n,
  2025: 6_000n,
  2026: 6_000n,
};

function hasWarningCode(res: ReturnType<typeof calculateReturn>, code: string): boolean {
  return res.state.warnings.some((w) => w.code === code);
}

function mdOracleLocalTax(
  county: MdCounty,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  taxableCents: number,
  mode: RoundingMode,
): number {
  if (taxableCents <= 0) return 0;
  const large = filingStatus === "mfj" || filingStatus === "hoh";
  if (county === "Anne Arundel") {
    if (taxYear === 2022) return bigRational(taxableCents, 28_100n, 1_000_000n, mode);
    const edges = large ? [7_500_000, 48_000_000] : [5_000_000, 40_000_000];
    const rates = taxYear >= 2025 ? [27_000, 29_400, 32_000] : [27_000, 28_100, 32_000];
    return bigBrackets(taxableCents, edges, rates, mode);
  }
  if (county === "Frederick") {
    if (taxYear === 2022) return bigRational(taxableCents, 29_600n, 1_000_000n, mode);
    if (taxYear === 2023) {
      const rate2023 = taxableCents <= (large ? 10_000_000 : 5_000_000) ? 27_500 : 29_600;
      return bigRational(taxableCents, BigInt(rate2023), 1_000_000n, mode);
    }
    const edges = large ? [2_500_000, 10_000_000, 25_000_000] : [2_500_000, 5_000_000, 15_000_000];
    const rates = [22_500, 27_500, 29_600, 32_000];
    const rate = rates[edges.findIndex((edge) => taxableCents <= edge)] ?? 32_000;
    return bigRational(taxableCents, BigInt(rate), 1_000_000n, mode);
  }
  const rate = MD_FLAT_ORACLE_OVERRIDES[taxYear]?.[county] ?? MD_FLAT_ORACLE_2025[county];
  return bigRational(taxableCents, BigInt(rate), 1_000_000n, mode);
}

function inOracleCountyRate(county: InCounty, taxYear: TaxYear): number {
  return IN_COUNTY_ORACLE_OVERRIDES[taxYear]?.[county] ?? IN_COUNTY_ORACLE_2025[county];
}

function verifyMarylandLocalTaxOracle(): number {
  assert.equal(MD_COUNTIES.length, 24, "Maryland must expose all 24 jurisdictions (23 counties + Baltimore City)");
  let checks = 0;
  const flatCounties = MD_COUNTIES.filter((c): c is Exclude<MdCounty, "Anne Arundel" | "Frederick"> => c !== "Anne Arundel" && c !== "Frederick");
  assert.equal(flatCounties.length, 22);

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "MD",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 9_876_549, box2FedWithheldCents: 0, state: "MD", box17StateWithheldCents: 400_000 }],
      };
      const noCounty = calculateReturn(baseDraft);
      assert.equal(noCounty.state.localTaxCents, undefined, `MD omitted county localTaxCents ${taxYear}/${mode}`);
      assert.equal(hasWarningCode(noCounty, "MD_LOCAL_INCOME_TAX_NOT_INCLUDED"), true, `MD omitted county warning ${taxYear}/${mode}`);
      checks++;

      for (const county of flatCounties) {
        const res = calculateReturn({ ...baseDraft, mdCounty: county });
        const expectedLocal = mdOracleLocalTax(county, taxYear, "single", res.state.taxableIncomeCents, mode);
        assert.equal(res.state.localTaxCents, expectedLocal, `MD flat local tax ${county}/${taxYear}/${mode}`);
        assert.equal(res.state.totalTaxCents, noCounty.state.totalTaxCents + expectedLocal, `MD total tax ${county}/${taxYear}/${mode}`);
        assert.equal(hasWarningCode(res, "MD_LOCAL_INCOME_TAX_NOT_INCLUDED"), false, `MD county clears warning ${county}/${taxYear}/${mode}`);
        checks++;
      }

      for (const overrideCounty of [undefined, "Anne Arundel" as const]) {
        const overrideRate = 0.0315;
        const res = calculateReturn({ ...baseDraft, ...(overrideCounty ? { mdCounty: overrideCounty } : {}), mdLocalTaxRateOverride: overrideRate });
        const expectedOverride = bigRational(res.state.taxableIncomeCents, 31_500n, 1_000_000n, mode);
        assert.equal(res.state.localTaxCents, expectedOverride, `MD override local tax ${overrideCounty ?? "none"}/${taxYear}/${mode}`);
        assert.equal(res.state.totalTaxCents, noCounty.state.totalTaxCents + expectedOverride, `MD override total tax ${overrideCounty ?? "none"}/${taxYear}/${mode}`);
        assert.equal(hasWarningCode(res, "MD_LOCAL_INCOME_TAX_NOT_INCLUDED"), false);
        checks++;
      }
    }

    for (const filingStatus of ["single", "mfj", "hoh", "mfs"] as const) {
      for (const mode of MODES) {
        for (const wagesCents of [2_200_049, 4_500_051, 9_000_049, 28_000_051, 52_000_049]) {
          const baseDraft: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state: "MD",
            roundingMode: mode,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state: "MD", box17StateWithheldCents: 400_000 }],
          };
          const noCounty = calculateReturn(baseDraft);
          for (const county of ["Anne Arundel", "Frederick"] as const) {
            const res = calculateReturn({ ...baseDraft, mdCounty: county });
            const expectedLocal = mdOracleLocalTax(county, taxYear, filingStatus, res.state.taxableIncomeCents, mode);
            assert.equal(res.state.localTaxCents, expectedLocal, `MD graduated local tax ${county}/${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
            assert.equal(res.state.totalTaxCents, noCounty.state.totalTaxCents + expectedLocal, `MD graduated total ${county}/${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
            assert.equal(hasWarningCode(res, "MD_LOCAL_INCOME_TAX_NOT_INCLUDED"), false);
            checks++;
          }
        }
      }
    }
  }
  return checks;
}

function verifyIndianaCountyTaxOracle(): number {
  assert.equal(IN_COUNTIES.length, 92, "Indiana must expose all 92 counties");
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "IN",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 8_765_449, box2FedWithheldCents: 0, state: "IN", box17StateWithheldCents: 300_000 }],
      };
      const noCounty = calculateReturn(baseDraft);
      assert.equal(noCounty.state.localTaxCents, undefined, `IN omitted county localTaxCents ${taxYear}/${mode}`);
      assert.equal(hasWarningCode(noCounty, "IN_COUNTY_INCOME_TAX_NOT_INCLUDED"), true, `IN omitted county warning ${taxYear}/${mode}`);
      checks++;

      for (const county of IN_COUNTIES) {
        const res = calculateReturn({ ...baseDraft, inCounty: county });
        const rate = inOracleCountyRate(county, taxYear);
        const expectedLocal = bigRational(res.state.taxableIncomeCents, BigInt(rate), 1_000_000n, mode);
        assert.equal(res.state.localTaxCents, expectedLocal, `IN county local tax ${county}/${taxYear}/${mode}`);
        assert.equal(res.state.totalTaxCents, noCounty.state.totalTaxCents + expectedLocal, `IN county total tax ${county}/${taxYear}/${mode}`);
        assert.equal(hasWarningCode(res, "IN_COUNTY_INCOME_TAX_NOT_INCLUDED"), false, `IN county clears warning ${county}/${taxYear}/${mode}`);
        checks++;
      }

      for (const county of ["Marion", "Hamilton", "Randolph"] as const) {
        const pyNoCounty = calculateReturn({
          ...baseDraft,
          partYearStates: [{ state: "IN", residency: "part_year", apportionmentRatio: 0.5 }],
        });
        const pyCounty = calculateReturn({
          ...baseDraft,
          inCounty: county,
          partYearStates: [{ state: "IN", residency: "part_year", apportionmentRatio: 0.5 }],
        });
        const pyRowBase = pyNoCounty.stateReturns?.[0];
        const pyRowCounty = pyCounty.stateReturns?.[0];
        assert.ok(pyRowBase && pyRowCounty, `IN part-year rows ${county}/${taxYear}/${mode}`);
        const rate = inOracleCountyRate(county, taxYear);
        const expectedPyLocal = bigRational(pyRowCounty.taxableIncomeCents, BigInt(rate), 1_000_000n, mode);
        assert.equal(pyRowCounty.totalTaxCents, pyRowBase.totalTaxCents + expectedPyLocal, `IN part-year county tax ${county}/${taxYear}/${mode}`);
        checks++;
      }
    }
  }
  return checks;
}

function verifyNyMctmtOracle(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    const thresholdCents = taxYear >= 2026 ? 15_000_000 : 5_000_000;
    const zone1Rate = MCTMT_ZONE1_ORACLE[taxYear];
    const zone2Rate = 3_400n;
    const profits = [
      4_000_049,
      taxYear >= 2026 ? 16_242_500 : 5_414_100,
      taxYear >= 2026 ? 18_500_051 : 8_500_051,
      25_000_049,
    ];

    for (const mode of MODES) {
      for (const profitCents of profits) {
        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "NY",
          roundingMode: mode,
          scheduleCNetProfitCents: profitCents,
        };
        const netSeCents = bigRational(bigLine(profitCents, mode), 9_235n, 10_000n, mode);
        const above = netSeCents > thresholdCents;
        const noneRes = calculateReturn({ ...baseDraft, mctmtZone: "none" });
        const omittedRes = calculateReturn(baseDraft);
        const z1Res = calculateReturn({ ...baseDraft, mctmtZone: "zone1" });
        const z2Res = calculateReturn({ ...baseDraft, mctmtZone: "zone2" });

        assert.equal(noneRes.state.lines.find((l) => l.line === "54b"), undefined, `NY MCTMT none line 54b ${taxYear}/${mode}/${profitCents}`);
        assert.equal(hasWarningCode(noneRes, "NY_MCTMT_ZONE_REVIEW"), false, `NY MCTMT none warning ${taxYear}/${mode}/${profitCents}`);
        assert.equal(hasWarningCode(omittedRes, "NY_MCTMT_ZONE_REVIEW"), above, `NY MCTMT omitted warning ${taxYear}/${mode}/${profitCents}`);
        assert.equal(omittedRes.state.totalTaxCents, noneRes.state.totalTaxCents, `NY MCTMT omitted tax ${taxYear}/${mode}/${profitCents}`);

        const expectedZ1 = above ? bigRational(netSeCents, zone1Rate, 1_000_000n, mode) : 0;
        const expectedZ2 = above ? bigRational(netSeCents, zone2Rate, 1_000_000n, mode) : 0;
        assert.equal(z1Res.state.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedZ1, `NY MCTMT zone1 line 54b ${taxYear}/${mode}/${profitCents}`);
        assert.equal(z2Res.state.lines.find((l) => l.line === "54b")?.amountCents ?? 0, expectedZ2, `NY MCTMT zone2 line 54b ${taxYear}/${mode}/${profitCents}`);
        assert.equal(z1Res.state.totalTaxCents, noneRes.state.totalTaxCents + expectedZ1, `NY MCTMT zone1 total ${taxYear}/${mode}/${profitCents}`);
        assert.equal(z2Res.state.totalTaxCents, noneRes.state.totalTaxCents + expectedZ2, `NY MCTMT zone2 total ${taxYear}/${mode}/${profitCents}`);
        assert.equal(hasWarningCode(z1Res, "NY_MCTMT_ZONE_REVIEW"), false);
        assert.equal(hasWarningCode(z2Res, "NY_MCTMT_ZONE_REVIEW"), false);
        checks += 4;
      }

      const primaryProfit = taxYear >= 2026 ? 20_000_000 : 10_000_000;
      const spouseProfit = 3_000_000;
      const jointBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfj",
        state: "NY",
        roundingMode: mode,
        form1099Necs: [
          { id: "n1", owner: "primary", payer: "P1", box1NonemployeeCompensationCents: primaryProfit },
          { id: "n2", owner: "spouse", payer: "P2", box1NonemployeeCompensationCents: spouseProfit },
        ],
      };
      const jointNone = calculateReturn({ ...jointBase, mctmtZone: "none" });
      const jointZ1 = calculateReturn({ ...jointBase, mctmtZone: "zone1" });
      const jointZ2 = calculateReturn({ ...jointBase, mctmtZone: "zone2" });
      const primaryNetSe = bigRational(bigLine(primaryProfit, mode), 9_235n, 10_000n, mode);
      const expectedJointZ1 = bigRational(primaryNetSe, zone1Rate, 1_000_000n, mode);
      const expectedJointZ2 = bigRational(primaryNetSe, zone2Rate, 1_000_000n, mode);
      assert.equal(jointZ1.state.lines.find((l) => l.line === "54a")?.amountCents, primaryNetSe, `NY MCTMT joint per-spouse base ${taxYear}/${mode}`);
      assert.equal(jointZ1.state.lines.find((l) => l.line === "54b")?.amountCents, expectedJointZ1, `NY MCTMT joint zone1 ${taxYear}/${mode}`);
      assert.equal(jointZ2.state.lines.find((l) => l.line === "54b")?.amountCents, expectedJointZ2, `NY MCTMT joint zone2 ${taxYear}/${mode}`);
      assert.equal(jointZ1.state.totalTaxCents, jointNone.state.totalTaxCents + expectedJointZ1, `NY MCTMT joint zone1 total ${taxYear}/${mode}`);
      assert.equal(jointZ2.state.totalTaxCents, jointNone.state.totalTaxCents + expectedJointZ2, `NY MCTMT joint zone2 total ${taxYear}/${mode}`);
      checks += 2;
    }
  }
  return checks;
}

type NyOracleSchedule = "single" | "mfj" | "hoh";

const NYC_ORACLE_RATES: readonly number[] = [30_780, 37_620, 38_190, 38_760];
const NYC_ORACLE_EDGES_CENTS: Record<NyOracleSchedule, readonly number[]> = {
  single: [1_200_000, 2_500_000, 5_000_000],
  mfj: [2_160_000, 4_500_000, 9_000_000],
  hoh: [1_440_000, 3_000_000, 6_000_000],
};
const NYC_ORACLE_SCHEDULE_BASES_CENTS: Record<NyOracleSchedule, readonly number[]> = {
  single: [0, 36_900, 85_800, 181_300],
  mfj: [0, 66_500, 154_500, 326_400],
  hoh: [0, 44_300, 103_000, 217_600],
};
const NYC_ORACLE_SCHOOL_FIXED_CENTS: Record<FilingStatus, number> = {
  single: 6_300,
  hoh: 6_300,
  mfs: 6_300,
  mfj: 12_500,
};
const NYC_ORACLE_SCHOOL_RATE_PARAMS: Record<NyOracleSchedule, { thresholdCents: number; baseCents: number }> = {
  single: { thresholdCents: 1_200_000, baseCents: 2_100 },
  mfj: { thresholdCents: 2_160_000, baseCents: 3_700 },
  hoh: { thresholdCents: 1_440_000, baseCents: 2_500 },
};

function nyOracleScheduleFor(status: FilingStatus): NyOracleSchedule {
  if (status === "mfj") return "mfj";
  if (status === "hoh") return "hoh";
  return "single";
}

function nyOracleTableMidpointCents(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents < 1_300) return 650;
  if (taxableCents < 2_500) return 1_900;
  if (taxableCents < 5_000) return 3_750;
  return taxableCents - (taxableCents % 5_000) + 2_500;
}

function nycOracleTaxBeforeCredits(taxableCents: number, status: FilingStatus, mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  const sched = nyOracleScheduleFor(status);
  const edges = NYC_ORACLE_EDGES_CENTS[sched];
  if (taxableCents < 6_500_000) {
    return bigBrackets(nyOracleTableMidpointCents(taxableCents), edges, NYC_ORACLE_RATES, "wholeDollar");
  }
  const bases = NYC_ORACLE_SCHEDULE_BASES_CENTS[sched];
  let idx = edges.length;
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (edge !== undefined && taxableCents <= edge) {
      idx = i;
      break;
    }
  }
  const prevEdge = idx === 0 ? 0 : (edges[idx - 1] ?? 0);
  const base = bases[idx] ?? 0;
  const rate = NYC_ORACLE_RATES[idx] ?? 0;
  const scheduled = base + bigRational(taxableCents - prevEdge, BigInt(rate), 1_000_000n, "cents");
  return bigLine(scheduled, mode);
}

function nycOracleHouseholdCredit(status: FilingStatus, fedAgiCents: number, exemptions: number, primaryClaimable = false): number {
  if (primaryClaimable || status === "mfs") return 0;
  if (status === "single") {
    if (fedAgiCents <= 1_000_000) return 1_500;
    if (fedAgiCents <= 1_250_000) return 1_000;
    return 0;
  }
  const count = Math.max(1, exemptions);
  if (fedAgiCents <= 1_500_000) return count * 3_000;
  if (fedAgiCents <= 1_750_000) return count * 2_500;
  if (fedAgiCents <= 2_000_000) return count * 1_500;
  if (fedAgiCents <= 2_250_000) return count * 1_000;
  return 0;
}

function nycOracleSchoolCredits(
  status: FilingStatus,
  schoolIncomeCents: number,
  taxableCents: number,
  mode: RoundingMode,
  primaryClaimable = false,
): { fixedCents: number; rateReductionCents: number } {
  if (primaryClaimable) return { fixedCents: 0, rateReductionCents: 0 };
  const fixedCents = schoolIncomeCents <= 25_000_000 ? NYC_ORACLE_SCHOOL_FIXED_CENTS[status] : 0;
  if (schoolIncomeCents > 50_000_000 || taxableCents <= 0 || taxableCents > 50_000_000) {
    return { fixedCents, rateReductionCents: 0 };
  }
  const { thresholdCents, baseCents } = NYC_ORACLE_SCHOOL_RATE_PARAMS[nyOracleScheduleFor(status)];
  const rateReductionCents =
    taxableCents <= thresholdCents
      ? bigRational(taxableCents, 1_710n, 1_000_000n, mode)
      : baseCents + bigRational(taxableCents - thresholdCents, 2_280n, 1_000_000n, mode);
  return { fixedCents, rateReductionCents };
}

function nycOracleEitcNum(nyAgiCents: number): bigint {
  if (nyAgiCents < 500_000) return 1_500_000n;
  if (nyAgiCents < 750_000) return 1_500_000n - BigInt(nyAgiCents - 500_000);
  if (nyAgiCents < 1_500_000) return 1_250_000n;
  if (nyAgiCents < 1_750_000) return 1_250_000n - BigInt(nyAgiCents - 1_500_000);
  if (nyAgiCents < 2_000_000) return 1_000_000n;
  if (nyAgiCents < 2_250_000) return 1_000_000n - BigInt(nyAgiCents - 2_000_000);
  if (nyAgiCents < 4_000_000) return 750_000n;
  if (nyAgiCents < 4_250_000) return 750_000n - BigInt(nyAgiCents - 4_000_000);
  return 500_000n;
}

function lineAmount(res: ReturnType<typeof calculateReturn>, lineId: string): number {
  return res.state.lines.find((line) => line.line === lineId)?.amountCents ?? 0;
}

function verifyNycAndYonkersOracle(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      for (const mode of MODES) {
        for (const wagesCents of [1_100_049, 4_200_051, 9_500_049, 28_000_051, 56_000_049]) {
          const baseDraft: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state: "NY",
            roundingMode: mode,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state: "NY", box17StateWithheldCents: 200_000 }],
          };
          const nyOnly = calculateReturn(baseDraft);
          const nycRes = calculateReturn({ ...baseDraft, nyLocalResidency: { nycFullYearResident: true } });
          const yonkersRes = calculateReturn({ ...baseDraft, nyLocalResidency: { yonkersFullYearResident: true } });

          assert.equal(hasWarningCode(nyOnly, "NY_LOCAL_INCOME_TAX_NOT_INCLUDED"), true, `NY no-local warning ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(hasWarningCode(nycRes, "NY_LOCAL_INCOME_TAX_NOT_INCLUDED"), false, `NYC clears warning ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(hasWarningCode(yonkersRes, "NY_LOCAL_INCOME_TAX_NOT_INCLUDED"), false, `Yonkers clears warning ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);

          const taxable = nycRes.state.taxableIncomeCents;
          const expectedNycBefore = nycOracleTaxBeforeCredits(taxable, filingStatus, mode);
          const exemptions = filingStatus === "mfj" ? 2 : 1;
          const expectedHousehold = nycOracleHouseholdCredit(filingStatus, nycRes.federal.agiCents, exemptions);
          const expectedNetNyc = Math.max(0, expectedNycBefore - Math.min(expectedNycBefore, expectedHousehold));
          const expectedSchool = nycOracleSchoolCredits(filingStatus, nycRes.federal.agiCents, taxable, mode);

          assert.equal(lineAmount(nycRes, "47a"), expectedNycBefore, `NYC 47a ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(lineAmount(nycRes, "48"), expectedHousehold, `NYC 48 household ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(lineAmount(nycRes, "54"), expectedNetNyc, `NYC 54 net ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(lineAmount(nycRes, "69"), expectedSchool.fixedCents, `NYC 69 school fixed ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(lineAmount(nycRes, "69a"), expectedSchool.rateReductionCents, `NYC 69a school rate ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(nycRes.state.localTaxCents ?? 0, expectedNetNyc, `NYC localTaxCents ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);

          const nysLine46 = lineAmount(yonkersRes, "46");
          const yonkersBase = Math.max(
            0,
            nysLine46 - lineAmount(yonkersRes, "63") - lineAmount(yonkersRes, "64") - lineAmount(yonkersRes, "65") - lineAmount(yonkersRes, "68"),
          );
          const expectedYonkers = bigRational(yonkersBase, 1_675n, 10_000n, mode);
          assert.equal(lineAmount(yonkersRes, "55"), expectedYonkers, `Yonkers 55 ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(yonkersRes.state.localTaxCents ?? 0, expectedYonkers, `Yonkers localTaxCents ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          checks += 2;
        }
      }
    }

    for (const mode of MODES) {
      for (const agiWages of [620_049, 1_620_051, 2_120_049, 4_120_051]) {
        const eitcDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state: "NY",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: agiWages, box2FedWithheldCents: 0, state: "NY", box17StateWithheldCents: 0 }],
          earnedIncomeCredit: { qualifyingChildrenCount: 2 },
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [
              { age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
              { age: 5, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            ],
          },
          nyLocalResidency: { nycFullYearResident: true },
        };
        const res = calculateReturn(eitcDraft);
        const nyAgi = lineAmount(res, "33");
        const fedEitc = res.federal.earnedIncomeCreditCents ?? 0;
        const expectedNycEitc = fedEitc > 0 ? bigRational(fedEitc, nycOracleEitcNum(Math.max(0, nyAgi)), 5_000_000n, mode) : 0;
        assert.equal(lineAmount(res, "70"), expectedNycEitc, `NYC EITC line 70 ${taxYear}/${mode}/${agiWages}`);
        checks++;
      }

      for (const cdccWages of [2_200_049, 2_750_051, 3_200_049]) {
        const cdccBase: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state: "NY",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: cdccWages, box2FedWithheldCents: 0, state: "NY", box17StateWithheldCents: 0 }],
          dependentCareExpensesCents: 300_000,
          dependentCareQualifyingPersons: 1,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [{ age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
          },
        };
        const nyNoLocal = calculateReturn(cdccBase);
        const nycAllUnder4 = calculateReturn({ ...cdccBase, nyLocalResidency: { nycFullYearResident: true } });
        const nysCdcc = lineAmount(nyNoLocal, "64");
        const fedAgi = nycAllUnder4.federal.agiCents;
        const expectedNycCdcc =
          nysCdcc <= 0 || fedAgi > 3_000_000
            ? 0
            : fedAgi <= 2_500_000
              ? bigRational(nysCdcc, 75n, 100n, mode)
              : bigRational(nysCdcc, 3n * BigInt(3_000_000 - fedAgi), 2_000_000n, mode);
        assert.equal(lineAmount(nycAllUnder4, "64"), nysCdcc + expectedNycCdcc, `NYC CDCC all under-4 ${taxYear}/${mode}/${cdccWages}`);
        checks++;
      }

      const mixedBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "hoh",
        state: "NY",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 2_300_049, box2FedWithheldCents: 0, state: "NY", box17StateWithheldCents: 0 }],
        dependentCareExpensesCents: 400_000,
        dependentCareQualifyingPersons: 2,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [
            { age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            { age: 7, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
          ],
        },
      };
      const mixedNoSplit = calculateReturn({ ...mixedBase, nyLocalResidency: { nycFullYearResident: true } });
      assert.equal(hasWarningCode(mixedNoSplit, "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED"), true, `NYC CDCC mixed warning ${taxYear}/${mode}`);
      const mixedWithSplit = calculateReturn({
        ...mixedBase,
        nyLocalResidency: { nycFullYearResident: true, nycUnder4CareExpensesCents: 250_000 },
      });
      const mixedNysCdcc = lineAmount(calculateReturn(mixedBase), "64");
      const attributable = bigRational(mixedNysCdcc, 250_000n, 400_000n, mode);
      const expectedMixedNycCdcc = bigRational(attributable, 75n, 100n, mode);
      assert.equal(hasWarningCode(mixedWithSplit, "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED"), false, `NYC CDCC split clears warning ${taxYear}/${mode}`);
      assert.equal(lineAmount(mixedWithSplit, "64"), mixedNysCdcc + expectedMixedNycCdcc, `NYC CDCC explicit split ${taxYear}/${mode}`);
      checks += 2;

      const pyDraft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "NY",
        roundingMode: mode,
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "E",
            box1WagesCents: 8_400_049,
            box2FedWithheldCents: 0,
            state: "NY",
            box17StateWithheldCents: 300_000,
            box19NycWithheldCents: 100_000,
          },
        ],
      };
      const unsupportedWh = calculateReturn(pyDraft);
      assert.equal(hasWarningCode(unsupportedWh, "NY_LOCAL_WITHHOLDING_UNSUPPORTED"), true, `NY unsupported local withholding warning ${taxYear}/${mode}`);
      const nycPartYearRes = calculateReturn({
        ...pyDraft,
        nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 7 },
      });
      const nycPyTaxable = bigRational(nycPartYearRes.state.taxableIncomeCents, 7n, 12n, mode);
      const expectedPyNycTax = nycOracleTaxBeforeCredits(nycPyTaxable, "single", mode);
      const expectedPySchool = nycOracleSchoolCredits("single", nycPartYearRes.federal.agiCents, nycPyTaxable, mode);
      assert.equal(lineAmount(nycPartYearRes, "47"), nycPyTaxable, `NYC PY taxable ${taxYear}/${mode}`);
      assert.equal(lineAmount(nycPartYearRes, "54"), expectedPyNycTax, `NYC PY tax ${taxYear}/${mode}`);
      assert.equal(lineAmount(nycPartYearRes, "69"), 3_600, `NYC PY school fixed ${taxYear}/${mode}`);
      assert.equal(lineAmount(nycPartYearRes, "69a"), expectedPySchool.rateReductionCents, `NYC PY school rate ${taxYear}/${mode}`);

      const yonkersPartYearRes = calculateReturn({
        ...pyDraft,
        nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 5 },
      });
      const pyYonkersBase = bigRational(lineAmount(yonkersPartYearRes, "46"), 5n, 12n, mode);
      assert.equal(lineAmount(yonkersPartYearRes, "55"), bigRational(pyYonkersBase, 1_675n, 10_000n, mode), `Yonkers PY tax ${taxYear}/${mode}`);

      const yonkersOstcRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NY",
        roundingMode: mode,
        nyLocalResidency: { yonkersFullYearResident: true },
        w2s: [
          { id: "w1", owner: "primary", employer: "NYCo", box1WagesCents: 6_000_049, box2FedWithheldCents: 0, state: "NY", box17StateWithheldCents: 200_000 },
          { id: "w2", owner: "primary", employer: "NJCo", box1WagesCents: 4_000_051, box2FedWithheldCents: 0, state: "NJ", box17StateWithheldCents: 150_000 },
        ],
        partYearStates: [
          { state: "NY", residency: "full_year" },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 4_000_051 },
        ],
      });
      const nyRow = yonkersOstcRes.stateReturns?.find((row) => row.code === "NY");
      assert.ok(nyRow, `Expected NY row in Yonkers OSTC return ${taxYear}/${mode}`);
      const ostcCents = nyRow.otherStateTaxCreditCents ?? 0;
      assert.ok(ostcCents > 0, `Expected positive NY OSTC for Yonkers adjustment ${taxYear}/${mode}`);
      const rowLine = (id: string) => nyRow.lines.find((line) => line.line === id)?.amountCents ?? 0;
      const preOstcBase = Math.max(0, rowLine("46") - rowLine("63") - rowLine("64") - rowLine("65") - rowLine("68"));
      const expectedAdjYonkers = bigRational(Math.max(0, preOstcBase - ostcCents), 1_675n, 10_000n, mode);
      assert.equal(rowLine("55"), expectedAdjYonkers, `Yonkers OSTC-adjusted line 55 ${taxYear}/${mode}`);
      assert.equal(rowLine("58"), expectedAdjYonkers, `Yonkers OSTC-adjusted line 58 ${taxYear}/${mode}`);
      checks += 4;
    }
  }
  return checks;
}

function orLocalOracle(
  filingStatus: FilingStatus,
  taxableCents: number,
  metro: boolean,
  pfa: boolean,
  mode: RoundingMode,
): { metroShsCents: number; multnomahPfaCents: number; totalCents: number } {
  const high = filingStatus === "mfj" || filingStatus === "hoh";
  const lower = high ? 20_000_000 : 12_500_000;
  const upper = high ? 40_000_000 : 25_000_000;
  const overLower = Math.max(0, taxableCents - lower);
  const overUpper = Math.max(0, taxableCents - upper);
  const band = Math.min(overLower, upper - lower);
  const metroShsCents = metro ? bigRational(overLower, 1n, 100n, mode) : 0;
  const multnomahPfaCents = pfa
    ? bigRational(band, 15n, 1_000n, mode) + bigRational(overUpper, 30n, 1_000n, mode)
    : 0;
  return { metroShsCents, multnomahPfaCents, totalCents: metroShsCents + multnomahPfaCents };
}

function verifyOregonLocalTaxOracle(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      const high = filingStatus === "mfj" || filingStatus === "hoh";
      const wageLevels = high ? [18_000_049, 28_000_051, 48_000_049] : [11_000_049, 18_500_051, 32_000_049];
      for (const mode of MODES) {
        for (const wagesCents of wageLevels) {
          const baseDraft: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            state: "OR",
            roundingMode: mode,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state: "OR", box17StateWithheldCents: 500_000 }],
          };
          const unspecified = calculateReturn(baseDraft);
          const taxable = unspecified.state.taxableIncomeCents;
          const lower = high ? 20_000_000 : 12_500_000;
          assert.equal(unspecified.state.localTaxCents, undefined, `OR unspecified localTaxCents ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(hasWarningCode(unspecified, "OR_LOCAL_TAX_NOT_INCLUDED"), taxable > lower, `OR unspecified warning ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);

          const both = calculateReturn({
            ...baseDraft,
            orLocalResidency: { metroShsResident: true, multnomahPfaResident: true },
          });
          const expected = orLocalOracle(filingStatus, taxable, true, true, mode);
          assert.equal(lineAmount(both, "or-metro-shs"), expected.metroShsCents, `OR Metro SHS ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(lineAmount(both, "or-multnomah-pfa"), expected.multnomahPfaCents, `OR Multnomah PFA ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(lineAmount(both, "or-local-total"), expected.totalCents, `OR local total line ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(both.state.localTaxCents, expected.totalCents, `OR localTaxCents ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(both.state.totalTaxCents, unspecified.state.totalTaxCents, `OR state totalTaxCents excludes separate local ${taxYear}/${filingStatus}/${mode}/${wagesCents}`);
          assert.equal(hasWarningCode(both, "OR_LOCAL_TAX_NOT_INCLUDED"), false);
          assert.equal(hasWarningCode(both, "OR_LOCAL_TAX_SEPARATE_RETURN"), expected.totalCents > 0);
          assert.equal(hasWarningCode(both, "OR_MULTNOMAH_PFA_2026_RATE_REVIEW"), false);
          checks += 2;
        }
      }
    }

    for (const mode of MODES) {
      const pyRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "OR",
        roundingMode: mode,
        orLocalResidency: { metroShsResident: true, multnomahPfaResident: true },
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 45_000_049, box2FedWithheldCents: 0, state: "OR", box17StateWithheldCents: 500_000 }],
        partYearStates: [{ state: "OR", residency: "part_year", apportionmentRatio: 0.65 }],
      });
      const pyRow = pyRes.stateReturns?.[0];
      assert.ok(pyRow, `Expected OR part-year row ${taxYear}/${mode}`);
      const expectedPy = orLocalOracle("single", pyRow.taxableIncomeCents, true, true, mode);
      assert.equal(pyRow.localTaxCents, expectedPy.totalCents, `OR PY localTaxCents ${taxYear}/${mode}`);
      assert.equal(pyRow.lines.find((line) => line.line === "or-metro-shs")?.amountCents, expectedPy.metroShsCents, `OR PY Metro SHS ${taxYear}/${mode}`);
      assert.equal(pyRow.lines.find((line) => line.line === "or-multnomah-pfa")?.amountCents, expectedPy.multnomahPfaCents, `OR PY Multnomah PFA ${taxYear}/${mode}`);
      checks++;
    }
  }
  return checks;
}

export function verifyLocalTaxOracles(): number {
  return verifyMarylandLocalTaxOracle() +
    verifyIndianaCountyTaxOracle() +
    verifyNyMctmtOracle() +
    verifyNycAndYonkersOracle() +
    verifyOregonLocalTaxOracle() +
    verifyIowaLocalSurtaxOracle();
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyLocalTaxOracles();
  console.log(`Checked ${checks} local tax oracle cases`);
  console.log("RESULT ok");
}
