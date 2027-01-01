import { describeSchedule1, describeSchedule2, describeSchedule3, form1040Line1h } from "../../export/index.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  form1040BalanceLines,
  form1040Line32OtherPaymentsCents,
  form1040LineLabels,
  individualBreakAmounts,
  nonItemizerCharitableDeductionCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
} from "../../tax/index.js";

type Federal = TaxCalculationResult["federal"];

const sheetKey = (line: string): string => `sheet:${line.trim().replace(/\s+/g, " ").toLowerCase()}`;

export function normalizeFiledLineKey(raw: string): string {
  const compact = raw.trim().replace(/\s+/g, " ");
  const annotated = /^(\d+[a-z]?)(?:\s+\(.+\))$/i.exec(compact);
  return (annotated?.[1] ?? compact).toLowerCase();
}

interface SupplementalLineAmount {
  line: string;
  key: string;
  label: string;
  amountCents: number;
  checkboxExpected?: boolean;
}

export function supplementalCrossCheckAmounts(federal: Federal): SupplementalLineAmount[] {
  const entries = new Map<string, SupplementalLineAmount>();
  const put = (line: string, key: string, label: string, amountCents: number, checkboxExpected?: boolean) => {
    entries.set(key, { line, key, label, amountCents, ...(checkboxExpected === undefined ? {} : { checkboxExpected }) });
  };
  const labels = form1040LineLabels(federal.taxYear);
  const balance = form1040BalanceLines(federal);
  const adoptionRefundableCents = individualBreakAmounts(federal.individualBreaks).adoptionRefundableCreditCents;
  const values: Array<readonly [string, string, string, number, boolean?]> = [
    ["1c", "line1cTipIncomeCents", "Tip income not reported on Form W-2", federal.form4137?.unreportedTipsIncomeCents ?? 0],
    ["1e", "line1eDependentCareBenefitsCents", "Taxable dependent care benefits", federal.form2441?.taxableEmployerBenefitsCents ?? 0],
    ["1g", "line1gForm8919WagesCents", "Wages from Form 8919", federal.form8919?.totalWagesCents ?? 0],
    ["1h", "line1hOtherEarnedIncomeCents", "Other earned income", form1040Line1h(federal).totalCents],
    ["2a", "line2aTaxExemptInterestCents", "Tax-exempt interest", federal.taxExemptInterestCents],
    [
      "4b / 5b",
      "line4b5bTaxableIraPensionCents",
      "Taxable IRA distributions, pensions, and Roth conversions",
      federal.taxableIraAndPensionCents,
    ],
    ["6a", "line6aSocialSecurityBenefitsCents", "Social security benefits", federal.socialSecurityGrossCents ?? 0],
    ["6b", "line6bTaxableSocialSecurityCents", "Taxable social security benefits", federal.socialSecurityTaxableCents ?? 0],
    [
      "6d",
      "line6dMfsLivedApartCents",
      "MFS lived apart from spouse all year checkbox (0 when checked)",
      0,
      federal.socialSecurityMfsLivedApart === true,
    ],
    ["19", "line19ChildTaxCreditAndOdcCents", "Child tax credit and credit for other dependents", federal.childTaxCreditAndOdcCents],
    ["20", "line20Schedule3CreditsCents", "Schedule 3 nonrefundable credits", scheduleThreeCreditsCents(federal)],
    ["26", "line26EstimatedPaymentsCents", "Estimated tax payments", federal.estimatedPaymentsCents],
    ["27a", "line27aEarnedIncomeCreditCents", "Earned income credit", federal.earnedIncomeCreditCents],
    ["28", "line28AdditionalChildTaxCreditCents", "Additional child tax credit", federal.additionalChildTaxCreditCents],
    ["29", "line29EducationCreditCents", "Refundable American opportunity credit", federal.educationRefundableCreditCents],
    ["30", "line30RefundableAdoptionCreditCents", "Refundable adoption credit", adoptionRefundableCents],
    ["31", "line31Schedule3PaymentsCents", "Schedule 3 payments", scheduleThreePaymentsCents(federal)],
    [labels.otherPayments, "line32OtherPaymentsCents", "Other payments and refundable credits", form1040Line32OtherPaymentsCents(federal)],
    ["35a", "line35aRefundedCents", "Amount of overpayment refunded", balance.refundCents],
  ];
  if (labels.nonItemizerCharitable) {
    values.push([
      labels.nonItemizerCharitable,
      "line12fNonItemizerCharitableCents",
      "Charitable contributions deduction for non-itemizers",
      nonItemizerCharitableDeductionCents(federal),
    ]);
  }
  for (const [line, key, label, amountCents, checkboxExpected] of values) put(line, key, label, amountCents, checkboxExpected);

  const scheduleOne = describeSchedule1(federal);
  for (const entry of [...scheduleOne.partOneLines, ...scheduleOne.partTwoLines])
    put(entry.line, sheetKey(entry.line), entry.label, entry.amountCents);
  const scheduleTwo = describeSchedule2(federal);
  put("Sch 2 L1a", sheetKey("Sch 2 L1a"), "Excess advance premium tax credit repayment", scheduleTwo.partOneExcessAptcCents);
  for (const entry of scheduleTwo.partTwoLines) put(entry.line, sheetKey(entry.line), entry.label, entry.amountCents);
  const scheduleThree = describeSchedule3(federal);
  for (const entry of [...scheduleThree.nonrefundableCreditLines, ...scheduleThree.paymentLines]) {
    put(entry.line, sheetKey(entry.line), entry.label, entry.amountCents);
  }
  return [...entries.values()];
}
