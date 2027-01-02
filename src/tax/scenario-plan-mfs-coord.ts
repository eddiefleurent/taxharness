import { sumSafeCents } from "./core/money.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "./core/schemas.js";
import { calculateReturn } from "./engine.js";
import { form1040BalanceLines } from "./form-1040-balance.js";
import type { TaxCalculationResult } from "./results.js";

export interface ScenarioStateSummary {
  code: string;
  totalTaxCents: number;
  refundOrOwedCents: number;
}

interface ReturnTotalsSummary {
  states: ScenarioStateSummary[];
  federalTaxCents: number;
  stateTaxCents: number;
  totalTaxCents: number;
  federalRefundableCreditsCents: number;
  stateRefundableCreditsCents: number;
  refundableCreditsCents: number;
  federalNetTaxCents: number;
  stateNetTaxCents: number;
  netTaxCents: number;
  refundOrOwedCents: number;
}

export interface MfsHouseholdComparison {
  primaryMfsFederalTaxCents: number;
  spouseMfsFederalTaxCents: number;
  primaryMfsStateTaxCents: number;
  spouseMfsStateTaxCents: number;
  primaryMfsTotalTaxCents: number;
  spouseMfsTotalTaxCents: number;
  combinedMfsTotalTaxCents: number;
  baseTotalTaxCents: number;
  combinedMfsTaxDeltaVsBaseCents: number;
  primaryMfsRefundableCreditsCents: number;
  spouseMfsRefundableCreditsCents: number;
  combinedMfsRefundableCreditsCents: number;
  primaryMfsNetTaxCents: number;
  spouseMfsNetTaxCents: number;
  combinedMfsNetTaxCents: number;
  baseNetTaxCents: number;
  combinedMfsNetTaxDeltaVsBaseCents: number;
  combinedMfsDeltaVsBaseCents: number;
  spouseWarnings: string[];
  dependentsAssignedTo?: "primary" | "spouse";
}

function summarizeStates(result: TaxCalculationResult): ScenarioStateSummary[] {
  const rows = result.stateReturns ?? (result.state.status !== "federal_only" ? [result.state] : []);
  return rows.map((state) => ({
    code: state.code,
    totalTaxCents: state.totalTaxCents,
    refundOrOwedCents: sumSafeCents([state.refundCents, -state.amountOwedCents]),
  }));
}

export function totalsOf(result: TaxCalculationResult): ReturnTotalsSummary {
  const states = summarizeStates(result);
  const stateRows = result.stateReturns ?? (result.state.status !== "federal_only" ? [result.state] : []);
  const federalTaxCents = result.federal.totalTaxCents;
  const stateTaxCents = sumSafeCents(states.map((s) => s.totalTaxCents));
  const totalTaxCents = sumSafeCents([federalTaxCents, stateTaxCents]);
  const federalRefundableCreditsCents = sumSafeCents([
    result.federal.totalPaymentsCents,
    -result.federal.totalWithheldCents,
    -result.federal.estimatedPaymentsCents,
    -result.federal.excessSocialSecurityCreditCents,
  ]);
  const stateRefundableCreditsCents = sumSafeCents(stateRows.map((s) => s.refundableCreditsCents ?? 0));
  const refundableCreditsCents = sumSafeCents([federalRefundableCreditsCents, stateRefundableCreditsCents]);
  const federalNetTaxCents = sumSafeCents([federalTaxCents, -federalRefundableCreditsCents]);
  const stateNetTaxCents = sumSafeCents([stateTaxCents, -stateRefundableCreditsCents]);
  const netTaxCents = sumSafeCents([federalNetTaxCents, stateNetTaxCents]);
  const balance = form1040BalanceLines(result.federal);
  const federalRefundOrOwedCents = sumSafeCents([balance.refundCents, -balance.owedCents]);
  const stateRefundOrOwedCents = sumSafeCents(states.map((s) => s.refundOrOwedCents));
  const refundOrOwedCents = sumSafeCents([federalRefundOrOwedCents, stateRefundOrOwedCents]);
  return {
    states,
    federalTaxCents,
    stateTaxCents,
    totalTaxCents,
    federalRefundableCreditsCents,
    stateRefundableCreditsCents,
    refundableCreditsCents,
    federalNetTaxCents,
    stateNetTaxCents,
    netTaxCents,
    refundOrOwedCents,
  };
}

