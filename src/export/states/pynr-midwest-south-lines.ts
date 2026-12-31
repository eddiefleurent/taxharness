import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import {
  apportionedCentsByRatio,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  stateLineCents,
} from "./state-field-map-kit.js";

const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;

export function pynrAllSourcesIncomeCents(s: StateReturnResult, r: TaxCalculationResult): number {
  return stateLineCents(s, "Worldwide") ?? r.federal.agiCents;
}

export function resolvePynrSourceIncomeRatio(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency): number {
  const agi = pynrAllSourcesIncomeCents(s, r);
  const laLine1 = s.code === "LA" ? stateLineCents(s, "1") : undefined;
  if (laLine1 !== undefined && (stateLineCents(s, "RET-EX") ?? 0) > 0) {
    if (agi <= 0) return 0;
    return Math.min(1, Math.max(0, laLine1 / agi));
  }
  if (residency?.apportionmentRatio !== undefined) return Math.min(1, Math.max(0, residency.apportionmentRatio));
  const source = stateLineCents(s, "Ratio") ?? stateLineCents(s, "AL Income") ?? laLine1 ?? residency?.stateSourceIncomeCents ?? 0;
  if (agi <= 0) return 0;
  return Math.min(1, Math.max(0, source / agi));
}

export function laIt540bSourceAndDeduction(
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): { laSource: number; standardDeduction: number; excessItemized: number; allowableDeductions: number } {
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const laSource =
    stateLineCents(s, "1") ?? stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? Math.round(r.federal.agiCents * ratio);
  const excessItemized = stateLineCents(s, "10D") ?? 0;
  const allowableDeductions = stateLineCents(s, "10E") ?? 0;
  const standardDeduction = stateLineCents(s, "3") ?? Math.max(0, sumSafeCents([laSource, -s.taxableIncomeCents, -allowableDeductions]));
  return { laSource, standardDeduction, excessItemized, allowableDeductions };
}

function iaExemptionCreditTotalCents(input: TaxReturnInputDraft): number {
  const joint = isJoint(input);
  const personalAmount = joint || input.filingStatus === "hoh" ? 8_000 : 4_000;
  const seniors = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const blinds = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const seniorBlindAmount = (seniors + blinds) * 2_000;
  const depAmount = (input.federalDependentCredits?.dependents?.length ?? 0) * 4_000;
  return sumSafeCents([personalAmount, seniorBlindAmount, depAmount]);
}

export function iaPyNrLines(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
): {
  fullTaxable: number;
  iaModifications: number;
  exemptionTotal: number;
  grossIaTax: number;
  fullTax: number;
  pyCredit: number;
  balanceAfterPartYear: number;
  balanceAfterOtherState: number;
  totalStateLocal: number;
  eitc: number;
  cdcc: number;
  totalPayments: number;
} {
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const iaModifications = sumSafeCents([fullTaxable, -r.federal.taxableIncomeCents]);
  const prePtetTax = sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]);
  const fullTax = stateLineCents(s, "Full") ?? prePtetTax;
  const exemptionTotal = iaExemptionCreditTotalCents(input);
  const grossIaTax = fullTax > 0 ? sumSafeCents([fullTax, exemptionTotal]) : 0;
  const absorbedCents = s.absorbedRefundableCreditsCents ?? 0;
  const otherStateCredit = otherStateCreditCentsOf(s);
  const balanceAfterPartYear =
    stateLineCents(s, "Tax") ?? sumSafeCents([s.totalTaxCents, absorbedCents, otherStateCredit, -(s.localTaxCents ?? 0)]);
  const balanceAfterOtherState = Math.max(0, sumSafeCents([balanceAfterPartYear, -otherStateCredit]));
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const eitcLine = stateLineCents(s, "4b");
  const cdccLine = stateLineCents(s, "4c");
  const creditPool =
    eitcLine !== undefined || cdccLine !== undefined
      ? sumSafeCents([eitcLine ?? 0, cdccLine ?? 0])
      : Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, absorbedCents, -ptetTotalCents]));
  const eitc = Math.min(creditPool, eitcLine ?? 0);
  const cdcc = sumSafeCents([creditPool, -eitc]);
  const pyCredit = Math.max(0, sumSafeCents([fullTax, -balanceAfterPartYear]));
  return {
    fullTaxable,
    iaModifications,
    exemptionTotal,
    grossIaTax,
    fullTax,
    pyCredit,
    balanceAfterPartYear,
    balanceAfterOtherState,
    totalStateLocal: sumSafeCents([balanceAfterOtherState, s.localTaxCents ?? 0]),
    eitc,
    cdcc,
    totalPayments: sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, ptetTotalCents, creditPool]),
  };
}

