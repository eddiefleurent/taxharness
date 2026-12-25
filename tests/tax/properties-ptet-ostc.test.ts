import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { outOfStatePtetAddbackForStateCents, PTET_RULES } from "../../src/tax/states/index.js";

function residentWithNyPtet(entityPtetPaidCents: number, ownerCreditCents: number) {
  return calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "VA",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "VA", box1WagesCents: 1_000_000, box2FedWithheldCents: 0 }],
    k1s: [
      {
        entityName: "Empire LLC",
        entityType: "P",
        nonpassiveIncomeCents: 10_000_000,
        ptetElections: [{ state: "NY", entityPtetPaidCents, ownerCreditCents }],
      },
    ],
    partYearStates: [
      { state: "VA", residency: "full_year", otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: 10_000_000 }] },
      { state: "NY", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
    ],
  });
}

describe("Resident credit for out-of-state PTET nets the owner credit the other state returns", () => {
  it("never credits more than the owner's net payment to the PTET state", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2_000_000 }), fc.integer({ min: 0, max: 100 }), (entityPtetPaidCents, creditPercent) => {
        const ownerCreditCents = Math.floor((entityPtetPaidCents * creditPercent) / 100);
        const result = residentWithNyPtet(entityPtetPaidCents, ownerCreditCents);
        const va = result.stateReturns?.find((row) => row.code === "VA");
        const ny = result.stateReturns?.find((row) => row.code === "NY");
        expect(va?.code).toBe("VA");
        expect(ny?.code).toBe("NY");
        const netPaidToNyCents = (ny?.totalTaxCents ?? 0) - (ny?.ptetCreditRefundableCents ?? 0) + entityPtetPaidCents;
        expect(va?.otherStateTaxCreditCents ?? 0).toBeLessThanOrEqual(netPaidToNyCents);
      }),
      { numRuns: 25 },
    );
  });

  it("credits exactly the net NY payment when the PTET credit fully offsets the entity tax", () => {
    const result = residentWithNyPtet(685_000, 685_000);
    const va = result.stateReturns?.find((row) => row.code === "VA");
    const ny = result.stateReturns?.find((row) => row.code === "NY");
    const netPaidToNyCents = (ny?.totalTaxCents ?? 0) - (ny?.ptetCreditRefundableCents ?? 0) + 685_000;
    expect(netPaidToNyCents).toBe(ny?.apportionedTaxBeforeCreditsCents);
    const overlapPortionCents = Math.round((netPaidToNyCents * 10_000_000) / (10_000_000 + 685_000));
    expect(va?.otherStateTaxCreditCents).toBe(overlapPortionCents);
    expect(va?.outOfStatePtetAddbackCents).toBe(685_000);
    expect(va?.ptetAddbackCents).toBe(685_000);
  });

  it("adds back out-of-state NY PTET into VA resident taxable income while keeping NY nonresident sourced income free of unrelated PTET", () => {
    const baseline = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "VA",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "VA", box1WagesCents: 1_000_000, box2FedWithheldCents: 0 }],
      k1s: [{ entityName: "Empire LLC", entityType: "P", nonpassiveIncomeCents: 10_000_000 }],
      ptetNotElectedConfirmed: true,
      partYearStates: [
        { state: "VA", residency: "full_year", otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: 10_000_000 }] },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const baseVaTaxable = baseline.stateReturns?.find((row) => row.code === "VA")?.taxableIncomeCents ?? 0;

    fc.assert(
      fc.property(fc.integer({ min: 10_000, max: 2_000_000 }), (entityPtetPaidCents) => {
        const result = residentWithNyPtet(entityPtetPaidCents, entityPtetPaidCents);
        const va = result.stateReturns?.find((row) => row.code === "VA");
        const ny = result.stateReturns?.find((row) => row.code === "NY");
        expect(va?.taxableIncomeCents).toBe(baseVaTaxable + entityPtetPaidCents);
        expect(va?.outOfStatePtetAddbackCents).toBe(entityPtetPaidCents);
        expect(va?.inStatePtetAddbackCents).toBeUndefined();
        expect(ny?.inStatePtetAddbackCents).toBe(entityPtetPaidCents);
        expect(ny?.outOfStatePtetAddbackCents).toBeUndefined();
      }),
      { numRuns: 25 },
    );
  });
});