function assignDependentsToSpouseMfs(primary: TaxReturnInput, spouse: TaxReturnInput): { primary: TaxReturnInput; spouse: TaxReturnInput } {
  const deps = primary.federalDependentCredits;
  return {
    primary: TaxReturnInputSchema.parse({
      ...primary,
      federalDependentCredits: deps ? { ...deps, dependents: [] } : { dependents: [] },
      earnedIncomeCredit: undefined,
    }),
    spouse: TaxReturnInputSchema.parse({
      ...spouse,
      federalDependentCredits: deps ? { ...deps, primaryTin: deps.spouseTin, spouseTin: undefined } : undefined,
      earnedIncomeCredit: primary.earnedIncomeCredit,
    }),
  };
}

function coordinateDeductionElection(primaryInput: TaxReturnInput, spouseInput: TaxReturnInput, baseElectItemized: boolean) {
  const primaryResult = calculateReturn(primaryInput);
  const spouseResult = calculateReturn(spouseInput);
  if (primaryResult.federal.deductionUsed === spouseResult.federal.deductionUsed) {
    return { primaryInput, spouseInput, primaryResult, spouseResult };
  }
  const itemPrimaryInput = TaxReturnInputSchema.parse({ ...primaryInput, electItemized: true, spouseItemizes: true });
  const itemSpouseInput = TaxReturnInputSchema.parse({ ...spouseInput, electItemized: true, spouseItemizes: true });
  const itemPrimaryRes = calculateReturn(itemPrimaryInput);
  const itemSpouseRes = calculateReturn(itemSpouseInput);
  if (baseElectItemized) {
    return { primaryInput: itemPrimaryInput, spouseInput: itemSpouseInput, primaryResult: itemPrimaryRes, spouseResult: itemSpouseRes };
  }
  const stdPrimaryInput = TaxReturnInputSchema.parse({
    ...primaryInput,
    electItemized: false,
    spouseItemizes: false,
    scheduleA: undefined,
    itemizedDeductionsCents: 0,
    form1098s: undefined,
  });
  const stdSpouseInput = TaxReturnInputSchema.parse({
    ...spouseInput,
    electItemized: false,
    spouseItemizes: false,
    scheduleA: undefined,
    itemizedDeductionsCents: 0,
    form1098s: undefined,
  });
  const stdPrimaryRes = calculateReturn(stdPrimaryInput);
  const stdSpouseRes = calculateReturn(stdSpouseInput);
  const itemCombinedNet = sumSafeCents([totalsOf(itemPrimaryRes).netTaxCents, totalsOf(itemSpouseRes).netTaxCents]);
  const stdCombinedNet = sumSafeCents([totalsOf(stdPrimaryRes).netTaxCents, totalsOf(stdSpouseRes).netTaxCents]);
  if (stdCombinedNet < itemCombinedNet) {
    return { primaryInput: stdPrimaryInput, spouseInput: stdSpouseInput, primaryResult: stdPrimaryRes, spouseResult: stdSpouseRes };
  }
  return { primaryInput: itemPrimaryInput, spouseInput: itemSpouseInput, primaryResult: itemPrimaryRes, spouseResult: itemSpouseRes };
}

interface MfsCoordinationResult {
  primaryInput: TaxReturnInput;
  spouseInput: TaxReturnInput;
  primaryResult: TaxCalculationResult;
  spouseResult: TaxCalculationResult;
  dependentsAssignedTo?: "primary" | "spouse";
  extraNotes: string[];
}

