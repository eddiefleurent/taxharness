import { buildCapitalLotContext } from "../../src/tax/capital-lot-context.ts";
import * as h from "../../src/tax/wash-sale-holdings.ts";
import { shareUnits, washSaleSecurityKey } from "../../src/tax/wash-sale-ledger.ts";

export function boundedIndexes(evaluate) {
  const Native = globalThis.Int32Array;
  let steps = 0;
  const step = () => {
    if (++steps > 20000) throw new RangeError("wash index failed to converge");
  };
  const handler = {
    get(a, k) {
      step();
      return a[k];
    },
    set(a, k, v) {
      step();
      a[k] = v;
      return true;
    },
  };
  globalThis.Int32Array = new Proxy(Native, {
    construct(T, args) {
      return new Proxy(new T(...args), handler);
    },
  });
  try {
    return evaluate(handler);
  } finally {
    globalThis.Int32Array = Native;
  }
}

function holding(c) {
  const { lots, acquisitions } = buildCapitalLotContext(c.buy ? [] : [c.row], c.buy ? [c.row] : []);
  const p = lots[0] ?? acquisitions[0];
  const list = c.buy ? h.parsedAcquisitionOrBlocker(p) : h.parsedLotOrBlocker(p);
  const group = h.buildSecurityGroup([...list]);
  return { holdings: list, undated: h.parsedUndated(p), reserved: Boolean(group.reserveByAccount) };
}

export function run(c) {
  return boundedIndexes((handler) => {
    if (c.kind === "reserve") {
      const group = h.buildSecurityGroup(c.rows);
      return {
        accounts: [...group.reserveByAccount].map(([account, r]) => [
          account,
          r.holdings.map((x) => x.id),
          Array.from({ length: r.nextLive.length }, (_, i) => r.nextLive[i]),
        ]),
      };
    }
    if (c.kind === "nonfinite") return { units: [NaN, Infinity, -Infinity].map(shareUnits) };
    if (c.kind === "dates") return { dates: c.days.map(h.isoDay) };
    if (c.kind === "holding") return holding(c);
    if (c.kind === "split") {
      const piece = { ...c.piece };
      const taken = h.splitPiece(piece, c.part);
      return { piece, taken, gain: h.pieceGainCents(taken), share: h.shareOfCents(c.amount, c.part, c.whole) };
    }
    if (c.kind === "units") return { units: shareUnits(c.q ?? undefined) ?? null, key: washSaleSecurityKey(c) };
    if (c.kind === "unknown") {
      const index = h.buildUndatedIndex(c.entries);
      return { eligible: c.losses.map((l) => h.hasUndatedReplacement(index, l)) };
    }
    const group = h.buildSecurityGroup(c.rows.map((r) => ({ ...r })));
    const { holdings, nextLive, nextDiffAcct } = group;
    const ordered = new Proxy(holdings, handler);
    const start = c.days.map((d) => h.windowStart(ordered, d));
    const diff = Array.from({ length: nextDiffAcct.length }, (_, i) => nextDiffAcct[i]);
    const live = Array.from({ length: nextLive.length }, (_, i) => nextLive[i]);
    for (const i of c.dead) nextLive[i] = i + 1;
    return {
      start,
      diff,
      live,
      order: holdings.map((r) => [r.acquiredDay, r.id, r.source]),
      comparisons: c.rows.flatMap((a) => c.rows.map((b) => h.compareHoldings(a, b))),
      next: holdings.map((_, i) => h.findNextDiffAcct(holdings, nextDiffAcct, nextLive, i)),
      survivors: holdings.map((_, i) => h.findLive(nextLive, holdings.length, i)),
    };
  });
}
