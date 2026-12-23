import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (n: number) => n * 100;
const SINGLE_CAPITAL_LOSS_LIMIT_CENTS = dollars(3_000);

function wages(cents: number) {
  return [{ id: "w1", employer: "Employer", owner: "primary" as const, box1WagesCents: cents, box2FedWithheldCents: 0 }];
}

function longTermSale(gainCents: number) {
  if (gainCents <= 0) return [];
  return [
    {
      id: "b1",
      source: "1099-b" as const,
      broker: "Broker",
      description: "Index Fund",
      dateAcquired: "2020-01-15",
      dateSold: "2025-06-15",
      proceedsCents: gainCents,
      costBasisCents: 0,
      term: "long" as const,
      covered: true,
    },
  ];
}

function independentCapitalBasisOracle(params: {
  beginningBasisCents: number;
  k1ShortTermCents: number;
  k1LongTermCents: number;
  priorNetCapitalCarryoverCents: number;
  externalLongTermGainCents: number;
  wagesCents: number;
}) {
  const k1ShortGain = Math.max(0, params.k1ShortTermCents);
  const k1LongGain = Math.max(0, params.k1LongTermCents);
  const k1ShortLoss = Math.max(0, -params.k1ShortTermCents);
  const k1LongLoss = Math.max(0, -params.k1LongTermCents);
  const currentYearCapitalLoss = k1ShortLoss + k1LongLoss;
  const basisBeforeLosses = params.beginningBasisCents + k1ShortGain + k1LongGain;
  const totalCapitalLossPool = currentYearCapitalLoss + params.priorNetCapitalCarryoverCents;
  const allowedCapitalLoss = Math.min(basisBeforeLosses, totalCapitalLossPool);
  const carryoverOut = totalCapitalLossPool - allowedCapitalLoss;
  const endingBasis = basisBeforeLosses - allowedCapitalLoss;
  const k1NetCapital = k1ShortGain + k1LongGain - allowedCapitalLoss;
  const combinedScheduleD = params.externalLongTermGainCents + k1NetCapital;
  const allowableScheduleD = Math.max(-SINGLE_CAPITAL_LOSS_LIMIT_CENTS, combinedScheduleD);
  const agi = params.wagesCents + allowableScheduleD;
  const expectsTermDefaultWarning = allowedCapitalLoss > currentYearCapitalLoss;
  return {
    allowedCapitalLoss,
    carryoverOut,
    endingBasis,
    k1NetCapital,
    combinedScheduleD,
    allowableScheduleD,
    agi,
    expectsTermDefaultWarning,
  };
}

describe("K-1 capital loss carryover worked regressions", () => {
  it("keeps released basis losses separate from Schedule D carryovers and uses short-term losses first", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(80_000)),
      priorShortTermLossCarryforwardCents: dollars(2_000),
      priorLongTermLossCarryforwardCents: dollars(1_000),
      capitalLots: longTermSale(dollars(4_000)),
      partnershipBases: [
        {
          id: "p",
          entityName: "Summit LP",
          k1Id: "k",
          beginningBasisCents: dollars(10_000),
          losses: { netCapital: { currentCents: 0, carryoverCents: dollars(8_000) } },
        },
      ],
      scheduleK1s: [
        { id: "k", entityName: "Summit LP", form: "1065", materialParticipation: true, netShortTermCapitalGainCents: -dollars(2_000) },
      ],
    });
    const { federal } = calculateReturn(input);
    expect(printedScheduleD(input, federal)).toMatchObject({
      line5Cents: -dollars(2_000),
      line6Cents: dollars(2_000),
      line7Cents: -dollars(4_000),
      line12Cents: -dollars(8_000),
      line14Cents: dollars(1_000),
      line15Cents: -dollars(5_000),
    });
    expect(federal.scheduleD.allowableCapitalGainLossCents).toBe(-dollars(3_000));
    expect(federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(dollars(1_000));
    expect(federal.scheduleD.longTermCapitalLossCarryforwardCents).toBe(dollars(5_000));
  });

  it("routes a $50,000 S corporation netCapital carryover to Schedule D and eliminates the $6,885.00 tax overstatement", () => {
    const withoutCarryover = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(60_000)),
      capitalLots: longTermSale(dollars(50_000)),
      sCorpBases: [{ id: "b", entityName: "Acme S Corp", k1Id: "k", beginningStockBasisCents: dollars(50_000) }],
      scheduleK1s: [{ id: "k", entityName: "Acme S Corp", form: "1120S", materialParticipation: true }],
    });
    const withCarryover = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(60_000)),
      capitalLots: longTermSale(dollars(50_000)),
      sCorpBases: [
        {
          id: "b",
          entityName: "Acme S Corp",
          k1Id: "k",
          beginningStockBasisCents: dollars(50_000),
          losses: { netCapital: { currentCents: 0, carryoverCents: dollars(50_000) } },
        },
      ],
      scheduleK1s: [{ id: "k", entityName: "Acme S Corp", form: "1120S", materialParticipation: true }],
    });
    expect(withoutCarryover.federal.totalTaxCents).toBe(1_195_650);
    expect(withCarryover.federal.totalTaxCents).toBe(507_150);
    expect(withoutCarryover.federal.totalTaxCents - withCarryover.federal.totalTaxCents).toBe(688_500);
    expect(withCarryover.federal.scheduleD.k1ShortTermGainLossCents).toBe(0);
    expect(withCarryover.federal.scheduleD.k1LongTermGainLossCents).toBe(-dollars(50_000));
    expect(withCarryover.federal.scheduleD.combinedCapitalGainLossCents).toBe(0);
    expect(withCarryover.federal.agiCents).toBe(dollars(60_000));
    const f7203 = withCarryover.federal.form7203s?.[0];
    expect(f7203?.line15EndingStockBasisCents).toBe(0);
    expect(f7203?.losses.find((l) => l.category === "netCapital")?.carryoverOutCents).toBe(0);
    expect(withCarryover.warnings.map((w) => w.code)).toContain("PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED");
    expect(withoutCarryover.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED");
    expect(withCarryover.invariants).toEqual([]);
  });

  it("routes a $50,000 partnership netCapital carryover alongside a -$10,000 current-year loss for -$60,000.00 total", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(100_000)),
      capitalLots: longTermSale(dollars(60_000)),
      partnershipBases: [
        {
          id: "p",
          entityName: "Summit LP",
          k1Id: "k",
          beginningBasisCents: dollars(60_000),
          losses: { netCapital: { currentCents: 0, carryoverCents: dollars(50_000) } },
        },
      ],
      scheduleK1s: [
        { id: "k", entityName: "Summit LP", form: "1065", materialParticipation: true, netLongTermCapitalGainCents: -dollars(10_000) },
      ],
    });
    expect(result.federal.scheduleD.k1ShortTermGainLossCents).toBe(0);
    expect(result.federal.scheduleD.k1LongTermGainLossCents).toBe(-dollars(60_000));
    expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(0);
    expect(result.federal.agiCents).toBe(dollars(100_000));
    const pBasis = result.federal.partnershipBases?.[0];
    expect(pBasis?.endingBasisCents).toBe(0);
    expect(pBasis?.losses.find((l) => l.category === "netCapital")?.carryoverOutCents).toBe(0);
    expect(result.warnings.map((w) => w.code)).toContain("PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED");
    expect(result.invariants).toEqual([]);
  });
});

