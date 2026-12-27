import { describe, expect, it } from "vitest";
import { DE_PIT_RES_FIELDS, mapDePitResFields, mapVtIn111Fields } from "../../src/export/states/de-vt-field-maps.js";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const w2 = (id: string, owner: "primary" | "spouse", cents: number, state?: string) => ({
  id,
  owner,
  employer: "Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
  ...(state ? { state } : {}),
});

const youngChild = (age: number) => ({ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

function draft(state: StateCode, taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state, taxYear, filingStatus: "single", roundingMode: "cents", ...overrides };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

describe("DE QSS standard deduction", () => {
  it("gives QSS filers the $3,250 standard deduction while preserving senior and blind $2,500 additions", () => {
    const qssBase = calculateReturn(
      draft("DE", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 45,
        w2s: [w2("p", "primary", d(60_000), "DE")],
      }),
    );
    expect(lineOf(qssBase, "20")).toBe(d(3_250));

    const qssSeniorBlind = calculateReturn(
      draft("DE", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 67,
        primaryBlind: true,
        spouseAge: 70,
        spouseBlind: true,
        w2s: [w2("p", "primary", d(60_000), "DE")],
      }),
    );
    expect(lineOf(qssSeniorBlind, "20")).toBe(d(8_250));

    const mfjBase = calculateReturn(
      draft("DE", 2025, { filingStatus: "mfj", primaryAge: 45, spouseAge: 45, w2s: [w2("p", "primary", d(60_000), "DE")] }),
    );
    expect(lineOf(mfjBase, "20")).toBe(d(6_500));

    const qssExport = mapDePitResFields(
      draft("DE", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 67,
        primaryBlind: true,
        w2s: [w2("p", "primary", d(60_000), "DE")],
      }),
      qssSeniorBlind.state,
      qssSeniorBlind,
    );
    expect(qssExport.text[DE_PIT_RES_FIELDS.standardOrItemized]).toBe("3250");
    expect(qssExport.text[DE_PIT_RES_FIELDS.additionalStandard]).toBe("5000");
  });

  it("matches Single standard deduction for QSS filers across all tax years and senior/blind combinations", () => {
    runProperty({
      name: "DE_QSS_STANDARD_DEDUCTION_EQUALS_SINGLE",
      runs: 25,
      baseSeed: 0xde95_2025,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.int(20_000, 120_000) * 100,
        primaryAge: rng.bool() ? rng.int(65, 80) : rng.int(25, 59),
        primaryBlind: rng.bool(),
      }),
      check: ({ taxYear, wagesCents, primaryAge, primaryBlind }) => {
        const common = { primaryAge, primaryBlind, w2s: [w2("p", "primary", wagesCents, "DE")] };
        const qss = calculateReturn(draft("DE", taxYear, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, ...common }));
        const single = calculateReturn(draft("DE", taxYear, { filingStatus: "single", ...common }));
        expect(lineOf(qss, "20")).toBe(lineOf(single, "20"));
        expect(qss.state.taxableIncomeCents).toBe(single.state.taxableIncomeCents);
      },
    });
  });
});

describe("VT MFS Child Tax Credit eligibility", () => {
  it("allows the Vermont Child Tax Credit for resident MFS filers under 32 V.S.A. § 5830f", () => {
    const mfsInput = draft("VT", 2025, {
      filingStatus: "mfs",
      w2s: [w2("p", "primary", d(80_000), "VT")],
      federalDependentCredits: { primaryTin: "work_ssn" as const, dependents: [youngChild(4)] },
    });
    const mfs = calculateReturn(mfsInput);
    const mfsWithOlderDependent = calculateReturn(
      draft("VT", 2025, {
        filingStatus: "mfs",
        w2s: [w2("p", "primary", d(80_000), "VT")],
        federalDependentCredits: {
          primaryTin: "work_ssn" as const,
          dependents: [{ age: 18, qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
        },
      }),
    );

    expect(mfs.state.warnings.some((w) => String(w.code) === "VT_MFS_CTC_DISALLOWED")).toBe(false);
    expect(mfsWithOlderDependent.state.totalTaxCents - mfs.state.totalTaxCents).toBe(d(1_000));
    const exportFields = mapVtIn111Fields(mfsInput, mfs.state, mfs);
    expect(exportFields.warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(true);
  });
});

describe("NC MFS mortgage and property tax cap", () => {
  it("caps MFS mortgage plus property tax at $10,000 and warns only when exceeded", () => {
    runProperty({
      name: "NC_MFS_MORTGAGE_PROPERTY_CAP_AND_WARNING",
      runs: 25,
      baseSeed: 0x0c10_2025,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        mortgageCents: rng.int(0, 20_000) * 100,
        propertyTaxCents: rng.int(0, 12_000) * 100,
        charityCents: rng.int(5_000, 15_000) * 100,
      }),
      check: ({ taxYear, mortgageCents, propertyTaxCents, charityCents }) => {
        const result = calculateReturn(
          draft("NC", taxYear, {
            filingStatus: "mfs",
            w2s: [w2("p", "primary", d(120_000), "NC")],
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: mortgageCents,
              realEstateTaxesCents: propertyTaxCents,
              charitableCashCents: charityCents,
            },
          }),
        );
        const effectiveCharity = taxYear >= 2026 ? Math.max(0, charityCents - d(600)) : charityCents;
        const allowedPropertyTax = taxYear <= 2024 ? Math.min(propertyTaxCents, d(5_000)) : propertyTaxCents;
        const expectedItemized = Math.min(mortgageCents + allowedPropertyTax, d(10_000)) + effectiveCharity;
        const expectedDeduction = Math.max(d(12_750), expectedItemized);
        expect(lineOf(result, "11")).toBe(expectedDeduction);
        const capWarning = result.state.warnings.find((w) => w.code === "NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW");
        expect(capWarning !== undefined).toBe(mortgageCents + propertyTaxCents > d(10_000));
        if (capWarning) expect(capWarning.message).toContain("Form D-400 Schedule A");
      },
    });
  });

  it("preserves the $20,000 cap and emits no MFS cap warning for non-MFS filers", () => {
    for (const filingStatus of ["single", "hoh", "mfj"] as const) {
      const result = calculateReturn(
        draft("NC", 2025, {
          filingStatus,
          w2s: [w2("p", "primary", d(140_000), "NC")],
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            mortgageInterestCents: d(15_000),
            realEstateTaxesCents: d(10_000),
            charitableCashCents: d(10_000),
          },
        }),
      );
      expect(lineOf(result, "11")).toBe(d(30_000));
      expect(result.state.warnings.some((w) => w.code === "NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW")).toBe(false);
    }
  });
});

