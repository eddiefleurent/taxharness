import type { CapitalLot } from "../tax/core/schemas.js";
import { saleDateKey } from "./dedupe-lots.js";
import { normalizeParty } from "./multi-account-summary.js";

type BoolElectionKey = "isQsbs" | "isMarkToMarket";

type NumElectionKey =
  | "qsbsExclusionPercent"
  | "qsbsPriorEligibleGainCents"
  | "qsbsPriorExcludedCents"
  | "qsbsAggregateBasisCents"
  | "section1045RolloverCostCents"
  | "qofDeferredGainCents";

type TextElectionKey = "qsbsIssuer" | "section1045ReplacementIssuer" | "qofEin";

type DateElectionKey = "qsbsAcquiredDate" | "section1045ReplacementDate" | "qofInvestmentDate";

type ElectionFieldKey = BoolElectionKey | NumElectionKey | TextElectionKey | DateElectionKey;

type LotElections = Partial<Pick<CapitalLot, ElectionFieldKey>>;

export const LOT_ELECTION_CONFLICT_MESSAGE =
  "duplicate lot(s) report different special tax election fields (QSBS, Section 1045, QOF, or Mark-to-Market) than the matching lot already in the draft. TaxHarness kept the existing election values. Compare the source documents before filing.";

const BOOL_ELECTION_KEYS: readonly BoolElectionKey[] = ["isQsbs", "isMarkToMarket"];

const NUM_ELECTION_KEYS: readonly NumElectionKey[] = [
  "qsbsExclusionPercent",
  "qsbsPriorEligibleGainCents",
  "qsbsPriorExcludedCents",
  "qsbsAggregateBasisCents",
  "section1045RolloverCostCents",
  "qofDeferredGainCents",
];

const TEXT_ELECTION_KEYS: readonly TextElectionKey[] = ["qsbsIssuer", "section1045ReplacementIssuer", "qofEin"];

const DATE_ELECTION_KEYS: readonly DateElectionKey[] = ["qsbsAcquiredDate", "section1045ReplacementDate", "qofInvestmentDate"];

function normText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = normalizeParty(value);
  return normalized.length > 0 ? normalized : undefined;
}

function normDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const key = saleDateKey(value);
  return key.length > 0 ? key : undefined;
}

export function mergeLotElections<T extends LotElections>(kept: T, dropped: LotElections): { lot: T; changed: boolean; conflicts: number } {
  const patch: Partial<LotElections> = {};
  let changed = false;
  let hasConflict = false;

  const mergeBool = <K extends BoolElectionKey>(key: K) => {
    const incoming = dropped[key];
    if (incoming === undefined) return;
    const existing = kept[key];
    if (existing === undefined) {
      patch[key] = incoming;
      changed = true;
    } else if (existing !== incoming) {
      hasConflict = true;
    }
  };

  const mergeNum = <K extends NumElectionKey>(key: K) => {
    const incoming = dropped[key];
    if (incoming === undefined) return;
    const existing = kept[key];
    if (existing === undefined) {
      patch[key] = incoming;
      changed = true;
    } else if (existing !== incoming) {
      hasConflict = true;
    }
  };

  const mergeText = <K extends TextElectionKey>(key: K) => {
    const incoming = dropped[key];
    const incomingNorm = normText(incoming);
    if (incomingNorm === undefined || incoming === undefined) return;
    const existingNorm = normText(kept[key]);
    if (existingNorm === undefined) {
      patch[key] = incoming.trim();
      changed = true;
    } else if (existingNorm !== incomingNorm) {
      hasConflict = true;
    }
  };

  const mergeDate = <K extends DateElectionKey>(key: K) => {
    const incoming = dropped[key];
    const incomingNorm = normDate(incoming);
    if (incomingNorm === undefined || incoming === undefined) return;
    const existingNorm = normDate(kept[key]);
    if (existingNorm === undefined) {
      patch[key] = incoming.trim();
      changed = true;
    } else if (existingNorm !== incomingNorm) {
      hasConflict = true;
    }
  };

  for (const key of BOOL_ELECTION_KEYS) mergeBool(key);
  for (const key of NUM_ELECTION_KEYS) mergeNum(key);
  for (const key of TEXT_ELECTION_KEYS) mergeText(key);
  for (const key of DATE_ELECTION_KEYS) mergeDate(key);

  return { lot: changed ? { ...kept, ...patch } : kept, changed, conflicts: hasConflict ? 1 : 0 };
}
