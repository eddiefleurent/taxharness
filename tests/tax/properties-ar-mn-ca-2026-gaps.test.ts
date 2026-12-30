import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function w2(owner: "primary" | "spouse", dollars: number, state: string) {
  return { id: `w-${owner}-${dollars}-${state}`, owner, employer: "Employer", state, box1WagesCents: d(dollars), box2FedWithheldCents: 0 };
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((w) => w.code);
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

const AR_2026_STATUTORY_POINTS: ReadonlyArray<{
  readonly label: string;
  readonly wagesDollars: number;
  readonly expectedTaxCents: number;
}> = [
  { label: "0% bracket ceiling ($5,799 taxable)", wagesDollars: 8_339, expectedTaxCents: 0 },
  { label: "2.0% bracket ceiling ($11,499 taxable)", wagesDollars: 14_039, expectedTaxCents: 11_300 },
  { label: "3.4% bracket ceiling ($27,199 taxable)", wagesDollars: 29_739, expectedTaxCents: 62_600 },
  { label: "3.7% lower schedule ($50,000 taxable)", wagesDollars: 52_540, expectedTaxCents: 147_300 },
  { label: "lower-to-upper join cap ($97,500 taxable)", wagesDollars: 100_040, expectedTaxCents: 322_700 },
  { label: "first transition band ($97,551 taxable)", wagesDollars: 100_091, expectedTaxCents: 323_800 },
  { label: "final $10 adjustment band ($100,451 taxable)", wagesDollars: 102_991, expectedTaxCents: 363_500 },
  { label: "upper-schedule base ($100,500 taxable)", wagesDollars: 103_040, expectedTaxCents: 363_500 },
  { label: "flat 3.7% above $100,500 ($120,000 taxable)", wagesDollars: 122_540, expectedTaxCents: 435_650 },
];

const MN_SS_STATUTORY_POINTS: ReadonlyArray<{
  readonly label: string;
  readonly year: TaxYear;
  readonly status: FilingStatus;
  readonly wagesDollars: number;
  readonly ssa1099s: ReadonlyArray<{ readonly box5NetBenefitsCents: number; readonly recipient: "primary" | "spouse" }>;
  readonly expectedSubtractionCents: number;
}> = [
  {
    label: "2022 single alternate subtraction (provisional $70,000 vs $64,670 threshold)",
    year: 2022,
    status: "single",
    wagesDollars: 55_000,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 319_400,
  },
  {
    label: "2022 MFJ alternate subtraction (provisional $90,000 vs $82,770 threshold)",
    year: 2022,
    status: "mfj",
    wagesDollars: 75_000,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 400_400,
  },
  {
    label: "2022 MFS alternate subtraction (provisional $50,000 vs $41,385 threshold)",
    year: 2022,
    status: "mfs",
    wagesDollars: 35_000,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 100_200,
  },
  {
    label: "2026 single simplified full subtraction at $86,410 AGI threshold",
    year: 2026,
    status: "single",
    wagesDollars: 60_910,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 2_550_000,
  },
  {
    label: "2026 single simplified 10% phaseout step ($86,500 AGI)",
    year: 2026,
    status: "single",
    wagesDollars: 61_000,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 2_295_000,
  },
  {
    label: "2026 MFJ simplified full subtraction at $110,780 AGI threshold",
    year: 2026,
    status: "mfj",
    wagesDollars: 85_280,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 2_550_000,
  },
  {
    label: "2026 MFS simplified full subtraction at $55,390 AGI threshold",
    year: 2026,
    status: "mfs",
    wagesDollars: 29_890,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 2_550_000,
  },
  {
    label: "2026 HoH simplified 10% phaseout step ($86,500 AGI)",
    year: 2026,
    status: "hoh",
    wagesDollars: 61_000,
    ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
    expectedSubtractionCents: 2_295_000,
  },
  {
    label: "2025 MFJ frozen alternate beats $0 simplified ($117,000 provisional)",
    year: 2025,
    status: "mfj",
    wagesDollars: 76_970,
    ssa1099s: [
      { box5NetBenefitsCents: d(40_030), recipient: "primary" },
      { box5NetBenefitsCents: d(40_030), recipient: "spouse" },
    ],
    expectedSubtractionCents: 16_600,
  },
  {
    label: "2026 MFJ CPI-indexed simplified ($110,780 threshold) overtakes frozen alternate at same income",
    year: 2026,
    status: "mfj",
    wagesDollars: 76_970,
    ssa1099s: [
      { box5NetBenefitsCents: d(40_030), recipient: "primary" },
      { box5NetBenefitsCents: d(40_030), recipient: "spouse" },
    ],
    expectedSubtractionCents: 680_500,
  },
  {
    label: "2026 MFS frozen alternate beats $0 simplified ($58,000 provisional)",
    year: 2026,
    status: "mfs",
    wagesDollars: 35_000,
    ssa1099s: [{ box5NetBenefitsCents: d(46_000), recipient: "primary" }],
    expectedSubtractionCents: 18_300,
  },
];

describe("AR 2026 confirmed Form AR1000F regular tax schedule and Status 4 split", () => {
  it("property: suppresses AR_ADDITIONAL_CREDIT_2026_ESTIMATE and keeps readiness ready on MFJ Status 4 split returns", () => {
    runProperty({
      name: "ar-2026-status4-split-additional-credit-confirmed",
      runs: 24,
      baseSeed: 0x2026_a401,
      generate: (rng) => ({
        inWindowSpouse: rng.pick([29_800, 30_200, 30_800, 32_000]),
        highSpouse: rng.pick([55_000, 65_000, 80_000]),
        swap: rng.bool(),
      }),
      check: ({ inWindowSpouse, highSpouse, swap }) => {
        const primary = swap ? highSpouse : inWindowSpouse;
        const spouse = swap ? inWindowSpouse : highSpouse;
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          state: "AR",
          filingStatus: "mfj",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            { ...w2("primary", primary, "AR"), box2FedWithheldCents: d(15_000) },
            { ...w2("spouse", spouse, "AR"), box2FedWithheldCents: d(15_000) },
          ],
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.state.taxableIncomeCents).toBeGreaterThan(d(60_000));
        expect(warningCodes(result)).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
        expect(warningCodes(result)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("ready");
        expect(evaluateExportGate(draft, result).ok).toBe(true);
      },
    });
  });

  it("does not emit AR_ADDITIONAL_CREDIT_2026_ESTIMATE on MFJ Status 4 split returns when both spouses are outside the phaseout window", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "AR",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", 20_000, "AR"), w2("spouse", 60_000, "AR")],
    };
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(warningCodes(result)).not.toContain("AR_ADDITIONAL_CREDIT_2026_ESTIMATE");
  });

  it.each(AR_2026_STATUTORY_POINTS)("matches AR 2026 confirmed Form AR1000F point: $label", ({ wagesDollars, expectedTaxCents }) => {
    const result = calculateReturn({
      taxYear: 2026,
      state: "AR",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", wagesDollars, "AR")],
    });
    expect(result.invariants).toEqual([]);
    expect(lineCents(result, "6")).toBe(expectedTaxCents);
    expect(warningCodes(result)).not.toContain("AR_TAX_TABLES_2026_ESTIMATE");
  });

  it("property: AR 2026 regular tax is monotone non-decreasing and has a 3.7% marginal slope above $100,500 taxable", () => {
    runProperty({
      name: "ar-2026-act1-monotonicity-and-top-slope",
      runs: 30,
      baseSeed: 0x2026_a402,
      generate: (rng) => ({ baseWages: rng.int(8_000, 140_000), deltaDollars: rng.pick([1, 50, 100, 1_000, 5_000]) }),
      check: ({ baseWages, deltaDollars }) => {
        const lower = calculateReturn({
          taxYear: 2026,
          state: "AR",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [w2("primary", baseWages, "AR")],
        });
        const higher = calculateReturn({
          taxYear: 2026,
          state: "AR",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [w2("primary", baseWages + deltaDollars, "AR")],
        });
        expect(lower.invariants).toEqual([]);
        expect(higher.invariants).toEqual([]);
        const lowerTax = lineCents(lower, "6");
        const higherTax = lineCents(higher, "6");
        expect(higherTax).toBeGreaterThanOrEqual(lowerTax);
        if (baseWages >= 103_041) {
          const expectedSlopeCents = Math.round(deltaDollars * 3.7);
          expect(Math.abs(higherTax - lowerTax - expectedSlopeCents)).toBeLessThanOrEqual(1);
        }
      },
    });
  });
});

