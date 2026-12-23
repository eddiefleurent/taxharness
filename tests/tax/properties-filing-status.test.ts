import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { STATUTORY_PARAMS_BY_STATUS, TAX_PARAMS, taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { directForeignTaxCreditCapCents } from "../../src/tax/credits.js";
import { calculateReturn, computeBracketTax, type TaxCalculationResult } from "../../src/tax/engine.js";
import { CALCULATED_STATES, NC_PARAMS } from "../../src/tax/states/index.js";
import { makeRandomReturn, ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const LEGACY_MFJ: Record<TaxYear, { std: number; edges: number[]; ltcg: [number, number]; qbi: [number, number]; nc: number }> = {
  2022: {
    std: 25_900,
    edges: [20_550, 83_550, 178_150, 340_100, 431_900, 647_850],
    ltcg: [83_350, 517_200],
    qbi: [340_100, 100_000],
    nc: 0.0499,
  },
  2023: {
    std: 27_700,
    edges: [22_000, 89_450, 190_750, 364_200, 462_500, 693_750],
    ltcg: [89_250, 553_850],
    qbi: [364_200, 100_000],
    nc: 0.0475,
  },
  2024: {
    std: 29_200,
    edges: [23_200, 94_300, 201_050, 383_900, 487_450, 731_200],
    ltcg: [94_050, 583_750],
    qbi: [383_900, 100_000],
    nc: 0.045,
  },
  2025: {
    std: 31_500,
    edges: [23_850, 96_950, 206_700, 394_600, 501_050, 751_600],
    ltcg: [96_700, 600_050],
    qbi: [394_600, 100_000],
    nc: 0.0425,
  },
  2026: {
    std: 32_200,
    edges: [24_800, 100_800, 211_400, 403_550, 512_450, 768_700],
    ltcg: [98_900, 613_700],
    qbi: [403_500, 150_000],
    nc: 0.0399,
  },
};

const REV_PROC_2025_32_EDGE_TAX: Record<FilingStatus, [number, number][]> = {
  mfj: [
    [24_800, 2_480],
    [100_800, 11_600],
    [211_400, 35_932],
    [403_550, 82_048],
    [512_450, 116_896],
    [768_700, 206_583.5],
  ],
  hoh: [
    [17_700, 1_770],
    [67_450, 7_740],
    [105_700, 16_155],
    [201_750, 39_207],
    [256_200, 56_631],
    [640_600, 191_171],
  ],
  single: [
    [12_400, 1_240],
    [50_400, 5_800],
    [105_700, 17_966],
    [201_775, 41_024],
    [256_225, 58_448],
    [640_600, 192_979.25],
  ],
  mfs: [
    [12_400, 1_240],
    [50_400, 5_800],
    [105_700, 17_966],
    [201_775, 41_024],
    [256_225, 58_448],
    [384_350, 103_291.75],
  ],
};

const REV_PROC_2025_32_AMOUNTS: Record<FilingStatus, { std: number; ltcg: [number, number]; qbi: [number, number] }> = {
  mfj: { std: 32_200, ltcg: [98_900, 613_700], qbi: [403_500, 150_000] },
  single: { std: 16_100, ltcg: [49_450, 545_500], qbi: [201_750, 75_000] },
  hoh: { std: 24_150, ltcg: [66_200, 579_600], qbi: [201_750, 75_000] },
  mfs: { std: 16_100, ltcg: [49_450, 306_850], qbi: [201_775, 75_000] },
};

const NC_STANDARD_DEDUCTION: Record<FilingStatus, number> = { single: 12_750, mfj: 25_500, hoh: 19_125, mfs: 12_750 };

const withStatus = (input: TaxReturnInputDraft, filingStatus: FilingStatus): TaxReturnInputDraft => ({
  ...input,
  filingStatus,
  w2s: filingStatus === "mfj" ? input.w2s : (input.w2s ?? []).map((w) => ({ ...w, owner: "primary" as const })),
  scheduleCOwner: filingStatus === "mfj" ? input.scheduleCOwner : "primary",
});

const randomStatusReturn = (rng: SeededRng): TaxReturnInputDraft => withStatus(makeRandomReturn(rng), rng.pick(FILING_STATUSES));

const wageOnly = (
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  ...extra,
});

function collectNumbers(value: unknown, path: string, out: [string, number][]): void {
  if (typeof value === "number") out.push([path, value]);
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) collectNumbers(v, `${path}.${k}`, out);
  }
}

