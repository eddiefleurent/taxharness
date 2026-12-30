import { calculateScheduleDTaxWorksheet, computeScheduleBracketTax } from "./brackets.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { Form2210Input, Form2210ScheduleAIInput } from "./core/schemas-form-2210.js";
import { federalStandardDeductionFor } from "./core/standard-deduction.js";

const SCHEDULE_AI_FACTORS: readonly (readonly [bigint, bigint])[] = [
  [4n, 1n],
  [24n, 10n],
  [3n, 2n],
  [1n, 1n],
];

const PART_II_PRORATION_FACTORS: readonly (readonly [bigint, bigint])[] = [
  [1n, 4n],
  [5n, 12n],
  [2n, 3n],
  [1n, 1n],
];

const PART_II_SS_ANNUALIZATION: readonly (readonly [bigint, bigint])[] = [
  [496n, 1000n],
  [2976n, 10000n],
  [186n, 1000n],
  [124n, 1000n],
];

const PART_II_MEDICARE_ANNUALIZATION: readonly (readonly [bigint, bigint])[] = [
  [116n, 1000n],
  [696n, 10000n],
  [435n, 10000n],
  [29n, 1000n],
];

const SE_TAX_ANNUAL_THRESHOLD_CENTS = 400_00;

export interface Form2210ScheduleAIContext {
  spouseItemizes?: boolean;
  standardDeductionCents?: number;
  useItemized?: boolean;
  itemizedDeductionsCents?: number;
  qbiDeductionCents?: number;
  schedule1ADeductionsCents?: number;
  preferentialIncomeCents?: number;
  seTaxCents?: number;
  amtCents?: number;
  niitCents?: number;
  additionalMedicareTaxCents?: number;
  otherTaxesCents?: number;
  creditsCents?: number;
}

export interface Form2210ScheduleAILines {
  line1PeriodAgiCents: number[];
  line3AnnualizedIncomeCents: number[];
  line4ItemizedDeductionsCents: number[];
  line6AnnualizedItemizedCents: number[];
  line7StandardDeductionCents: number[];
  line8LargerDeductionCents: number[];
  line9QbiAndSchedule1ACents: number[];
  line10TotalDeductionsCents: number[];
  line11IncomeLessDeductionsCents: number[];
  line12ExemptionCents: number[];
  line13TaxableIncomeCents: number[];
  line14IncomeTaxCents: number[];
  line15SelfEmploymentTaxCents: number[];
  line16OtherTaxesCents: number[];
  line17TotalTaxCents: number[];
  line18CreditsCents: number[];
  line19AnnualizedTaxCents: number[];
  line28NetSeEarningsCents: number[];
  line29ProratedSsLimitCents: number[];
  line30ActualSsWagesCents: number[];
  line31RemainingSsLimitCents: number[];
  line33AnnualizedSsTaxCents: number[];
  line35AnnualizedMedicareTaxCents: number[];
  line36AnnualizedSeTaxCents: number[];
}

export interface Form2210ScheduleAIResult {
  annualizedIncomeCents: number[];
  annualizedTaxCents: number[];
  lines?: Form2210ScheduleAILines;
  componentsIncomplete?: true;
}

function periodValue(values: readonly number[] | undefined, index: number, math: LineMath): number {
  const raw = values?.[index];
  return raw === undefined ? 0 : math.line(raw);
}

function resolveScheduleAIStandardDeductionCents(
  params: ReturnTaxParams,
  context: Form2210ScheduleAIContext | undefined,
  math: LineMath,
): number {
  if (params.federal.spouseItemizingForcesItemized && context?.spouseItemizes === true) {
    return 0;
  }
  const base = context?.standardDeductionCents ?? params.federal.standardDeductionCents;
  return math.line(base);
}

function hasMissingScheduleAIComponents(
  detail: Form2210ScheduleAIInput | undefined,
  context: Form2210ScheduleAIContext | undefined,
): boolean {
  if (!context) return false;
  if (context.useItemized === true && (context.itemizedDeductionsCents ?? 0) > 0 && !detail?.itemizedDeductionsCents) return true;
  if ((context.qbiDeductionCents ?? 0) > 0 && !detail?.qbiDeductionCents) return true;
  if ((context.schedule1ADeductionsCents ?? 0) > 0 && !detail?.schedule1ADeductionsCents) return true;
  if ((context.preferentialIncomeCents ?? 0) > 0 && !detail?.qualifiedDividendsCents && !detail?.netCapitalGainCents) return true;
  if ((context.seTaxCents ?? 0) > 0 && !detail?.periodNetSeEarningsCents) return true;
  if ((context.amtCents ?? 0) > 0 && !detail?.annualizedAmtCents) return true;
  if ((context.niitCents ?? 0) > 0 && !detail?.annualizedNiitCents) return true;
  if ((context.additionalMedicareTaxCents ?? 0) > 0 && !detail?.annualizedAdditionalMedicareTaxCents) return true;
  if ((context.otherTaxesCents ?? 0) > 0 && !detail?.annualizedOtherTaxesCents) return true;
  if ((context.creditsCents ?? 0) > 0 && !detail?.annualizedCreditsCents) return true;
  return false;
}

