import { describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

type TestYear = 2025 | 2026;
type TestStatus = Extract<FilingStatus, "single" | "mfj">;

function roundMode(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return Math.trunc(cents);
  const sign = cents < 0 ? -1 : 1;
  const abs = BigInt(Math.abs(Math.trunc(cents)));
  const rounded = ((abs + 50n) / 100n) * 100n;
  return sign * Number(rounded);
}

function pctOf(baseCents: number, num: bigint, den: bigint, mode: RoundingMode): number {
  const b = BigInt(Math.max(0, baseCents));
  const rawCents = Number((b * num * 2n + den) / (den * 2n));
  return roundMode(rawCents, mode);
}

interface TierSpec {
  id: "nc30" | "nc50" | "ce" | "cash";
  gross: number;
}

interface OracleResult {
  cashDeductible: number;
  nonCashDeductible: number;
  conservationDeductible: number;
  cashCarryover: number;
  nonCashCarryover: number;
  conservationCarryover: number;
}

function irc170Oracle(args: {
  taxYear: TestYear;
  agiCents: number;
  mode: RoundingMode;
  cashGross: number;
  nonCash30Gross: number;
  nonCash50Gross: number;
  conservationGross: number;
  conservationCarryforwardIn: number;
  conservationIs100Pct: boolean;
}): OracleResult {
  const posAgi = Math.max(0, args.agiCents);
  const cashG = Math.max(0, roundMode(args.cashGross, args.mode));
  const nc30G = Math.max(0, roundMode(args.nonCash30Gross, args.mode));
  const nc50G = Math.max(0, roundMode(args.nonCash50Gross, args.mode));
  const ceG = Math.max(0, roundMode(args.conservationGross, args.mode));
  const ceCfIn = Math.max(0, roundMode(args.conservationCarryforwardIn, args.mode));

  const floor = args.taxYear >= 2026 ? pctOf(posAgi, 1n, 200n, args.mode) : 0;

  const order: TierSpec[] = args.conservationIs100Pct
    ? [
        { id: "nc30", gross: nc30G },
        { id: "nc50", gross: nc50G },
        { id: "cash", gross: cashG },
        { id: "ce", gross: ceG },
      ]
    : [
        { id: "nc30", gross: nc30G },
        { id: "ce", gross: ceG },
        { id: "nc50", gross: nc50G },
        { id: "cash", gross: cashG },
      ];

  let remainingFloor = floor;
  const postFloor: Record<TierSpec["id"], number> = { nc30: 0, nc50: 0, ce: 0, cash: 0 };
  for (const tier of order) {
    const consumed = Math.min(tier.gross, remainingFloor);
    postFloor[tier.id] = tier.gross - consumed;
    remainingFloor -= consumed;
  }

  const cap60 = pctOf(posAgi, 3n, 5n, args.mode);
  const cap50 = pctOf(posAgi, 1n, 2n, args.mode);
  const cap30 = pctOf(posAgi, 3n, 10n, args.mode);
  const capCe = args.conservationIs100Pct ? posAgi : cap50;

  const cashDeductible = Math.min(postFloor.cash, cap60);
  const room50 = Math.max(0, cap50 - cashDeductible);
  const nc50Deductible = Math.min(postFloor.nc50, room50);
  const nc30Deductible = Math.min(postFloor.nc30, cap30, Math.max(0, room50 - nc50Deductible));
  const nonCashDeductible = nc50Deductible + nc30Deductible;
  const ceRoom = Math.max(0, capCe - cashDeductible - nonCashDeductible);
  const ceCurrentDeductible = Math.min(postFloor.ce, ceRoom);
  const ceCarryforwardDeductible = Math.min(ceCfIn, ceRoom - ceCurrentDeductible);
  const conservationDeductible = ceCurrentDeductible + ceCarryforwardDeductible;

  const cashCarryover = postFloor.cash > cashDeductible ? cashG - cashDeductible : 0;
  const nc50Carryover = postFloor.nc50 > nc50Deductible ? nc50G - nc50Deductible : 0;
  const nc30Carryover = postFloor.nc30 > nc30Deductible ? nc30G - nc30Deductible : 0;
  const ceCurrentCarryover = postFloor.ce > ceCurrentDeductible ? ceG - ceCurrentDeductible : 0;
  const ceCarryforwardUnused = ceCfIn - ceCarryforwardDeductible;
  const conservationCarryover = ceCurrentCarryover + ceCarryforwardUnused;

  return {
    cashDeductible,
    nonCashDeductible,
    conservationDeductible,
    cashCarryover,
    nonCashCarryover: nc50Carryover + nc30Carryover,
    conservationCarryover,
  };
}

function makeDraft(args: {
  taxYear: TestYear;
  filingStatus: TestStatus;
  roundingMode: RoundingMode;
  wagesCents: number;
  state?: "WI";
  cashCents: number;
  nonCash30Cents?: number;
  nonCash50Cents?: number;
  conservationCents?: number;
  conservationCarryforwardCents?: number;
  conservationIs100Pct?: boolean;
  scheduleCLossCents?: number;
}): TaxReturnInputDraft {
  return {
    taxYear: args.taxYear,
    filingStatus: args.filingStatus,
    roundingMode: args.roundingMode,
    ...(args.state ? { state: args.state } : {}),
    w2s:
      args.wagesCents > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: args.wagesCents,
              box2FedWithheldCents: 0,
              ...(args.state ? { state: args.state, box17StateWithheldCents: 0 } : {}),
            },
          ]
        : [],
    ...(args.scheduleCLossCents && args.scheduleCLossCents > 0
      ? {
          scheduleCBusinesses: [
            { id: "biz-1", owner: "primary", businessName: "Farm", grossReceiptsCents: 0, suppliesCents: args.scheduleCLossCents },
          ],
        }
      : {}),
    scheduleA: {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: 0,
      charitableCashCents: args.cashCents,
      charitableNonCashCents: args.nonCash30Cents ?? 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
      ...(args.nonCash50Cents && args.nonCash50Cents > 0
        ? {
            lifeInsuranceGift: {
              fairMarketValueCents: args.nonCash50Cents,
              costBasisCents: args.nonCash50Cents,
              charityIsOwnerAndBeneficiary: true,
            },
          }
        : {}),
      ...((args.conservationCents && args.conservationCents > 0) ||
      (args.conservationCarryforwardCents && args.conservationCarryforwardCents > 0)
        ? {
            conservationEasement: {
              fairMarketValueCents: args.conservationCents ?? 0,
              qualifiedFarmerOrRancher: args.conservationIs100Pct === true,
              priorYearCarryforwardCents: args.conservationCarryforwardCents ?? 0,
            },
          }
        : {}),
    },
  };
}

