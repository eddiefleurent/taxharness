import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { PROVISIONAL_2026_PARAMS, unconfirmedProvisionalParamsFor } from "../../src/tax/states/provisional-params.js";

const OTR_2026_STANDARD_DEDUCTION_DOLLARS: Record<FilingStatus, number> = { single: 15_000, mfs: 15_000, hoh: 22_500, mfj: 30_000 };

function dcDraft(filingStatus: FilingStatus, wagesDollars: number): TaxReturnInputDraft {
  return {
    state: "DC",
    taxYear: 2026,
    filingStatus,
    roundingMode: "cents",
    w2s: [{ id: "w1", employer: "Example Co", owner: "primary", state: "DC", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
  };
}

describe("DC 2026 standard deduction confirmed by OTR Notice of Oct. 1, 2026 Tax Changes", () => {
  it("registers DC standard deduction as confirmed with an official .gov citation while tracking only carried-over childless EITC as unconfirmed", () => {
    const entry = PROVISIONAL_2026_PARAMS.DC_STANDARD_DEDUCTION_2026_ESTIMATE;
    expect(entry.status).toBe("confirmed");
    expect(entry.sourceCitation).toContain("https://otr.cfo.dc.gov/");
    expect(unconfirmedProvisionalParamsFor("DC", 2026).map((param) => param.code)).toEqual(["DC_CHILDLESS_EITC_2026_ESTIMATE"]);
  });

  it.each(["single", "mfs", "hoh", "mfj"] as const)(
    "deducts exactly the published OTR amount for %s with no provisional warning",
    (status) => {
      const wagesDollars = 80_000;
      const result = calculateReturn(dcDraft(status, wagesDollars));
      expect(result.state.taxableIncomeCents).toBe(d(wagesDollars - OTR_2026_STANDARD_DEDUCTION_DOLLARS[status]));
      expect(result.state.warnings.map((w) => w.code)).not.toContain("DC_STANDARD_DEDUCTION_2026_ESTIMATE");
    },
  );

  it("never taxes income at or below the standard deduction", () => {
    for (const status of ["single", "mfs", "hoh", "mfj"] as const) {
      const result = calculateReturn(dcDraft(status, OTR_2026_STANDARD_DEDUCTION_DOLLARS[status]));
      expect(result.state.taxableIncomeCents).toBe(0);
    }
  });
});
