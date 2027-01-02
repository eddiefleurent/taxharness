import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  partYearWageShares,
  reciprocalExemptLines,
  resolveWageReciprocity,
  wageReciprocityLines,
} from "../../src/tax/states/reciprocity.ts";

export function evalStateReciprocityRow(vector) {
  const prepareEntry = (row) =>
    row.apportionmentRatio === undefined ? row : { ...row, apportionmentRatio: Number(row.apportionmentRatio) };
  const entry = prepareEntry(vector.entry);
  const entries = [...vector.home, ...(vector.extra ?? [])].map(prepareEntry).concat(entry);
  const input = {
    w2s: vector.w2s.map(([state, box1WagesCents, box16StateWagesCents]) => ({ state, box1WagesCents, box16StateWagesCents })),
  };
  const federal = { agiCents: vector.agi, wagesCents: vector.wages };
  const math = makeLineMath(vector.mode);
  const base =
    vector.worldwide === undefined && vector.scale === undefined && vector.allowAbove === undefined
      ? undefined
      : {
          apportionment: {
            worldwideIncomeCents: () => vector.worldwide ?? vector.agi,
            ratioScale: vector.scale === undefined ? undefined : BigInt(vector.scale),
            allowsAboveOne: vector.allowAbove,
          },
        };
  const resolved = resolveWageReciprocity(entry, entries, input, federal, vector.wageOnly ?? false, math, base);
  const shares = partYearWageShares(entries, input, federal, math);
  const lines = (rows) => rows.map(({ line, label, amountCents }) => [line, label, amountCents]);
  return {
    state: resolved.entry.state,
    hasRatio: resolved.entry.apportionmentRatio !== undefined,
    source: resolved.entry.stateSourceIncomeCents ?? null,
    residents: resolved.residentStates,
    exclusion: resolved.exclusionCents,
    exempt: resolved.exempt,
    local: resolved.localExempt,
    pre: resolved.preReciprocitySourceCents ?? null,
    wageLines: lines(wageReciprocityLines(entry.state, resolved)),
    exemptLines: lines(reciprocalExemptLines(entry.state)),
    shares: shares ? [...shares].map(([state, { num, den }]) => [state, String(num), String(den)]) : null,
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateReciprocityRow(vector))));
}