const centsOutputs = (res: TaxCalculationResult): [string, number][] => {
  const out: [string, number][] = [];
  collectNumbers({ federal: res.federal, state: res.state }, "", out);
  return out.filter(([p]) => !p.endsWith("ncTaxRate") && !p.endsWith(".taxYear"));
};

describe("Filing-status parameter tables (2022–2026)", () => {
  it("keeps every MFJ federal and NC parameter identical to the pre-status MFJ-only table", () => {
    for (const year of TAX_YEARS) {
      const legacy = LEGACY_MFJ[year];
      const p = taxParamsFor(year, "mfj").federal;
      expect(p.standardDeductionCents).toBe(d(legacy.std));
      expect(p.ordinaryBrackets.slice(0, 6).map((b) => b.upToCents)).toEqual(legacy.edges.map(d));
      expect(p.ordinaryBrackets.map((b) => b.rate)).toEqual([0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37]);
      expect(p.ltcgBrackets.slice(0, 2).map((b) => b.upToCents)).toEqual(legacy.ltcg.map(d));
      expect([p.qbiThresholdCents, p.qbiPhaseInRangeCents]).toEqual(legacy.qbi.map(d));
      expect(p.niitThresholdCents).toBe(d(250_000));
      expect(p.additionalMedicareThresholdCents).toBe(d(250_000));
      expect(p.capitalLossDeductionLimitCents).toBe(d(3_000));
      expect(p.directForeignTaxCreditCapCents).toBe(d(600));
      expect(NC_PARAMS[year].flatRate).toBe(legacy.nc);
      expect(NC_PARAMS[year].standardDeductionCents.mfj).toBe(d(25_500));
    }
  });

  it("matches the Rev. Proc. 2025-32 tax at every 2026 bracket edge for all four statuses", () => {
    for (const status of FILING_STATUSES) {
      const brackets = taxParamsFor(2026, status).federal.ordinaryBrackets;
      expect(brackets.slice(0, 6).map((b) => b.upToCents)).toEqual(REV_PROC_2025_32_EDGE_TAX[status].map(([e]) => d(e)));
      for (const [edge, tax] of REV_PROC_2025_32_EDGE_TAX[status]) {
        expect(computeBracketTax(d(edge), brackets)).toBe(d(tax));
      }
    }
  });

  it("matches every published 2026 standard deduction, capital-gain threshold, and §199A amount per status", () => {
    for (const status of FILING_STATUSES) {
      const p = taxParamsFor(2026, status).federal;
      const expected = REV_PROC_2025_32_AMOUNTS[status];
      expect(p.standardDeductionCents).toBe(d(expected.std));
      expect(p.ltcgBrackets.slice(0, 2).map((b) => b.upToCents)).toEqual(expected.ltcg.map(d));
      expect([p.qbiThresholdCents, p.qbiPhaseInRangeCents]).toEqual(expected.qbi.map(d));
    }
    expect(TAX_PARAMS[2026].federal.oasdiWageBaseCents).toBe(d(184_500));
    expect(TAX_PARAMS[2026].federal.maxSocialSecurityTaxCents).toBe(d(11_439));
    expect(taxParamsFor(2026, "mfs").federal.qbiThresholdCents).toBe(d(201_775));
    expect(taxParamsFor(2026, "single").federal.qbiThresholdCents).toBe(d(201_750));
  });

  it("orders brackets, statutory limits, and deductions consistently for every status and year", () => {
    for (const year of TAX_YEARS) {
      const by = TAX_PARAMS[year].federal.byStatus;
      expect(by.mfj.standardDeductionCents).toBe(2 * by.single.standardDeductionCents);
      expect(by.mfs.standardDeductionCents).toBe(by.single.standardDeductionCents);
      expect(by.hoh.standardDeductionCents).toBeGreaterThan(by.single.standardDeductionCents);
      expect(by.hoh.standardDeductionCents).toBeLessThan(by.mfj.standardDeductionCents);
      for (const status of FILING_STATUSES) {
        const p = by[status];
        for (const list of [p.ordinaryBrackets, p.ltcgBrackets]) {
          expect(list.at(-1)!.upToCents).toBe(Number.POSITIVE_INFINITY);
          for (let i = 1; i < list.length; i++) {
            expect(list[i]!.upToCents).toBeGreaterThan(list[i - 1]!.upToCents);
            expect(list[i]!.rate).toBeGreaterThan(list[i - 1]!.rate);
          }
          for (const b of list.slice(0, -1)) expect(Number.isSafeInteger(b.upToCents)).toBe(true);
        }
        expect(p.qbiPhaseInRangeCents).toBe(
          p === by.mfj ? (year === 2026 ? d(150_000) : d(100_000)) : year === 2026 ? d(75_000) : d(50_000),
        );
        expect(NC_PARAMS[year].standardDeductionCents[status]).toBe(d(NC_STANDARD_DEDUCTION[status]));
      }
      for (let i = 0; i < 6; i++) {
        expect(by.mfs.ordinaryBrackets[i]!.upToCents).toBeLessThanOrEqual(by.single.ordinaryBrackets[i]!.upToCents);
        expect(by.mfj.ordinaryBrackets[i]!.upToCents).toBeGreaterThanOrEqual(by.single.ordinaryBrackets[i]!.upToCents);
      }
    }
    expect(STATUTORY_PARAMS_BY_STATUS.mfs.capitalLossDeductionLimitCents).toBe(150_000);
    expect(STATUTORY_PARAMS_BY_STATUS.mfs.niitThresholdCents).toBe(d(125_000));
    expect(STATUTORY_PARAMS_BY_STATUS.single.niitThresholdCents).toBe(d(200_000));
    expect(STATUTORY_PARAMS_BY_STATUS.hoh.additionalMedicareThresholdCents).toBe(d(200_000));
  });
});

