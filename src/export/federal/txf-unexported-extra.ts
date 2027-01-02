import { countTaxpayersAtLeastAge, resolvedObbbOvertimeCents } from "../../tax/core/index.js";
import type { LineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { CapitalLot, TaxReturnInput } from "../../tax/core/schemas.js";
import { calculateScheduleF, evaluateTraderMtm, form1040LineLabels } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type {
  TxfUnexportedDescriptor,
  TxfUnexportedObbbSummary,
  TxfUnexportedScheduleFSummary,
  TxfUnexportedTraderMtmSummary,
} from "./txf-unexported-types.js";

export function buildScheduleFUnexported(
  input: TaxReturnInput,
  includesSpouse: boolean,
  math: LineMath,
): { summary: TxfUnexportedScheduleFSummary; items: TxfUnexportedDescriptor[] } {
  const sf = calculateScheduleF(input.scheduleF, includesSpouse, math)?.result;
  if (!sf) {
    return { summary: { active: false, grossIncomeCents: 0, totalExpensesCents: 0, netFarmProfitCents: 0 }, items: [] };
  }
  const kind = sf.line34NetFarmProfitCents < 0 ? "loss" : "profit";
  return {
    summary: {
      active: true,
      owner: sf.owner,
      grossIncomeCents: sf.line9GrossIncomeCents,
      totalExpensesCents: sf.line33TotalExpensesCents,
      netFarmProfitCents: sf.line34NetFarmProfitCents,
    },
    items: [
      {
        key: "schedule-f",
        title: `Farm income (Schedule F: ${formatUsd(sf.line34NetFarmProfitCents)} net ${kind})`,
        notice: `Schedule F farm activity (gross income ${formatUsd(sf.line9GrossIncomeCents)}, total expenses ${formatUsd(sf.line33TotalExpensesCents)}, net ${kind} ${formatUsd(sf.line34NetFarmProfitCents)}) is not supported by TXF V042; enter Schedule F manually in desktop tax software so Schedule 1 line 6, Schedule SE, and Form 8995 match.`,
        stepBody: `Enter Schedule F manually: gross farm income ${formatUsd(sf.line9GrossIncomeCents)}, total expenses ${formatUsd(sf.line33TotalExpensesCents)}, net farm ${kind} ${formatUsd(sf.line34NetFarmProfitCents)}.`,
        amountCents: sf.line34NetFarmProfitCents,
        fedWithheldCents: 0,
        stateWithheldCents: 0,
        adjustmentDeductionCents: 0,
      },
    ],
  };
}

export function buildTraderMtmUnexported(
  includedLots: readonly CapitalLot[],
  input: TaxReturnInput,
  math: LineMath,
): { summary: TxfUnexportedTraderMtmSummary; items: TxfUnexportedDescriptor[] } {
  const mtm = evaluateTraderMtm(includedLots, input.traderMtm, math).result;
  const active =
    mtm !== undefined &&
    (mtm.entries.length > 0 || mtm.totalProceedsCents !== 0 || mtm.totalCostBasisCents !== 0 || mtm.netOrdinaryGainLossCents !== 0);
  if (!mtm || !active) {
    return {
      summary: { active: false, entryCount: 0, totalProceedsCents: 0, totalCostBasisCents: 0, netOrdinaryGainLossCents: 0 },
      items: [],
    };
  }
  const kind = mtm.netOrdinaryGainLossCents < 0 ? "loss" : "gain";
  const countLabel = mtm.entries.length === 1 ? "1 entry" : `${mtm.entries.length} entries`;
  return {
    summary: {
      active: true,
      entryCount: mtm.entries.length,
      totalProceedsCents: mtm.totalProceedsCents,
      totalCostBasisCents: mtm.totalCostBasisCents,
      netOrdinaryGainLossCents: mtm.netOrdinaryGainLossCents,
    },
    items: [
      {
        key: "form-4797-trader-mtm",
        title: `Section 475(f) trader MTM ordinary ${kind} (Form 4797 Part II: ${formatUsd(mtm.netOrdinaryGainLossCents)})`,
        notice: `Section 475(f) mark-to-market trading activity (${countLabel}, proceeds ${formatUsd(mtm.totalProceedsCents)}, cost basis ${formatUsd(mtm.totalCostBasisCents)}, net ordinary ${kind} ${formatUsd(mtm.netOrdinaryGainLossCents)}) is excluded from TXF Form 8949 records because TXF V042 does not support Form 4797 Part II; enter it manually on Form 4797 Part II Line 10 in desktop tax software.`,
        stepBody: `Enter Section 475(f) trader MTM activity manually on Form 4797 Part II Line 10: proceeds ${formatUsd(mtm.totalProceedsCents)}, cost basis ${formatUsd(mtm.totalCostBasisCents)}, net ordinary ${kind} ${formatUsd(mtm.netOrdinaryGainLossCents)}.`,
        amountCents: mtm.netOrdinaryGainLossCents,
        fedWithheldCents: 0,
        stateWithheldCents: 0,
        adjustmentDeductionCents: 0,
      },
    ],
  };
}

export function buildObbbUnexported(
  input: TaxReturnInput,
  includesSpouse: boolean,
  math: LineMath,
  result?: TaxCalculationResult,
): { summary: TxfUnexportedObbbSummary; items: TxfUnexportedDescriptor[] } {
  const { line } = math;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const cfg = params.federal.obbbDeductions?.[params.filingStatus];

  let tipsDeductionCents = 0;
  let overtimeDeductionCents = 0;
  let autoLoanInterestDeductionCents = 0;
  let seniorDeductionCents = 0;
  let nonItemizerCharitableDeductionCents = 0;

  if (result) {
    const o = result.federal.obbbDeductions;
    tipsDeductionCents = o?.tipsDeductionCents ?? 0;
    overtimeDeductionCents = o?.overtimeDeductionCents ?? 0;
    autoLoanInterestDeductionCents = o?.autoLoanInterestDeductionCents ?? 0;
    seniorDeductionCents = o?.seniorDeductionCents ?? 0;
    nonItemizerCharitableDeductionCents = o?.nonItemizerCharitableDeductionCents ?? 0;
  } else if (cfg) {
    tipsDeductionCents = cfg.tips.ok ? Math.min(line(input.obbbDeductions?.qualifiedTipsCents ?? 0), cfg.tips.max) : 0;
    overtimeDeductionCents = cfg.overtime.ok
      ? Math.min(line(resolvedObbbOvertimeCents(input.obbbDeductions, includesSpouse)), cfg.overtime.max)
      : 0;
    autoLoanInterestDeductionCents = cfg.auto.ok
      ? Math.min(line(input.obbbDeductions?.qualifiedAutoLoanInterestCents ?? 0), cfg.auto.max)
      : 0;
    const seniorCount = cfg.senior.ok ? Math.min(countTaxpayersAtLeastAge(input, 65, includesSpouse), cfg.senior.maxN) : 0;
    seniorDeductionCents = seniorCount * cfg.senior.per;
    nonItemizerCharitableDeductionCents =
      cfg.charityCap > 0 ? Math.min(line(input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0), cfg.charityCap) : 0;
  }

  const scheduleOneATotalCents = sumSafeCents([
    tipsDeductionCents,
    overtimeDeductionCents,
    autoLoanInterestDeductionCents,
    seniorDeductionCents,
  ]);
  const totalDeductionCents = sumSafeCents([scheduleOneATotalCents, nonItemizerCharitableDeductionCents]);
  const items: TxfUnexportedDescriptor[] = [];

  if (scheduleOneATotalCents > 0) {
    const parts: string[] = [];
    if (tipsDeductionCents > 0) parts.push(`Part II qualified tips ${formatUsd(tipsDeductionCents)}`);
    if (overtimeDeductionCents > 0) parts.push(`Part III qualified overtime ${formatUsd(overtimeDeductionCents)}`);
    if (autoLoanInterestDeductionCents > 0) parts.push(`Part IV qualified auto loan interest ${formatUsd(autoLoanInterestDeductionCents)}`);
    if (seniorDeductionCents > 0) parts.push(`Part V senior deduction ${formatUsd(seniorDeductionCents)}`);
    items.push({
      key: "schedule-1-a",
      title: `OBBBA additional deductions (Schedule 1-A: ${formatUsd(scheduleOneATotalCents)})`,
      notice: `Schedule 1-A additional deductions (${formatUsd(scheduleOneATotalCents)}: ${parts.join(", ")}) are not supported by TXF V042; enter each active Schedule 1-A part manually in desktop tax software.`,
      stepBody: `Enter Schedule 1-A deductions manually (${formatUsd(scheduleOneATotalCents)} total): ${parts.join("; ")}.`,
      amountCents: scheduleOneATotalCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  if (nonItemizerCharitableDeductionCents > 0) {
    const charityLine = form1040LineLabels(input.taxYear).nonItemizerCharitable ?? "12f";
    items.push({
      key: "non-itemizer-charitable",
      title: `Non-itemizer charitable deduction (Form 1040 Line ${charityLine}: ${formatUsd(nonItemizerCharitableDeductionCents)})`,
      notice: `Form 1040 Line ${charityLine} non-itemizer charitable cash deduction (${formatUsd(nonItemizerCharitableDeductionCents)}) is not supported by TXF V042; enter it manually on Form 1040 Line ${charityLine} in desktop tax software.`,
      stepBody: `Enter non-itemizer charitable cash contributions (${formatUsd(nonItemizerCharitableDeductionCents)}) manually on Form 1040 Line ${charityLine}.`,
      amountCents: nonItemizerCharitableDeductionCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  return {
    summary: {
      active: totalDeductionCents > 0,
      tipsDeductionCents,
      overtimeDeductionCents,
      autoLoanInterestDeductionCents,
      seniorDeductionCents,
      scheduleOneATotalCents,
      nonItemizerCharitableDeductionCents,
      totalDeductionCents,
    },
    items,
  };
}
