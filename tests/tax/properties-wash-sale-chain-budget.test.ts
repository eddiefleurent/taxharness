import { describe, expect, it } from "vitest";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type CapitalLot, MAX_CAPITAL_LOTS, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { applyWashSaleChains, type WashSaleChainResult, washSaleChainSummary, withoutLossLots } from "../../src/tax/wash-sale-chains.js";
import type { Piece } from "../../src/tax/wash-sale-holdings.js";
import { SHARE_SCALE } from "../../src/tax/wash-sale-ledger.js";
import {
  createWashSaleChainBudget,
  estimateSplitCost,
  MAX_WASH_SALE_CHAIN_LINKS,
  MAX_WASH_SALE_CHAIN_PIECES,
  splitReplacement,
} from "../../src/tax/wash-sale-revisions.js";

function makeLot(id: string, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id,
    owner: "primary",
    source: "1099-b",
    broker: "Schwab",
    accountId: "A-1",
    accountType: "taxable",
    description: "ACME",
    symbol: "ACME",
    quantity: 1,
    dateAcquired: "2025-01-01",
    dateSold: "2025-01-02",
    proceedsCents: 9_000,
    costBasisCents: 10_000,
    washSaleDisallowedCents: 0,
    term: "short",
    covered: true,
    reportedOn1099B: true,
    ...overrides,
  };
}

function buildCascadePortfolio(chainLength: number, splitterCount: number): CapitalLot[] {
  const sharesPerChainLot = splitterCount + 10;
  const lots: CapitalLot[] = [];
  for (let i = 0; i < chainLength; i++) {
    const even = i % 2 === 0;
    lots.push(
      makeLot(`c-${String(i).padStart(4, "0")}`, {
        broker: even ? "Schwab" : "Fidelity",
        accountId: even ? "A-1" : "B-1",
        quantity: sharesPerChainLot,
        dateAcquired: "2025-01-01",
        dateSold: "2025-01-02",
        proceedsCents: sharesPerChainLot * 9_000,
        costBasisCents: sharesPerChainLot * 10_000,
      }),
    );
  }
  for (let j = 0; j < splitterCount; j++) {
    lots.push(
      makeLot(`s-${String(j).padStart(4, "0")}`, {
        broker: "Fidelity",
        accountId: "B-1",
        quantity: 1,
        dateAcquired: "2024-06-01",
        dateSold: "2025-01-20",
        proceedsCents: 8_000,
        costBasisCents: 10_000,
      }),
    );
  }
  return lots;
}

function assertExactConservation(inputLots: readonly CapitalLot[], chain: WashSaleChainResult): void {
  const inputProceeds = sumSafeCents(inputLots.map((l) => l.proceedsCents));
  const inputBasis = sumSafeCents(inputLots.map((l) => l.costBasisCents));
  const inputMicroShares = inputLots.reduce((sum, l) => sum + Math.round((l.quantity ?? 0) * SHARE_SCALE), 0);

  const outputProceeds = sumSafeCents(chain.lots.map((l) => l.proceedsCents));
  const outputBasis = sumSafeCents(chain.lots.map((l) => l.costBasisCents));
  const outputMicroShares = chain.lots.reduce((sum, l) => sum + Math.round((l.quantity ?? 0) * SHARE_SCALE), 0);
  const outputDisallowed = sumSafeCents(chain.lots.map((l) => l.washSaleDisallowedCents));
  const outputBasisAdj = sumSafeCents(chain.lots.map((l) => l.washBasisAdjustmentCents ?? 0));

  expect(outputProceeds).toBe(inputProceeds);
  expect(outputBasis).toBe(inputBasis);
  expect(outputMicroShares).toBe(inputMicroShares);
  expect(outputDisallowed).toBe(chain.appliedDisallowedCents);
  expect(outputBasisAdj + chain.deferredBasisCarryforwardCents + chain.permanentIraDisallowedCents).toBe(chain.appliedDisallowedCents);
}

function makeDraft(lots: CapitalLot[]): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    taxpayer: { firstName: "Pat", lastName: "Doe", age: 40 },
    w2s: [],
    capitalLots: lots,
    capitalAcquisitions: [],
    roundingMode: "cents",
  } as TaxReturnInputDraft;
}

