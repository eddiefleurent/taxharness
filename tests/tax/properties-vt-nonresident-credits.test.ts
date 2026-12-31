import { describe, expect, it } from "vitest";
import { VT_IN111_FIELDS } from "../../src/export/states/de-vt-field-maps.js";
import { mapVtIn111FieldsPyNr } from "../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { d } from "../../src/tax/core/index.js";
import type { RoundingMode, StateResidency, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function vtW2(wagesCents: number, stateWithheldCents = 0) {
  return {
    id: "w2-vt",
    owner: "primary" as const,
    employer: "Vermont Employer",
    state: "VT" as const,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box17StateWithheldCents: stateWithheldCents,
  };
}

function vtRow(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  const row = result.stateReturns?.find((entry) => entry.code === "VT");
  if (!row) throw new Error("Missing VT stateReturns row");
  return { result, row };
}

function hasWarningCode(warnings: readonly { code: string }[], code: string): boolean {
  return warnings.some((warning) => warning.code === code);
}

describe("Vermont nonresident resident-only EITC, CDCC, and CTC suppression", () => {
  it("zeroes EITC, CDCC, and VT CTC on 2022-2026 nonresident returns at 100% and 60% ratios across rounding modes", () => {
    for (const taxYear of TAX_YEARS) {
      for (const roundingMode of ROUNDING_MODES) {
        for (const apportionmentRatio of [1, 0.6] as const) {
          const residency: StateResidency = { state: "VT", residency: "nonresident", apportionmentRatio };
          const withCreditsInput: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "hoh",
            roundingMode,
            state: "VT",
            w2s: [vtW2(d(32_000))],
            dependentCareExpensesCents: d(3_000),
            dependentCareQualifyingPersons: 1,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              dependents: [
                {
                  age: 4,
                  tin: "work_ssn",
                  meetsCitizenshipRequirement: true,
                  qualifyingChildUnder17: true,
                  eicDetails: { qualifyingForEic: true },
                },
              ],
            },
            earnedIncomeCredit: {
              qualifyingChildrenCount: 1,
              meetsAgeAndResidencyRules: true,
              allRequiredSsnsValidForEmployment: true,
              isQualifyingChildOfAnother: false,
            },
            partYearStates: [residency],
          };
          const withoutCreditsInput: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "hoh",
            roundingMode,
            state: "VT",
            w2s: [vtW2(d(32_000))],
            dependentCareExpensesCents: 0,
            dependentCareQualifyingPersons: 0,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              dependents: [
                {
                  age: 18,
                  tin: "work_ssn",
                  meetsCitizenshipRequirement: true,
                  qualifyingChildUnder17: false,
                  eicDetails: { qualifyingForEic: false },
                },
              ],
            },
            earnedIncomeCredit: {
              qualifyingChildrenCount: 0,
              meetsAgeAndResidencyRules: false,
              allRequiredSsnsValidForEmployment: false,
              isQualifyingChildOfAnother: false,
            },
            partYearStates: [residency],
          };

          const withCredits = vtRow(withCreditsInput);
          const withoutCredits = vtRow(withoutCreditsInput);

          expect(withCredits.result.federal.earnedIncomeCreditCents ?? 0).toBeGreaterThan(0);
          expect(withCredits.result.federal.childAndDependentCareCreditCents ?? 0).toBeGreaterThan(0);
          expect(withoutCredits.result.federal.earnedIncomeCreditCents ?? 0).toBe(0);
          expect(withoutCredits.result.federal.childAndDependentCareCreditCents ?? 0).toBe(0);

          expect(withCredits.row.refundableCreditsCents ?? 0).toBe(0);
          expect(withCredits.row.totalTaxCents).toBeGreaterThan(0);
          expect(withCredits.row.totalTaxCents).toBe(withoutCredits.row.totalTaxCents);
          expect(withCredits.row.refundCents).toBe(0);
          expect(withCredits.row.amountOwedCents).toBe(withCredits.row.totalTaxCents);
          expect(hasWarningCode(withCredits.row.warnings, "STATE_PART_YEAR_CREDIT_PRORATION")).toBe(false);
        }
      }
    }
  });

  it("zeroes CDCC-only nonresident returns across 2022-2026 including 2026 OBBBA Form 2441 tentative CDCC", () => {
    for (const taxYear of TAX_YEARS) {
      for (const roundingMode of ROUNDING_MODES) {
        const residency: StateResidency = { state: "VT", residency: "nonresident", apportionmentRatio: 0.6 };
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          roundingMode,
          state: "VT",
          w2s: [vtW2(d(75_000))],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [{ age: 10, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }],
          },
          partYearStates: [residency],
        };
        const withCdcc = vtRow({ ...base, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 });
        const withoutCdcc = vtRow(base);

        expect(withCdcc.result.federal.earnedIncomeCreditCents ?? 0).toBe(0);
        expect(withCdcc.result.federal.childAndDependentCareCreditCents ?? 0).toBeGreaterThan(0);
        if (taxYear === 2026) {
          expect(withCdcc.result.federal.form2441?.tentativeCreditCents ?? 0).toBeGreaterThan(0);
        }
        expect(withCdcc.row.refundableCreditsCents ?? 0).toBe(0);
        expect(withCdcc.row.totalTaxCents).toBe(withoutCdcc.row.totalTaxCents);
      }
    }
  });

  it("zeroes childless EITC on 2025-2026 nonresident returns across rounding modes", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const roundingMode of ROUNDING_MODES) {
        const residency: StateResidency = { state: "VT", residency: "nonresident", apportionmentRatio: 1 };
        const withChildlessEitc = vtRow({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "VT",
          primaryAge: 35,
          w2s: [vtW2(d(15_000))],
          earnedIncomeCredit: {
            qualifyingChildrenCount: 0,
            meetsAgeAndResidencyRules: true,
            allRequiredSsnsValidForEmployment: true,
            isQualifyingChildOfAnother: false,
          },
          partYearStates: [residency],
        });
        const withoutEitc = vtRow({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "VT",
          primaryAge: 35,
          w2s: [vtW2(d(15_000))],
          earnedIncomeCredit: {
            qualifyingChildrenCount: 0,
            meetsAgeAndResidencyRules: false,
            allRequiredSsnsValidForEmployment: false,
            isQualifyingChildOfAnother: false,
          },
          partYearStates: [residency],
        });

        expect(withChildlessEitc.result.federal.earnedIncomeCreditCents ?? 0).toBeGreaterThan(0);
        expect(withoutEitc.result.federal.earnedIncomeCreditCents ?? 0).toBe(0);
        expect(withChildlessEitc.row.refundableCreditsCents ?? 0).toBe(0);
        expect(withChildlessEitc.row.totalTaxCents).toBe(withoutEitc.row.totalTaxCents);
      }
    }
  });

  it("preserves prorated EITC, CDCC, and VT CTC for 2022-2026 part-year residents", () => {
    for (const taxYear of TAX_YEARS) {
      const base: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "hoh",
        roundingMode: "cents",
        state: "VT",
        w2s: [vtW2(d(32_000))],
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [
            {
              age: 4,
              tin: "work_ssn",
              meetsCitizenshipRequirement: true,
              qualifyingChildUnder17: true,
              eicDetails: { qualifyingForEic: true },
            },
          ],
        },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          isQualifyingChildOfAnother: false,
        },
      };
      const fullYear = calculateReturn(base).state;
      const partYear = vtRow({ ...base, partYearStates: [{ state: "VT", residency: "part_year", apportionmentRatio: 0.6 }] });
      const nonresident = vtRow({ ...base, partYearStates: [{ state: "VT", residency: "nonresident", apportionmentRatio: 0.6 }] });

      expect(fullYear.refundableCreditsCents ?? 0).toBeGreaterThan(0);
      expect(partYear.row.refundableCreditsCents ?? 0).toBeGreaterThan(0);
      expect(partYear.row.refundableCreditsCents ?? 0).toBeLessThan(fullYear.refundableCreditsCents ?? 0);
      expect(nonresident.row.refundableCreditsCents ?? 0).toBe(0);
      expect(nonresident.row.totalTaxCents).toBeGreaterThan(partYear.row.totalTaxCents);
    }
  });

  it("exports Form IN-111 Line 26c as 0 without false VT_CREDITS_BUNDLED warnings for nonresidents while preserving charitable credit warnings", () => {
    const nrResidency: StateResidency = { state: "VT", residency: "nonresident", apportionmentRatio: 0.6 };
    const pyResidency: StateResidency = { state: "VT", residency: "part_year", apportionmentRatio: 0.6 };

    for (const taxYear of TAX_YEARS) {
      const creditFacts: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "hoh",
        roundingMode: "cents",
        state: "VT",
        w2s: [vtW2(d(32_000))],
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [
            {
              age: 4,
              tin: "work_ssn",
              meetsCitizenshipRequirement: true,
              qualifyingChildUnder17: true,
              eicDetails: { qualifyingForEic: true },
            },
          ],
        },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          isQualifyingChildOfAnother: false,
        },
      };

      const nrInput: TaxReturnInputDraft = { ...creditFacts, partYearStates: [nrResidency] };
      const nr = vtRow(nrInput);
      const nrMapped = mapVtIn111FieldsPyNr(nrInput, nr.row, nr.result, nrResidency);
      expect(nrMapped.text[VT_IN111_FIELDS.refundableCredits]).toBe("0");
      expect(nrMapped.warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(false);

      const pyInput: TaxReturnInputDraft = { ...creditFacts, partYearStates: [pyResidency] };
      const py = vtRow(pyInput);
      const pyMapped = mapVtIn111FieldsPyNr(pyInput, py.row, py.result, pyResidency);
      expect(Number(pyMapped.text[VT_IN111_FIELDS.refundableCredits])).toBeGreaterThan(0);
      expect(pyMapped.warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(true);
    }

    const nrCharityBaseInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "VT",
      w2s: [vtW2(d(90_000))],
      partYearStates: [nrResidency],
    };
    const nrCharityInput: TaxReturnInputDraft = { ...nrCharityBaseInput, scheduleA: { charitableCashCents: d(10_000) } };
    const nrNoCharity = vtRow(nrCharityBaseInput);
    const nrWithCharity = vtRow(nrCharityInput);
    expect(nrWithCharity.row.totalTaxCents).toBeLessThan(nrNoCharity.row.totalTaxCents);
    const nrCharityMapped = mapVtIn111FieldsPyNr(nrCharityInput, nrWithCharity.row, nrWithCharity.result, nrResidency);
    expect(nrCharityMapped.text[VT_IN111_FIELDS.refundableCredits]).toBe("0");
    expect(nrCharityMapped.warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(true);
  });
});
