import { describe, expect, it } from "vitest";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { analyzeCrossAccountWashSales, type CrossAccountWashSaleMatch, SHARE_SCALE } from "../../src/tax/wash-sale-ledger.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const CODE = "CROSS_ACCOUNT_WASH_SALE_POSSIBLE";
const ACCOUNTS = [
  { accountId: "A-1", broker: "Schwab", accountType: "Taxable" },
  { accountId: "B-2", broker: "Fidelity", accountType: "Brokerage" },
  { accountId: "C-3", broker: "Vanguard", accountType: "Roth IRA" },
  { accountId: "D-4", broker: "Fidelity", accountType: "Traditional IRA" },
] as const;

function isoDay(offsetDays: number): string {
  return new Date(Date.UTC(2025, 5, 15 + offsetDays)).toISOString().slice(0, 10);
}

function microUnits(quantity: number): number {
  return Math.round(quantity * SHARE_SCALE);
}

function randomQuantity(rng: SeededRng): number {
  return rng.int(1, 40_000_000) / SHARE_SCALE;
}

function randomLot(rng: SeededRng, index: number, quantified: boolean): CapitalLot {
  const account = rng.pick(ACCOUNTS);
  const proceedsCents = rng.int(1_000, 5_000_000);
  const costBasisCents = rng.bool(0.8) ? proceedsCents + rng.int(1, 3_000_000) : rng.int(0, proceedsCents);
  return {
    id: `lot-${String(index).padStart(3, "0")}`,
    source: "1099-b",
    broker: account.broker,
    description: "ACME Corp",
    symbol: "ACME",
    accountId: account.accountId,
    accountType: account.accountType,
    ...(quantified && rng.bool(0.75) ? { quantity: randomQuantity(rng) } : {}),
    term: "short",
    covered: true,
    dateAcquired: isoDay(rng.int(-45, 45)),
    dateSold: isoDay(rng.int(-45, 45)),
    proceedsCents,
    costBasisCents,
    washSaleDisallowedCents: 0,
  };
}

function portfolio(rng: SeededRng, quantified: boolean): CapitalLot[] {
  return Array.from({ length: rng.int(2, 14) }, (_, index) => randomLot(rng, index, quantified));
}

function sumBy(
  matches: readonly CrossAccountWashSaleMatch[],
  key: (match: CrossAccountWashSaleMatch) => string,
  value: (match: CrossAccountWashSaleMatch) => number,
): Map<string, number> {
  const totals = new Map<string, number>();
  for (const match of matches) totals.set(key(match), (totals.get(key(match)) ?? 0) + value(match));
  return totals;
}

function pair(offset: number, accountType: string | undefined): CapitalLot[] {
  const base = {
    source: "1099-b" as const,
    description: "ACME",
    symbol: "ACME",
    term: "short" as const,
    covered: true,
    washSaleDisallowedCents: 0,
  };
  return [
    {
      ...base,
      id: "loss",
      broker: "Schwab",
      accountId: "A-1",
      dateAcquired: "2024-01-02",
      dateSold: isoDay(0),
      proceedsCents: 40_000,
      costBasisCents: 100_000,
    },
    {
      ...base,
      id: "repl",
      broker: "Fidelity",
      accountId: "B-2",
      ...(accountType ? { accountType } : {}),
      dateAcquired: isoDay(offset),
      dateSold: isoDay(200),
      proceedsCents: 90_000,
      costBasisCents: 50_000,
    },
  ];
}

