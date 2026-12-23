import { describe, expect, it } from "vitest";
import type { TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEAR: TaxYear = 2025;

interface BasketCase {
  wagesCents: number;
  passiveIncomeCents: number;
  passiveTaxCents: number;
  passivePriorCents: number;
  generalIncomeCents: number;
  generalTaxCents: number;
  generalPriorCents: number;
  withPassive: boolean;
  withGeneral: boolean;
}

function build(c: BasketCase): ReturnType<typeof calculateReturn> {
  return calculateReturn({
    taxYear: TAX_YEAR,
    filingStatus: "mfj",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
    form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: c.passiveTaxCents }],
    ...(c.withPassive && { foreignPassiveIncomeCents: c.passiveIncomeCents, priorForeignTaxCreditCarryforwardCents: c.passivePriorCents }),
    ...(c.withGeneral && {
      foreignGeneralIncomeCents: c.generalIncomeCents,
      foreignGeneralTaxPaidCents: c.generalTaxCents,
      priorForeignGeneralTaxCreditCarryforwardCents: c.generalPriorCents,
    }),
  });
}

function generated(rng: SeededRng, withGeneral: boolean): BasketCase {
  const wagesCents = rng.cents(8_000, 40_000);
  return {
    wagesCents,
    passiveIncomeCents: rng.int(100_000, wagesCents),
    passiveTaxCents: rng.int(0, 2_000_000),
    passivePriorCents: rng.bool(0.5) ? rng.int(1, 1_500_000) : 0,
    generalIncomeCents: rng.int(100_000, wagesCents),
    generalTaxCents: rng.int(0, 2_000_000),
    generalPriorCents: rng.bool(0.5) ? rng.int(1, 1_500_000) : 0,
    withPassive: true,
    withGeneral,
  };
}

describe("Form 1116 passive and general category baskets", () => {
  it("keeps the passive basket identical when zero general fields are supplied", () => {
    runProperty({
      name: "zero general fields equal omitted",
      runs: 120,
      baseSeed: 0x1116_b001,
      generate: (rng) => generated(rng, false),
      check: (c) => {
        const omitted = build(c);
        const zeroed = build({ ...c, withGeneral: true, generalIncomeCents: 0, generalTaxCents: 0, generalPriorCents: 0 });
        expect(zeroed.federal.form1116).toEqual(omitted.federal.form1116);
        expect(zeroed.federal.foreignTaxCreditCents).toBe(omitted.federal.foreignTaxCreditCents);
      },
    });
  });

  it("conserves each basket's tax paid and carryforward and caps the total at regular tax", () => {
    runProperty({
      name: "two-basket conservation and regular tax cap",
      runs: 180,
      baseSeed: 0x1116_b002,
      generate: (rng) => generated(rng, true),
      check: (c) => {
        const res = build(c);
        const f = res.federal;
        const passive = f.form1116!;
        const general = f.form1116General!;
        expect(res.invariants).toEqual([]);
        expect(passive.allowedCreditCents + passive.carryforwardOutCents).toBe(
          passive.foreignTaxPaidCents + passive.priorCarryforwardCents,
        );
        expect(general.allowedCreditCents + general.carryforwardOutCents).toBe(
          general.foreignTaxPaidCents + general.priorCarryforwardCents,
        );
        expect(f.foreignTaxCreditCents).toBe(passive.allowedCreditCents + general.allowedCreditCents);
        expect(f.foreignTaxCreditCents).toBeLessThanOrEqual(f.incomeTaxCents);
        expect(f.foreignTaxCreditCarryforwardOutCents).toBe(passive.carryforwardOutCents + general.carryforwardOutCents);
        const cap = f.form1116Baskets!;
        expect(cap.regularTaxCapCents).toBe(f.incomeTaxCents);
        expect(cap.passiveAllowedCreditCents + cap.generalAllowedCreditCents).toBe(f.foreignTaxCreditCents);
        expect(cap.regularTaxCapAppliedCents).toBeGreaterThanOrEqual(0);
        if (cap.regularTaxCapAppliedCents > 0) {
          expect(f.foreignTaxCreditCents).toBe(f.incomeTaxCents);
        }
        for (const basket of [passive, general]) {
          expect(basket.allowedCreditCents).toBeLessThanOrEqual(basket.limitationCents);
          expect(basket.allowedCreditCents).toBeGreaterThanOrEqual(0);
          expect(basket.carryforwardOutCents).toBeGreaterThanOrEqual(0);
        }
      },
    });
  });

  it("computes each basket limitation independently of the other basket's tax paid", () => {
    runProperty({
      name: "per-basket limitation independence",
      runs: 120,
      baseSeed: 0x1116_b003,
      generate: (rng) => generated(rng, true),
      check: (c) => {
        const low = build({ ...c, passiveTaxCents: 0 });
        const high = build({ ...c, passiveTaxCents: 9_000_000 });
        expect(high.federal.form1116General!.limitationCents).toBe(low.federal.form1116General!.limitationCents);
        expect(high.federal.form1116General!.foreignPassiveIncomeCents).toBe(low.federal.form1116General!.foreignPassiveIncomeCents);
      },
    });
  });

  it("caps both baskets at regular tax and carries the excess forward", () => {
    const res = calculateReturn({
      taxYear: TAX_YEAR,
      filingStatus: "mfj",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 10_000_000 }],
      foreignPassiveIncomeCents: 5_000_000,
      foreignGeneralIncomeCents: 5_000_000,
      foreignGeneralTaxPaidCents: 10_000_000,
    });
    const f = res.federal;
    const passive = f.form1116!;
    const general = f.form1116General!;
    expect(passive.limitationCents).toBe(f.incomeTaxCents);
    expect(general.limitationCents).toBe(f.incomeTaxCents);
    expect(f.foreignTaxCreditCents).toBe(f.incomeTaxCents);
    expect(f.form1116Baskets!.regularTaxCapAppliedCents).toBe(f.incomeTaxCents);
    expect(f.foreignTaxCreditCarryforwardOutCents).toBe(20_000_000 - f.incomeTaxCents);
    expect(res.invariants).toEqual([]);
    expect(res.warnings.map((w) => w.code)).toContain("FTC_FORM_1116_REGULAR_TAX_CAP");
  });

  it("does not flag the direct-credit invariant when general basket inputs are present", () => {
    const res = build({
      wagesCents: 20_000_000,
      passiveIncomeCents: 1_000_000,
      passiveTaxCents: 0,
      passivePriorCents: 0,
      generalIncomeCents: 1_000_000,
      generalTaxCents: 900_000,
      generalPriorCents: 0,
      withPassive: true,
      withGeneral: true,
    });
    expect(res.invariants.map((v) => v.code)).not.toContain("FTC_FORM_1116_REQUIRED");
    expect(res.federal.form1116General!.foreignTaxPaidCents).toBe(900_000);
  });
});
