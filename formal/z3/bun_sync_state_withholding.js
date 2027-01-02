import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  enumerateStateWithholding,
  form1099StateWithholdingCents,
  w2LocalWithholdingForState,
  w2StateAmounts,
} from "../../src/tax/states/state-withholding.ts";

const FORMS = [
  ["w2", "w2s", "box17StateWithheldCents"],
  ["1099r", "form1099Rs", "stateWithheldCents"],
  ["1099nec", "form1099Necs", "stateWithheldCents"],
  ["1099misc", "form1099Miscs", "stateWithheldCents"],
  ["1099int", "form1099Ints", "box17StateWithholdingCents"],
  ["1099div", "form1099Divs", "box16StateWithholdingCents"],
  ["1099g", "form1099Gs", "box11StateWithholdingCents"],
  ["1099k", "form1099Ks", "box8StateWithholdingCents"],
  ["w2g", "formW2Gs", "box15StateWithholdingCents"],
  ["1099b", "capitalLots", "box16StateWithholdingCents"],
];

const withholdingRows = (rows) => rows?.map(([state, withheldCents]) => ({ state, withheldCents }));

export function evalStateWithholdingRow(vector) {
  const { code, owner } = vector;
  const input = {
    filingStatus: vector.filing,
    qualifyingSurvivingSpouse: vector.qss,
    scheduleCOwner: vector.scheduleOwner,
    ...Object.fromEntries(FORMS.map(([kind, container, box]) => [
      container,
      (vector.forms[kind] ?? []).map((form) => ({
        state: form.state,
        owner: form.owner,
        [box]: form.cents,
        additionalStates: withholdingRows(form.extra),
        localWithholdingRows: withholdingRows(form.local),
        box19LocalWithheldCents: form.legacy,
        subjectToSeTax: form.scheduleC,
        source: form.crypto ? "crypto" : "brokerage",
      })),
    ])),
  };
  return {
    rows: enumerateStateWithholding(input, code, owner ?? undefined),
    wages: w2StateAmounts(input, code, owner ?? undefined),
    other: form1099StateWithholdingCents(input, code, owner ?? undefined),
    local: w2LocalWithholdingForState(input, code, makeLineMath(vector.mode)),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateWithholdingRow(vector))));
}
