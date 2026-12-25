import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { Form8606Result } from "../../tax/index.js";
import { divergence, minus, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: string) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const p2 = (n: string) => `topmostSubform[0].Page2[0].f2_${n}[0]`;

export const FORM_8606_FIELDS = {
  line1Contributions: p1("09"),
  line2PriorBasis: p1("10"),
  line3TotalBasis: p1("11"),
  line5Basis: p1("13"),
  line6YearEndValue: p1("14"),
  line7Distributions: p1("15"),
  line8Conversions: p1("16"),
  line9Total: p1("17"),
  line10Whole: p1("18"),
  line10Decimal: p1("19"),
  line11NontaxableConversion: p1("20"),
  line12NontaxableDistribution: p1("21"),
  line13Nontaxable: p1("22"),
  line14RemainingBasis: p1("23"),
  line15aTaxableDistribution: p2("01"),
  line15cTaxableDistribution: p2("03"),
  line16Conversion: p2("04"),
  line17ConversionBasis: p2("05"),
  line18TaxableConversion: p2("06"),
} as const;

const FORM_8606_FIELDS_2026 = {
  line1Contributions: p1("11"),
  line2PriorBasis: p1("12"),
  line3TotalBasis: p1("13"),
  line5Basis: p1("15"),
  line6YearEndValue: p1("16"),
  line7Distributions: p1("17"),
  line8Conversions: p1("18"),
  line9Total: p1("19"),
  line10Whole: p1("20"),
  line10Decimal: p1("21"),
  line11NontaxableConversion: p1("22"),
  line12NontaxableDistribution: p1("23"),
  line13Nontaxable: p1("24"),
  line14RemainingBasis: p1("25"),
  line15aTaxableDistribution: p2("1"),
  line15cTaxableDistribution: p2("3"),
  line16Conversion: p2("4"),
  line17ConversionBasis: p2("5"),
  line18TaxableConversion: p2("6"),
} as const;

export function form8606FieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? FORM_8606_FIELDS_2026 : FORM_8606_FIELDS;
}

const RATIO_DIGITS = 5;

export function form8606Ratio(basisCents: number, totalCents: number): { whole: string; decimal: string } {
  if (totalCents <= 0 || basisCents >= totalCents) return { whole: "1", decimal: "0".repeat(RATIO_DIGITS) };
  const scale = 10n ** BigInt(RATIO_DIGITS);
  const scaled = (BigInt(Math.max(0, basisCents)) * scale * 2n + BigInt(totalCents)) / (BigInt(totalCents) * 2n);
  if (scaled >= scale) return { whole: "1", decimal: "0".repeat(RATIO_DIGITS) };
  return { whole: "0", decimal: scaled.toString().padStart(RATIO_DIGITS, "0") };
}

function isForm8606Triggered(form: Form8606Result | undefined): boolean {
  return !!form && (form.nondeductibleBasisCents > 0 || form.rothConversionCents > 0 || form.traditionalIraDistributionsCents > 0);
}

export function form8606Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return isForm8606Triggered(result.federal.form8606);
}

export function spouseForm8606Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return returnParams(input).includesSpouseWages && isForm8606Triggered(result.federal.spouseForm8606);
}

function mapSingleForm8606Fields(
  form: Form8606Result | undefined,
  roundingMode: RoundingMode,
  label: string,
  taxYear: number,
): SupportingFormFields {
  const out = supportingFieldWriter(roundingMode);
  const F = taxYear >= 2026 ? FORM_8606_FIELDS_2026 : FORM_8606_FIELDS;
  if (!form) return out.done();
  out.amount(F.line1Contributions, form.nondeductibleBasisCents);
  out.amount(F.line2PriorBasis, form.priorBasisCents);
  out.amount(F.line3TotalBasis, form.totalBasisCents);
  const hasOutflows = form.traditionalIraDistributionsCents > 0 || form.rothConversionCents > 0;
  if (!hasOutflows) {
    out.amount(F.line14RemainingBasis, form.totalBasisCents);
    return out.done();
  }
  const nontaxableCents = sumSafeCents([form.nontaxableConversionCents, form.nontaxableDistributionCents]);
  const ratio = form8606Ratio(form.totalBasisCents, form.totalIraValueCents);
  out.amount(F.line5Basis, form.totalBasisCents);
  out.amount(F.line6YearEndValue, form.yearEndTraditionalIraValueCents);
  out.amount(F.line7Distributions, form.traditionalIraDistributionsCents);
  out.amount(F.line8Conversions, form.rothConversionCents);
  out.amount(F.line9Total, form.totalIraValueCents);
  out.note(F.line10Whole, ratio.whole);
  out.note(F.line10Decimal, ratio.decimal);
  out.amount(F.line11NontaxableConversion, form.nontaxableConversionCents);
  out.amount(F.line12NontaxableDistribution, form.nontaxableDistributionCents);
  out.amount(F.line13Nontaxable, nontaxableCents);
  out.amount(F.line14RemainingBasis, form.remainingBasisCarryforwardCents);
  if (form.traditionalIraDistributionsCents > 0) {
    out.amount(F.line15aTaxableDistribution, form.taxableTraditionalIraDistributionsCents);
    out.amount(F.line15cTaxableDistribution, form.taxableTraditionalIraDistributionsCents);
  }
  if (form.rothConversionCents > 0) {
    out.amount(F.line16Conversion, form.rothConversionCents);
    out.amount(F.line17ConversionBasis, form.nontaxableConversionCents);
    out.amount(F.line18TaxableConversion, form.taxableConversionCents);
  }
  const consistent =
    minus(form.totalBasisCents, nontaxableCents) === form.remainingBasisCarryforwardCents &&
    minus(form.traditionalIraDistributionsCents, form.nontaxableDistributionCents) === form.taxableTraditionalIraDistributionsCents &&
    minus(form.rothConversionCents, form.nontaxableConversionCents) === form.taxableConversionCents;
  if (!consistent) {
    out.diverge(divergence("FORM_8606_MISMATCH", label, "its basis lines do not reconcile."));
  }
  return out.done();
}

export function mapForm8606Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSingleForm8606Fields(result.federal.form8606, result.federal.roundingMode, "Form 8606", result.federal.taxYear);
}

export function mapSpouseForm8606Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSingleForm8606Fields(result.federal.spouseForm8606, result.federal.roundingMode, "Form 8606 (Spouse)", result.federal.taxYear);
}
