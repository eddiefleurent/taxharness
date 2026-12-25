import type { EngineWarning } from "../core/engine-warning.js";
import type { NcD400Result } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { K1PtetElection, StateResidency, TaxReturnInput } from "../core/schemas.js";
import { stateFilingInput } from "./filing-input.js";
import {
  computeOutOfStatePtetAddback,
  eligibleK1sForFilingStatus,
  isInStatePtetElection,
  type PtetFilingStatusFields,
  type PtetSettlementInput,
  reconcilePtetAddbackSettlement,
  updateBalanceLines,
} from "./ptet-out-of-state.js";
import {
  isPtetActiveInYear,
  type PtetAddbackTreatment,
  type PtetCreditRefundability,
  type PtetOstcCreditability,
  type PtetOutOfStateAddbackTreatment,
  ptetOstcCreditabilityFor,
  ptetRuleFor,
} from "./ptet-rules.js";
import { emptyNcD400, uncalculatedStateResult } from "./tier-zero.js";
import type { FilingStateCode, StateFederalContext, StateModuleResolver, StateReturnLine, StateReturnResult } from "./types.js";

export interface StatePtetSummary {
  readonly state: FilingStateCode;
  readonly hasElections: boolean;
  readonly activeInYear: boolean;
  readonly addbackTreatment: PtetAddbackTreatment;
  readonly outOfStateAddbackTreatment: PtetOutOfStateAddbackTreatment;
  readonly creditRefundability: PtetCreditRefundability;
  readonly carryforwardYears?: number;
  readonly entityPtetPaidCents: number;
  readonly ownerCreditCents: number;
  readonly inStateAddbackCents: number;
  readonly outOfStateAddbackCents: number;
  readonly addbackCents: number;
  readonly exclusionCents: number;
}

interface PtetSettlementOptions {
  readonly eligibleTaxCents?: number;
  readonly absorbedRefundableCreditsCents?: number;
  readonly confirmedOstcStates?: ReadonlySet<FilingStateCode>;
}

export interface OutOfStatePtetOstcResolution {
  readonly reportedPtetPaidCents: number;
  readonly eligiblePtetPaidCents: number;
  readonly creditability: PtetOstcCreditability;
  readonly warning?: EngineWarning;
}

function matchingK1PtetElections(
  input: Pick<TaxReturnInput, "k1s"> & PtetFilingStatusFields,
  stateCode: FilingStateCode,
): K1PtetElection[] {
  const matches: K1PtetElection[] = [];
  for (const k1 of eligibleK1sForFilingStatus(input)) {
    for (const election of k1.ptetElections ?? []) {
      if (isInStatePtetElection(election, stateCode)) matches.push(election);
    }
  }
  return matches;
}

