import type { FilingStatus, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";

export function makeReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  primaryWagesCents: number,
  spouseWagesCents = 0,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s: [
      ...(primaryWagesCents > 0
        ? [
            {
              id: "w2-p",
              employer: "Primary Co",
              owner: "primary" as const,
              box1WagesCents: primaryWagesCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
              state,
            },
          ]
        : []),
      ...(spouseWagesCents > 0
        ? [
            {
              id: "w2-s",
              employer: "Spouse Co",
              owner: "spouse" as const,
              box1WagesCents: spouseWagesCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
              state,
            },
          ]
        : []),
    ],
    ...overrides,
  };
}

export function oraclePct(cents: number, num: number, den: number): number {
  const n = BigInt(cents) * BigInt(num);
  const dVal = BigInt(den);
  return Number((n + dVal / 2n) / dVal);
}

export function makeChild(age?: number, qualifyingChildUnder17 = true) {
  return { qualifyingChildUnder17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, ...(age !== undefined ? { age } : {}) };
}
