import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { PTET_RULES } from "../../src/tax/states/index.js";

describe("Out-of-state PTET add-back gating across all 22 when_ostc_creditable states and 4 all_out_of_state states", () => {
  const whenOstcStates = Object.values(PTET_RULES)
    .filter((r) => r.outOfStateAddbackTreatment === "when_ostc_creditable")
    .map((r) => r.state);
  const allOutOfStateStates = Object.values(PTET_RULES)
    .filter((r) => r.outOfStateAddbackTreatment === "all_out_of_state")
    .map((r) => r.state);

  it("gates single-state out-of-state PTET add-backs to zero for all 22 when_ostc_creditable states while preserving all_out_of_state add-backs", () => {
    expect(whenOstcStates).toHaveLength(22);
    expect(allOutOfStateStates.sort()).toEqual(["CA", "MA", "NJ", "PA"]);
    fc.assert(
      fc.property(
        fc.constantFrom(...whenOstcStates, ...allOutOfStateStates),
        fc.integer({ min: 50_000, max: 2_000_000 }),
        (residentState, entityPtetPaidCents) => {
          const sourceState = residentState === "NJ" ? "NY" : "NJ";
          const baseDraft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: residentState,
            w2s: [
              { id: "w1", owner: "primary", employer: "Home", state: residentState, box1WagesCents: 15_000_000, box2FedWithheldCents: 0 },
            ],
            k1s: [{ entityName: "OutState LP", entityType: "P", nonpassiveIncomeCents: 5_000_000 }],
            ptetNotElectedConfirmed: true,
          };
          const withoutPtet = calculateReturn(baseDraft);
          const withPtet = calculateReturn({
            ...baseDraft,
            ptetNotElectedConfirmed: false,
            k1s: [
              {
                entityName: "OutState LP",
                entityType: "P",
                nonpassiveIncomeCents: 5_000_000,
                ptetElections: [{ state: sourceState, entityPtetPaidCents, ownerCreditCents: entityPtetPaidCents }],
              },
            ],
          });
          const expectsAddback = PTET_RULES[residentState]?.outOfStateAddbackTreatment === "all_out_of_state";
          if (expectsAddback) {
            expect(withPtet.state.outOfStatePtetAddbackCents).toBe(entityPtetPaidCents);
            expect(withPtet.state.taxableIncomeCents - withoutPtet.state.taxableIncomeCents).toBe(entityPtetPaidCents);
          } else {
            expect(withPtet.state.outOfStatePtetAddbackCents).toBeUndefined();
            expect(withPtet.state.taxableIncomeCents).toBe(withoutPtet.state.taxableIncomeCents);
            expect(withPtet.state.totalTaxCents).toBe(withoutPtet.state.totalTaxCents);
          }
        },
      ),
      { numRuns: 52 },
    );
  });

  it("adds back only OSTC-claimed source states for when_ostc_creditable multi-state residents and excludes unrelated PTET states", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50_000, max: 1_500_000 }),
        fc.integer({ min: 50_000, max: 1_500_000 }),
        (claimedNjPtetCents, unrelatedCaPtetCents) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "NY",
            w2s: [{ id: "w1", owner: "primary", employer: "Empire", state: "NY", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
            k1s: [
              {
                entityName: "Multi LP",
                entityType: "P",
                nonpassiveIncomeCents: 10_000_000,
                ptetElections: [
                  { state: "NJ", entityPtetPaidCents: claimedNjPtetCents, ownerCreditCents: claimedNjPtetCents },
                  { state: "CA", entityPtetPaidCents: unrelatedCaPtetCents, ownerCreditCents: unrelatedCaPtetCents },
                ],
              },
            ],
            partYearStates: [
              { state: "NY", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }] },
              { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
            ],
          });
          const ny = result.stateReturns?.find((row) => row.code === "NY");
          expect(ny?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
          expect(ny?.outOfStatePtetAddbackCents).toBe(claimedNjPtetCents);
          expect(ny?.ptetAddbackCents).toBe(claimedNjPtetCents);
          expect(ny?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(claimedNjPtetCents);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("allows North Carolina residents to credit out-of-state PTET without STATE_OSTC_PTET_DISALLOWED across 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2022 as const, 2023 as const, 2024 as const, 2025 as const, 2026 as const),
        fc.integer({ min: 50_000, max: 400_000 }),
        (taxYear, ptetPaidCents) => {
          const result = calculateReturn({
            taxYear,
            filingStatus: "single",
            roundingMode: "cents",
            state: "NC",
            w2s: [{ id: "w1", owner: "primary", employer: "Tarheel", state: "NC", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
            partYearStates: [
              {
                state: "NC",
                residency: "full_year",
                otherStateCredits: [
                  {
                    otherState: "GA",
                    doubleTaxedIncomeCents: 10_000_000,
                    actualOtherStateTaxPaidCents: 0,
                    entityLevelPtetPaidCents: ptetPaidCents,
                  },
                ],
              },
              { state: "GA", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
            ],
          });
          const nc = result.stateReturns?.find((row) => row.code === "NC");
          expect(nc?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
          expect(nc?.otherStateTaxCreditCents ?? 0).toBeLessThanOrEqual(ptetPaidCents);
          expect(nc?.warnings.some((w) => w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(false);
        },
      ),
      { numRuns: 20 },
    );
  });
});
