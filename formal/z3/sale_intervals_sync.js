import { printedInterval, signedIntervalSumContainsZero, partitionsConserve, partialAmountsOverlap, crossfootSales, conservedBuckets } from "../../src/ai/native-pdf/native-pdf-crossfoot.ts";

export function run({ summary, lots, independent, terms, rounded }) {
  return {
    bounds: terms.map(t => printedInterval(t.value, rounded ?? true, t.nonnegative)),
    possible: signedIntervalSumContainsZero(terms, rounded),
    ...crossfootSales(summary, lots, independent),
    conserve: partitionsConserve([summary], lots),
    shared: lots.map(lot => partialAmountsOverlap(summary, lot)),
    buckets: conservedBuckets(lots, lot => lot.scope, rows => rows.length > 1),
  };
}
