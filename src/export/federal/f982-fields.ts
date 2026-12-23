import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_982_FIELDS = {
  line1aTitle11: p1("c1_1[0]"),
  line1bInsolvency: p1("c1_2[0]"),
  line1cQualifiedFarm: p1("c1_3[0]"),
  line1dQualifiedRealProperty: p1("c1_4[0]"),
  line1eQualifiedPrincipalResidence: p1("c1_5[0]"),
  line2TotalExcluded: p1("f1_3[0]"),
  line4QualifiedRealPropertyBasisReduction: p1("f1_4[0]"),
  line5BasisReductionElection: p1("f1_5[0]"),
  line6NolReduction: p1("f1_6[0]"),
  line7GbcReduction: p1("f1_7[0]"),
  line8MtcReduction: p1("f1_8[0]"),
  line9CapitalLossReduction: p1("f1_9[0]"),
  line10aBasisReduction: p1("f1_10[0]"),
  line10bPrincipalResidenceBasisReduction: p1("f1_11[0]"),
  line11aQualifiedFarmDepreciableBasis: p1("f1_12[0]"),
  line11bQualifiedFarmLandBasis: p1("f1_13[0]"),
  line11cQualifiedFarmOtherBasis: p1("f1_14[0]"),
  line12PassiveActivityReduction: p1("f1_15[0]"),
  line13ForeignTaxCreditReduction: p1("f1_16[0]"),
} as const;

export function form982Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form982;
  return form !== undefined && form.excludedCanceledDebtCents > 0;
}

export function mapForm982Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form982;
  if (!form || form.excludedCanceledDebtCents <= 0) return out.done();

  const F = FORM_982_FIELDS;
  if (form.appliedExclusion === "title11") out.check(F.line1aTitle11);
  if (form.appliedExclusion === "insolvency") out.check(F.line1bInsolvency);
  if (form.appliedExclusion === "principal_residence") out.check(F.line1eQualifiedPrincipalResidence);

  out.amount(F.line2TotalExcluded, form.excludedCanceledDebtCents);

  const attr = form.attributeReductions;
  if (form.electBasisReductionFirst && attr.basisReductionCents > 0) {
    out.amount(F.line5BasisReductionElection, attr.basisReductionCents);
  } else if (form.qualifiedRealPropertyBusiness) {
    out.nonZero(F.line4QualifiedRealPropertyBasisReduction, attr.basisReductionCents);
  }
  out.nonZero(F.line6NolReduction, attr.nolReductionCents);
  out.nonZero(F.line7GbcReduction, attr.generalBusinessCreditReductionCents);
  out.nonZero(F.line8MtcReduction, attr.minimumTaxCreditReductionCents);
  out.nonZero(F.line9CapitalLossReduction, attr.capitalLossCarryoverReductionCents);
  if (!form.electBasisReductionFirst && !form.qualifiedRealPropertyBusiness) {
    out.nonZero(F.line10aBasisReduction, attr.basisReductionCents);
  }
  out.nonZero(F.line10bPrincipalResidenceBasisReduction, attr.principalResidenceBasisReductionCents);
  out.nonZero(F.line12PassiveActivityReduction, attr.passiveActivityLossReductionCents);
  out.nonZero(F.line13ForeignTaxCreditReduction, attr.foreignTaxCreditReductionCents);

  return out.done();
}