describe("Out-of-state PTET add-back follows the K-1 owner on separate returns", () => {
  it("adds back a spouse's out-of-state PTET only when the return includes the spouse", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 2_000_000 }),
        fc.constantFrom("primary", "spouse"),
        fc.constantFrom("mfs", "mfj"),
        (entityPtetPaidCents, owner, filingStatus) => {
          const k1s = [
            {
              entityName: "Empire LLC",
              entityType: "P" as const,
              owner,
              nonpassiveIncomeCents: 10_000_000,
              ptetElections: [{ state: "NY" as const, entityPtetPaidCents, ownerCreditCents: entityPtetPaidCents }],
            },
          ];
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus,
            roundingMode: "cents",
            state: "CA",
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "CA", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
            k1s,
          };
          const result = calculateReturn(draft);
          const ca = result.state;
          const expectedAddbackCents = owner === "spouse" && filingStatus === "mfs" ? undefined : entityPtetPaidCents;
          expect(ca.code).toBe("CA");
          expect(ca.status).toBe("calculated");
          expect(ca?.outOfStatePtetAddbackCents).toBe(expectedAddbackCents);
          expect(ca?.ptetAddbackCents).toBe(expectedAddbackCents);
          expect(ca?.inStatePtetAddbackCents).toBeUndefined();
          const helperCents = outOfStatePtetAddbackForStateCents(TaxReturnInputSchema.parse(draft), "CA", {
            line: (cents: number) => cents,
          });
          expect(helperCents).toBe(expectedAddbackCents ?? 0);
        },
      ),
      { numRuns: 20 },
    );
  });
});

describe("Part-year sourced income only absorbs the state's own PTET add-back", () => {
  it("keeps out-of-state PTET in the part-year denominator when OSTC is claimed and omits it when no OSTC is claimed", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 5_000_000, max: 25_000_000 }),
        (inStatePtetCents, outOfStatePtetCents, sourceCents) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "IL",
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "IL", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
            k1s: [
              {
                entityName: "Prairie Empire LLC",
                entityType: "P",
                nonpassiveIncomeCents: 20_000_000,
                ptetElections: [
                  { state: "IL", entityPtetPaidCents: inStatePtetCents, ownerCreditCents: inStatePtetCents },
                  { state: "NY", entityPtetPaidCents: outOfStatePtetCents, ownerCreditCents: outOfStatePtetCents },
                ],
              },
            ],
            partYearStates: [
              { state: "IL", residency: "part_year", stateSourceIncomeCents: sourceCents },
              { state: "NY", residency: "part_year", stateSourceIncomeCents: sourceCents },
            ],
          });
          const il = result.stateReturns?.find((row) => row.code === "IL");
          const claimedNyOstc = il?.otherStateTaxCredits.some((c) => c.otherState === "NY" && c.creditCents > 0) ?? false;
          const expectedOosAddback = claimedNyOstc ? outOfStatePtetCents : 0;
          const worldwideCents = result.federal.agiCents + inStatePtetCents + expectedOosAddback;
          const expectedRatio = (sourceCents + inStatePtetCents) / worldwideCents;
          expect(il?.status).toBe("calculated");
          expect(il?.inStatePtetAddbackCents).toBe(inStatePtetCents);
          expect(il?.outOfStatePtetAddbackCents ?? 0).toBe(expectedOosAddback);
          expect(Math.abs((il?.apportionmentRatio ?? -1) - expectedRatio)).toBeLessThanOrEqual(0.0005);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("emits STATE_APPORTIONMENT_RATIO_TOTAL when a Pass 2 PTET add-back pushes final part-year ratios below 100%", () => {
    fc.assert(
      fc.property(fc.integer({ min: 500_000, max: 3_000_000 }), (outOfStatePtetCents) => {
        const baseDraft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "NY",
          w2s: [{ id: "w1", owner: "primary", employer: "Empire", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          k1s: [
            {
              entityName: "Garden LP",
              entityType: "P",
              nonpassiveIncomeCents: 10_000_000,
              ptetElections: [{ state: "NJ", entityPtetPaidCents: outOfStatePtetCents, ownerCreditCents: outOfStatePtetCents }],
            },
          ],
          partYearStates: [
            {
              state: "NY",
              residency: "part_year",
              stateSourceIncomeCents: 10_000_000,
              otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }],
            },
            { state: "FL", residency: "part_year", stateSourceIncomeCents: 10_000_000 },
          ],
        };
        const noOstc = calculateReturn(baseDraft);
        expect(noOstc.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(false);

        const withOstc = calculateReturn({
          ...baseDraft,
          partYearStates: [
            ...(baseDraft.partYearStates ?? []),
            { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
          ],
        });
        const ny = withOstc.stateReturns?.find((row) => row.code === "NY");
        const fl = withOstc.stateReturns?.find((row) => row.code === "FL");
        expect(ny?.outOfStatePtetAddbackCents).toBe(outOfStatePtetCents);
        expect((ny?.apportionmentRatio ?? 0) + (fl?.apportionmentRatio ?? 0)).toBeLessThan(0.9999);
        expect(withOstc.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(true);
      }),
      { numRuns: 15 },
    );
  });

  it("reverts a Pass 2 out-of-state PTET add-back if the enlarged part-year denominator eliminates the Pass 1 ratio-overlap OSTC", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IL",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "IL", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Prairie Empire LLC",
          entityType: "P",
          nonpassiveIncomeCents: 20_000_000,
          ptetElections: [
            { state: "IL", entityPtetPaidCents: 100_000, ownerCreditCents: 100_000 },
            { state: "NY", entityPtetPaidCents: 1_029_636, ownerCreditCents: 1_029_636 },
          ],
        },
      ],
      partYearStates: [
        { state: "IL", residency: "part_year", stateSourceIncomeCents: 14_734_971 },
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 14_734_971 },
      ],
    });
    const il = result.stateReturns?.find((row) => row.code === "IL");
    expect(il?.otherStateTaxCreditCents).toBe(0);
    expect(il?.outOfStatePtetAddbackCents).toBeUndefined();
    expect(il?.inStatePtetAddbackCents).toBe(100_000);
    expect(Math.abs((il?.apportionmentRatio ?? -1) - (14_734_971 + 100_000) / (30_000_000 + 100_000))).toBeLessThanOrEqual(0.0005);
  });
});

