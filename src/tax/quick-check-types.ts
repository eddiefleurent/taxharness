import type { FilingStatus } from "./core/schemas.js";

export interface PriorReturnDiffContext {
  priorTaxYear?: number;
  filingStatus?: FilingStatus;
  dependentCount?: number;
  payers?: readonly string[];
  hadBrokerage?: boolean;
  hadBankInterest?: boolean;
  hadSideGig?: boolean;
  hadRetirement?: boolean;
}

export interface MissingDocCategory {
  id: "brokerage" | "bank_interest" | "crypto" | "side_gig" | "retirement_hsa" | "home_education";
  label: string;
  examples: string;
  status: "present" | "missing";
  matchedCount: number;
  priorYearHad?: boolean;
}

export interface DeductionOpportunity {
  id: string;
  title: string;
  reason: string;
  targetAnchor: string;
  status: "available" | "entered";
  maxPotentialSavingsCents?: number;
}

export interface ItemizedGapSummary {
  standardDeductionCents: number;
  currentItemizedCents: number;
  unenteredStateWithholdingCents?: number;
  remainingToBeatStandardCents: number;
  likelyItemizing: boolean;
  note?: string;
}