describe("MN 2022-2026 alternative Social Security subtraction explicit year indexing", () => {
  it.each(MN_SS_STATUTORY_POINTS)(
    "matches Minn. Stat. 290.0132 subd. 26 statutory point: $label",
    ({ year, status, wagesDollars, ssa1099s, expectedSubtractionCents }) => {
      const result = calculateReturn({
        taxYear: year,
        state: "MN",
        filingStatus: status,
        roundingMode: "cents",
        w2s: [w2("primary", wagesDollars, "MN")],
        ssa1099s: [...ssa1099s],
      });
      expect(result.invariants).toEqual([]);
      expect(lineCents(result, "3a")).toBe(expectedSubtractionCents);
    },
  );

  it("property: MN alternate subtraction stays statutorily frozen across 2023-2026 when simplified phases out to $0 and is non-increasing in wages", () => {
    const mfsFrozenByYear = ([2023, 2024, 2025, 2026] as const).map((year) => {
      const res = calculateReturn({
        taxYear: year,
        state: "MN",
        filingStatus: "mfs",
        roundingMode: "cents",
        w2s: [w2("primary", 35_000, "MN")],
        ssa1099s: [{ box5NetBenefitsCents: d(46_000), recipient: "primary" }],
      });
      expect(res.invariants).toEqual([]);
      return lineCents(res, "3a");
    });
    expect(mfsFrozenByYear).toEqual([18_300, 18_300, 18_300, 18_300]);

    const mfjFrozenByYear = ([2023, 2024, 2025] as const).map((year) => {
      const res = calculateReturn({
        taxYear: year,
        state: "MN",
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [w2("primary", 76_970, "MN")],
        ssa1099s: [
          { box5NetBenefitsCents: d(40_030), recipient: "primary" },
          { box5NetBenefitsCents: d(40_030), recipient: "spouse" },
        ],
      });
      expect(res.invariants).toEqual([]);
      return lineCents(res, "3a");
    });
    expect(mfjFrozenByYear).toEqual([16_600, 16_600, 16_600]);

    runProperty({
      name: "mn-ss-subtraction-wage-monotonicity",
      runs: 24,
      baseSeed: 0x2026_b501,
      generate: (rng) => ({
        year: rng.pick<TaxYear>([2022, 2023, 2024, 2025, 2026]),
        status: rng.pick<FilingStatus>(["single", "hoh", "mfj", "mfs"]),
        baseWages: rng.int(55_000, 125_000),
        wageBump: rng.pick([1_000, 5_000, 10_000]),
      }),
      check: ({ year, status, baseWages, wageBump }) => {
        const lower = calculateReturn({
          taxYear: year,
          state: "MN",
          filingStatus: status,
          roundingMode: "cents",
          w2s: [w2("primary", baseWages, "MN")],
          ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
        });
        const higher = calculateReturn({
          taxYear: year,
          state: "MN",
          filingStatus: status,
          roundingMode: "cents",
          w2s: [w2("primary", baseWages + wageBump, "MN")],
          ssa1099s: [{ box5NetBenefitsCents: d(30_000), recipient: "primary" }],
        });
        expect(lower.invariants).toEqual([]);
        expect(higher.invariants).toEqual([]);
        expect(lower.federal.socialSecurityTaxableCents).toBe(d(25_500));
        expect(higher.federal.socialSecurityTaxableCents).toBe(d(25_500));
        expect(lineCents(higher, "3a")).toBeLessThanOrEqual(lineCents(lower, "3a"));
      },
    });
  });
});

