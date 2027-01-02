import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CA_540_S_FIELDS, mapCaScheduleSFields } from "../../src/export/states/ca-schedule-s-field-map.js";
import { mapNyIt112rFields, NY_IT112R_FIELDS } from "../../src/export/states/ny-it112r-field-map.js";
import { wholeDollarDigits } from "../../src/export/states/state-field-map-kit.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("PTET OSTC pre-exclusion ratio review fixes", () => {
  it("preserves exact pre-exclusion income share for AR, OK, and all exclusion-method states without double-counting AGI", () => {
    const exactCheck = (nrState: "AR" | "OK") => {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "CO",
        w2s: [{ id: "w1", owner: "primary", employer: "Home", state: "CO", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
        k1s: [
          {
            entityName: "Excl LP",
            entityType: "P",
            nonpassiveIncomeCents: 4_000_000,
            ptetElections: [
              { state: nrState, entityPtetPaidCents: 200_000, ownerCreditCents: 0, excludedPassThroughIncomeCents: 4_000_000 },
            ],
          },
        ],
        partYearStates: [
          { state: "CO", residency: "full_year" },
          { state: nrState, residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      });
      const co = result.stateReturns?.find((row) => row.code === "CO");
      const credit = co?.otherStateTaxCredits.find((item) => item.otherState === nrState);
      expect(result.federal.agiCents).toBe(10_000_000);
      expect(credit?.overlapRatio).toBeCloseTo(0.4, 10);
      const coBaseTaxCents = co?.ostcEligibleTaxCents ?? co?.apportionedTaxBeforeCreditsCents ?? 0;
      expect(credit?.residentTaxOnOverlapCents).toBe(Math.round(coBaseTaxCents * 0.4));
    };
    exactCheck("AR");
    exactCheck("OK");

    fc.assert(
      fc.property(
        fc.constantFrom(
          "AR" as const,
          "OK" as const,
          "GA" as const,
          "LA" as const,
          "NC" as const,
          "NM" as const,
          "SC" as const,
          "WI" as const,
        ),
        fc.constantFrom(2025 as const, 2026 as const),
        fc.integer({ min: 4_000_000, max: 15_000_000 }),
        fc.integer({ min: 2_000_000, max: 10_000_000 }),
        fc.integer({ min: 100_000, max: 600_000 }),
        (nrState, taxYear, resWagesCents, k1Cents, entityPtetPaidCents) => {
          const result = calculateReturn({
            taxYear,
            filingStatus: "single",
            roundingMode: "cents",
            state: "CO",
            w2s: [{ id: "w1", owner: "primary", employer: "Home", state: "CO", box1WagesCents: resWagesCents, box2FedWithheldCents: 0 }],
            k1s: [
              {
                entityName: "Excl LP",
                entityType: "P",
                nonpassiveIncomeCents: k1Cents,
                ptetElections: [{ state: nrState, entityPtetPaidCents, ownerCreditCents: 0, excludedPassThroughIncomeCents: k1Cents }],
              },
            ],
            partYearStates: [
              { state: "CO", residency: "full_year" },
              { state: nrState, residency: "nonresident", stateSourceIncomeCents: k1Cents },
            ],
          });
          const co = result.stateReturns?.find((row) => row.code === "CO");
          const credit = co?.otherStateTaxCredits.find((item) => item.otherState === nrState);
          const expectedShare = k1Cents / result.federal.agiCents;
          const coBaseTaxCents = co?.ostcEligibleTaxCents ?? co?.apportionedTaxBeforeCreditsCents ?? 0;
          expect(credit?.overlapRatio).toBeCloseTo(expectedShare, 10);
          expect(credit?.residentTaxOnOverlapCents).toBe(Math.round(coBaseTaxCents * expectedShare));
        },
      ),
      { numRuns: 32 },
    );
  });

  it("keeps NC reconstructed pre-exclusion ratio above 100% when out-of-state losses push NC source above worldwide income", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8_000_000, max: 11_000_000 }),
        fc.integer({ min: 1_000_000, max: 3_000_000 }),
        fc.integer({ min: 1_500_000, max: 3_000_000 }),
        fc.integer({ min: 2_500_000, max: 5_000_000 }),
        (ncWagesCents, ncK1Cents, gaWagesCents, coLossCents) => {
          const ncTotalSourceCents = ncWagesCents + ncK1Cents;
          const agiCents = ncTotalSourceCents + gaWagesCents - coLossCents;
          fc.pre(agiCents > 3_000_000 && ncTotalSourceCents > agiCents);
          const makeDraft = (entityPtetPaidCents: number): TaxReturnInputDraft => ({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "CO",
            w2s: [
              { id: "w1", owner: "primary", employer: "Tarheel", state: "NC", box1WagesCents: ncWagesCents, box2FedWithheldCents: 0 },
              { id: "w2", owner: "primary", employer: "Peach", state: "GA", box1WagesCents: gaWagesCents, box2FedWithheldCents: 0 },
            ],
            scheduleCNetProfitCents: -coLossCents,
            k1s: [
              {
                entityName: "Tarheel LP",
                entityType: "P",
                nonpassiveIncomeCents: ncK1Cents,
                ptetElections: [{ state: "NC", entityPtetPaidCents, ownerCreditCents: 0, excludedPassThroughIncomeCents: ncK1Cents }],
              },
            ],
            partYearStates: [
              { state: "CO", residency: "full_year" },
              { state: "NC", residency: "nonresident", stateSourceIncomeCents: ncTotalSourceCents },
              { state: "GA", residency: "nonresident", stateSourceIncomeCents: gaWagesCents },
            ],
          });
          const withPtet = calculateReturn(makeDraft(100_000));
          const co = withPtet.stateReturns?.find((row) => row.code === "CO");
          const ncCredit = co?.otherStateTaxCredits.find((item) => item.otherState === "NC");
          const ncRatio = ncTotalSourceCents / withPtet.federal.agiCents;
          const gaRatio = Math.round((gaWagesCents / withPtet.federal.agiCents) * 10_000) / 10_000;
          const expectedUncappedShare = ncRatio / (ncRatio + gaRatio);
          const cappedShare = 1 / (1 + gaRatio);
          expect(ncRatio).toBeGreaterThan(1);
          expect(ncCredit?.overlapRatio ?? 0).toBeGreaterThan(cappedShare);
          expect(ncCredit?.overlapRatio ?? 0).toBeCloseTo(expectedUncappedShare, 3);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("reports exact double-taxed income on NY Form IT-112-R and CA Schedule S for inferred PTET credits after add-back", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("NY" as const, "CA" as const),
        fc.constantFrom("GA" as const, "NC" as const, "SC" as const),
        fc.integer({ min: 8_000_000, max: 15_000_000 }),
        fc.integer({ min: 6_000_000, max: 12_000_000 }),
        fc.integer({ min: 200_000, max: 700_000 }),
        (resState, nrState, resWagesCents, k1Cents, entityPtetPaidCents) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: resState,
            w2s: [
              { id: "w1", owner: "primary", employer: "Home", state: resState, box1WagesCents: resWagesCents, box2FedWithheldCents: 0 },
            ],
            k1s: [
              {
                entityName: "Peach LP",
                entityType: "P",
                nonpassiveIncomeCents: k1Cents,
                ptetElections: [{ state: nrState, entityPtetPaidCents, ownerCreditCents: 0, excludedPassThroughIncomeCents: k1Cents }],
              },
            ],
            partYearStates: [
              { state: resState, residency: "full_year" },
              { state: nrState, residency: "nonresident", stateSourceIncomeCents: k1Cents },
            ],
          };
          const result = calculateReturn(draft);
          const resReturn = result.stateReturns?.find((row) => row.code === resState);
          expect(resReturn?.code).toBe(resState);
          if (!resReturn) return;
          const credit = resReturn.otherStateTaxCredits.find((item) => item.otherState === nrState);
          const expectedResAgiCents = resWagesCents + k1Cents + entityPtetPaidCents;
          expect(resReturn.outOfStatePtetAddbackCents).toBe(entityPtetPaidCents);
          expect(credit?.overlapRatio).toBeCloseTo(k1Cents / expectedResAgiCents, 10);
          if (resState === "NY") {
            const mapped = mapNyIt112rFields(draft, resReturn, result, draft.partYearStates?.[0]);
            expect(mapped.text[NY_IT112R_FIELDS.nyAgiA]).toBe(wholeDollarDigits(expectedResAgiCents));
            expect(mapped.text[NY_IT112R_FIELDS.line22B]).toBe(wholeDollarDigits(k1Cents));
            expect(mapped.text[NY_IT112R_FIELDS.nyAgiB]).toBe(wholeDollarDigits(k1Cents));
            expect(mapped.text[NY_IT112R_FIELDS.federalAgiB]).toBe(wholeDollarDigits(k1Cents));
            expect(mapped.warnings.some((warning) => warning.startsWith("NY_IT112R_CALCULATION_REVIEW"))).toBe(false);
          } else {
            const mapped = mapCaScheduleSFields(draft, resReturn, result, draft.partYearStates?.[0]);
            expect(mapped.text[CA_540_S_FIELDS.caAgi]).toBe(wholeDollarDigits(expectedResAgiCents));
            expect(mapped.text[CA_540_S_FIELDS.caDoubleTaxedIncome]).toBe(wholeDollarDigits(k1Cents));
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("does not leak an unrelated third state's restored PTET share into another part-year pair on a three-state move", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4_000_000, max: 8_000_000 }),
        fc.integer({ min: 3_000_000, max: 7_000_000 }),
        fc.integer({ min: 5_000_000, max: 12_000_000 }),
        fc.integer({ min: 150_000, max: 400_000 }),
        (coWagesCents, gaK1Cents, nyWagesCents, gaPtetCents) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "CO",
            w2s: [
              { id: "w1", owner: "primary", employer: "Alpine", state: "CO", box1WagesCents: coWagesCents, box2FedWithheldCents: 0 },
              { id: "w2", owner: "primary", employer: "Empire", state: "NY", box1WagesCents: nyWagesCents, box2FedWithheldCents: 0 },
            ],
            k1s: [
              {
                entityName: "Peach LP",
                entityType: "P",
                nonpassiveIncomeCents: gaK1Cents,
                ptetElections: [
                  { state: "GA", entityPtetPaidCents: gaPtetCents, ownerCreditCents: 0, excludedPassThroughIncomeCents: gaK1Cents },
                ],
              },
            ],
            partYearStates: [
              { state: "CO", residency: "part_year", stateSourceIncomeCents: coWagesCents + gaK1Cents },
              { state: "NY", residency: "part_year", stateSourceIncomeCents: nyWagesCents },
              { state: "GA", residency: "part_year", stateSourceIncomeCents: gaK1Cents },
            ],
          });
          const co = result.stateReturns?.find((row) => row.code === "CO");
          const ny = result.stateReturns?.find((row) => row.code === "NY");
          const ga = result.stateReturns?.find((row) => row.code === "GA");
          expect(ga?.totalTaxCents).toBe(0);
          expect(co?.otherStateTaxCredits.some((item) => item.otherState === "GA" && item.creditCents > 0)).toBe(true);
          expect(co?.otherStateTaxCredits.some((item) => item.otherState === "NY")).toBe(false);
          expect(ny?.otherStateTaxCreditCents).toBe(0);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("does not inflate the individual-tax credit cap when entityLevelPtetPaidCents is overridden to zero", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8_000_000, max: 14_000_000 }),
        fc.integer({ min: 8_000_000, max: 14_000_000 }),
        fc.integer({ min: 1_000_000, max: 5_000_000 }),
        fc.integer({ min: 50_000, max: 300_000 }),
        (coWagesCents, gaWagesCents, gaK1Cents, k1PtetPaidCents) => {
          const baseDraft = (entityPtetPaidCents: number, overrideZero: boolean): TaxReturnInputDraft => ({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "CO",
            w2s: [
              { id: "w1", owner: "primary", employer: "Alpine", state: "CO", box1WagesCents: coWagesCents, box2FedWithheldCents: 0 },
              { id: "w2", owner: "primary", employer: "Peach", state: "GA", box1WagesCents: gaWagesCents, box2FedWithheldCents: 0 },
            ],
            k1s: [
              {
                entityName: "Peach LP",
                entityType: "P",
                nonpassiveIncomeCents: gaK1Cents,
                ptetElections: [{ state: "GA", entityPtetPaidCents, ownerCreditCents: 0, excludedPassThroughIncomeCents: gaK1Cents }],
              },
            ],
            partYearStates: [
              {
                state: "CO",
                residency: "full_year",
                ...(overrideZero ? { otherStateCredits: [{ otherState: "GA", entityLevelPtetPaidCents: 0 }] } : {}),
              },
              { state: "GA", residency: "nonresident", stateSourceIncomeCents: gaWagesCents + gaK1Cents },
            ],
          });
          const overridden = calculateReturn(baseDraft(k1PtetPaidCents, true));
          const zeroElection = calculateReturn(baseDraft(0, false));
          const coOverridden = overridden.stateReturns?.find((row) => row.code === "CO");
          const coZero = zeroElection.stateReturns?.find((row) => row.code === "CO");
          const gaOverridden = overridden.stateReturns?.find((row) => row.code === "GA");
          const overriddenItem = coOverridden?.otherStateTaxCredits.find((item) => item.otherState === "GA");
          expect(overriddenItem?.overlapRatio).toBeCloseTo(gaOverridden?.apportionmentRatio ?? -1, 10);
          expect(overriddenItem?.entityLevelPtetPaidCents).toBeUndefined();
          expect(coOverridden?.otherStateTaxCreditCents).toBe(coZero?.otherStateTaxCreditCents);
          expect(coOverridden?.outOfStatePtetAddbackCents).toBeUndefined();
        },
      ),
      { numRuns: 24 },
    );
  });
});
