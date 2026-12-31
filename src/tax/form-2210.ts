import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { expectDefined, formatUsd, sumSafeCents } from "./core/money.js";
import { FORM_2210_QUARTERLY_RATE_BPS, type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { Form2210Input } from "./core/schemas.js";
import { computeScheduleAI, type Form2210ScheduleAIContext, type Form2210ScheduleAIResult } from "./form-2210-schedule-ai.js";

export const FORM_2210_DE_MINIMIS_CENTS = 100_000;

export interface Form2210Inputs {
  totalTaxCents: number;
  additionalChildTaxCreditCents: number;
  otherRefundableCreditsCents?: number;
  excessSocialSecurityCreditCents: number;
  totalWithheldCents: number;
  estimatedPaymentsCents: number;
  scheduleAIContext?: Form2210ScheduleAIContext;
}

export interface Form2210Result {
  currentYearTaxCents: number;
  priorYearTaxCents: number;
  priorYearAgiCents: number;
  highIncomeAgiThresholdCents: number;
  priorYearSafeHarborPercent: 100 | 110;
  currentYearThresholdCents: number;
  priorYearThresholdCents: number;
  requiredAnnualPaymentCents: number;
  taxAfterWithholdingCents: number;
  totalPaidCents: number;
  deMinimisExempt: boolean;
  meetsCurrentYearSafeHarbor: boolean;
  meetsPriorYearSafeHarbor: boolean;
  safeHarborMet: boolean;
  shortfallCents: number;
  boxETriggered: boolean;
  installments?: Form2210Installment[];
  estimatedPenaltyCents?: number;
  letIrsCalculatePenalty?: true;
  scheduleAI?: Form2210ScheduleAIResult;
}

export { type Form2210ScheduleAILines, scheduleAIContextFromResult } from "./form-2210-schedule-ai.js";
export { FORM_2210_QUARTERLY_RATE_BPS };

function observedEmancipationDay(year: number): string {
  const weekday = new Date(Date.UTC(year, 3, 16)).getUTCDay();
  if (weekday === 6) return `${year}-04-15`;
  if (weekday === 0) return `${year}-04-17`;
  return `${year}-04-16`;
}

function mlkDayIso(year: number): string {
  const jan1Dow = new Date(Date.UTC(year, 0, 1)).getUTCDay();
  const firstMonday = 1 + ((8 - jan1Dow) % 7);
  const thirdMonday = firstMonday + 14;
  return `${year}-01-${String(thirdMonday).padStart(2, "0")}`;
}

function shiftToBusinessDay(date: string): string {
  let cursor = Date.parse(`${date}T00:00:00Z`);
  for (;;) {
    const iso = new Date(cursor).toISOString().slice(0, 10);
    const dow = new Date(cursor).getUTCDay();
    const year = Number(iso.slice(0, 4));
    if (dow >= 1 && dow <= 5 && iso !== observedEmancipationDay(year) && iso !== mlkDayIso(year)) return iso;
    cursor += 86_400_000;
  }
}

export function form2210InstallmentDueDatesForYear(taxYear: number): [string, string, string, string] {
  return [
    shiftToBusinessDay(`${taxYear}-04-15`),
    shiftToBusinessDay(`${taxYear}-06-15`),
    shiftToBusinessDay(`${taxYear}-09-15`),
    shiftToBusinessDay(`${taxYear + 1}-01-15`),
  ];
}

function form2210RatePeriodsForYear(taxYear: number): { startDate: string; annualRateBasisPoints: number }[] {
  const rates = FORM_2210_QUARTERLY_RATE_BPS[taxYear];
  if (rates === undefined) throw new Error(`Missing Form 2210 interest rates for tax year ${taxYear}`);
  const nextRates = FORM_2210_QUARTERLY_RATE_BPS[taxYear + 1];
  return [
    { startDate: `${taxYear}-01-01`, annualRateBasisPoints: rates[0] },
    { startDate: `${taxYear}-04-01`, annualRateBasisPoints: rates[1] },
    { startDate: `${taxYear}-07-01`, annualRateBasisPoints: rates[2] },
    { startDate: `${taxYear}-10-01`, annualRateBasisPoints: rates[3] },
    { startDate: `${taxYear + 1}-01-01`, annualRateBasisPoints: nextRates ? nextRates[0] : rates[3] },
  ];
}

interface Form2210Installment {
  requiredCents: number;
  paidCents: number;
  underpaymentCents: number;
}

const INSTALLMENTS = [0, 1, 2, 3] as const;
const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

export function form2210EstimatedPaymentsCents(input: Form2210Input | undefined): number | undefined {
  if (input?.penaltyTiming) {
    return sumSafeCents(input.penaltyTiming.estimatedPayments.map(({ amountCents }) => amountCents));
  }
  return input?.quarterlyEstimatedPaymentsCents && sumSafeCents(input.quarterlyEstimatedPaymentsCents);
}

function estimatePenalty(
  timing: ResolvedPenaltyTiming,
  required: readonly Form2210Installment[],
  withholding: readonly number[],
  taxYear: number,
  { line, roundRational }: LineMath,
): number {
  const endDate = Math.min(day(timing.asOfDate), day(`${taxYear + 1}-04-15`));
  const dueDates = timing.installmentDueDates.map(day);
  const ratePeriods = new Map(timing.ratePeriods.map((period) => [day(period.startDate), period.annualRateBasisPoints]));
  const events = new Map<number, number>();
  const addEvent = (date: number, cents: number) => events.set(date, sumSafeCents([events.get(date) ?? 0, cents]));
  for (const i of INSTALLMENTS) {
    const dueDate = dueDates[i];
    if (dueDate === undefined) continue;
    const requiredCents = expectDefined(required[i]).requiredCents;
    const withheldCents = expectDefined(withholding[i]);
    addEvent(dueDate, sumSafeCents([requiredCents, -withheldCents]));
  }
  for (const payment of timing.estimatedPayments) addEvent(day(payment.date), -line(payment.amountCents));
  for (const date of ratePeriods.keys()) addEvent(date, 0);
  const nextYear = day(`${taxYear + 1}-01-01`);
  addEvent(nextYear, 0);
  addEvent(endDate, 0);
  const dates = [...events.keys()].filter((date) => date <= endDate).sort((a, b) => a - b);
  const yearDays = nextYear - day(`${taxYear}-01-01`);
  const followingYearDays = day(`${taxYear + 2}-01-01`) - nextYear;
  const commonDays = BigInt(yearDays * followingYearDays);
  let outstandingCents = 0;
  let weightedCents = 0n;
  let rate = 0;
  for (const [i, date] of dates.entries()) {
    outstandingCents = sumSafeCents([outstandingCents, expectDefined(events.get(date))]);
    const days = (dates[i + 1] ?? date) - date;
    rate = ratePeriods.get(date) ?? rate;
    const daysInYear = date < nextYear ? yearDays : followingYearDays;
    weightedCents += BigInt(Math.max(0, outstandingCents)) * BigInt(days) * BigInt(rate) * (commonDays / BigInt(daysInYear));
  }
  return roundRational(weightedCents, commonDays * 10_000n);
}

type ResolvedPenaltyTiming = {
  installmentDueDates: readonly [string, string, string, string];
  estimatedPayments: { date: string; amountCents: number }[];
  ratePeriods: { startDate: string; annualRateBasisPoints: number }[];
  asOfDate: string;
};

function resolvePenaltyTiming(timing: NonNullable<Form2210Input["penaltyTiming"]>, taxYear: number): ResolvedPenaltyTiming {
  return {
    installmentDueDates: timing.installmentDueDates ?? form2210InstallmentDueDatesForYear(taxYear),
    estimatedPayments: timing.estimatedPayments,
    ratePeriods: timing.ratePeriods ?? form2210RatePeriodsForYear(taxYear),
    asOfDate: timing.asOfDate,
  };
}

function calculateInstallments(
  input: Form2210Input,
  requiredAnnualPaymentCents: number,
  values: Form2210Inputs,
  math: LineMath,
  taxYear: number,
) {
  const { line, applyRationalRate } = math;
  const timing = input.penaltyTiming ? resolvePenaltyTiming(input.penaltyTiming, taxYear) : undefined;
  let estimated: readonly number[] | undefined = input.quarterlyEstimatedPaymentsCents;
  if (timing) {
    estimated = INSTALLMENTS.map((i) =>
      sumSafeCents(
        timing.estimatedPayments
          .filter(({ date }) => date <= timing.installmentDueDates[i] && (i === 0 || date > (timing.installmentDueDates[i - 1] ?? "")))
          .map(({ amountCents }) => line(amountCents)),
      ),
    );
  }
  if (!estimated && (values.estimatedPaymentsCents > 0 || (!input.quarterlyWithholdingCents && !input.annualizedTaxCents))) {
    return undefined;
  }

  const withholdings = sumSafeCents([values.totalWithheldCents, values.excessSocialSecurityCreditCents]);
  let requiredToDateCents = 0;
  let paidToDateCents = 0;
  const detailedWithholding = input.quarterlyWithholdingCents;
  const withholdingMismatch = detailedWithholding !== undefined && line(sumSafeCents(detailedWithholding)) !== values.totalWithheldCents;
  const roundedQuarters = detailedWithholding && !withholdingMismatch ? detailedWithholding.map(line) : undefined;
  const roundingResidual = roundedQuarters ? sumSafeCents([values.totalWithheldCents, -sumSafeCents(roundedQuarters)]) : 0;
  const withheld = INSTALLMENTS.map((i) =>
    roundedQuarters
      ? sumSafeCents([
          expectDefined(roundedQuarters[i]),
          i === 3 ? roundingResidual : 0,
          applyRationalRate(values.excessSocialSecurityCreditCents, BigInt(i + 1), 4n),
          -applyRationalRate(values.excessSocialSecurityCreditCents, BigInt(i), 4n),
        ])
      : sumSafeCents([applyRationalRate(withholdings, BigInt(i + 1), 4n), -applyRationalRate(withholdings, BigInt(i), 4n)]),
  );
  const installments = INSTALLMENTS.map((i) => {
    const quarter = BigInt(i + 1);
    const regularCumulativeCents = applyRationalRate(requiredAnnualPaymentCents, quarter, 4n);
    const aiCumulativeCents = input.annualizedTaxCents
      ? applyRationalRate(line(input.annualizedTaxCents[i]), 9n * quarter, 40n)
      : regularCumulativeCents;
    const requiredCents = Math.max(0, sumSafeCents([Math.min(regularCumulativeCents, aiCumulativeCents), -requiredToDateCents]));
    const paidCents = sumSafeCents([expectDefined(withheld[i]), line(estimated?.[i] ?? 0)]);
    requiredToDateCents = sumSafeCents([requiredToDateCents, requiredCents]);
    paidToDateCents = sumSafeCents([paidToDateCents, paidCents]);
    return { requiredCents, paidCents, underpaymentCents: Math.max(0, requiredToDateCents - paidToDateCents) };
  });
  return { installments, withheld, withholdingMismatch };
}

interface Form2210Evaluation {
  result: Form2210Result;
  warnings: EngineWarning[];
}

export function evaluateForm2210SafeHarbor(
  input: Form2210Input | undefined,
  values: Form2210Inputs,
  params: ReturnTaxParams,
  math: LineMath,
): Form2210Evaluation | undefined {
  if (!input || input.priorYearTaxCents === undefined) return undefined;
  const { line, applyRate, applyRationalRate } = math;

  const currentYearTaxCents = Math.max(
    0,
    sumSafeCents([values.totalTaxCents, -values.additionalChildTaxCreditCents, -(values.otherRefundableCreditsCents ?? 0)]),
  );
  const priorParams = input.priorYearFilingStatus ? taxParamsFor(params.taxYear, input.priorYearFilingStatus) : params;
  const jointSeparateChange = params.includesSpouseWages !== priorParams.includesSpouseWages;
  const rawPriorYearTaxCents = line(input.priorYearTaxCents);
  const priorYearTaxCents =
    priorParams.includesSpouseWages && !params.includesSpouseWages
      ? input.priorYearJointTaxAllocationRatio !== undefined
        ? applyRate(rawPriorYearTaxCents, input.priorYearJointTaxAllocationRatio)
        : rawPriorYearTaxCents
      : !priorParams.includesSpouseWages && params.includesSpouseWages
        ? sumSafeCents([rawPriorYearTaxCents, line(input.priorYearSpouseSeparateTaxCents ?? 0)])
        : rawPriorYearTaxCents;
  const priorYearAgiCents = line(input.priorYearAgiCents ?? 0);
  const highIncomeAgiThresholdCents = params.federal.form2210HighIncomeAgiThresholdCents;
  const highIncomePriorYear = priorYearAgiCents > highIncomeAgiThresholdCents;
  const priorYearSafeHarborPercent: 100 | 110 = highIncomePriorYear ? 110 : 100;

  const currentYearThresholdCents = applyRationalRate(currentYearTaxCents, 9n, 10n);
  const priorYearThresholdCents = highIncomePriorYear ? applyRationalRate(priorYearTaxCents, 11n, 10n) : priorYearTaxCents;
  const boxETriggered = jointSeparateChange && priorYearThresholdCents < currentYearThresholdCents;
  const requiredAnnualPaymentCents = Math.min(currentYearThresholdCents, priorYearThresholdCents);

  const withholdingCents = sumSafeCents([values.totalWithheldCents, values.excessSocialSecurityCreditCents]);
  const taxAfterWithholdingCents = Math.max(0, sumSafeCents([currentYearTaxCents, -withholdingCents]));
  const deMinimisExempt = taxAfterWithholdingCents < FORM_2210_DE_MINIMIS_CENTS;
  const totalPaidCents = sumSafeCents([withholdingCents, values.estimatedPaymentsCents]);
  const meetsCurrentYearSafeHarbor = totalPaidCents >= currentYearThresholdCents;
  const meetsPriorYearSafeHarbor = totalPaidCents >= priorYearThresholdCents;
  const scheduleAI = computeScheduleAI(input, params, math, values.scheduleAIContext);
  let effectiveInput: Form2210Input = input;
  if (scheduleAI && !scheduleAI.componentsIncomplete && input.annualizedTaxCents === undefined) {
    const [q1 = 0, q2 = 0, q3 = 0, q4 = 0] = scheduleAI.annualizedTaxCents;
    effectiveInput = { ...input, annualizedTaxCents: [q1, q2, q3, q4] };
  }
  const quarterly = calculateInstallments(effectiveInput, requiredAnnualPaymentCents, values, math, params.taxYear);
  const installments = quarterly?.installments;
  const safeHarborMet =
    deMinimisExempt ||
    (installments
      ? installments.every((installment) => installment.underpaymentCents === 0)
      : meetsCurrentYearSafeHarbor || meetsPriorYearSafeHarbor);
  const estimatedPenaltyCents =
    input.penaltyTiming && quarterly
      ? deMinimisExempt
        ? 0
        : estimatePenalty(
            resolvePenaltyTiming(input.penaltyTiming, params.taxYear),
            quarterly.installments,
            quarterly.withheld,
            params.taxYear,
            math,
          )
      : undefined;
  const shortfallCents = deMinimisExempt ? 0 : Math.max(0, sumSafeCents([requiredAnnualPaymentCents, -totalPaidCents]));

  const warnings: EngineWarning[] = [];
  const form2210Target = { section: "review-section-tech" };
  if (!params.includesSpouseWages && priorParams.includesSpouseWages && input.priorYearJointTaxAllocationRatio === undefined) {
    warnings.push({
      code: "FORM_2210_BOX_E_ALLOCATION_ESTIMATE",
      message:
        "Prior year was filed jointly and this year is filed separately without a separate-tax allocation ratio. Form 2210 uses 100% of the prior joint tax; provide your separate-tax allocation ratio to allocate the prior joint tax.",
      target: form2210Target,
    });
  }
  if (quarterly?.withholdingMismatch) {
    warnings.push({
      code: "FORM_2210_WITHHOLDING_MISMATCH",
      message: "Quarterly withholding differs from total withholding on the return. Form 2210 uses four equal shares of the return total.",
      target: form2210Target,
    });
  }
  const withholdingCoversInstallments =
    !installments &&
    withholdingCents >= requiredAnnualPaymentCents &&
    (calculateInstallments(
      effectiveInput,
      requiredAnnualPaymentCents,
      { ...values, estimatedPaymentsCents: 0 },
      math,
      params.taxYear,
    )?.installments.every((installment) => installment.underpaymentCents === 0) ??
      true);
  if (!installments && !deMinimisExempt && !withholdingCoversInstallments) {
    warnings.push({
      code: "FORM_2210_ANNUAL_TOTALS_ONLY",
      message: "Form 2210 uses annual totals. Enter payments by installment to assess whether payments were timely.",
      target: form2210Target,
    });
  }
  if (!safeHarborMet) {
    warnings.push({
      code: "FORM_2210_SAFE_HARBOR_MISSED",
      message: installments
        ? "One or more Form 2210 installments were underpaid on their due dates. Review the estimated-tax penalty."
        : `Federal withholding and estimated payments fall ${formatUsd(shortfallCents)} below the Form 2210 required annual payment. Review the estimated-tax penalty.`,
      target: form2210Target,
    });
  }
  if (installments && !safeHarborMet && estimatedPenaltyCents === undefined) {
    warnings.push({
      code: "FORM_2210_PAYMENT_DATES_REQUIRED",
      message:
        "Enter dated payments to estimate the penalty on underpaid installments. IRS quarterly rates and installment due dates are applied automatically when not supplied.",
      target: form2210Target,
    });
  }
  if (scheduleAI?.componentsIncomplete) {
    warnings.push({
      code: "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED",
      message:
        "Form 2210 uses the regular method because Schedule AI is incomplete. Enter period AGI and applicable deductions, qualified dividends, capital gains including Section 1250 and 28% gains, self-employment earnings, Social Security wages, other taxes and credits, or supply precomputed annualizedTaxCents.",
      target: form2210Target,
    });
  }

  return {
    result: {
      currentYearTaxCents,
      priorYearTaxCents,
      priorYearAgiCents,
      highIncomeAgiThresholdCents,
      priorYearSafeHarborPercent,
      currentYearThresholdCents,
      priorYearThresholdCents,
      requiredAnnualPaymentCents,
      taxAfterWithholdingCents,
      totalPaidCents,
      deMinimisExempt,
      meetsCurrentYearSafeHarbor,
      meetsPriorYearSafeHarbor,
      safeHarborMet,
      shortfallCents,
      boxETriggered,
      ...(installments && { installments }),
      ...(estimatedPenaltyCents !== undefined && { estimatedPenaltyCents }),
      ...(input.letIrsCalculatePenalty === true && { letIrsCalculatePenalty: true }),
      ...(scheduleAI && { scheduleAI }),
    },
    warnings,
  };
}
