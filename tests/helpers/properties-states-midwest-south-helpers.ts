import { expect } from "vitest";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import type { calculateReturn } from "../../src/tax/engine.js";
import { type SeededRng, TAX_YEARS } from "./property-harness.js";

export const STATES = ["OH", "MN", "WI", "MO", "KS", "NE", "OK", "AR", "LA", "AL", "MS", "SC"] as const;

export type TargetState = (typeof STATES)[number];

export const wageReturn = (
  state: TargetState,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  withholdingCents = 0,
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  state,
  w2s: [
    {
      id: "w2",
      owner: "primary",
      employer: "Employer",
      box1WagesCents: wagesCents,
      box2FedWithheldCents: 0,
      state,
      box17StateWithheldCents: withholdingCents,
    },
  ],
});

export const treasuryReturn = (
  state: TargetState,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  treasuryCents: number,
): TaxReturnInputDraft => ({
  ...wageReturn(state, taxYear, filingStatus, wagesCents),
  form1099Ints: [{ id: "int", payer: "Broker", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
});

export function stateLine(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
}

export function expectIntegerState(result: ReturnType<typeof calculateReturn>): void {
  const { state } = result;
  const amounts = [
    state.taxableIncomeCents,
    state.totalTaxCents,
    state.withholdingCents,
    state.estimatedPaymentsCents,
    state.refundableCreditsCents ?? 0,
    state.refundCents,
    state.amountOwedCents,
    ...state.lines.map((line) => line.amountCents),
  ];
  for (const amount of amounts) expect(Number.isSafeInteger(amount)).toBe(true);
  expect(state.taxableIncomeCents).toBeGreaterThanOrEqual(0);
  expect(state.totalTaxCents).toBeGreaterThanOrEqual(0);
  expect(state.refundCents).toBeGreaterThanOrEqual(0);
  expect(state.amountOwedCents).toBeGreaterThanOrEqual(0);
  expect(state.refundCents === 0 || state.amountOwedCents === 0).toBe(true);
  expect(state.refundCents - state.amountOwedCents).toBe(
    state.withholdingCents + state.estimatedPaymentsCents + (state.refundableCreditsCents ?? 0) - state.totalTaxCents,
  );
}

export const randomCase = (rng: SeededRng) => ({
  state: rng.pick(STATES),
  taxYear: rng.pick(TAX_YEARS),
  filingStatus: rng.pick(FILING_STATUSES),
  wagesCents: rng.int(0, 60_000_000),
});
