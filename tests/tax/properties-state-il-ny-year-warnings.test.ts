import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const base = (state: "IL" | "NY", taxYear: TaxYear): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "single",
  state,
  roundingMode: "cents",
  w2s: [{ id: "w-1", owner: "primary", employer: "Acme", state, box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
});

describe("IL credits and NY modifications multi-year support and advisory warnings", () => {
  it("property: IL property tax credit applies in all years with no year warning (35 ILCS 5/208, 5% since 1991)", () => {
    runProperty({
      name: "IL property credit all years",
      runs: 12,
      baseSeed: 0x1111_2024,
      generate: (rng) => ({ taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const), amountCents: rng.int(1, 20_000) * 100 }),
      check: ({ taxYear, amountCents }) => {
        const result = calculateReturn({ ...base("IL", taxYear), ilCredits: { propertyTaxCents: amountCents } });
        const baseline = calculateReturn(base("IL", taxYear));
        expect(result.invariants).toEqual([]);
        expect(result.state.warnings.map((warning) => warning.code)).not.toContain("IL_CREDITS_YEAR_UNSUPPORTED");
        expect(baseline.state.totalTaxCents - result.state.totalTaxCents).toBe(Math.min(amountCents / 20, baseline.state.totalTaxCents));
      },
    });
    const named = calculateReturn({ ...base("IL", 2024), ilCredits: { propertyTaxCents: 800_000 } });
    expect(named.state.warnings.map((warning) => warning.code)).not.toContain("IL_CREDITS_YEAR_UNSUPPORTED");
    const zero = calculateReturn({ ...base("IL", 2022), ilCredits: { propertyTaxCents: 0 } });
    expect(zero.state.warnings.map((warning) => warning.code)).not.toContain("IL_CREDITS_YEAR_UNSUPPORTED");
  });

  it("IL childless expanded EITC exception warns before TY2023 and applies from TY2023 (Schedule IL-E/EIC)", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const result = calculateReturn({ ...base("IL", taxYear), ilCredits: { childlessAgeException: true } });
      const codes = result.state.warnings.map((warning) => warning.code);
      if (taxYear < 2023) expect(codes).toContain("IL_CREDITS_YEAR_UNSUPPORTED");
      else expect(codes).not.toContain("IL_CREDITS_YEAR_UNSUPPORTED");
      expect(result.invariants).toEqual([]);
    }
  });

  it("property: NY modifications are calculated in every tax year and never warn NY_MODIFICATIONS_YEAR_UNSUPPORTED", () => {
    runProperty({
      name: "NY modifications calculated all years",
      runs: 12,
      baseSeed: 0x2222_2024,
      generate: (rng) => ({ taxYear: rng.pick([2024, 2025] as const), amountCents: rng.cents(1, 20_000) }),
      check: ({ taxYear, amountCents }) => {
        const plain = calculateReturn(base("NY", taxYear));
        const modified = calculateReturn({ ...base("NY", taxYear), nyModifications: { welfareSurchargeCents: amountCents } });
        expect(modified.invariants).toEqual([]);
        expect(modified.state.warnings.map((warning) => warning.code)).not.toContain("NY_MODIFICATIONS_YEAR_UNSUPPORTED");
        expect(modified.state.lines.find((row) => row.line === "33")?.amountCents).toBe(
          (plain.state.lines.find((row) => row.line === "33")?.amountCents ?? 0) + amountCents,
        );
      },
    });
    const named = calculateReturn({ ...base("NY", 2024), nyModifications: { helpInterestCents: 800_000 } });
    expect(named.state.warnings.map((warning) => warning.code)).not.toContain("NY_MODIFICATIONS_YEAR_UNSUPPORTED");
    const zero = calculateReturn({
      ...base("NY", 2024),
      nyModifications: { welfareSurchargeCents: 0, businessTaxAddbackCents: 0, helpInterestCents: 0 },
    });
    expect(zero.state.warnings.map((warning) => warning.code)).not.toContain("NY_MODIFICATIONS_YEAR_UNSUPPORTED");
  });
});
