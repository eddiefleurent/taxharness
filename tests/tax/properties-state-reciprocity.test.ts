import { describe, expect, it } from "vitest";
import { FILING_STATUSES, TAX_YEARS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/index.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

type Pair = readonly [FilingStateCode, FilingStateCode];
type Result = ReturnType<typeof calculateReturn>;

const STATUTORY_RECIPROCITY: readonly (readonly [FilingStateCode, readonly FilingStateCode[]])[] = [
  ["DC", ["MD", "VA"]],
  ["PA", ["NJ", "MD", "OH", "IN", "VA", "WV"]],
  ["IL", ["IA", "KY", "MI", "WI"]],
  ["MI", ["IN", "IL", "KY", "MN", "OH", "WI"]],
  ["MN", ["MI", "ND"]],
  ["MT", ["ND"]],
  ["KY", ["IL", "IN", "MI", "OH", "VA", "WV", "WI"]],
  ["MD", ["DC", "PA", "VA", "WV"]],
  ["OH", ["IN", "KY", "MI", "PA", "WV"]],
  ["IN", ["KY", "MI", "OH", "PA", "WI"]],
  ["VA", ["DC", "KY", "MD", "PA", "WV"]],
  ["WV", ["KY", "MD", "OH", "PA", "VA"]],
  ["WI", ["IL", "IN", "KY", "MI"]],
];

const RECIPROCAL_PAIRS: readonly Pair[] = STATUTORY_RECIPROCITY.flatMap(([home, partners]) =>
  partners.flatMap((partner): Pair[] => [
    [home, partner],
    [partner, home],
  ]),
);

const NON_RECIPROCAL_PAIRS: readonly Pair[] = [
  ["NY", "CA"],
  ["NC", "SC"],
  ["GA", "AL"],
  ["MA", "CT"],
  ["CO", "UT"],
  ["NJ", "NY"],
  ["IL", "IN"],
  ["MN", "WI"],
  ["OH", "NY"],
];

const REVERSE_CREDIT_PAIRS: readonly Pair[] = [
  ["CA", "OR"],
  ["OR", "CA"],
  ["AZ", "CA"],
  ["VA", "AZ"],
  ["IN", "OR"],
];

interface Scenario {
  resident: FilingStateCode;
  work: FilingStateCode;
  taxYear: (typeof TAX_YEARS)[number];
  filingStatus: (typeof FILING_STATUSES)[number];
  wagesCents: number;
  otherCents: number;
  withheldCents: number;
  kind: "rental" | "business";
}

function scenario(rng: SeededRng, pairs: readonly Pair[]): Scenario {
  const [resident, work] = rng.pick(pairs);
  return {
    resident,
    work,
    taxYear: rng.pick(TAX_YEARS),
    filingStatus: rng.pick(FILING_STATUSES),
    wagesCents: rng.cents(40_000, 160_000),
    otherCents: rng.cents(20_000, 80_000),
    withheldCents: rng.cents(0, 6_000),
    kind: rng.pick(["rental", "business"] as const),
  };
}

function run(s: Scenario, wageState: FilingStateCode, nrSourceCents: number, otherCents: number): Result {
  const input: TaxReturnInputDraft = {
    taxYear: s.taxYear,
    filingStatus: s.filingStatus,
    state: s.resident,
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic",
        state: wageState,
        box1WagesCents: s.wagesCents,
        box2FedWithheldCents: 0,
        box3SsWagesCents: 0,
        box7SocialSecurityTipsCents: 0,
        socialSecurityTaxWithheldCents: 0,
        box6MedicareWithheldCents: 0,
        box16StateWagesCents: 0,
        box17StateWithheldCents: wageState === s.work ? s.withheldCents : 0,
      },
    ],
    ...(otherCents > 0 && s.kind === "rental" ? { scheduleEOrdinaryIncomeCents: otherCents } : {}),
    ...(otherCents > 0 && s.kind === "business" ? { scheduleCNetProfitCents: otherCents } : {}),
    partYearStates: [
      { state: s.resident, residency: "full_year" },
      { state: s.work, residency: "nonresident", stateSourceIncomeCents: nrSourceCents },
    ],
  };
  return calculateReturn(input);
}

function rows(result: Result, s: Scenario) {
  const all = result.stateReturns ?? [];
  const res = all.find((row) => row.code === s.resident);
  const nr = all.find((row) => row.code === s.work);
  if (!res || !nr) throw new Error(`missing rows for ${s.resident}/${s.work}`);
  return { res, nr, summary: summarizeMultiStateReturns(all) };
}

const lineAmount = (lines: readonly { line: string; amountCents: number }[], line: string): number | undefined =>
  lines.find((row) => row.line === line)?.amountCents;