export function computeStatePtetSummary(
  input: PtetSettlementInput,
  stateCode: FilingStateCode,
  math: Pick<LineMath, "line">,
  confirmedOstcStates?: ReadonlySet<FilingStateCode>,
): StatePtetSummary {
  const rule = ptetRuleFor(stateCode);
  const elections = matchingK1PtetElections(input, stateCode);
  const activeInYear = isPtetActiveInYear(stateCode, input.taxYear);
  const addbackTreatment: PtetAddbackTreatment = rule?.addbackTreatment ?? "none";
  const outOfStateAddbackTreatment: PtetOutOfStateAddbackTreatment = rule?.outOfStateAddbackTreatment ?? "none";
  const creditRefundability: PtetCreditRefundability = rule?.creditRefundability ?? "none";
  const outOfStateAddbackCents = computeOutOfStatePtetAddback(input, stateCode, math, confirmedOstcStates).outOfStateAddbackCents;
  if (elections.length === 0 || !activeInYear) {
    return {
      state: stateCode,
      hasElections: elections.length > 0,
      activeInYear,
      addbackTreatment,
      outOfStateAddbackTreatment,
      creditRefundability,
      ...(rule?.carryforwardYears !== undefined ? { carryforwardYears: rule.carryforwardYears } : {}),
      entityPtetPaidCents: 0,
      ownerCreditCents: 0,
      inStateAddbackCents: 0,
      outOfStateAddbackCents,
      addbackCents: outOfStateAddbackCents,
      exclusionCents: 0,
    };
  }
  const entityPtetPaidCents = sumSafeCents(elections.map((election) => math.line(election.entityPtetPaidCents)));
  const ownerCreditCents = sumSafeCents(elections.map((election) => math.line(election.ownerCreditCents)));
  const inStateAddbackCents =
    addbackTreatment === "addback"
      ? sumSafeCents(elections.map((election) => math.line(election.federalDeductionAddbackCents ?? election.entityPtetPaidCents)))
      : 0;
  const addbackCents = sumSafeCents([inStateAddbackCents, outOfStateAddbackCents]);
  const exclusionCents =
    addbackTreatment === "exclusion"
      ? sumSafeCents(elections.map((election) => math.line(election.excludedPassThroughIncomeCents ?? 0)))
      : 0;
  return {
    state: stateCode,
    hasElections: true,
    activeInYear: true,
    addbackTreatment,
    outOfStateAddbackTreatment,
    creditRefundability,
    ...(rule?.carryforwardYears !== undefined ? { carryforwardYears: rule.carryforwardYears } : {}),
    entityPtetPaidCents,
    ownerCreditCents,
    inStateAddbackCents,
    outOfStateAddbackCents,
    addbackCents,
    exclusionCents,
  };
}

export function inStatePtetAddbackForStateCents(
  input: PtetSettlementInput,
  stateCode: FilingStateCode,
  math: Pick<LineMath, "line">,
): number {
  return input.k1s?.length ? computeStatePtetSummary(input, stateCode, math).inStateAddbackCents : 0;
}

export function outOfStatePtetAddbackForStateCents(
  input: PtetSettlementInput,
  stateCode: FilingStateCode,
  math: Pick<LineMath, "line">,
  confirmedOstcStates?: ReadonlySet<FilingStateCode>,
): number {
  return computeOutOfStatePtetAddback(input, stateCode, math, confirmedOstcStates).outOfStateAddbackCents;
}

export function ptetAddbackForStateCents(
  input: PtetSettlementInput,
  stateCode: FilingStateCode,
  math: Pick<LineMath, "line">,
  confirmedOstcStates?: ReadonlySet<FilingStateCode>,
): number {
  return computeStatePtetSummary(input, stateCode, math, confirmedOstcStates).addbackCents;
}

export function ptetExclusionForStateCents(input: PtetSettlementInput, stateCode: FilingStateCode, math: Pick<LineMath, "line">): number {
  return input.k1s?.length ? computeStatePtetSummary(input, stateCode, math).exclusionCents : 0;
}

export function adjustEntryForStatePtet(entry: StateResidency, input: PtetSettlementInput, math: Pick<LineMath, "line">): StateResidency {
  if (entry.residency === "full_year") return entry;
  const summary = computeStatePtetSummary(input, entry.state, math);
  if (!summary.hasElections || !summary.activeInYear) return entry;
  const deltaCents =
    summary.addbackTreatment === "addback"
      ? summary.inStateAddbackCents
      : summary.addbackTreatment === "exclusion"
        ? -summary.exclusionCents
        : 0;
  if (deltaCents === 0) return entry;
  const rawSource = entry.stateSourceIncomeCents;
  const rawFedAgiSource = entry.stateSourceFederalAgiCents;
  if (rawSource === undefined && rawFedAgiSource === undefined) return entry;
  return {
    ...entry,
    ...(rawSource !== undefined ? { stateSourceIncomeCents: sumSafeCents([math.line(rawSource), deltaCents]) } : {}),
    ...(rawFedAgiSource !== undefined ? { stateSourceFederalAgiCents: sumSafeCents([math.line(rawFedAgiSource), deltaCents]) } : {}),
  };
}

export function k1PtetPaidForStateCents(
  input: Pick<TaxReturnInput, "k1s"> & PtetFilingStatusFields,
  stateCode: FilingStateCode,
  math: Pick<LineMath, "line">,
): number {
  const elections = matchingK1PtetElections(input, stateCode);
  if (elections.length === 0) return 0;
  return sumSafeCents(elections.map((election) => math.line(election.entityPtetPaidCents)));
}