export function coordinateMfsHousehold(
  primaryInput: TaxReturnInput,
  spouseInput: TaxReturnInput,
  baseElectItemized: boolean,
): MfsCoordinationResult {
  const primaryDepChoice = coordinateDeductionElection(primaryInput, spouseInput, baseElectItemized);
  const hasDependents = (primaryInput.federalDependentCredits?.dependents?.length ?? 0) > 0;
  if (!hasDependents) {
    return { ...primaryDepChoice, extraNotes: [] };
  }
  const swapped = assignDependentsToSpouseMfs(primaryInput, spouseInput);
  const spouseDepChoice = coordinateDeductionElection(swapped.primary, swapped.spouse, baseElectItemized);
  const primaryDepNet = sumSafeCents([
    totalsOf(primaryDepChoice.primaryResult).netTaxCents,
    totalsOf(primaryDepChoice.spouseResult).netTaxCents,
  ]);
  const spouseDepNet = sumSafeCents([
    totalsOf(spouseDepChoice.primaryResult).netTaxCents,
    totalsOf(spouseDepChoice.spouseResult).netTaxCents,
  ]);
  if (spouseDepNet < primaryDepNet) {
    return {
      ...spouseDepChoice,
      dependentsAssignedTo: "spouse",
      extraNotes: [
        "MFJ-to-MFS comparison assigned dependents to the spouse because it yielded lower combined net tax than primary assignment; actual MFS dependent claims follow IRC section 152 tie-breaker rules and may be split across spouses.",
      ],
    };
  }
  return {
    ...primaryDepChoice,
    dependentsAssignedTo: "primary",
    extraNotes: [
      "MFJ-to-MFS comparison assigned dependents to the primary spouse after evaluating primary-vs-spouse assignment by combined net tax; actual MFS dependent claims follow IRC section 152 tie-breaker rules and may be split across spouses.",
    ],
  };
}

export function buildMfsHouseholdComparison(
  primaryTotals: ReturnTotalsSummary,
  spouseTotals: ReturnTotalsSummary,
  baseTotals: Pick<ReturnTotalsSummary, "totalTaxCents" | "netTaxCents">,
  spouseWarnings: string[],
  dependentsAssignedTo?: "primary" | "spouse",
): MfsHouseholdComparison {
  const combinedMfsTotalTaxCents = sumSafeCents([primaryTotals.totalTaxCents, spouseTotals.totalTaxCents]);
  const combinedMfsTaxDeltaVsBaseCents = sumSafeCents([combinedMfsTotalTaxCents, -baseTotals.totalTaxCents]);
  const combinedMfsRefundableCreditsCents = sumSafeCents([primaryTotals.refundableCreditsCents, spouseTotals.refundableCreditsCents]);
  const combinedMfsNetTaxCents = sumSafeCents([primaryTotals.netTaxCents, spouseTotals.netTaxCents]);
  const combinedMfsNetTaxDeltaVsBaseCents = sumSafeCents([combinedMfsNetTaxCents, -baseTotals.netTaxCents]);
  return {
    primaryMfsFederalTaxCents: primaryTotals.federalTaxCents,
    spouseMfsFederalTaxCents: spouseTotals.federalTaxCents,
    primaryMfsStateTaxCents: primaryTotals.stateTaxCents,
    spouseMfsStateTaxCents: spouseTotals.stateTaxCents,
    primaryMfsTotalTaxCents: primaryTotals.totalTaxCents,
    spouseMfsTotalTaxCents: spouseTotals.totalTaxCents,
    combinedMfsTotalTaxCents,
    baseTotalTaxCents: baseTotals.totalTaxCents,
    combinedMfsTaxDeltaVsBaseCents,
    primaryMfsRefundableCreditsCents: primaryTotals.refundableCreditsCents,
    spouseMfsRefundableCreditsCents: spouseTotals.refundableCreditsCents,
    combinedMfsRefundableCreditsCents,
    primaryMfsNetTaxCents: primaryTotals.netTaxCents,
    spouseMfsNetTaxCents: spouseTotals.netTaxCents,
    combinedMfsNetTaxCents,
    baseNetTaxCents: baseTotals.netTaxCents,
    combinedMfsNetTaxDeltaVsBaseCents,
    combinedMfsDeltaVsBaseCents: combinedMfsTaxDeltaVsBaseCents,
    spouseWarnings,
    ...(dependentsAssignedTo ? { dependentsAssignedTo } : {}),
  };
}