function buildForm2210ScheduleAIContext(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  summary: {
    wagesCents: number;
    scheduleCNetProfitCents: number;
    deductibleHalfSeTaxCents: number;
    useItemized: boolean;
    deductionCents: number;
    qbiDeductionCents: number;
    obbbDeductionsCents: number;
    netCapitalGainCents: number;
    seTaxCents: number;
    amtCents: number;
    niitCents: number;
    additionalMedicareTaxCents: number;
    otherTaxesCents: number;
    creditsCents: number;
  },
): Form2210ScheduleAIContext {
  const standardDeductionCents = federalStandardDeductionFor(
    {
      ...input,
      w2WagesCents: summary.wagesCents,
      scheduleCNetProfitCents: summary.scheduleCNetProfitCents,
      spouseScheduleCNetProfitCents: 0,
      scheduleCOwner: "primary",
      deductibleHalfSeTaxCents: summary.deductibleHalfSeTaxCents,
    },
    params,
  );
  return {
    spouseItemizes: input.spouseItemizes === true,
    standardDeductionCents,
    useItemized: summary.useItemized,
    itemizedDeductionsCents: summary.useItemized ? summary.deductionCents : 0,
    qbiDeductionCents: summary.qbiDeductionCents,
    schedule1ADeductionsCents: summary.obbbDeductionsCents,
    preferentialIncomeCents: summary.netCapitalGainCents,
    seTaxCents: summary.seTaxCents,
    amtCents: summary.amtCents,
    niitCents: summary.niitCents,
    additionalMedicareTaxCents: summary.additionalMedicareTaxCents,
    otherTaxesCents: summary.otherTaxesCents,
    creditsCents: summary.creditsCents,
  };
}

export function buildReturnForm2210Inputs(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  a: {
    totalTaxCents: number;
    additionalChildTaxCreditCents: number;
    excessSocialSecurityCreditCents: number;
    otherRefundableCreditsCents: number;
    totalWithheldCents: number;
    estimatedPaymentsCents: number;
    wagesCents: number;
    scheduleCNetProfitCents: number;
    deductibleHalfSeTaxCents: number;
    useItemized: boolean;
    deductionCents: number;
    qbiDeductionCents: number;
    obbbDeductionsCents: number;
    netCapitalGainCents: number;
    seTaxCents: number;
    amtCents: number;
    niitCents: number;
    additionalMedicareTaxCents: number;
    otherTaxesCents: number;
    finalIncomeTaxCents: number;
    excessAptcRepaymentCents: number;
    federalIncomeTaxAfterCreditsCents: number;
  },
) {
  const nonRefCreditsCents = Math.max(
    0,
    sumSafeCents([a.finalIncomeTaxCents, a.amtCents, a.excessAptcRepaymentCents, -a.federalIncomeTaxAfterCreditsCents]),
  );
  const creditsCents = sumSafeCents([nonRefCreditsCents, a.additionalChildTaxCreditCents, a.otherRefundableCreditsCents]);
  return {
    totalTaxCents: a.totalTaxCents,
    additionalChildTaxCreditCents: a.additionalChildTaxCreditCents,
    excessSocialSecurityCreditCents: a.excessSocialSecurityCreditCents,
    otherRefundableCreditsCents: a.otherRefundableCreditsCents,
    totalWithheldCents: a.totalWithheldCents,
    estimatedPaymentsCents: a.estimatedPaymentsCents,
    scheduleAIContext: buildForm2210ScheduleAIContext(input, params, { ...a, creditsCents }),
  };
}

