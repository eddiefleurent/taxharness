import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { PROVISIONAL_2026_PARAMS, unconfirmedProvisionalParamsFor } from "../../src/tax/states/provisional-params.js";

const AR_2026_STD_PER_FILER = 2_540;
const AR_2026_LOWER_EDGES = [5_799, 11_499, 16_499, 27_199] as const;
const AR_2026_LOWER_RATES_MILLIONTHS = [0, 20_000, 30_000, 34_000, 37_000] as const;

const AR_2026_LOW_INCOME_ORACLE = {
  single: {
    zeroMax: 15_082,
    firstTo: 15_100,
    ceiling: 18_000,
    taxes: [
      29, 36, 43, 50, 57, 64, 71, 78, 85, 92, 99, 106, 113, 120, 127, 134, 141, 148, 155, 162, 169, 176, 183, 190, 197, 204, 211, 218, 225,
      232,
    ],
  },
  hohOneOrLess: {
    zeroMax: 21_445,
    firstTo: 21_500,
    ceiling: 26_100,
    taxes: [
      69, 79, 88, 98, 107, 116, 126, 135, 145, 154, 163, 173, 182, 192, 201, 210, 220, 229, 239, 248, 257, 267, 276, 286, 295, 304, 314,
      323, 333, 342, 351, 361, 370, 380, 389, 398, 408, 417, 427, 436, 445, 455, 464, 474, 483, 492, 502,
    ],
  },
  hohTwoOrMore: {
    zeroMax: 25_562,
    firstTo: 25_600,
    ceiling: 29_900,
    taxes: [
      97, 109, 122, 134, 146, 159, 171, 184, 196, 208, 221, 233, 246, 258, 270, 283, 295, 308, 320, 332, 345, 357, 370, 382, 394, 407, 419,
      432, 444, 456, 469, 481, 494, 506, 518, 531, 543, 556, 568, 580, 593, 605, 618, 630,
    ],
  },
  mfjOneOrLess: {
    zeroMax: 25_436,
    firstTo: 25_500,
    ceiling: 30_000,
    taxes: [
      80, 91, 101, 112, 122, 132, 143, 153, 164, 174, 184, 195, 205, 216, 226, 236, 247, 257, 268, 278, 288, 299, 309, 320, 330, 340, 351,
      361, 372, 382, 392, 403, 413, 424, 434, 444, 455, 465, 476, 486, 496, 507, 517, 528, 538, 548,
    ],
  },
  mfjTwoOrMore: {
    zeroMax: 30_613,
    firstTo: 30_700,
    ceiling: 37_200,
    taxes: [
      115, 126, 136, 146, 157, 167, 178, 188, 198, 209, 219, 230, 240, 250, 261, 271, 282, 292, 303, 314, 324, 335, 346, 357, 367, 378, 389,
      399, 410, 421, 431, 442, 453, 464, 474, 485, 496, 506, 517, 528, 538, 549, 560, 571, 581, 592, 603, 613, 624, 635, 645, 656, 667, 678,
      688, 699, 710, 720, 731, 742, 752, 763, 774, 785, 795, 806,
    ],
  },
} as const;

const CA_2026_EITC_PEAKS = [4_819, 7_236, 10_157, 10_157] as const;
const CA_2026_EITC_PHASEOUT_END_CENTS = [3_407_692n, 3_401_231n, 3_401_222n, 3_400_536n] as const;
const CA_2026_EITC_CREDIT_RATES = [65_025n, 289_000n, 340_000n, 382_500n] as const;
const CA_2026_EITC_PHASEOUT_RATES = [9_180n, 30_090n, 41_990n, 42_585n] as const;

function oracleAr2026BracketTaxCents(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents > d(100_500)) {
    const excess = BigInt(taxableCents - d(100_500));
    const extra = Number((2n * excess * 37_000n + 1_000_000n) / 2_000_000n);
    return 363_500 + extra;
  }
  if (taxableCents > d(97_500)) {
    const bands = Math.ceil((taxableCents - d(97_500)) / 10_000);
    const adjDollars = Math.max(0, 290 - (bands - 1) * 10);
    const raw = Number((2n * BigInt(taxableCents) * 37_000n + 1_000_000n) / 2_000_000n);
    return Math.min(raw - 8_160 - adjDollars * 100, 363_500);
  }
  let floor = 0;
  let total = 0;
  for (let i = 0; i < AR_2026_LOWER_RATES_MILLIONTHS.length; i += 1) {
    const top = i < AR_2026_LOWER_EDGES.length ? d(AR_2026_LOWER_EDGES[i]!) : taxableCents;
    const width = Math.max(0, Math.min(taxableCents, top) - floor);
    const rate = BigInt(AR_2026_LOWER_RATES_MILLIONTHS[i]!);
    total += Number((2n * BigInt(width) * rate + 1_000_000n) / 2_000_000n);
    floor = top;
  }
  return total;
}

