import { describe, expect, it } from "vitest";
import type { CapitalAcquisition, CapitalLot } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const CODE = "CROSS_ACCOUNT_WASH_SALE_POSSIBLE";

function isoDay(offsetDays: number): string {
  return new Date(Date.UTC(2025, 5, 15 + offsetDays)).toISOString().slice(0, 10);
}

function lossLot(overrides: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id: "loss",
    source: "1099-b",
    broker: "Schwab",
    description: "ACME Corp",
    symbol: "ACME",
    accountId: "A-1",
    accountType: "Taxable",
    quantity: 10,
    term: "short",
    covered: true,
    dateAcquired: "2024-01-02",
    dateSold: isoDay(0),
    proceedsCents: 40_000,
    costBasisCents: 100_000,
    washSaleDisallowedCents: 0,
    ...overrides,
  };
}

function acquisition(overrides: Partial<CapitalAcquisition> = {}): CapitalAcquisition {
  return {
    id: "buy",
    broker: "Fidelity",
    description: "ACME Corp",
    symbol: "ACME",
    accountId: "B-2",
    accountType: "Brokerage",
    quantity: 10,
    dateAcquired: isoDay(0),
    ...overrides,
  };
}

describe("Cross-account wash-sale advisory from explicit acquisition events", () => {
  it("matches acquisitions inside the 61-day window and not at 31 days", () => {
    runProperty({
      name: "acquisition 61-day window",
      runs: 200,
      baseSeed: 0x5a1e_1001,
      generate: (rng: SeededRng) => ({ offset: rng.int(-40, 40), quantity: rng.int(1, 20) / 2 }),
      check: ({ offset, quantity }) => {
        const acq = acquisition({ dateAcquired: isoDay(offset), quantity });
        const { matches } = analyzeCrossAccountWashSales([lossLot()], [acq]);
        expect(matches.length).toBe(Math.abs(offset) <= 30 ? 1 : 0);
        if (Math.abs(offset) === 30) {
          expect(matches[0]!.replacementSource).toBe("acquisition");
          expect(matches[0]!.replacementLotId).toBe("buy");
          expect(matches[0]!.quantityEstimated).toBe(false);
          expect(matches[0]!.matchedMicroShares).toBe(Math.round(quantity * 1_000_000));
        }
        if (Math.abs(offset) === 31) expect(matches).toEqual([]);
      },
    });
  });

  it("gives purchases that share an id the same matches as purchases with their own ids", () => {
    runProperty({
      name: "shared purchase ids",
      runs: 200,
      baseSeed: 0x5a1e_1004,
      generate: (rng: SeededRng) =>
        Array.from({ length: rng.int(2, 4) }, (_, index) => ({
          day: -20 + index * 10,
          accountId: `B-${index}`,
          quantity: rng.int(0, 3) === 0 ? undefined : rng.int(1, 12),
        })),
      check: (purchases) => {
        const buy = (id: (index: number) => string): CapitalAcquisition[] =>
          purchases.map(({ day, ...fields }, index) => acquisition({ ...fields, id: id(index), dateAcquired: isoDay(day) }));
        const matchesFor = (acquisitions: CapitalAcquisition[]) =>
          analyzeCrossAccountWashSales([lossLot()], acquisitions).matches.map(({ replacementLotId: _id, ...match }) => match);
        expect(matchesFor(buy(() => "same"))).toEqual(matchesFor(buy((index) => `buy-${index}`)));
      },
    });
  });

  it("applies an exact acquisition replacement as Code W with deferred basis and keeps unquantified ones advisory", () => {
    const w2s = [{ id: "w", owner: "primary" as const, employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }];
    const lots = [lossLot()];
    const without = calculateReturn({ taxYear: 2025, w2s, capitalLots: lots });
    const applied = calculateReturn({
      taxYear: 2025,
      w2s,
      capitalLots: lots,
      capitalAcquisitions: [acquisition({ dateAcquired: isoDay(-5) })],
    });
    expect(applied.invariants).toEqual([]);
    expect(applied.federal.scheduleD.shortTermWashSalesCents).toBe(60_000);
    expect(applied.federal.scheduleD.netShortTermGainLossCents).toBe(without.federal.scheduleD.netShortTermGainLossCents + 60_000);
    expect(applied.federal.scheduleD.washSaleChains?.deferredBasisCarryforwardCents).toBe(60_000);
    expect(applied.warnings.map((w) => w.code)).toContain("WASH_SALE_CHAIN_APPLIED");
    expect(applied.warnings.map((w) => w.code)).not.toContain(CODE);
    const { quantity: _quantity, ...unquantified } = acquisition({ dateAcquired: isoDay(-5) });
    const advisory = calculateReturn({ taxYear: 2025, w2s, capitalLots: lots, capitalAcquisitions: [unquantified] });
    expect(advisory.federal.scheduleD).toEqual(without.federal.scheduleD);
    expect(advisory.invariants).toEqual([]);
    const message = advisory.warnings.find((w) => w.code === CODE)!.message;
    expect(message).toContain("acquisition event");
    expect(message).toContain("does not change the broker-reported Form 8949 totals");
    expect(without.warnings.map((w) => w.code)).not.toContain(CODE);
  });

  it("treats IRA and Roth IRA acquisition events as permanently disallowed with no basis adjustment", () => {
    runProperty({
      name: "acquisition IRA permanence",
      runs: 120,
      baseSeed: 0x5a1e_1002,
      generate: (rng: SeededRng) => ({
        offset: rng.int(-30, 30),
        accountType: rng.pick(["IRA", "Roth IRA", "Traditional IRA", "ROTH", "Taxable", "Brokerage", undefined] as const),
      }),
      check: ({ offset, accountType }) => {
        const analysis = analyzeCrossAccountWashSales(
          [lossLot()],
          [acquisition({ dateAcquired: isoDay(offset), ...(accountType ? { accountType } : {}) })],
        );
        expect(analysis.matches).toHaveLength(1);
        const match = analysis.matches[0]!;
        const ira = /\b(ira|roth)\b/i.test(accountType ?? "");
        expect(match.permanentDisallowance).toBe(ira);
        expect(match.basisAdjustmentCents).toBe(ira ? 0 : 60_000);
        expect(analysis.permanentDisallowanceCents).toBe(ira ? 60_000 : 0);
      },
    });
  });

  it("never double-replaces same-account acquisitions and never over-disallows a loss", () => {
    runProperty({
      name: "acquisition capacity and same-account exclusion",
      runs: 200,
      baseSeed: 0x5a1e_1003,
      generate: (rng: SeededRng) => ({ sameAccount: rng.bool(0.4), quantity: rng.int(1, 30), offset: rng.int(-30, 30) }),
      check: ({ sameAccount, quantity, offset }) => {
        const acq = acquisition({
          dateAcquired: isoDay(offset),
          quantity: quantity / 2,
          ...(sameAccount ? { broker: "Schwab", accountId: "A-1" } : {}),
        });
        const analysis = analyzeCrossAccountWashSales([lossLot()], [acq]);
        if (sameAccount) {
          expect(analysis.matches).toEqual([]);
          return;
        }
        expect(analysis.matches).toHaveLength(1);
        expect(analysis.totalEstimatedDisallowedCents).toBeLessThanOrEqual(60_000);
        expect(analysis.totalEstimatedDisallowedCents).toBeGreaterThan(0);
      },
    });
  });

  it("shares one acquisition's quantity across competing loss lots", () => {
    const lots = [lossLot({ id: "loss-a", dateSold: isoDay(-1) }), lossLot({ id: "loss-b", dateSold: isoDay(0) })];
    const analysis = analyzeCrossAccountWashSales(lots, [acquisition({ quantity: 5, dateAcquired: isoDay(2) })]);
    const matched = analysis.matches.reduce((sum, match) => sum + (match.matchedMicroShares ?? 0), 0);
    expect(matched).toBe(5_000_000);
    expect(analysis.matches).toHaveLength(1);
    expect(analysis.matches[0]!.lossLotId).toBe("loss-a");
    expect(analysis.totalEstimatedDisallowedCents).toBe(30_000);
  });

  it("keeps lot-date replacement matching working alongside acquisition events", () => {
    const replacement: CapitalLot = lossLot({
      id: "replacement",
      broker: "Fidelity",
      accountId: "B-2",
      dateAcquired: isoDay(10),
      dateSold: isoDay(200),
      quantity: 10,
      proceedsCents: 90_000,
      costBasisCents: 50_000,
    });
    const analysis = analyzeCrossAccountWashSales([lossLot(), replacement], [acquisition({ id: "unrelated", dateAcquired: isoDay(300) })]);
    expect(analysis.matches).toHaveLength(1);
    expect(analysis.matches[0]!.replacementSource).toBe("lot");
    expect(analysis.matches[0]!.replacementLotId).toBe("replacement");
  });
});