describe("Filing-status engine properties", () => {
  it("FS-1: ordinary bracket tax is continuous and charges the adjacent marginal rates at each edge", () => {
    runProperty({
      name: "FS-1 Bracket Continuity",
      runs: 400,
      baseSeed: 0xf5_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        edgeIndex: rng.int(0, 5),
        deltaCents: rng.int(1, 1_000_000),
      }),
      check: ({ taxYear, status, edgeIndex, deltaCents }) => {
        const brackets = taxParamsFor(taxYear, status).federal.ordinaryBrackets;
        const edge = brackets[edgeIndex]!.upToCents;
        const room = Math.min(deltaCents, edge - (edgeIndex > 0 ? brackets[edgeIndex - 1]!.upToCents : 0));
        const at = computeBracketTax(edge, brackets);
        expect(Math.abs(computeBracketTax(edge + 1, brackets) - at)).toBeLessThanOrEqual(1);
        const above = computeBracketTax(edge + deltaCents, brackets) - at;
        expect(Math.abs(above - deltaCents * brackets[edgeIndex + 1]!.rate)).toBeLessThanOrEqual(1);
        const below = at - computeBracketTax(edge - room, brackets);
        expect(Math.abs(below - room * brackets[edgeIndex]!.rate)).toBeLessThanOrEqual(1);
      },
    });
  });

  it("FS-2: total federal tax never decreases when primary wages increase, for every status and rounding mode", () => {
    runProperty({
      name: "FS-2 Wage Monotonicity",
      runs: 400,
      baseSeed: 0xf5_0002,
      generate: (rng) => ({ input: randomStatusReturn(rng), extraCents: rng.cents(1, 400_000) }),
      check: ({ input, extraCents }) => {
        const base = calculateReturn(input);
        const more = calculateReturn({
          ...input,
          w2s: [
            ...(input.w2s ?? []),
            { id: "w2-extra", owner: "primary", employer: "Extra", box1WagesCents: extraCents, box2FedWithheldCents: 0 },
          ],
        });
        expect(more.federal.totalTaxCents).toBeGreaterThanOrEqual(base.federal.totalTaxCents);
        if (base.state.code === "NC" && more.state.code === "NC") {
          expect(more.state.totalTaxCents).toBeGreaterThanOrEqual(base.state.totalTaxCents);
        }
      },
    });
  });

  it("FS-3: wage-only income tax orders mfj <= hoh <= single <= mfs", () => {
    runProperty({
      name: "FS-3 Status Ordering",
      runs: 300,
      baseSeed: 0xf5_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.bool(0.3) ? rng.cents(100_000, 900_000) : rng.cents(0, 300_000),
      }),
      check: ({ taxYear, roundingMode, wages }) => {
        const tax = (s: FilingStatus): number => calculateReturn(wageOnly(taxYear, s, wages, { roundingMode })).federal.totalTaxCents;
        expect(tax("mfj")).toBeLessThanOrEqual(tax("hoh"));
        expect(tax("hoh")).toBeLessThanOrEqual(tax("single"));
        expect(tax("single")).toBeLessThanOrEqual(tax("mfs"));
      },
    });
  });

  it("FS-4: the capital loss deduction caps at $1,500 for mfs and $3,000 for every other status", () => {
    runProperty({
      name: "FS-4 Capital Loss Cap",
      runs: 300,
      baseSeed: 0xf5_0004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        lossCents: rng.cents(1, 50_000),
        term: rng.pick(["short", "long"] as const),
      }),
      check: ({ taxYear, status, roundingMode, lossCents, term }) => {
        const res = calculateReturn(
          wageOnly(taxYear, status, d(150_000), {
            roundingMode,
            capitalLots: [
              { id: "lot", source: "1099-b", broker: "B", description: "X", term, proceedsCents: 0, costBasisCents: lossCents },
            ],
          }),
        );
        const capCents = status === "mfs" ? 150_000 : 300_000;
        const sd = res.federal.scheduleD;
        expect(sd.allowableCapitalGainLossCents).toBe(Math.max(sd.combinedCapitalGainLossCents, -capCents));
        expect(sd.allowableCapitalGainLossCents).toBeGreaterThanOrEqual(-capCents);
        expect(sd.capitalLossCarryforwardCents).toBe(-sd.combinedCapitalGainLossCents + sd.allowableCapitalGainLossCents);
      },
    });
  });

  it("FS-5: the direct foreign tax credit caps at $600 mfj and $300 otherwise, and flags Form 1116 above the cap", () => {
    runProperty({
      name: "FS-5 FTC Cap",
      runs: 300,
      baseSeed: 0xf5_0005,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        foreignCents: rng.bool(0.3) ? rng.pick([29_999, 30_000, 30_001, 59_999, 60_000, 60_001]) : rng.int(0, 100_000),
      }),
      check: ({ taxYear, status, foreignCents }) => {
        const res = calculateReturn(
          wageOnly(taxYear, status, d(120_000), {
            form1099Divs: [{ id: "div", payer: "P", box1aOrdinaryDividendsCents: d(5_000), box7ForeignTaxPaidCents: foreignCents }],
          }),
        );
        const capCents = status === "mfj" ? 60_000 : 30_000;
        expect(directForeignTaxCreditCapCents(status)).toBe(capCents);
        expect(res.federal.foreignTaxCreditCents).toBe(Math.min(foreignCents, capCents));
        expect(res.invariants.some((v) => v.code === "FTC_FORM_1116_REQUIRED")).toBe(foreignCents > capCents);
      },
    });
  });

  it("FS-6: NIIT and Additional Medicare Tax start at the status threshold", () => {
    runProperty({
      name: "FS-6 Surtax Thresholds",
      runs: 300,
      baseSeed: 0xf5_0006,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        excessCents: rng.int(-2_000_000, 5_000_000),
        interestCents: rng.cents(0, 40_000),
      }),
      check: ({ taxYear, status, excessCents, interestCents }) => {
        const p = taxParamsFor(taxYear, status).federal;
        const wages = Math.max(0, p.additionalMedicareThresholdCents + excessCents);
        const res = calculateReturn(
          wageOnly(taxYear, status, wages, { form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: interestCents }] }),
        );
        const medicareBase = Math.max(0, wages - p.additionalMedicareThresholdCents);
        expect(res.federal.additionalMedicareTaxCents).toBe(Math.round(medicareBase * 0.009));
        const niitBase = Math.min(interestCents, Math.max(0, res.federal.agiCents - p.niitThresholdCents));
        expect(res.federal.niitCents).toBe(Math.round(niitBase * 0.038));
      },
    });
  });

  it("FS-7: state none returns the identical federal result with no state calculation", () => {
    runProperty({
      name: "FS-7 Federal-Only Isolation",
      runs: 300,
      baseSeed: 0xf5_0007,
      generate: randomStatusReturn,
      check: (input) => {
        const withNc = calculateReturn({ ...input, state: "NC" });
        const federalOnly = calculateReturn({ ...input, state: "none" });
        expect(federalOnly.federal).toEqual(withNc.federal);
        expect(federalOnly.invariants).toEqual(withNc.invariants);
        expect(federalOnly.state).toMatchObject({ code: "none", status: "federal_only", totalTaxCents: 0, lines: [] });
        expect(withNc.state.code).toBe("NC");
      },
    });
  });

  it("FS-8: NC D-400 uses the status standard deduction and an omitted state defaults to none", () => {
    runProperty({
      name: "FS-8 NC Status Deduction",
      runs: 300,
      baseSeed: 0xf5_0008,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), status: rng.pick(FILING_STATUSES), wages: rng.cents(0, 200_000) }),
      check: ({ taxYear, status, wages }) => {
        const omitted = calculateReturn(wageOnly(taxYear, status, wages));
        expect(omitted.filingStatus).toBe(status);
        expect(omitted.state).toMatchObject({ code: "none", status: "federal_only", totalTaxCents: 0 });
        const res = calculateReturn({ ...wageOnly(taxYear, status, wages), state: "NC" });
        expect(res.filingStatus).toBe(status);
        expect(res.state.code).toBe("NC");
        const stdCents = d(NC_STANDARD_DEDUCTION[status]);
        expect(res.state.lines.find((line) => line.line === "11")?.amountCents).toBe(stdCents);
        expect(res.state.taxableIncomeCents).toBe(Math.max(0, res.federal.agiCents - stdCents));
      },
    });
  });

  it("FS-9: every money output is a safe integer for all statuses, states, years, and rounding modes", () => {
    runProperty({
      name: "FS-9 Integer Cents",
      runs: 500,
      baseSeed: 0xf5_0009,
      generate: (rng) => ({ ...randomStatusReturn(rng), state: rng.pick(["none", "NC"] as const) }),
      check: (input) => {
        const res = calculateReturn(input);
        for (const [path, value] of centsOutputs(res)) {
          expect(Number.isSafeInteger(value), `${path}=${value}`).toBe(true);
        }
        if (input.roundingMode === "wholeDollar") {
          expect(res.federal.totalTaxCents % 100).toBe(0);
        }
      },
    });
  });

  it("FS-10: a non-joint return with spouse income warns, and an mfj return never does", () => {
    for (const status of FILING_STATUSES) {
      const res = calculateReturn(
        wageOnly(2025, status, d(50_000), {
          w2s: [{ id: "w2-s", owner: "spouse", employer: "E", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
        }),
      );
      expect(res.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(status !== "mfj");
    }
  });

  it("FS-11: spouse W-2s leave non-joint federal, state, and export amounts unchanged", () => {
    runProperty({
      name: "FS-11 Non-joint W-2 ownership",
      runs: 500,
      baseSeed: 0xf5_0011,
      generate: (rng) => {
        const state = rng.pick(["none", "NC", "NJ", "MO", "CA", ...CALCULATED_STATES] as const);
        const spouseW2s = Array.from({ length: 2 }, (_, index) => {
          const wages = rng.cents(125_000, 280_000);
          return {
            id: `w2-spouse-${index}`,
            employer: `Spouse employer ${index}`,
            owner: "spouse" as const,
            box1WagesCents: wages,
            box2FedWithheldCents: rng.cents(1_000, 15_000),
            box3SsWagesCents: d(125_000),
            socialSecurityTaxWithheldCents: d(7_750),
            box5MedicareWagesCents: wages,
            box6MedicareWithheldCents: Math.round(wages * 0.0145 + Math.max(0, wages - d(200_000)) * 0.009),
            state: index === 0 ? state : rng.pick([state, "GA", ""]),
            box17StateWithheldCents: rng.cents(1_000, 5_000),
          };
        });
        const baseline = { ...withStatus(makeRandomReturn(rng), rng.pick(["single", "hoh", "mfs"] as const)), state };
        const mixed = { ...baseline, w2s: rng.shuffle([...(baseline.w2s ?? []), ...spouseW2s]) };
        return { baseline, mixed };
      },
      check: ({ baseline, mixed }) => {
        const filerOnly = calculateReturn(baseline);
        const result = calculateReturn(mixed);
        expect(result.federal).toEqual(filerOnly.federal);
        expect(result.state).toEqual(filerOnly.state);
        expect(
          result.warnings
            .map((warning) => warning.code)
            .filter((code) => code !== "W2_STATE_MISSING")
            .sort(),
        ).toEqual(
          [
            ...filerOnly.warnings.map((warning) => warning.code).filter((code) => code !== "W2_STATE_MISSING"),
            "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
          ].sort(),
        );
        expect(mapForm1040Fields(mixed, result)).toEqual(mapForm1040Fields(baseline, filerOnly));
        expect(buildFilingTransferSheet(result)).toEqual(buildFilingTransferSheet(filerOnly));
      },
    });
  });

  it("FS-12: Form 1040 reports Box 2 and Additional Medicare withholding on separate lines", () => {
    runProperty({
      name: "FS-12 Form 1040 W-2 and Medicare withholding",
      runs: 100,
      baseSeed: 0xf5_0012,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: d(rng.int(101, 150) * 2_000),
        box2: rng.cents(15_000, 30_000),
        form1099: rng.cents(50, 100),
      }),
      check: ({ filingStatus, roundingMode, wages, box2, form1099 }) => {
        const additionalWithholding = ((wages - d(200_000)) * 9) / 1000;
        const input = wageOnly(2025, filingStatus, wages, {
          roundingMode,
          w2s: [
            {
              id: "w2-filer",
              employer: "Filer employer",
              owner: filingStatus === "mfj" ? "spouse" : "primary",
              box1WagesCents: wages,
              box2FedWithheldCents: box2,
              box5MedicareWagesCents: wages,
              box6MedicareWithheldCents: (wages * 145) / 10_000 + additionalWithholding,
              state: "NC",
            },
          ],
          form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: d(500), box4FedWithheldCents: form1099 }],
        });
        const result = calculateReturn(input);
        const fields = mapForm1040Fields(input, result).text;
        const fmt = (amount: number) => formatIrsDollarString(amount, roundingMode);
        expect(fields[FORM_1040_FIELDS.line1aWages]).toBe(fmt(wages));
        expect(fields[FORM_1040_FIELDS.line25aW2Withholding]).toBe(fmt(box2));
        expect(fields[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe(fmt(form1099));
        expect(fields[FORM_1040_FIELDS.line25cOtherWithholding]).toBe(fmt(additionalWithholding));
      },
    });
  });
});
