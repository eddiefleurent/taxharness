import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { computeTaxableRothConversionCents, evaluateOwnerPartFour, evaluateOwnerPartThree } from "../../src/tax/form-5329-ira-excess.ts";
import { applyForm5329IraExcessParts, calculateRetirementWithForm5329 } from "../../src/tax/form-5329.ts";

const PART_ONE_LINES = [
  "line1EarlyDistributionsCents", "line2ExcludedAmountCents", "line2ExceptionCode", "line3SubjectToTaxCents", "line4AdditionalTaxCents",
  "tenPercentBaseCents", "twentyFivePercentBaseCents", "hasActivity", "disasterDeferredIncomeCents", "disasterDeferredIraIncomeCents",
  "disasterDistributionCents", "disasterLines",
];
const PART_NINE_LINES = [
  "rawShortfallCents", "reasonableCauseWaiverCents", "taxableShortfallCents", "appliedRatePercent", "line52aCents", "line52bCents",
  "line53aCents", "line53bCents", "line54aCents", "line54bCents", "line55AdditionalTaxCents", "hasActivity",
];
const FORM_1040_LINES = [
  "primaryTaxableIraDistributionCents", "spouseTaxableIraDistributionCents", "taxableIraAndPensionCents", "earlyDistributionTaxableCents",
  "earlyDistributionPenaltyCents", "earlyDistribution10PctBaseCents", "earlyDistribution25PctBaseCents",
];

const pick = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));

function projectOwner({ partOne, partNine, ...owner }) {
  return { ...owner, partOne: pick(partOne, PART_ONE_LINES), partNine: pick(partNine, PART_NINE_LINES) };
}

function projectForm(form) {
  if (!form) return null;
  const { primary, spouse, ...totals } = form;
  return { ...totals, primary: projectOwner(primary), ...("spouse" in form && { spouse: projectOwner(spouse) }) };
}

function projectWarning({ code, message }) {
  const amounts = code.startsWith("FORM_5329_") ? [] : [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)];
  return { code, cents: amounts.map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`)) };
}

function retirement(c, math) {
  return calculateRetirementWithForm5329(c.forms, c.form8606, math, {
    ...c.options,
    includesSpouseWages: c.joint,
    form5329Input: c.missed,
    yearParams: taxParamsFor(c.year, c.joint ? "mfj" : "single").federal.form5329,
  });
}

const KINDS = {
  traditional: (c, math) => evaluateOwnerPartThree(c.account, c.excess, math),
  roth: (c, math) => evaluateOwnerPartFour(c.account, c.excess, math),
  conversion: (c, math) => ({ cents: computeTaxableRothConversionCents(c.forms, c.form8606, c.spouseForm8606, c.joint, math.line) }),
  retirement: (c, math) => {
    const result = retirement(c, math);
    return { form5329: projectForm(result.form5329), ...pick(result, FORM_1040_LINES), warnings: result.warnings.map(projectWarning) };
  },
  settlement: (c, math) => {
    const { form5329, warnings } = applyForm5329IraExcessParts(retirement(c, math).form5329, {
      iraDeduction: c.ira,
      iraWarnings: c.iraWarnings,
      form5329Input: c.excess,
      includesSpouseWages: c.joint,
      math,
    });
    return { form5329: projectForm(form5329), warnings: warnings.map(projectWarning) };
  },
};

export function run(c) {
  return KINDS[c.kind](c, makeLineMath(c.mode));
}
