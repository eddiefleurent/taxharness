import type { FILING_STATUSES, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/index.js";

export type Residency = "part_year" | "nonresident";
export type Entry = NonNullable<TaxReturnInputDraft["partYearStates"]>[number];

export function draft(
  state: FilingStateCode,
  taxYear: TaxYear,
  filingStatus: (typeof FILING_STATUSES)[number],
  mode: RoundingMode,
  wagesCents: number,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: mode,
    w2s: [
      { id: "w", owner: "primary", employer: "Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
    ],
  };
}

export function rowFor(base: TaxReturnInputDraft, entry: Entry) {
  return calculateReturn({ ...base, partYearStates: [entry] }).stateReturns![0]!;
}

export function scaled(cents: number, bp: number, scale: bigint): number {
  const ratioNum = scale === 0n ? BigInt(bp) : (2n * BigInt(bp) * scale + 10_000n) / 20_000n;
  const ratioDen = scale === 0n ? 10_000n : scale;
  return Number((2n * BigInt(cents) * ratioNum + ratioDen) / (2n * ratioDen));
}

export function entryFor(state: FilingStateCode, residency: Residency, ratio: number, taxYear: TaxYear): Entry {
  const days = taxYear % 4 === 0 ? 366 : 365;
  return {
    state,
    residency,
    apportionmentRatio: ratio,
    ...(residency === "part_year" && (state === "MA" || state === "HI" || state === "ID")
      ? { residentDays: Math.round(days * ratio) }
      : {}),
  };
}

export const RATIO_OF_TAX_STATES = ["AR", "CT", "IA", "KS", "ME", "MO", "MT", "ND", "NE", "NM", "OK", "RI", "UT", "VT", "WV"] as const;
export const codes = (warnings: readonly { code: string }[]) => warnings.map((w) => w.code);
export const withDeps = (base: TaxReturnInputDraft, count: number): TaxReturnInputDraft => ({
  ...base,
  federalDependentCredits: {
    primaryTin: "work_ssn",
    specialSituations: false,
    dependents: Array.from({ length: count }, () => ({
      qualifyingChildUnder17: true,
      meetsCitizenshipRequirement: true,
      tin: "work_ssn" as const,
    })),
  },
  earnedIncomeCredit: { allRequiredSsnsValidForEmployment: true, qualifyingChildrenCount: count },
});
export const ltcgLot = (gainCents: number, term: "short" | "long") => ({
  id: `g-${term}`,
  source: "1099-b" as const,
  broker: "Broker",
  description: "Asset",
  term,
  proceedsCents: gainCents,
  costBasisCents: 0,
});
