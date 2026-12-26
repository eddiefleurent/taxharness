import { applyWashSaleRollover, priorDeferredWash } from "../../src/tax/wash-sale-rollover.ts";

const LOT = { source: "1099-b", broker: "Broker", accountId: "A", description: "ACME", covered: true, washSaleDisallowedCents: 0 };

export function run(c) {
  if (c.kind === "ledger") return priorDeferredWash({ taxYear: c.taxYear, ...(c.ledger && { carryoverLedger: c.ledger }) });
  const lots = c.lots.map((lot) => ({ ...LOT, ...lot }));
  const { lots: pieces, ...summary } = applyWashSaleRollover(lots, c.deferred);
  const shared = Object.keys(LOT).filter((key) => key !== "washSaleDisallowedCents");
  return {
    ...summary,
    lots: pieces.map((piece) => Object.fromEntries(Object.entries(piece).filter(([key]) => !shared.includes(key) || piece[key] !== LOT[key]))),
  };
}
