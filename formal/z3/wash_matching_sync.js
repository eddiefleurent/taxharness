import { buildCapitalLotContext } from "../../src/tax/capital-lot-context.ts";
import { carriedWashBasis, chainedCapitalLots, washSaleChainSummary, withoutLossLots, withWashSaleChains } from "../../src/tax/wash-sale-chains.ts";
import { analyzeCrossAccountWashSales, matchParsedCrossAccountGroup } from "../../src/tax/wash-sale-ledger.ts";
import { boundedIndexes } from "./wash_index_sync.js";

export function run(c) {
  return boundedIndexes(() => {
    const ctx = buildCapitalLotContext(c.lots, c.buys);
    if (c.ledger) {
      const direct = analyzeCrossAccountWashSales(c.lots, c.buys);
      const parsed = matchParsedCrossAccountGroup("X", ctx.lots, ctx.acquisitions);
      return { direct, parsed };
    }
    const input = { capitalLots: c.lots, capitalAcquisitions: c.buys, taxYear: 2025, carryoverLedger: c.roll };
    const { chain, input: out, context } = withWashSaleChains(input, ctx);
    const eligibleIds = chain.eligibleIds;
    const filtered = withoutLossLots(chain, new Set(["a"]));
    return {
      raw: withWashSaleChains(input).context.rawLots === input.capitalLots,
      reused: c.lots.map((r, i) => r === chain.lots[i]),
      summary: washSaleChainSummary(chain) ?? null,
      eligible: [...eligibleIds],
      cached: eligibleIds === chain.eligibleIds,
      filtered: filtered.links.map((l) => l.lossLotId),
      carried: carriedWashBasis(chain.deferred).map((l) => l.acquisitionId),
      carry: filtered.deferred.map((l) => l.lossLotId),
      kept: withoutLossLots(chain, new Set()) === chain,
      filteredRoll: filtered.rollover?.appliedBasisAdjustmentCents ?? null,
      rolled: chain.rollover?.appliedBasisAdjustmentCents ?? null,
      same: out === input,
      context: context === ctx,
      lots: out.capitalLots,
      automatic: chainedCapitalLots(input),
    };
  });
}
