import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_8815_FIELDS = {
  line2QualifiedExpenses: p1("f1_12[0]"),
  line3NontaxableBenefits: p1("f1_13[0]"),
  line4NetQualifiedExpenses: p1("f1_14[0]"),
  line5TotalProceeds: p1("f1_15[0]"),
  line6InterestRedeemed: p1("f1_16[0]"),
  line7RatioWhole: p1("f1_17[0]"),
  line7RatioDecimal: p1("f1_18[0]"),
  line8TentativeExclusion: p1("f1_19[0]"),
  line9Magi: p1("f1_20[0]"),
  line10PhaseoutStart: p1("f1_21[0]"),
  line11ExcessMagi: p1("f1_22[0]"),
  line12RatioWhole: p1("f1_23[0]"),
  line12RatioDecimal: p1("f1_24[0]"),
  line13PhaseoutReduction: p1("f1_25[0]"),
  line14ExcludableInterest: p1("f1_26[0]"),
} as const;

const FORM_8815_FIELDS_2026 = {
  line2QualifiedExpenses: p1("f1_9[0]"),
  line3NontaxableBenefits: p1("f1_10[0]"),
  line4NetQualifiedExpenses: p1("f1_11[0]"),
  line5TotalProceeds: p1("f1_12[0]"),
  line6InterestRedeemed: p1("f1_13[0]"),
  line7RatioWhole: p1("f1_14[0]"),
  line7RatioDecimal: p1("f1_15[0]"),
  line8TentativeExclusion: p1("f1_16[0]"),
  line9Magi: p1("f1_17[0]"),
  line10PhaseoutStart: p1("f1_18[0]"),
  line11ExcessMagi: p1("f1_19[0]"),
  line12RatioWhole: p1("f1_20[0]"),
  line12RatioDecimal: p1("f1_21[0]"),
  line13PhaseoutReduction: p1("f1_22[0]"),
  line14ExcludableInterest: p1("f1_23[0]"),
} as const;

export function form8815FieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? FORM_8815_FIELDS_2026 : FORM_8815_FIELDS;
}

export function form8815Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (result.federal.form8815?.appliedExclusionCents ?? 0) > 0;
}

function ratioParts(numeratorCents: number, denominatorCents: number): { whole: string; decimal: string } {
  if (denominatorCents <= 0 || numeratorCents >= denominatorCents) return { whole: "1", decimal: "000" };
  if (numeratorCents <= 0) return { whole: "0", decimal: "000" };
  const scaled = (BigInt(numeratorCents) * 1000n * 2n + BigInt(denominatorCents)) / (BigInt(denominatorCents) * 2n);
  if (scaled >= 1000n) return { whole: "1", decimal: "000" };
  return { whole: "0", decimal: scaled.toString().padStart(3, "0") };
}

export function mapForm8815Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form8815;
  if (!form || !form8815Triggered(_input, result)) return out.done();

  const F = federal.taxYear >= 2026 ? FORM_8815_FIELDS_2026 : FORM_8815_FIELDS;
  const excessMagiCents = Math.max(0, sumSafeCents([form.magiCents, -form.phaseoutStartCents]));
  const phaseoutRangeCents = sumSafeCents([form.phaseoutEndCents, -form.phaseoutStartCents]);

  out.amount(F.line2QualifiedExpenses, form.qualifiedHigherEducationExpensesCents);
  out.nonZero(F.line3NontaxableBenefits, form.nontaxableEducationalBenefitsCents);
  out.amount(F.line4NetQualifiedExpenses, form.netQualifiedExpensesCents);
  out.amount(F.line5TotalProceeds, form.totalProceedsCents);
  out.amount(F.line6InterestRedeemed, form.interestRedeemedCents);
  const line7 = ratioParts(form.netQualifiedExpensesCents, form.totalProceedsCents);
  out.note(F.line7RatioWhole, line7.whole);
  out.note(F.line7RatioDecimal, line7.decimal);
  out.amount(F.line8TentativeExclusion, form.tentativeExclusionCents);
  out.amount(F.line9Magi, form.magiCents);
  out.amount(F.line10PhaseoutStart, form.phaseoutStartCents);
  out.nonZero(F.line11ExcessMagi, excessMagiCents);
  if (excessMagiCents > 0) {
    const line12 = ratioParts(excessMagiCents, phaseoutRangeCents);
    out.note(F.line12RatioWhole, line12.whole);
    out.note(F.line12RatioDecimal, line12.decimal);
  }
  out.amount(F.line13PhaseoutReduction, form.phaseoutReductionCents);
  out.amount(F.line14ExcludableInterest, form.excludableInterestCents);

  if (form.excludableInterestCents !== form.appliedExclusionCents) {
    out.diverge(
      divergence(
        "FORM_8815_EXCLUSION_CAPPED",
        "Form 8815",
        "the excludable interest on line 14 exceeds the taxable interest reported on Schedule B and was capped on the return.",
      ),
    );
  } else if (sumSafeCents([form.tentativeExclusionCents, -form.phaseoutReductionCents]) !== form.excludableInterestCents) {
    out.diverge(
      divergence("FORM_8815_MISMATCH", "Form 8815", "line 14 does not match the savings bond interest exclusion on Schedule B, line 3."),
    );
  }
  return out.done();
}