describe("IRC 170(b)(1)(I) & 170(d)(1)(C) charitable floor before AGI ceilings", () => {
  it("matches independent statutory oracle across 2025/2026, Single/MFJ, rounding modes, and all ceiling tiers", () => {
    const years: readonly TestYear[] = [2025, 2026];
    const statuses: readonly TestStatus[] = ["single", "mfj"];
    const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

    runProperty({
      name: "schedule-a-charitable-floor-before-ceilings",
      runs: 250,
      baseSeed: 0x170b_2026,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(years),
        filingStatus: rng.pick(statuses),
        roundingMode: rng.pick(modes),
        wagesCents: rng.bool(0.08) ? 0 : rng.cents(5_000, 1_200_000),
        cashCents: rng.bool(0.15) ? 0 : rng.cents(100, 800_000),
        nonCash30Cents: rng.bool(0.25) ? 0 : rng.cents(100, 450_000),
        nonCash50Cents: rng.bool(0.35) ? 0 : rng.cents(100, 450_000),
        conservationCents: rng.bool(0.4) ? 0 : rng.cents(100, 700_000),
        conservationCarryforwardCents: rng.bool(0.45) ? 0 : rng.cents(100, 500_000),
        conservationIs100Pct: rng.bool(0.5),
      }),
      check: (c) => {
        const res = calculateReturn(makeDraft(c));
        expect(res.invariants).toStrictEqual([]);
        const sa = res.federal.scheduleA;
        if (!sa) throw new Error("Expected Schedule A");
        const expected = irc170Oracle({
          taxYear: c.taxYear,
          agiCents: res.federal.agiCents,
          mode: c.roundingMode,
          cashGross: c.cashCents,
          nonCash30Gross: c.nonCash30Cents,
          nonCash50Gross: c.nonCash50Cents,
          conservationGross: c.conservationCents,
          conservationCarryforwardIn: c.conservationCarryforwardCents,
          conservationIs100Pct: c.conservationIs100Pct,
        });

        expect(sa.charitableCashDeductibleCents).toBe(expected.cashDeductible);
        expect(sa.charitableNonCashDeductibleCents).toBe(expected.nonCashDeductible);
        expect(sa.charitableConservationDeductibleCents).toBe(expected.conservationDeductible);
        expect(sa.charitableCashCarryoverOutCents).toBe(expected.cashCarryover);
        expect(sa.charitableNonCashCarryoverOutCents).toBe(expected.nonCashCarryover);
        expect(sa.charitableConservationCarryoverOutCents).toBe(expected.conservationCarryover);
      },
    });
  });

  it("verifies exact 2026 boundary cases, carryover non-leakage, 100% farmer ordering, and zero/negative AGI", () => {
    const case100k70k = calculateReturn(
      makeDraft({ taxYear: 2026, filingStatus: "single", roundingMode: "cents", wagesCents: 10_000_000, cashCents: 7_000_000 }),
    );
    expect(case100k70k.invariants).toStrictEqual([]);
    expect(case100k70k.federal.scheduleA?.charitableCashDeductibleCents).toBe(6_000_000);
    expect(case100k70k.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(1_000_000);

    const case1m605k = calculateReturn(
      makeDraft({ taxYear: 2026, filingStatus: "single", roundingMode: "cents", wagesCents: 100_000_000, cashCents: 60_500_000 }),
    );
    expect(case1m605k.invariants).toStrictEqual([]);
    expect(case1m605k.federal.scheduleA?.charitableCashDeductibleCents).toBe(60_000_000);
    expect(case1m605k.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(0);

    const case100k50k10k = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 5_000_000,
        nonCash30Cents: 1_000_000,
      }),
    );
    expect(case100k50k10k.invariants).toStrictEqual([]);
    expect(case100k50k10k.federal.scheduleA?.charitableCashDeductibleCents).toBe(5_000_000);
    expect(case100k50k10k.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(0);
    expect(case100k50k10k.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(case100k50k10k.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(1_000_000);

    const caseFloorSpillNoLeak = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "mfj",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 5_000_000,
        nonCash30Cents: 10_000,
        nonCash50Cents: 1_000_000,
      }),
    );
    expect(caseFloorSpillNoLeak.federal.scheduleA?.charitableCashDeductibleCents).toBe(5_000_000);
    expect(caseFloorSpillNoLeak.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(0);
    expect(caseFloorSpillNoLeak.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(caseFloorSpillNoLeak.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(1_000_000);

    const case100PctFarmerAfterCash = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 5_020_000,
        nonCash30Cents: 20_000,
        conservationCents: 5_000_000,
        conservationIs100Pct: true,
      }),
    );
    expect(case100PctFarmerAfterCash.federal.scheduleA?.charitableCashDeductibleCents).toBe(4_990_000);
    expect(case100PctFarmerAfterCash.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(0);
    expect(case100PctFarmerAfterCash.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(case100PctFarmerAfterCash.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(0);
    expect(case100PctFarmerAfterCash.federal.scheduleA?.charitableConservationDeductibleCents).toBe(5_000_000);
    expect(case100PctFarmerAfterCash.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(0);

    const case100PctFarmerCashPartialFloor = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 20_000,
        conservationCents: 1_000_000,
        conservationIs100Pct: true,
      }),
    );
    expect(case100PctFarmerCashPartialFloor.federal.scheduleA?.charitableCashDeductibleCents).toBe(0);
    expect(case100PctFarmerCashPartialFloor.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(0);
    expect(case100PctFarmerCashPartialFloor.federal.scheduleA?.charitableConservationDeductibleCents).toBe(970_000);
    expect(case100PctFarmerCashPartialFloor.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(0);

    const caseCarryforwardExempt400k = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 40_000_000,
        cashCents: 0,
        conservationCents: 0,
        conservationCarryforwardCents: 5_000_000,
        conservationIs100Pct: false,
      }),
    );
    expect(caseCarryforwardExempt400k.invariants).toStrictEqual([]);
    expect(caseCarryforwardExempt400k.federal.scheduleA?.charitableConservationDeductibleCents).toBe(5_000_000);
    expect(caseCarryforwardExempt400k.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(0);

    const caseFarmer100kCash60500 = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 6_050_000,
        conservationCents: 4_000_000,
        conservationIs100Pct: true,
      }),
    );
    expect(caseFarmer100kCash60500.invariants).toStrictEqual([]);
    expect(caseFarmer100kCash60500.federal.scheduleA?.charitableCashDeductibleCents).toBe(6_000_000);
    expect(caseFarmer100kCash60500.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(0);
    expect(caseFarmer100kCash60500.federal.scheduleA?.charitableConservationDeductibleCents).toBe(4_000_000);
    expect(caseFarmer100kCash60500.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(0);

    const caseFarmer100kCashNc50 = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 5_000_000,
        nonCash50Cents: 1_000_000,
        conservationCents: 5_000_000,
        conservationIs100Pct: true,
      }),
    );
    expect(caseFarmer100kCashNc50.invariants).toStrictEqual([]);
    expect(caseFarmer100kCashNc50.federal.scheduleA?.charitableCashDeductibleCents).toBe(5_000_000);
    expect(caseFarmer100kCashNc50.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(caseFarmer100kCashNc50.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(1_000_000);
    expect(caseFarmer100kCashNc50.federal.scheduleA?.charitableConservationDeductibleCents).toBe(5_000_000);
    expect(caseFarmer100kCashNc50.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(0);

    const caseNoFloorLeakWithCarryforward = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 10_000_000,
        cashCents: 0,
        conservationCents: 2_000_000,
        conservationCarryforwardCents: 4_000_000,
        conservationIs100Pct: false,
      }),
    );
    expect(caseNoFloorLeakWithCarryforward.invariants).toStrictEqual([]);
    expect(caseNoFloorLeakWithCarryforward.federal.scheduleA?.charitableConservationDeductibleCents).toBe(5_000_000);
    expect(caseNoFloorLeakWithCarryforward.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(950_000);

    const caseNegAgi = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        wagesCents: 0,
        scheduleCLossCents: 2_000_000,
        cashCents: 500_000,
        nonCash30Cents: 300_000,
        conservationCents: 400_000,
        conservationCarryforwardCents: 250_000,
        conservationIs100Pct: false,
      }),
    );
    expect(caseNegAgi.federal.agiCents).toBeLessThan(0);
    expect(caseNegAgi.federal.scheduleA?.charitableCashDeductibleCents).toBe(0);
    expect(caseNegAgi.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(caseNegAgi.federal.scheduleA?.charitableConservationDeductibleCents).toBe(0);
    expect(caseNegAgi.federal.scheduleA?.charitableCashCarryoverOutCents).toBe(500_000);
    expect(caseNegAgi.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(300_000);
    expect(caseNegAgi.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(650_000);
  });

  it("aligns Wisconsin itemized deduction credit with 2026 floor-before-ceilings ordering", () => {
    const wi100k70k = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        state: "WI",
        wagesCents: 10_000_000,
        cashCents: 7_000_000,
      }),
    );
    const wi100k605kCap = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        state: "WI",
        wagesCents: 10_000_000,
        cashCents: 6_050_000,
      }),
    );
    const wi100k50k10k = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        state: "WI",
        wagesCents: 10_000_000,
        cashCents: 5_000_000,
        nonCash30Cents: 1_000_000,
      }),
    );
    const wi100k50k0 = calculateReturn(
      makeDraft({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        state: "WI",
        wagesCents: 10_000_000,
        cashCents: 5_000_000,
        nonCash30Cents: 0,
      }),
    );

    const creditLine = (r: ReturnType<typeof calculateReturn>) =>
      r.state.lines.find((l) => l.label.toLowerCase().includes("itemized"))?.amountCents ?? 0;

    expect(wi100k70k.invariants).toStrictEqual([]);
    expect(creditLine(wi100k70k)).toBe(creditLine(wi100k605kCap));
    expect(creditLine(wi100k70k)).toBeGreaterThan(0);
    expect(creditLine(wi100k50k10k)).toBe(creditLine(wi100k50k0));
  });
});
