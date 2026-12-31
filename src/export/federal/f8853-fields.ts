import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_8853_FIELDS = {
  name: p1("f1_1[0]"),
  ssn: p1("f1_2[0]"),
  line1EmployerArcherMsa: p1("f1_3[0]"),
  line2TaxpayerArcherMsa: p1("f1_4[0]"),
  line3Limitation: p1("f1_5[0]"),
  line4Compensation: p1("f1_6[0]"),
  line5ArcherMsaDeduction: p1("f1_7[0]"),
  line6aArcherDistributions: p1("f1_8[0]"),
  line6bArcherRollovers: p1("f1_9[0]"),
  line6cArcherNetDistributions: p1("f1_10[0]"),
  line7ArcherMedicalExpenses: p1("f1_11[0]"),
  line8TaxableArcherDistributions: p1("f1_12[0]"),
  line9aArcherException: p1("Line9a_ReadOrder[0].c1_1[0]"),
  line9bArcherAdditionalTax: p1("f1_13[0]"),
  line10MedicareAdvantageDistributions: p1("f1_14[0]"),
  line11MedicareAdvantageMedical: p1("f1_15[0]"),
  line12TaxableMedicareAdvantage: p1("f1_16[0]"),
  line13aMedicareAdvantageException: p1("Line13a_ReadOrder[0].c1_2[0]"),
  line13bMedicareAdvantageTax: p1("f1_17[0]"),
  page2PolicyholderName: p2("f2_1[0]"),
  page2PolicyholderSsn: p2("f2_2[0]"),
  moreThanOneSectionC: p2("c2_1[0]"),
  line14aInsuredName: p2("f2_3[0]"),
  line14bInsuredSsn: p2("f2_4[0]"),
  line15OtherPayeesYes: p2("c2_2[0]"),
  line15OtherPayeesNo: p2("c2_2[1]"),
  line16TerminallyIllYes: p2("c2_3[0]"),
  line16TerminallyIllNo: p2("c2_3[1]"),
  line17GrossLtcPayments: p2("f2_5[0]"),
  line18QualifiedLtcPayments: p2("f2_6[0]"),
  line19AcceleratedDeathBenefits: p2("f2_7[0]"),
  line20TotalLtcAndAdb: p2("f2_8[0]"),
  line21PerDiemLimit: p2("f2_9[0]"),
  line22QualifiedLtcCosts: p2("f2_10[0]"),
  line23LargerOf21Or22: p2("f2_11[0]"),
  line24Reimbursements: p2("f2_12[0]"),
  line25PerDiemLimitation: p2("f2_13[0]"),
  line26TaxablePayments: p2("f2_14[0]"),
} as const;

export function form8853Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const adb = result.federal.individualBreaks?.acceleratedDeathBenefits;
  return adb?.illnessStatus === "chronically_ill" && adb.grossBenefitsReceivedCents > 0;
}

export function mapForm8853Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const adb = federal.individualBreaks?.acceleratedDeathBenefits;
  if (!adb || !form8853Triggered(input, result)) return out.done();

  const F = FORM_8853_FIELDS;
  const licensed = input.acceleratedDeathBenefits?.viaticalSettlementProviderLicensed !== false;
  const isPerDiem = input.acceleratedDeathBenefits?.isPerDiem !== false;

  out.check(F.line15OtherPayeesNo);
  out.check(F.line16TerminallyIllNo);
  const line20Cents = sumSafeCents([adb.qualifiedLtcPaymentsCents, adb.acceleratedDeathBenefitsCents]);
  out.nonZero(F.line17GrossLtcPayments, adb.grossLtcPaymentsCents);
  out.nonZero(F.line18QualifiedLtcPayments, adb.qualifiedLtcPaymentsCents);
  out.nonZero(F.line19AcceleratedDeathBenefits, adb.acceleratedDeathBenefitsCents);
  out.amount(F.line20TotalLtcAndAdb, line20Cents);

  let line25Cents = 0;
  if (licensed) {
    if (isPerDiem) out.amount(F.line21PerDiemLimit, adb.perDiemLimitCents);
    out.nonZero(F.line22QualifiedLtcCosts, adb.qualifiedCostsCents);
    const line23Cents = isPerDiem ? Math.max(adb.perDiemLimitCents, adb.qualifiedCostsCents) : adb.qualifiedCostsCents;
    out.amount(F.line23LargerOf21Or22, line23Cents);
    out.nonZero(F.line24Reimbursements, adb.reimbursementsCents);
    line25Cents = positive(sumSafeCents([line23Cents, -adb.reimbursementsCents]));
  }
  out.amount(F.line25PerDiemLimitation, line25Cents);
  const line26Cents = positive(sumSafeCents([line20Cents, -line25Cents]));
  out.amount(F.line26TaxablePayments, line26Cents);

  if (
    line25Cents !== adb.perDiemLimitationCents ||
    line26Cents !== adb.taxableExcessCents ||
    sumSafeCents([line20Cents, -line26Cents]) !== adb.excludedCents
  ) {
    out.diverge(
      divergence(
        "FORM_8853_MISMATCH",
        "Form 8853",
        "Section C line 26 does not reconcile with taxable accelerated death benefits on Schedule 1, line 8e.",
      ),
    );
  }

  out.step({
    code: "FORM_8853_INSURED_IDENTITY",
    message: "Form 8853, Section C: enter the insured individual's name and SSN on lines 14a–14b before filing.",
  });

  return out.done();
}
