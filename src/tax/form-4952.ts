import { standaloneOilGasRoyaltiesFor } from "./business-investor-breaks.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { computeScheduleEPropertyAmounts, isScheduleERoyaltyProperty, type TaxReturnInput } from "./core/schemas.js";
import type { DeferralPropertyType } from "./core/schemas-individual-breaks.js";
import type { InvoluntaryConversionResult } from "./involuntary-conversion.js";
import type { OilGasPropertyResult } from "./oil-gas-breaks.js";

interface DeferredPropertyGainSource {
  propertyType?: DeferralPropertyType;
  recognizedShortTermGainCents: number;
  recognizedLongTermGainCents: number;
}

interface Form4952Sources {
  taxableInterestCents: number;
  ordinaryDividendsCents: number;
  qualifiedDividendsCents: number;
  combinedCapitalGainLossCents: number;
  netLongTermGainLossCents: number;
  involuntaryConversion?: InvoluntaryConversionResult;
  scheduleD?: { homeSaleShortTermGainCents?: number; homeSaleTaxableGainCents?: number; form4797Section1231GainLossCents?: number };
  homeSale?: { taxableShortTermGainCents: number; taxableLongTermGainCents: number };
  form6252?: DeferredPropertyGainSource;
  form8824?: DeferredPropertyGainSource;
  necMisc?: { miscRoyaltiesCents: number };
  oilGasBreaks?: { properties: readonly OilGasPropertyResult[] };
  portfolioRoyaltiesGrossCents?: number;
  portfolioRoyaltyExpensesCents?: number;
}

export interface Form4952Result {
  currentYearExpenseCents: number;
  priorYearCarryforwardCents: number;
  totalInvestmentInterestCents: number;
  portfolioRoyaltiesGrossCents: number;
  portfolioRoyaltyExpensesCents: number;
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
  warnings: EngineWarning[];
}

function portfolioRoyalties(
  input: TaxReturnInput,
  sources: Form4952Sources,
  line: (cents: number) => number,
): { grossCents: number; expensesCents: number } {
  const scheduleE = (input.scheduleEProperties ?? [])
    .filter(isScheduleERoyaltyProperty)
    .map((prop) => computeScheduleEPropertyAmounts(prop, line));
  const standaloneOilGas = standaloneOilGasRoyaltiesFor(sources.oilGasBreaks?.properties ?? [], input, line);
  const grossCents = sumSafeCents([
    sources.portfolioRoyaltiesGrossCents ?? 0,
    sources.necMisc?.miscRoyaltiesCents ?? 0,
    ...scheduleE.map((a) => a.royaltiesCents),
    ...standaloneOilGas.map((p) => p.grossIncomeCents),
  ]);
  const expensesCents = sumSafeCents([
    sources.portfolioRoyaltyExpensesCents ?? 0,
    ...scheduleE.flatMap((a) => [a.totalExpensesCents, -a.mortgageInterestCents, -a.otherInterestCents]),
    ...standaloneOilGas.flatMap((p) => [p.operatingExpensesCents, p.idcDeductionCents, p.allowedDepletionCents]),
  ]);
  return { grossCents, expensesCents };
}

