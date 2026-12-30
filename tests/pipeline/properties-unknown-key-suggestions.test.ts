import { describe, expect, it } from "vitest";
import { findUnknownKeys, unknownKeyIssues } from "../../src/pipeline/input/unknown-keys.js";

describe("unknown-key suggestions for high-frequency clean-agent field misses", () => {
  it("suggests socialSecurityTaxWithheldCents for W-2 box4 SS withholding guesses", () => {
    for (const guess of ["box4SsWithheldCents", "box4SocialSecurityWithheldCents", "box4SocialSecurityTaxWithheldCents"]) {
      const found = findUnknownKeys({
        taxYear: 2025,
        filingStatus: "single",
        state: "NY",
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Alderbrook",
            box1WagesCents: 100_000_00,
            box2FedWithheldCents: 10_000_00,
            [guess]: 6_200_00,
          },
        ],
      });
      expect(found).toEqual([{ path: "w2s.0", key: guess, suggestion: "socialSecurityTaxWithheldCents" }]);
      const issues = unknownKeyIssues(found, "reject");
      expect(issues[0]?.message).toContain('Did you mean "socialSecurityTaxWithheldCents"?');
    }
  });

  it("suggests esppOrdinaryIncomeCents for RSU ordinary income guesses on capitalLots", () => {
    for (const guess of ["rsuOrdinaryIncomeCents", "rsuBasisAdjustmentCents", "vestOrdinaryIncomeCents"]) {
      const found = findUnknownKeys({
        taxYear: 2025,
        filingStatus: "single",
        state: "WA",
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            description: "RSU",
            term: "short",
            proceedsCents: 45_200_00,
            costBasisCents: 0,
            [guess]: 45_000_00,
          },
        ],
      });
      expect(found).toEqual([{ path: "capitalLots.0", key: guess, suggestion: "esppOrdinaryIncomeCents" }]);
    }
  });

  it("suggests top-level nyLocalResidency, federalDependentCredits, and seRetirement", () => {
    const cases: Array<[string, unknown, string]> = [
      ["ny", { nycFullYearResident: false }, "nyLocalResidency"],
      ["dependents", [], "federalDependentCredits"],
      ["sepIraCents", 950_000, "seRetirement"],
      ["sepContributionCents", 950_000, "seRetirement"],
    ];
    for (const [guess, value, expected] of cases) {
      const found = findUnknownKeys({ taxYear: 2025, filingStatus: "single", state: "NY", [guess]: value });
      expect(found).toEqual([{ path: "", key: guess, suggestion: expected }]);
    }
  });

  it("does not suggest a mapped key when it does not exist on the target object", () => {
    const found = findUnknownKeys({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [
        { id: "w2-1", owner: "primary", employer: "Alderbrook", box1WagesCents: 100_000_00, box2FedWithheldCents: 10_000_00, ny: true },
      ],
    });
    expect(found).toEqual([{ path: "w2s.0", key: "ny" }]);
  });
});
