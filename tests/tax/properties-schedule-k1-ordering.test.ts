import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";
import { AtRiskActivityInputSchema, SCorpBasisInputSchema } from "../../src/tax/core/schemas-pass-through.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { k1TierRows } from "../../src/tax/schedule-k1.js";
import { expandScheduleK1s } from "../../src/tax/schedule-k1-routing.js";

const dollars = (n: number) => n * 100;
const wages = (cents: number) => [
  { id: "w", employer: "Employer", owner: "primary" as const, box1WagesCents: cents, box2FedWithheldCents: 0 },
];

function total(rows: ReturnType<typeof k1TierRows>["rows"], field: "grossCents" | "afterBasisCents" | "afterAtRiskCents") {
  return rows.reduce((sum, row) => sum + row.categories.reduce((s, c) => s + c[field], 0), 0);
}

describe("Schedule K-1 four-tier waterfall worked example (basis, at-risk, passive, excess business loss)", () => {
  it("limits an S corporation loss by stock basis, then by the amount at risk, before it reaches Schedule E", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(150_000)),
      sCorpBases: [{ id: "b", entityName: "Acme", k1Id: "k", beginningStockBasisCents: dollars(10_000) }],
      atRiskActivities: [{ id: "a", activityName: "Acme", k1Id: "k", beginningAtRiskCents: dollars(10_000) }],
      scheduleK1s: [
        {
          id: "k",
          entityName: "Acme",
          form: "1120S",
          materialParticipation: true,
          ordinaryBusinessCents: -dollars(25_000),
          interestCents: dollars(500),
          netLongTermCapitalGainCents: dollars(3_000),
        },
      ],
    });
    const row = result.federal.scheduleK1Waterfall?.rows[0];
    const ordinary = row?.categories.find((c) => c.category === "ordinaryBusiness");
    expect(ordinary).toMatchObject({ grossCents: dollars(25_000), afterBasisCents: dollars(13_500), afterAtRiskCents: dollars(13_000) });
    expect(row?.nonpassiveNetCents).toBe(-dollars(13_000));
    expect(result.federal.agiCents).toBe(dollars(150_000 - 13_000 + 500 + 3_000));
    expect(result.invariants).toEqual([]);
    expect(result.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["PASS_THROUGH_BASIS_LOSS_SUSPENDED", "AT_RISK_LOSS_LIMITED"]),
    );
  });

  it("sends a passive K-1 loss through Form 8582 and a large nonpassive loss through Form 461", () => {
    const passive = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(200_000)),
      scheduleK1s: [{ id: "p", entityName: "Fund LP", form: "1065", ordinaryBusinessCents: -dollars(8_000) }],
    });
    const passiveRow = passive.federal.scheduleK1Waterfall?.rows[0];
    expect([passiveRow?.passiveNetCents, passiveRow?.passiveSuspendedCents]).toEqual([-dollars(8_000), dollars(8_000)]);
    const active = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(900_000)),
      scheduleK1s: [
        { id: "n", entityName: "Ops LLC", form: "1065", materialParticipation: true, ordinaryBusinessCents: -dollars(600_000) },
      ],
    });
    expect(active.federal.scheduleK1Waterfall?.excessBusinessLossCents).toBe(dollars(600_000 - 313_000));
  });
});

const amount = fc.nat({ max: 3_000_000 });
const signed = fc.integer({ min: -3_000_000, max: 3_000_000 });