describe("Cross-account wash-sale replacement-share ledger laws", () => {
  it("never matches more micro-shares on a replacement lot than its quantity and never reuses an unquantified lot", () => {
    runProperty({
      name: "ledger-share-capacity-conservation",
      runs: 400,
      baseSeed: 0x5a1e0001,
      generate: (rng) => portfolio(rng, true),
      check: (lots) => {
        const { matches } = analyzeCrossAccountWashSales(lots);
        const byId = new Map(lots.map((lot) => [lot.id, lot]));
        const matchedShares = sumBy(
          matches,
          (m) => m.replacementLotId,
          (m) => m.matchedMicroShares ?? 0,
        );
        for (const [id, matched] of matchedShares) {
          const quantity = byId.get(id)?.quantity;
          if (quantity !== undefined) expect(matched).toBeLessThanOrEqual(microUnits(quantity));
        }
        const unquantifiedUses = sumBy(
          matches.filter((m) => byId.get(m.replacementLotId)?.quantity === undefined),
          (m) => m.replacementLotId,
          () => 1,
        );
        for (const uses of unquantifiedUses.values()) expect(uses).toBe(1);
        for (const match of matches) {
          const loss = byId.get(match.lossLotId);
          const replacement = byId.get(match.replacementLotId);
          expect(match.quantityEstimated).toBe(loss?.quantity === undefined || replacement?.quantity === undefined);
          if (loss?.quantity !== undefined && replacement?.quantity !== undefined) {
            expect(match.matchedMicroShares).toBeGreaterThan(0);
          }
        }
        const lossShares = sumBy(
          matches.filter((m) => !m.quantityEstimated),
          (m) => m.lossLotId,
          (m) => m.matchedMicroShares ?? 0,
        );
        for (const [id, matched] of lossShares) expect(matched).toBeLessThanOrEqual(microUnits(byId.get(id)?.quantity ?? 0));
      },
    });
  });

  it("matches exactly min(replacement quantity, total loss quantity) when many losses compete for one replacement lot", () => {
    runProperty({
      name: "ledger-shared-replacement-utilization",
      runs: 300,
      baseSeed: 0x5a1e0002,
      generate: (rng) => {
        const losses = Array.from(
          { length: rng.int(1, 5) },
          (_, index): CapitalLot => ({
            source: "1099-b",
            id: `loss-${index}`,
            broker: "Schwab",
            description: "ACME",
            symbol: "ACME",
            accountId: "A-1",
            term: "short",
            covered: true,
            quantity: randomQuantity(rng),
            dateAcquired: "2024-03-01",
            dateSold: isoDay(rng.int(-20, 20)),
            proceedsCents: rng.int(100, 90_000),
            costBasisCents: 100_000,
            washSaleDisallowedCents: 0,
          }),
        );
        const replacement: CapitalLot = {
          source: "1099-b",
          id: "repl",
          broker: "Fidelity",
          description: "ACME",
          symbol: "ACME",
          accountId: "B-2",
          term: "short",
          covered: true,
          quantity: randomQuantity(rng),
          dateAcquired: isoDay(0),
          dateSold: isoDay(300),
          proceedsCents: 1_000,
          costBasisCents: 500,
          washSaleDisallowedCents: 0,
        };
        return { lots: [...losses, replacement], replacement };
      },
      check: ({ lots, replacement }) => {
        const { matches } = analyzeCrossAccountWashSales(lots);
        const lossTotal = lots.filter((lot) => lot.id.startsWith("loss")).reduce((total, lot) => total + microUnits(lot.quantity ?? 0), 0);
        const matched = matches.reduce((total, match) => total + (match.matchedMicroShares ?? 0), 0);
        expect(matched).toBe(Math.min(microUnits(replacement.quantity ?? 0), lossTotal));
        expect(matches.every((match) => !match.quantityEstimated)).toBe(true);
      },
    });
  });

  it("never disallows more than a loss lot's economic loss and totals agree with the matches", () => {
    runProperty({
      name: "ledger-loss-disallowance-conservation",
      runs: 400,
      baseSeed: 0x5a1e0003,
      generate: (rng) => portfolio(rng, rng.bool(0.7)),
      check: (lots) => {
        const analysis = analyzeCrossAccountWashSales(lots);
        const byId = new Map(lots.map((lot) => [lot.id, lot]));
        const disallowed = sumBy(
          analysis.matches,
          (m) => m.lossLotId,
          (m) => m.disallowedLossCents,
        );
        for (const [id, cents] of disallowed) {
          const lot = byId.get(id);
          const economicLoss = (lot?.costBasisCents ?? 0) - (lot?.proceedsCents ?? 0);
          expect(economicLoss).toBeGreaterThan(0);
          expect(cents).toBeLessThanOrEqual(economicLoss);
        }
        for (const match of analysis.matches) {
          expect(match.disallowedLossCents).toBeGreaterThanOrEqual(0);
          expect(Number.isSafeInteger(match.disallowedLossCents)).toBe(true);
        }
        expect(analysis.totalEstimatedDisallowedCents).toBe(analysis.matches.reduce((total, m) => total + m.disallowedLossCents, 0));
        expect(analysis.permanentDisallowanceCents).toBe(
          analysis.matches.filter((m) => m.permanentDisallowance).reduce((total, m) => total + m.disallowedLossCents, 0),
        );
      },
    });
  });

  it("allocates the full economic loss when the loss lot's shares are entirely replaced", () => {
    runProperty({
      name: "ledger-full-coverage-allocates-whole-loss",
      runs: 300,
      baseSeed: 0x5a1e0004,
      generate: (rng) => {
        const lossQuantity = randomQuantity(rng);
        const lossCents = rng.int(1, 9_000_000);
        const replacements = Array.from(
          { length: rng.int(1, 4) },
          (_, index): CapitalLot => ({
            source: "1099-b",
            id: `repl-${index}`,
            broker: "Fidelity",
            description: "ACME",
            symbol: "ACME",
            accountId: `B-${index}`,
            term: "short",
            covered: true,
            quantity: lossQuantity,
            dateAcquired: isoDay(rng.int(-30, 30)),
            dateSold: isoDay(300),
            proceedsCents: 10,
            costBasisCents: 5,
            washSaleDisallowedCents: 0,
          }),
        );
        const loss: CapitalLot = {
          source: "1099-b",
          id: "loss",
          broker: "Schwab",
          description: "ACME",
          symbol: "ACME",
          accountId: "A-1",
          term: "short",
          covered: true,
          quantity: lossQuantity,
          dateAcquired: "2024-03-01",
          dateSold: isoDay(0),
          proceedsCents: 5_000,
          costBasisCents: 5_000 + lossCents,
          washSaleDisallowedCents: 0,
        };
        return { lots: [loss, ...replacements], lossCents };
      },
      check: ({ lots, lossCents }) => {
        const { matches, totalEstimatedDisallowedCents } = analyzeCrossAccountWashSales(lots);
        expect(matches.length).toBeGreaterThan(0);
        expect(totalEstimatedDisallowedCents).toBe(lossCents);
      },
    });
  });

  it("matches a replacement exactly when it falls within 30 days of the sale and never at 31 days", () => {
    runProperty({
      name: "ledger-61-day-window-boundary",
      runs: 400,
      baseSeed: 0x5a1e0005,
      generate: (rng) => ({
        offset: rng.pick([-31, -30, 30, 31, rng.int(-60, 60)]),
        accountType: rng.pick(["Taxable", "Roth IRA", undefined] as const),
      }),
      check: ({ offset, accountType }) => {
        const { matches } = analyzeCrossAccountWashSales(pair(offset, accountType));
        expect(matches.length).toBe(Math.abs(offset) <= 30 ? 1 : 0);
        if (Math.abs(offset) === 31) expect(matches).toEqual([]);
        if (Math.abs(offset) === 30) expect(matches[0]?.replacementLotId).toBe("repl");
      },
    });
  });

  it("flags IRA and Roth IRA replacements as permanent disallowance with zero basis adjustment", () => {
    runProperty({
      name: "ledger-ira-permanent-disallowance",
      runs: 300,
      baseSeed: 0x5a1e0006,
      generate: (rng) => ({
        offset: rng.int(-30, 30),
        accountType: rng.pick(["IRA", "Roth IRA", "Traditional IRA", "ROTH", "Taxable", "Brokerage", undefined] as const),
      }),
      check: ({ offset, accountType }) => {
        const analysis = analyzeCrossAccountWashSales(pair(offset, accountType));
        const ira = /\b(ira|roth)\b/i.test(accountType ?? "");
        expect(analysis.matches).toHaveLength(1);
        const match = analysis.matches[0]!;
        expect(match.permanentDisallowance).toBe(ira);
        expect(match.disallowedLossCents).toBe(60_000);
        expect(match.basisAdjustmentCents).toBe(ira ? 0 : 60_000);
        expect(analysis.permanentDisallowanceCents).toBe(ira ? 60_000 : 0);
        expect(analysis.totalEstimatedDisallowedCents).toBe(60_000);
      },
    });
  });

  it("is invariant to input ordering", () => {
    runProperty({
      name: "ledger-shuffle-determinism",
      runs: 300,
      baseSeed: 0x5a1e0007,
      generate: (rng) => {
        const lots = portfolio(rng, rng.bool(0.8));
        return { lots, shuffled: rng.shuffle(lots) };
      },
      check: ({ lots, shuffled }) => {
        expect(analyzeCrossAccountWashSales(shuffled)).toEqual(analyzeCrossAccountWashSales(lots));
      },
    });
  });

  it("never pairs lots from the same account and broker and never pairs a lot with itself", () => {
    runProperty({
      name: "ledger-same-account-exclusion",
      runs: 300,
      baseSeed: 0x5a1e0008,
      generate: (rng) => portfolio(rng, true),
      check: (lots) => {
        const byId = new Map(lots.map((lot) => [lot.id, lot]));
        for (const match of analyzeCrossAccountWashSales(lots).matches) {
          const loss = byId.get(match.lossLotId)!;
          const replacement = byId.get(match.replacementLotId)!;
          expect(loss.id).not.toBe(replacement.id);
          expect(loss.accountId === replacement.accountId && loss.broker === replacement.broker).toBe(false);
        }
      },
    });
  });

  it("ignores gains, already-wash-sale-adjusted lots and Code W lots", () => {
    runProperty({
      name: "ledger-skips-non-candidate-losses",
      runs: 300,
      baseSeed: 0x5a1e0009,
      generate: (rng) => ({ variant: rng.pick(["gain", "reported-wash", "code-w", "loss"] as const), offset: rng.int(-30, 30) }),
      check: ({ variant, offset }) => {
        const [loss, replacement] = pair(offset, "Taxable");
        const sale: CapitalLot =
          variant === "gain"
            ? { ...loss!, proceedsCents: 150_000 }
            : variant === "reported-wash"
              ? { ...loss!, washSaleDisallowedCents: 10_000 }
              : variant === "code-w"
                ? { ...loss!, adjustmentCents: 10_000, adjustmentCode: "W" }
                : loss!;
        const matches = analyzeCrossAccountWashSales([sale, replacement!]).matches;
        expect(matches.length).toBe(variant === "loss" ? 1 : 0);
      },
    });
  });

  it("emits advisory warnings only for matches the ledger found, without mutating lots", () => {
    runProperty({
      name: "ledger-warnings-advisory-only",
      runs: 200,
      baseSeed: 0x5a1e000a,
      generate: (rng) => portfolio(rng, true),
      check: (lots) => {
        const before = structuredClone(lots);
        const matches = analyzeCrossAccountWashSales(lots).matches;
        const warnings = capitalWarnings(lots).filter((warning) => warning.code === CODE);
        expect(lots).toEqual(before);
        expect(warnings.length).toBeLessThanOrEqual(matches.length);
        const unsized = lots.map(({ quantity: _quantity, ...rest }) => rest as CapitalLot);
        const unsizedWarnings = capitalWarnings(unsized).filter((warning) => warning.code === CODE);
        expect(unsizedWarnings).toHaveLength(analyzeCrossAccountWashSales(unsized).matches.length);
        for (const warning of warnings) {
          const match = matches.find(
            (m) => warning.message.includes(`loss lot ${m.lossLotId} `) && warning.message.includes(`lot ${m.replacementLotId} `),
          );
          expect(match === undefined).toBe(false);
          expect(warning.message.includes("Rev. Rul. 2008-5")).toBe(match?.permanentDisallowance);
        }
      },
    });
  });

  it("scales near-linearly on a 5,000-lot single-ticker portfolio", () => {
    const lots: CapitalLot[] = Array.from({ length: 5_000 }, (_, index) => {
      const day = index % 365;
      const isLoss = index % 2 === 0;
      return {
        id: `spy-${String(index).padStart(4, "0")}`,
        source: "1099-b",
        broker: isLoss ? "Schwab" : "Fidelity",
        description: "SPY",
        symbol: "SPY",
        accountId: isLoss ? "A-1" : "B-2",
        accountType: "Taxable",
        quantity: 10,
        term: "short",
        covered: true,
        dateAcquired: new Date(Date.UTC(2025, 0, 1 + Math.max(0, day - 5))).toISOString().slice(0, 10),
        dateSold: new Date(Date.UTC(2025, 0, 1 + day + (isLoss ? 0 : 35))).toISOString().slice(0, 10),
        proceedsCents: isLoss ? 40_000 : 60_000,
        costBasisCents: 50_000,
        washSaleDisallowedCents: 0,
      };
    });
    const work = { candidateSteps: 0 };
    const analysis = analyzeCrossAccountWashSales(lots, [], work);
    expect(analysis.matches).toHaveLength(2_500);
    expect(analysis.totalEstimatedDisallowedCents).toBe(25_000_000);
    expect(work.candidateSteps).toBeGreaterThan(0);
    expect(work.candidateSteps).toBeLessThanOrEqual(8 * lots.length);
  });

  it("excludes IRC 475(f) mark-to-market losses and replacements from ledger matches and cross-account warnings", () => {
    runProperty({
      name: "ledger-excludes-mark-to-market-lots",
      runs: 200,
      baseSeed: 0x5a1e000b,
      generate: (rng) => ({
        offset: rng.int(-30, 30),
        accountType: rng.pick(["Taxable", "Roth IRA", undefined] as const),
        mtmMode: rng.pick(["loss", "replacement", "both"] as const),
        quantified: rng.bool(0.5),
      }),
      check: ({ offset, accountType, mtmMode, quantified }) => {
        const [rawLoss, rawReplacement] = pair(offset, accountType);
        const qty = quantified ? { quantity: 10 } : {};
        const loss: CapitalLot = { ...rawLoss!, ...qty, ...(mtmMode === "loss" || mtmMode === "both" ? { isMarkToMarket: true } : {}) };
        const replacement: CapitalLot = {
          ...rawReplacement!,
          ...qty,
          ...(mtmMode === "replacement" || mtmMode === "both" ? { isMarkToMarket: true } : {}),
        };
        const analysis = analyzeCrossAccountWashSales([loss, replacement]);
        expect(analysis.matches).toEqual([]);
        expect(analysis.totalEstimatedDisallowedCents).toBe(0);
        expect(analysis.permanentDisallowanceCents).toBe(0);
        const warnings = capitalWarnings([loss, replacement]).filter((w) => w.code === CODE);
        expect(warnings).toEqual([]);
      },
    });
  });

  it("isolates mark-to-market lots in mixed portfolios while preserving non-MTM wash sales and MTM date warnings", () => {
    runProperty({
      name: "ledger-mixed-mtm-portfolio-isolation",
      runs: 150,
      baseSeed: 0x5a1e000c,
      generate: (rng) => {
        const lots = portfolio(rng, rng.bool(0.7)).map((lot) => (rng.bool(0.35) ? { ...lot, isMarkToMarket: true } : lot));
        return lots;
      },
      check: (lots) => {
        const nonMtmLots = lots.filter((lot) => lot.isMarkToMarket !== true);
        const mtmIds = new Set(lots.filter((lot) => lot.isMarkToMarket === true).map((lot) => lot.id));
        const mixedAnalysis = analyzeCrossAccountWashSales(lots);
        const baselineAnalysis = analyzeCrossAccountWashSales(nonMtmLots);
        expect(mixedAnalysis).toEqual(baselineAnalysis);
        for (const match of mixedAnalysis.matches) {
          expect(mtmIds.has(match.lossLotId)).toBe(false);
          expect(mtmIds.has(match.replacementLotId)).toBe(false);
        }
        const mixedWarnings = capitalWarnings(lots)
          .filter((w) => w.code === CODE)
          .map((w) => w.message);
        const baselineWarnings = capitalWarnings(nonMtmLots)
          .filter((w) => w.code === CODE)
          .map((w) => w.message);
        expect(mixedWarnings).toEqual(baselineWarnings);
      },
    });

    const mtmWithInvertedDates: CapitalLot = {
      id: "mtm-bad-date",
      source: "1099-b",
      broker: "Schwab",
      accountId: "A-1",
      description: "ACME",
      symbol: "ACME",
      quantity: 5,
      term: "short",
      covered: true,
      isMarkToMarket: true,
      dateAcquired: "2025-06-20",
      dateSold: "2025-06-10",
      proceedsCents: 40_000,
      costBasisCents: 100_000,
      washSaleDisallowedCents: 0,
    };
    const warnings = capitalWarnings([mtmWithInvertedDates]);
    expect(warnings.some((w) => w.code === "CAPITAL_LOT_DATE_ORDER")).toBe(true);
    expect(warnings.some((w) => w.code === CODE)).toBe(false);
  });
});