const nonNegative = fc.nat({ max: 10_000_000 });
const signedCapital = fc.integer({ min: -5_000_000, max: 5_000_000 });

describe("K-1 capital loss carryover conservation properties", () => {
  it("conserves allowed netCapital losses, basis, Schedule D net, AGI, and confirmable warning across S corp and partnership returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("1120S" as const, "1065" as const),
        nonNegative,
        signedCapital,
        signedCapital,
        nonNegative,
        nonNegative,
        fc.integer({ min: 0, max: 20_000_000 }),
        (form, begin, st, lt, carryCap, externalGain, wageCents) => {
          const basisPayload =
            form === "1120S"
              ? {
                  sCorpBases: [
                    {
                      id: "b",
                      entityName: "Entity",
                      k1Id: "k",
                      beginningStockBasisCents: begin,
                      losses: { netCapital: { currentCents: 0, carryoverCents: carryCap } },
                    },
                  ],
                }
              : {
                  partnershipBases: [
                    {
                      id: "b",
                      entityName: "Entity",
                      k1Id: "k",
                      beginningBasisCents: begin,
                      losses: { netCapital: { currentCents: 0, carryoverCents: carryCap } },
                    },
                  ],
                };
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            w2s: wageCents > 0 ? wages(wageCents) : [],
            capitalLots: longTermSale(externalGain),
            ...basisPayload,
            scheduleK1s: [
              {
                id: "k",
                entityName: "Entity",
                form,
                materialParticipation: true,
                netShortTermCapitalGainCents: st,
                netLongTermCapitalGainCents: lt,
              },
            ],
          });
          const oracle = independentCapitalBasisOracle({
            beginningBasisCents: begin,
            k1ShortTermCents: st,
            k1LongTermCents: lt,
            priorNetCapitalCarryoverCents: carryCap,
            externalLongTermGainCents: externalGain,
            wagesCents: wageCents,
          });
          const waterfallCap = result.federal.scheduleK1Waterfall?.rows[0]?.categories.find((c) => c.category === "netCapital");
          expect(waterfallCap?.afterAtRiskCents).toBe(oracle.allowedCapitalLoss);
          expect(result.federal.scheduleD.k1ShortTermGainLossCents + result.federal.scheduleD.k1LongTermGainLossCents).toBe(
            oracle.k1NetCapital,
          );
          expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(oracle.combinedScheduleD);
          expect(result.federal.scheduleD.allowableCapitalGainLossCents).toBe(oracle.allowableScheduleD);
          expect(result.federal.agiCents).toBe(oracle.agi);
          if (form === "1120S") {
            const f7203 = result.federal.form7203s?.[0];
            expect(f7203?.line15EndingStockBasisCents).toBe(oracle.endingBasis);
            expect(f7203?.losses.find((l) => l.category === "netCapital")?.carryoverOutCents).toBe(oracle.carryoverOut);
          } else {
            const pBasis = result.federal.partnershipBases?.[0];
            expect(pBasis?.endingBasisCents).toBe(oracle.endingBasis);
            expect(pBasis?.losses.find((l) => l.category === "netCapital")?.carryoverOutCents).toBe(oracle.carryoverOut);
          }
          const hasWarning = result.warnings.some((w) => w.code === "PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED");
          expect(hasWarning).toBe(oracle.expectsTermDefaultWarning);
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 200 },
    );
  });
});
