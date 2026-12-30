import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { PROVISIONAL_2026_PARAMS, unconfirmedProvisionalParamsFor } from "../../src/tax/states/provisional-params.js";

const AR_2026_STD_PER_FILER = 2_540;

const AR_2026_PUBLISHED_REGULAR_TABLE_SPOTS = [
  { taxableDollars: 5_799, expectedLine6Cents: 0 },
  { taxableDollars: 11_499, expectedLine6Cents: 11_300 },
  { taxableDollars: 16_499, expectedLine6Cents: 26_300 },
  { taxableDollars: 27_199, expectedLine6Cents: 62_600 },
  { taxableDollars: 50_000, expectedLine6Cents: 147_300 },
  { taxableDollars: 75_000, expectedLine6Cents: 239_800 },
  { taxableDollars: 75_001, expectedLine6Cents: 239_800 },
  { taxableDollars: 97_500, expectedLine6Cents: 322_700 },
  { taxableDollars: 97_551, expectedLine6Cents: 323_800 },
  { taxableDollars: 99_051, expectedLine6Cents: 344_300 },
  { taxableDollars: 100_451, expectedLine6Cents: 363_500 },
  { taxableDollars: 100_500, expectedLine6Cents: 363_500 },
  { taxableDollars: 120_000, expectedLine6Cents: 435_650 },
] as const;

const AR_2026_PUBLISHED_ADDITIONAL_CREDIT_SPOTS = [
  { taxableDollars: 27_300, expectedCreditCents: d(29 + 60) },
  { taxableDollars: 27_301, expectedCreditCents: d(29 + 55) },
  { taxableDollars: 27_800, expectedCreditCents: d(29 + 35) },
  { taxableDollars: 28_301, expectedCreditCents: d(29 + 5) },
  { taxableDollars: 28_401, expectedCreditCents: d(29) },
] as const;

const AR_2026_PUBLISHED_LOW_INCOME_SPOTS = [
  { filingStatus: "single" as const, deps: 0, wagesDollars: 15_082, expectedNetTaxCents: 0 },
  { filingStatus: "single" as const, deps: 0, wagesDollars: 15_100, expectedNetTaxCents: 0 },
  { filingStatus: "single" as const, deps: 0, wagesDollars: 16_500, expectedNetTaxCents: d(127 - 89) },
  { filingStatus: "single" as const, deps: 0, wagesDollars: 18_000, expectedNetTaxCents: d(232 - 89) },
  { filingStatus: "hoh" as const, deps: 1, wagesDollars: 21_445, expectedNetTaxCents: 0 },
  { filingStatus: "hoh" as const, deps: 1, wagesDollars: 23_800, expectedNetTaxCents: d(286 - 147) },
  { filingStatus: "hoh" as const, deps: 1, wagesDollars: 26_100, expectedNetTaxCents: d(502 - 147) },
  { filingStatus: "hoh" as const, deps: 2, wagesDollars: 25_562, expectedNetTaxCents: 0 },
  { filingStatus: "hoh" as const, deps: 2, wagesDollars: 29_900, expectedNetTaxCents: d(630 - 116) },
  { filingStatus: "mfj" as const, deps: 1, wagesDollars: 25_436, expectedNetTaxCents: 0 },
  { filingStatus: "mfj" as const, deps: 1, wagesDollars: 28_000, expectedNetTaxCents: d(351 - 137) },
  { filingStatus: "mfj" as const, deps: 2, wagesDollars: 30_613, expectedNetTaxCents: 0 },
  { filingStatus: "mfj" as const, deps: 2, wagesDollars: 37_200, expectedNetTaxCents: d(806 - 116) },
] as const;

const CA_2026_PUBLISHED_FTB3514_SPOTS = [
  { children: 0 as const, wagesDollars: 25, expectedCalEitcCents: 200, expectedYctcCents: 0 },
  { children: 0 as const, wagesDollars: 4_800, expectedCalEitcCents: 31_100, expectedYctcCents: 0 },
  { children: 0 as const, wagesDollars: 4_850, expectedCalEitcCents: 31_300, expectedYctcCents: 0 },
  { children: 0 as const, wagesDollars: 15_000, expectedCalEitcCents: 17_500, expectedYctcCents: 0 },
  { children: 0 as const, wagesDollars: 34_050, expectedCalEitcCents: 100, expectedYctcCents: 0 },
  { children: 0 as const, wagesDollars: 34_051, expectedCalEitcCents: 0, expectedYctcCents: 0 },
  { children: 1 as const, wagesDollars: 7_250, expectedCalEitcCents: 208_800, expectedYctcCents: 122_900 },
  { children: 1 as const, wagesDollars: 28_357, expectedCalEitcCents: 17_000, expectedYctcCents: 122_900 },
  { children: 1 as const, wagesDollars: 30_000, expectedCalEitcCents: 12_100, expectedYctcCents: 87_400 },
  { children: 1 as const, wagesDollars: 34_050, expectedCalEitcCents: 100, expectedYctcCents: 100 },
  { children: 1 as const, wagesDollars: 34_051, expectedCalEitcCents: 0, expectedYctcCents: 0 },
  { children: 2 as const, wagesDollars: 10_150, expectedCalEitcCents: 344_300, expectedYctcCents: 122_900 },
  { children: 2 as const, wagesDollars: 34_050, expectedCalEitcCents: 100, expectedYctcCents: 100 },
  { children: 3 as const, wagesDollars: 10_150, expectedCalEitcCents: 387_300, expectedYctcCents: 122_900 },
  { children: 3 as const, wagesDollars: 34_050, expectedCalEitcCents: 100, expectedYctcCents: 100 },
] as const;

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
}

