import * as fc from "fast-check";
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

  it("suggests nyLocalResidency and emits object-shape hints for dependents and SEP guesses", () => {
    const nyFound = findUnknownKeys({ taxYear: 2025, filingStatus: "single", state: "NY", ny: { nycFullYearResident: false } });
    expect(nyFound).toEqual([{ path: "", key: "ny", suggestion: "nyLocalResidency" }]);

    const depFound = findUnknownKeys({ taxYear: 2025, filingStatus: "single", state: "NY", dependents: [] });
    expect(depFound).toEqual([{ path: "", key: "dependents" }]);
    const depIssues = unknownKeyIssues(depFound, "reject");
    expect(depIssues[0]?.message).toContain('"federalDependentCredits": { dependents: [...] }');

    for (const guess of ["sepIra", "sepIraCents", "sepContributionCents"]) {
      const sepFound = findUnknownKeys({ taxYear: 2025, filingStatus: "single", state: "CA", [guess]: 950_000 });
      expect(sepFound).toEqual([{ path: "", key: guess }]);
      const sepIssues = unknownKeyIssues(sepFound, "reject");
      expect(sepIssues[0]?.message).toContain('"seRetirement": { planType: "sep_ira", employerContributionCents: ... }');
    }
  });

  it("does not falsely suggest box12 for other W-2 box guesses and maps common W-2 names", () => {
    const cases: Array<[string, string]> = [
      ["wagesCents", "box1WagesCents"],
      ["boxWagesCents", "box1WagesCents"],
      ["federalWithholdingCents", "box2FedWithheldCents"],
      ["box2FederalWithheldCents", "box2FedWithheldCents"],
      ["socialSecurityWagesCents", "box3SsWagesCents"],
      ["box3SocialSecurityWagesCents", "box3SsWagesCents"],
      ["socialSecurityTaxCents", "socialSecurityTaxWithheldCents"],
      ["medicareWagesCents", "box5MedicareWagesCents"],
      ["medicareTaxCents", "box6MedicareWithheldCents"],
    ];
    for (const [guess, expected] of cases) {
      const found = findUnknownKeys({
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Alderbrook",
            box1WagesCents: 100_000_00,
            box2FedWithheldCents: 10_000_00,
            [guess]: 500_00,
          },
        ],
      });
      expect(found).toEqual([{ path: "w2s.0", key: guess, suggestion: expected }]);
    }
    const unrelatedBox = findUnknownKeys({
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Alderbrook",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 10_000_00,
          box99CustomField: 1,
        },
      ],
    });
    expect(unrelatedBox).toEqual([{ path: "w2s.0", key: "box99CustomField" }]);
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

  it("ranks close W-2/1099 edit-distance matches ahead of short substring keys like state", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<[string, string]>(
          ["box17StateWithholdingCents", "box17StateWithheldCents"],
          ["box16StateWageCents", "box16StateWagesCents"],
          ["box2FedWithholdingCents", "box2FedWithheldCents"],
          ["box17SateWithheldCents", "box17StateWithheldCents"],
          ["box6MedicareWithholdingCents", "box6MedicareWithheldCents"],
        ),
        ([badKey, expected]) => {
          const found = findUnknownKeys({
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            w2s: [
              {
                id: "w2-1",
                owner: "primary",
                employer: "Alderbrook",
                box1WagesCents: 100_000_00,
                box2FedWithheldCents: 10_000_00,
                [badKey]: 1_000_00,
              },
            ],
          });
          expect(found).toEqual([{ path: "w2s.0", key: badKey, suggestion: expected }]);
          const issues = unknownKeyIssues(found, "reject");
          expect(issues[0]?.message).toContain(`Did you mean "${expected}"?`);
        },
      ),
    );
  });
});
