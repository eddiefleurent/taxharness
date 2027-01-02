import { schedule2AdditionalMedicareCents, schedule2LineLabels } from "./core/index.js";
import { roundToWholeDollarsCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { form1040CrossCheckLineSpecs } from "./cross-check-1040.js";
import {
  scheduleOneAdditionalIncomeCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
  scheduleTwoPartTwoTaxCents,
} from "./family-filing-readiness.js";
import { allocateForm8949Lots, form8949Lots, sumColumns } from "./form-8949-allocation.js";
import { homeSaleForm8949Lots } from "./provenance/home-sale-form-8949.js";
import type { TaxCalculationResult } from "./results.js";

export const PACKET_FORMS = [
  "Form 1040",
  "Schedule 1",
  "Schedule 2",
  "Schedule 3",
  "Schedule A",
  "Schedule B",
  "Schedule C",
  "Schedule D",
  "Schedule E",
  "Schedule SE",
  "Form 8949",
  "State",
  "Other",
] as const;

export type PacketLine = { form: (typeof PACKET_FORMS)[number]; line: string; state?: string | undefined; amountCents: number };
export const SCHEDULE_2_LAYOUTS = ["legacy", "ty2026"] as const;
type Schedule2Layout = (typeof SCHEDULE_2_LAYOUTS)[number];

interface ComparablePacketOptions {
  schedule2Layout?: Schedule2Layout | undefined;
}

export function packetKey({ form, line, state }: Omit<PacketLine, "amountCents">) {
  return JSON.stringify([form, state ?? "", line]);
}

export function comparablePacketLines(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  options?: ComparablePacketOptions,
): PacketLine[] {
  const f = result.federal;
  const rows: PacketLine[] = [];
  const add = (form: PacketLine["form"], line: string, amountCents: number) => rows.push({ form, line, amountCents });
  for (const spec of form1040CrossCheckLineSpecs(f.taxYear)) {
    if (spec.key !== "line38PenaltyCents") add("Form 1040", spec.line, spec.taxharness(f));
  }
  const addIncome = scheduleOneAdditionalIncomeCents(f);
  const schedule3 = scheduleThreeCreditsCents(f);
  const otherPayments = scheduleThreePaymentsCents(f);
  const otherTaxes = scheduleTwoPartTwoTaxCents(f);
  add("Form 1040", "2a", f.taxExemptInterestCents);
  add("Form 1040", "3a", f.qualifiedDividendsCents);
  add("Form 1040", "6a", Math.max(0, f.socialSecurityGrossCents ?? 0));
  add("Form 1040", "6b", f.socialSecurityTaxableCents ?? 0);
  add("Form 1040", "8", addIncome);
  add("Form 1040", "20", schedule3);
  add("Form 1040", "26", f.estimatedPaymentsCents);
  add("Form 1040", "28", f.additionalChildTaxCreditCents);
  add("Form 1040", "31", otherPayments);
  const penaltyCents = f.form2210?.estimatedPenaltyCents;
  if (penaltyCents !== undefined && input.form2210?.letIrsCalculatePenalty !== true) {
    add("Form 1040", "38", f.roundingMode === "wholeDollar" ? roundToWholeDollarsCents(penaltyCents) : penaltyCents);
  }
  add("Schedule 1", "1", f.taxableStateTaxRefundCents ?? 0);
  add("Schedule 1", "3", f.scheduleCNetProfitCents);
  add("Schedule 1", "4", f.form4797OrdinaryLossCents);
  add("Schedule 1", "5", f.scheduleEOrdinaryIncomeCents);
  add("Schedule 1", "7", f.unemploymentCompensationCents ?? 0);
  add("Schedule 1", "8b", f.gamblingWinningsCents ?? 0);
  add("Schedule 1", "10", addIncome);
  add("Schedule 1", "15", f.deductibleHalfSeTaxCents);
  add("Schedule 1", "18", f.earlyWithdrawalPenaltyCents);
  add("Schedule 1", "26", f.adjustmentsCents);
  const useLegacySchedule2 = f.taxYear < 2026 || options?.schedule2Layout === "legacy";
  const s2 = schedule2LineLabels(useLegacySchedule2 ? 2025 : f.taxYear);
  add("Schedule 2", f.taxYear >= 2024 ? "1a" : "2", f.excessAptcRepaymentCents);
  add("Schedule 2", f.taxYear >= 2024 ? "2" : "1", f.amtCents);
  add("Schedule 2", "4", f.seTaxCents);
  if (!useLegacySchedule2) {
    const addlMed = schedule2AdditionalMedicareCents(f);
    add("Schedule 2", s2.niit, f.niitCents);
    add("Schedule 2", s2.addlMedSe, addlMed.seCents);
    add("Schedule 2", s2.addlMedWage, addlMed.wageCents);
    add("Schedule 2", s2.uncollectedFica, f.uncollectedFicaTaxCents);
  } else {
    add("Schedule 2", s2.addlMedSe, f.additionalMedicareTaxCents);
    add("Schedule 2", s2.niit, f.niitCents);
    add("Schedule 2", s2.uncollectedFica, f.uncollectedFicaTaxCents);
  }
  add("Schedule 2", "21", otherTaxes);
  add("Schedule 3", "1", f.foreignTaxCreditCents);
  add("Schedule 3", "2", f.childAndDependentCareCreditCents);
  add("Schedule 3", "3", f.educationNonrefundableCreditCents);
  add("Schedule 3", "8", schedule3);
  add("Schedule 3", "9", f.netPremiumTaxCreditCents);
  add("Schedule 3", "11", f.excessSocialSecurityCreditCents);
  add("Schedule 3", "15", otherPayments);
  if (f.scheduleA) {
    add("Schedule A", "4", f.scheduleA.medicalDeductibleCents);
    add("Schedule A", "5e", f.scheduleA.saltCappedCents);
    add("Schedule A", "9", f.scheduleA.investmentInterestCents);
    add("Schedule A", "17", f.scheduleA.itemizedDeductionsCents);
  } else if (f.deductionUsed === "itemized") add("Schedule A", "17", f.deductionCents);
  add("Schedule B", "4", f.taxableInterestCents);
  add("Schedule B", "6", f.ordinaryDividendsCents);
  add("Schedule C", "31", f.scheduleCNetProfitCents);
  add("Schedule D", "7", f.scheduleD.netShortTermGainLossCents);
  add("Schedule D", "13", f.scheduleD.capitalGainDistributionsCents);
  add("Schedule D", "15", f.scheduleD.netLongTermGainLossCents);
  add("Schedule D", "16", f.scheduleD.combinedCapitalGainLossCents);
  add("Schedule E", "41", f.scheduleEOrdinaryIncomeCents);
  add("Schedule SE", "12", f.seTaxCents);
  add("Schedule SE", "13", f.deductibleHalfSeTaxCents);
  const allocated = allocateForm8949Lots(
    [...form8949Lots(input, f.roundingMode), ...homeSaleForm8949Lots(f.scheduleD, f.individualBreaks?.homeSale)],
    f.roundingMode,
  );
  for (const box of new Set(allocated.map((entry) => entry.box))) {
    const totals = sumColumns(allocated.filter((entry) => entry.box === box).map((entry) => entry.amount));
    add("Form 8949", `${box}.d`, totals.proceedsCents);
    add("Form 8949", `${box}.e`, totals.basisCents);
    add("Form 8949", `${box}.g`, totals.adjustmentCents);
    add("Form 8949", `${box}.h`, totals.gainLossCents);
  }
  for (const state of result.stateReturns?.length ? result.stateReturns : [result.state]) {
    if (state.status !== "calculated" || !state.formName) continue;
    for (const row of state.lines) {
      if (row.line.trim()) rows.push({ form: "State", line: row.line, state: state.code, amountCents: row.amountCents });
    }
  }
  return rows;
}
