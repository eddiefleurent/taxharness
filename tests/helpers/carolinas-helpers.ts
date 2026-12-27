import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

export type Extra = Partial<TaxReturnInputDraft>;
export type Result = ReturnType<typeof calculateReturn>;
type Pension = NonNullable<TaxReturnInputDraft["form1099Rs"]>[number];
type Residency = NonNullable<TaxReturnInputDraft["partYearStates"]>[number];

export const cents = (dollars: number) => Math.round(dollars * 100);

export const wage = (owner: "primary" | "spouse", state: string, dollars: number, withheld = 0) => ({
  id: `w-${owner}-${state}-${dollars}`,
  owner,
  employer: "Synthetic Employer",
  state,
  box1WagesCents: cents(dollars),
  box2FedWithheldCents: 0,
  box16StateWagesCents: cents(dollars),
  box17StateWithheldCents: cents(withheld),
});

export const pension = (dollars: number, extra: Partial<Pension> = {}): Pension => ({
  id: `r-${dollars}`,
  payer: "Synthetic Plan",
  box1GrossDistributionCents: cents(dollars),
  box2aTaxableAmountCents: cents(dollars),
  box7DistributionCode: "7",
  ...extra,
});

export const interest = (dollars: number, treasuryDollars = 0) => [
  { id: "int", payer: "Synthetic Bank", box1InterestCents: cents(dollars), box3UsTreasuryInterestCents: cents(treasuryDollars) },
];

export const taxedRefund = (dollars: number): Extra => ({
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents(dollars) }],
  priorYearItemizedDeductions: true,
  priorYearSaltPaidCents: cents(4_000),
  priorYearSaltCapCents: cents(10_000),
  priorYearItemizedExcessOverStandardCents: cents(dollars),
});

export const kids = (...ages: number[]): Extra => ({
  federalDependentCredits: {
    primaryTin: "work_ssn",
    spouseTin: "work_ssn",
    specialSituations: false,
    dependents: ages.map((age) => ({ age, qualifyingChildUnder17: age < 17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const })),
  },
});

export function returnFor(state: "NC" | "SC", taxYear: TaxYear, filingStatus: FilingStatus, extra: Extra): Result {
  return calculateReturn({ taxYear, filingStatus, state, roundingMode: "wholeDollar", ...extra });
}

export const taxable = (result: Result) => result.state.taxableIncomeCents / 100;
export const tax = (result: Result) => result.state.totalTaxCents / 100;
export const dollarsOn = (result: Result, line: string) => (result.state.lines.find((row) => row.line === line)?.amountCents ?? 0) / 100;
export const codes = (result: Result) => result.state.warnings.map((warning) => warning.code);

export function stateRow(result: Result, state: "NC" | "SC") {
  const row = (result.stateReturns ?? []).find((entry) => entry.code === state);
  if (!row) throw new Error(`No ${state} return`);
  return row;
}

export const residency = (state: "NC" | "SC", kind: Residency["residency"], sourceDollars?: number): Residency => ({
  state,
  residency: kind,
  ...(sourceDollars === undefined ? {} : { stateSourceIncomeCents: cents(sourceDollars) }),
});
