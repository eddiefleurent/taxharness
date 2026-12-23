import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";

function nyDraft(taxYear: 2025 | 2026): TaxReturnInputDraft {
  return {
    state: "NY",
    taxYear,
    filingStatus: "single",
    roundingMode: "cents",
    nyStarCreditCents: 45_600,
    w2s: [{ id: "w1", employer: "Example Co", owner: "primary", state: "NY", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
  };
}

describe("ID and NY 2026 provisional entries stay unconfirmed without a verbatim official source", () => {
  it("keeps ID and NY STAR provisional with no confirmation metadata", () => {
    for (const code of ["ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE", "NY_STAR_CREDIT_2026_ESTIMATE"] as const) {
      expect(PROVISIONAL_2026_PARAMS[code].status).toBe("provisional");
      expect(PROVISIONAL_2026_PARAMS[code].sourceCitation).toBeUndefined();
    }
  });

  it("no longer presents the NY STAR amount as an IT-119 underpayment and warns it is unreported on the return", () => {
    const result = calculateReturn(nyDraft(2026));
    const warning = result.state.warnings.find((w) => w.code === "NY_STAR_CREDIT_2026_ESTIMATE");
    expect(warning?.message).toContain("tax.ny.gov");
    expect(warning?.message).not.toContain("underpayment");
    const labels = result.state.lines.map((l) => l.label).join("|");
    expect(labels).not.toContain("IT-119");
  });
});
