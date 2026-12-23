import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { individualBreakAmounts, scheduleThreeCreditsCents, scheduleThreePaymentsCents } from "../../tax/index.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: string) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const SCHEDULE_3_FIELDS = {
  line1ForeignTaxCredit: p1("03"),
  line2DependentCareCredit: p1("04"),
  line3EducationCredit: p1("05"),
  line4RetirementSavingsCredit: p1("06"),
  line5aResidentialCleanEnergyCredit: p1("07"),
  line5bEnergyEfficientHomeImprovementCredit: p1("08"),
  line9NetPremiumTaxCredit: p1("26"),
  line6bPriorYearMinimumTaxCredit: p1("10"),
  line6cAdoptionCredit: p1("11"),
  line6dScheduleRCredit: p1("12"),
  line6gMortgageInterestCredit: p1("15"),
  line7OtherNonrefundableCredits: p1("24"),
  line8NonrefundableCredits: p1("25"),
  line11ExcessSocialSecurity: p1("28"),
  line13bSection1341Credit: p1("31"),
  line13zDescription: "topmostSubform[0].Page1[0].Line13z_ReadOrder[0].f1_34[0]",
  line13zOtherPayments: p1("35"),
  line14TotalOtherPayments: p1("36"),
  line15OtherPayments: p1("37"),
} as const;

type Schedule3FieldMap = Omit<Record<keyof typeof SCHEDULE_3_FIELDS, string>, "line5bEnergyEfficientHomeImprovementCredit"> & {
  line5bEnergyEfficientHomeImprovementCredit?: string;
};

export function scheduleThreeTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return scheduleThreeCreditsCents(result.federal) > 0 || scheduleThreePaymentsCents(result.federal) > 0;
}

export function mapSchedule3WithFields(result: TaxCalculationResult, F: Schedule3FieldMap): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const creditsCents = scheduleThreeCreditsCents(federal);
  const breaks = individualBreakAmounts(federal.individualBreaks);
  if (creditsCents > 0) {
    out.nonZero(F.line1ForeignTaxCredit, federal.foreignTaxCreditCents);
    out.nonZero(F.line2DependentCareCredit, federal.childAndDependentCareCreditCents);
    out.nonZero(F.line3EducationCredit, federal.educationNonrefundableCreditCents);
    out.nonZero(F.line4RetirementSavingsCredit, breaks.saversCreditCents);
    out.nonZero(F.line5aResidentialCleanEnergyCredit, breaks.form5695PartICreditCents);
    if (F.line5bEnergyEfficientHomeImprovementCredit) {
      out.nonZero(F.line5bEnergyEfficientHomeImprovementCredit, breaks.form5695PartIICreditCents);
    }
    const otherNonrefundableCents = sumSafeCents([
      federal.priorYearAmtCreditUsedCents,
      breaks.adoptionNonrefundableCreditCents,
      federal.scheduleRCreditCents ?? 0,
      breaks.mortgageInterestCreditCents,
    ]);
    if (otherNonrefundableCents > 0) {
      out.nonZero(F.line6bPriorYearMinimumTaxCredit, federal.priorYearAmtCreditUsedCents);
      out.nonZero(F.line6cAdoptionCredit, breaks.adoptionNonrefundableCreditCents);
      out.nonZero(F.line6dScheduleRCredit, federal.scheduleRCreditCents ?? 0);
      out.nonZero(F.line6gMortgageInterestCredit, breaks.mortgageInterestCreditCents);
      out.amount(F.line7OtherNonrefundableCredits, otherNonrefundableCents);
    }
    out.amount(F.line8NonrefundableCredits, creditsCents);
  }
  const irc1341CreditCents = federal.irc1341?.schedule3Line13zCreditCents ?? 0;
  const payments = scheduleThreePaymentsCents(federal);
  if (payments > 0) {
    out.nonZero(F.line9NetPremiumTaxCredit, federal.netPremiumTaxCreditCents);
    out.nonZero(F.line11ExcessSocialSecurity, federal.excessSocialSecurityCreditCents);
    if (irc1341CreditCents > 0) {
      out.amount(F.line13bSection1341Credit, irc1341CreditCents);
      out.amount(F.line14TotalOtherPayments, irc1341CreditCents);
    }
    out.amount(F.line15OtherPayments, payments);
  }
  return out.done();
}

export function mapSchedule3Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSchedule3WithFields(result, SCHEDULE_3_FIELDS);
}
