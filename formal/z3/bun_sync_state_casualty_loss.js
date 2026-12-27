import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { pre2018CasualtyLosses } from "../../src/tax/states/casualty-loss.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const form4684 = {
    sectionAEvents: vector.events.map((event) => ({
      federallyDeclaredDisaster: event.declared,
      electPriorYear165i: event.elected,
      line10TotalLossCents: event.loss,
    })),
    sectionBEvents: vector.thefts.map((theft) => ({
      profitMotivated: theft.profit,
      line21InsuranceCents: theft.insurance,
      line26SmallerOrBasisCents: theft.basis,
    })),
    sectionBScheduleALine16LossCents: vector.investmentTheft,
    line13TotalPersonalGainsCents: vector.gains,
  };
  const input = { qualifiedDisasterLossCents: vector.singleField };
  const actual = pre2018CasualtyLosses(input, { form4684 }, vector.agi, makeLineMath(vector.mode));
  for (const [key, cents] of Object.entries(expected)) {
    if (actual[key] !== cents) throw new Error(`State casualty loss ${key} ${JSON.stringify(vector)}: got ${actual[key]}, expected ${cents}`);
  }
  checked++;
}

console.log(checked);
