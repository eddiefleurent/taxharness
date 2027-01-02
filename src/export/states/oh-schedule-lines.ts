import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { OhBusinessIncome, StateReturnResult } from "../../tax/states/client.js";
import { otherStateCreditCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";

export const OH_SCHEDULE_FIELDS = {
  schedAMuniAddback: "SchedA_L1",
  schedAPtetAddback: "SchedA_L2",
  schedATotalAdditions: "SchedA_L12",
  schedABusinessDeduction: "SchedA_L13",
  schedARefunds: "SchedA_L15",
  schedASocialSecurity: "SchedA_L16",
  schedAFederalInterest: "SchedA_L26",
  schedAMedical: "SchedA_L44",
  schedATotalDeductions: "SchedA_L47",
  schedBusScheduleC: "SchedITBUS_L2",
  schedBusScheduleCNegative: "SchedITBUS_L2_NEG",
  schedBusScheduleE: "SchedITBUS_L4",
  schedBusScheduleENegative: "SchedITBUS_L4_NEG",
  schedBusScheduleF: "SchedITBUS_L6",
  schedBusScheduleFNegative: "SchedITBUS_L6_NEG",
  schedBusTotal: "SchedITBUS_L10",
  schedBusDeductibleBase: "SchedITBUS_L11",
  schedBusCap: "SchedITBUS_L12",
  schedBusDeduction: "SchedITBUS_L13",
  schedBusExcess: "SchedITBUS_L14",
  schedBusTaxable: "SchedITBUS_L15",
  schedBusTax: "SchedITBUS_L16",
  schedCTaxBeforeCredits: "SchedC_L1",
  schedCRetirementCredit: "SchedC_L2",
  schedCSeniorCredit: "SchedC_L4",
  schedCCareCredit: "SchedC_L6",
  schedCExemptionCredit: "SchedC_L9",
  schedCFirstCreditsTotal: "SchedC_L10",
  schedCTaxLessCredits: "SchedC_L11",
  schedCJointPercentWhole: "SchedC_L12_JFC",
  schedCJointCredit: "SchedC_L12",
  schedCEarnedIncomeCredit: "SchedC_L13",
  schedCAdditionalCreditsTotal: "SchedC_L36",
  schedCTaxLessAdditional: "SchedC_L37",
  schedCNonresidentCredit: "SchedC_L38",
  schedCResidentCredit: "SchedC_L39",
  schedCTotalNonrefCredits: "SchedC_L40",
  schedCPtetCredit: "SchedC_L43",
  schedCTotalRefundable: "SchedC_L47",
} as const;

type FieldPair = readonly [string, string];
const F = OH_SCHEDULE_FIELDS;
const schedule2026: Readonly<Record<string, string>> = {
  [F.schedATotalAdditions]: "SchedA_L13",
  [F.schedABusinessDeduction]: "SchedA_L16",
  [F.schedARefunds]: "SchedA_L18",
  [F.schedASocialSecurity]: "SchedA_L19",
  [F.schedAFederalInterest]: "SchedA_L29",
  [F.schedAMedical]: "SchedA_L47",
  [F.schedATotalDeductions]: "SchedA_L50",
  [F.schedCExemptionCredit]: "SchedC_L8",
  [F.schedCFirstCreditsTotal]: "SchedC_L9",
  [F.schedCTaxLessCredits]: "SchedC_L10",
  [F.schedCJointCredit]: "SchedC_L11",
  [F.schedCEarnedIncomeCredit]: "SchedC_L12",
  [F.schedCAdditionalCreditsTotal]: "SchedC_L35",
  [F.schedCTaxLessAdditional]: "SchedC_L36",
  [F.schedCNonresidentCredit]: "SchedC_L37",
  [F.schedCResidentCredit]: "SchedC_L38",
  [F.schedCTotalNonrefCredits]: "SchedC_L39",
  [F.schedCTotalRefundable]: "SchedC_L46",
};

export function ohScheduleField2026(field: string): string {
  return schedule2026[field] ?? field;
}

const w = wholeDollarDigits;
const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const nonzero = (rows: ReadonlyArray<readonly [string, number]>): FieldPair[] =>
  rows.flatMap(([field, cents]) => (cents === 0 ? [] : [[field, w(cents)] as const]));

export function ohDeductionPairs(s: StateReturnResult, r: TaxCalculationResult, totalDeductionsCents: number): FieldPair[] {
  let remainingCents = totalDeductionsCents;
  const rows = (
    [
      [F.schedASocialSecurity, r.federal.socialSecurityTaxableCents ?? 0],
      [F.schedARefunds, line(s, "2c")],
      [F.schedAFederalInterest, line(s, "2")],
      [F.schedAMedical, line(s, "2d")],
      [F.schedABusinessDeduction, line(s, "2b")],
    ] as const
  ).map(([field, cents]) => {
    const usedCents = Math.min(cents, remainingCents);
    remainingCents = sumSafeCents([remainingCents, -usedCents]);
    return [field, usedCents] as const;
  });
  return [...nonzero(rows), ...nonzero([[F.schedATotalDeductions, totalDeductionsCents]])];
}

export function ohBusinessPairs(business: OhBusinessIncome, taxableBusinessCents: number, businessTaxCents: number): FieldPair[] {
  if (business.totalCents <= 0) return [];
  const signed = (field: string, negativeField: string, cents: number): FieldPair[] => [
    ...nonzero([[field, Math.abs(cents)]]),
    ...(cents < 0 ? [[negativeField, "-"] as const] : []),
  ];
  return [
    ...signed(F.schedBusScheduleC, F.schedBusScheduleCNegative, business.scheduleCCents),
    ...signed(F.schedBusScheduleE, F.schedBusScheduleENegative, business.scheduleECents),
    ...signed(F.schedBusScheduleF, F.schedBusScheduleFNegative, business.scheduleFCents),
    [F.schedBusTotal, w(business.totalCents)],
    [F.schedBusDeductibleBase, w(business.deductibleBaseCents)],
    [F.schedBusCap, w(business.capCents)],
    [F.schedBusDeduction, w(business.deductionCents)],
    [F.schedBusExcess, w(business.excessCents)],
    [F.schedBusTaxable, w(taxableBusinessCents)],
    [F.schedBusTax, w(businessTaxCents)],
  ];
}

interface OhCreditTotals {
  readonly firstCents: number;
  readonly additionalCents: number;
  readonly nonresidentCents: number;
  readonly residentCents: number;
  readonly totalCents: number;
}

export function ohCreditTotals(s: StateReturnResult): OhCreditTotals {
  const firstCents = sumSafeCents([line(s, "CR-RET"), line(s, "CR-SENIOR"), line(s, "CR-CARE"), line(s, "CR-EXEMPT")]);
  const additionalCents = sumSafeCents([line(s, "CR-JOINT"), line(s, "CR-EIC")]);
  const nonresidentCents = line(s, "NRC 20");
  const residentCents = otherStateCreditCentsOf(s);
  return {
    firstCents,
    additionalCents,
    nonresidentCents,
    residentCents,
    totalCents: sumSafeCents([firstCents, additionalCents, nonresidentCents, residentCents]),
  };
}

export function ohCreditPairs(s: StateReturnResult, taxBeforeCreditsCents: number): FieldPair[] {
  const { firstCents, additionalCents, nonresidentCents, residentCents, totalCents } = ohCreditTotals(s);
  if (totalCents <= 0) return [];
  const afterFirstCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -firstCents]));
  const jointPercent = /\((\d+)%\)/.exec(s.lines.find((row) => row.line === "CR-JOINT")?.label ?? "")?.[1];
  return [
    [F.schedCTaxBeforeCredits, w(taxBeforeCreditsCents)],
    ...nonzero([
      [F.schedCRetirementCredit, line(s, "CR-RET")],
      [F.schedCSeniorCredit, line(s, "CR-SENIOR")],
      [F.schedCCareCredit, line(s, "CR-CARE")],
      [F.schedCExemptionCredit, line(s, "CR-EXEMPT")],
    ]),
    [F.schedCFirstCreditsTotal, w(firstCents)],
    [F.schedCTaxLessCredits, w(afterFirstCents)],
    ...(jointPercent ? [[F.schedCJointPercentWhole, jointPercent] as const] : []),
    ...nonzero([
      [F.schedCJointCredit, line(s, "CR-JOINT")],
      [F.schedCEarnedIncomeCredit, line(s, "CR-EIC")],
    ]),
    [F.schedCAdditionalCreditsTotal, w(additionalCents)],
    [F.schedCTaxLessAdditional, w(Math.max(0, sumSafeCents([afterFirstCents, -additionalCents])))],
    ...nonzero([
      [F.schedCNonresidentCredit, nonresidentCents],
      [F.schedCResidentCredit, residentCents],
    ]),
    [F.schedCTotalNonrefCredits, w(totalCents)],
  ];
}
