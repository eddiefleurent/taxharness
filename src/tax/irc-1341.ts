import { calculateScheduleDTaxWorksheet } from "./brackets.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Irc1341RepaymentInput, TaxReturnInput } from "./core/schemas.js";
import type { Section501c18dResult } from "./core/w2-box12-evidence.js";
import { calculateScheduleJ, type ScheduleFResult, type ScheduleJCurrentYearGains, type ScheduleJResult } from "./farm-schedule.js";
import type { ClergyTaxResult, PublicSafety402lResult } from "./occupation-rules.js";
import type { ScheduleALine16Extras } from "./schedule-a.js";
import type { Form2106Result, Form3903Result, LegalFeeAdjustmentsResult } from "./special-adjustments.js";
import type { StatutoryExclusionsResult } from "./statutory-exclusions.js";

export const IRC_1341_THRESHOLD_CENTS = 300_000;

type Irc1341Method = "none" | "deduction" | "credit";

export interface Irc1341Result {
  repaidAmountCents: number;
  priorYearTaxReductionCents: number;
  deductionTaxSavingsCents: number;
  method: Irc1341Method;
  scheduleALine16DeductionCents: number;
  schedule3Line13zCreditCents: number;
  taxBenefitCents: number;
  description: string;
}

export function evaluateIrc1341(
  input: Irc1341RepaymentInput | undefined,
  baselineIncomeTaxCents: number,
  deductionPathIncomeTaxCents: number,
  math: LineMath,
): { result: Irc1341Result; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const repaidAmountCents = math.line(input.repaidAmountCents);
  const priorYearTaxReductionCents = math.line(input.priorYearTaxReductionCents);
  if (repaidAmountCents === 0 && priorYearTaxReductionCents === 0) return undefined;

  const description = input.description?.trim() || "IRC 1341 claim-of-right repayment";
  const warnings: EngineWarning[] = [];
  if (repaidAmountCents <= IRC_1341_THRESHOLD_CENTS) {
    warnings.push({
      code: "IRC_1341_BELOW_THRESHOLD",
      message: `Claim-of-right repayment (${formatUsd(repaidAmountCents)}) does not exceed the $3,000 threshold required for IRC 1341 relief.`,
    });
    return {
      result: {
        repaidAmountCents,
        priorYearTaxReductionCents,
        deductionTaxSavingsCents: 0,
        method: "none",
        scheduleALine16DeductionCents: 0,
        schedule3Line13zCreditCents: 0,
        taxBenefitCents: 0,
        description,
      },
      warnings,
    };
  }

  const deductionTaxSavingsCents = Math.max(0, sumSafeCents([baselineIncomeTaxCents, -deductionPathIncomeTaxCents]));
  const chooseCredit = priorYearTaxReductionCents >= deductionTaxSavingsCents && priorYearTaxReductionCents > 0;
  if (chooseCredit) {
    warnings.push({
      code: "IRC_1341_CREDIT_SELECTED",
      message: `IRC 1341 refundable credit on Schedule 3, line 13b (${formatUsd(priorYearTaxReductionCents)}) beats the Schedule A, line 16 deduction tax savings (${formatUsd(deductionTaxSavingsCents)}) and was selected automatically.`,
    });
    return {
      result: {
        repaidAmountCents,
        priorYearTaxReductionCents,
        deductionTaxSavingsCents,
        method: "credit",
        scheduleALine16DeductionCents: 0,
        schedule3Line13zCreditCents: priorYearTaxReductionCents,
        taxBenefitCents: priorYearTaxReductionCents,
        description,
      },
      warnings,
    };
  }

  warnings.push({
    code: "IRC_1341_DEDUCTION_SELECTED",
    message: `IRC 1341 Schedule A, line 16 deduction (${formatUsd(repaidAmountCents)}, tax savings ${formatUsd(deductionTaxSavingsCents)}) beats the Schedule 3, line 13b credit (${formatUsd(priorYearTaxReductionCents)}) and was selected automatically.`,
  });
  return {
    result: {
      repaidAmountCents,
      priorYearTaxReductionCents,
      deductionTaxSavingsCents,
      method: "deduction",
      scheduleALine16DeductionCents: repaidAmountCents,
      schedule3Line13zCreditCents: 0,
      taxBenefitCents: deductionTaxSavingsCents,
      description,
    },
    warnings,
  };
}

interface DeductionsPathResult {
  deductionCents: number;
  obbbDeductionsCents: number;
  qbiDeductionCents: number;
  netCapitalGainCents: number;
  scheduleDLine10Cents?: number;
  unrecapturedSection1250GainCents: number;
  rate28GainCents: number;
}

