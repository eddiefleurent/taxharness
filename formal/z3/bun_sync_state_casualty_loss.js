import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { personalLossesAboveEventFloor, pre2018CasualtyLosses, withScheduleAForLosses } from "../../src/tax/states/casualty-loss.ts";

export function evalStateCasualtyLossRow(vector) {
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
  const federal = vector.missingForm ? {} : { form4684 };
  const math = makeLineMath(vector.mode);
  const losses = pre2018CasualtyLosses(input, federal, vector.agi, math);
  return {
    ...losses,
    ...personalLossesAboveEventFloor(input, federal, math),
    schedule: Boolean(withScheduleAForLosses(input, losses.totalCents).scheduleA),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateCasualtyLossRow(vector))));
}
