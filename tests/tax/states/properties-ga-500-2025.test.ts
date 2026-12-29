import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { discoverEligibleTaxBreaks } from "../../../src/mcp/core/tax-break-discovery.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function lineOf(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

function gaRateTax(taxableCents: number, mode: "cents" | "wholeDollar"): number {
  const num = BigInt(Math.max(0, taxableCents)) * 51_900n;
  const den = 1_000_000n;
  if (mode === "wholeDollar") {
    return Number(((num + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * num + den) / (2n * den));
}

function gaBaseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "GA",
    roundingMode: "cents",
    w2s: [
      {
        id: "w-ga",
        owner: "primary",
        employer: "Peach Corp",
        state: "GA",
        box1WagesCents: d(120_000),
        box2FedWithheldCents: d(18_000),
        box16StateWagesCents: d(120_000),
        box17StateWithheldCents: d(5_000),
      },
    ],
    ...overrides,
  };
}

describe("GA 2025 SALT cap decoupling (HB 1199 / O.C.G.A. 48-7-27(a)(1))", () => {
  const statuses: ReadonlyArray<{ status: FilingStatus; qss: boolean; gaCapDollars: number; fedCapDollars: number }> = [
    { status: "single", qss: false, gaCapDollars: 10_000, fedCapDollars: 40_000 },
    { status: "hoh", qss: false, gaCapDollars: 10_000, fedCapDollars: 40_000 },
    { status: "mfj", qss: false, gaCapDollars: 10_000, fedCapDollars: 40_000 },
    { status: "mfj", qss: true, gaCapDollars: 10_000, fedCapDollars: 40_000 },
    { status: "mfs", qss: false, gaCapDollars: 5_000, fedCapDollars: 20_000 },
  ];

  it("caps GA SALT at $10k ($5k MFS) while reporting federal 12a, decoupling adjustment 12b, and GA 12c", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...statuses),
        fc.integer({ min: 6_000, max: 35_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 25_000, max: 40_000 }),
        fc.integer({ min: 0, max: 10_000 }),
        async (cfg, gaIncomeTaxDollars, propTaxDollars, mortgageDollars, charityDollars) => {
          const wagesDollars = cfg.status === "mfs" ? 180_000 : 250_000;
          const draft = gaBaseDraft({
            filingStatus: cfg.status,
            qualifyingSurvivingSpouse: cfg.qss,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "GA Corp",
                state: "GA",
                box1WagesCents: d(wagesDollars),
                box2FedWithheldCents: d(35_000),
                box16StateWagesCents: d(wagesDollars),
                box17StateWithheldCents: d(8_000),
              },
            ],
            scheduleA: {
              stateAndLocalTaxesCents: d(gaIncomeTaxDollars),
              realEstateTaxesCents: d(propTaxDollars),
              mortgageInterestCents: d(mortgageDollars),
              charitableCashCents: d(charityDollars),
            },
          });
          const res = calculateReturn(draft);
          expect(res.invariants).toEqual([]);
          expect(res.federal.deductionUsed).toBe("itemized");

          const rawSaltDollars = gaIncomeTaxDollars + propTaxDollars;
          const expectedFedItemizedCents = d(mortgageDollars + charityDollars + Math.min(rawSaltDollars, cfg.fedCapDollars));
          const expectedGaItemizedCents = d(mortgageDollars + charityDollars + Math.min(rawSaltDollars, cfg.gaCapDollars));
          const expectedAdj12bCents = expectedFedItemizedCents - expectedGaItemizedCents;

          expect(lineOf(res, "12a")).toBe(expectedFedItemizedCents);
          expect(lineOf(res, "12b")).toBe(expectedAdj12bCents);
          expect(lineOf(res, "12c")).toBe(expectedGaItemizedCents);
          expect((lineOf(res, "12a") ?? 0) - (lineOf(res, "12b") ?? 0)).toBe(lineOf(res, "12c"));
          expect(lineOf(res, "11")).toBeUndefined();

          const expectedTaxableCents = Math.max(0, d(wagesDollars) - expectedGaItemizedCents);
          const expectedGrossTaxCents = gaRateTax(expectedTaxableCents, "cents");
          const expectedItemizerCreditCents = cfg.status === "mfj" && !cfg.qss ? d(600) : d(300);
          expect(res.state.taxableIncomeCents).toBe(expectedTaxableCents);
          expect(lineOf(res, "15c")).toBe(expectedTaxableCents);
          expect(lineOf(res, "16")).toBe(expectedGrossTaxCents);
          expect(lineOf(res, "19")).toBe(expectedItemizerCreditCents);
          expect(lineOf(res, "22")).toBe(Math.min(expectedGrossTaxCents, expectedItemizerCreditCents));
          expect(lineOf(res, "23")).toBe(Math.max(0, expectedGrossTaxCents - expectedItemizerCreditCents));
          expect(res.state.totalTaxCents).toBe(lineOf(res, "23"));
        },
      ),
      { numRuns: 40, seed: 20250501 },
    );
  });

  it("keeps GA state income tax deductible within the $10k/$5k SALT cap", () => {
    const withGaIncomeTax = calculateReturn(
      gaBaseDraft({
        filingStatus: "single",
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "GA", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
        scheduleA: { stateAndLocalTaxesCents: d(8_000), realEstateTaxesCents: 0, mortgageInterestCents: d(18_000) },
      }),
    );
    expect(lineOf(withGaIncomeTax, "12a")).toBe(d(26_000));
    expect(lineOf(withGaIncomeTax, "12b")).toBe(0);
    expect(lineOf(withGaIncomeTax, "12c")).toBe(d(26_000));
    expect(withGaIncomeTax.state.taxableIncomeCents).toBe(d(124_000));
  });
});

