import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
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
  it("keeps out-of-state PTET in the part-year denominator but out of the in-state source numerator", () => {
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
          const worldwideCents = result.federal.agiCents + inStatePtetCents + outOfStatePtetCents;
          const expectedRatio = (sourceCents + inStatePtetCents) / worldwideCents;
          expect(il?.status).toBe("calculated");
          expect(il?.inStatePtetAddbackCents).toBe(inStatePtetCents);
          expect(il?.outOfStatePtetAddbackCents).toBe(outOfStatePtetCents);
          expect(Math.abs((il?.apportionmentRatio ?? -1) - expectedRatio)).toBeLessThanOrEqual(0.0005);
        },
      ),
      { numRuns: 20 },
    );
  });
});
