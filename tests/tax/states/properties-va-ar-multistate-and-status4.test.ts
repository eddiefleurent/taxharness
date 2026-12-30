import { describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const roundHalfUp = (num: bigint, den: bigint): number => Number((2n * num + den) / (2n * den));
const roundToMode = (num: bigint, den: bigint, mode: RoundingMode): number =>
  mode === "wholeDollar" ? roundHalfUp(num, den * 100n) * 100 : roundHalfUp(num, den);

const AR_STD_DEDUCTION_PER_FILER: Record<TaxYear, number> = { 2022: 2_270, 2023: 2_340, 2024: 2_410, 2025: 2_470, 2026: 2_540 };

interface ArPublishedSchedule {
  edges: readonly [number, number, number, number];
  topRateBps: number;
  lowerLimit: number;
  upperSubtractionCents: number;
  firstAdjustment: number;
  wideMidpoints: readonly number[];
  highThreshold: number;
  highBaseCents: number;
  tableShift?: number;
}

const AR_PUBLISHED_SCHEDULES: Record<TaxYear, ArPublishedSchedule> = {
  2022: {
    edges: [5_099, 10_299, 14_699, 24_299],
    topRateBps: 490,
    lowerLimit: 87_000,
    upperSubtractionCents: 16_720,
    firstAdjustment: 460,
    wideMidpoints: [87_500, 91_000],
    highThreshold: 94_000,
    highBaseCents: 443_880,
  },
  2023: {
    edges: [5_299, 10_599, 15_099, 24_999],
    topRateBps: 470,
    lowerLimit: 89_600,
    upperSubtractionCents: 15_370,
    firstAdjustment: 430,
    wideMidpoints: [90_100, 91_000, 93_700],
    highThreshold: 100_000,
    highBaseCents: 454_630,
  },
  2024: {
    edges: [5_499, 10_899, 15_599, 25_699],
    topRateBps: 390,
    lowerLimit: 92_300,
    upperSubtractionCents: 8_740,
    firstAdjustment: 310,
    wideMidpoints: [94_400],
    highThreshold: 100_000,
    highBaseCents: 381_260,
  },
  2025: {
    edges: [5_599, 11_199, 15_999, 26_399],
    topRateBps: 390,
    lowerLimit: 94_700,
    upperSubtractionCents: 8_930,
    firstAdjustment: 310,
    wideMidpoints: [],
    highThreshold: 100_000,
    highBaseCents: 380_900,
    tableShift: 75_001,
  },
  2026: {
    edges: [5_799, 11_499, 16_499, 27_199],
    topRateBps: 370,
    lowerLimit: 97_500,
    upperSubtractionCents: 8_160,
    firstAdjustment: 290,
    wideMidpoints: [],
    highThreshold: 100_500,
    highBaseCents: 363_500,
    tableShift: 75_001,
  },
};

function arPublishedExactTaxCents(taxYear: TaxYear, taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  const s = AR_PUBLISHED_SCHEDULES[taxYear];
  const upperAt = (cents: number): number => {
    if (cents >= d(s.highThreshold)) {
      return s.highBaseCents + roundHalfUp(BigInt(cents - d(s.highThreshold)) * BigInt(s.topRateBps), 10_000n);
    }
    const bands = Math.ceil((cents - d(s.lowerLimit)) / d(100));
    const wide = s.wideMidpoints.filter((edge) => cents > d(edge)).length;
    const adj = Math.max(0, s.firstAdjustment - (bands - wide - 1) * 10);
    return Math.min(s.highBaseCents, roundHalfUp(BigInt(cents) * BigInt(s.topRateBps), 10_000n) - s.upperSubtractionCents - d(adj));
  };
  if (taxableCents > d(s.lowerLimit)) return upperAt(taxableCents);
  const rates = [0, 200, 300, 340, s.topRateBps];
  let prev = 0;
  let total = 0;
  for (const [index, capDollars] of [...s.edges, Number.MAX_SAFE_INTEGER].entries()) {
    const cap = capDollars === Number.MAX_SAFE_INTEGER ? taxableCents : Math.min(taxableCents, d(capDollars));
    if (cap > prev) total += roundHalfUp(BigInt(cap - prev) * BigInt(rates[index]!), 10_000n);
    prev = cap;
  }
  return Math.min(total, upperAt(d(s.lowerLimit) + 1));
}

function arPublishedRegularTaxCents(taxYear: TaxYear, taxableCents: number, mode: RoundingMode): number {
  const s = AR_PUBLISHED_SCHEDULES[taxYear];
  const dollars = Math.floor(Math.max(0, taxableCents) / 100);
  let raw: number;
  if (s.tableShift === undefined || taxableCents <= 0 || dollars > s.highThreshold) {
    raw = arPublishedExactTaxCents(taxYear, taxableCents);
  } else {
    const start = dollars < s.tableShift ? Math.floor(dollars / 100) * 100 : Math.floor((dollars - 1) / 100) * 100 + 1;
    raw = Math.floor((arPublishedExactTaxCents(taxYear, d(start + 50)) + 50) / 100) * 100;
  }
  return mode === "wholeDollar" ? roundHalfUp(BigInt(raw), 100n) * 100 : raw;
}

function vaScheduleOscCapCents(
  vaTaxCents: number,
  vaTaxableCents: number,
  otherTaxableCents: number,
  otherSourceCents: number,
  otherRatio: number,
  mode: RoundingMode,
): number {
  if (vaTaxCents <= 0 || vaTaxableCents <= 0 || otherSourceCents <= 0) return 0;
  const ratioBp = BigInt(Math.round(otherRatio * 10_000));
  const line3Cents =
    otherTaxableCents <= otherSourceCents
      ? otherTaxableCents
      : Math.min(otherSourceCents, roundToMode(BigInt(otherTaxableCents) * ratioBp, 10_000n, mode));
  if (line3Cents <= 0) return 0;
  if (line3Cents >= vaTaxableCents) return vaTaxCents;
  const line8PerMille = Math.max(1, roundHalfUp(BigInt(line3Cents) * 1_000n, BigInt(vaTaxableCents)));
  return Math.min(vaTaxCents, roundToMode(BigInt(vaTaxCents) * BigInt(line8PerMille), 1_000n, mode));
}

function twoWorkStateDraft(
  taxYear: TaxYear,
  home: "VA" | "AR" | "MD" | "KY",
  filingStatus: "single" | "mfj",
  wagesDollars: number,
  interestDollars: number,
  nySourceDollars: number,
  gaSourceDollars: number,
  roundingMode: RoundingMode = "cents",
  reverseOrder = false,
): TaxReturnInputDraft {
  const away = [
    { state: "NY" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(nySourceDollars) },
    { state: "GA" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(gaSourceDollars) },
  ];
  return {
    taxYear,
    state: home,
    filingStatus,
    roundingMode,
    primaryAge: 40,
    ...(filingStatus === "mfj" ? { spouseAge: 40 } : {}),
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Corp", state: home, box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
    ...(interestDollars > 0 ? { form1099Ints: [{ id: "i", payer: "Bank", owner: "primary", box1InterestCents: d(interestDollars) }] } : {}),
    partYearStates: [{ state: home, residency: "full_year" }, ...(reverseOrder ? [...away].reverse() : away)],
  };
}

describe("Virginia Schedule OSC lines 3, 4, 8, and 9 without explicit doubleTaxedIncomeCents", () => {
  it("computes exact 2024 and 2025 Schedule OSC credits on VA taxable income and other-state qualifying taxable income", () => {
    const expected: readonly { year: 2024 | 2025; status: "single" | "mfj"; creditCents: number; totalTaxCents: number }[] = [
      { year: 2024, status: "single", creditCents: 182_048, totalTaxCents: 427_980 },
      { year: 2024, status: "mfj", creditCents: 161_082, totalTaxCents: 394_723 },
      { year: 2025, status: "single", creditCents: 179_596, totalTaxCents: 428_994 },
      { year: 2025, status: "mfj", creditCents: 159_162, totalTaxCents: 393_768 },
    ];
    for (const tc of expected) {
      const result = calculateReturn(twoWorkStateDraft(tc.year, "VA", tc.status, 110_000, 10_000, 24_000, 12_000));
      expect(result.invariants).toEqual([]);
      const va = result.stateReturns?.find((row) => row.code === "VA");
      expect(va?.otherStateTaxCreditCents).toBe(tc.creditCents);
      expect(va?.totalTaxCents).toBe(tc.totalTaxCents);
    }
  });

  it("matches Schedule OSC Line 3 / Line 4 rounded to 0.1% across randomized multi-state profiles", () => {
    runProperty({
      name: "VA_SCHEDULE_OSC_LINE3_LINE4",
      runs: 60,
      baseSeed: 0x5641_05c1,
      generate: (rng) => {
        const wages = rng.int(60_000, 260_000);
        const nyPct = rng.int(8, 35);
        const gaPct = rng.int(5, 25);
        return {
          taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
          filingStatus: rng.pick(["single", "mfj"] as const),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wages,
          nySource: Math.round((wages * nyPct) / 100),
          gaSource: Math.round((wages * gaPct) / 100),
        };
      },
      check: ({ taxYear, filingStatus, roundingMode, wages, nySource, gaSource }) => {
        const forward = calculateReturn(twoWorkStateDraft(taxYear, "VA", filingStatus, wages, 0, nySource, gaSource, roundingMode, false));
        const reversed = calculateReturn(twoWorkStateDraft(taxYear, "VA", filingStatus, wages, 0, nySource, gaSource, roundingMode, true));
        expect(forward.invariants).toEqual([]);
        const va = forward.stateReturns!.find((row) => row.code === "VA")!;
        const ny = forward.stateReturns!.find((row) => row.code === "NY")!;
        const ga = forward.stateReturns!.find((row) => row.code === "GA")!;
        const vaRev = reversed.stateReturns!.find((row) => row.code === "VA")!;
        const gaCap = vaScheduleOscCapCents(
          va.apportionedTaxBeforeCreditsCents,
          va.taxableIncomeCents,
          ga.taxableIncomeCents,
          d(gaSource),
          ga.apportionmentRatio,
          roundingMode,
        );
        const nyCap = vaScheduleOscCapCents(
          va.apportionedTaxBeforeCreditsCents,
          va.taxableIncomeCents,
          ny.taxableIncomeCents,
          d(nySource),
          ny.apportionmentRatio,
          roundingMode,
        );
        const expectedGa = Math.min(gaCap, ga.apportionedTaxBeforeCreditsCents, va.apportionedTaxBeforeCreditsCents);
        const expectedNy = Math.min(
          nyCap,
          ny.apportionedTaxBeforeCreditsCents,
          Math.max(0, va.apportionedTaxBeforeCreditsCents - expectedGa),
        );
        expect(va.otherStateTaxCreditCents).toBe(expectedGa + expectedNy);
        expect(vaRev.otherStateTaxCreditCents).toBe(va.otherStateTaxCreditCents);
        if (roundingMode === "wholeDollar") {
          expect(va.otherStateTaxCreditCents % 100).toBe(0);
        }
      },
    });
  });
});

describe("Arkansas AR1000TC Line 2 aggregate three-step calculation across multiple outside states", () => {
  it("matches official 2024 and 2025 AR1000TC three-step totals when GA and NY are both removed", () => {
    const expected: readonly { year: 2024 | 2025; status: "single" | "mfj"; creditCents: number; totalTaxCents: number }[] = [
      { year: 2024, status: "single", creditCents: 172_646, totalTaxCents: 274_315 },
      { year: 2024, status: "mfj", creditCents: 161_082, totalTaxCents: 273_580 },
      { year: 2025, status: "single", creditCents: 173_167, totalTaxCents: 273_200 },
      { year: 2025, status: "mfj", creditCents: 159_162, totalTaxCents: 274_672 },
    ];
    for (const tc of expected) {
      const result = calculateReturn(twoWorkStateDraft(tc.year, "AR", tc.status, 110_000, 10_000, 24_000, 12_000));
      expect(result.invariants).toEqual([]);
      const ar = result.stateReturns?.find((row) => row.code === "AR");
      expect(ar?.otherStateTaxCreditCents).toBe(tc.creditCents);
      expect(ar?.totalTaxCents).toBe(tc.totalTaxCents);
    }
  });

  it("equals Step 1 minus Step 2 with all outside income removed without double-counting the upper-income cliff", () => {
    runProperty({
      name: "AR_1000TC_AGGREGATE_MULTISTATE",
      runs: 60,
      baseSeed: 0xa100_07c2,
      generate: (rng) => {
        const wages = rng.int(103_000, 140_000);
        const nySource = rng.int(10_000, 28_000);
        const gaSource = rng.int(10_000, 28_000);
        return {
          taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
          filingStatus: rng.pick(["single", "mfj"] as const),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wages,
          nySource,
          gaSource,
        };
      },
      check: ({ taxYear, filingStatus, roundingMode, wages, nySource, gaSource }) => {
        const full = calculateReturn(twoWorkStateDraft(taxYear, "AR", filingStatus, wages, 0, nySource, gaSource, roundingMode, false));
        const reversed = calculateReturn(twoWorkStateDraft(taxYear, "AR", filingStatus, wages, 0, nySource, gaSource, roundingMode, true));
        expect(full.invariants).toEqual([]);
        const ar = full.stateReturns!.find((row) => row.code === "AR")!;
        const ny = full.stateReturns!.find((row) => row.code === "NY")!;
        const ga = full.stateReturns!.find((row) => row.code === "GA")!;
        const arRev = reversed.stateReturns!.find((row) => row.code === "AR")!;
        const filers = filingStatus === "mfj" ? 2 : 1;
        const stdDedCents = d(AR_STD_DEDUCTION_PER_FILER[taxYear] * filers);
        const taxableAllCents = Math.max(0, d(wages) - stdDedCents);
        const taxableWithoutCents = Math.max(0, taxableAllCents - d(nySource + gaSource));
        const step1 = arPublishedRegularTaxCents(taxYear, taxableAllCents, roundingMode);
        const step2 = arPublishedRegularTaxCents(taxYear, taxableWithoutCents, roundingMode);
        const step3 = Math.max(0, step1 - step2);
        const personalCredits = d(29 * filers);
        const expectedPreCredit = Math.max(0, step1 - personalCredits);
        const actualOtherTax = ny.apportionedTaxBeforeCreditsCents + ga.apportionedTaxBeforeCreditsCents;
        const expectedCredit = Math.min(expectedPreCredit, step3, actualOtherTax);
        expect(ar.apportionedTaxBeforeCreditsCents).toBe(expectedPreCredit);
        expect(ar.otherStateTaxCreditCents).toBe(expectedCredit);
        expect(ar.totalTaxCents).toBe(expectedPreCredit - expectedCredit);
        expect(arRev.otherStateTaxCreditCents).toBe(expectedCredit);
        expect(ar.otherStateTaxCredits.reduce((acc, item) => acc + item.creditCents, 0)).toBe(expectedCredit);
        if (roundingMode === "wholeDollar") {
          for (const item of ar.otherStateTaxCredits) expect(item.creditCents % 100).toBe(0);
        }
      },
    });
  });

  it("removes both outside states from the earning spouses together under Filing Status 4", () => {
    const build = (nyPrimary: number, gaSpouse: number) =>
      calculateReturn({
        taxYear: 2024,
        state: "AR",
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          { id: "p-ar", owner: "primary", employer: "AR1", state: "AR", box1WagesCents: d(85_000), box2FedWithheldCents: 0 },
          ...(nyPrimary > 0
            ? [
                {
                  id: "p-ny",
                  owner: "primary" as const,
                  employer: "NY1",
                  state: "NY",
                  box1WagesCents: d(nyPrimary),
                  box2FedWithheldCents: 0,
                },
              ]
            : []),
          { id: "s-ar", owner: "spouse", employer: "AR2", state: "AR", box1WagesCents: d(85_000), box2FedWithheldCents: 0 },
          ...(gaSpouse > 0
            ? [{ id: "s-ga", owner: "spouse" as const, employer: "GA1", state: "GA", box1WagesCents: d(gaSpouse), box2FedWithheldCents: 0 }]
            : []),
        ],
        ...(nyPrimary > 0 && gaSpouse > 0
          ? {
              partYearStates: [
                { state: "AR", residency: "full_year" },
                { state: "NY", residency: "nonresident", stateSourceIncomeCents: d(nyPrimary), actualOtherStateTaxPaidCents: d(5_000) },
                { state: "GA", residency: "nonresident", stateSourceIncomeCents: d(gaSpouse), actualOtherStateTaxPaidCents: d(5_000) },
              ],
            }
          : {}),
      });
    const full = build(20_000, 20_000);
    const ar = full.stateReturns!.find((row) => row.code === "AR")!;
    const step1 = arPublishedRegularTaxCents(2024, d(105_000 - 2_410), "cents") * 2;
    const step2 = arPublishedRegularTaxCents(2024, d(85_000 - 2_410), "cents") * 2;
    expect(full.invariants).toEqual([]);
    expect(ar.apportionedTaxBeforeCreditsCents).toBe(step1 - d(58));
    expect(ar.otherStateTaxCreditCents).toBe(step1 - step2);
    expect(ar.totalTaxCents).toBe(step2 - d(58));
  });
});