export function moPyNrIntermediateLines(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
): { fullTaxable: number; pensionSsExemption: number; totalDeductions: number; subtotal: number } {
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const engineDeduction = stateLineCents(s, "3") ?? 0;
  const fedDeduction = stateLineCents(s, "13") ?? 0;
  const hohQssExemption = input.filingStatus === "hoh" || isQss(input) ? 140_000 : 0;
  const standardOrItemized = Math.max(0, sumSafeCents([engineDeduction, -hohQssExemption]));
  const moAgiBeforeExemptions = Math.max(0, pynrAllSourcesIncomeCents(s, r));
  const pensionSsExemption = Math.max(
    0,
    sumSafeCents([moAgiBeforeExemptions, -fullTaxable, -fedDeduction, -standardOrItemized, -hohQssExemption]),
  );
  const totalDeductions = sumSafeCents([pensionSsExemption, fedDeduction, standardOrItemized, hohQssExemption]);
  const subtotal = Math.max(0, sumSafeCents([moAgiBeforeExemptions, -totalDeductions]));
  return { fullTaxable, pensionSsExemption, totalDeductions, subtotal };
}

export function ksPyNrDeductionLines(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
): { fullTaxable: number; deduction: number; exemption: number; totalDeductions: number } {
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const ksStatus = isQss(input) ? "hoh" : (input.filingStatus ?? "single");
  const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const baseExemption = ksStatus === "mfj" ? 1_832_000 : ksStatus === "hoh" ? 1_148_000 : 916_000;
  const statutoryExemption = sumSafeCents([baseExemption, depCount * 232_000, stateLineCents(s, "4n") ?? 0]);
  const baseStd = ksStatus === "mfj" ? 824_000 : ksStatus === "hoh" ? 618_000 : ksStatus === "mfs" ? 412_000 : 360_500;
  const joint = isJoint(input);
  const seniors = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const blinds = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const addlStd = (ksStatus === "mfj" || ksStatus === "mfs" ? 70_000 : 85_000) * (seniors + blinds);
  const statutoryStd = sumSafeCents([baseStd, addlStd]);
  const ksAgi = pynrAllSourcesIncomeCents(s, r);
  if (fullTaxable <= 0) {
    return {
      fullTaxable,
      deduction: statutoryStd,
      exemption: statutoryExemption,
      totalDeductions: sumSafeCents([statutoryStd, statutoryExemption]),
    };
  }
  const totalDeductions = Math.max(0, sumSafeCents([ksAgi, -fullTaxable]));
  const exemption = Math.min(totalDeductions, statutoryExemption);
  const deduction = Math.max(0, sumSafeCents([totalDeductions, -exemption]));
  return { fullTaxable, deduction, exemption, totalDeductions };
}

function alPhasedStdDeductionCents(agiCents: number, status: "single" | "mfj" | "hoh" | "mfs"): number {
  const table = {
    single: { max: 300_000, min: 250_000, start: 2_600_000, step: 50_000, red: 2_500 },
    mfj: { max: 850_000, min: 500_000, start: 2_600_000, step: 50_000, red: 17_500 },
    hoh: { max: 520_000, min: 250_000, start: 2_600_000, step: 50_000, red: 13_500 },
    mfs: { max: 425_000, min: 250_000, start: 1_300_000, step: 25_000, red: 8_800 },
  }[status];
  if (agiCents < table.start) return table.max;
  const steps = Math.floor((agiCents - table.start) / table.step) + 1;
  return Math.max(table.min, table.max - steps * table.red);
}

function alFullFedTaxDeductionCents(r: TaxCalculationResult): number {
  const f = r.federal;
  const extraTaxes = sumSafeCents([
    f.seTaxCents,
    f.additionalMedicareTaxCents,
    f.earlyDistributionPenaltyCents,
    f.form5329?.totalPartThreeTaxCents ?? 0,
    f.form5329?.totalPartFourTaxCents ?? 0,
    f.form5329?.totalPartNineTaxCents ?? 0,
    f.hsa?.additionalTaxesCents ?? 0,
    f.otherTaxesCents,
  ]);
  const refundableCredits = sumSafeCents([
    f.earnedIncomeCreditCents ?? 0,
    f.additionalChildTaxCreditCents ?? 0,
    f.educationRefundableCreditCents ?? 0,
    f.netPremiumTaxCreditCents ?? 0,
  ]);
  return Math.max(0, sumSafeCents([f.totalTaxCents, -extraTaxes, -refundableCredits]));
}

