import { form1040LineLabels } from "./core/index.js";
import { scheduleOneADeductionsCents } from "./obbb-deductions.js";
import {
  DISASTER_LOSS_LABEL,
  nonItemizerCharitableWorksheet,
  type StatusedInput,
  seniorSteps,
  seniorWorksheet,
  socialSecuritySteps,
  standardDeductionBreakdown,
} from "./provenance/line-provenance-benefits.js";
import type { Federal1040Result } from "./results.js";
import type { CalculationReceipt } from "./state-receipt.js";

export function standardDeductionReceiptSteps(input: StatusedInput, fed: Federal1040Result): CalculationReceipt["steps"] {
  const breakdown = standardDeductionBreakdown(input, fed);
  if (!breakdown) return [];
  return [
    { label: "Base standard deduction", amountCents: breakdown.baseCents, statute: "IRC § 63(c)(2)" },
    ...(breakdown.boxes > 0 ? [{ label: breakdown.additionalLabel, amountCents: breakdown.additionalCents, statute: "IRC § 63(f)" }] : []),
    ...(breakdown.disasterLossCents > 0
      ? [{ label: DISASTER_LOSS_LABEL, amountCents: breakdown.disasterLossCents, statute: "IRC § 63(c)(1)" }]
      : []),
  ];
}

export const NON_ITEMIZER_CHARITABLE_LABEL = "Charitable contributions deduction for non-itemizers";
const CHARITABLE_CASH_LABEL = "Cash charitable contributions";
const IRC_170P = "IRC § 170(p)";

export function benefitReceipts(input: StatusedInput, fed: Federal1040Result): CalculationReceipt[] {
  const receipts: CalculationReceipt[] = [];
  const social = socialSecuritySteps(fed);
  if (social) {
    receipts.push({
      id: "f1040.6b",
      form: "Form 1040",
      line: "6b",
      label: "Taxable social security benefits",
      amountCents: fed.socialSecurityTaxableCents ?? 0,
      citation: "IRC §86; Form 1040, lines 6a and 6b",
      statute: "IRC § 86",
      ruleId: "federal.taxable_social_security",
      evidenceTier: "worksheet_verified",
      inputs: [{ factId: "input.ssa1099s", label: "SSA-1099 benefits", amountCents: fed.socialSecurityGrossCents ?? 0 }],
      steps: social.map(({ label, amountCents }) => ({ label, amountCents, statute: "IRC § 86" })),
      notes: [],
    });
  }
  const senior = seniorWorksheet(input, fed);
  const { scheduleOneA, nonItemizerCharitable } = form1040LineLabels(fed.taxYear);
  const charitable = nonItemizerCharitable ? nonItemizerCharitableWorksheet(input, fed) : undefined;
  if (nonItemizerCharitable && charitable) {
    receipts.push({
      id: `f1040.${nonItemizerCharitable}`,
      form: "Form 1040",
      line: nonItemizerCharitable,
      label: NON_ITEMIZER_CHARITABLE_LABEL,
      amountCents: charitable.deductionCents,
      citation: `${IRC_170P}; Pub. L. 119-21; Form 1040, line ${nonItemizerCharitable}`,
      statute: IRC_170P,
      ruleId: "federal.non_itemizer_charitable",
      evidenceTier: "statutory_exact",
      inputs: [
        {
          factId: "input.non_itemizer_charitable_cash",
          label: CHARITABLE_CASH_LABEL,
          amountCents: charitable.cashCharityCents,
          statute: IRC_170P,
        },
        { factId: "f1040.11", label: "Adjusted gross income", amountCents: fed.agiCents, statute: "IRC § 62" },
      ],
      steps: [
        { label: CHARITABLE_CASH_LABEL, amountCents: charitable.cashCharityCents, statute: IRC_170P },
        { label: "Statutory dollar cap for filing status", amountCents: charitable.charityCapCents, statute: IRC_170P },
        { label: "60% of adjusted gross income limit", amountCents: charitable.agiLimitCents, statute: "IRC § 170(b)(1)(G)" },
        { label: NON_ITEMIZER_CHARITABLE_LABEL, amountCents: charitable.deductionCents, statute: IRC_170P },
      ],
      notes: ["Limited to the lesser of cash charitable contributions, the statutory dollar cap, and 60% of AGI."],
    });
  }
  const amountCents = nonItemizerCharitable ? scheduleOneADeductionsCents(fed) : fed.obbbDeductionsCents;
  if (senior || amountCents > 0) {
    const o = fed.obbbDeductions;
    const parts = [
      ["Qualified tips deduction (Part II)", o?.tipsDeductionCents ?? 0],
      ["Qualified overtime deduction (Part III)", o?.overtimeDeductionCents ?? 0],
      ["Qualified auto loan interest deduction (Part IV)", o?.autoLoanInterestDeductionCents ?? 0],
    ] as const;
    receipts.push({
      id: `f1040.${scheduleOneA}`,
      form: "Form 1040",
      line: scheduleOneA,
      label: "Additional deductions (Schedule 1-A)",
      amountCents,
      citation: `Pub. L. 119-21; Schedule 1-A; Form 1040, line ${scheduleOneA}`,
      statute: "IRC §§ 151(d)(5), 163(h)(4), 224, 225",
      ruleId: "federal.schedule_1a",
      evidenceTier: "worksheet_verified",
      inputs: senior ? [{ factId: "input.age65", label: "Senior deduction statutory cap", amountCents: senior.capCents }] : [],
      steps: [
        ...parts.filter(([, cents]) => cents > 0).map(([label, cents]) => ({ label, amountCents: cents })),
        ...(senior ? seniorSteps(senior).map(({ label, amountCents: cents }) => ({ label: `Part V: ${label}`, amountCents: cents })) : []),
        { label: "Additional deductions (Schedule 1-A)", amountCents },
      ],
      notes: [],
    });
  }
  return receipts;
}
