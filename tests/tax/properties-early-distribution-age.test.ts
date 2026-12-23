import { describe, expect, it } from "vitest";
import { FORM_5329_FIELDS, form5329Triggered, mapForm5329Fields } from "../../src/export/federal/f5329-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const pension = (cents: number, owner: "primary" | "spouse", code: string) => ({
  id: `pension-${owner}`,
  payer: "Plan",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: code,
});

const run = (extra: Record<string, unknown>) =>
  calculateReturn({ taxYear: 2025, roundingMode: "cents", state: "none", ...extra } as Parameters<typeof calculateReturn>[0]).federal;

describe("IRC section 72(t)(1) early distribution additional tax by recipient age", () => {
  it("charges 10% on a code 1 distribution only while the recipient is under 61", () => {
    runProperty({
      name: "early-distribution penalty is 10% under age 61 and zero from age 61",
      runs: 150,
      baseSeed: 0x72_7001,
      generate: (rng) => ({ age: rng.int(21, 90), tenDollarUnits: rng.int(10, 4000) }),
      check: ({ age, tenDollarUnits }) => {
        const cents = tenDollarUnits * 1000;
        const federal = run({ filingStatus: "single", primaryAge: age, form1099Rs: [pension(cents, "primary", "1")] });
        expect(federal.earlyDistributionPenaltyCents).toBe(age < 61 ? cents / 10 : 0);
      },
    });
  });

  it("applies each joint filer's own age to the 1099-R they own", () => {
    runProperty({
      name: "joint early-distribution penalty follows the recipient's age, not the other spouse's",
      runs: 150,
      baseSeed: 0x72_7002,
      generate: (rng) => ({
        primaryAge: rng.int(30, 85),
        spouseAge: rng.int(30, 85),
        primaryUnits: rng.int(10, 2000),
        spouseUnits: rng.int(10, 2000),
      }),
      check: ({ primaryAge, spouseAge, primaryUnits, spouseUnits }) => {
        const federal = run({
          filingStatus: "mfj",
          primaryAge,
          spouseAge,
          form1099Rs: [pension(primaryUnits * 1000, "primary", "1"), pension(spouseUnits * 1000, "spouse", "1")],
        });
        const expected = (primaryAge < 61 ? primaryUnits * 100 : 0) + (spouseAge < 61 ? spouseUnits * 100 : 0);
        expect(federal.earlyDistributionPenaltyCents).toBe(expected);
      },
    });
  });

  it("keeps the penalty when no age is supplied", () => {
    expect(run({ filingStatus: "single", form1099Rs: [pension(1_000_000, "primary", "1")] }).earlyDistributionPenaltyCents).toBe(100_000);
  });

  it("puts $0 early-distribution tax on Form 5329 Part I for a 65-year-old with a code 1 distribution, matching Schedule 2", () => {
    const draft65 = {
      taxYear: 2025,
      roundingMode: "cents",
      state: "none",
      filingStatus: "single",
      primaryAge: 65,
      form1099Rs: [pension(1_000_000, "primary", "1")],
    } as const;
    const input65 = TaxReturnInputSchema.parse(draft65);
    const result65 = calculateReturn(input65);
    expect(result65.federal.earlyDistributionPenaltyCents).toBe(0);
    expect(form5329Triggered(input65, result65)).toBe(false);
    const fields65 = mapForm5329Fields(input65, result65);
    expect(fields65.divergence).toBeUndefined();
    expect(fields65.text[FORM_5329_FIELDS.line4AdditionalTax]).toBeUndefined();
    expect(fields65.text[FORM_5329_FIELDS.line1EarlyDistributions]).toBeUndefined();

    const inputYoung = TaxReturnInputSchema.parse({ ...draft65, primaryAge: 40 });
    const resultYoung = calculateReturn(inputYoung);
    expect(resultYoung.federal.earlyDistributionPenaltyCents).toBe(100_000);
    expect(form5329Triggered(inputYoung, resultYoung)).toBe(true);
    const fieldsYoung = mapForm5329Fields(inputYoung, resultYoung);
    expect(fieldsYoung.divergence).toBeUndefined();
    expect(fieldsYoung.text[FORM_5329_FIELDS.line4AdditionalTax]).toBe("1,000.00");
    expect(fieldsYoung.text[FORM_5329_FIELDS.line1EarlyDistributions]).toBe("10,000.00");
  });
});
