import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  decliningExemptionCents,
  jointSpouseAgiPortionsCents,
  percentCreditCents,
  phaseOutAmountCents,
  stateAgiCents,
  steppedCents,
  treasuryInterestCents,
} from "../../src/tax/states/northeast-helpers.ts";

export function evalStateNortheastHelpersRow(vector) {
  const math = makeLineMath(vector.mode);
  const { tax, agi, ceilings } = vector.credit;
  const input = {
    filingStatus: vector.filing,
    qualifyingSurvivingSpouse: vector.surviving,
    w2s: vector.w2s.map(([owner, box1WagesCents]) => ({ owner, box1WagesCents })),
  };
  const federal = {
    ...vector.federal,
    agiCents: vector.agi,
    usTreasuryInterestCents: vector.treasury[0],
    usTreasuryDividendCents: vector.treasury[1],
  };
  let phase;
  try {
    phase = phaseOutAmountCents(...vector.phase, math);
  } catch (error) {
    phase = error.name;
  }
  return {
    portions: jointSpouseAgiPortionsCents(input, federal, vector.total, vector.subtract),
    treasury: treasuryInterestCents(federal, math),
    agi: stateAgiCents(federal, math),
    stepped: steppedCents(...vector.stepped),
    declining: decliningExemptionCents(...vector.declining),
    credit: percentCreditCents(tax, agi, ceilings.map(({ upToDollars, rate }) => [upToDollars, rate]), math),
    phase,
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateNortheastHelpersRow(vector))));
}