describe("CA 2026 CalEITC and YCTC confirmed Form FTB 3514 tracking", () => {
  it("property: suppresses CA_CALEITC_YCTC_2026_ESTIMATE and keeps filing readiness unblocked on 2026 CA returns claiming CalEITC or YCTC", () => {
    runProperty({
      name: "ca-2026-caleitc-yctc-confirmed-unblocked",
      runs: 20,
      baseSeed: 0x2026_c601,
      generate: (rng) =>
        rng.pick([
          { wages: 12_000, loss: 0, childAge: undefined },
          { wages: 25_000, loss: 0, childAge: 4 },
          { wages: 30_000, loss: 0, childAge: 3 },
          { wages: 20_000, loss: 20_000, childAge: 2 },
        ]),
      check: ({ wages, loss, childAge }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          state: "CA",
          filingStatus: childAge === undefined ? "single" : "hoh",
          roundingMode: "wholeDollar",
          w2s: [w2("primary", wages, "CA")],
          ...(loss > 0 ? { scheduleCNetProfitCents: -d(loss) } : {}),
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents:
              childAge === undefined
                ? []
                : [{ age: childAge, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
        };
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(lineCents(result, "75") + lineCents(result, "76")).toBeGreaterThan(0);
        expect(warningCodes(result)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
        const readiness = filingReadiness(draft, result);
        expect(readiness.reasons.map((r) => r.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
      },
    });
  });

  it("does not emit CA_CALEITC_YCTC_2026_ESTIMATE on 2026 CA returns above CalEITC/YCTC limits or on 2025 returns", () => {
    const high2026 = calculateReturn({
      taxYear: 2026,
      state: "CA",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 80_000, "CA")],
      federalDependentCredits: { dependents: [] },
    });
    expect(high2026.invariants).toEqual([]);
    expect(lineCents(high2026, "75")).toBe(0);
    expect(lineCents(high2026, "76")).toBe(0);
    expect(warningCodes(high2026)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");

    const low2025 = calculateReturn({
      taxYear: 2025,
      state: "CA",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 25_000, "CA")],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(low2025.invariants).toEqual([]);
    expect(lineCents(low2025, "75") + lineCents(low2025, "76")).toBeGreaterThan(0);
    expect(warningCodes(low2025)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
  });

  it("suppresses CA_CALEITC_YCTC_2026_ESTIMATE on 2026 Form 540NR part-year and nonresident returns", () => {
    const partYear2026Draft: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "CA",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 12_000, "CA"), w2("primary", 6_000, "TX")],
      partYearStates: [
        { state: "CA", residency: "part_year", residentDays: 240, stateSourceIncomeCents: d(12_000) },
        { state: "TX", residency: "part_year", residentDays: 125, stateSourceIncomeCents: d(6_000) },
      ],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    };
    const partYearResult = calculateReturn(partYear2026Draft);
    expect(partYearResult.invariants).toEqual([]);
    const caPartYear = partYearResult.stateReturns?.find((entry) => entry.code === "CA");
    expect(caPartYear?.formName).toBe("Form 540NR");
    const partYearCodes = caPartYear?.warnings.map((w) => w.code) ?? [];
    expect(partYearCodes).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
    const readiness = filingReadiness(partYear2026Draft, partYearResult);
    expect(readiness.reasons.map((r) => r.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");

    const nonresident2026 = calculateReturn({
      taxYear: 2026,
      state: "TX",
      filingStatus: "single",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 12_000, "CA"), w2("primary", 6_000, "TX")],
      partYearStates: [
        { state: "TX", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: d(12_000) },
      ],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    });
    expect(nonresident2026.invariants).toEqual([]);
    const caNonresident = nonresident2026.stateReturns?.find((entry) => entry.code === "CA");
    expect(caNonresident?.formName).toBe("Form 540NR");
    expect(caNonresident?.warnings.map((w) => w.code)).not.toContain("CA_CALEITC_YCTC_2026_ESTIMATE");
  });
});
