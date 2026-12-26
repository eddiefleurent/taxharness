import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const OFFICER_CAP_CENTS = 300_000;

const officerForm = (id: string, grossCents: number, premiumsCents: number, extra: Record<string, unknown> = {}) => ({
  id,
  payer: "County Retirement",
  box1GrossDistributionCents: grossCents,
  retiredPublicSafetyOfficer: true,
  publicSafetyHealthInsurancePremiumsCents: premiumsCents,
  ...extra,
});

const joint = (form1099Rs: unknown[]) =>
  calculateReturn(TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "cents", form1099Rs }))
    .federal;

describe("IRC 402(l) retired public safety officer exclusion", () => {
  it("never applies to an IRA, SEP or SIMPLE distribution, which is not a governmental plan", () => {
    runProperty({
      name: "IRA distributions keep their full taxable amount",
      runs: 40,
      baseSeed: 0x0402_1001,
      generate: (rng) => ({
        ira: rng.pick([{ iraSepSimple: true }, { box7DistributionCode: "S" }, { iraSepSimple: true, isRothConversion: true }]),
        iraCents: rng.cents(3_000, 40_000),
        planCents: rng.cents(3_000, 40_000),
        premiumsCents: rng.cents(1, 6_000),
      }),
      check: ({ ira, iraCents, planCents, premiumsCents }) => {
        const iraOnly = joint([officerForm("ira", iraCents, premiumsCents, ira)]);
        expect(iraOnly.taxableIraAndPensionCents).toBe(iraCents);
        expect(iraOnly.publicSafety402l).toBeUndefined();
        const both = joint([officerForm("ira", iraCents, premiumsCents, ira), officerForm("plan", planCents, premiumsCents)]);
        const allowed = Math.min(premiumsCents, OFFICER_CAP_CENTS);
        expect(both.taxableIraAndPensionCents).toBe(iraCents + planCents - allowed);
      },
    });
  });

  it("says when premiums on an IRA were not excluded", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Rs: [officerForm("ira", 2_000_000, 250_000, { iraSepSimple: true })],
    });
    expect(calculateReturn(input).warnings.filter(({ code }) => code === "IRC_402L_IRA_NOT_ELIGIBLE")).toHaveLength(1);
    const plan = TaxReturnInputSchema.parse({ ...input, form1099Rs: [officerForm("plan", 2_000_000, 250_000)] });
    expect(calculateReturn(plan).warnings.some(({ code }) => code === "IRC_402L_IRA_NOT_ELIGIBLE")).toBe(false);
  });

  it("accounts for every excluded cent by form even when two forms share an id", () => {
    runProperty({
      name: "per-form exclusions add up to the total",
      runs: 40,
      baseSeed: 0x0402_1002,
      generate: (rng) => ({ first: rng.int(1, 200_000), second: rng.int(1, 200_000), owner: rng.pick(["primary", "spouse"] as const) }),
      check: ({ first, second, owner }) => {
        const { publicSafety402l } = joint([officerForm("same", 5_000_000, first), officerForm("same", 5_000_000, second, { owner })]);
        const uncapped = first + second;
        const allowed = owner === "primary" && uncapped > OFFICER_CAP_CENTS ? OFFICER_CAP_CENTS : uncapped;
        expect(publicSafety402l?.totalExcludedCents).toBe(allowed);
        expect(publicSafety402l?.excludedByFormId).toEqual({ same: allowed });
      },
    });
  });
});