export function calculateForm4952(input: TaxReturnInput, sources: Form4952Sources, math: LineMath): Form4952Evaluation {
  const { line } = math;
  const schInterest = input.scheduleA?.investmentInterest;
  const topExpense = input.investmentInterestExpenseCents ?? 0;
  const topCarry = input.priorYearInvestmentInterestCarryforwardCents ?? 0;
  const topElection = input.electQualifiedDividendsAndLtcgCents ?? 0;
  const hasInput = Boolean(schInterest || topExpense > 0 || topCarry > 0 || topElection > 0);
  if (!hasInput) {
    return {
      result: undefined,
      electedPreferentialCents: 0,
      electedCapitalGainCents: 0,
      deductibleCents: 0,
      hasInput: false,
      warnings: [],
    };
  }

  const currentYearExpenseCents = line(sumSafeCents([topExpense, schInterest?.expensesCents ?? 0]));
  const priorYearCarryforwardCents = line(sumSafeCents([topCarry, schInterest?.carryforwardCents ?? 0]));
  const totalInvestmentInterestCents = sumSafeCents([currentYearExpenseCents, priorYearCarryforwardCents]);

  const { grossCents: portfolioRoyaltiesGrossCents, expensesCents: portfolioRoyaltyExpensesCents } = portfolioRoyalties(
    input,
    sources,
    line,
  );
  const { investmentCombinedCents, investmentNetLongTermCents } = investmentCapitalGains(sources);
  const eligiblePreferentialCapGainCents =
    investmentNetLongTermCents > 0 && investmentCombinedCents > 0 ? Math.min(investmentNetLongTermCents, investmentCombinedCents) : 0;
  const nonPreferentialInvestmentCapGainCents = Math.max(0, sumSafeCents([investmentCombinedCents, -eligiblePreferentialCapGainCents]));
  const nonQualifiedDividendsCents = sumSafeCents([sources.ordinaryDividendsCents, -sources.qualifiedDividendsCents]);
  const grossInvestmentIncomeCents = Math.max(
    0,
    sumSafeCents([
      sources.taxableInterestCents,
      nonQualifiedDividendsCents,
      portfolioRoyaltiesGrossCents,
      nonPreferentialInvestmentCapGainCents,
    ]),
  );

  const requestedElectionCents = line(sumSafeCents([topElection, schInterest?.electionCents ?? 0]));
  const maxElectableCents = sumSafeCents([sources.qualifiedDividendsCents, eligiblePreferentialCapGainCents]);
  const electedQualifiedDividendsAndLtcgCents = Math.min(maxElectableCents, requestedElectionCents);

  const manualInvestmentExpensesCents = line(schInterest?.investmentExpensesCents ?? 0);
  const investmentExpensesCents = sumSafeCents([manualInvestmentExpensesCents, portfolioRoyaltyExpensesCents]);
  const warnings: EngineWarning[] = [];
  const form4952Active = totalInvestmentInterestCents > 0 || electedQualifiedDividendsAndLtcgCents > 0;
  if (form4952Active && manualInvestmentExpensesCents > 0 && portfolioRoyaltyExpensesCents > 0) {
    warnings.push({
      code: "FORM_4952_ROYALTY_EXPENSES_COMBINED",
      message:
        "Form 4952 Line 5 combines entered investmentExpensesCents with Schedule E portfolio royalty expenses and depletion. Confirm royalty expenses are not duplicated in investmentExpensesCents.",
    });
  }
  if (
    sources.form8824 !== undefined &&
    sources.form8824.propertyType === undefined &&
    (sources.form8824.recognizedShortTermGainCents > 0 || sources.form8824.recognizedLongTermGainCents > 0)
  ) {
    warnings.push({
      code: "FORM_8824_PROPERTY_TYPE_UNSPECIFIED",
      message:
        "Form 8824 recognized gain has no propertyType specified and is included on Form 4952 Lines 4d and 4e as investment (capital) gain. Set form8824.propertyType to 'section1231' for trade or business real property or 'capital' for investment property.",
    });
  }
  const netInvestmentIncomeCents = Math.max(
    0,
    sumSafeCents([
      sources.taxableInterestCents,
      nonQualifiedDividendsCents,
      portfolioRoyaltiesGrossCents,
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
      portfolioRoyaltiesGrossCents,
      portfolioRoyaltyExpensesCents,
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
    warnings,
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
  const form4797Section1231GainCents = Math.max(0, sources.scheduleD?.form4797Section1231GainLossCents ?? 0);
  const section1231Form6252 = sources.form6252?.propertyType === "section1231" ? sources.form6252 : undefined;
  const section1231Form8824 = sources.form8824?.propertyType === "section1231" ? sources.form8824 : undefined;
  const section1231ShortTermCents = sumSafeCents([
    Math.max(0, section1231Form6252?.recognizedShortTermGainCents ?? 0),
    Math.max(0, section1231Form8824?.recognizedShortTermGainCents ?? 0),
  ]);
  const section1231LongTermCents = sumSafeCents([
    form4797Section1231GainCents,
    Math.max(0, section1231Form6252?.recognizedLongTermGainCents ?? 0),
    Math.max(0, section1231Form8824?.recognizedLongTermGainCents ?? 0),
  ]);
  const investmentCombinedCents = sumSafeCents([
    sources.combinedCapitalGainLossCents,
    -homeSaleGainCents,
    -section1231ShortTermCents,
    -section1231LongTermCents,
  ]);
  const investmentNetLongTermCents = sumSafeCents([
    sources.netLongTermGainLossCents,
    -homeSaleLongTermCents,
    -(residence?.recognizedLongTermGainCents ?? 0),
    -section1231LongTermCents,
  ]);
  return { investmentCombinedCents, investmentNetLongTermCents };
}
