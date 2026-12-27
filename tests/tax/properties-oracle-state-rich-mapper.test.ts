import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compareOracles, normalizeTaxHarness } from "../../scripts/oracles/compare.js";
import { mapToPolicyEngineRich } from "../../scripts/oracles/mapper.js";
import { generateStateRichVectors, STATE_RICH_FILING_STATUSES, STATE_RICH_YEARS } from "../../scripts/oracles/state-rich.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";

describe("PolicyEngine state-rich mapper H1-H7 invariants", () => {
  it("sets explicit specialSituations=false on all profiles with federalDependentCredits (H1)", () => {
    const vectors = generateStateRichVectors({ states: ["NC"], years: STATE_RICH_YEARS });
    const withCredits = vectors.filter((v) => v.draft.federalDependentCredits !== undefined);
    expect(withCredits.length).toBeGreaterThan(0);
    for (const vector of withCredits) {
      expect(vector.draft.federalDependentCredits?.specialSituations).toBe(false);
    }
  });

  it("drives PolicyEngine is_separated from mfsSeparatedSpouseException (H2)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...STATE_RICH_FILING_STATUSES),
        fc.constantFrom(...STATE_RICH_YEARS),
        fc.boolean(),
        (filingStatus, taxYear, separated) => {
          const schemaStatus = filingStatus === "qss" ? "mfj" : filingStatus;
          const draft: TaxReturnInputDraft = {
            taxYear,
            state: "NC",
            filingStatus: schemaStatus,
            ...(filingStatus === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
            earnedIncomeCredit: {
              qualifyingChildrenCount: 1,
              meetsAgeAndResidencyRules: true,
              allRequiredSsnsValidForEmployment: true,
              mfsSeparatedSpouseException: separated,
            },
            w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
          };
          const mapped = mapToPolicyEngineRich(draft, 1);
          expect("input" in mapped).toBe(true);
          if ("input" in mapped) {
            expect(mapped.input.situation.people.primary?.is_separated?.[taxYear]).toBe(filingStatus === "mfs" && separated);
          }
        },
      ),
    );
  });

  it("neutralizes Medicare Part B and ACA take-up across all generated vectors (H3, H4)", () => {
    fc.assert(
      fc.property(fc.constantFrom(...CALCULATED_STATES), fc.constantFrom(...STATE_RICH_YEARS), (state, year) => {
        const vectors = generateStateRichVectors({ states: [state], year });
        for (const vector of vectors) {
          const mapped = mapToPolicyEngineRich(vector.draft, vector.taxsimid);
          expect("input" in mapped).toBe(true);
          if ("input" in mapped) {
            expect(mapped.input.situation.people.primary?.medicare_part_b_enrolled?.[year]).toBe(false);
            if (mapped.input.situation.people.spouse) {
              expect(mapped.input.situation.people.spouse.medicare_part_b_enrolled?.[year]).toBe(false);
            }
            expect(mapped.input.situation.tax_units.filer.takes_up_aca_if_eligible?.[year]).toBe(false);
          }
        }
      }),
      { numRuns: 10 },
    );
  });

  it("maps non-IRA pension income solely to taxable_private_pension_income (H5)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 10_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.boolean(),
        (primaryPensionCents, spousePensionCents, isJoint) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            state: "NY",
            filingStatus: isJoint ? "mfj" : "single",
            primaryAge: 67,
            ...(isJoint ? { spouseAge: 67 } : {}),
            form1099Rs: [
              {
                id: "p1",
                payer: "Synthetic",
                box1GrossDistributionCents: primaryPensionCents,
                box2aTaxableAmountCents: primaryPensionCents,
                box7DistributionCode: "7",
                iraSepSimple: false,
                owner: "primary",
              },
              ...(isJoint && spousePensionCents > 0
                ? [
                    {
                      id: "p2",
                      payer: "Synthetic",
                      box1GrossDistributionCents: spousePensionCents,
                      box2aTaxableAmountCents: spousePensionCents,
                      box7DistributionCode: "7",
                      iraSepSimple: false,
                      owner: "spouse" as const,
                    },
                  ]
                : []),
            ],
          };
          const mapped = mapToPolicyEngineRich(draft, 1);
          expect("input" in mapped).toBe(true);
          if ("input" in mapped) {
            expect(mapped.input.situation.people.primary?.taxable_private_pension_income?.[2025]).toBe(primaryPensionCents / 100);
            expect(mapped.input.situation.people.primary?.taxable_pension_income).toBeUndefined();
            if (isJoint && spousePensionCents > 0) {
              expect(mapped.input.situation.people.spouse?.taxable_private_pension_income?.[2025]).toBe(spousePensionCents / 100);
              expect(mapped.input.situation.people.spouse?.taxable_pension_income).toBeUndefined();
            }
          }
        },
      ),
    );
  });

  it("preserves Schedule A line 5a before the SALT cap and keeps sales tax out of income tax (H6)", () => {
    fc.assert(
      fc.property(fc.constantFrom(2024, 2025), fc.integer({ min: 1, max: 5_000_000 }), (taxYear, paid) => {
        for (const [income, sales] of [
          [paid, 0],
          [0, paid],
          [paid, paid - 1],
          [paid - 1, paid],
        ] as const) {
          const mapped = mapToPolicyEngineRich(
            {
              taxYear,
              state: "CA",
              filingStatus: "single",
              scheduleA: { stateAndLocalTaxesCents: income, stateAndLocalGeneralSalesTaxCents: sales, realEstateTaxesCents: 400_000 },
            },
            1,
          );
          if (!("input" in mapped)) throw new Error(mapped.scopeGap);
          const filer = mapped.input.situation.tax_units.filer;
          expect(filer.state_and_local_sales_or_income_tax?.[taxYear]).toBe(paid / 100);
          expect(filer.state_withheld_income_tax?.[taxYear]).toBe(income / 100);
        }
      }),
    );
  });

  it("assigns full-retirement age 67 for retiree and senior profiles (H7)", () => {
    const vectors = generateStateRichVectors({ states: ["RI"], years: STATE_RICH_YEARS });
    const fraVectors = vectors.filter((v) => v.stratum.profile === "retiree_1099r" || v.stratum.profile === "senior_ss");
    expect(fraVectors.length).toBeGreaterThan(0);
    for (const vector of fraVectors) {
      expect(vector.draft.primaryAge).toBe(67);
      if (vector.stratum.filingStatus === "mfj") {
        expect(vector.draft.spouseAge).toBe(67);
      }
      const result = calculateReturn(vector.draft);
      expect(result.state.warnings.some((w) => w.code === "RI_SOCIAL_SECURITY_FRA_REVIEW" || w.code === "RI_PENSION_FRA_REVIEW")).toBe(
        false,
      );
    }
  });
});

