import { describe, expect, it } from "vitest";
import { mapForm8949Sheets, mapScheduleDFields } from "../../src/export/federal/irs-field-maps.js";
import { reconcileOfficialPdfFields, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type CapitalAcquisition, type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyWashSaleChains, type WashSaleChainResult } from "../../src/tax/wash-sale-chains.js";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const MICRO = 1_000_000;
const ACCOUNTS = [
  { broker: "Schwab", accountId: "S-1", accountType: "Individual" },
  { broker: "Fidelity", accountId: "F-2", accountType: "Brokerage" },
  { broker: "Vanguard", accountId: "V-3", accountType: "Joint" },
  { broker: "Fidelity", accountId: "F-9", accountType: "Roth IRA" },
] as const;

function iso(day: number): string {
  return new Date(Date.UTC(2024, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

function dayOf(date: string): number {
  return (Date.parse(`${date}T00:00:00Z`) - Date.UTC(2024, 0, 1)) / 86_400_000;
}

function micro(quantity: number | undefined): number {
  return Math.round((quantity ?? 0) * MICRO);
}

function isLongTerm(acquired: string, sold: string): boolean {
  const [y, m, d] = acquired.split("-").map(Number) as [number, number, number];
  const anniversary = new Date(Date.UTC(y + 1, m - 1, d));
  const anniversaryIso = anniversary.getUTCMonth() === m - 1 ? anniversary.toISOString().slice(0, 10) : `${y + 1}-03-01`;
  return sold > anniversaryIso;
}

function lot(id: string, account: (typeof ACCOUNTS)[number], fields: Partial<CapitalLot>): CapitalLot {
  return {
    id,
    source: "1099-b",
    broker: account.broker,
    accountId: account.accountId,
    accountType: account.accountType,
    description: "ACME Corp",
    symbol: "ACME",
    term: "short",
    covered: true,
    proceedsCents: 0,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

function buy(id: string, account: (typeof ACCOUNTS)[number], day: number, quantity: number): CapitalAcquisition {
  return {
    id,
    broker: account.broker,
    accountId: account.accountId,
    accountType: account.accountType,
    description: "ACME Corp",
    symbol: "ACME",
    quantity,
    dateAcquired: iso(day),
  };
}

function rawGain(l: CapitalLot): number {
  return l.proceedsCents - l.costBasisCents - (l.esppOrdinaryIncomeCents ?? 0) - (l.washBasisAdjustmentCents ?? 0);
}

function realizedGain(l: CapitalLot): number {
  return rawGain(l) + l.washSaleDisallowedCents;
}

function total(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

interface Portfolio {
  lots: CapitalLot[];
  acquisitions: CapitalAcquisition[];
}

function randomPortfolio(rng: SeededRng): Portfolio {
  const lots = Array.from({ length: rng.int(2, 18) }, (_, index) => {
    const acquired = rng.int(300, 640);
    const sold = Math.min(730, acquired + rng.int(0, 420));
    const proceedsCents = rng.int(1_000, 4_000_000);
    return lot(`lot-${String(index).padStart(2, "0")}`, rng.pick(ACCOUNTS), {
      symbol: rng.bool(0.85) ? "ACME" : "BETA",
      quantity: rng.int(1, 60_000_000) / MICRO,
      dateAcquired: iso(acquired),
      dateSold: iso(sold),
      term: isLongTerm(iso(acquired), iso(sold)) ? "long" : "short",
      proceedsCents,
      costBasisCents: rng.bool(0.7) ? proceedsCents + rng.int(1, 2_000_000) : rng.int(0, proceedsCents),
      ...(rng.bool(0.15) ? { esppOrdinaryIncomeCents: rng.int(0, 50_000) } : {}),
    });
  });
  const acquisitions = Array.from({ length: rng.int(0, 5) }, (_, index) =>
    buy(`buy-${index}`, rng.pick(ACCOUNTS), rng.int(600, 760), rng.int(1, 40_000_000) / MICRO),
  );
  return { lots, acquisitions };
}

function checkConservation({ lots, acquisitions }: Portfolio, chain: WashSaleChainResult): void {
  const realized = total(chain.lots.map(realizedGain));
  expect(realized + -chain.deferredBasisCarryforwardCents + -chain.permanentIraDisallowedCents).toBe(total(lots.map(rawGain)));
  expect(total(chain.lots.map((l) => l.proceedsCents))).toBe(total(lots.map((l) => l.proceedsCents)));
  expect(total(chain.lots.map((l) => l.costBasisCents))).toBe(total(lots.map((l) => l.costBasisCents)));
  expect(total(chain.lots.map((l) => l.washBasisAdjustmentCents ?? 0)) + chain.deferredBasisCarryforwardCents).toBe(
    chain.appliedDisallowedCents - chain.permanentIraDisallowedCents,
  );
  expect(total(chain.lots.map((l) => l.washSaleDisallowedCents))).toBe(chain.appliedDisallowedCents);
  expect(total(chain.deferred.map((d) => d.basisAdjustmentCents))).toBe(chain.deferredBasisCarryforwardCents);
  for (const original of lots) {
    const rows = chain.lots.filter((row) => row.id === original.id || row.id.startsWith(`${original.id}#wash-`));
    expect(total(rows.map((row) => micro(row.quantity)))).toBe(micro(original.quantity));
  }
  for (const row of chain.lots) expect(row.washSaleDisallowedCents).toBeLessThanOrEqual(Math.max(0, -rawGain(row)));
  for (const acquisition of acquisitions) {
    const used = total(chain.deferred.filter((d) => d.acquisitionId === acquisition.id).map((d) => d.microShares));
    expect(used).toBeLessThanOrEqual(micro(acquisition.quantity));
  }
}

function checkLinks({ lots, acquisitions }: Portfolio, chain: WashSaleChainResult): void {
  const lotById = new Map(lots.map((l) => [l.id, l]));
  const buyById = new Map(acquisitions.map((a) => [a.id, a]));
  const usedByReplacement = new Map<string, number>();
  const matchedByLoss = new Map<string, number>();
  for (const link of chain.links) {
    const loss = lotById.get(link.lossLotId)!;
    const replacement = link.replacementSource === "lot" ? lotById.get(link.replacementId)! : buyById.get(link.replacementId)!;
    expect(`${replacement.broker}/${replacement.accountId}`).not.toBe(`${loss.broker}/${loss.accountId}`);
    expect(replacement.symbol).toBe(loss.symbol);
    expect(Math.abs(dayOf(replacement.dateAcquired!) - dayOf(loss.dateSold!))).toBeLessThanOrEqual(30);
    expect(link.permanentDisallowance).toBe(/ira|roth/i.test(replacement.accountType ?? ""));
    expect(link.basisAdjustmentCents).toBe(link.permanentDisallowance ? 0 : link.disallowedLossCents);
    const key = `${link.replacementSource}:${link.replacementId}`;
    usedByReplacement.set(key, (usedByReplacement.get(key) ?? 0) + link.matchedMicroShares);
    matchedByLoss.set(link.lossLotId, (matchedByLoss.get(link.lossLotId) ?? 0) + link.matchedMicroShares);
  }
  for (const [key, used] of usedByReplacement) {
    const [source, id] = key.split(":") as ["lot" | "acquisition", string];
    expect(used).toBeLessThanOrEqual(micro(source === "lot" ? lotById.get(id)!.quantity : buyById.get(id)!.quantity));
  }
  for (const [id, matched] of matchedByLoss) expect(matched).toBeLessThanOrEqual(micro(lotById.get(id)!.quantity));
}

interface ChainCase {
  quantity: number;
  hops: { acquired: number; sold: number; proceedsCents: number; costBasisCents: number }[];
  open: boolean;
}

function linearChain(rng: SeededRng): ChainCase {
  const hops: ChainCase["hops"] = [];
  let acquired = rng.int(0, 200);
  let sold = acquired + rng.int(1, 300);
  for (let i = 0; i < rng.int(2, 6); i++) {
    const costBasisCents = rng.int(10_000, 5_000_000);
    hops.push({ acquired, sold, proceedsCents: rng.int(0, costBasisCents - 1), costBasisCents });
    const nextAcquired = Math.max(acquired + 1, sold + rng.int(-30, 30));
    acquired = nextAcquired;
    sold = Math.max(sold + 1, nextAcquired) + rng.int(0, 120);
  }
  return { quantity: rng.int(1, 90_000_000) / MICRO, hops, open: rng.bool(0.35) };
}

function chainPortfolio(c: ChainCase): Portfolio {
  const hops = c.open ? c.hops.slice(0, -1) : c.hops;
  const lots = hops.map((hop, i) =>
    lot(`hop-${i}`, ACCOUNTS[i % 2]!, {
      quantity: c.quantity,
      dateAcquired: iso(hop.acquired),
      dateSold: iso(hop.sold),
      term: isLongTerm(iso(hop.acquired), iso(hop.sold)) ? "long" : "short",
      proceedsCents: hop.proceedsCents,
      costBasisCents: hop.costBasisCents,
    }),
  );
  const last = c.hops.at(-1)!;
  const acquisitions = c.open ? [buy("open", ACCOUNTS[hops.length % 2]!, last.acquired, c.quantity)] : [];
  return { lots, acquisitions };
}

describe("Broker-Zero exact wash-sale basis chains", () => {
  it("conserves realized gain, deferred basis and permanent IRA disallowance to the cent across random fractional portfolios", () => {
    runProperty({
      name: "wash-chain-conservation",
      runs: 500,
      baseSeed: 0xb0e0_3101,
      generate: randomPortfolio,
      check: (portfolio) => {
        const chain = applyWashSaleChains(portfolio.lots, portfolio.acquisitions);
        checkConservation(portfolio, chain);
        checkLinks(portfolio, chain);
      },
    });
  });

  it("collapses a multi-hop loss chain onto the last sale, or the open replacement, with tacked holding periods", () => {
    runProperty({
      name: "wash-chain-linear-oracle",
      runs: 400,
      baseSeed: 0xb0e0_3102,
      generate: linearChain,
      check: (c) => {
        const portfolio = chainPortfolio(c);
        const chain = applyWashSaleChains(portfolio.lots, portfolio.acquisitions);
        const rawTotal = total(c.hops.slice(0, portfolio.lots.length).map((h) => h.proceedsCents - h.costBasisCents));
        const heldDays = total(c.hops.slice(0, -1).map((h) => h.sold - h.acquired));
        const last = c.hops.at(-1)!;
        const tacked = iso(last.acquired - heldDays);
        expect(chain.links).toHaveLength(c.hops.length - 1);
        if (c.open) {
          expect(total(chain.lots.map(realizedGain))).toBe(0);
          expect(chain.deferredBasisCarryforwardCents).toBe(-rawTotal);
          expect(chain.deferred).toEqual([
            {
              acquisitionId: "open",
              lossLotId: `hop-${c.hops.length - 2}`,
              securityKey: "ACME",
              microShares: micro(c.quantity),
              basisAdjustmentCents: -rawTotal,
              tackedAcquiredDate: tacked,
              replacementAcquiredDate: iso(last.acquired),
            },
          ]);
          return;
        }
        const final = chain.lots.find((row) => row.id === `hop-${c.hops.length - 1}`)!;
        expect(chain.lots).toHaveLength(c.hops.length);
        for (const row of chain.lots) if (row !== final) expect(realizedGain(row)).toBe(0);
        expect(realizedGain(final)).toBe(rawTotal);
        expect(final.dateAcquired).toBe(tacked);
        expect(final.term).toBe(isLongTerm(tacked, iso(last.sold)) ? "long" : "short");
      },
    });
  });

  it("disallows only the matched fraction of a loss and splits a larger replacement lot into exact micro-share rows", () => {
    const [a, b] = [ACCOUNTS[0], ACCOUNTS[1]];
    const loss = lot("loss", a, {
      quantity: 10,
      term: "long",
      dateAcquired: "2024-01-02",
      dateSold: "2025-03-03",
      proceedsCents: 40_001,
      costBasisCents: 100_000,
    });
    const small = lot("small", b, {
      quantity: 3.333333,
      dateAcquired: "2025-03-10",
      dateSold: "2025-09-01",
      proceedsCents: 50_000,
      costBasisCents: 30_000,
    });
    const partial = applyWashSaleChains([loss, small]);
    const disallowed = Number((59_999n * 3_333_333n + 5_000_000n) / 10_000_000n);
    expect(partial.links.map((l) => l.disallowedLossCents)).toEqual([disallowed]);
    expect(partial.lots.find((l) => l.id === "loss")!.washSaleDisallowedCents).toBe(disallowed);
    expect(partial.lots.find((l) => l.id === "small")).toMatchObject({ costBasisCents: 30_000, washBasisAdjustmentCents: disallowed });

    const big = lot("big", b, {
      quantity: 15.5,
      dateAcquired: "2025-03-10",
      dateSold: "2025-09-01",
      proceedsCents: 201_551,
      costBasisCents: 155_000,
    });
    const split = applyWashSaleChains([loss, big]);
    const proceedsPart = Number((201_551n * 20n + 15n) / 31n);
    expect(split.lots.map((l) => [l.id, micro(l.quantity)])).toEqual([
      ["loss", 10 * MICRO],
      ["big", 5_500_000],
      ["big#wash-2", 10 * MICRO],
    ]);
    const matched = split.lots.find((l) => l.id === "big#wash-2")!;
    expect(matched.proceedsCents).toBe(proceedsPart);
    expect(matched.costBasisCents).toBe(100_000);
    expect(matched.washBasisAdjustmentCents).toBe(59_999);
    expect(matched.dateAcquired).toBe("2024-01-09");
    expect(matched.term).toBe("long");
    expect(split.lots.find((l) => l.id === "big")!.term).toBe("short");
    checkConservation({ lots: [loss, big], acquisitions: [] }, split);
  });

  it("permanently disallows IRA replacements and carries open-position basis across December 31", () => {
    runProperty({
      name: "wash-chain-ira-and-year-end",
      runs: 200,
      baseSeed: 0xb0e0_3103,
      generate: (rng) => ({ ira: rng.bool(), gap: rng.int(-30, 30), lossCents: rng.int(1, 9_000_000), held: rng.int(0, 500) }),
      check: ({ ira, gap, lossCents, held }) => {
        const sold = dayOf("2025-12-20");
        const loss = lot("loss", ACCOUNTS[0], {
          quantity: 7,
          dateAcquired: iso(sold - held),
          dateSold: iso(sold),
          proceedsCents: 1_000,
          costBasisCents: 1_000 + lossCents,
        });
        const open = buy("open", ira ? ACCOUNTS[3] : ACCOUNTS[2], sold + gap, 7);
        const chain = applyWashSaleChains([loss], [open]);
        expect(chain.lots[0]!.washSaleDisallowedCents).toBe(lossCents);
        expect(chain.permanentIraDisallowedCents).toBe(ira ? lossCents : 0);
        expect(chain.deferredBasisCarryforwardCents).toBe(ira ? 0 : lossCents);
        expect(chain.deferred).toEqual(
          ira
            ? []
            : [
                {
                  acquisitionId: "open",
                  lossLotId: "loss",
                  securityKey: "ACME",
                  microShares: 7 * MICRO,
                  basisAdjustmentCents: lossCents,
                  tackedAcquiredDate: iso(sold + gap - held),
                  replacementAcquiredDate: iso(sold + gap),
                },
              ],
        );
        checkConservation({ lots: [loss], acquisitions: [open] }, chain);
      },
    });
  });

  it("is independent of input order and leaves unquantified, same-account and broker-adjusted lots untouched", () => {
    runProperty({
      name: "wash-chain-order-and-eligibility",
      runs: 200,
      baseSeed: 0xb0e0_3104,
      generate: (rng) => ({ portfolio: randomPortfolio(rng), seed: rng.int(0, 1_000_000) }),
      check: ({ portfolio, seed }) => {
        const chain = applyWashSaleChains(portfolio.lots, portfolio.acquisitions);
        const shuffled = applyWashSaleChains(
          [...portfolio.lots].sort((x, y) => ((micro(x.quantity) ^ seed) % 7) - ((micro(y.quantity) ^ seed) % 7)),
          [...portfolio.acquisitions].reverse(),
        );
        const linkKey = (l: (typeof chain.links)[number]) =>
          `${l.lossLotId}>${l.replacementId}:${l.matchedMicroShares}:${l.disallowedLossCents}`;
        expect(shuffled.links.map(linkKey).sort()).toEqual(chain.links.map(linkKey).sort());
        const byId = (rows: CapitalLot[]) => [...rows].sort((x, y) => (x.id < y.id ? -1 : 1));
        expect(byId(shuffled.lots)).toEqual(byId(chain.lots));
        const inert = portfolio.lots.map((l, i) =>
          i % 3 === 0
            ? { ...l, quantity: undefined }
            : i % 3 === 1
              ? { ...l, washSaleDisallowedCents: 1 }
              : { ...l, accountId: "SAME", broker: "Same" },
        );
        const untouched = applyWashSaleChains(inert);
        expect(untouched.links).toEqual([]);
        expect(untouched.lots).toEqual(inert);
      },
    });
  });

  it("flows the chain through Schedule D, Form 8949 and TXF exports that reconcile to the engine", () => {
    runProperty({
      name: "wash-chain-return-and-export-parity",
      runs: 40,
      baseSeed: 0xb0e0_3105,
      generate: (rng) => ({ c: linearChain(rng), roundingMode: rng.pick(["cents", "wholeDollar"] as const) }),
      check: ({ c, roundingMode }) => {
        const portfolio = chainPortfolio(c);
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          roundingMode,
          capitalLots: portfolio.lots,
          capitalAcquisitions: portfolio.acquisitions,
        };
        const result = calculateReturn(draft);
        const scheduleD = result.federal.scheduleD;
        expect(result.invariants).toEqual([]);
        if (roundingMode === "cents") {
          const rawTotal = total(c.hops.slice(0, portfolio.lots.length).map((h) => h.proceedsCents - h.costBasisCents));
          const heldDays = total(c.hops.slice(0, -1).map((h) => h.sold - h.acquired));
          const last = c.hops.at(-1)!;
          const long = isLongTerm(iso(last.acquired - heldDays), iso(last.sold));
          const realized = c.open ? 0 : rawTotal;
          expect(scheduleD.netShortTermGainLossCents).toBe(long ? 0 : realized);
          expect(scheduleD.netLongTermGainLossCents).toBe(long ? realized : 0);
        }
        expect(scheduleD.washSaleChains?.links).toHaveLength(c.hops.length - 1);
        expect(result.warnings.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED")).toHaveLength(c.hops.length - 1);
        const parsed = TaxReturnInputSchema.parse(draft);
        reconcileTxfExport(parsed, result, exportTxf(parsed, result));
        reconcileOfficialPdfFields(draft, result, {
          form8949Sheets: mapForm8949Sheets(draft, result).sheets,
          scheduleD: mapScheduleDFields(draft, result),
        });
      },
    });
  });

  it("scales near-linearly on a 5,000-lot alternating-account portfolio", () => {
    const lots = Array.from({ length: 5_000 }, (_, index) => {
      const day = 365 + (index % 365);
      return lot(`spy-${String(index).padStart(4, "0")}`, ACCOUNTS[index % 2]!, {
        quantity: 10,
        dateAcquired: iso(Math.max(365, day - 5)),
        dateSold: iso(day),
        proceedsCents: index % 2 === 0 ? 40_000 : 60_000,
        costBasisCents: 50_000,
      });
    });
    const start = performance.now();
    const chain = applyWashSaleChains(lots);
    expect(performance.now() - start).toBeLessThan(1_500);
    checkConservation({ lots, acquisitions: [] }, chain);
  });

  it("permanently disallows pre-sold IRA replacements and reflects the disallowance in federal tax", () => {
    runProperty({
      name: "wash-chain-presold-ira-oracle",
      runs: 60,
      baseSeed: 0xb0e0_3106,
      generate: (rng) => ({ gapBefore: rng.int(1, 30), soldOffset: rng.int(0, 15), lossCents: rng.int(10_000, 300_000) }),
      check: ({ gapBefore, soldOffset, lossCents }) => {
        const lossSold = dayOf("2025-05-15");
        const repAcq = lossSold - gapBefore;
        const repSold = Math.min(lossSold, repAcq + soldOffset);
        const lossLot = lot("loss-ira", ACCOUNTS[0], {
          quantity: 10,
          dateAcquired: iso(lossSold - 90),
          dateSold: iso(lossSold),
          proceedsCents: 1_000_000 - lossCents,
          costBasisCents: 1_000_000,
        });
        const iraRep = lot("rep-ira", ACCOUNTS[3], {
          quantity: 10,
          dateAcquired: iso(repAcq),
          dateSold: iso(repSold),
          proceedsCents: 1_050_000,
          costBasisCents: 1_000_000,
        });
        const chain = applyWashSaleChains([lossLot, iraRep]);
        expect(chain.links).toHaveLength(1);
        expect(chain.links[0]).toMatchObject({
          lossLotId: "loss-ira",
          replacementId: "rep-ira",
          disallowedLossCents: lossCents,
          basisAdjustmentCents: 0,
          permanentDisallowance: true,
        });
        expect(chain.permanentIraDisallowedCents).toBe(lossCents);
        expect(chain.deferredBasisCarryforwardCents).toBe(0);
        checkConservation({ lots: [lossLot, iraRep], acquisitions: [] }, chain);
      },
    });

    const lossLot = lot("ira-loss-tax", ACCOUNTS[0], {
      quantity: 10,
      dateAcquired: "2025-01-10",
      dateSold: "2025-05-15",
      proceedsCents: 700_000,
      costBasisCents: 1_000_000,
    });
    const iraRep = lot("ira-rep-tax", ACCOUNTS[3], {
      quantity: 10,
      dateAcquired: "2025-05-01",
      dateSold: "2025-05-10",
      proceedsCents: 1_000_000,
      costBasisCents: 1_000_000,
    });
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      capitalLots: [lossLot],
    };
    const withoutIra = calculateReturn(baseDraft);
    const withIra = calculateReturn({ ...baseDraft, capitalLots: [lossLot, iraRep] });
    expect(withIra.invariants).toEqual([]);
    expect(withIra.federal.scheduleD.netShortTermGainLossCents).toBe(0);
    expect(withIra.federal.totalTaxCents - withoutIra.federal.totalTaxCents).toBe(72_000);
  });

  it("shifts basis and tacks holding period onto pre-sold taxable replacements", () => {
    const lossLot = lot("tax-loss", ACCOUNTS[0], {
      quantity: 10,
      term: "long",
      dateAcquired: "2024-01-01",
      dateSold: "2025-05-15",
      proceedsCents: 600_000,
      costBasisCents: 1_000_000,
    });
    const preSoldGain = lot("tax-rep", ACCOUNTS[1], {
      quantity: 10,
      term: "short",
      dateAcquired: "2025-05-01",
      dateSold: "2025-05-10",
      proceedsCents: 1_800_000,
      costBasisCents: 1_000_000,
    });
    const chain = applyWashSaleChains([lossLot, preSoldGain]);
    expect(chain.links).toHaveLength(1);
    expect(chain.links[0]).toMatchObject({
      lossLotId: "tax-loss",
      replacementId: "tax-rep",
      disallowedLossCents: 400_000,
      basisAdjustmentCents: 400_000,
      permanentDisallowance: false,
    });
    const adjustedRep = chain.lots.find((row) => row.id === "tax-rep")!;
    expect(adjustedRep.washBasisAdjustmentCents).toBe(400_000);
    expect(adjustedRep.term).toBe("long");
    expect(adjustedRep.dateAcquired).toBe(iso(dayOf("2025-05-01") - (dayOf("2025-05-15") - dayOf("2024-01-01"))));
    checkConservation({ lots: [lossLot, preSoldGain], acquisitions: [] }, chain);

    const ret = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w2-2", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
      capitalLots: [lossLot, preSoldGain],
    });
    expect(ret.invariants).toEqual([]);
    expect(ret.federal.scheduleD.netShortTermGainLossCents).toBe(0);
    expect(ret.federal.scheduleD.netLongTermGainLossCents).toBe(400_000);
  });

  it("cascades 3-lot losses when basis shifting flips a pre-sold gain without washing back or double-washing", () => {
    const preSoldGain = lot("rep-1", ACCOUNTS[1], {
      quantity: 10,
      dateAcquired: "2025-05-05",
      dateSold: "2025-05-10",
      proceedsCents: 110_000,
      costBasisCents: 100_000,
    });
    const laterLoss = lot("loss-1", ACCOUNTS[0], {
      quantity: 10,
      dateAcquired: "2025-04-20",
      dateSold: "2025-05-20",
      proceedsCents: 50_000,
      costBasisCents: 100_000,
    });
    const thirdRep = lot("rep-2", ACCOUNTS[2], {
      quantity: 10,
      dateAcquired: "2025-05-25",
      dateSold: "2025-09-01",
      proceedsCents: 200_000,
      costBasisCents: 100_000,
    });
    const chain = applyWashSaleChains([preSoldGain, laterLoss, thirdRep]);
    expect(chain.links.map((l) => [l.lossLotId, l.replacementId, l.disallowedLossCents])).toEqual([
      ["loss-1", "rep-1", 50_000],
      ["rep-1", "rep-2", 40_000],
    ]);
    expect(chain.lots.find((l) => l.id === "loss-1")!.washSaleDisallowedCents).toBe(50_000);
    expect(chain.lots.find((l) => l.id === "rep-1")!.washSaleDisallowedCents).toBe(40_000);
    expect(chain.lots.find((l) => l.id === "rep-2")!.washBasisAdjustmentCents).toBe(40_000);
    checkConservation({ lots: [preSoldGain, laterLoss, thirdRep], acquisitions: [] }, chain);

    const shared = applyWashSaleChains([preSoldGain, laterLoss], [buy(laterLoss.id, ACCOUNTS[2], dayOf("2025-05-25"), 10)]);
    expect(shared.deferred).toMatchObject([{ acquisitionId: laterLoss.id, lossLotId: preSoldGain.id, basisAdjustmentCents: 40_000 }]);

    const noCycle = applyWashSaleChains([preSoldGain, laterLoss]);
    expect(noCycle.links.map((l) => [l.lossLotId, l.replacementId, l.disallowedLossCents])).toEqual([["loss-1", "rep-1", 50_000]]);
    checkConservation({ lots: [preSoldGain, laterLoss], acquisitions: [] }, noCycle);

    const alreadyWashedLoss = lot("pre-loss", ACCOUNTS[1], {
      quantity: 10,
      dateAcquired: "2025-05-05",
      dateSold: "2025-05-10",
      proceedsCents: 90_000,
      costBasisCents: 100_000,
    });
    const extraRep = { ...thirdRep, id: "rep-3", dateAcquired: "2025-05-28", dateSold: "2025-09-10" };
    const olderLoss = { ...laterLoss, dateAcquired: "2025-01-15" };
    const noDouble = applyWashSaleChains([alreadyWashedLoss, olderLoss, thirdRep, extraRep]);
    expect(noDouble.links.filter((l) => l.lossLotId === "pre-loss").map((l) => [l.replacementId, l.disallowedLossCents])).toEqual([
      ["rep-2", 60_000],
    ]);
    expect(noDouble.lots.find((l) => l.id === "rep-2")?.washBasisAdjustmentCents).toBe(60_000);
    expect(noDouble.lots.find((l) => l.id === "pre-loss")?.washSaleDisallowedCents).toBe(60_000);
    checkConservation({ lots: [alreadyWashedLoss, olderLoss, thirdRep, extraRep], acquisitions: [] }, noDouble);
    checkLinks({ lots: [alreadyWashedLoss, olderLoss, thirdRep, extraRep], acquisitions: [] }, noDouble);
  });

  it("keeps overlapping losses from replacing one another in either input order", () => {
    const a = lot("a", ACCOUNTS[0], { quantity: 10, dateAcquired: iso(0), dateSold: iso(9), costBasisCents: 100_000 });
    const b = lot("b", ACCOUNTS[1], { quantity: 10, dateAcquired: iso(4), dateSold: iso(19), costBasisCents: 50_000 });
    for (const lots of [
      [a, b],
      [b, a],
    ]) {
      expect(analyzeCrossAccountWashSales(lots).totalEstimatedDisallowedCents).toBe(100_000);
      expect(applyWashSaleChains(lots).appliedDisallowedCents).toBe(100_000);
    }
  });
});
