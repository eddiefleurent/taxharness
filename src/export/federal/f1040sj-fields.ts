import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const SCHEDULE_J_FIELDS = {
  line1TaxableIncome: p1("f1_3[0]"),
  line2aElectedFarmIncome: p1("f1_4[0]"),
  line2bElectedCapitalGain: p1("f1_5[0]"),
  line2cElectedUnrecapturedSection1250Gain: p1("f1_6[0]"),
  line3AdjustedTaxableIncome: p1("f1_7[0]"),
  line4CurrentYearTax: p1("f1_8[0]"),
  line5BaseYear1TaxableIncome: p1("f1_9[0]"),
  line6OneThirdElected: p1("f1_10[0]"),
  line7BaseYear1Combined: p1("f1_11[0]"),
  line8BaseYear1Tax: p1("f1_12[0]"),
  line9BaseYear2TaxableIncome: p1("f1_13[0]"),
  line10OneThirdElected: p1("f1_14[0]"),
  line11BaseYear2Combined: p1("f1_15[0]"),
  line12BaseYear2Tax: p1("f1_16[0]"),
  line13BaseYear3TaxableIncome: p1("f1_17[0]"),
  line14OneThirdElected: p1("f1_18[0]"),
  line15BaseYear3Combined: p1("f1_19[0]"),
  line16BaseYear3Tax: p1("f1_20[0]"),
  line17TotalTaxBeforePrior: p1("f1_21[0]"),
  line18AmountFromLine17: p2("f2_1[0]"),
  line19BaseYear1PriorTax: p2("f2_2[0]"),
  line20BaseYear2PriorTax: p2("f2_3[0]"),
  line21BaseYear3PriorTax: p2("f2_4[0]"),
  line22TotalPriorTax: p2("f2_5[0]"),
  line23ScheduleJTax: p2("f2_6[0]"),
} as const;

export function scheduleJTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.scheduleJ?.applied === true;
}

export function mapScheduleJFields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const j = federal.scheduleJ;
  if (!j?.applied) return out.done();

  const F = SCHEDULE_J_FIELDS;
  const [b1, b2, b3] = j.baseYears;
  out.amount(F.line1TaxableIncome, j.line1TaxableIncomeCents);
  out.amount(F.line2aElectedFarmIncome, j.line2aElectedFarmIncomeCents);
  if (j.line2bElectedCapitalGainCents > 0) out.amount(F.line2bElectedCapitalGain, j.line2bElectedCapitalGainCents);
  if (j.line2cElectedUnrecapturedSection1250GainCents > 0) {
    out.amount(F.line2cElectedUnrecapturedSection1250Gain, j.line2cElectedUnrecapturedSection1250GainCents);
  }
  out.amount(F.line3AdjustedTaxableIncome, j.line3AdjustedTaxableIncomeCents);
  out.amount(F.line4CurrentYearTax, j.line4CurrentYearTaxCents);

  out.amount(F.line5BaseYear1TaxableIncome, b1.baseTaxableIncomeCents);
  out.amount(F.line6OneThirdElected, b1.oneThirdElectedCents);
  out.amount(F.line7BaseYear1Combined, Math.max(0, b1.combinedTaxableIncomeCents));
  out.amount(F.line8BaseYear1Tax, b1.recomputedTaxCents);

  out.amount(F.line9BaseYear2TaxableIncome, b2.baseTaxableIncomeCents);
  out.amount(F.line10OneThirdElected, b2.oneThirdElectedCents);
  out.amount(F.line11BaseYear2Combined, b2.combinedTaxableIncomeCents);
  out.amount(F.line12BaseYear2Tax, b2.recomputedTaxCents);

  out.amount(F.line13BaseYear3TaxableIncome, b3.baseTaxableIncomeCents);
  out.amount(F.line14OneThirdElected, b3.oneThirdElectedCents);
  out.amount(F.line15BaseYear3Combined, b3.combinedTaxableIncomeCents);
  out.amount(F.line16BaseYear3Tax, b3.recomputedTaxCents);

  out.amount(F.line17TotalTaxBeforePrior, j.line17TotalTaxCents);
  out.amount(F.line18AmountFromLine17, j.line17TotalTaxCents);
  out.amount(F.line19BaseYear1PriorTax, b1.priorYearTaxCents);
  out.amount(F.line20BaseYear2PriorTax, b2.priorYearTaxCents);
  out.amount(F.line21BaseYear3PriorTax, b3.priorYearTaxCents);
  out.amount(F.line22TotalPriorTax, j.line22PriorBaseTaxesCents);
  out.amount(F.line23ScheduleJTax, j.line23ScheduleJTaxCents);
  return out.done();
}
