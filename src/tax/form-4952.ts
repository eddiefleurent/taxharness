import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";

import type { InvoluntaryConversionResult } from "./involuntary-conversion.js";

interface Form4952Sources {
  taxableInterestCents: number;
  ordinaryDividendsCents: number;
  qualifiedDividendsCents: number;
  combinedCapitalGainLossCents: number;
  netLongTermGainLossCents: number;
  involuntaryConversion?: InvoluntaryConversionResult;
  scheduleD?: { homeSaleShortTermGainCents?: number; homeSaleTaxableGainCents?: number };
  homeSale?: { taxableShortTermGainCents: number; taxableLongTermGainCents: number };
}

export interface Form4952Result {
  currentYearExpenseCents: number;
  priorYearCarryforwardCents: number;
  totalInvestmentInterestCents: number;
  grossInvestmentIncomeCents: number;
  electedQualifiedDividendsAndLtcgCents: number;
  investmentExpensesCents: number;
  netInvestmentIncomeCents: number;
  deductibleCents: number;
  carryforwardOutCents: number;
}

interface Form4952Evaluation {
  result?: Form4952Result;
  electedPreferentialCents: number;
  electedCapitalGainCents: number;
  deductibleCents: number;
  hasInput: boolean;
}

export function calculateForm4952(input: TaxReturnInput, sources: Form4952Sources, math: LineMath): Form4952Evaluation {
  const { line } = math;
  const schInterest = input.scheduleA?.investmentInterest;
  const topExpense = input.investmentInterestExpenseCents ?? 0;
  const topCarry = input.priorYearInvestmentInterestCarryforwardCents ?? 0;
  const topElection = input.electQualifiedDividendsAndLtcgCents ?? 0;
  const hasInput = Boolean(schInterest || topExpense > 0 || topCarry > 0 || topElection > 0);
  if (!hasInput) {
    return { result: undefined, electedPreferentialCents: 0, electedCapitalGainCents: 0, deductibleCents: 0, hasInput: false };
  }

  const currentYearExpenseCents = line(sumSafeCents([topExpense, schInterest?.expensesCents ?? 0]));
  const priorYearCarryforwardCents = line(sumSafeCents([topCarry, schInterest?.carryforwardCents ?? 0]));
  const totalInvestmentInterestCents = sumSafeCents([currentYearExpenseCents, priorYearCarryforwardCents]);

  const { investmentCombinedCents, investmentNetLongTermCents } = investmentCapitalGains(sources);
  const eligiblePreferentialCapGainCents =
    investmentNetLongTermCents > 0 && investmentCombinedCents > 0 ? Math.min(investmentNetLongTermCents, investmentCombinedCents) : 0;
  const nonPreferentialInvestmentCapGainCents = Math.max(0, sumSafeCents([investmentCombinedCents, -eligiblePreferentialCapGainCents]));
  const nonQualifiedDividendsCents = sumSafeCents([sources.ordinaryDividendsCents, -sources.qualifiedDividendsCents]);
  const grossInvestmentIncomeCents = Math.max(
    0,
    sumSafeCents([sources.taxableInterestCents, nonQualifiedDividendsCents, nonPreferentialInvestmentCapGainCents]),
  );

  const requestedElectionCents = line(sumSafeCents([topElection, schInterest?.electionCents ?? 0]));
  const maxElectableCents = sumSafeCents([sources.qualifiedDividendsCents, eligiblePreferentialCapGainCents]);
  const electedQualifiedDividendsAndLtcgCents = Math.min(maxElectableCents, requestedElectionCents);

  const investmentExpensesCents = line(schInterest?.investmentExpensesCents ?? 0);
  const netInvestmentIncomeCents = Math.max(
    0,
    sumSafeCents([
      sources.taxableInterestCents,
      nonQualifiedDividendsCents,
      nonPreferentialInvestmentCapGainCents,
      electedQualifiedDividendsAndLtcgCents,
      -investmentExpensesCents,
    ]),
  );
  const deductibleCents = Math.min(totalInvestmentInterestCents, netInvestmentIncomeCents);
  const carryforwardOutCents = sumSafeCents([totalInvestmentInterestCents, -deductibleCents]);

  return {
    result: {
      currentYearExpenseCents,
      priorYearCarryforwardCents,
      totalInvestmentInterestCents,
      grossInvestmentIncomeCents,
      electedQualifiedDividendsAndLtcgCents,
      investmentExpensesCents,
      netInvestmentIncomeCents,
      deductibleCents,
      carryforwardOutCents,
    },
    electedPreferentialCents: electedQualifiedDividendsAndLtcgCents,
    electedCapitalGainCents: Math.min(electedQualifiedDividendsAndLtcgCents, eligiblePreferentialCapGainCents),
    deductibleCents,
    hasInput: true,
  };
}

export function investmentCapitalGains(sources: Form4952Sources) {
  const homeSaleShortTermCents = sources.scheduleD
    ? (sources.scheduleD.homeSaleShortTermGainCents ?? 0)
    : (sources.homeSale?.taxableShortTermGainCents ?? 0);
  const homeSaleLongTermCents = sources.scheduleD
    ? (sources.scheduleD.homeSaleTaxableGainCents ?? 0)
    : (sources.homeSale?.taxableLongTermGainCents ?? 0);
  const residence = sources.involuntaryConversion?.propertyType === "principal_residence" ? sources.involuntaryConversion : undefined;
  const homeSaleGainCents = sumSafeCents([homeSaleShortTermCents, homeSaleLongTermCents, residence?.recognizedGainCents ?? 0]);
  const investmentCombinedCents = sumSafeCents([sources.combinedCapitalGainLossCents, -homeSaleGainCents]);
  const investmentNetLongTermCents = sumSafeCents([
    sources.netLongTermGainLossCents,
    -homeSaleLongTermCents,
    -(residence?.recognizedLongTermGainCents ?? 0),
  ]);
  return { investmentCombinedCents, investmentNetLongTermCents };
}