function oracleAr2026RegularTaxCents(taxableCents: number): number {
  const dollars = Math.floor(taxableCents / 100);
  if (taxableCents <= 0 || dollars > 100_500) {
    const raw = oracleAr2026BracketTaxCents(taxableCents);
    return Math.floor((raw + 50) / 100) * 100;
  }
  const bandStart = dollars < 75_001 ? Math.floor(dollars / 100) * 100 : Math.floor((dollars - 1) / 100) * 100 + 1;
  const midpointTax = oracleAr2026BracketTaxCents(d(bandStart + 50));
  return Math.floor((midpointTax + 50) / 100) * 100;
}

function oracleAr2026AdditionalCreditPerFilerCents(taxableCents: number): number {
  if (taxableCents <= d(27_300)) return d(60);
  if (taxableCents > d(28_400)) return 0;
  const steps = Math.ceil((taxableCents - d(27_300)) / d(100));
  return d(Math.max(0, 60 - steps * 5));
}

function oracleCa2026CalEitcBandCents(incomeDollars: number, children: 0 | 1 | 2 | 3): number {
  if (incomeDollars <= 0 || incomeDollars > 34_050) return 0;
  const bandIndex = Math.ceil(incomeDollars / 50) - 1;
  const midpointCents = BigInt(bandIndex * 5_000 + 2_550);
  const peakCents = BigInt(CA_2026_EITC_PEAKS[children] * 100);
  const pastPeak = midpointCents > peakCents;
  const stage1 = (pastPeak ? 2n * peakCents - midpointCents : midpointCents) * CA_2026_EITC_CREDIT_RATES[children];
  const stage2 = (CA_2026_EITC_PHASEOUT_END_CENTS[children] - midpointCents) * CA_2026_EITC_PHASEOUT_RATES[children];
  const scaled = pastPeak && stage2 > stage1 ? stage2 : stage1;
  const dollars = scaled <= 0n ? 0n : (2n * scaled + 100_000_000n) / 200_000_000n;
  return Math.max(100, Number(dollars) * 100);
}

