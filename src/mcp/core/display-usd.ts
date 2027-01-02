import { formatUsd } from "../../tax/core/money.js";
import { form1040BalanceLines } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ApportionedStateReturn, StateReturnResult } from "../../tax/states/client.js";

interface StateSummaryUsd {
  code: string;
  stateTax: string;
  stateRefund?: string;
  stateBalanceDue?: string;
}

export interface SummaryUsd {
  totalIncome: string;
  agi: string;
  taxableIncome: string;
  federalTax: string;
  federalWithholding: string;
  federalRefund?: string;
  federalBalanceDue?: string;
  states?: StateSummaryUsd[];
}

function presentStates(result: TaxCalculationResult): ReadonlyArray<StateReturnResult | ApportionedStateReturn> {
  const candidates =
    result.stateReturns && result.stateReturns.length > 0
      ? result.stateReturns
      : result.state.status !== "federal_only"
        ? [result.state]
        : [];
  return candidates.filter((state) => state.status !== "federal_only");
}

function summarizeStateUsd(state: StateReturnResult | ApportionedStateReturn): StateSummaryUsd {
  return {
    code: state.code,
    stateTax: formatUsd(state.totalTaxCents),
    ...(state.refundCents > 0 ? { stateRefund: formatUsd(state.refundCents) } : {}),
    ...(state.amountOwedCents > 0 ? { stateBalanceDue: formatUsd(state.amountOwedCents) } : {}),
  };
}

export function buildSummaryUsd(result: TaxCalculationResult): SummaryUsd {
  const f = result.federal;
  const balance = form1040BalanceLines(f);
  const states = presentStates(result);
  return {
    totalIncome: formatUsd(f.totalIncomeCents),
    agi: formatUsd(f.agiCents),
    taxableIncome: formatUsd(f.taxableIncomeCents),
    federalTax: formatUsd(f.totalTaxCents),
    federalWithholding: formatUsd(f.totalWithheldCents),
    ...(balance.refundCents > 0 ? { federalRefund: formatUsd(balance.refundCents) } : {}),
    ...(balance.owedCents > 0 ? { federalBalanceDue: formatUsd(balance.owedCents) } : {}),
    ...(states.length > 0 ? { states: states.map(summarizeStateUsd) } : {}),
  };
}
