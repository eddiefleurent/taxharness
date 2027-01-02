import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateReceipt } from "../../src/tax/state-receipt.js";
import { outOfStatePtetAddbackForStateCents } from "../../src/tax/states/index.js";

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

describe("Exclusion-method PTET preserves pre-exclusion ratio for resident OSTC", () => {
  const exclusionStates = ["AR", "GA", "LA", "NC", "NM", "OK", "SC", "WI"] as const;
  const disallowedResidents = ["AR", "DC", "DE", "HI", "ME", "MI", "ND", "UT"] as const;

  function exclusionPtetDraft(params: {
    resState: (typeof disallowedResidents)[number] | "NY" | "VA" | "CA" | "MD" | "CO" | "MA";
    nrState: (typeof exclusionStates)[number];
    taxYear: 2025 | 2026;
    resWagesCents: number;
    nrWagesCents?: number;
    k1Cents: number;
    entityPtetPaidCents: number;
    explicitDoubleTaxedCents?: number;
  }): TaxReturnInputDraft {
    const { resState, nrState, taxYear, resWagesCents, nrWagesCents = 0, k1Cents, entityPtetPaidCents, explicitDoubleTaxedCents } = params;
    return {
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      state: resState,
      w2s: [
        { id: "w1", owner: "primary", employer: "Home", state: resState, box1WagesCents: resWagesCents, box2FedWithheldCents: 0 },
        ...(nrWagesCents > 0
          ? [
              {
                id: "w2",
                owner: "primary" as const,
                employer: "Away",
                state: nrState,
                box1WagesCents: nrWagesCents,
                box2FedWithheldCents: 0,
              },
            ]
          : []),
      ],
      k1s: [
        {
          entityName: "Exclusion LP",
          entityType: "P",
          nonpassiveIncomeCents: k1Cents,
          ptetElections: [{ state: nrState, entityPtetPaidCents, ownerCreditCents: 0, excludedPassThroughIncomeCents: k1Cents }],
        },
      ],
      partYearStates: [
        {
          state: resState,
          residency: "full_year",
          ...(explicitDoubleTaxedCents !== undefined
            ? { otherStateCredits: [{ otherState: nrState, doubleTaxedIncomeCents: explicitDoubleTaxedCents }] }
            : {}),
        },
        { state: nrState, residency: "nonresident", stateSourceIncomeCents: nrWagesCents + k1Cents },
      ],
    };
  }

  it("matches explicit doubleTaxedIncomeCents across all 8 exclusion-method states and TY2025-TY2026 while keeping NR tax at $0", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("NY" as const, "VA" as const, "CA" as const, "MD" as const),
        fc.constantFrom(...exclusionStates),
        fc.constantFrom(2025 as const, 2026 as const),
        fc.integer({ min: 8_000_000, max: 20_000_000 }),
        fc.integer({ min: 5_000_000, max: 15_000_000 }),
        fc.integer({ min: 150_000, max: 900_000 }),
        (resState, nrState, taxYear, resWagesCents, k1Cents, entityPtetPaidCents) => {
          const def = calculateReturn(exclusionPtetDraft({ resState, nrState, taxYear, resWagesCents, k1Cents, entityPtetPaidCents }));
          const exp = calculateReturn(
            exclusionPtetDraft({
              resState,
              nrState,
              taxYear,
              resWagesCents,
              k1Cents,
              entityPtetPaidCents,
              explicitDoubleTaxedCents: k1Cents,
            }),
          );
          const defRes = def.stateReturns?.find((r) => r.code === resState);
          const expRes = exp.stateReturns?.find((r) => r.code === resState);
          const defNr = def.stateReturns?.find((r) => r.code === nrState);
          expect(defRes?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
          expect(defRes?.otherStateTaxCreditCents).toBe(expRes?.otherStateTaxCreditCents);
          expect(defRes?.totalTaxCents).toBe(expRes?.totalTaxCents);
          expect(defNr?.apportionmentRatio).toBe(0);
          expect(defNr?.totalTaxCents).toBe(0);
          expect(defRes?.outOfStatePtetAddbackCents).toBe(entityPtetPaidCents);
        },
      ),
      { numRuns: 32 },
    );
  });

  it("credits CO and MA residents on exclusion-method PTET and handles mixed wage plus excluded PTET income", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("CO" as const, "MA" as const, "NY" as const, "VA" as const),
        fc.constantFrom(...exclusionStates),
        fc.constantFrom(2025 as const, 2026 as const),
        fc.integer({ min: 4_000_000, max: 10_000_000 }),
        fc.integer({ min: 5_000_000, max: 12_000_000 }),
        fc.integer({ min: 150_000, max: 350_000 }),
        (resState, nrState, taxYear, nrWagesCents, k1Cents, entityPtetPaidCents) => {
          const base = { resState, nrState, taxYear, resWagesCents: 10_000_000, nrWagesCents, k1Cents };
          const withPtet = calculateReturn(exclusionPtetDraft({ ...base, entityPtetPaidCents }));
          const zeroPtet = calculateReturn(exclusionPtetDraft({ ...base, entityPtetPaidCents: 0 }));
          const resWith = withPtet.stateReturns?.find((r) => r.code === resState);
          const resZero = zeroPtet.stateReturns?.find((r) => r.code === resState);
          const nrWith = withPtet.stateReturns?.find((r) => r.code === nrState);
          const nrZero = zeroPtet.stateReturns?.find((r) => r.code === nrState);
          expect(nrWith?.apportionmentRatio).toBe(nrZero?.apportionmentRatio);
          expect(nrWith?.totalTaxCents).toBe(nrZero?.totalTaxCents);
          expect(resWith?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(resZero?.otherStateTaxCreditCents ?? 0);
          expect(resWith?.otherStateTaxCreditCents ?? 0).toBeLessThanOrEqual((nrWith?.totalTaxCents ?? 0) + entityPtetPaidCents);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("keeps disallowed resident states on post-exclusion ratios without inflating mixed-income credit caps", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...disallowedResidents),
        fc.constantFrom("GA" as const, "NC" as const, "WI" as const, "LA" as const),
        fc.constantFrom(2025 as const, 2026 as const),
        fc.integer({ min: 3_000_000, max: 8_000_000 }),
        fc.integer({ min: 5_000_000, max: 10_000_000 }),
        (resState, nrState, taxYear, nrWagesCents, k1Cents) => {
          const base = { resState, nrState, taxYear, resWagesCents: 10_000_000, k1Cents };
          const ptetOnly = calculateReturn(exclusionPtetDraft({ ...base, entityPtetPaidCents: 400_000 }));
          const ptetOnlyRes = ptetOnly.stateReturns?.find((r) => r.code === resState);
          expect(ptetOnlyRes?.otherStateTaxCreditCents).toBe(0);
          expect(ptetOnlyRes?.warnings.some((w) => w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(true);

          const mixedWithPtet = calculateReturn(exclusionPtetDraft({ ...base, nrWagesCents, entityPtetPaidCents: 400_000 }));
          const mixedZeroPtet = calculateReturn(exclusionPtetDraft({ ...base, nrWagesCents, entityPtetPaidCents: 0 }));
          expect(mixedWithPtet.stateReturns?.find((r) => r.code === resState)?.otherStateTaxCreditCents).toBe(
            mixedZeroPtet.stateReturns?.find((r) => r.code === resState)?.otherStateTaxCreditCents,
          );
        },
      ),
      { numRuns: 24 },
    );
  });
});

