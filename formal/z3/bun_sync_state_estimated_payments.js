import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  appliesPriorYearAndExtensionPayments,
  combinedExtraStatePaymentsCents,
  enteredStateEstimatedPaymentEntries,
  enteredStateEstimatedPayments,
  stateApportionedEstimatedLabel,
  stateEstimatedPaymentLine,
  stateEstimatedPaymentsForState,
  stateScopeWarnings,
  unusedStateEstimatedPaymentWarnings,
} from "../../src/tax/states/estimated-payments.ts";

function paymentMap(map) {
  return map && Object.fromEntries(Object.entries(map).map(([state, cents]) => [state, cents ?? undefined]));
}

export function evalStateEstimatedPaymentsRow(vector) {
  const { code } = vector;
  const input = {
    state: vector.state,
    partYearStates: vector.parts?.map((state) => ({ state })),
    stateEstimatedPaymentsCents: vector.estimated,
    statePriorYearAppliedCents: paymentMap(vector.prior),
    stateExtensionPaymentsCents: paymentMap(vector.extension),
    stateUseTaxCents: paymentMap(vector.use),
    ncEstimatedPaymentsCents: vector.legacy,
    filingStatus: vector.filing,
    qualifyingSurvivingSpouse: vector.qss,
    w2s: (vector.wages ?? []).map(([state, owner]) => ({ state, owner })),
    k1s: vector.k1 ? [{ owner: vector.k1 }] : undefined,
    ptetNotElectedConfirmed: vector.ptetConfirmed,
  };
  const rounded = stateEstimatedPaymentsForState(input, code, makeLineMath(vector.mode));
  return {
    entries: enteredStateEstimatedPaymentEntries(input, code),
    combined: combinedExtraStatePaymentsCents(input, code),
    entered: enteredStateEstimatedPayments(input, code),
    rounded,
    applies: appliesPriorYearAndExtensionPayments(input, code),
    line: stateEstimatedPaymentLine(code, rounded, vector.name),
    apportioned: stateApportionedEstimatedLabel(code),
    estimatedWarnings: unusedStateEstimatedPaymentWarnings(input),
    warnings: stateScopeWarnings(input),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateEstimatedPaymentsRow(vector))));
}
