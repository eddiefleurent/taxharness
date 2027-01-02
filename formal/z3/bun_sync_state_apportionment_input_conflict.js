import { apportionmentInputConflict } from "../../src/tax/states/apportionment-input-conflict.ts";

export function evalStateApportionmentInputConflictRow(vector) {
  const [num, den] = vector.ratio.map(BigInt);
  const apportionment = {
    worldwideIncomeCents: () => vector.worldwide ?? vector.agi,
    ratioScale: vector.scale === undefined ? undefined : BigInt(vector.scale),
    allowsAboveOne: vector.aboveOne,
  };
  const base = vector.worldwide !== undefined || vector.scale !== undefined || vector.aboveOne !== undefined ? { apportionment } : undefined;
  return apportionmentInputConflict(vector.entry, { num, den }, { agiCents: vector.agi }, base);
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateApportionmentInputConflictRow(vector))));
}