describe("Schedule K-1 tier ordering properties", () => {
  it("never allows more than basis after distributions, then never more than income plus the amount at risk", () => {
    fc.assert(
      fc.property(
        fc.record({ ordinary: signed, rental: signed, longTerm: signed, interest: amount, dist: amount, s179: amount }),
        fc.record({ begin: amount, atRisk: amount, atRiskDecrease: amount }),
        (k, r) => {
          const k1 = ScheduleK1DetailSchema.parse({
            id: "k",
            entityName: "E",
            form: "1120S",
            materialParticipation: true,
            ordinaryBusinessCents: k.ordinary,
            netRentalRealEstateCents: k.rental,
            netLongTermCapitalGainCents: k.longTerm,
            interestCents: k.interest,
            distributionsCents: k.dist,
            section179Cents: k.s179,
          });
          const inputs = {
            sCorpBases: [SCorpBasisInputSchema.parse({ id: "b", entityName: "E", k1Id: "k", beginningStockBasisCents: r.begin })],
            partnershipBases: [],
            atRiskActivities: [
              AtRiskActivityInputSchema.parse({
                id: "a",
                activityName: "E",
                k1Id: "k",
                beginningAtRiskCents: r.atRisk,
                decreasesCents: r.atRiskDecrease,
              }),
            ],
          };
          const { rows } = k1TierRows([k1], inputs);
          const pos = (v: number) => Math.max(0, v);
          const income = pos(k.ordinary) + pos(k.rental) + pos(k.longTerm);
          const losses = pos(-k.ordinary) + pos(-k.rental) + pos(-k.longTerm) + k.s179;
          const basis = pos(r.begin + income + k.interest - k.dist);
          const afterBasis = Math.min(losses, basis);
          const afterAtRisk = Math.min(afterBasis, income + pos(r.atRisk - r.atRiskDecrease));
          expect(total(rows, "grossCents")).toBe(losses);
          expect(total(rows, "afterBasisCents")).toBe(afterBasis);
          expect(total(rows, "afterAtRiskCents")).toBe(afterAtRisk);
          for (const c of rows[0]?.categories ?? []) {
            expect(c.afterAtRiskCents).toBeLessThanOrEqual(c.afterBasisCents);
            expect(c.afterBasisCents).toBeLessThanOrEqual(c.grossCents);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("splits allowed net capital loss between short and long term, routes excess carryover to long term, and conserves the activity net", () => {
    fc.assert(
      fc.property(
        signed,
        signed,
        signed,
        signed,
        amount,
        amount,
        amount,
        fc.boolean(),
        (ordinary, rental, st, lt, gp, begin, carryCap, material) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            partnershipBases: [
              {
                id: "b",
                entityName: "E",
                k1Id: "k",
                beginningBasisCents: begin,
                losses: { netCapital: { currentCents: 0, carryoverCents: carryCap } },
              },
            ],
            scheduleK1s: [
              {
                id: "k",
                entityName: "E",
                form: "1065",
                materialParticipation: material,
                ordinaryBusinessCents: ordinary,
                netRentalRealEstateCents: rental,
                netShortTermCapitalGainCents: st,
                netLongTermCapitalGainCents: lt,
                guaranteedPaymentsCents: gp,
              },
            ],
          });
          const expanded = expandScheduleK1s(input);
          const routing = expanded.routings[0];
          const row = expanded.rows[0];
          const allowed = (cat: string) => row?.categories.find((c) => c.category === cat)?.afterAtRiskCents ?? 0;
          const pos = (v: number) => Math.max(0, v);
          const allowedCapital = allowed("netCapital");
          const unsplitCarryover = Math.max(0, allowedCapital - pos(-st) - pos(-lt));
          expect(pos(st) - (routing?.shortTermCents ?? 0)).toBeLessThanOrEqual(pos(-st));
          expect(pos(lt) - (routing?.longTermCents ?? 0) - unsplitCarryover).toBeLessThanOrEqual(pos(-lt));
          expect(pos(st) + pos(lt) - (routing?.shortTermCents ?? 0) - (routing?.longTermCents ?? 0)).toBe(allowedCapital);
          expect((routing?.passiveNetCents ?? 0) + (routing?.nonpassiveNetCents ?? 0)).toBe(
            pos(ordinary) + pos(rental) - allowed("ordinaryBusiness") - allowed("netRentalRealEstate") + gp,
          );
          expect(expanded.input.k1ShortTermCapitalGainCents).toBe(routing?.shortTermCents);
          expect(expanded.input.k1LongTermCapitalGainCents).toBe(routing?.longTermCents);
          expect(expanded.warnings.some((w) => w.code === "PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED")).toBe(unsplitCarryover > 0);
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe("Schedule K-1 roll-forward", () => {
  it("carries the suspended passive loss of a detailed K-1 into next year's K-1 and the ledger", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(200_000)),
      scheduleK1s: [{ id: "p", entityName: "Fund LP", form: "1065", ordinaryBusinessCents: -dollars(8_000) }],
    });
    const rolled = rollForward(calculateReturn(input), input);
    expect(rolled.scheduleK1s?.[0]).toMatchObject({ id: "p", form: "1065", priorSuspendedPassiveLossCents: dollars(8_000) });
    expect(rolled.carryoverLedger.entries.filter((e) => e.kind === "passive").map((e) => [e.source, e.amountCents])).toEqual([
      ["k1:0", dollars(8_000)],
    ]);
  });
});