describe("GA Path2College 529 deduction (O.C.G.A. 48-7-27(a)(11.1))", () => {
  const statusCaps: ReadonlyArray<{ status: FilingStatus; qss: boolean; capDollars: number }> = [
    { status: "single", qss: false, capDollars: 4_000 },
    { status: "hoh", qss: false, capDollars: 4_000 },
    { status: "mfs", qss: false, capDollars: 4_000 },
    { status: "mfj", qss: true, capDollars: 4_000 },
    { status: "mfj", qss: false, capDollars: 8_000 },
  ];

  it("caps scalar ga529ContributionCents at $8k MFJ or $4k other statuses and flows through S1 9 -> L9 -> L10 -> L15c", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...statusCaps),
        fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
        fc.integer({ min: 0, max: 15_000 }),
        async (cfg, roundingMode, contribDollars) => {
          const baseDraft = gaBaseDraft({ filingStatus: cfg.status, qualifyingSurvivingSpouse: cfg.qss, roundingMode });
          const with529 = calculateReturn({ ...baseDraft, ga529ContributionCents: d(contribDollars) });
          const without529 = calculateReturn(baseDraft);
          expect(with529.invariants).toEqual([]);

          const expectedDedCents = d(Math.min(contribDollars, cfg.capDollars));
          if (expectedDedCents > 0) {
            expect(lineOf(with529, "S1 9")).toBe(expectedDedCents);
          } else {
            expect(lineOf(with529, "S1 9")).toBeUndefined();
          }
          expect(lineOf(with529, "9")).toBe(expectedDedCents === 0 ? 0 : -expectedDedCents);
          expect(lineOf(with529, "10")).toBe((lineOf(with529, "8") ?? 0) + (lineOf(with529, "9") ?? 0));
          expect(without529.state.taxableIncomeCents - with529.state.taxableIncomeCents).toBe(expectedDedCents);
        },
      ),
      { numRuns: 40, seed: 20250529 },
    );
  });

  it("caps multi-beneficiary ga529Contributions per beneficiary and merges duplicate named beneficiaries", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...statusCaps),
        fc.integer({ min: 1_000, max: 12_000 }),
        fc.integer({ min: 1_000, max: 12_000 }),
        fc.integer({ min: 1_000, max: 12_000 }),
        async (cfg, a1, a2, b1) => {
          const result = calculateReturn(
            gaBaseDraft({
              filingStatus: cfg.status,
              qualifyingSurvivingSpouse: cfg.qss,
              ga529ContributionCents: d(500),
              ga529Contributions: [
                { beneficiaryName: "Child One", amountCents: d(a1) },
                { beneficiaryName: "  child one ", amountCents: d(a2) },
                { beneficiaryName: "Child Two", amountCents: d(b1) },
                { amountCents: d(b1) },
              ],
            }),
          );
          const expectedDedDollars = Math.min(a1 + a2, cfg.capDollars) + Math.min(b1, cfg.capDollars) + Math.min(b1, cfg.capDollars);
          expect(lineOf(result, "S1 9")).toBe(d(expectedDedDollars));
          expect(lineOf(result, "9")).toBe(-d(expectedDedDollars));
        },
      ),
      { numRuns: 30, seed: 20250530 },
    );
  });

  it("surfaces ga_path2college_529 in tax-break discovery for GA residents without contributions and hides once entered", () => {
    const discover = (draft: TaxReturnInputDraft) => {
      const input = TaxReturnInputSchema.parse(draft);
      return discoverEligibleTaxBreaks(input, calculateReturn(input));
    };
    const residentBreaks = discover(gaBaseDraft());
    expect(residentBreaks.find((b) => b.id === "ga_path2college_529")).toMatchObject({ scope: "GA", inputField: "ga529ContributionCents" });

    const withScalar = discover(gaBaseDraft({ ga529ContributionCents: d(1_000) }));
    expect(withScalar.some((b) => b.id === "ga_path2college_529")).toBe(false);

    const withList = discover(gaBaseDraft({ ga529Contributions: [{ beneficiaryName: "Alex", amountCents: d(500) }] }));
    expect(withList.some((b) => b.id === "ga_path2college_529")).toBe(false);

    const nonresident = discover(gaBaseDraft({ partYearStates: [{ state: "GA", residency: "nonresident", apportionmentRatio: 0.5 }] }));
    expect(nonresident.some((b) => b.id === "ga_path2college_529")).toBe(false);
  });
});

