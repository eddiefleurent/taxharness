import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ME_1040ME_FIELDS, mapMe1040meFields } from "../../../src/export/states/me-mo-field-maps.js";
import { mapMe1040meFieldsPyNr } from "../../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { d } from "../../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj"];

function buildDraft(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  primaryWagesCents: number;
  spouseWagesCents: number;
  careExpensesCents: number;
  qualifyingPersons: 0 | 1 | 2;
  withholdingCents?: number;
  estimatedPaymentsCents?: number;
  residency?: "part_year" | "nonresident";
  apportionmentRatio?: number;
}): TaxReturnInputDraft {
  const joint = params.filingStatus === "mfj";
  const deps = Array.from({ length: params.qualifyingPersons }, (_, i) => ({
    age: i === 0 ? 8 : 10,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
  return {
    taxYear: params.taxYear,
    filingStatus: params.filingStatus,
    state: "ME",
    roundingMode: "cents",
    w2s: [
      {
        id: "w-p",
        owner: "primary",
        employer: "Example Primary",
        state: "ME",
        box1WagesCents: params.primaryWagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: params.withholdingCents ?? 0,
      },
      ...(joint
        ? [
            {
              id: "w-s",
              owner: "spouse" as const,
              employer: "Example Spouse",
              state: "ME" as const,
              box1WagesCents: params.spouseWagesCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ]
        : []),
    ],
    ...(params.estimatedPaymentsCents ? { stateEstimatedPaymentsCents: { ME: params.estimatedPaymentsCents } } : {}),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(joint ? { spouseTin: "work_ssn" as const } : {}),
      specialSituations: false,
      dependents: deps,
    },
    dependentCareExpensesCents: params.careExpensesCents,
    dependentCareQualifyingPersons: params.qualifyingPersons,
    ...(params.residency
      ? { partYearStates: [{ state: "ME" as const, residency: params.residency, apportionmentRatio: params.apportionmentRatio ?? 0.5 }] }
      : {}),
  };
}

function meRow(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.find((entry) => entry.code === "ME");
  if (!row) throw new Error("Missing ME stateReturns row");
  return row;
}

describe("Maine nonresident Child Care Credit refundability (36 M.R.S. § 5218(4))", () => {
  it("never produces a refundable Child Care Credit for nonresidents when credit exceeds tax liability (2022-2026)", () => {
    for (const taxYear of YEARS) {
      const nrInput = buildDraft({
        taxYear,
        filingStatus: "mfj",
        primaryWagesCents: d(20_000),
        spouseWagesCents: d(20_000),
        careExpensesCents: d(6_000),
        qualifyingPersons: 2,
        residency: "nonresident",
        apportionmentRatio: 0.5,
      });
      const nrResult = calculateReturn(nrInput);
      const nr = meRow(nrResult);
      expect(nrResult.invariants).toEqual([]);
      expect(nrResult.federal.childAndDependentCareCreditCents ?? 0).toBeGreaterThan(0);
      expect(nr.totalTaxCents).toBeGreaterThanOrEqual(0);
      expect(nr.refundableCreditsCents ?? 0).toBe(0);
      expect(nr.absorbedRefundableCreditsCents ?? 0).toBe(0);
      expect(nr.refundCents).toBe(0);

      const pyNrMapped = mapMe1040meFieldsPyNr(nrInput, nr, nrResult, nrInput.partYearStates?.[0]);
      expect(pyNrMapped.text[ME_1040ME_FIELDS.refundableCredits]).toBe("0");
      expect(pyNrMapped.text[ME_1040ME_FIELDS.refund]).toBe("0");
      expect(pyNrMapped.warnings.some((warning) => warning.startsWith("ME_CREDITS_BUNDLED"))).toBe(false);

      const directMapped = mapMe1040meFields(nrInput, nr, nrResult, nrInput.partYearStates?.[0]);
      expect(directMapped.text[ME_1040ME_FIELDS.refundableCredits]).toBe("0");
      expect(directMapped.warnings.some((warning) => warning.startsWith("ME_CREDITS_BUNDLED"))).toBe(false);
    }
  });

  it("maps nonresident line 25b Child Care Credit to nonrefundable credits in mapMe1040meFields", () => {
    const nrInput = buildDraft({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryWagesCents: d(40_000),
      spouseWagesCents: d(40_000),
      careExpensesCents: d(6_000),
      qualifyingPersons: 2,
      residency: "nonresident",
      apportionmentRatio: 0.5,
    });
    const nrResult = calculateReturn(nrInput);
    const baseNr = meRow(nrResult);
    const withLine25b = {
      ...baseNr,
      lines: [...baseNr.lines, { line: "25b", label: "Maine child care credit (25%)", amountCents: d(300) }],
    };
    const mapped = mapMe1040meFields(nrInput, withLine25b, nrResult, nrInput.partYearStates?.[0]);
    expect(mapped.text[ME_1040ME_FIELDS.refundableCredits]).toBe("0");
    expect(mapped.text[ME_1040ME_FIELDS.taxCredits]).toBe("300");
  });

  it("property: nonresident CDCC never creates refundable credit or excess refund across years, statuses, incomes, and ratios", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.constantFrom(...STATUSES),
        fc.integer({ min: 10_000, max: 120_000 }),
        fc.integer({ min: 10_000, max: 60_000 }),
        fc.integer({ min: 1_000, max: 6_000 }),
        fc.constantFrom<1 | 2>(1, 2),
        fc.integer({ min: 0, max: 3_000 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 5, max: 100 }),
        (
          taxYear,
          filingStatus,
          primaryDollars,
          spouseDollars,
          careDollars,
          qualifyingPersons,
          withholdingDollars,
          estDollars,
          ratioPct,
        ) => {
          const result = calculateReturn(
            buildDraft({
              taxYear,
              filingStatus,
              primaryWagesCents: d(primaryDollars),
              spouseWagesCents: d(spouseDollars),
              careExpensesCents: d(careDollars),
              qualifyingPersons,
              withholdingCents: d(withholdingDollars),
              estimatedPaymentsCents: d(estDollars),
              residency: "nonresident",
              apportionmentRatio: ratioPct / 100,
            }),
          );
          const nr = meRow(result);
          const payments = nr.withholdingCents + nr.estimatedPaymentsCents;
          expect(result.invariants).toEqual([]);
          expect(nr.refundableCreditsCents ?? 0).toBe(0);
          expect(nr.absorbedRefundableCreditsCents ?? 0).toBe(0);
          expect(nr.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(nr.refundCents).toBeLessThanOrEqual(payments);
          expect(nr.refundCents).toBe(Math.max(0, payments - nr.totalTaxCents));
          expect(nr.amountOwedCents).toBe(Math.max(0, nr.totalTaxCents - payments));
        },
      ),
      { numRuns: 100, seed: 0x4d45_5218 },
    );
  });

  it("property: nonresident CDCC still offsets positive Maine tax up to the prorated 25% credit amount", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.integer({ min: 45_000, max: 110_000 }),
        fc.integer({ min: 20_000, max: 60_000 }),
        fc.integer({ min: 1_000, max: 6_000 }),
        fc.constantFrom<1 | 2>(1, 2),
        fc.integer({ min: 10, max: 100 }),
        (taxYear, primaryDollars, spouseDollars, careDollars, qualifyingPersons, ratioPct) => {
          const ratio = ratioPct / 100;
          const common = {
            taxYear,
            filingStatus: "mfj" as const,
            primaryWagesCents: d(primaryDollars),
            spouseWagesCents: d(spouseDollars),
            qualifyingPersons,
            residency: "nonresident" as const,
            apportionmentRatio: ratio,
          };
          const withCareRes = calculateReturn(buildDraft({ ...common, careExpensesCents: d(careDollars) }));
          const noCareRes = calculateReturn(buildDraft({ ...common, careExpensesCents: 0 }));
          const withCare = meRow(withCareRes);
          const noCare = meRow(noCareRes);
          const fedCdcc = withCareRes.federal.childAndDependentCareCreditCents ?? 0;
          const taxSaved = noCare.totalTaxCents - withCare.totalTaxCents;
          const expectedProratedCredit = Math.round(Math.round(fedCdcc * 0.25) * ratio);
          expect(withCare.refundableCreditsCents ?? 0).toBe(0);
          expect(withCare.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(taxSaved).toBeGreaterThanOrEqual(0);
          expect(taxSaved).toBeLessThanOrEqual(noCare.totalTaxCents);
          expect(taxSaved).toBeLessThanOrEqual(expectedProratedCredit + 1);
          if (withCare.totalTaxCents > 0 && expectedProratedCredit >= 2) {
            expect(Math.abs(taxSaved - expectedProratedCredit)).toBeLessThanOrEqual(1);
          }
        },
      ),
      { numRuns: 80, seed: 0x4d45_5219 },
    );
  });

  it("property: full-year and part-year Maine residents still receive up to $500 refundable Child Care Credit", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.integer({ min: 18_000, max: 22_000 }),
        fc.integer({ min: 18_000, max: 22_000 }),
        fc.integer({ min: 2_000, max: 6_000 }),
        fc.constantFrom<1 | 2>(1, 2),
        fc.integer({ min: 15, max: 95 }),
        (taxYear, primaryDollars, spouseDollars, careDollars, qualifyingPersons, ratioPct) => {
          const ratio = ratioPct / 100;
          const common = {
            taxYear,
            filingStatus: "mfj" as const,
            primaryWagesCents: d(primaryDollars),
            spouseWagesCents: d(spouseDollars),
            qualifyingPersons,
          };
          const fyWithRes = calculateReturn(buildDraft({ ...common, careExpensesCents: d(careDollars) }));
          const fyNoRes = calculateReturn(buildDraft({ ...common, careExpensesCents: 0 }));
          const pyWithRes = calculateReturn(
            buildDraft({ ...common, careExpensesCents: d(careDollars), residency: "part_year", apportionmentRatio: ratio }),
          );
          const pyNoRes = calculateReturn(
            buildDraft({ ...common, careExpensesCents: 0, residency: "part_year", apportionmentRatio: ratio }),
          );
          const fedCdcc = fyWithRes.federal.childAndDependentCareCreditCents ?? 0;
          const expectedFullRefundable = Math.min(d(500), Math.round(fedCdcc * 0.25));
          const fyRefundGain = (fyWithRes.state.refundableCreditsCents ?? 0) - (fyNoRes.state.refundableCreditsCents ?? 0);
          const pyWith = meRow(pyWithRes);
          const pyNo = meRow(pyNoRes);
          const pyRefundGain = (pyWith.refundableCreditsCents ?? 0) - (pyNo.refundableCreditsCents ?? 0);
          expect(fyNoRes.state.totalTaxCents).toBe(0);
          expect(fyRefundGain).toBeLessThanOrEqual(d(500));
          expect(Math.abs(fyRefundGain - expectedFullRefundable)).toBeLessThanOrEqual(1);
          expect(pyRefundGain).toBeLessThanOrEqual(Math.round(d(500) * ratio) + 1);
          expect(Math.abs(pyRefundGain - Math.round(fyRefundGain * ratio))).toBeLessThanOrEqual(1);
          if (expectedFullRefundable > 0) {
            expect(fyRefundGain).toBeGreaterThan(0);
          }
          if (Math.round(expectedFullRefundable * ratio) >= 2) {
            expect(pyRefundGain).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 80, seed: 0x4d45_521a },
    );
  });
});