export function ptetOwnerCreditReceivedCents(
  input: PtetSettlementInput,
  stateCode: FilingStateCode,
  stateTaxBeforeCreditsCents: number,
  math: Pick<LineMath, "line">,
): number {
  if (!input.k1s || input.k1s.length === 0) return 0;
  const summary = computeStatePtetSummary(input, stateCode, math);
  if (summary.creditRefundability === "none") return 0;
  if (summary.creditRefundability === "refundable") return summary.ownerCreditCents;
  return Math.min(summary.ownerCreditCents, Math.max(0, stateTaxBeforeCreditsCents));
}

export function resolveOutOfStatePtetForOstc(
  claimingState: FilingStateCode,
  otherState: FilingStateCode,
  input: Pick<TaxReturnInput, "k1s"> & PtetFilingStatusFields,
  explicitEntityPtetCents: number | undefined,
  math: Pick<LineMath, "line">,
  warningsByState?: Map<FilingStateCode, EngineWarning[]>,
): OutOfStatePtetOstcResolution {
  const creditability = ptetOstcCreditabilityFor(claimingState);
  const reportedPtetPaidCents =
    explicitEntityPtetCents !== undefined ? math.line(explicitEntityPtetCents) : k1PtetPaidForStateCents(input, otherState, math);
  if (reportedPtetPaidCents <= 0) {
    return { reportedPtetPaidCents: 0, eligiblePtetPaidCents: 0, creditability };
  }
  const recordWarning = (warning: EngineWarning): EngineWarning => {
    if (warningsByState) {
      const list = warningsByState.get(claimingState) ?? [];
      if (!list.some((w) => w.code === warning.code && w.message === warning.message)) {
        list.push(warning);
        warningsByState.set(claimingState, list);
      }
    }
    return warning;
  };
  if (creditability === "disallowed") {
    return {
      reportedPtetPaidCents,
      eligiblePtetPaidCents: 0,
      creditability,
      warning: recordWarning({
        code: "STATE_OSTC_PTET_DISALLOWED",
        message: `${claimingState} does not allow a resident other-state tax credit for entity-level PTET paid to ${otherState}.`,
      }),
    };
  }
  if (creditability === "substantially_similar") {
    return {
      reportedPtetPaidCents,
      eligiblePtetPaidCents: reportedPtetPaidCents,
      creditability,
      warning: recordWarning({
        code: "STATE_OSTC_PTET_SIMILARITY_REVIEW",
        message: `${claimingState} allows a resident credit for entity-level PTET paid to ${otherState} only if ${otherState}'s PTET is substantially similar to ${claimingState}'s tax. Verify statutory eligibility before filing.`,
      }),
    };
  }
  return { reportedPtetPaidCents, eligiblePtetPaidCents: reportedPtetPaidCents, creditability };
}

