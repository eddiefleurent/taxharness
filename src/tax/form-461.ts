import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { NolCarryforwardResult } from "./nol-carryforward.js";

const FORM_461_ONE_LINE_TEST_FIRST_YEAR = 2024;

export interface Form461SourceAmounts {
  capitalCents?: number;
  businessCapitalGainCents?: number;
  scheduleECents?: number;
  scheduleCNetProfitCents: number;
  scheduleFNetProfitCents: number;
  scheduleEBusinessNetCents?: number;
  section475fTraderMtmOrdinaryCents: number;
  form4797OrdinaryCents: number;
}

export interface Form461Result {
  required: boolean;
  worksheet: {
    line2Cents: number;
    line3Cents: number;
    line4Cents: number;
    line5Cents: number;
    line6Cents: number;
    line8Cents: number;
    line9Cents: number;
    line10Cents: number;
    line11Cents: number;
    line12Cents: number;
    line13Cents: number;
    line14Cents: number;
    line15Cents: number;
    line16Cents: number;
  };
  thresholdCents: number;
  scheduleCNetProfitCents: number;
  scheduleFNetProfitCents: number;
  scheduleENonpassiveK1Cents: number;
  scheduleERentalAndPassiveCents: number;
  scheduleEBusinessNetCents: number;
  section475fTraderMtmOrdinaryCents: number;
  traderMtmOrdinaryCents: number;
  form4797OrdinaryCents: number;
  form4797OtherOrdinaryCents: number;
  netBusinessIncomeCents: number;
  netBusinessLossCents: number;
  excessBusinessLossCents: number;
  addBackCents: number;
  schedule1Line8pCents: number;
  nolCarryforwardCents: number;
  carryforwardOutCents: number;
}

export interface Form461Evaluation {
  result: Form461Result;
  warnings: EngineWarning[];
}

function nonpassiveScheduleEK1NetCents(input: Pick<TaxReturnInput, "k1s">, math: LineMath): number {
  const { line } = math;
  return sumSafeCents(
    (input.k1s ?? []).flatMap((k1) => [line(k1.nonpassiveIncomeCents), -line(k1.nonpassiveLossCents), -line(k1.section179Cents)]),
  );
}

