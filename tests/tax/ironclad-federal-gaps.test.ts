import { describe, expect, it } from "vitest";
import { mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const base = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  roundingMode: "cents" as const,
  w2s: [{ id: "w", owner: "primary" as const, employer: "Synthetic", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
  foreignGeneralIncomeCents: 0,
  foreignGeneralTaxPaidCents: 20_000,
  priorForeignGeneralTaxCreditCarryforwardCents: 55_000,
};
const evidence = { priorTaxYear: 2024, priorExcessLimitationCents: 12_000, eligible: true };

describe("General-category Schedule B carryback", () => {
  it.each([
    [0, 0],
    [12_000, 12_000],
    [20_000, 20_000],
    [75_000, 20_000],
  ] as const)("limits prior capacity %i to new excess", (capacity, back) => {
    const original = calculateReturn(base).federal;
    const f = calculateReturn({ ...base, foreignGeneralCarryback: { ...evidence, priorExcessLimitationCents: capacity } }).federal;
    expect(f.form1116General?.generalCarryback).toEqual({
      priorTaxYear: 2024,
      priorExcessLimitationCents: capacity,
      currentYearExcessCents: 20_000,
      carrybackCents: back,
      currentYearCarryforwardCents: 20_000 - back,
      priorCarryforwardRemainingCents: 55_000,
    });
    expect(f.foreignTaxCreditCarryforwardOutCents).toBe(75_000);
    expect(f.foreignTaxCreditCents).toBe(original.foreignTaxCreditCents);
    expect(original.form1116General?.generalCarryback).toBeUndefined();
    expect(original.foreignTaxCreditCarryforwardOutCents).toBe(75_000);
  });

  it("preserves the canonical filing and transfer amounts", () => {
    const original = TaxReturnInputSchema.parse(base);
    const estimated = TaxReturnInputSchema.parse({ ...base, foreignGeneralCarryback: evidence });
    const baseline = mapForm1116Fields(original, calculateReturn(original));
    const result = calculateReturn(estimated);
    const mapped = mapForm1116Fields(estimated, result);
    expect(mapped.divergence?.code).toBeUndefined();
    expect(mapped).toEqual(baseline);
    expect(result.federal.foreignTaxCreditCarryforwardOutCents).toBe(75_000);
    expect(result.federal.form1116General?.generalCarryback?.carrybackCents).toBe(12_000);
    expect(result.warnings.find((warning) => warning.code === "FTC_FORM_1116_GENERAL_CARRYFORWARD")?.message).toContain(
      "estimated for prior-year carryback",
    );
  });

  it("does not recycle carry-in after the current year has been fully credited", () => {
    const result = calculateReturn({
      ...base,
      foreignGeneralIncomeCents: 10_000_000,
      priorForeignGeneralTaxCreditCarryforwardCents: 4_000_000,
      foreignGeneralCarryback: evidence,
    }).federal.form1116General!;
    expect(result.limitationCents).toBeGreaterThan(base.foreignGeneralTaxPaidCents);
    expect(result.carryforwardOutCents).toBeGreaterThan(0);
    expect(result.generalCarryback?.carrybackCents).toBe(0);
  });

  it("requires prior-year eligibility and explicit general income", () => {
    for (const input of [
      { ...base, foreignGeneralCarryback: { ...evidence, eligible: false } },
      { ...base, foreignGeneralCarryback: { ...evidence, priorTaxYear: 2023 } },
      { ...base, foreignGeneralIncomeCents: undefined, foreignGeneralCarryback: evidence },
    ]) {
      const f = calculateReturn(input).federal;
      expect(f.form1116General?.generalCarryback).toBeUndefined();
      expect(f.foreignTaxCreditCarryforwardOutCents).toBe(75_000);
    }
  });

  it("leaves passive credits and direct routing alone", () => {
    const passive = { ...base, foreignPassiveIncomeCents: 0, priorForeignTaxCreditCarryforwardCents: 50_000 };
    const f = calculateReturn({ ...passive, foreignGeneralCarryback: evidence }).federal;
    expect(f.form1116).toEqual(calculateReturn(passive).federal.form1116);
    expect(f.foreignTaxCreditCarryforwardOutCents).toBe(125_000);
  });

  it("does not allocate a combined basket reduction", () => {
    const result = calculateReturn({
      ...base,
      foreignPassiveIncomeCents: 10_000_000,
      priorForeignTaxCreditCarryforwardCents: 4_000_000,
      foreignGeneralIncomeCents: 10_000_000,
      foreignGeneralTaxPaidCents: 4_000_000,
      foreignGeneralCarryback: evidence,
    });
    expect(result.warnings.find((warning) => warning.code === "FTC_FORM_1116_REGULAR_TAX_CAP")?.message).toContain("unallocated");
    expect(result.federal.form1116Baskets!.regularTaxCapAppliedCents).toBeGreaterThan(0);
    expect(result.federal.form1116General?.generalCarryback).toBeUndefined();
  });

  it("rejects negative, fractional and extraneous evidence", () => {
    for (const patch of [{ priorExcessLimitationCents: -1 }, { priorExcessLimitationCents: 1.2 }, { basket: "951A" }]) {
      expect(TaxReturnInputSchema.safeParse({ ...base, foreignGeneralCarryback: { ...evidence, ...patch } }).success).toBe(false);
    }
  });
});
