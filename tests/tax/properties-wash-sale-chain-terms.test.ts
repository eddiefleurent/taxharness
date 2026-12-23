import { describe, expect, it } from "vitest";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { applyWashSaleChains, withoutLossLots } from "../../src/tax/wash-sale-chains.js";
import { runProperty } from "../helpers/property-harness.js";

const A = { broker: "Schwab", accountId: "S-1", accountType: "Individual" };
const B = { broker: "Fidelity", accountId: "F-2", accountType: "Brokerage" };

function iso(day: number): string {
  return new Date(Date.UTC(2025, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

function lot(id: string, account: typeof A, fields: Partial<CapitalLot>): CapitalLot {
  return {
    id,
    source: "1099-b",
    ...account,
    description: "ACME Corp",
    symbol: "ACME",
    term: "short",
    covered: true,
    quantity: 10,
    proceedsCents: 0,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

function draft(lots: CapitalLot[], extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    taxpayer: { firstName: "Pat", lastName: "Doe", age: 40 },
    w2s: [],
    capitalLots: lots,
    roundingMode: "cents",
    ...extra,
  } as TaxReturnInputDraft;
}

describe("Broker-Zero wash-sale chain terms, advisories and owners", () => {
  it("never turns a lot the input marks long-term into a short-term row when it tacks the holding period", () => {
    runProperty({
      name: "wash-chain-long-term-kept",
      runs: 200,
      baseSeed: 0x7e2_3101,
      generate: (rng) => ({
        sold: rng.int(40, 200),
        lossHeld: rng.int(1, 30),
        replacementLong: rng.bool(),
        lossLong: rng.bool(),
        gap: rng.int(-30, 30),
        held: rng.int(31, 120),
        lossCents: rng.int(1, 5_000_000),
      }),
      check: ({ sold, lossHeld, replacementLong, lossLong, gap, held, lossCents }) => {
        const loss = lot("loss", A, {
          term: lossLong ? "long" : "short",
          dateAcquired: iso(sold - lossHeld),
          dateSold: iso(sold),
          proceedsCents: 100_000,
          costBasisCents: 100_000 + lossCents,
        });
        const replacement = lot("repl", B, {
          term: replacementLong ? "long" : "short",
          dateAcquired: iso(sold + gap),
          dateSold: iso(sold + gap + held),
          proceedsCents: 500_000,
          costBasisCents: 400_000,
        });
        const chain = applyWashSaleChains([loss, replacement]);
        expect(chain.appliedDisallowedCents).toBe(lossCents);
        const row = chain.lots.find((l) => l.id === "repl")!;
        expect(row.term).toBe(replacementLong || lossLong ? "long" : "short");
      },
    });
  });

  it("drops the possible-wash advisory once the chain has matched every share of the loss and trims it to the rest", () => {
    const expected = new Map([
      [10, []],
      [5, ["$250.00"]],
      [3, ["$350.00"]],
    ]);
    for (const [replacementShares, estimates] of expected) {
      const loss = lot("L", A, { dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 100_000 });
      const unattributed = lot("R1", B, {
        accountId: undefined,
        dateAcquired: iso(120),
        dateSold: iso(200),
        proceedsCents: 40_000,
        costBasisCents: 40_000,
      });
      const later = lot("R2", B, {
        quantity: replacementShares,
        dateAcquired: iso(110),
        dateSold: iso(200),
        proceedsCents: 90_000,
        costBasisCents: 60_000,
      });
      const chain = applyWashSaleChains([loss, unattributed, later]);
      expect(chain.links.map((link) => link.replacementId)).toEqual(["R2"]);
      const warnings = capitalWarnings([loss, unattributed, later]);
      const advisory = warnings.filter((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE" && w.message.includes("L"));
      expect(warnings.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED")).toHaveLength(1);
      expect(advisory.map((w) => w.message.match(/Estimated disallowed loss (\$[\d,.]+)\./)?.[1])).toEqual(estimates);
      for (const w of advisory) expect(w.message).toContain("covers only the remaining shares");
    }
  });

  it("leaves a spouse's chained losses out of a separate return's wash-sale summary", () => {
    runProperty({
      name: "wash-chain-mfs-owner",
      runs: 60,
      baseSeed: 0x7e2_3103,
      generate: (rng) => ({ spouseLoss: rng.bool(), lossCents: rng.int(1, 5_000_000), gap: rng.int(-30, 30) }),
      check: ({ spouseLoss, lossCents, gap }) => {
        const loss = lot("loss", A, {
          owner: spouseLoss ? "spouse" : "primary",
          dateAcquired: iso(60),
          dateSold: iso(100),
          proceedsCents: 100_000,
          costBasisCents: 100_000 + lossCents,
        });
        const replacement = lot("repl", B, {
          owner: "primary",
          dateAcquired: iso(100 + gap),
          dateSold: iso(200),
          proceedsCents: 300_000,
          costBasisCents: 200_000,
        });
        const result = calculateReturn(draft([loss, replacement], { filingStatus: "mfs" }));
        expect(result.invariants).toEqual([]);
        const summary = result.federal.scheduleD.washSaleChains;
        if (spouseLoss) expect(summary).toBeUndefined();
        else expect(summary?.appliedDisallowedCents).toBe(lossCents);
      },
    });
  });

  it("carries forward only the deferred basis of the losses a separate return keeps", () => {
    const own = lot("own", A, { dateAcquired: iso(10), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 60_000 });
    const theirs = lot(
      "theirs",
      { ...A, accountId: "S-9" },
      { owner: "spouse", dateAcquired: iso(10), dateSold: iso(101), proceedsCents: 50_000, costBasisCents: 55_000 },
    );
    const open = { id: "open", ...B, description: "ACME Corp", symbol: "ACME", quantity: 20, dateAcquired: iso(105) };
    const chain = applyWashSaleChains([own, theirs], [open]);
    expect(chain.deferredBasisCarryforwardCents).toBe(15_000);
    const kept = withoutLossLots(chain, new Set(["theirs"]));
    expect(kept.appliedDisallowedCents).toBe(10_000);
    expect(kept.deferredBasisCarryforwardCents).toBe(10_000);
    expect(kept.deferred.map((entry) => [entry.lossLotId, entry.basisAdjustmentCents])).toEqual([["own", 10_000]]);
  });

  it("labels a split replacement row in the line 7 trace by the lot it came from", () => {
    const loss = lot("loss", A, { dateAcquired: iso(10), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 60_000 });
    const big = lot("big", B, { quantity: 15, dateAcquired: iso(105), dateSold: iso(200), proceedsCents: 150_000, costBasisCents: 90_000 });
    const input = TaxReturnInputSchema.parse(draft([loss, big]));
    const line = buildReturnProvenance(input, calculateReturn(input)).federal.find((l) => l.form === "Form 1040" && l.line === "7a")!;
    const rows = line.given.filter((f) => /:g:lot\.\d+$/.test(f.id)).map((f) => [f.label, f.source]);
    expect(rows).toEqual([
      ["Capital lot #1", "input.capitalLots[0]"],
      ["Capital lot #2", "input.capitalLots[1]"],
      ["Capital lot #2 (wash-sale split)", "input.capitalLots[1]"],
    ]);
  });

  it("points line 7 lot facts at their own input rows and keeps a manual adjustment's facts equal to Schedule D", () => {
    const shared = lot("x", A, { dateAcquired: iso(10), dateSold: iso(30), proceedsCents: 70_000, costBasisCents: 50_000 });
    const twin = { ...shared, proceedsCents: 10_000 };
    const manual = lot("m", B, {
      dateAcquired: iso(20),
      dateSold: iso(40),
      proceedsCents: 80_000,
      costBasisCents: 60_000,
      washBasisAdjustmentCents: 5_000,
      adjustmentCents: -2_000,
      adjustmentCode: "O",
    });
    const input = TaxReturnInputSchema.parse(draft([shared, twin, manual]));
    const result = calculateReturn(input);
    const line = buildReturnProvenance(input, result).federal.find((l) => l.form === "Form 1040" && l.line === "7a")!;
    const sources = line.given.filter((f) => /:g:lot\.\d+$/.test(f.id)).map((f) => f.source);
    expect(sources).toEqual(["input.capitalLots[0]", "input.capitalLots[1]", "input.capitalLots[2]"]);
    const facts = new Map(line.given.map((f) => [f.id, f.amountCents ?? 0]));
    const short = line.steps.find((s) => s.id.endsWith("short"))!;
    expect(short.from.reduce((acc, id) => acc + (facts.get(id) ?? 0), 0)).toBe(short.amountCents);
    expect(short.amountCents).toBe(result.federal.scheduleD.netShortTermGainLossCents);
  });
});