export function calculateForm461(
  input: Pick<TaxReturnInput, "k1s">,
  params: ReturnTaxParams,
  amounts: Form461SourceAmounts,
  math: LineMath,
): Form461Evaluation {
  const thresholdCents = params.federal.excessBusinessLossThresholdCents;
  const scheduleCNetProfitCents = math.line(amounts.scheduleCNetProfitCents);
  const scheduleFNetProfitCents = math.line(amounts.scheduleFNetProfitCents);
  const scheduleENonpassiveK1Cents = nonpassiveScheduleEK1NetCents(input, math);
  const scheduleEBusinessNetCents =
    amounts.scheduleEBusinessNetCents !== undefined ? math.line(amounts.scheduleEBusinessNetCents) : scheduleENonpassiveK1Cents;
  const scheduleERentalAndPassiveCents = sumSafeCents([scheduleEBusinessNetCents, -scheduleENonpassiveK1Cents]);
  const section475fTraderMtmOrdinaryCents = math.line(amounts.section475fTraderMtmOrdinaryCents);
  const form4797OrdinaryCents = math.line(amounts.form4797OrdinaryCents);
  const form4797OtherOrdinaryCents = sumSafeCents([form4797OrdinaryCents, -section475fTraderMtmOrdinaryCents]);
  const line3Cents = amounts.capitalCents ?? 0;
  const businessCapitalGainCents = Math.max(0, math.line(amounts.businessCapitalGainCents ?? 0));
  const includedBusinessCapitalGainCents = Math.min(businessCapitalGainCents, Math.max(0, line3Cents));
  const netBusinessIncomeCents = sumSafeCents([
    scheduleCNetProfitCents,
    scheduleFNetProfitCents,
    scheduleEBusinessNetCents,
    section475fTraderMtmOrdinaryCents,
    form4797OtherOrdinaryCents,
    includedBusinessCapitalGainCents,
  ]);
  const netBusinessLossCents = Math.max(0, sumSafeCents([0, -netBusinessIncomeCents]));
  const tentativeExcessCents = sumSafeCents([netBusinessLossCents, -thresholdCents]);
  const excessBusinessLossCents = Math.max(tentativeExcessCents, 0);
  const line2Cents = scheduleCNetProfitCents;
  const line4Cents = form4797OrdinaryCents;
  const line5Cents = amounts.scheduleECents ?? scheduleEBusinessNetCents;
  const line6Cents = scheduleFNetProfitCents;
  const line8Cents = 0;
  const line9Cents = sumSafeCents([line2Cents, line3Cents, line4Cents, line5Cents, line6Cents, line8Cents]);

  const nonBusinessCapitalGainCents = Math.max(0, sumSafeCents([line3Cents, -includedBusinessCapitalGainCents]));
  const nonBusinessScheduleECents = sumSafeCents([line5Cents, -scheduleEBusinessNetCents]);
  const line10Cents = sumSafeCents([nonBusinessCapitalGainCents, Math.max(0, nonBusinessScheduleECents)]);
  const line11Cents = sumSafeCents([Math.max(0, -line3Cents), Math.max(0, -nonBusinessScheduleECents)]);
  const line12Cents = sumSafeCents([line10Cents, -line11Cents]);
  const line13Cents = line12Cents === 0 ? 0 : -line12Cents;
  const line14Cents = netBusinessIncomeCents;
  const line15Cents = thresholdCents;
  const line16Cents = sumSafeCents([line14Cents, line15Cents]);

  const singleThresholdCents = params.includesSpouseWages
    ? Math.floor(params.federal.excessBusinessLossThresholdCents / 2)
    : params.federal.excessBusinessLossThresholdCents;
  const oneLineLossCutoffCents = Math.floor(singleThresholdCents / 2);
  const required =
    excessBusinessLossCents > 0 ||
    (params.taxYear >= FORM_461_ONE_LINE_TEST_FIRST_YEAR &&
      Math.min(line2Cents, line3Cents, line4Cents, line5Cents, line6Cents, line8Cents) < -oneLineLossCutoffCents);
  const warnings: EngineWarning[] = [];
  if (excessBusinessLossCents > 0) {
    warnings.push({
      code: "EXCESS_BUSINESS_LOSS_LIMITED_FORM_461",
      message: `IRC 461(l) limits the net business loss to ${formatUsd(thresholdCents)}; ${formatUsd(excessBusinessLossCents)} of excess business loss is added back on Schedule 1, line 8p and carried forward as a post-2017 net operating loss.`,
      target: { section: "review-section-business-rentals" },
    });
  }
  return {
    result: {
      required,
      worksheet: {
        line2Cents,
        line3Cents,
        line4Cents,
        line5Cents,
        line6Cents,
        line8Cents,
        line9Cents,
        line10Cents,
        line11Cents,
        line12Cents,
        line13Cents,
        line14Cents,
        line15Cents,
        line16Cents,
      },
      thresholdCents,
      scheduleCNetProfitCents,
      scheduleFNetProfitCents,
      scheduleENonpassiveK1Cents,
      scheduleERentalAndPassiveCents,
      scheduleEBusinessNetCents,
      section475fTraderMtmOrdinaryCents,
      traderMtmOrdinaryCents: section475fTraderMtmOrdinaryCents,
      form4797OrdinaryCents,
      form4797OtherOrdinaryCents,
      netBusinessIncomeCents,
      netBusinessLossCents,
      excessBusinessLossCents,
      addBackCents: excessBusinessLossCents,
      schedule1Line8pCents: excessBusinessLossCents,
      nolCarryforwardCents: excessBusinessLossCents,
      carryforwardOutCents: excessBusinessLossCents,
    },
    warnings,
  };
}

export function mergeExcessBusinessLossIntoNolCarryforward(
  carryforward: NolCarryforwardResult | undefined,
  excessBusinessLossCents: number,
): NolCarryforwardResult | undefined {
  if (excessBusinessLossCents <= 0) return carryforward;
  const base: NolCarryforwardResult = carryforward ?? {
    pre2018CarryforwardInCents: 0,
    post2017CarryforwardInCents: 0,
    totalCarryforwardInCents: 0,
    taxableIncomeBeforeNolCents: 0,
    post2017LimitCents: 0,
    pre2018AllowedCents: 0,
    post2017AllowedCents: 0,
    allowedDeductionCents: 0,
    schedule1Line8aCents: 0,
    pre2018CarryforwardOutCents: 0,
    post2017CarryforwardOutCents: 0,
    carryforwardOutCents: 0,
  };
  return {
    ...base,
    post2017CarryforwardOutCents: sumSafeCents([base.post2017CarryforwardOutCents, excessBusinessLossCents]),
    carryforwardOutCents: sumSafeCents([base.carryforwardOutCents, excessBusinessLossCents]),
    excessBusinessLossCarryforwardCents: excessBusinessLossCents,
  };
}
