import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { FilingStateCode } from "../../src/tax/states/registry.js";
import type { CitedMethod } from "./multi-state-methods.js";

export type MultiStateFilingStatus = "single" | "mfj" | "hoh";

export type MultiStateProfile =
  | "no_tax_home_commuter"
  | "high_earner_commuter"
  | "mid_year_mover"
  | "high_earner_mover"
  | "resident_two_work_states"
  | "reciprocal_commuter"
  | "paired_commuter"
  | "paired_reciprocal_commuter"
  | "paired_mover";

export interface MultiStateVector {
  id: string;
  state: FilingStateCode;
  residency: StateResidency["residency"];
  profile: MultiStateProfile;
  filingStatus: MultiStateFilingStatus;
  draft: TaxReturnInputDraft;
  residentDraft: TaxReturnInputDraft;
  sourceCents: number;
  incomeCents: number;
  method: CitedMethod;
  otherStates: { state: FilingStateCode; sourceCents: number; method: CitedMethod }[];
  reverseCredit?: boolean;
  exempt: boolean;
}
