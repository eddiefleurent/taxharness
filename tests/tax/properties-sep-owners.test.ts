import { expect, it } from "vitest";
import { FORM_7206_FIELDS, mapForm7206Fields } from "../../src/export/federal/f7206-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const business = (owner: "primary" | "spouse", sepContributionCents: number) => ({
  owner,
  grossReceiptsCents: 400_000_00,
  sepContributionCents,
});

it.each([
  [2024, 69_000_00],
  [2025, 70_000_00],
  [2026, 72_000_00],
] as const)("shares the %i annual SEP limit across one owner's businesses", (taxYear, limit) => {
  const result = calculateReturn({
    taxYear,
    filingStatus: "single",
    state: "none",
    scheduleCBusinesses: [business("primary", limit), business("primary", limit)],
  });
  expect(result.federal.individualBreaks?.seRetirement).toMatchObject({
    deductionCents: limit,
    employerContributionCapCents: limit,
    allowedEmployerContributionCents: limit,
    excessContributionCents: limit,
  });
});

it.each([
  ["primary", "10,000.00"],
  ["spouse", "4,000.00"],
] as const)("reports only the %s claimant's SEP on Form 7206 line 9", (owner, expected) => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "mfj",
    state: "none",
    scheduleCBusinesses: [business("primary", 10_000_00), business("spouse", 4_000_00)],
    seHealthInsurance: { owner, premiumsPaidCents: 1_000_00 },
  });
  const result = calculateReturn(input);
  expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(14_000_00);
  expect(mapForm7206Fields(input, result).text[FORM_7206_FIELDS.line9SeRetirement]).toBe(expected);
});

it("keeps separate annual limits and reports both business and owner excess", () => {
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus: "mfj",
    state: "none",
    scheduleCBusinesses: [
      business("primary", 60_000_00),
      business("primary", 20_000_00),
      business("spouse", 70_000_00),
      { ...business("spouse", 5_000_00), grossReceiptsCents: 0 },
    ],
  });
  expect(result.federal.individualBreaks?.seRetirement).toMatchObject({
    deductionCents: 140_000_00,
    excessContributionCents: 15_000_00,
    businessDeductions: [60_000_00, 10_000_00, 70_000_00, 0].map((deductionCents) => ({ deductionCents })),
  });
});
