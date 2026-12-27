import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

const cents = (dollars: number) => dollars * 100;

interface Facts {
  taxYear: TaxReturnInputDraft["taxYear"];
  filingStatus: FilingStatus;
  state: FilingStateCode;
  wages: number;
  iso: number;
  refund: number;
  entered?: number;
}

function draft({ taxYear, filingStatus, state, wages, iso, refund, entered }: Facts): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    isoBargainElementCents: cents(iso),
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: cents(wages), box2FedWithheldCents: 0 }],
    form1099Gs: refund > 0 ? [{ id: "g", box2StateLocalRefundCents: cents(refund) }] : [],
    priorYearStateRefundWorksheet: {
      itemizedDeductions: true,
      saltPaidCents: cents(9_000),
      itemizedExcessOverStandardCents: cents(9_000),
      saltCapCents: cents(10_000),
    },
    scheduleA: { stateAndLocalTaxesCents: cents(5_000), mortgageInterestCents: cents(40_000) },
    ...(entered !== undefined && { amtPreferences: { taxRefundAdjustmentCents: cents(entered) } }),
  };
}

const calculate = (facts: Facts) => calculateReturn(draft(facts));
const couple = { taxYear: 2025, filingStatus: "mfj", state: "TX", wages: 250_000, iso: 150_000 } as const;

describe("Form 6251 line 2b, a taxable state refund", () => {
  it("takes a $4,000 taxable refund out of alternative minimum taxable income", () => {
    const without = calculate({ ...couple, refund: 0 }).federal;
    const withRefund = calculate({ ...couple, refund: 4_000 }).federal;
    expect(withRefund.taxableStateTaxRefundCents).toBe(cents(4_000));
    expect(withRefund.agiCents).toBe(without.agiCents + cents(4_000));
    expect(withRefund.form6251?.taxRefundCents).toBe(cents(4_000));
    expect(withRefund.form6251?.amtiCents).toBe(cents(250_000 - 40_000 + 150_000));
    expect(withRefund.form6251?.tentativeMinimumTaxCents).toBe(cents((360_000 - 137_000) * 0.26));
    expect(withRefund.totalTaxCents).toBe(without.totalTaxCents);
  });

  it("counts an entered line 2b amount once, and keeps the larger of the two", () => {
    const amti = (entered: number) => calculate({ ...couple, refund: 4_000, entered }).federal.form6251?.amtiCents;
    expect(amti(4_000)).toBe(cents(360_000));
    expect(amti(1_000)).toBe(cents(360_000));
    expect(amti(6_500)).toBe(cents(357_500));
  });

  it("prints the refund on line 2b and adds up to line 4", () => {
    const input = TaxReturnInputSchema.parse(draft({ ...couple, refund: 4_000 }));
    const { text } = mapForm6251Fields(input, calculateReturn(input));
    const F = FORM_6251_FIELDS;
    const read = (field: string) => Number((text[field] ?? "0").replace(/[$,]/g, ""));
    expect(read(F.line2bTaxRefund)).toBe(4_000);
    expect(text[F.line3OtherAdjustments]).toBeUndefined();
    expect(read(F.line4Amti)).toBe(
      read(F.line1b) + read(F.line2aTaxesOrStandardDeduction) - read(F.line2bTaxRefund) + read(F.line2iIncentiveStockOptions),
    );
    expect(read(F.line4Amti)).toBe(360_000);
  });

  it("does not attach Form 6251 only because a refund was taxable", () => {
    expect(calculate({ ...couple, wages: 200_000, iso: 0, refund: 4_000 }).federal.form6251).toBeUndefined();
  });

  it("leaves the tentative minimum tax unchanged by a taxable refund in every year and status", () => {
    runProperty({
      name: "FORM_6251_LINE_2B_REFUND_NEUTRAL",
      runs: 200,
      baseSeed: 0x6251_002b,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        state: "TX" as const,
        wages: rng.int(60_000, 240_000),
        iso: rng.int(80_000, 900_000),
        refund: rng.int(1, 5_000),
      }),
      check: (facts) => {
        const without = calculate({ ...facts, refund: 0 }).federal;
        const withRefund = calculate(facts).federal;
        expect(withRefund.taxableStateTaxRefundCents).toBe(cents(facts.refund));
        expect(withRefund.taxableIncomeCents).toBe(without.taxableIncomeCents + cents(facts.refund));
        expect(withRefund.form6251?.amtiCents).toBe(without.form6251?.amtiCents);
        expect(withRefund.form6251?.tentativeMinimumTaxCents).toBe(without.form6251?.tentativeMinimumTaxCents);
        expect(withRefund.incomeTaxCents + withRefund.amtCents).toBe(without.incomeTaxCents + without.amtCents);
      },
    });
  });

  it("takes the refund out of the Minnesota, Colorado and Connecticut minimum taxes once", () => {
    runProperty({
      name: "STATE_AMT_REFUND_NEUTRAL",
      runs: 120,
      baseSeed: 0x6251_0c0d,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        state: rng.pick(["MN", "CO", "CT"] as const),
        wages: rng.int(120_000, 200_000),
        iso: rng.int(300_000, 900_000),
        refund: rng.int(1, 5_000),
        isEntered: rng.bool(),
      }),
      check: ({ isEntered, ...facts }) => {
        const line = { MN: "M1MT", CO: "DR 0104AMT", CT: "CT-6251" }[facts.state];
        const read = (refund: number) => {
          const { state } = calculate({ ...facts, refund, ...(isEntered && refund > 0 && { entered: refund }) });
          return state.lines.find((row) => row.line === line)?.amountCents ?? 0;
        };
        const without = read(0);
        expect(without).toBeGreaterThan(0);
        expect(read(facts.refund)).toBe(without);
      },
    });
  });
});
