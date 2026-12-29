import { describe, expect, it } from "vitest";
import { crossfootSales, printedInterval, signedIntervalSumContainsZero } from "../../src/ai/native-pdf/native-pdf-crossfoot.js";
import { crossfootBoxes } from "../../src/pipeline/crossfoot.js";
import { reconcileTxfLots, reconcileVerifiedExtractedLots, structuredLotKey } from "../../src/pipeline/dedupe-lots.js";
import {
  basisChangeCents,
  esppBasisAdjustmentCents,
  form8949AdjustmentCents,
  form8949AdjustmentCode,
  form8949GainLossCents,
} from "../../src/tax/core/capital-adjustments.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { isMissingBasisDisposal } from "../../src/tax/crypto-1099da-lots.js";
import { fixedEquityLot, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.js";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.js";
import { applyWashSaleChains } from "../../src/tax/wash-sale-chains.js";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.js";
import { runProperty } from "../helpers/property-harness.js";

function baseLot(overrides: Partial<CapitalLot>): CapitalLot {
  return {
    id: "lot-1",
    source: "1099-b",
    broker: "Schwab",
    accountId: "ACCT-12345678",
    description: "ACME Corp",
    symbol: "ACME",
    quantity: 3,
    term: "short",
    covered: true,
    dateAcquired: "2024-01-10",
    dateSold: "2025-05-01",
    proceedsCents: 99_900,
    costBasisCents: 100_000,
    washSaleDisallowedCents: 0,
    ...overrides,
  };
}

describe("Reconciler cross-module contracts", () => {
  it("aligns wash-sale-ledger with wash-sale-chains on cumulative pro-rata rounding, crypto exclusion, and pre-sold replacements", () => {
    runProperty({
      name: "wash-sale-cumulative-rounding-parity",
      runs: 150,
      baseSeed: 0x5a1e_9001,
      generate: (rng) => ({ lossCents: rng.int(1, 50_000), u1: rng.int(1, 5), u2: rng.int(1, 5), u3: rng.int(0, 5) }),
      check: ({ lossCents, u1, u2, u3 }) => {
        const whole = u1 + u2 + u3 + 1;
        const loss = baseLot({ id: "loss", quantity: whole, proceedsCents: 1_000_000 - lossCents, costBasisCents: 1_000_000 });
        const reps: CapitalLot[] = [u1, u2, u3].flatMap((qty, idx) =>
          qty > 0
            ? [
                baseLot({
                  id: `rep-${idx + 1}`,
                  broker: "Fidelity",
                  accountId: "ACCT-87654321",
                  quantity: qty,
                  dateAcquired: `2025-05-0${idx + 2}`,
                  dateSold: "2025-09-01",
                  proceedsCents: 200_000,
                  costBasisCents: 100_000,
                }),
              ]
            : [],
        );
        const chain = applyWashSaleChains([loss, ...reps]);
        const ledger = analyzeCrossAccountWashSales([loss, ...reps]);
        expect(ledger.matches.map((m) => m.disallowedLossCents)).toEqual(chain.links.map((l) => l.disallowedLossCents));
        expect(ledger.totalEstimatedDisallowedCents).toBe(chain.appliedDisallowedCents);
      },
    });

    const cryptoLoss = baseLot({
      id: "c-loss",
      source: "crypto",
      symbol: "BTC",
      description: "BTC",
      proceedsCents: 40_000,
      costBasisCents: 100_000,
    });
    const cryptoRep = baseLot({
      id: "c-rep",
      source: "crypto",
      broker: "Coinbase",
      accountId: "ACCT-99999999",
      symbol: "BTC",
      description: "BTC",
      dateAcquired: "2025-05-05",
      dateSold: "2025-09-01",
      proceedsCents: 120_000,
      costBasisCents: 100_000,
    });
    expect(applyWashSaleChains([cryptoLoss, cryptoRep]).links).toEqual([]);
    expect(analyzeCrossAccountWashSales([cryptoLoss, cryptoRep]).matches).toEqual([]);

    const stockLoss = baseLot({ id: "s-loss", dateSold: "2025-05-10", proceedsCents: 40_000, costBasisCents: 100_000 });
    const alreadySoldRep = baseLot({
      id: "s-rep-sold",
      broker: "Fidelity",
      accountId: "ACCT-87654321",
      dateAcquired: "2025-04-25",
      dateSold: "2025-05-10",
      proceedsCents: 120_000,
      costBasisCents: 100_000,
    });
    const preSoldChain = applyWashSaleChains([stockLoss, alreadySoldRep]);
    const preSoldLedger = analyzeCrossAccountWashSales([stockLoss, alreadySoldRep]);
    expect(preSoldChain.links.map((l) => [l.lossLotId, l.replacementId, l.disallowedLossCents])).toEqual([
      ["s-loss", "s-rep-sold", 60_000],
    ]);
    expect(preSoldLedger.matches.map((m) => [m.lossLotId, m.replacementLotId, m.disallowedLossCents])).toEqual([
      ["s-loss", "s-rep-sold", 60_000],
    ]);
  });

  it("aligns form-1099-da-reconcile and crypto-1099da-lots missing-basis predicates on basisAcquisitionId", () => {
    const unassigned = baseLot({
      id: "da-unassigned",
      source: "crypto",
      symbol: "ETH",
      description: "ETH",
      covered: false,
      reportedOn1099B: true,
      proceedsCents: 250_000,
      costBasisCents: 0,
    });
    const assigned = { ...unassigned, id: "da-assigned", basisAcquisitionId: "acq-1" };
    expect(isMissingBasisDisposal(unassigned)).toBe(true);
    expect(isMissingBasisDisposal(assigned)).toBe(false);
    const reconciled = reconcileForm1099DA([unassigned, assigned]);
    expect(reconciled.missingBasisLots.map((entry) => entry.lotId)).toEqual(["da-unassigned"]);
  });

  it("enforces exact half-up-away-from-zero pre-image intervals for native-PDF crossfooting", () => {
    expect(printedInterval(100, true, false)).toEqual([50, 149]);
    expect(printedInterval(0, true, false)).toEqual([-49, 49]);
    expect(printedInterval(0, true, true)).toEqual([0, 49]);
    expect(printedInterval(-100, true, false)).toEqual([-149, -50]);
    expect(
      signedIntervalSumContainsZero([
        { value: 0, sign: 1 },
        { value: 0, sign: 1 },
        { value: 0, sign: 1 },
        { value: 200, sign: -1 },
      ]),
    ).toBe(false);
    expect(
      signedIntervalSumContainsZero([
        { value: 100, sign: 1 },
        { value: 100, sign: 1 },
        { value: 300, sign: -1 },
      ]),
    ).toBe(true);
    expect(
      crossfootSales({ proceedsCents: 200, wholeDollar: true }, [{ proceedsCents: 0 }, { proceedsCents: 0 }, { proceedsCents: 0 }]).issues,
    ).toEqual(["proceeds"]);
    expect(crossfootBoxes({ w2s: [{ box1WagesCents: 100_000, box2FedWithheldCents: 100_001 }] })).toHaveLength(1);
  });

  it("keeps identical primary and spouse lots distinct during lot deduplication", () => {
    const primary = baseLot({ id: "p-1", owner: "primary" });
    const spouse = baseLot({ id: "s-1", owner: "spouse" });
    expect(structuredLotKey(primary)).not.toBe(structuredLotKey(spouse));
    const verified = reconcileVerifiedExtractedLots([primary], [spouse]);
    expect(verified.dropped).toBe(0);
    expect(verified.kept).toHaveLength(1);
    const counts = new Map<string, number>();
    expect(reconcileTxfLots([primary], counts).dropped).toBe(0);
    expect(reconcileTxfLots([spouse], counts).dropped).toBe(0);
  });

  it("propagates positive basisReductionCents from equity-comp-reconciler into positive Form 8949 Code B adjustment", () => {
    const lot = baseLot({
      id: "eq-down",
      dateAcquired: "2025-01-15",
      dateSold: "2025-06-01",
      proceedsCents: 1_200_000,
      costBasisCents: 1_300_000,
    });
    const fact = {
      id: "fact-1",
      lotId: "eq-down",
      plan: "rsu" as const,
      acquiredDate: "2025-01-15",
      actualCostCents: 0,
      acquisitionFmvCents: 1_000_000,
    };
    const rec = reconcileEquityComp({ capitalLots: [lot], equityCompFacts: [fact], w2s: [] });
    expect(rec.fixes).toHaveLength(1);
    const [fix] = rec.fixes;
    if (fix === undefined) throw new Error("expected equity-comp fix");
    const fixed = fixedEquityLot(lot, fix);
    expect(fixed.basisReductionCents).toBe(300_000);
    expect(basisChangeCents(fixed)).toBe(-300_000);
    expect(esppBasisAdjustmentCents(fixed)).toBe(300_000);
    expect(form8949AdjustmentCents(fixed)).toBe(300_000);
    expect(form8949AdjustmentCode(fixed)).toBe("B");
    expect(form8949GainLossCents(fixed.proceedsCents, fixed.costBasisCents, form8949AdjustmentCents(fixed))).toBe(200_000);
  });
});