export function scheduleAIContextFromResult(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  federal: {
    wagesCents: number;
    scheduleCNetProfitCents: number;
    deductibleHalfSeTaxCents: number;
    deductionUsed: "standard" | "itemized";
    deductionCents: number;
    qbiDeductionCents: number;
    obbbDeductionsCents: number;
    taxEvaluatedPreferentialWorksheet?: boolean;
    qualifiedDividendsCents: number;
    scheduleD: { allowableCapitalGainLossCents: number };
    seTaxCents: number;
    amtCents: number;
    niitCents: number;
    additionalMedicareTaxCents: number;
  },
  otherTaxesCents: number,
  creditsCents: number,
): Form2210ScheduleAIContext {
  return buildForm2210ScheduleAIContext(input, params, {
    wagesCents: federal.wagesCents,
    scheduleCNetProfitCents: federal.scheduleCNetProfitCents,
    deductibleHalfSeTaxCents: federal.deductibleHalfSeTaxCents,
    useItemized: federal.deductionUsed === "itemized",
    deductionCents: federal.deductionCents,
    qbiDeductionCents: federal.qbiDeductionCents,
    obbbDeductionsCents: federal.obbbDeductionsCents,
    netCapitalGainCents: federal.taxEvaluatedPreferentialWorksheet
      ? sumSafeCents([federal.qualifiedDividendsCents, Math.max(0, federal.scheduleD.allowableCapitalGainLossCents)])
      : 0,
    seTaxCents: federal.seTaxCents,
    amtCents: federal.amtCents,
    niitCents: federal.niitCents,
    additionalMedicareTaxCents: federal.additionalMedicareTaxCents,
    otherTaxesCents,
    creditsCents,
  });
}

