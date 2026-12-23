import type { FilingStatus, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
export const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

export function makeWageReturn(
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
      {
        id: "w2-primary",
        employer: "Primary Employer",
        owner: "primary",
        box1WagesCents: primaryWagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
        state,
      },
      ...(spouseWagesCents > 0
        ? [
            {
              id: "w2-spouse",
              employer: "Spouse Employer",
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

export function makeDependent(qualifyingChildUnder17: boolean) {
  return {
    firstName: "Child",
    lastName: "Tester",
    relationship: "child" as const,
    qualifyingChildUnder17,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  };
}
