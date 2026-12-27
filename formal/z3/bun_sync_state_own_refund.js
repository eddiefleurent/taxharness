import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { everyStateRefundSubtraction, otherStatesRefundCents, ownStateRefundCents, stateRefundSubtraction } from "../../src/tax/states/own-state-refund.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected, expectedOther, expectedEvery } of rows) {
  const input = {
    form1099Gs: vector.forms.map((form) => ({ state: form.state, box2StateLocalRefundCents: form.refund })),
    partYearStates: Array.from({ length: vector.states }, () => ({})),
  };
  const federal = { taxableStateTaxRefundCents: vector.taxable };
  const actual = ownStateRefundCents(input, federal, vector.code, makeLineMath(vector.mode));
  if (actual !== expected) {
    throw new Error(`Own-state refund ${JSON.stringify(vector)}: got ${actual}, expected ${expected}`);
  }
  const actualOther = otherStatesRefundCents(input, federal, vector.code, makeLineMath(vector.mode));
  if (actualOther !== expectedOther) {
    throw new Error(`Other states' refund ${JSON.stringify(vector)}: got ${actualOther}, expected ${expectedOther}`);
  }
  const every = everyStateRefundSubtraction(federal, makeLineMath(vector.mode));
  for (const [name, subtraction, cents] of [
    ["own", stateRefundSubtraction(actual), expected],
    ["other", stateRefundSubtraction(actualOther), expectedOther],
    ["every", every, expectedEvery],
  ]) {
    const printed = subtraction.rows.map((row) => row[2]);
    if (subtraction.cents !== cents || JSON.stringify(printed) !== JSON.stringify(cents === 0 ? [] : [cents])) {
      throw new Error(`Refund subtraction (${name}) ${JSON.stringify(vector)}: got ${JSON.stringify(subtraction)}, expected ${cents}`);
    }
  }
  checked++;
}

console.log(checked);