export function computeScheduleAI(
  input: Form2210Input,
  params: ReturnTaxParams,
  math: LineMath,
  context?: Form2210ScheduleAIContext,
): Form2210ScheduleAIResult | undefined {
  const detail = input.scheduleAI;
  const periodAgi = detail?.periodAgiCents ?? input.quarterlyAnnualizedIncomeCents;
  if (periodAgi === undefined) return undefined;

  const roundingMode = math.wholeDollar ? "wholeDollar" : "cents";
  const standardDeductionCents = resolveScheduleAIStandardDeductionCents(params, context, math);
  const lines: Form2210ScheduleAILines = {
    line1PeriodAgiCents: [],
    line3AnnualizedIncomeCents: [],
    line4ItemizedDeductionsCents: [],
    line6AnnualizedItemizedCents: [],
    line7StandardDeductionCents: [],
    line8LargerDeductionCents: [],
    line9QbiAndSchedule1ACents: [],
    line10TotalDeductionsCents: [],
    line11IncomeLessDeductionsCents: [],
    line12ExemptionCents: [],
    line13TaxableIncomeCents: [],
    line14IncomeTaxCents: [],
    line15SelfEmploymentTaxCents: [],
    line16OtherTaxesCents: [],
    line17TotalTaxCents: [],
    line18CreditsCents: [],
    line19AnnualizedTaxCents: [],
    line28NetSeEarningsCents: [],
    line29ProratedSsLimitCents: [],
    line30ActualSsWagesCents: [],
    line31RemainingSsLimitCents: [],
    line33AnnualizedSsTaxCents: [],
    line35AnnualizedMedicareTaxCents: [],
    line36AnnualizedSeTaxCents: [],
  };

  for (let i = 0; i < periodAgi.length; i++) {
    const factor = SCHEDULE_AI_FACTORS[i];
    const proFactor = PART_II_PRORATION_FACTORS[i];
    const ssFactor = PART_II_SS_ANNUALIZATION[i];
    const medFactor = PART_II_MEDICARE_ANNUALIZATION[i];
    if (factor === undefined || proFactor === undefined || ssFactor === undefined || medFactor === undefined) {
      throw new Error(`Unexpected Schedule AI quarter: ${i}`);
    }
    const [num, den] = factor;
    const rawAgi = periodAgi[i];
    if (rawAgi === undefined) throw new Error(`Missing Schedule AI period AGI at index ${i}`);
    const line1 = math.line(rawAgi);
    const line3 = math.applyRationalRate(line1, num, den);
    const line4 = periodValue(detail?.itemizedDeductionsCents, i, math);
    const line6 = math.applyRationalRate(line4, num, den);
    const line7 = standardDeductionCents;
    const line8 = Math.max(line6, line7);
    const line9 = sumSafeCents([periodValue(detail?.qbiDeductionCents, i, math), periodValue(detail?.schedule1ADeductionsCents, i, math)]);
    const line10 = sumSafeCents([line8, line9]);
    const line11 = sumSafeCents([line3, -line10]);
    const line12 = 0;
    const line13 = Math.max(0, sumSafeCents([line11, -line12]));

    const periodQd = periodValue(detail?.qualifiedDividendsCents, i, math);
    const periodNcg = periodValue(detail?.netCapitalGainCents, i, math);
    const annualizedQd = math.applyRationalRate(periodQd, num, den);
    const annualizedNcg = math.applyRationalRate(periodNcg, num, den);
    const annualizedPreferential = sumSafeCents([annualizedQd, annualizedNcg]);
    const annualized1250 = math.applyRationalRate(periodValue(detail?.unrecapturedSection1250GainCents, i, math), num, den);
    const annualized28 = math.applyRationalRate(periodValue(detail?.rate28GainCents, i, math), num, den);
    const line14 =
      annualizedPreferential > 0
        ? calculateScheduleDTaxWorksheet(
            line13,
            annualizedPreferential,
            annualized1250,
            params,
            roundingMode,
            annualized28,
            annualizedNcg > 0 ? annualizedNcg : annualizedPreferential,
          ).incomeTaxCents
        : computeScheduleBracketTax(line13, params.federal.ordinaryBrackets, roundingMode);

    const line28 = periodValue(detail?.periodNetSeEarningsCents, i, math);
    const annualizedSeEarnings = math.applyRationalRate(line28, num, den);
    const [proNum, proDen] = proFactor;
    const line29 = math.applyRationalRate(params.federal.oasdiWageBaseCents, proNum, proDen);
    const line30 = periodValue(detail?.periodW2SocialSecurityWagesCents, i, math);
    const line31 = Math.max(0, sumSafeCents([line29, -line30]));
    const [ssNum, ssDen] = ssFactor;
    const [medNum, medDen] = medFactor;
    const hasSeTax = annualizedSeEarnings >= SE_TAX_ANNUAL_THRESHOLD_CENTS;
    const line33 = hasSeTax ? math.applyRationalRate(Math.min(line28, line31), ssNum, ssDen) : 0;
    const line35 = hasSeTax ? math.applyRationalRate(line28, medNum, medDen) : 0;
    const line36 = sumSafeCents([line33, line35]);

    const line15 = line36;
    const line16 = sumSafeCents([
      periodValue(detail?.annualizedAmtCents, i, math),
      periodValue(detail?.annualizedNiitCents, i, math),
      periodValue(detail?.annualizedAdditionalMedicareTaxCents, i, math),
      periodValue(detail?.annualizedOtherTaxesCents, i, math),
    ]);
    const line17 = sumSafeCents([line14, line15, line16]);
    const line18 = periodValue(detail?.annualizedCreditsCents, i, math);
    const line19 = Math.max(0, sumSafeCents([line17, -line18]));

    lines.line1PeriodAgiCents.push(line1);
    lines.line3AnnualizedIncomeCents.push(line3);
    lines.line4ItemizedDeductionsCents.push(line4);
    lines.line6AnnualizedItemizedCents.push(line6);
    lines.line7StandardDeductionCents.push(line7);
    lines.line8LargerDeductionCents.push(line8);
    lines.line9QbiAndSchedule1ACents.push(line9);
    lines.line10TotalDeductionsCents.push(line10);
    lines.line11IncomeLessDeductionsCents.push(line11);
    lines.line12ExemptionCents.push(line12);
    lines.line13TaxableIncomeCents.push(line13);
    lines.line14IncomeTaxCents.push(line14);
    lines.line15SelfEmploymentTaxCents.push(line15);
    lines.line16OtherTaxesCents.push(line16);
    lines.line17TotalTaxCents.push(line17);
    lines.line18CreditsCents.push(line18);
    lines.line19AnnualizedTaxCents.push(line19);
    lines.line28NetSeEarningsCents.push(line28);
    lines.line29ProratedSsLimitCents.push(line29);
    lines.line30ActualSsWagesCents.push(line30);
    lines.line31RemainingSsLimitCents.push(line31);
    lines.line33AnnualizedSsTaxCents.push(line33);
    lines.line35AnnualizedMedicareTaxCents.push(line35);
    lines.line36AnnualizedSeTaxCents.push(line36);
  }

  const componentsIncomplete = input.annualizedTaxCents === undefined && hasMissingScheduleAIComponents(detail, context);
  const includeLines = detail !== undefined || context !== undefined;
  return {
    annualizedIncomeCents: lines.line3AnnualizedIncomeCents,
    annualizedTaxCents: lines.line19AnnualizedTaxCents,
    ...(includeLines && { lines }),
    ...(componentsIncomplete && { componentsIncomplete: true }),
  };
}
