import { applyEquityCompFixes, equityCompWarnings, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.ts";

export function run(c) {
  const lot = {
    id: "a",
    description: "ABC",
    dateAcquired: "acquired" in c ? (c.acquired ?? undefined) : "2025-01-01",
    dateSold: c.unsold ? undefined : (c.sold ?? "2025-06-01"),
    quantity: c.noQty ? undefined : (c.part ?? 6),
    proceedsCents: c.proceeds ?? 604,
    costBasisCents: c.basis ?? 100,
    washSaleDisallowedCents: c.wash ?? 0,
    adjustmentCode: c.code,
    adjustmentCents: c.adj,
    washBasisAdjustmentCents: c.add,
    isQsbs: c.qsbs,
    esppOrdinaryIncomeCents: c.espp,
    owner: c.owner ?? "primary",
  };
  const fact = {
    id: "f",
    lotId: "a",
    plan: c.plan,
    actualCostCents: 201,
    quantity: c.unscaled ? undefined : 6,
    grantDate: "grant" in c ? (c.grant ?? undefined) : "2024-01-01",
    acquisitionFmvCents: c.noFmv ? undefined : 801,
    grantFmvCents: c.noGrant ? undefined : 607,
    grantDateOptionPriceCents: c.noOption ? undefined : 302,
  };
  const lots = c.missing ? [] : [lot];
  if (c.other)
    lots.push({
      ...lot,
      id: "b",
      description: c.different ? "XYZ" : "ABC",
      dateSold: c.other,
      adjustmentCode: c.otherCode ? "W" : undefined,
      washSaleDisallowedCents: c.clean || c.otherCode ? 0 : 1,
    });
  const items = (pairs) => pairs.map(([code, amountCents]) => ({ code, amountCents }));
  const input = {
    capitalLots: lots,
    equityCompFacts: c.noFacts ? [] : c.duplicate ? [fact, fact] : [fact],
    w2s: c.empty
      ? []
      : [
          {
            owner: "primary",
            box12: items([
              ["V", 61],
              ["GG", 71],
            ]),
            box14Items: items([
              ["RSU", 10],
              ["ESPP", 12],
              ["ISO", 14],
              ["NSO", 16],
              ["83i", 18],
            ]),
          },
          { owner: "spouse", box12: items([["HH", 1]]) },
        ],
  };
  const result = reconcileEquityComp(input, c.exclude);
  const fixed = applyEquityCompFixes(input, new Set(["f"]));
  const changed = fixed.capitalLots[0];
  const warnings = equityCompWarnings(input, c.exclude);
  const message = warnings.find((w) => w.code === "EQUITY_COMP_BASIS_MISMATCH")?.message;
  const high = message?.match(/basis is \$([\d.]+) too high/);
  return {
    detail: !message
      ? null
      : message.includes("broker reported")
        ? "broker"
        : message.includes("wash sale")
          ? "wash"
          : message.includes("twice")
            ? "twice"
            : "high",
    high: high ? Math.round(Number(high[1]) * 100) : null,
    code: changed?.adjustmentCode ?? null,
    adj: changed?.adjustmentCents ?? null,
    hasIncrease: changed?.esppOrdinaryIncomeCents !== undefined,
    gg: warnings.some((w) => w.code === "SECTION_83I_BOX12_GG_INCLUDED"),
    hh: warnings.some((w) => w.code === "SECTION_83I_DEFERRED_INCOME_TRACKING"),
    entries: result.lots.map((e) => [
      e.lotIndex,
      e.status,
      e.reason,
      e.disposition,
      e.proceedsCents,
      e.reportedBasisCents,
      e.actualCostCents,
      e.ordinaryIncomeCents,
      e.correctBasisCents,
      e.currentAdjustmentCents,
      e.neededAdjustmentCents,
      e.adjustedGainCents,
      e.doubleTaxedCents,
      e.incomeThisYear,
      e.qsbs,
    ]),
    total: result.totalOrdinaryIncomeCents,
    delta: result.totalAdjustmentChangeCents,
    gap: result.w2ShortfallCents[c.plan],
    fixed: fixed !== input,
    allFixed: applyEquityCompFixes(input) !== input,
    emptySelection: applyEquityCompFixes(input, new Set()) === input,
    warning: Boolean(message),
    increase: changed?.esppOrdinaryIncomeCents ?? 0,
    reduction: changed?.basisReductionCents ?? 0,
  };
}
