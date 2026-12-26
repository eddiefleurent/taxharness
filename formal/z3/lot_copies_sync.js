import * as lots from "../../src/pipeline/dedupe-lots.ts";

export function run(c) {
  if (c.claims) {
    const states = [];
    lots.partitionMatched(c.claims, 2, (index, claimed) => {
      states.push([...claimed]);
      return index;
    });
    return { states };
  }
  if (c.pool) {
    const match = lots.dropMatchedByKey(c.rows, c.pool, row => row);
    return { kept: match.kept.length, positions: c.rows.map(r => match.matches.get(r) ?? null) };
  }
  if (c.dates) return { normalized: lots.normalizeAccountId(undefined), masked: lots.isMaskedAccountId("<x_ab>"), dates: c.dates.map(d => lots.saleDateKey(d ?? undefined)) };
  if (c.accounts) return { flags: c.accounts.map(a => [lots.isMaskedAccountId(a), lots.hasVerifiedAccountId(a)]) };
  const { lot, prior, size, account } = c;
  const key = lots.structuredLotKey(lot);
  const counts = new Map(prior ? [[key, prior]] : []);
  const batch = Array.from({ length: size }, () => ({ ...lot }));
  const txf = lots.reconcileTxfLots(batch, counts);
  const pool = Array.from({ length: prior }, () => ({ ...lot }));
  const overrides = rows => new WeakMap(rows.map(r => [r, account]));
  const matched = lots.reconcileVerifiedExtractedLots(batch, pool, overrides(batch), overrides(pool));
  return { key, dropped: txf.dropped, high: counts.get(key) ?? 0, matched: matched.dropped, ambiguous: matched.ambiguous };
}
