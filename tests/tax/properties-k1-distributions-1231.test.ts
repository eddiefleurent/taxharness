import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (n: number) => n * 100;
const WAGES = dollars(90_000);
const wages = [{ id: "w", employer: "Employer", owner: "primary" as const, box1WagesCents: WAGES, box2FedWithheldCents: 0 }];
const base = { taxYear: 2025 as const, filingStatus: "single" as const, w2s: wages };

function calc(extra: Record<string, unknown>) {
  const result = calculateReturn({ ...base, ...extra });
  expect(result.invariants).toEqual([]);
  return result;
}

describe("K-1 distributions and loan repayments above basis (IRC 731(a), 1368(b)(2), 1367(b)(2))", () => {
  it("reports an S corporation distribution above stock basis as long-term capital gain", () => {
    const result = calc({
      sCorpBases: [{ id: "b", entityName: "Shop", k1Id: "k", beginningStockBasisCents: dollars(10_000) }],
      scheduleK1s: [
        {
          id: "k",
          entityName: "Shop",
          form: "1120S",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(5_000),
          distributionsCents: dollars(25_000),
        },
      ],
    });
    const gain = dollars(25_000) - dollars(10_000 + 5_000);
    expect(result.federal.scheduleD.passThroughBasisLongTermGainCents).toBe(gain);
    expect(result.federal.agiCents).toBe(WAGES + dollars(5_000) + gain);
    expect(result.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_BASIS_GAIN_UNREPORTED");
  });

  it("reports a partnership distribution above basis as short-term gain when the interest is new, with a section 751 review", () => {
    const result = calc({
      partnershipBases: [
        {
          id: "p",
          entityName: "Fund",
          beginningBasisCents: dollars(4_000),
          distributionsCents: dollars(7_000),
          interestHeldOverOneYear: false,
        },
      ],
    });
    expect(result.federal.scheduleD.passThroughBasisShortTermGainCents).toBe(dollars(3_000));
    expect(result.federal.agiCents).toBe(WAGES + dollars(3_000));
    expect(result.warnings.map((w) => w.code)).toContain("PASS_THROUGH_SECTION_751_REVIEW");
  });

  it("treats repayment of an open-account loan above debt basis as ordinary income, and a formal note as capital gain", () => {
    const loan = {
      id: "l",
      beginningBalanceCents: dollars(20_000),
      repaymentCents: dollars(10_000),
      beginningDebtBasisCents: dollars(5_000),
    };
    const nontaxable = (dollars(10_000) * dollars(5_000)) / dollars(20_000);
    const gain = dollars(10_000) - nontaxable;
    const open = calc({
      sCorpBases: [{ id: "b", entityName: "Shop", beginningStockBasisCents: 0, loans: [{ ...loan, kind: "open_account" }] }],
    });
    expect(open.federal.form4797OrdinaryLossCents).toBe(gain);
    expect(open.federal.scheduleD.passThroughBasisLongTermGainCents).toBeUndefined();
    expect(open.federal.agiCents).toBe(WAGES + gain);
    const note = calc({
      sCorpBases: [{ id: "b", entityName: "Shop", beginningStockBasisCents: 0, loans: [{ ...loan, kind: "formal_note" }] }],
    });
    expect(note.federal.scheduleD.passThroughBasisLongTermGainCents).toBe(gain);
    expect(note.federal.form4797OrdinaryLossCents).toBe(0);
  });
});

describe("Section 1231 netting and the 1231(c) five-year lookback", () => {
  it("recaptures net section 1231 gain as ordinary income up to prior nonrecaptured losses", () => {
    const result = calc({ form4797Section1231GainCents: dollars(50_000), priorNonrecapturedSection1231LossCents: dollars(20_000) });
    expect(result.federal.scheduleD.form4797Section1231GainLossCents).toBe(dollars(30_000));
    expect(result.federal.scheduleD.section1231RecapturedCents).toBe(dollars(20_000));
    expect(result.federal.form4797OrdinaryLossCents).toBe(dollars(20_000));
    expect(result.federal.agiCents).toBe(WAGES + dollars(50_000));
  });

  it("keeps every cent of net section 1231 gain or loss on the return while splitting it by character", () => {
    fc.assert(
      fc.property(fc.integer({ min: -2_000, max: 60_000 }), fc.integer({ min: 0, max: 40_000 }), (netDollars, priorDollars) => {
        const result = calc({
          form4797Section1231GainCents: dollars(netDollars),
          priorNonrecapturedSection1231LossCents: dollars(priorDollars),
        });
        const recaptured = Math.min(Math.max(0, netDollars), priorDollars);
        expect(result.federal.scheduleD.form4797Section1231GainLossCents).toBe(dollars(Math.max(0, netDollars) - recaptured));
        expect(result.federal.form4797OrdinaryLossCents).toBe(dollars(Math.min(0, netDollars) + recaptured));
        expect(result.federal.agiCents).toBe(WAGES + dollars(netDollars));
      }),
      { numRuns: 25 },
    );
  });
});

describe("Passive K-1 section 1231 items through Form 8582", () => {
  it("suspends a passive K-1 section 1231 loss with no passive income", () => {
    const result = calc({ scheduleK1s: [{ id: "p", entityName: "Fund", form: "1065", netSection1231GainCents: -dollars(10_000) }] });
    expect(result.federal.agiCents).toBe(WAGES);
    expect(result.federal.scheduleK1Waterfall?.rows[0]?.passiveSuspendedCents).toBe(dollars(10_000));
  });

  it("lets a passive K-1 section 1231 gain free a passive loss while the gain keeps its Form 4797 character", () => {
    const result = calc({
      scheduleK1s: [
        { id: "p", entityName: "Fund", form: "1065", ordinaryBusinessCents: -dollars(30_000), netSection1231GainCents: dollars(30_000) },
      ],
      partnershipBases: [{ id: "pb", entityName: "Fund", k1Id: "p", beginningBasisCents: dollars(100_000) }],
    });
    expect(result.federal.scheduleD.form4797Section1231GainLossCents).toBe(dollars(30_000));
    expect(result.federal.agiCents).toBe(WAGES);
    expect(result.federal.scheduleK1Waterfall?.rows[0]?.passiveSuspendedCents).toBe(0);
  });
});