describe("GA MFS low-income credit combined-AGI warning", () => {
  it("emits GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI only for full-year MFS filers with positive low-income credit", () => {
    const eligibleMfs = calculateReturn(draft("GA", 2025, { filingStatus: "mfs", w2s: [w2("p", "primary", d(15_000), "GA")] }));
    const warning = eligibleMfs.state.warnings.find((w) => w.code === "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI");
    expect(warning?.code).toBe("GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI");
    expect(warning?.message).toContain("48-7A-3");
    expect(warning?.message).toContain("joint return");

    const highAgiMfs = calculateReturn(draft("GA", 2025, { filingStatus: "mfs", w2s: [w2("p", "primary", d(25_000), "GA")] }));
    expect(highAgiMfs.state.warnings.some((w) => w.code === "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI")).toBe(false);

    const singleLowAgi = calculateReturn(draft("GA", 2025, { filingStatus: "single", w2s: [w2("p", "primary", d(15_000), "GA")] }));
    expect(singleLowAgi.state.warnings.some((w) => w.code === "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI")).toBe(false);

    const partYearMfs = calculateReturn(
      draft("GA", 2025, {
        filingStatus: "mfs",
        w2s: [w2("p", "primary", d(15_000), "GA")],
        partYearStates: [
          { state: "GA", residency: "part_year", apportionmentRatio: 0.5 },
          { state: "FL", residency: "part_year", apportionmentRatio: 0.5 },
        ],
      }),
    );
    const gaPartYear = partYearMfs.stateReturns?.find((r) => r.code === "GA");
    expect(gaPartYear?.warnings.some((w) => w.code === "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI")).toBe(false);

    const nonresidentMfs = calculateReturn(
      draft("GA", 2025, {
        filingStatus: "mfs",
        w2s: [w2("p", "primary", d(15_000), "GA")],
        partYearStates: [
          { state: "FL", residency: "full_year", apportionmentRatio: 1 },
          { state: "GA", residency: "nonresident", apportionmentRatio: 0.5 },
        ],
      }),
    );
    const gaNonres = nonresidentMfs.stateReturns?.find((r) => r.code === "GA");
    expect(gaNonres?.warnings.some((w) => w.code === "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI")).toBe(false);
  });
});

describe("Community-property MFS splitting warning", () => {
  const communityStates = ["AZ", "CA", "ID", "LA", "NM", "WI"] as const;
  const nonCommunityStates = ["DE", "GA", "NC", "NY", "VT"] as const;
  const nonMfsStatuses: readonly FilingStatus[] = ["single", "hoh", "mfj"];

  it("emits STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED for MFS in AZ, CA, ID, LA, NM, and WI only", () => {
    for (const state of communityStates) {
      const mfs = calculateReturn(draft(state, 2025, { filingStatus: "mfs", w2s: [w2("p", "primary", d(75_000), state)] }));
      expect(mfs.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(true);
      for (const filingStatus of nonMfsStatuses) {
        const nonMfs = calculateReturn(draft(state, 2025, { filingStatus, w2s: [w2("p", "primary", d(75_000), state)] }));
        expect(nonMfs.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(false);
      }
    }
    for (const state of nonCommunityStates) {
      const mfs = calculateReturn(draft(state, 2025, { filingStatus: "mfs", w2s: [w2("p", "primary", d(75_000), state)] }));
      expect(mfs.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(false);
    }
  });
});
