import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { everyStateRefundSubtraction, otherStatesRefundCents, ownStateRefundCents, stateRefundSubtraction } from "../../src/tax/states/own-state-refund.ts";

export function evalStateOwnRefundRow(vector) {
  const input = {
    form1099Gs: vector.forms.map((form) => ({ state: form.state, box2StateLocalRefundCents: form.refund })),
    partYearStates: !vector.states ? undefined : Array.from({ length: vector.states }, () => ({})),
  };
  const federal = { taxableStateTaxRefundCents: vector.taxable };
  const actual = ownStateRefundCents(input, federal, vector.code, makeLineMath(vector.mode));
  const other = otherStatesRefundCents(input, federal, vector.code, makeLineMath(vector.mode));
  const details = ({ cents, rows }) => [cents, rows.map((row) => row[2])];
  return {
    own: details(stateRefundSubtraction(actual)),
    other: details(stateRefundSubtraction(other)),
    every: details(everyStateRefundSubtraction(federal, makeLineMath(vector.mode))),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateOwnRefundRow(vector))));
}
