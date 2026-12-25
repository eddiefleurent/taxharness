import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { calculateScheduleF } from "../../farm-schedule.js";
import { federalSaltCapCents, federalStandardDeductionCents, isJointSpouseReturn } from "../brackets.js";
import { isQss } from "../joint-spouse.js";
import type { StateFederalContext } from "../types.js";

const CO_DEDUCTION_LIMIT: Record<FilingStatus, readonly [number, number, number]> = {
  single: [30_000, 12_000, 1_000],
  hoh: [30_000, 12_000, 1_000],
  mfs: [30_000, 12_000, 1_000],
  mfj: [60_000, 16_000, 2_000],
};

function hasActiveScheduleF(input: TaxReturnInput, math: LineMath): boolean {
  const farm = input.scheduleF;
  if (!farm) return false;
  const isJoint = isJointSpouseReturn(input);
  if (!isJoint && farm.owner === "spouse") return false;
  return calculateScheduleF(farm, isJoint, math) !== undefined;
}

function coStateIncomeTaxAddbackCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (federal.usedItemizedDeduction !== true || !input.scheduleA) return 0;
  const incomeTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalTaxesCents));
  const salesTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0));
  if (salesTaxCents > incomeTaxCents || incomeTaxCents <= 0) return 0;
  const realEstateCents = math.line(Math.max(0, input.scheduleA.realEstateTaxesCents ?? 0));
  const personalPropertyCents = math.line(Math.max(0, input.scheduleA.personalPropertyTaxesCents ?? 0));
  const totalSaltCents = sumSafeCents([incomeTaxCents, realEstateCents, personalPropertyCents]);
  const cappedSaltCents = Math.min(totalSaltCents, federalSaltCapCents(input, federal.agiCents, math));
  const statePortionCents = Math.max(0, sumSafeCents([cappedSaltCents, -realEstateCents, -personalPropertyCents]));
  const standardCents = federalStandardDeductionCents(input, federal);
  const excessOverStandardCents = Math.max(0, sumSafeCents([federal.deductionCents, -standardCents]));
  return Math.min(statePortionCents, excessOverStandardCents);
}

function coQbiAddbackCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const qbiCents = federal.qbiDeductionCents ?? 0;
  if (qbiCents <= 0) return 0;
  const thresholdCents = isJointSpouseReturn(input) ? d(1_000_000) : d(500_000);
  if (federal.agiCents <= thresholdCents) return 0;
  if (hasActiveScheduleF(input, math)) return 0;
  return qbiCents;
}

interface CoAdditions {
  overtimeAddbackCents: number;
  stateIncomeTaxAddbackCents: number;
  deductionAddbackCents: number;
  qbiAddbackCents: number;
}

export function computeCoAdditions(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): CoAdditions {
  const overtimeAddbackCents = input.taxYear >= 2026 ? (federal.overtimeDeductionCents ?? 0) : 0;
  const stateIncomeTaxAddbackCents = coStateIncomeTaxAddbackCents(input, federal, math);
  const deductionLimit =
    CO_DEDUCTION_LIMIT[isQss(input) ? "single" : input.filingStatus][input.taxYear === 2022 ? 0 : input.taxYear < 2026 ? 1 : 2];
  const deductionAddbackCents =
    federal.agiCents >= d(input.taxYear === 2022 ? 400_000 : 300_000) && (input.taxYear !== 2022 || federal.usedItemizedDeduction)
      ? Math.max(0, sumSafeCents([federal.deductionCents, -d(deductionLimit), -stateIncomeTaxAddbackCents]))
      : 0;
  const qbiAddbackCents = coQbiAddbackCents(input, federal, math);
  return { overtimeAddbackCents, stateIncomeTaxAddbackCents, deductionAddbackCents, qbiAddbackCents };
}