describe("Arkansas Filing Status 4 Additional Tax Credit ($60) for one-earner married couples", () => {
  it("grants the $60 credit via Status 4 when an itemized one-earner married couple has a $0-income spouse", () => {
    runProperty({
      name: "AR_STATUS4_ONE_EARNER_ITEMIZED_CREDIT",
      runs: 50,
      baseSeed: 0xa100_0060,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        earner: rng.pick(["primary", "spouse"] as const),
        wages: rng.int(65_000, 550_000),
        mortgage: rng.int(12_000, 30_000),
        realEstate: rng.int(2_000, 10_000),
        deps: rng.int(0, 3),
      }),
      check: ({ taxYear, earner, wages, mortgage, realEstate, deps }) => {
        const dependents = Array.from({ length: deps }, () => ({
          age: 8,
          qualifyingChildUnder17: true,
          meetsCitizenshipRequirement: true,
          tin: "work_ssn" as const,
        }));
        const draft = (filingStatus: FilingStatus): TaxReturnInputDraft => ({
          taxYear,
          state: "AR",
          filingStatus,
          primaryAge: 42,
          ...(filingStatus === "mfj" ? { spouseAge: 42 } : {}),
          w2s: [
            {
              id: "w",
              owner: filingStatus === "mfj" ? earner : "primary",
              employer: "S",
              box1WagesCents: d(wages),
              box2FedWithheldCents: 0,
            },
          ],
          scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(mortgage), realEstateTaxesCents: d(realEstate) },
          federalDependentCredits: { dependents },
        });
        const mfj = calculateReturn(draft("mfj"));
        const single = calculateReturn(draft("single"));
        expect(mfj.invariants).toEqual([]);
        expect(single.invariants).toEqual([]);
        const mfjBracket = mfj.state.lines.find((line) => line.line === "6")?.amountCents ?? 0;
        const singleBracket = single.state.lines.find((line) => line.line === "6")?.amountCents ?? 0;
        const mfjCredits = mfj.state.lines.find((line) => line.line === "7")?.amountCents ?? 0;
        expect(mfjBracket).toBe(singleBracket);
        expect(mfjCredits).toBe(d(29 * (2 + deps) + 60));
        expect(mfj.state.totalTaxCents).toBe(mfjBracket - mfjCredits);
      },
    });
  });

  it("keeps standard-deduction one-earner couples and negative-spouse-income couples on Status 2", () => {
    const std2024 = calculateReturn({
      taxYear: 2024,
      state: "AR",
      filingStatus: "mfj",
      w2s: [{ id: "w", owner: "primary", employer: "S", box1WagesCents: d(120_000), box2FedWithheldCents: 0 }],
    });
    expect(std2024.invariants).toEqual([]);
    expect(std2024.state.lines.find((line) => line.line === "3")?.amountCents).toBe(d(4_820));
    expect(std2024.state.lines.find((line) => line.line === "7")?.amountCents).toBe(d(58));

    const negSpouse = calculateReturn({
      taxYear: 2024,
      state: "AR",
      filingStatus: "mfj",
      w2s: [{ id: "w", owner: "primary", employer: "S", box1WagesCents: d(150_000), box2FedWithheldCents: 0 }],
      spouseScheduleCNetProfitCents: -d(5_000),
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
    });
    expect(negSpouse.invariants).toEqual([]);
    expect(negSpouse.state.lines.find((line) => line.line === "7")?.amountCents).toBe(d(58));
  });

  it("does not assign spouse-owned capital gains or unattributed income to primary to create a $60 credit", () => {
    const spouseGain = calculateReturn({
      taxYear: 2024,
      state: "AR",
      filingStatus: "mfj",
      primaryAge: 42,
      spouseAge: 42,
      w2s: [{ id: "w", owner: "primary", employer: "S", box1WagesCents: d(145_000), box2FedWithheldCents: 0 }],
      capitalLots: [
        {
          id: "sp-lt",
          source: "1099-b",
          broker: "Broker",
          owner: "spouse",
          term: "long",
          description: "Spouse shares",
          dateAcquired: "2020-01-01",
          dateSold: "2024-06-01",
          proceedsCents: d(300_000),
          costBasisCents: 0,
        },
      ],
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
    });
    expect(spouseGain.invariants).toEqual([]);
    expect(spouseGain.state.lines.find((line) => line.line === "7")?.amountCents).toBe(d(58));
    const primaryTax = arPublishedRegularTaxCents(2024, d(145_000) - d(Math.round(24_000 * 0.49)), "cents");
    const spouseTax = arPublishedRegularTaxCents(2024, d(150_000) - d(24_000 - Math.round(24_000 * 0.49)), "cents");
    const jointTax = arPublishedRegularTaxCents(2024, d(295_000) - d(24_000), "cents");
    expect(spouseGain.state.totalTaxCents).toBe(Math.min(jointTax, primaryTax + spouseTax) - d(58));

    const unattributedRental = calculateReturn({
      taxYear: 2024,
      state: "AR",
      filingStatus: "mfj",
      primaryAge: 42,
      spouseAge: 42,
      w2s: [{ id: "w", owner: "primary", employer: "S", box1WagesCents: d(145_000), box2FedWithheldCents: 0 }],
      scheduleEOrdinaryIncomeCents: d(50_000),
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
    });
    expect(unattributedRental.invariants).toEqual([]);
    expect(unattributedRental.state.lines.find((line) => line.line === "7")?.amountCents).toBe(d(58));
  });

  it("assigns the 50% LTCG exemption only to the long-term spouse and splits joint interest 50/50", () => {
    const mixedGains = calculateReturn({
      taxYear: 2024,
      state: "AR",
      filingStatus: "mfj",
      primaryAge: 42,
      spouseAge: 42,
      capitalLots: [
        {
          id: "p-st",
          source: "1099-b",
          broker: "Broker",
          owner: "primary",
          term: "short",
          description: "Short-term",
          dateAcquired: "2024-01-15",
          dateSold: "2024-06-15",
          proceedsCents: d(120_000),
          costBasisCents: 0,
        },
        {
          id: "s-lt",
          source: "1099-b",
          broker: "Broker",
          owner: "spouse",
          term: "long",
          description: "Long-term",
          dateAcquired: "2020-01-15",
          dateSold: "2024-06-15",
          proceedsCents: d(120_000),
          costBasisCents: 0,
        },
      ],
    });
    expect(mixedGains.invariants).toEqual([]);
    const expectedMixedBeforeCredits =
      arPublishedRegularTaxCents(2024, d(120_000 - 2_410), "cents") + arPublishedRegularTaxCents(2024, d(60_000 - 2_410), "cents");
    expect(mixedGains.state.totalTaxCents).toBe(expectedMixedBeforeCredits - d(58));

    const jointInterest = calculateReturn({
      taxYear: 2024,
      state: "AR",
      filingStatus: "mfj",
      primaryAge: 42,
      spouseAge: 42,
      w2s: [{ id: "w", owner: "primary", employer: "S", box1WagesCents: d(145_000), box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "int", payer: "Bank", owner: "joint", box1InterestCents: d(500) }],
      scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
    });
    expect(jointInterest.invariants).toEqual([]);
    const expectedPrimaryTax = arPublishedRegularTaxCents(2024, d(145_250 - 24_000), "cents");
    const expectedSpouseTax = arPublishedRegularTaxCents(2024, d(250), "cents");
    expect(jointInterest.state.totalTaxCents).toBe(expectedPrimaryTax + expectedSpouseTax - d(58 + 60));
  });
});
