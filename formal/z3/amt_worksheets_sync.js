import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import {
  calculateForm6251Line7Tax,
  calculateForm6251PartThree,
  calculateTentativeForm6251,
  exposeForm6251,
  otherAmtPreferencesCentsFor,
  privateActivityBondInterestCentsFor,
} from "../../src/tax/form-6251.ts";
import { evaluateAmtWithExclusionItems, isoDispositionWarnings } from "../../src/tax/form-8801.ts";

function partThree(c, params, math) {
  const { amt, ltcgBrackets, ordinaryBrackets } = params.federal;
  const brackets = [
    { upToCents: amt.rate28ThresholdCents, rate: 0.26 },
    { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
  ];
  return calculateForm6251PartThree(c.input, brackets, ltcgBrackets, ordinaryBrackets, c.mode, math);
}

function exclusionItems(c, params, math) {
  const extra = c.oilGas === undefined ? [] : [c.oilGas];
  const { tentativeAmt, exclusionTentativeMinimumTaxCents } = evaluateAmtWithExclusionItems(
    c.input,
    { amtPreferences: c.prefs },
    params,
    c.mode,
    math,
    ...extra,
  );
  return { tentative: tentativeAmt?.tentativeMinimumTaxCents ?? null, exclusion: exclusionTentativeMinimumTaxCents };
}

const KINDS = {
  bondInterest: (c) => privateActivityBondInterestCentsFor(c.input),
  preferences: (c, _params, math) =>
    c.oilGas === undefined
      ? otherAmtPreferencesCentsFor({ amtPreferences: c.prefs }, math)
      : otherAmtPreferencesCentsFor({ amtPreferences: c.prefs }, math, c.oilGas),
  partThree,
  line7: (c, params, math) => calculateForm6251Line7Tax(c.input, params.federal, c.mode, math),
  tentative: (c, params, math) => calculateTentativeForm6251(c.input, params, c.mode, math) ?? null,
  exclusionItems,
  attached: (c) => exposeForm6251(c.form, c.regularTax) !== undefined,
  isoDisposition: (c) => isoDispositionWarnings(c.input).length,
};

export function run(c) {
  return KINDS[c.kind](c, taxParamsFor(c.year, c.status), makeLineMath(c.mode));
}
