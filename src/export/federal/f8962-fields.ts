import type { Form8962Month } from "../../tax/core/index.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { effectiveForm8962, form8962ReadinessIssue } from "../../tax/index.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
export const FORM_8962_FIELDS = {
  line1: p(3),
  line2a: p(4),
  line2b: p(5),
  line3: p(6),
  line4: p(7),
  line5: p(8),
  line7: p(9),
  line8a: p(10),
  line8b: p(11),
  line28: p(95),
  line24: p(91),
  line25: p(92),
  line26: p(93),
  line27: p(94),
  line29: p(96),
} as const;

const FORM_8962_FIELDS_2026 = {
  ...FORM_8962_FIELDS,
  line24: p(90),
  line25: p(91),
  line26: p(92),
  line27: p(93),
  line28: p(94),
  line29: p(95),
} as const;

export function form8962FieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? FORM_8962_FIELDS_2026 : FORM_8962_FIELDS;
}

export function form8962Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.form8962 !== undefined;
}

export function mapForm8962Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const out = supportingFieldWriter(result.federal.roundingMode);
  const credit = result.federal.form8962;
  if (!credit) return out.done();
  const is2026Plus = result.federal.taxYear >= 2026;
  const F = is2026Plus ? FORM_8962_FIELDS_2026 : FORM_8962_FIELDS;
  out.note(F.line1, String(credit.familySize));
  const data = effectiveForm8962(input);
  const dependent = makeLineMath(result.federal.roundingMode).line(data?.dependentModifiedAgiCents ?? 0);
  out.check("topmostSubform[0].Page1[0].c1_1[0]", result.filingStatus === "mfs" && (data?.mfsDomesticAbuseOrAbandonmentException ?? false));
  out.amount(F.line2a, sumSafeCents([credit.householdIncomeCents, -dependent]));
  out.amount(F.line2b, dependent);
  const region = { alaska: 0, hawaii: 1, contiguous: 2 }[credit.region];
  const regionPrefix = is2026Plus ? "topmostSubform[0].Page1[0].Line4_ReadOrder[0].c1_2" : "topmostSubform[0].Page1[0].c1_2";
  out.check(`${regionPrefix}[${region}]`);
  out.amount(F.line3, credit.householdIncomeCents);
  out.amount(F.line4, credit.fplCents);
  out.note(F.line5, String(credit.fplPercent));
  if (credit.applicableFigureBps !== null) out.note(F.line7, (credit.applicableFigureBps / 10000).toFixed(4));
  out.amount(F.line8a, credit.annualContributionCents);
  out.amount(F.line8b, credit.monthlyContributionCents);
  const math = makeLineMath(result.federal.roundingMode);
  const part2Field = (table: number, index: number, col: number) => {
    const tablePrefix = is2026Plus ? `Part2_Table${table}` : `Part2Table${table}`;
    const base1 = is2026Plus ? 12 : 13;
    const base2 = is2026Plus ? 18 : 19;
    const number = table === 1 ? base1 + col : base2 + index * 6 + col;
    return `topmostSubform[0].Page1[0].${tablePrefix}[0].BodyRow${index + 1}[0].f1_${number}[0]`;
  };
  const row = (period: Form8962Month, contribution: number, table: number, index: number) => {
    const enrollment = math.line(period.enrollmentPremiumsCents);
    const slcsp = math.line(period.slcspCents);
    const assistance = Math.max(0, sumSafeCents([slcsp, -contribution]));
    const ptc = credit.eligible && slcsp > 0 ? Math.min(enrollment, assistance) : 0;
    const values = [enrollment, slcsp, contribution, assistance, ptc, math.line(period.aptcCents)];
    values.forEach((value, col) => {
      out.amount(part2Field(table, index, col), value);
    });
  };
  const computedRow = (month: NonNullable<typeof credit.months>[number], table: number, index: number) => {
    const values = [
      month.enrollmentPremiumsCents,
      month.slcspCents,
      month.contributionCents,
      month.assistanceCents,
      month.ptcCents,
      month.aptcCents,
    ];
    values.forEach((value, col) => {
      out.amount(part2Field(table, index, col), value);
    });
  };
  if (data?.sharedPolicyAllocation || data?.alternativeMarriageCalculation) {
    out.check("topmostSubform[0].Page1[0].c1_4[0]");
  } else if (data?.months?.length || data?.annual) {
    out.check("topmostSubform[0].Page1[0].c1_4[1]");
  }
  if (credit.months?.length && data?.months?.length) {
    out.check("topmostSubform[0].Page1[0].c1_5[1]");
    credit.months.forEach((month, index) => {
      computedRow(month, 2, index);
    });
  } else if (data?.months?.length) {
    out.check("topmostSubform[0].Page1[0].c1_5[1]");
    data.months.forEach((month, index) => {
      row(month, credit.monthlyContributionCents, 2, index);
    });
  } else if (data?.annual) {
    out.check("topmostSubform[0].Page1[0].c1_5[0]");
    const firstMonth = credit.months?.[0];
    if (firstMonth) computedRow(firstMonth, 1, 0);
    else row(data.annual, credit.annualContributionCents, 1, 0);
  }
  out.amount(F.line24, credit.totalPtcCents);
  out.amount(F.line25, credit.totalAptcCents);
  if (credit.excessAptcCents > 0) {
    out.amount(F.line27, credit.excessAptcCents);
    if (!is2026Plus) {
      if (credit.repaymentCapCents !== null) out.amount(F.line28, credit.repaymentCapCents);
      out.amount(F.line29, credit.excessAptcRepaymentCents);
    }
  } else out.amount(F.line26, credit.netPremiumTaxCreditCents);
  const issue = form8962ReadinessIssue(input);
  if (issue === "part_iv_v") {
    out.step({
      code: "FORM_8962_DETAILS",
      message:
        "Form 8962: complete Page 2 Part IV (shared policy allocation) or Part V (alternative calculation for year of marriage) from your Form 1095-A before filing.",
    });
  } else if (issue === "incomplete") {
    out.step({
      code: "FORM_8962_DETAILS",
      message:
        "Form 8962: complete the remaining income, contribution, policy and repayment lines from your Form 1095-A and review eligibility before filing.",
    });
  }
  return out.done();
}
