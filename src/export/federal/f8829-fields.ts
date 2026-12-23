import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const t9 = (line: number, field: number) => p1(`Table_Lines9-12[0].Line${line}[0].f1_${field}[0]`);
const t16 = (line: number, field: number) => p1(`Table_Lines16-23[0].Line${line}[0].f1_${field}[0]`);

export const FORM_8829_FIELDS = {
  name: p1("f1_01[0]"),
  ssn: p1("f1_02[0]"),
  line1BusinessArea: p1("f1_03[0]"),
  line2TotalArea: p1("f1_04[0]"),
  line3AreaPercent: p1("f1_05[0]"),
  line4DaycareHours: p1("f1_06[0]"),
  line5TotalHours: p1("f1_07[0]"),
  line6DaycareDecimal: p1("f1_08[0]"),
  line7BusinessPercent: p1("f1_09[0]"),
  line8TentativeProfit: p1("Line8_ReadOrder[0].f1_10[0]"),
  line9aDirectCasualty: t9(9, 11),
  line9bIndirectCasualty: t9(9, 12),
  line10aDirectMortgage: t9(10, 13),
  line10bIndirectMortgage: t9(10, 14),
  line11aDirectTaxes: t9(11, 15),
  line11bIndirectTaxes: t9(11, 16),
  line12aDirectSubtotal: t9(12, 17),
  line12bIndirectSubtotal: t9(12, 18),
  line13IndirectBusiness: p1("f1_19[0]"),
  line14Subtotal: p1("f1_20[0]"),
  line15LimitAfterTier1: p1("f1_21[0]"),
  line16aDirectExcessMortgage: t16(16, 22),
  line16bIndirectExcessMortgage: t16(16, 23),
  line17aDirectExcessTaxes: t16(17, 24),
  line17bIndirectExcessTaxes: t16(17, 25),
  line18aDirectInsurance: t16(18, 26),
  line18bIndirectInsurance: t16(18, 27),
  line19aDirectRent: t16(19, 28),
  line19bIndirectRent: t16(19, 29),
  line20aDirectRepairs: t16(20, 30),
  line20bIndirectRepairs: t16(20, 31),
  line21aDirectUtilities: t16(21, 32),
  line21bIndirectUtilities: t16(21, 33),
  line22aDirectOther: t16(22, 34),
  line22bIndirectOther: t16(22, 35),
  line23aDirectOperatingSubtotal: t16(23, 36),
  line23bIndirectOperatingSubtotal: t16(23, 37),
  line24IndirectOperatingBusiness: p1("f1_38[0]"),
  line25PriorOperatingCarryover: p1("f1_39[0]"),
  line26TotalOperating: p1("f1_40[0]"),
  line27AllowableOperating: p1("f1_41[0]"),
  line28LimitForDepreciation: p1("f1_42[0]"),
  line29ExcessCasualty: p1("f1_43[0]"),
  line30Depreciation: p1("f1_44[0]"),
  line31PriorDepreciationCarryover: p1("f1_45[0]"),
  line32TotalDepreciationTier: p1("f1_46[0]"),
  line33AllowableDepreciationTier: p1("f1_47[0]"),
  line34TotalBeforeCasualtyReduction: p1("f1_48[0]"),
  line35CasualtyLossPortion: p1("f1_49[0]"),
  line36AllowableDeduction: p1("f1_50[0]"),
  line37HomeBasisOrFmv: p1("f1_51[0]"),
  line38LandValue: p1("f1_52[0]"),
  line39BuildingBasis: p1("f1_53[0]"),
  line40BusinessBuildingBasis: p1("f1_54[0]"),
  line41DepreciationPercent: p1("f1_55[0]"),
  line42DepreciationAllowable: p1("f1_56[0]"),
  line43OperatingCarryoverOut: p1("f1_57[0]"),
  line44DepreciationCarryoverOut: p1("f1_58[0]"),
} as const;

export function form8829Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.individualBreaks?.form8829;
  if (form?.method !== "regular") return false;
  return form.deductionCents > 0 || (form.totalCarryoverOutCents ?? 0) > 0;
}

function formatPercent(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "");
}

