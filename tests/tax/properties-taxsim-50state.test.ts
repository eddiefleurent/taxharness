import { describe, expect, it } from "vitest";
import {
  classifyTaxsimDivergences,
  compareTaxsim,
  KNOWN_POST_2021_STATE_LAW_DELTAS,
  type TaxsimOutputRow,
  taxHarnessExpectation,
} from "../../scripts/taxsim/compare.js";
import { formatTaxsimCsv, mapToTaxsim, TAXSIM_STATE_CODES, validateTaxsimCsv } from "../../scripts/taxsim/mapper.js";
import { DEFAULT_TAXSIM_SWEEP_COUNT, generateTaxsimVectors } from "../../scripts/taxsim/vectors.js";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ALL_FILING_STATES, type FilingStateCode, NO_INCOME_TAX_STATES } from "../../src/tax/states/registry.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const SWEEP_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025];

function wageDraft(
  state: FilingStateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic LLC", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function capLot(id: string, gainCents: number, term: "short" | "long") {
  return {
    id,
    source: "1099-b" as const,
    broker: "Synthetic Broker",
    description: "Asset",
    term,
    proceedsCents: Math.max(0, gainCents),
    costBasisCents: Math.max(0, -gainCents),
  };
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
}

describe("50-state + DC TAXSIM-35 corpus, classifier, and cross-state invariants", () => {
  it("generates 459 eligible TAXSIM-35 vectors covering all 51 jurisdictions, 4 filing statuses, and 7 profiles", () => {
    const vectors = generateTaxsimVectors(20_260_101, DEFAULT_TAXSIM_SWEEP_COUNT);
    expect(vectors).toHaveLength(459);
    const rows = vectors.map((vector) => {
      const mapping = mapToTaxsim(vector.draft, vector.taxsimid);
      expect(mapping.eligible, `taxsimid=${vector.taxsimid}`).toBe(true);
      if (!mapping.eligible) throw new Error(mapping.reason);
      return mapping.row;
    });
    expect(validateTaxsimCsv(formatTaxsimCsv(rows), rows.length)).toEqual([]);
    expect(new Set(vectors.map((v) => v.stratum.state)).size).toBe(51);
    expect(new Set(vectors.map((v) => v.stratum.filingStatus))).toEqual(new Set(FILING_STATUSES));
    expect(new Set(vectors.map((v) => v.stratum.profile))).toEqual(
      new Set(["standard", "hoh_dependent", "ltcg", "high_income", "low_income", "mfj_dependents", "qbi_schedule_c"]),
    );
    const hohRow = rows.find((_, i) => vectors[i]!.stratum.filingStatus === "hoh")!;
    expect(hohRow.mstat).toBe(1);
    expect(hohRow.depx).toBe(1);
    expect(hohRow.age1).toBe(19);
  });

  it("classifies documented post-2021 law deltas while flagging unexpected PA/federal regressions as unclassified", () => {
    const vectors = generateTaxsimVectors(20_260_101, 102);
    const paVector = vectors.find((v) => v.stratum.state === "PA")!;
    const ncVector = vectors.find((v) => v.stratum.state === "NC")!;
    const paExp = taxHarnessExpectation(paVector.taxsimid, calculateReturn(paVector.draft));
    const ncExp = taxHarnessExpectation(ncVector.taxsimid, calculateReturn(ncVector.draft));
    const outputs: TaxsimOutputRow[] = [
      {
        taxsimid: paVector.taxsimid,
        year: paVector.stratum.taxYear,
        state: TAXSIM_STATE_CODES.PA!,
        fiitax: paExp.fiitax,
        siitax: (paExp.siitax ?? 0) + 125,
        v10: paExp.v10,
        v18: paExp.v18,
      },
      {
        taxsimid: ncVector.taxsimid,
        year: ncVector.stratum.taxYear,
        state: TAXSIM_STATE_CODES.NC!,
        fiitax: ncExp.fiitax,
        siitax: (ncExp.siitax ?? 0) + 300,
        v10: ncExp.v10,
        v18: ncExp.v18,
      },
    ];
    const comparison = compareTaxsim(outputs, [paExp, ncExp]);
    const report = classifyTaxsimDivergences(comparison.divergences, [paVector, ncVector], outputs, [paExp, ncExp]);
    expect(KNOWN_POST_2021_STATE_LAW_DELTAS.NC?.effectiveYear).toBe(2022);
    expect(report.byCategory.post_2021_law).toBe(1);
    expect(report.byCategory.unclassified).toBe(1);
    expect(report.unclassified[0]?.state).toBe("PA");
  });

  it("enforces zero-income sanity, non-negative safe cents, and wage monotonicity across all 51 jurisdictions (2022-2025)", () => {
    for (const state of ALL_FILING_STATES) {
      for (const taxYear of SWEEP_YEARS) {
        for (const filingStatus of FILING_STATUSES) {
          const zero = calculateReturn(wageDraft(state, taxYear, filingStatus, 0));
          expect(zero.state.taxableIncomeCents, `${state}/${taxYear}/${filingStatus}`).toBe(0);
          expect(zero.state.totalTaxCents, `${state}/${taxYear}/${filingStatus}`).toBe(0);
          expect(zero.invariants).toEqual([]);
        }
      }
    }
    runProperty({
      name: "51-jurisdiction monotonicity and non-negative safe cents",
      runs: 204,
      baseSeed: 0x51_0001,
      generate: (rng) => ({
        state: rng.pick(ALL_FILING_STATES),
        taxYear: rng.pick(SWEEP_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        lowWages: rng.cents(0, 400_000),
        deltaWages: rng.cents(1, 200_000),
      }),
      check: ({ state, taxYear, filingStatus, lowWages, deltaWages }) => {
        const low = calculateReturn(wageDraft(state, taxYear, filingStatus, lowWages));
        const high = calculateReturn(wageDraft(state, taxYear, filingStatus, lowWages + deltaWages));
        expect(Number.isSafeInteger(low.state.totalTaxCents)).toBe(true);
        expect(Number.isSafeInteger(high.state.totalTaxCents)).toBe(true);
        expect(low.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(high.state.totalTaxCents).toBeGreaterThanOrEqual(low.state.totalTaxCents);
        if (NO_INCOME_TAX_STATES.includes(state)) {
          expect(low.state.totalTaxCents).toBe(0);
          expect(high.state.totalTaxCents).toBe(0);
        }
      },
    });
  });
});

describe("Statutory state bug fixes pinned by generalized property tests", () => {
  it("KS: applies $4,000 MFS standard deduction in 2022-2023 (K.S.A. 79-32,119)", () => {
    runProperty({
      name: "KS 2022-2023 MFS $4,000 standard deduction",
      runs: 60,
      baseSeed: 0x51_0002,
      generate: (rng) => ({ taxYear: rng.pick([2022, 2023] as const), wages: rng.cents(15_000, 300_000) }),
      check: ({ taxYear, wages }) => {
        const mfs = calculateReturn(wageDraft("KS", taxYear, "mfs", wages));
        const single = calculateReturn(wageDraft("KS", taxYear, "single", wages));
        expect(lineCents(mfs, "3")).toBe(d(4_000));
        expect(lineCents(single, "3")).toBe(d(3_500));
        expect(single.state.taxableIncomeCents - mfs.state.taxableIncomeCents).toBe(d(500));
        expect(mfs.state.totalTaxCents).toBeLessThan(single.state.totalTaxCents);
      },
    });
  });

  it("matches Form 511 joint-column tax at the midpoints surrounding $14,400", () => {
    for (const [year, below, above] of [
      [2022, 328, 330],
      [2023, 328, 330],
      [2024, 306, 308],
      [2025, 306, 308],
      [2026, 218, 220],
    ] as const) {
      for (const [status, qss, offset] of [
        ["mfj", false, 14_700],
        ["hoh", false, 10_350],
        ["mfj", true, 13_700],
      ] as const) {
        for (const [income, expected] of [
          [14_375, below],
          [14_425, above],
        ] as const) {
          const { state } = calculateReturn(wageDraft("OK", year, status, d(income + offset), { qualifyingSurvivingSpouse: qss }));
          expect(state.taxableIncomeCents).toBe(d(income));
          const gross = state.lines.find((line) => line.line === "14g");
          expect(Math.round((gross?.amountCents ?? 0) / 100)).toBe(expected);
        }
      }
    }
  });

  it("uses the 2025 Arizona and Massachusetts instructions and Colorado single-return credit tables for federal QSS", () => {
    const qss = { qualifyingSurvivingSpouse: true, federalDependentCredits: { dependents: [{ age: 3, qualifyingChildUnder17: true }] } };
    const az = calculateReturn(wageDraft("AZ", 2025, "mfj", d(80_000), qss));
    expect(az.state.taxableIncomeCents).toBe(d(56_375));
    const ma = calculateReturn(wageDraft("MA", 2025, "mfj", d(80_000), qss));
    expect(ma.state.taxableIncomeCents).toBe(d(72_600));
    const co = calculateReturn(wageDraft("CO", 2025, "mfj", d(30_000), qss));
    expect(co.state.lines.find((line) => line.line === "CN 4")?.amountCents).toBe(d(600));
    expect(co.state.lines.find((line) => line.line === "32")?.amountCents).toBe(d(2_598));
  });

  it("OK: applies doubled joint brackets to Head of Household across 2022-2026 (68 O.S. 2355)", () => {
    runProperty({
      name: "OK HoH doubled brackets 2022-2026",
      runs: 80,
      baseSeed: 0x51_0003,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), taxable: rng.cents(15_000, 250_000) }),
      check: ({ taxYear, taxable }) => {
        const hoh = calculateReturn(wageDraft("OK", taxYear, "hoh", taxable + d(9_350) + d(1_000)));
        const mfj = calculateReturn(wageDraft("OK", taxYear, "mfj", taxable + d(12_700) + d(2_000)));
        const single = calculateReturn(wageDraft("OK", taxYear, "single", taxable + d(6_350) + d(1_000)));
        expect(hoh.state.taxableIncomeCents).toBe(taxable);
        expect(hoh.state.totalTaxCents).toBe(mfj.state.totalTaxCents);
        expect(hoh.state.totalTaxCents).toBeLessThan(single.state.totalTaxCents);
      },
    });
  });

  it("PA: taxes positive Schedule C and Schedule E income at 3.07% without cross-class loss offsets (72 P.S. 7303)", () => {
    runProperty({
      name: "PA Schedule C and Schedule E classes",
      runs: 80,
      baseSeed: 0x51_0004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(10_000, 200_000),
        schedC: rng.cents(-30_000, 80_000),
        schedE: rng.cents(-20_000, 60_000),
      }),
      check: ({ taxYear, filingStatus, wages, schedC, schedE }) => {
        const result = calculateReturn(
          wageDraft("PA", taxYear, filingStatus, wages, { scheduleCNetProfitCents: schedC, scheduleEOrdinaryIncomeCents: schedE }),
        );
        const expectedTaxable = wages + Math.max(0, schedC) + Math.max(0, schedE);
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(Math.round((expectedTaxable * 30_700) / 1_000_000));
      },
    });
  });

  it("AR: excludes 50% of net LTCG up to $10M and 100% over $10M (Ark. Code 26-51-815)", () => {
    runProperty({
      name: "AR 50% LTCG exclusion and $10M cap",
      runs: 60,
      baseSeed: 0x51_0005,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(30_000, 120_000),
        ltcg: rng.pick([rng.cents(5_000, 200_000), rng.cents(10_500_000, 12_000_000)]),
      }),
      check: ({ taxYear, filingStatus, wages, ltcg }) => {
        const withLtcg = calculateReturn(wageDraft("AR", taxYear, filingStatus, wages, { capitalLots: [capLot("lt", ltcg, "long")] }));
        const withStcg = calculateReturn(wageDraft("AR", taxYear, filingStatus, wages, { capitalLots: [capLot("st", ltcg, "short")] }));
        const expectedExemption = Math.round(Math.min(ltcg, d(10_000_000)) / 2) + Math.max(0, ltcg - d(10_000_000));
        expect(lineCents(withLtcg, "2b")).toBe(expectedExemption);
        expect(withStcg.state.taxableIncomeCents - withLtcg.state.taxableIncomeCents).toBe(expectedExemption);
        expect(withLtcg.state.totalTaxCents).toBeLessThan(withStcg.state.totalTaxCents);
      },
    });
  });

  it("SC: deducts 44% of net LTCG across 2022-2026 (S.C. Code 12-6-1150)", () => {
    runProperty({
      name: "SC 44% LTCG deduction",
      runs: 60,
      baseSeed: 0x51_0006,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(40_000, 150_000),
        ltcg: rng.cents(10_000, 200_000),
      }),
      check: ({ taxYear, filingStatus, wages, ltcg }) => {
        const withLtcg = calculateReturn(wageDraft("SC", taxYear, filingStatus, wages, { capitalLots: [capLot("lt", ltcg, "long")] }));
        const withStcg = calculateReturn(wageDraft("SC", taxYear, filingStatus, wages, { capitalLots: [capLot("st", ltcg, "short")] }));
        const expectedDeduction = Math.round((ltcg * 44) / 100);
        expect(lineCents(withLtcg, "2b")).toBe(expectedDeduction);
        expect(withStcg.state.taxableIncomeCents - withLtcg.state.taxableIncomeCents).toBe(expectedDeduction);
        expect(withLtcg.state.totalTaxCents).toBeLessThan(withStcg.state.totalTaxCents);
      },
    });
  });

  it("WI: excludes 30% of net LTCG before sliding-scale deduction across 2022-2026 (Wis. Stat. 71.05(6)(b)9)", () => {
    runProperty({
      name: "WI 30% LTCG exclusion",
      runs: 60,
      baseSeed: 0x51_0007,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(40_000, 150_000),
        ltcg: rng.cents(10_000, 200_000),
      }),
      check: ({ taxYear, filingStatus, wages, ltcg }) => {
        const withLtcg = calculateReturn(wageDraft("WI", taxYear, filingStatus, wages, { capitalLots: [capLot("lt", ltcg, "long")] }));
        const withStcg = calculateReturn(wageDraft("WI", taxYear, filingStatus, wages, { capitalLots: [capLot("st", ltcg, "short")] }));
        const expectedExclusion = Math.round((ltcg * 30) / 100);
        expect(lineCents(withLtcg, "4b")).toBe(expectedExclusion);
        expect(withLtcg.state.totalTaxCents).toBeLessThan(withStcg.state.totalTaxCents);
      },
    });
  });

  it("ND: applies 2022 HB 1515 credit ($350/$700) and 40% qualified dividend exclusion across 2022-2026", () => {
    runProperty({
      name: "ND 2022 relief credit and 40% qualified dividend exclusion",
      runs: 80,
      baseSeed: 0x51_0008,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(80_000, 250_000),
        qdiv: rng.cents(5_000, 60_000),
      }),
      check: ({ taxYear, filingStatus, wages, qdiv }) => {
        const withQdiv = calculateReturn(
          wageDraft("ND", taxYear, filingStatus, wages, {
            form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: qdiv, box1bQualifiedDividendsCents: qdiv }],
          }),
        );
        const withOrdDiv = calculateReturn(
          wageDraft("ND", taxYear, filingStatus, wages, {
            form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: qdiv, box1bQualifiedDividendsCents: 0 }],
          }),
        );
        const expectedQdivExcl = Math.round((qdiv * 40) / 100);
        expect(lineCents(withQdiv, "13")).toBe(expectedQdivExcl);
        expect(withOrdDiv.state.taxableIncomeCents - withQdiv.state.taxableIncomeCents).toBe(expectedQdivExcl);
        if (taxYear === 2022) {
          expect(lineCents(withQdiv, "20")).toBe(filingStatus === "mfj" ? d(700) : d(350));
        } else {
          expect(lineCents(withQdiv, "20")).toBe(0);
        }
      },
    });
  });

  it("ME: phases out personal exemptions linearly above statutory thresholds across 2022-2026 (36 M.R.S. 5126-A)", () => {
    const starts: Record<TaxYear, Record<FilingStatus, number>> = {
      2022: { single: 28_620_000, hoh: 31_480_000, mfj: 34_340_000, mfs: 17_170_000 },
      2023: { single: 30_515_000, hoh: 33_565_000, mfj: 36_610_000, mfs: 18_305_000 },
      2024: { single: 32_390_000, hoh: 35_630_000, mfj: 38_865_000, mfs: 19_432_500 },
      2025: { single: 33_345_000, hoh: 36_675_000, mfj: 40_010_000, mfs: 20_005_000 },
      2026: { single: 34_100_000, hoh: 37_505_000, mfj: 40_915_000, mfs: 20_457_500 },
    };
    for (const taxYear of TAX_YEARS) {
      for (const status of FILING_STATUSES) {
        const start = starts[taxYear][status];
        const width = status === "mfs" ? 6_250_000 : 12_500_000;
        const atStart = lineCents(calculateReturn(wageDraft("ME", taxYear, status, start)), "3");
        const mid = lineCents(calculateReturn(wageDraft("ME", taxYear, status, start + width / 2)), "3");
        const above = lineCents(calculateReturn(wageDraft("ME", taxYear, status, start + width)), "3");
        expect(atStart).toBeGreaterThan(0);
        expect(mid).toBe(Math.round(atStart / 2));
        expect(above).toBe(0);
      }
    }
  });

  it("NM: deducts greater of $1,000 or 40% of net LTCG in 2022-2024 and up to $2,500 in 2025-2026 (NMSA 7-2-34)", () => {
    runProperty({
      name: "NM capital gain deduction 2022-2026",
      runs: 80,
      baseSeed: 0x51_0009,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(50_000, 150_000),
        ltcg: rng.pick([rng.cents(200, 900), rng.cents(1_500, 2_400), rng.cents(10_000, 150_000)]),
      }),
      check: ({ taxYear, filingStatus, wages, ltcg }) => {
        const result = calculateReturn(wageDraft("NM", taxYear, filingStatus, wages, { capitalLots: [capLot("lt", ltcg, "long")] }));
        const rawExpected = taxYear <= 2024 ? Math.min(ltcg, Math.max(d(1_000), Math.round((ltcg * 40) / 100))) : Math.min(ltcg, d(2_500));
        const expected = filingStatus === "mfs" ? Math.round(rawExpected / 2) : rawExpected;
        expect(lineCents(result, "CG")).toBe(expected);
        expect(result.warnings.some((w) => String(w.code) === "NM_CAPITAL_GAINS_DEDUCTION_NOT_MODELED")).toBe(false);
      },
    });
  });

  it("MT: applies 2% capital gains credit in 2022-2023 and 3.0%/4.1% LTCG rates in 2024-2026", () => {
    runProperty({
      name: "MT capital gains credit and preferential rates",
      runs: 80,
      baseSeed: 0x51_000a,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(15_000, 120_000),
        ltcg: rng.cents(10_000, 150_000),
      }),
      check: ({ taxYear, filingStatus, wages, ltcg }) => {
        const withLtcg = calculateReturn(wageDraft("MT", taxYear, filingStatus, wages, { capitalLots: [capLot("lt", ltcg, "long")] }));
        const withStcg = calculateReturn(wageDraft("MT", taxYear, filingStatus, wages, { capitalLots: [capLot("st", ltcg, "short")] }));
        expect(withLtcg.state.totalTaxCents).toBeLessThan(withStcg.state.totalTaxCents);
        if (taxYear <= 2023) {
          const expectedCredit = Math.min(withStcg.state.totalTaxCents, Math.round((ltcg * 20_000) / 1_000_000));
          expect(lineCents(withLtcg, "CG")).toBe(expectedCredit);
          expect(withStcg.state.totalTaxCents - withLtcg.state.totalTaxCents).toBe(expectedCredit);
        } else {
          const base = calculateReturn(wageDraft("MT", taxYear, filingStatus, wages));
          const delta = withLtcg.state.totalTaxCents - base.state.totalTaxCents;
          expect(delta).toBeGreaterThanOrEqual(0);
          expect(delta).toBeLessThanOrEqual(Math.ceil((ltcg * 41_000) / 1_000_000) + 1);
          if (base.state.taxableIncomeCents > 0) {
            expect(delta).toBeGreaterThanOrEqual(Math.floor((ltcg * 30_000) / 1_000_000) - 1);
          }
        }
      },
    });
    const lowBracket = calculateReturn(wageDraft("MT", 2025, "single", d(15_000), { capitalLots: [capLot("lt", d(20_000), "long")] }));
    expect(lowBracket.state.taxableIncomeCents).toBe(d(19_250));
    expect(lowBracket.state.totalTaxCents).toBe(57_750);
    const highBase = calculateReturn(wageDraft("MT", 2025, "single", d(50_000)));
    const highWithLtcg = calculateReturn(wageDraft("MT", 2025, "single", d(50_000), { capitalLots: [capLot("lt", d(20_000), "long")] }));
    expect(highWithLtcg.state.totalTaxCents - highBase.state.totalTaxCents).toBe(82_000);
  });

  it("VT: excludes min(netLtcg, $5,000, 40% of federal taxable income) across 2022-2026 (32 V.S.A. 5811)", () => {
    runProperty({
      name: "VT $5,000 flat capital gain exclusion",
      runs: 60,
      baseSeed: 0x51_000b,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(10_000, 120_000),
        ltcg: rng.cents(1_000, 80_000),
      }),
      check: ({ taxYear, filingStatus, wages, ltcg }) => {
        const result = calculateReturn(wageDraft("VT", taxYear, filingStatus, wages, { capitalLots: [capLot("lt", ltcg, "long")] }));
        const cap = Math.round((Math.max(0, result.federal.taxableIncomeCents) * 40) / 100);
        const expected = Math.min(ltcg, d(5_000), cap);
        expect(lineCents(result, "6")).toBe(expected);
      },
    });
  });

  it("CA, MD, NJ, NY, VA: exempt mutual-fund U.S. Treasury dividends (31 U.S.C. 3124(a))", () => {
    const big5 = ["CA", "MD", "NJ", "NY", "VA"] as const;
    runProperty({
      name: "Big-5 mutual-fund U.S. Treasury dividend exemption",
      runs: 80,
      baseSeed: 0x51_000c,
      generate: (rng) => ({
        state: rng.pick(big5),
        taxYear: rng.pick(SWEEP_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.cents(40_000, 150_000),
        treasuryDiv: rng.cents(5_000, 40_000),
      }),
      check: ({ state, taxYear, filingStatus, wages, treasuryDiv }) => {
        const exempt = calculateReturn(
          wageDraft(state, taxYear, filingStatus, wages, {
            form1099Divs: [
              {
                id: "d1",
                payer: "Treasury Fund",
                box1aOrdinaryDividendsCents: treasuryDiv,
                box1bQualifiedDividendsCents: 0,
                usTreasuryDividendCents: treasuryDiv,
              },
            ],
          }),
        );
        const ordinary = calculateReturn(
          wageDraft(state, taxYear, filingStatus, wages, {
            form1099Divs: [
              {
                id: "d1",
                payer: "Corp Fund",
                box1aOrdinaryDividendsCents: treasuryDiv,
                box1bQualifiedDividendsCents: 0,
                usTreasuryDividendCents: 0,
              },
            ],
          }),
        );
        const plain = calculateReturn(wageDraft(state, taxYear, filingStatus, wages));
        expect(exempt.state.taxableIncomeCents).toBe(plain.state.taxableIncomeCents);
        expect(exempt.state.totalTaxCents).toBeLessThan(ordinary.state.totalTaxCents);
      },
    });
  });
});