describe("CT in-state PTET omits individual add-back while MA preserves entity-level gross-up from federal K-1", () => {
  it("preserves CT taxable income and applies the exact 87.5% refundable owner credit", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5_000_000, max: 130_000_000 }),
        fc.integer({ min: 50_000, max: 5_000_000 }),
        (wagesCents, entityPtetPaidCents) => {
          const ownerCreditCents = Math.round((entityPtetPaidCents * 875) / 1000);
          const baseDraft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "CT",
            w2s: [{ id: "w1", owner: "primary", employer: "Home Corp", state: "CT", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            k1s: [{ entityName: "Local LP", entityType: "P", nonpassiveIncomeCents: 0 }],
            ptetNotElectedConfirmed: true,
          };
          const withoutPtet = calculateReturn(baseDraft);
          const withPtet = calculateReturn({
            ...baseDraft,
            ptetNotElectedConfirmed: false,
            k1s: [
              {
                entityName: "Local LP",
                entityType: "P",
                nonpassiveIncomeCents: 0,
                ptetElections: [{ state: "CT", entityPtetPaidCents, ownerCreditCents }],
              },
            ],
          });
          expect(withPtet.state.inStatePtetAddbackCents).toBeUndefined();
          expect(withPtet.state.ptetAddbackCents).toBeUndefined();
          expect(withPtet.state.taxableIncomeCents).toBe(withoutPtet.state.taxableIncomeCents);
          expect((withPtet.state.ptetCreditAppliedCents ?? 0) + (withPtet.state.ptetCreditRefundableCents ?? 0)).toBe(ownerCreditCents);
          const balanceWithout = withoutPtet.state.refundCents - withoutPtet.state.amountOwedCents;
          const balanceWith = withPtet.state.refundCents - withPtet.state.amountOwedCents;
          expect(balanceWith - balanceWithout).toBe(ownerCreditCents);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("grosses up MA federal K-1 net income by Chapter 63D excise and applies the 90% refundable owner credit", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5_000_000, max: 50_000_000 }),
        fc.integer({ min: 50_000, max: 3_000_000 }),
        (wagesCents, entityPtetPaidCents) => {
          const ownerCreditCents = Math.round((entityPtetPaidCents * 900) / 1000);
          const baseDraft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "MA",
            w2s: [{ id: "w1", owner: "primary", employer: "Bay Corp", state: "MA", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            k1s: [{ entityName: "Beacon LP", entityType: "P", nonpassiveIncomeCents: 0 }],
            ptetNotElectedConfirmed: true,
          };
          const withoutPtet = calculateReturn(baseDraft);
          const withPtet = calculateReturn({
            ...baseDraft,
            ptetNotElectedConfirmed: false,
            k1s: [
              {
                entityName: "Beacon LP",
                entityType: "P",
                nonpassiveIncomeCents: 0,
                ptetElections: [{ state: "MA", entityPtetPaidCents, ownerCreditCents }],
              },
            ],
          });
          expect(withPtet.state.inStatePtetAddbackCents).toBe(entityPtetPaidCents);
          expect(withPtet.state.ptetAddbackCents).toBe(entityPtetPaidCents);
          expect(withPtet.state.taxableIncomeCents - withoutPtet.state.taxableIncomeCents).toBe(entityPtetPaidCents);
          expect((withPtet.state.ptetCreditAppliedCents ?? 0) + (withPtet.state.ptetCreditRefundableCents ?? 0)).toBe(ownerCreditCents);
        },
      ),
      { numRuns: 20 },
    );
  });
});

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