describe("known PolicyEngine modeling divergence classification", () => {
  it("classifies TY2025 ME $300/$600 affordability rebate adjustment as known_scope_gap", () => {
    const report = compareOracles(
      [
        {
          taxsimid: 1,
          year: 2025,
          state: 20,
          stratum: { state: "ME", filingStatus: "single", taxYear: 2025, profile: "standard_w2" },
          taxharness: { fiitax: 5000, siitax: 2000, eitc: 0 },
        },
        {
          taxsimid: 2,
          year: 2025,
          state: 20,
          stratum: { state: "ME", filingStatus: "mfj", taxYear: 2025, profile: "retiree_1099r" },
          taxharness: { fiitax: 5000, siitax: 0, eitc: 0 },
        },
      ],
      [
        { taxsimid: 1, year: 2025, state: 20, fiitax: 5000, siitax: 1700, eitc: 0 },
        { taxsimid: 2, year: 2025, state: 20, fiitax: 5000, siitax: -600, eitc: 0 },
      ],
    );
    const siitaxRows = report.comparisons.filter((row) => row.field === "siitax");
    expect(siitaxRows).toHaveLength(2);
    for (const row of siitaxRows) {
      expect(row).toMatchObject({ category: "known_scope_gap", reason: expect.stringContaining("me_income_tax_rebate_adjustment") });
    }
  });

  it("classifies AL current-year SE-tax deduction divergence when AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX warns", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "AL",
      filingStatus: "single",
      scheduleCNetProfitCents: 9_500_000,
      scheduleCOwner: "primary",
    };
    const taxharness = normalizeTaxHarness(calculateReturn(draft));
    expect(taxharness.alPriorYearSeTaxWarning).toBe(true);
    const report = compareOracles(
      [
        {
          taxsimid: 1,
          year: 2025,
          state: 1,
          stratum: { state: "AL", filingStatus: "single", taxYear: 2025, profile: "self_employed" },
          taxharness,
        },
      ],
      [{ taxsimid: 1, year: 2025, state: 1, fiitax: taxharness.fiitax, siitax: (taxharness.siitax ?? 0) - 650, eitc: 0 }],
    );
    const siitax = report.comparisons.find((row) => row.field === "siitax");
    expect(siitax).toMatchObject({ category: "known_scope_gap", reason: expect.stringContaining("AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX") });
  });
});