export function resolveDeductionsWithIrc1341<TDed extends DeductionsPathResult>(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  agiCents: number,
  baseLine16Extras: ScheduleALine16Extras,
  runDeductions: (extras: ScheduleALine16Extras) => TDed,
) {
  const baseDed = runDeductions(baseLine16Extras);
  const warnings: EngineWarning[] = [];
  let ded = baseDed;
  let irc1341: Irc1341Result | undefined;

  if (input.irc1341Repayment) {
    const taxFor = (d: DeductionsPathResult) => {
      const taxableBeforeQbiCents = sumSafeCents([agiCents, -d.deductionCents, -d.obbbDeductionsCents]);
      const taxableIncomeCents = Math.max(0, sumSafeCents([taxableBeforeQbiCents, -d.qbiDeductionCents]));
      return calculateScheduleDTaxWorksheet(
        taxableIncomeCents,
        d.netCapitalGainCents,
        d.unrecapturedSection1250GainCents,
        params,
        input.roundingMode,
        d.rate28GainCents,
        d.scheduleDLine10Cents,
      ).incomeTaxCents;
    };
    const repaidCents = math.line(input.irc1341Repayment.repaidAmountCents);
    const dedPath =
      repaidCents > IRC_1341_THRESHOLD_CENTS ? runDeductions({ ...baseLine16Extras, irc1341DeductionCents: repaidCents }) : baseDed;
    const eval1341 = evaluateIrc1341(input.irc1341Repayment, taxFor(baseDed), taxFor(dedPath), math);
    if (eval1341) {
      irc1341 = eval1341.result;
      warnings.push(...eval1341.warnings);
      if (irc1341.method === "deduction") ded = dedPath;
    }
  }

  return { ded, irc1341, warnings };
}

export function applyScheduleJTax(
  scheduleJInput: TaxReturnInput["scheduleJ"],
  taxableIncomeCents: number,
  baseTax: { ordinaryTaxCents: number; preferentialTaxCents: number; incomeTaxCents: number },
  params: ReturnTaxParams,
  roundingMode: TaxReturnInput["roundingMode"],
  math: LineMath,
  currentYearGains?: ScheduleJCurrentYearGains,
) {
  const scheduleJEval = calculateScheduleJ(
    scheduleJInput,
    taxableIncomeCents,
    baseTax.incomeTaxCents,
    params,
    roundingMode,
    math,
    currentYearGains,
  );
  const scheduleJ = scheduleJEval?.result;
  const incomeTaxCents = scheduleJ?.applied ? scheduleJ.line23ScheduleJTaxCents : baseTax.incomeTaxCents;
  const preferentialTaxCents = Math.min(incomeTaxCents, baseTax.preferentialTaxCents);
  const ordinaryTaxCents = sumSafeCents([incomeTaxCents, -preferentialTaxCents]);
  return { scheduleJ, ordinaryTaxCents, preferentialTaxCents, incomeTaxCents, warnings: scheduleJEval?.warnings ?? [] };
}

export function specialCasesFederalFields(
  sources: {
    publicSafety402l?: PublicSafety402lResult;
    clergyTax?: ClergyTaxResult;
    scheduleF?: ScheduleFResult;
    statutoryExclusions?: StatutoryExclusionsResult;
  },
  adj: {
    form2106?: Form2106Result;
    form3903?: Form3903Result;
    legalFeeAdjustments?: LegalFeeAdjustmentsResult;
    section501c18d?: Section501c18dResult;
  },
  irc1341?: Irc1341Result,
  scheduleJ?: ScheduleJResult,
) {
  return {
    ...(sources.publicSafety402l && { publicSafety402l: sources.publicSafety402l }),
    ...(sources.clergyTax && { clergyTax: sources.clergyTax }),
    ...(sources.scheduleF && { scheduleF: sources.scheduleF }),
    ...(sources.statutoryExclusions && { statutoryExclusions: sources.statutoryExclusions }),
    ...(adj.form2106 && { form2106: adj.form2106 }),
    ...(adj.form3903 && { form3903: adj.form3903 }),
    ...(adj.legalFeeAdjustments && { legalFeeAdjustments: adj.legalFeeAdjustments }),
    ...(adj.section501c18d && { section501c18d: adj.section501c18d }),
    ...(irc1341 && { irc1341 }),
    ...(scheduleJ && { scheduleJ }),
  };
}