export function alPyNrDeductionLines(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency: StateResidency | undefined,
  partYear: boolean,
): {
  alIncome: number;
  deduction: number;
  fedTaxDeduction: number;
  personalExemption: number;
  dependentExemption: number;
  totalDeductions: number;
  itemized: boolean;
} {
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const alIncome = stateLineCents(s, "AL Income") ?? residency?.stateSourceIncomeCents ?? s.taxableIncomeCents;
  const totalDeductions = stateLineCents(s, "Deductions") ?? Math.max(0, sumSafeCents([alIncome, -s.taxableIncomeCents]));
  const alStatus = isQss(input) ? "hoh" : (input.filingStatus ?? "single");
  const fullPersonal = alStatus === "single" || alStatus === "mfs" ? 150_000 : 300_000;
  const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const perDep = r.federal.agiCents <= 5_000_000 ? 100_000 : r.federal.agiCents <= 10_000_000 ? 50_000 : 30_000;
  const fullDependent = depCount * perDep;
  const personalExemption = partYear ? fullPersonal : apportionedCentsByRatio(fullPersonal, ratio);
  const dependentExemption = partYear ? fullDependent : apportionedCentsByRatio(fullDependent, ratio);
  const fedTaxDeduction = Math.min(
    Math.max(0, sumSafeCents([totalDeductions, -personalExemption, -dependentExemption])),
    apportionedCentsByRatio(alFullFedTaxDeductionCents(r), ratio),
  );
  const deduction = Math.max(0, sumSafeCents([totalDeductions, -fedTaxDeduction, -personalExemption, -dependentExemption]));
  const stdExpected = partYear
    ? alPhasedStdDeductionCents(r.federal.agiCents, alStatus)
    : apportionedCentsByRatio(alPhasedStdDeductionCents(r.federal.agiCents, alStatus), ratio);
  const itemized = Math.abs(deduction - stdExpected) > 100;
  return { alIncome, deduction, fedTaxDeduction, personalExemption, dependentExemption, totalDeductions, itemized };
}

export function ok511NrDeductionLines(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
): { fullTaxable: number; okAgi: number; deduction: number; exemptionCount: number; exemptions: number; totalDeductions: number } {
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const okAgi = pynrAllSourcesIncomeCents(s, r);
  const federalAgi = r.federal.agiCents;
  const joint = isJoint(input);
  const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const baseFilers = joint ? 2 : 1;
  const seniorLimits: Record<string, number> = { single: 1_500_000, mfj: 2_500_000, hoh: 1_900_000, mfs: 1_250_000 };
  const statusKey = input.filingStatus ?? "single";
  const primaryLimit = statusKey === "mfj" && !joint ? 1_500_000 : (seniorLimits[statusKey] ?? 1_500_000);
  const seniorSpecial =
    (isPrimaryAtLeastAge(input, 65) && federalAgi <= primaryLimit ? 1 : 0) +
    (joint && isSpouseAtLeastAge(input, 65) && federalAgi <= 2_500_000 ? 1 : 0);
  const blind = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const exemptionCount = baseFilers + depCount + seniorSpecial + blind;
  const statutoryExemptions = exemptionCount * 100_000;
  const stdTable: Record<string, number> = { single: 635_000, mfj: 1_270_000, hoh: 935_000, mfs: 635_000 };
  const statutoryStd = stdTable[statusKey] ?? 635_000;
  if (fullTaxable <= 0) {
    return {
      fullTaxable,
      okAgi,
      deduction: statutoryStd,
      exemptionCount,
      exemptions: statutoryExemptions,
      totalDeductions: sumSafeCents([statutoryStd, statutoryExemptions]),
    };
  }
  const totalDeductions = Math.max(0, sumSafeCents([okAgi, -fullTaxable]));
  const exemptions = Math.min(totalDeductions, statutoryExemptions);
  const deduction = Math.max(0, sumSafeCents([totalDeductions, -exemptions]));
  return { fullTaxable, okAgi, deduction, exemptionCount, exemptions, totalDeductions };
}
