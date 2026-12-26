import * as records from "../../src/pipeline/dedupe.ts";
import * as info from "../../src/pipeline/dedupe-info-returns.ts";

const keyBuilders = { ...records, ...info };

export function run({ lists, native, direct, key, row }) {
  if (key) return { value: JSON.parse(keyBuilders[key](row)) };
  const all = Object.values(lists).flat();
  const ids = new WeakMap(all.map(r => [r, "synthetic"]));
  const docs = new Map(all.map(r => [r, { documentIndex: 1 }]));
  const result = direct ? info.dedupeInfoReturnRecords(lists, ids) :
    records.dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], ...lists }, native || all.some(r => r.docId) ? ids : undefined, undefined, native ? docs : undefined);
  return { dropped: result.duplicatesDropped, groups: Object.fromEntries(Object.keys(lists).map(k =>
    [k, result[k].map(r => [r.state ?? "", r.additionalStates ?? [], ids.has(r)])])) };
}