describe("GA Form 500 official line numbers and settlement invariants", () => {
  it("emits official lines 8, 9, 10, 11, 13, 14, 15c, 16, 20, 22, 23, 24, 26, 28, 29/30, 45/46", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 50_000, max: 140_000 }),
        fc.integer({ min: 0, max: 8_000 }),
        fc.integer({ min: 0, max: 2_000 }),
        fc.integer({ min: 0, max: 3_000 }),
        async (wagesDollars, withheldDollars, estimatedDollars, careDollars) => {
          const res = calculateReturn(
            gaBaseDraft({
              filingStatus: "hoh",
              roundingMode: "wholeDollar",
              w2s: [
                {
                  id: "w1",
                  owner: "primary",
                  employer: "GA Co",
                  state: "GA",
                  box1WagesCents: d(wagesDollars),
                  box2FedWithheldCents: d(10_000),
                  box16StateWagesCents: d(wagesDollars),
                  box17StateWithheldCents: d(withheldDollars),
                },
              ],
              stateEstimatedPaymentsCents: { GA: d(estimatedDollars) },
              federalDependentCredits: {
                primaryTin: "work_ssn",
                dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
              },
              dependentCareExpensesCents: d(careDollars),
              dependentCareQualifyingPersons: careDollars > 0 ? 1 : 0,
            }),
          );
          expect(res.invariants).toEqual([]);
          expect(lineOf(res, "8")).toBe(d(wagesDollars));
          expect(lineOf(res, "10")).toBe(d(wagesDollars));
          expect(lineOf(res, "11")).toBe(d(12_000));
          expect(lineOf(res, "13")).toBe(d(wagesDollars - 12_000));
          expect(lineOf(res, "14")).toBe(d(4_000));
          expect(lineOf(res, "15c")).toBe(d(wagesDollars - 16_000));
          const grossTax = lineOf(res, "16") ?? 0;
          expect(grossTax).toBe(gaRateTax(d(wagesDollars - 16_000), "wholeDollar"));
          const expectedCdcc = Math.round(((res.federal.childAndDependentCareCreditCents ?? 0) * 50) / 100 / 100) * 100;
          if (expectedCdcc > 0) {
            expect(lineOf(res, "20")).toBe(expectedCdcc);
          } else {
            expect(lineOf(res, "20")).toBeUndefined();
          }
          expect(lineOf(res, "22")).toBe(Math.min(grossTax, expectedCdcc));
          expect(lineOf(res, "23")).toBe(Math.max(0, grossTax - expectedCdcc));
          expect(lineOf(res, "24")).toBe(d(withheldDollars));
          if (estimatedDollars > 0) expect(lineOf(res, "26")).toBe(d(estimatedDollars));
          expect(lineOf(res, "28")).toBe(d(withheldDollars + estimatedDollars));
          if (res.state.amountOwedCents > 0) {
            expect(lineOf(res, "29")).toBe(res.state.amountOwedCents);
            expect(lineOf(res, "45")).toBe(res.state.amountOwedCents);
            expect(lineOf(res, "30")).toBeUndefined();
            expect(lineOf(res, "46")).toBeUndefined();
          } else {
            expect(lineOf(res, "30")).toBe(res.state.refundCents);
            expect(lineOf(res, "46")).toBe(res.state.refundCents);
            expect(lineOf(res, "29")).toBeUndefined();
            expect(lineOf(res, "45")).toBeUndefined();
          }
        },
      ),
      { numRuns: 30, seed: 20250545 },
    );
  });

  it("preserves numbered withholding, estimated, prepayment, and settlement lines for full-year GA resident with AL OSTC", () => {
    const res = calculateReturn(
      gaBaseDraft({
        filingStatus: "single",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w-ga",
            owner: "primary",
            employer: "GA Co",
            state: "GA",
            box1WagesCents: d(80_000),
            box2FedWithheldCents: d(10_000),
            box16StateWagesCents: d(80_000),
            box17StateWithheldCents: d(3_000),
          },
          {
            id: "w-al",
            owner: "primary",
            employer: "AL Co",
            state: "AL",
            box1WagesCents: d(40_000),
            box2FedWithheldCents: d(5_000),
            box16StateWagesCents: d(40_000),
            box17StateWithheldCents: d(1_500),
          },
        ],
        stateEstimatedPaymentsCents: { GA: d(500) },
        partYearStates: [
          { state: "GA", residency: "full_year" },
          { state: "AL", residency: "nonresident", stateSourceIncomeCents: d(40_000) },
        ],
      }),
    );
    expect(res.invariants).toEqual([]);
    const ga = res.stateReturns?.find((s) => s.code === "GA");
    if (!ga) throw new Error("Expected GA state return");
    const gaLine = (line: string) => ga.lines.find((row) => row.line === line)?.amountCents;
    expect(ga.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(gaLine("18")).toBe(ga.otherStateTaxCreditCents);
    expect(gaLine("22")).toBe(ga.otherStateTaxCreditCents);
    expect(gaLine("23")).toBe(ga.totalTaxCents);
    expect(gaLine("24")).toBe(d(3_000));
    expect(gaLine("26") ?? gaLine("est")).toBe(d(500));
    expect(gaLine("28")).toBe(d(3_500));
    const expectedBalance = d(3_500) - ga.totalTaxCents;
    if (expectedBalance < 0) {
      expect(gaLine("29")).toBe(-expectedBalance);
      expect(gaLine("45")).toBe(-expectedBalance);
    } else {
      expect(gaLine("30")).toBe(expectedBalance);
      expect(gaLine("46")).toBe(expectedBalance);
    }
  });
});
