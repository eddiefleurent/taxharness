import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function nyDraft(extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "NY Employer",
        box1WagesCents: 8_000_000,
        box2FedWithheldCents: 1_200_000,
        state: "NY",
        box16StateWagesCents: 8_000_000,
        box17StateWithheldCents: 400_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...extra,
  };
}

function hasNyLocalWarning(input: TaxReturnInputDraft): boolean {
  const result = calculateReturn(input);
  return result.warnings.some((w) => w.code === "NY_LOCAL_INCOME_TAX_NOT_INCLUDED");
}

describe("NY_LOCAL_INCOME_TAX_NOT_INCLUDED explicit residency suppression", () => {
  it("suppresses the warning on full-year NY returns only when both nycFullYearResident and yonkersFullYearResident are explicitly false", () => {
    expect(hasNyLocalWarning(nyDraft())).toBe(true);
    expect(hasNyLocalWarning(nyDraft({ nyLocalResidency: {} }))).toBe(true);
    expect(hasNyLocalWarning(nyDraft({ nyLocalResidency: { nycFullYearResident: false } }))).toBe(true);
    expect(hasNyLocalWarning(nyDraft({ nyLocalResidency: { yonkersFullYearResident: false } }))).toBe(true);
    expect(hasNyLocalWarning(nyDraft({ nyLocalResidency: { nycFullYearResident: false, yonkersFullYearResident: false } }))).toBe(false);

    runProperty({
      name: "full-year NY local warning depends strictly on explicit false for both NYC and Yonkers",
      runs: 24,
      baseSeed: 0x2025_0004,
      generate: (rng) => ({
        nyc: rng.pick([undefined, false] as const),
        yonkers: rng.pick([undefined, false] as const),
        wagesDollars: rng.int(30_000, 200_000),
      }),
      check: ({ nyc, yonkers, wagesDollars }) => {
        const draft = nyDraft({
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "NY Employer",
              box1WagesCents: wagesDollars * 100,
              box2FedWithheldCents: Math.round(wagesDollars * 15),
              state: "NY",
              box16StateWagesCents: wagesDollars * 100,
              box17StateWithheldCents: Math.round(wagesDollars * 5),
            },
          ],
          nyLocalResidency: {
            ...(nyc !== undefined ? { nycFullYearResident: nyc } : {}),
            ...(yonkers !== undefined ? { yonkersFullYearResident: yonkers } : {}),
          },
        });
        const expectedWarning = !(nyc === false && yonkers === false);
        expect(hasNyLocalWarning(draft)).toBe(expectedWarning);
      },
    });
  });

  it("requires explicit part-year false answers for both NYC and Yonkers on part-year NY returns", () => {
    const partYearStates: TaxReturnInputDraft["partYearStates"] = [
      { state: "NY", residency: "part_year", stateSourceIncomeCents: 4_000_000 },
      { state: "NJ", residency: "part_year", stateSourceIncomeCents: 4_000_000 },
    ];
    expect(hasNyLocalWarning(nyDraft({ partYearStates }))).toBe(true);
    expect(
      hasNyLocalWarning(nyDraft({ partYearStates, nyLocalResidency: { nycFullYearResident: false, yonkersFullYearResident: false } })),
    ).toBe(true);
    expect(hasNyLocalWarning(nyDraft({ partYearStates, nyLocalResidency: { nycPartYearResident: false } }))).toBe(true);
    expect(
      hasNyLocalWarning(nyDraft({ partYearStates, nyLocalResidency: { nycPartYearResident: false, yonkersPartYearResident: false } })),
    ).toBe(false);
  });
});
