import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

export const fence = "MULTI_STATE_APPORTIONMENT_UNSUPPORTED";
export const roundingModes = ["cents", "wholeDollar"] as const;

export function wage(id: string, state: string, box1WagesCents: number, box17StateWithheldCents = 0) {
  return { id, state, owner: "primary" as const, employer: "Synthetic", box1WagesCents, box2FedWithheldCents: 0, box17StateWithheldCents };
}

export function partYear(state: StateResidency["state"], apportionmentRatio?: number): StateResidency {
  return { state, residency: "part_year", apportionmentRatio };
}

export function apportioned(base: number, num: number, den: number, quantum = 1): number {
  const scaledDenominator = BigInt(den) * BigInt(quantum);
  return Number((2n * BigInt(base) * BigInt(num) + scaledDenominator) / (2n * scaledDenominator)) * quantum;
}

export const fenceCodes = (input: TaxReturnInputDraft) => filingReadiness(input, calculateReturn(input)).reasons.map(({ code }) => code);
