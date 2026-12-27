import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { ownStateRefundCents } from "../../src/tax/states/own-state-refund.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const input = {
    form1099Gs: vector.forms.map((form) => ({ state: form.state, box2StateLocalRefundCents: form.refund })),
    partYearStates: Array.from({ length: vector.states }, () => ({})),
  };
  const federal = { taxableStateTaxRefundCents: vector.taxable };
  const actual = ownStateRefundCents(input, federal, vector.code, makeLineMath(vector.mode));
  if (actual !== expected) {
    throw new Error(`Own-state refund ${JSON.stringify(vector)}: got ${actual}, expected ${expected}`);
  }
  checked++;
}

console.log(checked);
