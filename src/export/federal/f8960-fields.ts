import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { calculateNetInvestmentIncomeTax, makeLineMath } from "../../tax/index.js";
import { expandExportScheduleK1s } from "../parse-export-input.js";
import { divergence, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_8960_FIELDS = {
  line1TaxableInterest: p1(3),
  line2OrdinaryDividends: p1(4),
  line3Annuities: p1(5),
  line4aRentalIncome: p1(6),
  line4bRentalAdjustment: p1(7),
  line4cRentalIncome: p1(8),
  line5aPropertyGain: p1(9),
  line5bAdjustment: p1(10),
  line5dPropertyGain: p1(12),
  line7OtherModifications: p1(14),
  line8InvestmentIncome: p1(15),
  line9aInvestmentInterest: p1(16),
  line9bStateLocalForeignTax: p1(17),
  line9cMiscInvestmentExpenses: p1(18),
  line9dDeductionsSubtotal: p1(19),
  line10AdditionalModifications: p1(20),
  line11Deductions: p1(21),
  line12NetInvestmentIncome: p1(22),
  line13Magi: p1(23),
  line14Threshold: p1(24),
  line15Excess: p1(25),
  line16Base: p1(26),
  line17Tax: p1(27),
} as const;

export function form8960Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.niitMagiCents > returnParams(input).federal.niitThresholdCents;
}

export function mapForm8960Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  const F = FORM_8960_FIELDS;
  const params = returnParams(input);
  const capitalCents = federal.scheduleD.allowableCapitalGainLossCents;
  const itemized = federal.deductionUsed === "itemized";
  const rawInvestmentInterestCents = itemized ? (federal.scheduleA?.investmentInterestCents ?? 0) : 0;
  const rawNiitAllocableStateTaxCents = itemized ? (federal.scheduleA?.niitAllocableStateTaxCents ?? 0) : 0;
  const itemizedAfterSection68Cents = itemized ? (federal.scheduleA?.itemizedDeductionsCents ?? 0) : 0;
  const baseInput = expandExportScheduleK1s(input);
  const expandedInput = federal.form2555
    ? {
        ...baseInput,
        form2555: {
          foreignEarnedIncomeExclusionCents: federal.form2555.foreignEarnedIncomeExclusionCents,
          foreignHousingExclusionCents: federal.form2555.housingExclusionCents,
          foreignHousingDeductionCents: federal.form2555.housingDeductionCents,
          disallowedDeductionsCents: federal.form2555.deductionsAllocableCents,
        },
      }
    : baseInput;
  const niit = calculateNetInvestmentIncomeTax(expandedInput, params, makeLineMath(mode), {
    ...federal,
    investmentInterestCents: rawInvestmentInterestCents,
    niitAllocableStateTaxCents: rawNiitAllocableStateTaxCents,
    itemizedAfterSection68Cents,
    allowableCapitalGainLossCents: capitalCents,
  });
  const investmentInterestCents = niit.investmentInterestCents;
  const niitAllocableStateTaxCents = niit.niitAllocableStateTaxCents;

  out.nonZero(F.line1TaxableInterest, federal.taxableInterestCents);
  out.nonZero(F.line2OrdinaryDividends, federal.ordinaryDividendsCents);
  out.nonZero(F.line3Annuities, niit.annuityIncomeCents);
  if (federal.scheduleEOrdinaryIncomeCents !== 0 || niit.scheduleEAdjustmentCents !== 0) {
    out.amount(F.line4aRentalIncome, federal.scheduleEOrdinaryIncomeCents);
    out.nonZero(F.line4bRentalAdjustment, niit.scheduleEAdjustmentCents);
    out.amount(F.line4cRentalIncome, niit.includedScheduleECents);
  }
  if (niit.propertyGainCents !== 0 || niit.propertyGainAdjustmentCents !== 0) {
    out.amount(F.line5aPropertyGain, niit.propertyGainCents);
    out.nonZero(F.line5bAdjustment, niit.propertyGainAdjustmentCents);
    out.amount(F.line5dPropertyGain, niit.includedPropertyGainCents);
  }
  out.nonZero(F.line7OtherModifications, niit.otherInvestmentIncomeCents);
  out.amount(F.line8InvestmentIncome, niit.investmentIncomeCents);
  out.nonZero(F.line9aInvestmentInterest, investmentInterestCents);
  out.nonZero(F.line9bStateLocalForeignTax, niitAllocableStateTaxCents);
  const line9dCents = sumSafeCents([investmentInterestCents, niitAllocableStateTaxCents, 0]);
  const line10Cents = makeLineMath(mode).line(input.niitAdditionalModificationsCents);
  out.amount(F.line9dDeductionsSubtotal, line9dCents);
  out.nonZero(F.line10AdditionalModifications, line10Cents);
  out.amount(F.line11Deductions, sumSafeCents([line9dCents, line10Cents]));
  out.amount(F.line12NetInvestmentIncome, niit.netInvestmentIncomeCents);
  out.amount(F.line13Magi, niit.magiCents);
  out.amount(F.line14Threshold, niit.thresholdCents);
  out.amount(F.line15Excess, niit.excessMagiCents);
  out.amount(F.line16Base, niit.baseCents);
  out.amount(F.line17Tax, niit.niitCents);
  if (niit.niitCents !== federal.niitCents || niit.magiCents !== federal.niitMagiCents) {
    out.diverge(
      divergence("FORM_8960_MISMATCH", "Form 8960", "line 13 or line 17 does not equal the engine NIIT MAGI or Schedule 2, line 12."),
    );
  }
  return out.done();
}