function arDraft(filingStatus: FilingStatus, wagesDollars: number, deps = 0): TaxReturnInputDraft {
  const dependents = Array.from({ length: deps }, (_, idx) => ({
    age: 8 + idx,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
  return {
    taxYear: 2026,
    state: "AR",
    filingStatus,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Co",
        state: "AR",
        box1WagesCents: d(wagesDollars),
        box2FedWithheldCents: d(Math.ceil(wagesDollars * 0.25)),
      },
    ],
    earnedIncomeCredit: { qualifyingChildrenCount: deps, meetsAgeAndResidencyRules: false },
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
  };
}

function caDraft(children: 0 | 1 | 2 | 3, wagesDollars: number): TaxReturnInputDraft {
  const dependents = Array.from({ length: children }, (_, idx) => ({
    age: idx === 0 ? 3 : 8 + idx,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
  return {
    taxYear: 2026,
    state: "CA",
    filingStatus: children > 0 ? "hoh" : "single",
    roundingMode: "wholeDollar",
    primaryAge: 35,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Co",
        state: "CA",
        box1WagesCents: d(wagesDollars),
        box2FedWithheldCents: d(Math.ceil(wagesDollars * 0.25)),
      },
    ],
    earnedIncomeCredit: { qualifyingChildrenCount: children, meetsAgeAndResidencyRules: false },
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
  };
}

describe("2026 AR and CA confirmed parameter promotions", () => {
  it("registers all four AR and CA 2026 entries as confirmed with official .gov citations and leaves zero unconfirmed entries", () => {
    const promoted = [
      { code: "AR_TAX_TABLES_2026_ESTIMATE", urlPrefix: "https://www.dfa.arkansas.gov/" },
      { code: "AR_LOW_INCOME_TABLE_2026_ESTIMATE", urlPrefix: "https://www.dfa.arkansas.gov/" },
      { code: "AR_ADDITIONAL_CREDIT_2026_ESTIMATE", urlPrefix: "https://www.dfa.arkansas.gov/" },
      { code: "CA_CALEITC_YCTC_2026_ESTIMATE", urlPrefix: "https://www.ftb.ca.gov/" },
    ] as const;
    for (const { code, urlPrefix } of promoted) {
      const entry = PROVISIONAL_2026_PARAMS[code];
      expect(entry.status).toBe("confirmed");
      expect(entry.sourceCitation).toContain(urlPrefix);
      expect(entry.publicationTitle?.length ?? 0).toBeGreaterThan(0);
      expect(entry.verifiedDate).toBe("2026-12-30");
    }
    expect(unconfirmedProvisionalParamsFor("AR", 2026)).toEqual([]);
    expect(unconfirmedProvisionalParamsFor("CA", 2026)).toEqual([]);
  });

  it("matches published 2026 Form AR1000F regular tax table, additional credit, and low-income table spot checks", () => {
    for (const spot of AR_2026_PUBLISHED_REGULAR_TABLE_SPOTS) {
      const result = calculateReturn({ ...arDraft("single", spot.taxableDollars + AR_2026_STD_PER_FILER), roundingMode: "cents" });
      expect(result.invariants).toEqual([]);
      expect(result.state.taxableIncomeCents).toBe(d(spot.taxableDollars));
      expect(lineAmount(result, "6")).toBe(spot.expectedLine6Cents);
    }

    for (const spot of AR_2026_PUBLISHED_ADDITIONAL_CREDIT_SPOTS) {
      const result = calculateReturn(arDraft("single", spot.taxableDollars + AR_2026_STD_PER_FILER));
      expect(result.invariants).toEqual([]);
      expect(lineAmount(result, "7")).toBe(spot.expectedCreditCents);
    }

    for (const spot of AR_2026_PUBLISHED_LOW_INCOME_SPOTS) {
      const result = calculateReturn(arDraft(spot.filingStatus, spot.wagesDollars, spot.deps));
      expect(result.invariants).toEqual([]);
      expect(result.state.totalTaxCents).toBeLessThanOrEqual(spot.expectedNetTaxCents);
      const codes = result.state.warnings.map((w) => w.code);
      expect(codes).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");
      expect(codes).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
      expect(codes).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
    }
  });

  it("matches published 2026 Form FTB 3514 CalEITC $50-band table and YCTC worksheet spot checks", () => {
    for (const spot of CA_2026_PUBLISHED_FTB3514_SPOTS) {
      const draft = caDraft(spot.children, spot.wagesDollars);
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(lineAmount(result, "75")).toBe(spot.expectedCalEitcCents);
      expect(lineAmount(result, "76")).toBe(spot.expectedYctcCents);
      expect(result.state.warnings.map((w) => w.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
    }
  });

  it("property: 2026 AR regular tax is monotone, $100-band stepped below $100,500, 3.7% marginal above $100,500, with zero provisional warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "hoh", "mfs"),
        fc.integer({ min: 19_000, max: 145_000 }),
        fc.integer({ min: 100, max: 15_000 }),
        async (filingStatus, wagesDollars, deltaDollars) => {
          const deps = filingStatus === "hoh" ? 1 : 0;
          const baseDraft = arDraft(filingStatus, wagesDollars, deps);
          const higherDraft = arDraft(filingStatus, wagesDollars + deltaDollars, deps);
          const base = calculateReturn(baseDraft);
          const higher = calculateReturn(higherDraft);
          expect(base.invariants).toEqual([]);
          expect(higher.invariants).toEqual([]);

          const expectedStdDed = d(AR_2026_STD_PER_FILER);
          const expectedTaxable = Math.max(0, d(wagesDollars) - expectedStdDed);
          expect(lineAmount(base, "3")).toBe(expectedStdDed);
          expect(base.state.taxableIncomeCents).toBe(expectedTaxable);
          expect(lineAmount(higher, "6")).toBeGreaterThanOrEqual(lineAmount(base, "6"));

          if (expectedTaxable >= d(100_501)) {
            const exactBase = calculateReturn({ ...baseDraft, roundingMode: "cents" });
            const exactHigher = calculateReturn({ ...higherDraft, roundingMode: "cents" });
            const marginal = lineAmount(exactHigher, "6") - lineAmount(exactBase, "6");
            expect(marginal).toBeGreaterThanOrEqual(Math.floor(d(deltaDollars) * 0.037) - 1);
            expect(marginal).toBeLessThanOrEqual(Math.ceil(d(deltaDollars) * 0.037) + 1);
          }

          if (filingStatus === "single") {
            const credit = lineAmount(base, "7");
            if (expectedTaxable <= d(27_300) && lineAmount(base, "6") >= d(89)) {
              expect(credit).toBe(d(89));
            } else if (expectedTaxable > d(28_400)) {
              expect(credit).toBe(d(29));
            }
          }

          const codes = base.state.warnings.map((w) => w.code);
          expect(codes).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
          expect(codes).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");
          expect(codes).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
          if (filingStatus !== "mfs" && wagesDollars >= 30_000) {
            expect(filingReadiness(baseDraft, base).status).toBe("ready");
            expect(evaluateExportGate(baseDraft, base).ok).toBe(true);
          }
        },
      ),
      { numRuns: 60, seed: 202612301 },
    );
  });

  it("property: 2026 CA CalEITC is constant within each $50 band, non-decreasing in children, and YCTC phases down monotonically with zero provisional warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<0 | 1 | 2 | 3>(0, 1, 2, 3),
        fc.integer({ min: 0, max: 680 }),
        fc.integer({ min: 1, max: 25 }),
        fc.integer({ min: 26, max: 50 }),
        async (children, bandIndex, lowOffset, highOffset) => {
          const lowWages = bandIndex * 50 + lowOffset;
          const highWages = bandIndex * 50 + highOffset;
          const lowDraft = caDraft(children, lowWages);
          const highDraft = caDraft(children, highWages);
          const lowRes = calculateReturn(lowDraft);
          const highRes = calculateReturn(highDraft);

          expect(lowRes.invariants).toEqual([]);
          expect(highRes.invariants).toEqual([]);

          const lowEitc = lineAmount(lowRes, "75");
          const highEitc = lineAmount(highRes, "75");
          expect(highEitc).toBe(lowEitc);
          expect(lowEitc).toBeGreaterThanOrEqual(100);

          if (children < 3) {
            const moreChildrenRes = calculateReturn(caDraft((children + 1) as 1 | 2 | 3, lowWages));
            expect(lineAmount(moreChildrenRes, "75")).toBeGreaterThanOrEqual(lowEitc);
          }

          const lowYctc = lineAmount(lowRes, "76");
          const highYctc = lineAmount(highRes, "76");
          if (children === 0) {
            expect(lowYctc).toBe(0);
            expect(highYctc).toBe(0);
          } else {
            expect(highYctc).toBeLessThanOrEqual(lowYctc);
            if (highWages <= 28_357) {
              expect(lowYctc).toBe(d(1_229));
              expect(highYctc).toBe(d(1_229));
            } else {
              expect(lowYctc).toBeGreaterThanOrEqual(100);
              expect(highYctc).toBeGreaterThanOrEqual(100);
            }
          }

          expect(lowRes.state.warnings.map((w) => w.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
          expect(filingReadiness(lowDraft, lowRes).status).toBe("ready");
          expect(evaluateExportGate(lowDraft, lowRes).ok).toBe(true);
        },
      ),
      { numRuns: 60, seed: 202612303 },
    );
  });
});
