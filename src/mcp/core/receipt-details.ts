import type { calculateReturn } from "../../tax/engine.js";
import { type CalculationReceipt, individualBreakAmounts } from "../../tax/index.js";

type Federal = ReturnType<typeof calculateReturn>["federal"];

export function penaltyDetails(f: Federal) {
  const form = f.form2210;
  if (!form) return undefined;
  const irsBillsPenalty = form.letIrsCalculatePenalty === true;
  const estimate = form.estimatedPenaltyCents ?? null;
  return {
    requiredAnnualPaymentCents: form.requiredAnnualPaymentCents,
    currentYearThresholdCents: form.currentYearThresholdCents,
    priorYearSafeHarborCents: form.priorYearThresholdCents,
    priorYearSafeHarborPercent: form.priorYearSafeHarborPercent,
    totalPaymentsCents: form.totalPaidCents,
    shortfallCents: form.shortfallCents,
    installments: form.installments,
    penaltyCents: irsBillsPenalty ? 0 : estimate,
    ...(irsBillsPenalty && { letIrsCalculatePenalty: true, estimatedPenaltyIfSelfComputedCents: estimate }),
    safeHarborMet: form.safeHarborMet,
  };
}

function penaltyNotes(penalty: NonNullable<ReturnType<typeof penaltyDetails>>): string[] {
  if (penalty.letIrsCalculatePenalty) return ["The IRS figures and bills any penalty; line 38 is left blank."];
  return penalty.penaltyCents === null ? ["Penalty not calculated."] : [];
}

export function detailReceipts(f: Federal): CalculationReceipt[] {
  const breaks = individualBreakAmounts(f.individualBreaks);
  const rows: [string, string, string, string, number][] = [
    ["f1040.2b", "Form 1040", "2b", "Taxable interest", f.taxableInterestCents],
    ["schedule_c.31", "Schedule C", "31", "Net profit or loss", f.scheduleCNetProfitCents],
    ["schedule_1.13", "Schedule 1", "13", "HSA deduction", f.hsa?.deductionCents ?? 0],
    ["schedule_1.15", "Schedule 1", "15", "Deductible part of self-employment tax", f.deductibleHalfSeTaxCents],
    ["schedule_1.16", "Schedule 1", "16", "Self-employed retirement plans", breaks.seRetirementDeductionCents],
    ["schedule_1.17", "Schedule 1", "17", "Self-employed health insurance", breaks.seHealthInsuranceDeductionCents],
  ];
  const details = penaltyDetails(f);
  if (details) rows.push(["f2210.penalty", "Form 2210", "19", "Estimated tax penalty", details.penaltyCents ?? 0]);
  return rows
    .filter(([id, , , , value]) => value !== 0 || id === "f2210.penalty")
    .map(([id, form, line, label, amountCents]) => {
      const penalty = id === "f2210.penalty" ? details : undefined;
      return {
        id,
        form,
        line,
        label,
        amountCents,
        citation: `${form} line ${line}`,
        ruleId: id,
        evidenceTier: penalty ? "estimate" : "worksheet_verified",
        inputs: penalty
          ? [
              { factId: "requiredAnnualPaymentCents", label: "Required annual payment", amountCents: penalty.requiredAnnualPaymentCents },
              { factId: "priorYearSafeHarborCents", label: "Prior-year safe harbor", amountCents: penalty.priorYearSafeHarborCents },
              { factId: "totalPaymentsCents", label: "Withholding and estimated payments", amountCents: penalty.totalPaymentsCents },
            ]
          : [],
        steps: [{ label, amountCents }],
        notes: penalty ? penaltyNotes(penalty) : [],
        ...(penalty ? { form2210: penalty } : {}),
      };
    });
}
