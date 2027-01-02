import type { CapitalLot } from "../tax/core/schemas.js";
import { saleDateKey } from "./dedupe-lots.js";

type ElectionField =
  | "isQsbs"
  | "qsbsIssuer"
  | "qsbsAcquiredDate"
  | "qsbsExclusionPercent"
  | "qsbsPriorEligibleGainCents"
  | "qsbsPriorExcludedCents"
  | "qsbsAggregateBasisCents"
  | "section1045RolloverCostCents"
  | "section1045ReplacementDate"
  | "section1045ReplacementIssuer"
  | "qofDeferredGainCents"
  | "qofEin"
  | "qofInvestmentDate"
  | "isMarkToMarket";

type LotElections = Partial<Pick<CapitalLot, ElectionField>>;

type BoolElectionField = "isQsbs" | "isMarkToMarket";
type CentsElectionField =
  | "qsbsPriorEligibleGainCents"
  | "qsbsPriorExcludedCents"
  | "qsbsAggregateBasisCents"
  | "section1045RolloverCostCents"
  | "qofDeferredGainCents";
type TextElectionField = "qsbsIssuer" | "section1045ReplacementIssuer" | "qofEin";
type DateElectionField = "qsbsAcquiredDate" | "section1045ReplacementDate" | "qofInvestmentDate";

const BOOL_ELECTION_FIELDS: readonly BoolElectionField[] = ["isQsbs", "isMarkToMarket"];
const CENTS_ELECTION_FIELDS: readonly CentsElectionField[] = [
  "qsbsPriorEligibleGainCents",
  "qsbsPriorExcludedCents",
  "qsbsAggregateBasisCents",
  "section1045RolloverCostCents",
  "qofDeferredGainCents",
];
const TEXT_ELECTION_FIELDS: readonly TextElectionField[] = ["qsbsIssuer", "section1045ReplacementIssuer", "qofEin"];
const DATE_ELECTION_FIELDS: readonly DateElectionField[] = ["qsbsAcquiredDate", "section1045ReplacementDate", "qofInvestmentDate"];

export const LOT_ELECTION_CONFLICT_MESSAGE =
  "duplicate lot(s) report conflicting tax election fields (QSBS, Section 1045, QOF, or Mark-to-Market) compared to the matching lot. TaxHarness kept the surviving lot values. Verify the conflicting election fields before filing.";

function canonicalText(value: string | undefined): string {
  return value?.trim().replace(/\s+/g, " ").toLowerCase() ?? "";
}

function canonicalDate(value: string | undefined): string {
  return saleDateKey(value);
}

const UNSET_LOT_ELECTIONS: LotElections = {
  isQsbs: undefined,
  qsbsIssuer: undefined,
  qsbsAcquiredDate: undefined,
  qsbsExclusionPercent: undefined,
  qsbsPriorEligibleGainCents: undefined,
  qsbsPriorExcludedCents: undefined,
  qsbsAggregateBasisCents: undefined,
  section1045RolloverCostCents: undefined,
  section1045ReplacementDate: undefined,
  section1045ReplacementIssuer: undefined,
  qofDeferredGainCents: undefined,
  qofEin: undefined,
  qofInvestmentDate: undefined,
  isMarkToMarket: undefined,
};

export function withoutLotElections<T extends LotElections>(lot: T): T {
  return { ...lot, ...UNSET_LOT_ELECTIONS };
}

export function isLotElectionSubset(subset: LotElections, superset: LotElections): boolean {
  for (const field of BOOL_ELECTION_FIELDS) {
    const subVal = subset[field];
    if (subVal !== undefined && superset[field] !== subVal) return false;
  }
  if (subset.qsbsExclusionPercent !== undefined && superset.qsbsExclusionPercent !== subset.qsbsExclusionPercent) return false;
  for (const field of CENTS_ELECTION_FIELDS) {
    const subVal = subset[field];
    if (subVal !== undefined && superset[field] !== subVal) return false;
  }
  for (const field of TEXT_ELECTION_FIELDS) {
    const subCanon = canonicalText(subset[field]);
    if (subCanon !== "" && canonicalText(superset[field]) !== subCanon) return false;
  }
  for (const field of DATE_ELECTION_FIELDS) {
    const subCanon = canonicalDate(subset[field]);
    if (subCanon !== "" && canonicalDate(superset[field]) !== subCanon) return false;
  }
  return true;
}

export function mergeLotElections<T extends LotElections>(target: T, source: LotElections): { lot: T; conflicted: boolean } {
  const patch: LotElections = {};
  let changed = false;
  let conflicted = false;

  for (const field of BOOL_ELECTION_FIELDS) {
    const incoming = source[field];
    if (incoming === undefined) continue;
    const existing = target[field];
    if (existing === undefined) {
      patch[field] = incoming;
      changed = true;
    } else if (existing !== incoming) {
      conflicted = true;
    }
  }

  if (source.qsbsExclusionPercent !== undefined) {
    if (target.qsbsExclusionPercent === undefined) {
      patch.qsbsExclusionPercent = source.qsbsExclusionPercent;
      changed = true;
    } else if (target.qsbsExclusionPercent !== source.qsbsExclusionPercent) {
      conflicted = true;
    }
  }

  for (const field of CENTS_ELECTION_FIELDS) {
    const incoming = source[field];
    if (incoming === undefined) continue;
    const existing = target[field];
    if (existing === undefined) {
      patch[field] = incoming;
      changed = true;
    } else if (existing !== incoming) {
      conflicted = true;
    }
  }

  for (const field of TEXT_ELECTION_FIELDS) {
    const incoming = source[field];
    const incomingCanon = canonicalText(incoming);
    if (incomingCanon === "" || incoming === undefined) continue;
    const existingCanon = canonicalText(target[field]);
    if (existingCanon === "") {
      patch[field] = incoming.trim();
      changed = true;
    } else if (existingCanon !== incomingCanon) {
      conflicted = true;
    }
  }

  for (const field of DATE_ELECTION_FIELDS) {
    const incoming = source[field];
    const incomingCanon = canonicalDate(incoming);
    if (incomingCanon === "" || incoming === undefined) continue;
    const existingCanon = canonicalDate(target[field]);
    if (existingCanon === "") {
      patch[field] = incoming.trim();
      changed = true;
    } else if (existingCanon !== incomingCanon) {
      conflicted = true;
    }
  }

  return { lot: changed ? { ...target, ...patch } : target, conflicted };
}