export function applyPtetCreditSettlement<T extends StateReturnResult>(
  state: T,
  input: PtetSettlementInput,
  math: Pick<LineMath, "line">,
  options?: PtetSettlementOptions,
): T {
  if (state.status !== "calculated" || state.code === "none") return state;
  const outOfState = computeOutOfStatePtetAddback(input, state.code, math, options?.confirmedOstcStates);
  const summary = computeStatePtetSummary(input, state.code, math, options?.confirmedOstcStates);
  if (!summary.hasElections && outOfState.outOfStateAddbackCents <= 0) return state;
  const { addbackFields, reconciledLines, ostcOnlyWarnings } = reconcilePtetAddbackSettlement(
    state,
    summary.inStateAddbackCents,
    summary.outOfStateAddbackCents,
    outOfState.ostcOnlyStates,
  );
  if (!summary.hasElections) {
    return { ...state, ...addbackFields, lines: reconciledLines, warnings: [...state.warnings, ...ostcOnlyWarnings] };
  }
  if (!summary.activeInYear) {
    const warning: EngineWarning = {
      code: "STATE_PTET_INACTIVE_YEAR",
      message: `${state.code} did not have an active PTET regime in tax year ${input.taxYear}; K-1 PTET election entries for ${state.code} were not applied.`,
    };
    return { ...state, ...addbackFields, lines: reconciledLines, warnings: [...state.warnings, warning, ...ostcOnlyWarnings] };
  }
  const creditCents = summary.creditRefundability === "none" ? 0 : summary.ownerCreditCents;
  const isNonrefundable =
    summary.creditRefundability === "nonrefundable_carryforward" || summary.creditRefundability === "nonrefundable_no_carryforward";
  const maxEligibleTaxCents = !isNonrefundable
    ? state.totalTaxCents
    : options?.absorbedRefundableCreditsCents !== undefined
      ? sumSafeCents([state.totalTaxCents, Math.max(0, options.absorbedRefundableCreditsCents)])
      : options?.eligibleTaxCents !== undefined
        ? Math.max(0, options.eligibleTaxCents)
        : state.totalTaxCents;
  const eligibleTaxCents =
    options?.eligibleTaxCents !== undefined ? Math.max(0, Math.min(maxEligibleTaxCents, options.eligibleTaxCents)) : state.totalTaxCents;
  const appliedToTaxCents = Math.min(eligibleTaxCents, creditCents);
  const remainderCents = sumSafeCents([creditCents, -appliedToTaxCents]);
  const excessRefundableCents = summary.creditRefundability === "refundable" ? remainderCents : 0;
  const carryforwardCents = summary.creditRefundability === "nonrefundable_carryforward" ? remainderCents : 0;
  const totalBenefitCents = sumSafeCents([appliedToTaxCents, excessRefundableCents]);
  const rawTotalTaxCents = sumSafeCents([state.totalTaxCents, -appliedToTaxCents]);
  const freedRefundableCents = rawTotalTaxCents < 0 ? -rawTotalTaxCents : 0;
  const newTotalTaxCents = Math.max(0, rawTotalTaxCents);
  const newRefundableCreditsCents = sumSafeCents([state.refundableCreditsCents ?? 0, excessRefundableCents, freedRefundableCents]);
  const prevBalanceCents = sumSafeCents([state.refundCents, -state.amountOwedCents]);
  const newBalanceCents = sumSafeCents([prevBalanceCents, totalBenefitCents]);
  const appliedExclusionCents = state.ptetExclusionCents ?? state.lines.find((row) => row.line === "PTET-EXCL")?.amountCents ?? 0;
  const ptetLines: StateReturnLine[] = [];
  const isNyIt201Refundable = state.code === "NY" && state.formName === "Form IT-201" && excessRefundableCents > 0;
  const hasExistingNyLine71 = isNyIt201Refundable && reconciledLines.some((row) => row.line === "71");
  if (isNyIt201Refundable && !hasExistingNyLine71) {
    ptetLines.push({ line: "71", label: "Other refundable credits (Form IT-653 PTET credit)", amountCents: excessRefundableCents });
  }
  if (creditCents > 0) {
    ptetLines.push({
      line: "PTET-CR",
      label: `${state.code} PTET credit (${summary.creditRefundability === "refundable" ? "refundable" : "nonrefundable"})`,
      amountCents: totalBenefitCents,
    });
  }
  if (carryforwardCents > 0) {
    ptetLines.push({
      line: "PTET-CF",
      label: `${state.code} PTET credit carryforward${summary.carryforwardYears !== undefined ? ` (${summary.carryforwardYears}-year limit)` : ""}`,
      amountCents: carryforwardCents,
    });
  }
  const nextWarnings = [...state.warnings, ...ostcOnlyWarnings];
  if (carryforwardCents > 0) {
    nextWarnings.push({
      code: "STATE_PTET_CREDIT_CARRYFORWARD",
      message: `${state.code} nonrefundable PTET credit exceeded current-year tax liability; remaining unused credit carries forward${summary.carryforwardYears !== undefined ? ` for up to ${summary.carryforwardYears} years` : ""}.`,
    });
  }
  const ptetAbsorbed = summary.creditRefundability === "refundable" ? appliedToTaxCents : 0;
  const nextAbsorbed = Math.max(0, sumSafeCents([state.absorbedRefundableCreditsCents ?? 0, -freedRefundableCents, ptetAbsorbed]));
  const settled: T = {
    ...state,
    totalTaxCents: newTotalTaxCents,
    ...(newRefundableCreditsCents > 0 ? { refundableCreditsCents: newRefundableCreditsCents } : {}),
    ...(nextAbsorbed > 0 ? { absorbedRefundableCreditsCents: nextAbsorbed } : {}),
    ...addbackFields,
    ...(appliedExclusionCents > 0 ? { ptetExclusionCents: appliedExclusionCents } : {}),
    ...(appliedToTaxCents > 0 ? { ptetCreditAppliedCents: appliedToTaxCents } : {}),
    ...(excessRefundableCents > 0 ? { ptetCreditRefundableCents: excessRefundableCents } : {}),
    ...(carryforwardCents > 0 ? { ptetCreditCarryforwardCents: carryforwardCents } : {}),
    refundCents: Math.max(0, newBalanceCents),
    amountOwedCents: Math.max(0, -newBalanceCents),
    lines: updateBalanceLines(
      reconciledLines,
      ptetLines,
      newBalanceCents,
      excessRefundableCents,
      totalBenefitCents > 0,
      hasExistingNyLine71 ? excessRefundableCents : 0,
      state.code,
    ),
    warnings: nextWarnings,
  };
  if (nextAbsorbed <= 0) delete settled.absorbedRefundableCreditsCents;
  return settled;
}