export function mapForm8829Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.individualBreaks?.form8829;
  if (form?.method !== "regular" || !form.regular || !form8829Triggered(_input, result)) {
    return out.done();
  }

  const F = FORM_8829_FIELDS;
  const r = form.regular;
  const pct = formatPercent(r.businessPercentDisplay);

  if (form.squareFeet > 0) out.note(F.line1BusinessArea, String(form.squareFeet));
  if (r.totalHomeSquareFeet > 0) out.note(F.line2TotalArea, String(r.totalHomeSquareFeet));
  if (r.businessPercentDisplay > 0) {
    out.note(F.line3AreaPercent, pct);
    out.note(F.line7BusinessPercent, pct);
  }

  out.amount(F.line8TentativeProfit, r.line8TentativeProfitCents);
  out.nonZero(F.line9aDirectCasualty, r.line9DirectCasualtyCents);
  out.nonZero(F.line9bIndirectCasualty, r.line9IndirectCasualtyCents);
  out.nonZero(F.line10aDirectMortgage, r.line10DirectMortgageCents);
  out.nonZero(F.line10bIndirectMortgage, r.line10IndirectMortgageCents);
  out.nonZero(F.line11aDirectTaxes, r.line11DirectTaxesCents);
  out.nonZero(F.line11bIndirectTaxes, r.line11IndirectTaxesCents);
  out.nonZero(F.line12aDirectSubtotal, r.line12DirectSubtotalCents);
  out.nonZero(F.line12bIndirectSubtotal, r.line12IndirectSubtotalCents);
  out.nonZero(F.line13IndirectBusiness, r.line13IndirectBusinessCents);
  out.amount(F.line14Subtotal, r.line14SubtotalCents);
  out.amount(F.line15LimitAfterTier1, r.line15LimitAfterTier1Cents);

  out.nonZero(F.line16aDirectExcessMortgage, r.line16DirectExcessMortgageCents);
  out.nonZero(F.line16bIndirectExcessMortgage, r.line16IndirectExcessMortgageCents);
  out.nonZero(F.line17aDirectExcessTaxes, r.line17DirectExcessTaxesCents);
  out.nonZero(F.line17bIndirectExcessTaxes, r.line17IndirectExcessTaxesCents);
  out.nonZero(F.line18aDirectInsurance, r.line18DirectInsuranceCents);
  out.nonZero(F.line18bIndirectInsurance, r.line18IndirectInsuranceCents);
  out.nonZero(F.line19aDirectRent, r.line19DirectRentCents);
  out.nonZero(F.line19bIndirectRent, r.line19IndirectRentCents);
  out.nonZero(F.line20aDirectRepairs, r.line20DirectRepairsCents);
  out.nonZero(F.line20bIndirectRepairs, r.line20IndirectRepairsCents);
  out.nonZero(F.line21aDirectUtilities, r.line21DirectUtilitiesCents);
  out.nonZero(F.line21bIndirectUtilities, r.line21IndirectUtilitiesCents);
  out.nonZero(F.line22aDirectOther, r.line22DirectOtherCents);
  out.nonZero(F.line22bIndirectOther, r.line22IndirectOtherCents);
  out.nonZero(F.line23aDirectOperatingSubtotal, r.line23DirectOperatingSubtotalCents);
  out.nonZero(F.line23bIndirectOperatingSubtotal, r.line23IndirectOperatingSubtotalCents);
  out.nonZero(F.line24IndirectOperatingBusiness, r.line24IndirectOperatingBusinessCents);
  out.nonZero(F.line25PriorOperatingCarryover, r.line25PriorOperatingCarryoverCents);
  out.amount(F.line26TotalOperating, r.line26TotalOperatingCents);
  out.amount(F.line27AllowableOperating, r.line27AllowableOperatingCents);
  out.amount(F.line28LimitForDepreciation, r.line28LimitForDepreciationCents);

  out.nonZero(F.line29ExcessCasualty, r.line29ExcessCasualtyCents);
  out.nonZero(F.line30Depreciation, r.line30DepreciationCents);
  out.nonZero(F.line31PriorDepreciationCarryover, r.line31PriorDepreciationCarryoverCents);
  out.nonZero(F.line32TotalDepreciationTier, r.line32TotalDepreciationTierCents);
  out.nonZero(F.line33AllowableDepreciationTier, r.line33AllowableDepreciationTierCents);
  out.amount(F.line34TotalBeforeCasualtyReduction, r.line34TotalBeforeCasualtyReductionCents);
  out.nonZero(F.line35CasualtyLossPortion, r.line35CasualtyLossPortionCents);
  out.amount(F.line36AllowableDeduction, r.line36AllowableDeductionCents);

  if (r.line37HomeBasisOrFmvCents > 0 || r.line42DepreciationAllowableCents > 0) {
    out.nonZero(F.line37HomeBasisOrFmv, r.line37HomeBasisOrFmvCents);
    out.nonZero(F.line38LandValue, r.line38LandValueCents);
    out.nonZero(F.line39BuildingBasis, r.line39BuildingBasisCents);
    out.nonZero(F.line40BusinessBuildingBasis, r.line40BusinessBuildingBasisCents);
    if (r.line41DepreciationPercent > 0) out.note(F.line41DepreciationPercent, formatPercent(r.line41DepreciationPercent));
    out.nonZero(F.line42DepreciationAllowable, r.line42DepreciationAllowableCents);
  }

  out.nonZero(F.line43OperatingCarryoverOut, r.line43OperatingCarryoverOutCents);
  out.nonZero(F.line44DepreciationCarryoverOut, r.line44DepreciationCarryoverOutCents);

  const expectedLine36 = sumSafeCents([r.line34TotalBeforeCasualtyReductionCents, -r.line35CasualtyLossPortionCents]);
  if (expectedLine36 !== form.deductionCents) {
    out.diverge(divergence("FORM_8829_MISMATCH", "Form 8829", "line 36 does not match the home office deduction on Schedule C, line 30."));
  }
  return out.done();
}