const DC_EXTRA_PAIRS: readonly Pair[] = [
  ["NY", "DC"],
  ["NJ", "DC"],
  ["CA", "DC"],
  ["PA", "DC"],
  ["NC", "DC"],
];

const ALL_RECIPROCAL_AND_DC_PAIRS: readonly Pair[] = [...RECIPROCAL_PAIRS, ...DC_EXTRA_PAIRS];

interface RatioScenario extends Scenario {
  interestCents: number;
}

function runWithRatio(s: RatioScenario, wageState: FilingStateCode, apportionmentRatio: number, otherCents: number): Result {
  const input: TaxReturnInputDraft = {
    taxYear: s.taxYear,
    filingStatus: s.filingStatus,
    state: s.resident,
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic",
        state: wageState,
        box1WagesCents: s.wagesCents,
        box2FedWithheldCents: 0,
        box3SsWagesCents: 0,
        box7SocialSecurityTipsCents: 0,
        socialSecurityTaxWithheldCents: 0,
        box6MedicareWithheldCents: 0,
        box16StateWagesCents: 0,
        box17StateWithheldCents: wageState === s.work ? s.withheldCents : 0,
      },
    ],
    ...(s.interestCents > 0
      ? {
          form1099Ints: [
            {
              id: "i1",
              payer: "Resident Bank",
              box1InterestCents: s.interestCents,
              box3UsTreasuryInterestCents: 0,
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: 0,
            },
          ],
        }
      : {}),
    ...(otherCents > 0 && s.kind === "rental" ? { scheduleEOrdinaryIncomeCents: otherCents } : {}),
    ...(otherCents > 0 && s.kind === "business" ? { scheduleCNetProfitCents: otherCents } : {}),
    partYearStates: [
      { state: s.resident, residency: "full_year" },
      { state: s.work, residency: "nonresident", apportionmentRatio },
    ],
  };
  return calculateReturn(input);
}

