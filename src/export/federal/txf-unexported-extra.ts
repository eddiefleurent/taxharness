import { countTaxpayersAtLeastAge, resolvedObbbOvertimeCents } from "../../tax/core/index.js";
import type { LineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import {
  calculateReturnWithState,
  calculateScheduleF,
  chainedCapitalLots,
  evaluateTraderMtm,
  form1040LineLabels,
} from "../../tax/index.js";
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
  input: TaxReturnInput,
  includesSpouse: boolean,
  math: LineMath,
): { summary: TxfUnexportedTraderMtmSummary; items: TxfUnexportedDescriptor[] } {
  const chainedLots = chainedCapitalLots(input);
  const includedLots = includesSpouse ? chainedLots : chainedLots.filter((lot) => lot.owner !== "spouse");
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

function scheduleOneAPartText(label: string, qualifiedLabel: string, qualifiedCents: number, deductionCents: number): string {
  if (qualifiedCents > 0 && qualifiedCents !== deductionCents) {
    return `${label} expected deduction ${formatUsd(deductionCents)} (from ${formatUsd(qualifiedCents)} ${qualifiedLabel})`;
  }
  return `${label} expected deduction ${formatUsd(deductionCents)}`;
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

  let resolvedObbb = result?.federal.obbbDeductions;
  if (!result && cfg) {
    const hasPotentialObbb =
      input.obbbDeductions !== undefined ||
      (cfg.senior.ok && countTaxpayersAtLeastAge(input, 65, includesSpouse) > 0) ||
      (cfg.charityCap > 0 &&
        ((input.scheduleA?.charitableCashCents ?? 0) > 0 || (input.k1s?.length ?? 0) > 0 || (input.scheduleK1s?.length ?? 0) > 0));
    if (hasPotentialObbb) {
      const { partYearStates: _partYearStates, ...federalOnlyInput } = input;
      resolvedObbb = calculateReturnWithState({ ...federalOnlyInput, state: "none" }).federal.obbbDeductions;
    }
  }

  if (resolvedObbb) {
    tipsDeductionCents = resolvedObbb.tipsDeductionCents;
    overtimeDeductionCents = resolvedObbb.overtimeDeductionCents;
    autoLoanInterestDeductionCents = resolvedObbb.autoLoanInterestDeductionCents;
    seniorDeductionCents = resolvedObbb.seniorDeductionCents;
    nonItemizerCharitableDeductionCents = resolvedObbb.nonItemizerCharitableDeductionCents;
  }

  const qualifiedTipsCents = cfg?.tips.ok ? line(input.obbbDeductions?.qualifiedTipsCents ?? 0) : 0;
  const qualifiedOvertimeCents = cfg?.overtime.ok ? line(resolvedObbbOvertimeCents(input.obbbDeductions, includesSpouse)) : 0;
  const qualifiedAutoLoanInterestCents = cfg?.auto.ok ? line(input.obbbDeductions?.qualifiedAutoLoanInterestCents ?? 0) : 0;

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
    if (tipsDeductionCents > 0) {
      parts.push(scheduleOneAPartText("Part II tips", "qualified tips", qualifiedTipsCents, tipsDeductionCents));
    }
    if (overtimeDeductionCents > 0) {
      parts.push(scheduleOneAPartText("Part III overtime", "qualified overtime", qualifiedOvertimeCents, overtimeDeductionCents));
    }
    if (autoLoanInterestDeductionCents > 0) {
      parts.push(
        scheduleOneAPartText(
          "Part IV auto loan interest",
          "qualified auto loan interest",
          qualifiedAutoLoanInterestCents,
          autoLoanInterestDeductionCents,
        ),
      );
    }
    if (seniorDeductionCents > 0) parts.push(`Part V senior expected deduction ${formatUsd(seniorDeductionCents)}`);
    items.push({
      key: "schedule-1-a",
      title: `OBBBA additional deductions (Schedule 1-A: ${formatUsd(scheduleOneATotalCents)})`,
      notice: `Schedule 1-A additional deductions (${formatUsd(scheduleOneATotalCents)} expected total: ${parts.join(", ")}) are not supported by TXF V042; enter the qualifying amounts from your records (not the post-phaseout deductions) in desktop tax software so caps and phaseouts are not applied twice.`,
      stepBody: `Enter qualifying amounts from your records for Schedule 1-A (${formatUsd(scheduleOneATotalCents)} expected deduction total): ${parts.join("; ")}.`,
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
