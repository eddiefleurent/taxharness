import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import type { K1PtetElection, TaxReturnInput } from "../core/schemas.js";
import { ptetRuleFor, type StatePtetRule } from "./ptet-rules.js";
import type { FilingStateCode, StateReturnLine, StateReturnResult } from "./types.js";

export type PtetSettlementInput = Pick<TaxReturnInput, "taxYear" | "k1s"> &
  Partial<Pick<TaxReturnInput, "state" | "partYearStates" | "filingStatus" | "qualifyingSurvivingSpouse">>;

interface OutOfStatePtetAddbackResolution {
  readonly outOfStateAddbackCents: number;
  readonly ostcOnlyStates: readonly FilingStateCode[];
}

export type PtetFilingStatusFields = Partial<Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse">>;

export function eligibleK1sForFilingStatus(
  input: Pick<TaxReturnInput, "k1s"> & PtetFilingStatusFields,
): NonNullable<TaxReturnInput["k1s"]> {
  if (!input.k1s || input.k1s.length === 0) return [];
  const includesSpouse = taxParamsFor(
    input.taxYear ?? 2025,
    input.filingStatus ?? "mfj",
    input.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  return includesSpouse ? input.k1s : input.k1s.filter((k1) => k1.owner !== "spouse");
}

export function isInStatePtetElection(election: K1PtetElection, stateCode: FilingStateCode): boolean {
  return election.state === stateCode || (stateCode === "NY" && election.state === "NYC");
}

function isPtetResidentOfState(input: Pick<PtetSettlementInput, "state" | "partYearStates">, stateCode: FilingStateCode): boolean {
  if (input.partYearStates && input.partYearStates.length > 0) {
    const entry = input.partYearStates.find((item) => item.state === stateCode);
    return entry !== undefined && entry.residency !== "nonresident";
  }
  return input.state === stateCode;
}

const confirmedOstcStatesByInput = new WeakMap<PtetSettlementInput, ReadonlySet<FilingStateCode>>();

export function withConfirmedOstcStates<T extends PtetSettlementInput>(input: T, confirmedOstcStates: ReadonlySet<FilingStateCode>): T {
  const scoped = { ...input };
  confirmedOstcStatesByInput.set(scoped, confirmedOstcStates);
  return scoped;
}

function shouldAddbackOutOfStatePtet(rule: StatePtetRule | undefined, confirmedOstcStates?: ReadonlySet<FilingStateCode>): boolean {
  if (!rule) return false;
  if (rule.outOfStateAddbackTreatment === "all_out_of_state") return true;
  if (rule.outOfStateAddbackTreatment === "when_ostc_creditable") {
    return rule.ostcCreditability !== "disallowed" && (confirmedOstcStates?.size ?? 0) > 0;
  }
  return false;
}

function collectExplicitOstcPtetByOtherState(
  input: Pick<PtetSettlementInput, "partYearStates">,
  stateCode: FilingStateCode,
): Map<FilingStateCode, number> {
  const byOtherState = new Map<FilingStateCode, number>();
  const entries = input.partYearStates;
  if (!entries || entries.length === 0) return byOtherState;

  const residentEntry = entries.find((item) => item.state === stateCode);
  for (const item of residentEntry?.otherStateCredits ?? []) {
    if (item.otherState !== stateCode && (item.entityLevelPtetPaidCents ?? 0) > 0) {
      byOtherState.set(item.otherState, item.entityLevelPtetPaidCents ?? 0);
    }
  }
  for (const otherEntry of entries) {
    if (otherEntry.state === stateCode || byOtherState.has(otherEntry.state)) continue;
    const match = otherEntry.otherStateCredits?.find((item) => item.otherState === stateCode);
    if (match && (match.entityLevelPtetPaidCents ?? 0) > 0) {
      byOtherState.set(otherEntry.state, match.entityLevelPtetPaidCents ?? 0);
    }
  }
  return byOtherState;
}

export function computeOutOfStatePtetAddback(
  input: PtetSettlementInput,
  stateCode: FilingStateCode,
  math: Pick<LineMath, "line">,
  confirmedOstcStates?: ReadonlySet<FilingStateCode>,
): OutOfStatePtetAddbackResolution {
  const rule = ptetRuleFor(stateCode);
  const effectiveConfirmed = confirmedOstcStates ?? confirmedOstcStatesByInput.get(input);
  if (!shouldAddbackOutOfStatePtet(rule, effectiveConfirmed) || !isPtetResidentOfState(input, stateCode)) {
    return { outOfStateAddbackCents: 0, ostcOnlyStates: [] };
  }
  const requiresConfirmedOstc = rule?.outOfStateAddbackTreatment === "when_ostc_creditable";
  const isSourceEligible = (sourceState: FilingStateCode): boolean =>
    !requiresConfirmedOstc || (effectiveConfirmed?.has(sourceState) ?? false);

  const k1OutOfStateElections: K1PtetElection[] = [];
  const k1CoveredStates = new Set<FilingStateCode>();
  for (const k1 of eligibleK1sForFilingStatus(input)) {
    for (const election of k1.ptetElections ?? []) {
      if (isInStatePtetElection(election, stateCode)) continue;
      const sourceState: FilingStateCode = election.state === "NYC" ? "NY" : election.state;
      if (!isSourceEligible(sourceState)) continue;
      k1OutOfStateElections.push(election);
      k1CoveredStates.add(sourceState);
    }
  }

  const k1AddbackCents = sumSafeCents(
    k1OutOfStateElections.map((election) => math.line(election.federalDeductionAddbackCents ?? election.entityPtetPaidCents)),
  );

  const explicitByOtherState = collectExplicitOstcPtetByOtherState(input, stateCode);
  const ostcOnlyAmounts: number[] = [];
  const ostcOnlyStates: FilingStateCode[] = [];
  for (const [otherState, amountCents] of explicitByOtherState.entries()) {
    if (k1CoveredStates.has(otherState) || !isSourceEligible(otherState)) continue;
    const rounded = math.line(amountCents);
    if (rounded > 0) {
      ostcOnlyAmounts.push(rounded);
      ostcOnlyStates.push(otherState);
    }
  }
  ostcOnlyStates.sort((a, b) => a.localeCompare(b));

  return { outOfStateAddbackCents: sumSafeCents([k1AddbackCents, ...ostcOnlyAmounts]), ostcOnlyStates };
}

export function appliedPtetAddbackFromState(state: Pick<StateReturnResult, "ptetAddbackCents" | "lines">): number {
  if (state.ptetAddbackCents !== undefined) return state.ptetAddbackCents;
  const inStateLine = state.lines.find((row) => row.line === "PTET-ADD")?.amountCents ?? 0;
  const outOfStateLine = state.lines.find((row) => row.line === "PTET-OOS-ADD")?.amountCents ?? 0;
  return sumSafeCents([inStateLine, outOfStateLine]);
}

function reconcilePtetAddbackLines(
  lines: readonly StateReturnLine[],
  stateCode: FilingStateCode,
  inStateAddbackCents: number,
  outOfStateAddbackCents: number,
): StateReturnLine[] {
  if (outOfStateAddbackCents <= 0) return [...lines];
  if (lines.some((row) => row.line === "PTET-OOS-ADD")) return [...lines];
  const combinedTotal = sumSafeCents([inStateAddbackCents, outOfStateAddbackCents]);
  const index = lines.findIndex((row) => row.line === "PTET-ADD" && row.amountCents === combinedTotal);
  if (index < 0) return [...lines];
  const existing = lines[index];
  if (!existing) return [...lines];
  const replacement: StateReturnLine[] = [];
  if (inStateAddbackCents > 0) {
    replacement.push({ ...existing, amountCents: inStateAddbackCents });
  }
  replacement.push({
    line: "PTET-OOS-ADD",
    label: `${stateCode} out-of-state PTET federal deduction add-back`,
    amountCents: outOfStateAddbackCents,
  });
  return [...lines.slice(0, index), ...replacement, ...lines.slice(index + 1)];
}

export function reconcilePtetAddbackSettlement(
  state: Pick<StateReturnResult, "code" | "ptetAddbackCents" | "lines">,
  inStateAddbackCents: number,
  outOfStateAddbackCents: number,
  ostcOnlyStates: readonly FilingStateCode[],
): {
  addbackFields: Pick<StateReturnResult, "ptetAddbackCents" | "inStatePtetAddbackCents" | "outOfStatePtetAddbackCents">;
  reconciledLines: StateReturnLine[];
  ostcOnlyWarnings: EngineWarning[];
} {
  const stateCode = state.code === "none" ? undefined : state.code;
  const appliedAddbackCents = appliedPtetAddbackFromState(state);
  const appliedInState = Math.min(appliedAddbackCents, inStateAddbackCents);
  const appliedOutOfState = Math.min(sumSafeCents([appliedAddbackCents, -appliedInState]), outOfStateAddbackCents);
  const reconciledLines = stateCode
    ? reconcilePtetAddbackLines(state.lines, stateCode, appliedInState, appliedOutOfState)
    : [...state.lines];
  const ostcOnlyWarnings: EngineWarning[] =
    stateCode && ostcOnlyStates.length > 0 && appliedOutOfState > 0
      ? [
          {
            code: "STATE_OSTC_PTET_ADDBACK_REVIEW",
            message: `${stateCode} added back out-of-state entity-level PTET reported in otherStateCredits for ${ostcOnlyStates.join(", ")} without a matching Schedule K-1 PTET election entry. Verify the K-1 federal deduction add-back amount before filing.`,
          },
        ]
      : [];
  return {
    addbackFields: {
      ...(appliedAddbackCents > 0 ? { ptetAddbackCents: appliedAddbackCents } : {}),
      ...(appliedInState > 0 ? { inStatePtetAddbackCents: appliedInState } : {}),
      ...(appliedOutOfState > 0 ? { outOfStatePtetAddbackCents: appliedOutOfState } : {}),
    },
    reconciledLines,
    ostcOnlyWarnings,
  };
}

function resolveBalanceLineCode(line: string, isRefund: boolean, stateCode?: FilingStateCode): string {
  if (!isRefund) return line;
  if (line === "Balance due" || line === "Owed") return "Refund";
  if (line === "owed") return "refund";
  if (stateCode === "CA" && line === "114") return "115";
  if (stateCode === "CA" && line === "121") return "125";
  if (stateCode === "MO" && line === "20") return "21";
  if (stateCode === "AZ" && line === "89") return "88";
  if (stateCode === "AZ" && line === "87") return "86";
  return line;
}

export function updateBalanceLines(
  lines: readonly StateReturnLine[],
  ptetLines: readonly StateReturnLine[],
  newBalanceCents: number,
  excessRefundableCents: number,
  balanceChanged: boolean,
  nyLine71MergeCents: number,
  stateCode?: FilingStateCode,
): StateReturnLine[] {
  const result = lines.map((row) => {
    if (nyLine71MergeCents > 0 && row.line === "71") {
      return {
        ...row,
        label: "Other refundable credits (STAR adjustment & Form IT-653 PTET credit)",
        amountCents: sumSafeCents([row.amountCents, nyLine71MergeCents]),
      };
    }
    if (excessRefundableCents > 0 && row.line === "76" && row.label === "Total payments") {
      return { ...row, amountCents: sumSafeCents([row.amountCents, excessRefundableCents]) };
    }
    return row;
  });
  let balanceIndex = -1;
  for (let i = result.length - 1; i >= 0; i--) {
    const label = result[i]?.label ?? "";
    if (/(?:refund|amount owed)$/i.test(label)) {
      balanceIndex = i;
      break;
    }
  }
  if (balanceIndex >= 0 && balanceChanged) {
    const existing = result[balanceIndex];
    if (existing) {
      const isRefund = newBalanceCents >= 0;
      const updatedLabel = existing.label.replace(/(?:refund|amount owed)$/i, isRefund ? "refund" : "amount owed");
      result[balanceIndex] = {
        ...existing,
        line: resolveBalanceLineCode(existing.line, isRefund, stateCode),
        label: updatedLabel,
        amountCents: Math.abs(newBalanceCents),
      };
    }
  }
  if (ptetLines.length === 0) return result;
  if (balanceIndex >= 0) {
    return [...result.slice(0, balanceIndex), ...ptetLines, ...result.slice(balanceIndex)];
  }
  return [...result, ...ptetLines];
}