describe("Wash-sale chain fail-closed split budget", () => {
  it("bounds output lots and links at N=800 while preserving exact conservation", () => {
    const lots = buildCascadePortfolio(400, 400);
    expect(lots).toHaveLength(800);

    const chain = applyWashSaleChains(lots);

    expect(chain.truncated).toBe(true);
    expect(chain.lots.length).toBeLessThanOrEqual(MAX_WASH_SALE_CHAIN_PIECES);
    expect(chain.links.length).toBeLessThanOrEqual(MAX_WASH_SALE_CHAIN_LINKS);
    expect(chain.links.length).toBeGreaterThan(0);
    assertExactConservation(lots, chain);

    const summary = washSaleChainSummary(chain);
    expect(summary?.truncated).toBe(true);
    const filtered = withoutLossLots(chain, new Set([lots[0]?.id ?? ""]));
    expect(filtered.truncated).toBe(true);
  });

  it("bounds output lots and links at MAX_CAPITAL_LOTS (5,000) with exact conservation", () => {
    const half = MAX_CAPITAL_LOTS / 2;
    const lots = buildCascadePortfolio(half, half);
    expect(lots).toHaveLength(MAX_CAPITAL_LOTS);

    const chain = applyWashSaleChains(lots);

    expect(chain.truncated).toBe(true);
    expect(chain.lots.length).toBeLessThanOrEqual(MAX_WASH_SALE_CHAIN_PIECES);
    expect(chain.links.length).toBeLessThanOrEqual(MAX_WASH_SALE_CHAIN_LINKS);
    assertExactConservation(lots, chain);
  });

  it("emits blocking WASH_SALE_CHAIN_COMPLEXITY_LIMIT and retains advisory warnings on truncated returns", () => {
    const lots = buildCascadePortfolio(400, 400);
    const draft = makeDraft(lots);
    const parsed = TaxReturnInputSchema.parse(draft);

    const result = calculateReturnWithState(draft);
    expect(result.federal.scheduleD.washSaleChains?.truncated).toBe(true);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.some((w) => w.code === "WASH_SALE_CHAIN_COMPLEXITY_LIMIT")).toBe(true);
    expect(result.warnings.some((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE")).toBe(true);

    const directWarnings = capitalWarnings(parsed.capitalLots, parsed.capitalAcquisitions, true);
    expect(directWarnings.some((w) => w.code === "WASH_SALE_CHAIN_COMPLEXITY_LIMIT")).toBe(true);

    const readiness = filingReadiness(draft, result);
    expect(readiness.status).not.toBe("ready");
    expect(readiness.reasons.some((r) => r.code === "WASH_SALE_CHAIN_COMPLEXITY_LIMIT")).toBe(true);
  });

  it("preserves exact Section 1091 results without truncation on normal portfolios", () => {
    const lots = buildCascadePortfolio(6, 5);
    const chain = applyWashSaleChains(lots);

    expect(chain.truncated).toBeUndefined();
    expect(washSaleChainSummary(chain)?.truncated).toBeUndefined();
    assertExactConservation(lots, chain);

    const draft = makeDraft(lots);
    const result = calculateReturnWithState(draft);
    expect(result.warnings.some((w) => w.code === "WASH_SALE_CHAIN_COMPLEXITY_LIMIT")).toBe(false);
  });

  it("tells taxharness_inspect_wash_sales callers when the chain is incomplete", () => {
    const inspect = (lots: CapitalLot[]) => {
      const result = dispatchInvestorTool("taxharness_inspect_wash_sales", {
        input: { taxYear: 2025, filingStatus: "single", capitalLots: lots },
      });
      expect(result.isError).toBeUndefined();
      return JSON.parse(result.content[0]?.text ?? "") as {
        truncated?: boolean;
        warnings?: { code: string; message: string }[];
        linkCount: number;
      };
    };

    const partial = inspect(buildCascadePortfolio(400, 400));
    expect(partial.truncated).toBe(true);
    expect(partial.linkCount).toBeGreaterThan(0);
    expect(partial.warnings?.map((w) => w.code)).toEqual(["WASH_SALE_CHAIN_COMPLEXITY_LIMIT"]);
    expect(partial.warnings?.[0]?.message).toMatch(/complexity limit/);

    const complete = inspect(buildCascadePortfolio(6, 5));
    expect(complete.linkCount).toBeGreaterThan(0);
    expect(complete).not.toHaveProperty("truncated");
    expect(complete).not.toHaveProperty("warnings");
  });

  it("estimates multi-hop split cost accurately and fails closed before mutating when over budget", () => {
    const makePiece = (units: number): Piece => ({
      units,
      proceedsCents: 9_000,
      costBasisCents: 10_000,
      esppCents: 0,
      reductionCents: 0,
      basisAddCents: 0,
      washedCents: 0,
      acquiredDay: 1,
      tacked: false,
      longHeld: false,
      used: false,
    });
    const p2 = makePiece(10 * SHARE_SCALE);
    const p1 = makePiece(10 * SHARE_SCALE);
    const p0 = makePiece(10 * SHARE_SCALE);
    const h1 = {
      id: "h1",
      source: "lot" as const,
      security: "ACME",
      account: "B",
      ira: false,
      acquiredDay: 2,
      soldDay: 3,
      lot: undefined,
      unused: 0,
      pieces: [p1],
    };
    const h2 = {
      id: "h2",
      source: "lot" as const,
      security: "ACME",
      account: "A",
      ira: false,
      acquiredDay: 3,
      soldDay: 4,
      lot: undefined,
      unused: 0,
      pieces: [p2],
    };
    const link01 = {
      securityKey: "ACME",
      lossLotId: "h0",
      replacementId: "h1",
      replacementSource: "lot" as const,
      lossSoldDate: "2025-01-02",
      replacementAcquiredDate: "2025-01-02",
      tackedAcquiredDate: "2025-01-01",
      matchedMicroShares: 10 * SHARE_SCALE,
      disallowedLossCents: 1_000,
      basisAdjustmentCents: 1_000,
      permanentDisallowance: false,
    };
    const link12 = { ...link01, lossLotId: "h1", replacementId: "h2" };
    p0.allocation = { units: 10 * SHARE_SCALE, loss: 1_000, matches: [{ target: p1, holding: h1, link: link01 }] };
    p1.allocation = { units: 10 * SHARE_SCALE, loss: 1_000, matches: [{ target: p2, holding: h2, link: link12 }] };

    const tight = estimateSplitCost(p0, 3 * SHARE_SCALE, 2, 10);
    expect(tight.exceeded).toBe(true);
    expect(p0.units).toBe(10 * SHARE_SCALE);
    expect(h1.pieces).toHaveLength(1);
    expect(h2.pieces).toHaveLength(1);

    const exact = estimateSplitCost(p0, 3 * SHARE_SCALE, 10, 10);
    expect(exact).toEqual({ pieces: 3, links: 2, exceeded: false });

    const links = [link01, link12];
    splitReplacement(p0, 3 * SHARE_SCALE, links);
    expect(h1.pieces).toHaveLength(2);
    expect(h2.pieces).toHaveLength(2);
    expect(links).toHaveLength(4);

    const budget = createWashSaleChainBudget(3, 10, 10);
    expect(budget.truncated).toBe(false);
  });
});