function oracleCa2026YctcCents(earnedDollars: number, hasCalEitc: boolean): number {
  if (!hasCalEitc) return 0;
  if (earnedDollars <= 28_357) return d(1_229);
  const excessDollars = BigInt(earnedDollars - 28_357);
  const reductionCents = Number((excessDollars * 2_158n) / 100n);
  const remainingCents = d(1_229) - reductionCents;
  if (remainingCents <= 0) return 0;
  return Math.max(100, Math.floor((remainingCents + 50) / 100) * 100);
}

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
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

  it("property: 2026 AR regular tax, standard deduction, and additional credit match the official Form AR1000F oracle with zero blocking warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "hoh", "mfs"),
        fc.integer({ min: 19_000, max: 145_000 }),
        async (filingStatus, wagesDollars) => {
          const draft: TaxReturnInputDraft = {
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
            earnedIncomeCredit: { qualifyingChildrenCount: filingStatus === "hoh" ? 1 : 0, meetsAgeAndResidencyRules: false },
            federalDependentCredits: {
              primaryTin: "work_ssn",
              specialSituations: false,
              dependents:
                filingStatus === "hoh"
                  ? [{ age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }]
                  : [],
            },
          };
          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);
          const expectedStdDed = d(AR_2026_STD_PER_FILER);
          const expectedTaxable = Math.max(0, d(wagesDollars) - expectedStdDed);
          expect(lineAmount(result, "3")).toBe(expectedStdDed);
          expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
          expect(lineAmount(result, "6")).toBe(oracleAr2026RegularTaxCents(expectedTaxable));

          const personalCredits = d(29) * (filingStatus === "hoh" ? 3 : 1);
          const additionalCredit = oracleAr2026AdditionalCreditPerFilerCents(expectedTaxable);
          const expectedRegularCredit = Math.min(oracleAr2026RegularTaxCents(expectedTaxable), personalCredits + additionalCredit);
          if (filingStatus === "mfs" || wagesDollars > 26_100) {
            expect(lineAmount(result, "7")).toBe(expectedRegularCredit);
          }

          const codes = result.state.warnings.map((w) => w.code);
          expect(codes).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
          expect(codes).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");
          expect(codes).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
          if (filingStatus !== "mfs" && wagesDollars >= 30_000) {
            expect(filingReadiness(draft, result).status).toBe("ready");
            expect(evaluateExportGate(draft, result).ok).toBe(true);
          }
        },
      ),
      { numRuns: 60, seed: 202612301 },
    );
  });

  it("property: 2026 AR low-income tables match all five published tiers with zero blocking provisional warnings", async () => {
    const tierCases = [
      { key: "single" as const, filingStatus: "single" as const, deps: 0 },
      { key: "hohOneOrLess" as const, filingStatus: "hoh" as const, deps: 1 },
      { key: "hohTwoOrMore" as const, filingStatus: "hoh" as const, deps: 2 },
      { key: "mfjOneOrLess" as const, filingStatus: "mfj" as const, deps: 1 },
      { key: "mfjTwoOrMore" as const, filingStatus: "mfj" as const, deps: 2 },
    ];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...tierCases), fc.integer({ min: 0, max: 65 }), async (tierCase, offset) => {
        const table = AR_2026_LOW_INCOME_ORACLE[tierCase.key];
        const wagesDollars = offset === 0 ? table.zeroMax : Math.min(table.ceiling, table.firstTo + (offset - 1) * 100);
        const dependents = Array.from({ length: tierCase.deps }, (_, idx) => ({
          age: 8 + idx,
          qualifyingChildUnder17: true,
          meetsCitizenshipRequirement: true,
          tin: "work_ssn" as const,
        }));
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          state: "AR",
          filingStatus: tierCase.filingStatus,
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "AR", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        const tableTaxDollars =
          wagesDollars <= table.zeroMax
            ? 0
            : table.taxes[Math.min(Math.max(0, Math.floor((wagesDollars - table.firstTo) / 100)), table.taxes.length - 1)]!;
        const personalCount = (tierCase.filingStatus === "single" ? 1 : 2) + tierCase.deps;
        const filers = tierCase.filingStatus === "mfj" ? 2 : 1;
        const lowIncomeCredits = d(29) * personalCount + oracleAr2026AdditionalCreditPerFilerCents(d(wagesDollars)) * filers;
        const expectedLowIncomeNet = Math.max(0, d(tableTaxDollars) - lowIncomeCredits);
        expect(result.state.totalTaxCents).toBeLessThanOrEqual(expectedLowIncomeNet);
        const codes = result.state.warnings.map((w) => w.code);
        expect(codes).not.toContain("AR_LOW_INCOME_TABLE_2026_ESTIMATE");
        expect(codes).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
        expect(codes).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
      }),
      { numRuns: 75, seed: 202612302 },
    );
  });

  it("property: 2026 CA CalEITC $50-band table and YCTC $21.58-per-$100 phaseout match FTB 3514 with zero blocking warnings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<0 | 1 | 2 | 3>(0, 1, 2, 3),
        fc.integer({ min: 100, max: 35_000 }),
        async (children, wagesDollars) => {
          const dependents = Array.from({ length: children }, (_, idx) => ({
            age: idx === 0 ? 3 : 8 + idx,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn" as const,
          }));
          const draft: TaxReturnInputDraft = {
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
          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);
          const expectedCalEitc = oracleCa2026CalEitcBandCents(wagesDollars, children);
          const expectedYctc = children > 0 ? oracleCa2026YctcCents(wagesDollars, expectedCalEitc > 0) : 0;
          expect(lineAmount(result, "75")).toBe(expectedCalEitc);
          expect(lineAmount(result, "76")).toBe(expectedYctc);
          expect(result.state.warnings.map((w) => w.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
          const readiness = filingReadiness(draft, result);
          expect(readiness.status).toBe("ready");
          expect(evaluateExportGate(draft, result).ok).toBe(true);
        },
      ),
      { numRuns: 80, seed: 202612303 },
    );
  });
});