describe("TY2026+ DC out-of-state PTET add-back for OSTC claimants (D.C. Code § 47-1803.02(a)(1))", () => {
  function dcResidentMdDraft(taxYear: 2025 | 2026, dcWagesCents: number, mdPtetCents: number, njPtetCents = 0): TaxReturnInputDraft {
    const elections = [
      ...(mdPtetCents > 0 ? [{ state: "MD" as const, entityPtetPaidCents: mdPtetCents, ownerCreditCents: 0 }] : []),
      ...(njPtetCents > 0 ? [{ state: "NJ" as const, entityPtetPaidCents: njPtetCents, ownerCreditCents: 0 }] : []),
    ];
    return {
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: dcWagesCents, box2FedWithheldCents: 0 }],
      k1s: [{ entityName: "Chesapeake LP", entityType: "P", nonpassiveIncomeCents: 10_000_000, ptetElections: elections }],
      partYearStates: [
        { state: "DC", residency: "full_year", otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 10_000_000 }] },
        { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
  }

  it("adds back MD PTET in TY2026 at exact DC bracket rates, excludes non-OSTC states, and leaves TY2025 unchanged", () => {
    fc.assert(
      fc.property(
        fc.constantFrom({ dcWagesCents: 25_000_000, rateBps: 925 }, { dcWagesCents: 110_000_000, rateBps: 1075 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 100_000, max: 1_500_000 }),
        ({ dcWagesCents, rateBps }, mdPtetCents, njPtetCents) => {
          const base2026 = calculateReturn(dcResidentMdDraft(2026, dcWagesCents, 0)).stateReturns?.find((r) => r.code === "DC");
          const draft2026 = dcResidentMdDraft(2026, dcWagesCents, mdPtetCents, njPtetCents);
          const with2026 = calculateReturn(draft2026).stateReturns?.find((r) => r.code === "DC");
          expect(with2026?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
          expect(with2026?.outOfStatePtetAddbackCents).toBe(mdPtetCents);
          expect(with2026?.ptetAddbackCents).toBe(mdPtetCents);
          expect(with2026?.inStatePtetAddbackCents).toBeUndefined();
          expect((with2026?.taxableIncomeCents ?? 0) - (base2026?.taxableIncomeCents ?? 0)).toBe(mdPtetCents);
          expect((with2026?.apportionedTaxBeforeCreditsCents ?? 0) - (base2026?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(
            Math.round((mdPtetCents * rateBps) / 10_000),
          );
          expect(with2026?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(mdPtetCents);
          expect(with2026?.warnings.some((w) => w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(true);
          const receipt = with2026 ? stateReceipt(with2026, draft2026) : undefined;
          expect(receipt?.notes.some((note) => note.includes("D.C. Code § 47-1803.02(a)(1)"))).toBe(true);

          const base2025 = calculateReturn(dcResidentMdDraft(2025, dcWagesCents, 0)).stateReturns?.find((r) => r.code === "DC");
          const with2025 = calculateReturn(dcResidentMdDraft(2025, dcWagesCents, mdPtetCents, njPtetCents)).stateReturns?.find(
            (r) => r.code === "DC",
          );
          expect(with2025?.outOfStatePtetAddbackCents).toBeUndefined();
          expect(with2025?.taxableIncomeCents).toBe(base2025?.taxableIncomeCents);
          expect(with2025?.apportionedTaxBeforeCreditsCents).toBe(base2025?.apportionedTaxBeforeCreditsCents);
          expect(with2025?.lines.find((line) => line.line === "PTET-OOS-ADD")).toBeUndefined();
        },
      ),
      { numRuns: 20 },
    );
  });
});