export function calculateSingleStateWithPtet(
  source: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  resolveStateModule: StateModuleResolver,
): { state: StateReturnResult; nc: NcD400Result } {
  const input = stateFilingInput(source);
  const output = input.state === "none" ? undefined : resolveStateModule(input.state)?.calculate(input, federal, math);
  if (!output) return { state: uncalculatedStateResult(input, federal, math), nc: emptyNcD400() };
  const settlementOptions =
    output.ptetCreditEligibleTaxCents !== undefined || output.absorbedRefundableCreditsCents !== undefined
      ? {
          ...(output.ptetCreditEligibleTaxCents !== undefined ? { eligibleTaxCents: output.ptetCreditEligibleTaxCents } : {}),
          absorbedRefundableCreditsCents: output.absorbedRefundableCreditsCents ?? 0,
        }
      : undefined;
  const state = applyPtetCreditSettlement(output.state, input, math, settlementOptions);
  const nc = output.nc
    ? { ...output.nc, ncTaxCents: state.totalTaxCents, refundOrOwedCents: sumSafeCents([state.refundCents, -state.amountOwedCents]) }
    : emptyNcD400();
  return { state, nc };
}

export function k1PtetScopeWarnings(
  input: Pick<TaxReturnInput, "state" | "partYearStates"> &
    Partial<Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse" | "k1s" | "ptetNotElectedConfirmed">>,
): EngineWarning[] {
  const eligibleK1s = eligibleK1sForFilingStatus(input);
  if (eligibleK1s.length === 0 || input.ptetNotElectedConfirmed === true || eligibleK1s.some((k1) => (k1.ptetElections?.length ?? 0) > 0)) {
    return [];
  }
  const taxYear = input.taxYear ?? 2025;
  const activeStates: FilingStateCode[] = input.partYearStates
    ? input.partYearStates.map((entry) => entry.state)
    : input.state !== "none"
      ? [input.state]
      : [];
  const ptetStates = [...new Set(activeStates.filter((code) => isPtetActiveInYear(code, taxYear)))].sort((a, b) => a.localeCompare(b));
  if (ptetStates.length === 0) return [];
  const message = `Schedule K-1 pass-through income is reported in PTET-eligible state(s) (${ptetStates.join(", ")}) with no PTET elections entered. Confirm whether any partnership or S-corporation elected PTET, or set ptetNotElectedConfirmed: true.`;
  return [{ code: "STATE_PTET_REVIEW", message }];
}