describe("state wage reciprocity on wage-only and mixed income", () => {
  it("exempts pure reciprocal W-2 wages, refunds work-state withholding, and claims no resident credit", () => {
    runProperty({
      name: "pure W-2 reciprocity across every statutory pair in both directions",
      runs: 120,
      baseSeed: 0x2ec1_0001,
      generate: (rng) => scenario(rng, RECIPROCAL_PAIRS),
      check: (s) => {
        const result = run(s, s.work, s.wagesCents, 0);
        const { res, nr, summary } = rows(result, s);
        expect(nr.taxableIncomeCents).toBe(0);
        expect(nr.totalTaxCents).toBe(0);
        expect(nr.refundCents).toBe(s.withheldCents);
        expect(nr.amountOwedCents).toBe(0);
        expect(res.otherStateTaxCreditCents).toBe(0);
        expect(summary.totalOtherStateTaxCreditCents).toBe(0);
        expect(summary.totalTaxCents).toBe(res.totalTaxCents);
        expect(lineAmount(nr.lines, "Reciprocity")).toBe(s.wagesCents);
        expect(nr.lines.filter((row) => row.line === "Tax" || row.line === "Taxable").every((row) => row.amountCents === 0)).toBe(true);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("taxes only non-wage work-state income exactly as if the reciprocal wages were never sourced there", () => {
    runProperty({
      name: "mixed W-2 + Schedule C/E reciprocity equals wage-free sourcing",
      runs: 120,
      baseSeed: 0x2ec1_0002,
      generate: (rng) => scenario(rng, RECIPROCAL_PAIRS),
      check: (s) => {
        const mixed = rows(run(s, s.work, s.wagesCents + s.otherCents, s.otherCents), s);
        const control = rows(run(s, s.resident, s.otherCents, s.otherCents), s);
        expect(mixed.nr.taxableIncomeCents).toBe(control.nr.taxableIncomeCents);
        expect(mixed.nr.apportionedTaxBeforeCreditsCents).toBe(control.nr.apportionedTaxBeforeCreditsCents);
        expect(mixed.nr.totalTaxCents).toBe(control.nr.totalTaxCents);
        expect(mixed.res.apportionedTaxBeforeCreditsCents).toBe(control.res.apportionedTaxBeforeCreditsCents);
        expect(mixed.res.otherStateTaxCreditCents).toBe(control.res.otherStateTaxCreditCents);
        expect(mixed.nr.apportionmentRatio).toBe(control.nr.apportionmentRatio);
        expect(mixed.nr.apportionmentRatio).toBeGreaterThan(0);
        expect(lineAmount(mixed.nr.lines, "Reciprocity")).toBe(s.wagesCents);
        expect(lineAmount(control.nr.lines, "Reciprocity")).toBeUndefined();
      },
    });
  });

  it("settles erroneous work-state withholding as a refund net of tax on non-wage income only", () => {
    runProperty({
      name: "mixed reciprocity withholding settlement",
      runs: 100,
      baseSeed: 0x2ec1_0003,
      generate: (rng) => scenario(rng, RECIPROCAL_PAIRS),
      check: (s) => {
        const result = run(s, s.work, s.wagesCents + s.otherCents, s.otherCents);
        const { nr } = rows(result, s);
        expect(nr.withholdingCents).toBe(s.withheldCents);
        expect(nr.refundCents - nr.amountOwedCents).toBe(s.withheldCents + (nr.refundableCreditsCents ?? 0) - nr.totalTaxCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("caps the resident credit at the work-state tax on non-wage income and never at tax on reciprocal wages", () => {
    runProperty({
      name: "reciprocity OSTC non-double-counting",
      runs: 100,
      baseSeed: 0x2ec1_0004,
      generate: (rng) => ({ ...scenario(rng, RECIPROCAL_PAIRS), kind: "rental" as const }),
      check: (s) => {
        const result = run(s, s.work, s.wagesCents + s.otherCents, s.otherCents);
        const { res, nr, summary } = rows(result, s);
        const agi = result.federal.agiCents;
        const residentTax = res.apportionedTaxBeforeCreditsCents;
        const nonWageShareCap = Math.ceil((residentTax * s.otherCents) / agi + residentTax / 1_000) + 2;
        expect(res.otherStateTaxCreditCents).toBeLessThanOrEqual(nr.apportionedTaxBeforeCreditsCents);
        expect(res.otherStateTaxCreditCents).toBeLessThanOrEqual(nonWageShareCap);
        expect(nr.otherStateTaxCreditCents).toBe(0);
        expect(summary.totalOtherStateTaxCreditCents).toBeLessThanOrEqual(nr.apportionedTaxBeforeCreditsCents);
        expect(summary.totalTaxCents).toBe(summary.totalTaxBeforeCreditsCents - summary.totalOtherStateTaxCreditCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("fully exempts a mixed-income filer whose only work-state income is reciprocal wages", () => {
    runProperty({
      name: "mixed income with wage-only work-state source",
      runs: 80,
      baseSeed: 0x2ec1_0005,
      generate: (rng) => scenario(rng, RECIPROCAL_PAIRS),
      check: (s) => {
        const result = run(s, s.work, s.wagesCents, s.otherCents);
        const { res, nr } = rows(result, s);
        expect(nr.taxableIncomeCents).toBe(0);
        expect(nr.totalTaxCents).toBe(0);
        expect(nr.refundCents).toBe(s.withheldCents);
        expect(res.otherStateTaxCreditCents).toBe(0);
        expect(lineAmount(nr.lines, "Reciprocity")).toBe(s.wagesCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("keeps full wage sourcing and the resident credit for non-reciprocal and reverse-credit pairs", () => {
    runProperty({
      name: "non-reciprocal pairs never exclude wages",
      runs: 80,
      baseSeed: 0x2ec1_0006,
      generate: (rng) => scenario(rng, [...NON_RECIPROCAL_PAIRS, ...REVERSE_CREDIT_PAIRS]),
      check: (s) => {
        const result = run(s, s.work, s.wagesCents + s.otherCents, s.otherCents);
        const { res, nr } = rows(result, s);
        const control = rows(run(s, s.resident, s.otherCents, s.otherCents), s);
        const reverse = REVERSE_CREDIT_PAIRS.some(([a, b]) => a === s.resident && b === s.work);
        expect(lineAmount(nr.lines, "Reciprocity")).toBeUndefined();
        expect(nr.apportionmentRatio).toBeGreaterThan(control.nr.apportionmentRatio);
        expect(nr.apportionedTaxBeforeCreditsCents).toBeGreaterThanOrEqual(control.nr.apportionedTaxBeforeCreditsCents);
        if (res.apportionedTaxBeforeCreditsCents > 0 && nr.apportionedTaxBeforeCreditsCents > 0) {
          expect(reverse ? nr.otherStateTaxCreditCents : res.otherStateTaxCreditCents).toBeGreaterThan(0);
        }
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("excludes wages for DC nonresidents whose resident state is not a DC reciprocity partner", () => {
    const s: Scenario = {
      resident: "NY",
      work: "DC",
      taxYear: 2025,
      filingStatus: "single",
      wagesCents: 9_000_000,
      otherCents: 2_500_000,
      withheldCents: 150_000,
      kind: "business",
    };
    const result = run(s, "DC", s.wagesCents + s.otherCents, s.otherCents);
    const { nr } = rows(result, s);
    expect(lineAmount(nr.lines, "Reciprocity")).toBe(s.wagesCents);
    expect(nr.refundCents - nr.amountOwedCents).toBe(s.withheldCents + (nr.refundableCreditsCents ?? 0) - nr.totalTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("produces $0 PA tax and $0 NJ credit for a 2025 NJ-PA commuter with $100k PA wages, $500 NJ interest, and apportionmentRatio", () => {
    const s: RatioScenario = {
      resident: "NJ",
      work: "PA",
      taxYear: 2025,
      filingStatus: "single",
      wagesCents: 10_000_000,
      otherCents: 0,
      interestCents: 50_000,
      withheldCents: 307_000,
      kind: "rental",
    };
    for (const ratio of [100_000 / 100_500, 0.995]) {
      const result = runWithRatio(s, "PA", ratio, 0);
      const { res, nr, summary } = rows(result, s);
      expect(nr.taxableIncomeCents).toBe(0);
      expect(nr.totalTaxCents).toBe(0);
      expect(nr.refundCents).toBe(s.withheldCents);
      expect(nr.amountOwedCents).toBe(0);
      expect(res.otherStateTaxCreditCents).toBe(0);
      expect(summary.totalOtherStateTaxCreditCents).toBe(0);
      expect(summary.totalTaxCents).toBe(res.totalTaxCents);
      expect(result.invariants).toEqual([]);
    }
  });

  it("exempts work-state wages across all 30 reciprocal pairs and DC when apportionmentRatio is supplied with resident-only interest", () => {
    runProperty({
      name: "mixed-income apportionmentRatio reciprocity with resident-only bank interest",
      runs: 160,
      baseSeed: 0x2ec1_0007,
      generate: (rng): RatioScenario => ({
        ...scenario(rng, ALL_RECIPROCAL_AND_DC_PAIRS),
        otherCents: 0,
        interestCents: rng.cents(500, 15_000),
      }),
      check: (s) => {
        const ratio = Math.floor((s.wagesCents / (s.wagesCents + s.interestCents)) * 1_000) / 1_000;
        const result = runWithRatio(s, s.work, ratio, 0);
        const { res, nr, summary } = rows(result, s);
        expect(nr.taxableIncomeCents).toBe(0);
        expect(nr.totalTaxCents).toBe(0);
        expect(nr.refundCents).toBe(s.withheldCents);
        expect(nr.amountOwedCents).toBe(0);
        expect(res.otherStateTaxCreditCents).toBe(0);
        expect(summary.totalOtherStateTaxCreditCents).toBe(0);
        expect(summary.totalTaxCents).toBe(res.totalTaxCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("taxes only work-state non-wage Schedule C/E income and caps resident credit when apportionmentRatio is supplied", () => {
    runProperty({
      name: "mixed-income apportionmentRatio reciprocity with work-state Schedule C/E income",
      runs: 140,
      baseSeed: 0x2ec1_0008,
      generate: (rng): RatioScenario => ({ ...scenario(rng, ALL_RECIPROCAL_AND_DC_PAIRS), interestCents: rng.cents(500, 10_000) }),
      check: (s) => {
        const total = s.wagesCents + s.otherCents + s.interestCents;
        const ratio = (s.wagesCents + s.otherCents) / total;
        const result = runWithRatio(s, s.work, ratio, s.otherCents);
        const { res, nr, summary } = rows(result, s);
        const fullRatioControl = rows(runWithRatio(s, s.resident, ratio, s.otherCents), s);
        const nonWageControl = rows(runWithRatio(s, s.resident, s.otherCents / total, s.otherCents), s);
        const taxSlack = Math.ceil(total * 0.0002) + 200;
        expect(lineAmount(nr.lines, "Reciprocity")).toBe(s.wagesCents);
        expect(nr.apportionmentRatio).toBeGreaterThan(0);
        expect(nr.apportionmentRatio).toBeLessThan(ratio);
        expect(nr.apportionedTaxBeforeCreditsCents).toBeLessThanOrEqual(fullRatioControl.nr.apportionedTaxBeforeCreditsCents);
        expect(nr.totalTaxCents).toBeLessThanOrEqual(nonWageControl.nr.totalTaxCents + taxSlack);
        expect(res.otherStateTaxCreditCents).toBeLessThanOrEqual(nr.apportionedTaxBeforeCreditsCents);
        expect(res.otherStateTaxCreditCents).toBeLessThanOrEqual(nonWageControl.res.otherStateTaxCreditCents + taxSlack);
        expect(nr.otherStateTaxCreditCents).toBe(0);
        expect(nr.refundCents - nr.amountOwedCents).toBe(s.withheldCents + (nr.refundableCreditsCents ?? 0) - nr.totalTaxCents);
        expect(summary.totalTaxCents).toBe(summary.totalTaxBeforeCreditsCents - summary.totalOtherStateTaxCreditCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
