import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES, PTET_RULES, ptetOutOfStateAddbackTreatmentFor } from "../../src/tax/states/index.js";

function nyNycMfjBase(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    roundingMode: "cents",
    state: "NY",
    nyLocalResidency: { nycFullYearResident: true },
    w2s: [
      { id: "w1", owner: "primary", employer: "Metro Corp", state: "NY", box1WagesCents: 50_000_000, box2FedWithheldCents: 10_000_000 },
    ],
    k1s: [{ entityName: "Garden State Partners LP", entityType: "P", nonpassiveIncomeCents: 10_000_000 }],
    partYearStates: [
      { state: "NY", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }] },
      { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
    ],
    ...overrides,
  };
}

describe("Out-of-state PTET add-back rules and resident settlement", () => {
  it("defines outOfStateAddbackTreatment for all 42 calculated states", () => {
    for (const code of CALCULATED_STATES) {
      expect(["when_ostc_creditable", "when_ostc_claimed", "all_out_of_state", "none"]).toContain(
        PTET_RULES[code]?.outOfStateAddbackTreatment,
      );
    }
    for (const code of ["NY", "NJ", "CT", "MD", "VA", "MA", "OR", "CO", "IL", "PA", "VT"] as const) {
      expect(ptetOutOfStateAddbackTreatmentFor(code)).not.toBe("none");
    }
    for (const code of ["HI", "MI", "UT", "NC", "AL", "DC", "DE", "ME", "ND"] as const) {
      expect(ptetOutOfStateAddbackTreatmentFor(code)).toBe("none");
    }
    expect(ptetOutOfStateAddbackTreatmentFor("DC", 2025)).toBe("none");
    expect(ptetOutOfStateAddbackTreatmentFor("DC", 2026)).toBe("when_ostc_claimed");
  });

  it("adds $50,000 NJ PTET to NY and NYC resident AGI, increasing NY tax by $3,425 and NYC tax by $1,938 ($5,363 total) before OSTC", () => {
    const withoutPtet = calculateReturn(nyNycMfjBase({ ptetNotElectedConfirmed: true }));
    const withPtet = calculateReturn(
      nyNycMfjBase({
        k1s: [
          {
            entityName: "Garden State Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 5_000_000, ownerCreditCents: 5_000_000 }],
          },
        ],
      }),
    );

    const nyBase = withoutPtet.stateReturns?.find((row) => row.code === "NY");
    const nyWith = withPtet.stateReturns?.find((row) => row.code === "NY");
    const njWith = withPtet.stateReturns?.find((row) => row.code === "NJ");
    expect(nyBase?.status).toBe("calculated");
    expect(nyWith?.status).toBe("calculated");
    expect(njWith?.status).toBe("calculated");

    const nyAgiBase = nyBase?.lines.find((line) => line.line === "33")?.amountCents ?? 0;
    const nyAgiWith = nyWith?.lines.find((line) => line.line === "33")?.amountCents ?? 0;
    expect(nyAgiWith - nyAgiBase).toBe(5_000_000);

    const nysTaxBase = nyBase?.lines.find((line) => line.line === "46")?.amountCents ?? 0;
    const nysTaxWith = nyWith?.lines.find((line) => line.line === "46")?.amountCents ?? 0;
    expect(nysTaxWith - nysTaxBase).toBe(342_500);

    const nycTaxDelta = (nyWith?.localTaxCents ?? 0) - (nyBase?.localTaxCents ?? 0);
    expect(nycTaxDelta).toBe(193_800);

    const totalBeforeOstcDelta = (nyWith?.apportionedTaxBeforeCreditsCents ?? 0) - (nyBase?.apportionedTaxBeforeCreditsCents ?? 0);
    expect(totalBeforeOstcDelta).toBe(536_300);

    expect(nyWith?.ptetAddbackCents).toBe(5_000_000);
    expect(nyWith?.outOfStatePtetAddbackCents).toBe(5_000_000);
    expect(nyWith?.inStatePtetAddbackCents).toBeUndefined();
    expect(nyWith?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(5_000_000);
    expect(nyWith?.lines.find((line) => line.line === "PTET-ADD")).toBeUndefined();

    expect(njWith?.ptetAddbackCents).toBe(5_000_000);
    expect(njWith?.inStatePtetAddbackCents).toBe(5_000_000);
    expect(njWith?.outOfStatePtetAddbackCents).toBeUndefined();
  });

  it("adds back out-of-state K-1 PTET on single-state returns for all_out_of_state states and omits it for when_ostc_creditable states", () => {
    for (const residentState of ["CA", "MA", "NJ", "PA"] as const) {
      const otherPtetState = residentState === "NJ" ? "NY" : "NJ";
      const base: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: residentState,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Home Corp",
            state: residentState,
            box1WagesCents: 15_000_000,
            box2FedWithheldCents: 2_500_000,
          },
        ],
        k1s: [{ entityName: "OutOfState LP", entityType: "P", nonpassiveIncomeCents: 5_000_000 }],
        ptetNotElectedConfirmed: true,
      };
      const withoutPtet = calculateReturn(base);
      const withPtet = calculateReturn({
        ...base,
        ptetNotElectedConfirmed: false,
        k1s: [
          {
            entityName: "OutOfState LP",
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: otherPtetState, entityPtetPaidCents: 2_000_000, ownerCreditCents: 2_000_000 }],
          },
        ],
      });

      expect(withPtet.state.taxableIncomeCents - withoutPtet.state.taxableIncomeCents, `${residentState} taxable income`).toBe(2_000_000);
      expect(withPtet.state.ptetAddbackCents, `${residentState} ptetAddbackCents`).toBe(2_000_000);
      expect(withPtet.state.outOfStatePtetAddbackCents, `${residentState} outOfStatePtetAddbackCents`).toBe(2_000_000);
      expect(withPtet.state.inStatePtetAddbackCents, `${residentState} inStatePtetAddbackCents`).toBeUndefined();
      expect(withPtet.state.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents, `${residentState} PTET-OOS-ADD`).toBe(
        2_000_000,
      );
    }

    for (const residentState of ["NY", "CT", "MD", "VA", "VT"] as const) {
      const base: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: residentState,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Home Corp",
            state: residentState,
            box1WagesCents: 15_000_000,
            box2FedWithheldCents: 2_500_000,
          },
        ],
        k1s: [{ entityName: "OutOfState LP", entityType: "P", nonpassiveIncomeCents: 5_000_000 }],
        ptetNotElectedConfirmed: true,
      };
      const withoutPtet = calculateReturn(base);
      const withPtet = calculateReturn({
        ...base,
        ptetNotElectedConfirmed: false,
        k1s: [
          {
            entityName: "OutOfState LP",
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 2_000_000, ownerCreditCents: 2_000_000 }],
          },
        ],
      });

      expect(withPtet.state.taxableIncomeCents, `${residentState} taxable income unchanged`).toBe(withoutPtet.state.taxableIncomeCents);
      expect(withPtet.state.totalTaxCents, `${residentState} tax unchanged`).toBe(withoutPtet.state.totalTaxCents);
      expect(withPtet.state.ptetAddbackCents, `${residentState} ptetAddbackCents`).toBeUndefined();
      expect(withPtet.state.outOfStatePtetAddbackCents, `${residentState} outOfStatePtetAddbackCents`).toBeUndefined();
      expect(
        withPtet.state.lines.find((line) => line.line === "PTET-OOS-ADD"),
        `${residentState} PTET-OOS-ADD`,
      ).toBeUndefined();
    }
  });

  it("uses federalDeductionAddbackCents when provided and separates in-state from out-of-state lines without double counting", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NY",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NY", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_500_000 }],
      k1s: [
        {
          entityName: "Dual State LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [
            { state: "NY", entityPtetPaidCents: 1_000_000, ownerCreditCents: 1_000_000 },
            { state: "NJ", entityPtetPaidCents: 2_000_000, ownerCreditCents: 2_000_000, federalDeductionAddbackCents: 1_800_000 },
          ],
        },
      ],
      partYearStates: [
        { state: "NY", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }] },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const ny = result.stateReturns?.find((row) => row.code === "NY");
    expect(ny?.inStatePtetAddbackCents).toBe(1_000_000);
    expect(ny?.outOfStatePtetAddbackCents).toBe(1_800_000);
    expect(ny?.ptetAddbackCents).toBe(2_800_000);
    expect(ny?.lines.find((line) => line.line === "PTET-ADD")?.amountCents).toBe(1_000_000);
    expect(ny?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(1_800_000);
  });

  it("never includes out-of-state PTET in nonresident sourced income for NY, NJ, or CA", () => {
    for (const nrState of ["NY", "NJ", "CA"] as const) {
      const unrelatedPtetState = "CT" as const;
      const makeDraft = (includeUnrelatedPtet: boolean): TaxReturnInputDraft => ({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "VA",
        w2s: [{ id: "w1", owner: "primary", employer: "Home", state: "VA", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [
          {
            entityName: "MultiState LP",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ...(includeUnrelatedPtet
              ? {
                  ptetElections: [
                    { state: nrState, entityPtetPaidCents: 500_000, ownerCreditCents: 500_000 },
                    { state: unrelatedPtetState, entityPtetPaidCents: 2_500_000, ownerCreditCents: 2_500_000 },
                  ],
                }
              : { ptetElections: [{ state: nrState, entityPtetPaidCents: 500_000, ownerCreditCents: 500_000 }] }),
          },
        ],
        partYearStates: [
          { state: "VA", residency: "full_year", otherStateCredits: [{ otherState: nrState, doubleTaxedIncomeCents: 10_000_000 }] },
          { state: nrState, residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      });

      const baseline = calculateReturn(makeDraft(false)).stateReturns?.find((row) => row.code === nrState);
      const withUnrelated = calculateReturn(makeDraft(true)).stateReturns?.find((row) => row.code === nrState);
      expect(withUnrelated?.taxableIncomeCents, `${nrState} NR taxableIncomeCents`).toBe(baseline?.taxableIncomeCents);
      expect(withUnrelated?.apportionedTaxBeforeCreditsCents, `${nrState} NR tax`).toBe(baseline?.apportionedTaxBeforeCreditsCents);
      expect(withUnrelated?.ptetAddbackCents, `${nrState} NR ptetAddbackCents`).toBe(500_000);
      expect(withUnrelated?.inStatePtetAddbackCents, `${nrState} NR inStatePtetAddbackCents`).toBe(500_000);
      expect(withUnrelated?.outOfStatePtetAddbackCents, `${nrState} NR outOfStatePtetAddbackCents`).toBeUndefined();
    }
  });

  it("keeps part-year NY sourced income scoped strictly to in-state PTET and gates out-of-state PTET on claimed OSTC", () => {
    const noOstc = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NY",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
      k1s: [
        {
          entityName: "PartYear LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [
            { state: "NY", entityPtetPaidCents: 600_000, ownerCreditCents: 600_000 },
            { state: "NJ", entityPtetPaidCents: 2_000_000, ownerCreditCents: 2_000_000 },
          ],
        },
      ],
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 10_000_000 },
        { state: "FL", residency: "part_year", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const nyNoOstc = noOstc.stateReturns?.find((row) => row.code === "NY");
    expect(nyNoOstc?.lines.find((line) => line.line === "31 NY")?.amountCents).toBe(10_600_000);
    expect(nyNoOstc?.lines.find((line) => line.line === "31")?.amountCents).toBe(20_600_000);
    expect(nyNoOstc?.inStatePtetAddbackCents).toBe(600_000);
    expect(nyNoOstc?.outOfStatePtetAddbackCents).toBeUndefined();
    expect(nyNoOstc?.ptetAddbackCents).toBe(600_000);

    const withOstc = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NY",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
      k1s: [
        {
          entityName: "PartYear LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [
            { state: "NY", entityPtetPaidCents: 600_000, ownerCreditCents: 600_000 },
            { state: "NJ", entityPtetPaidCents: 2_000_000, ownerCreditCents: 2_000_000 },
          ],
        },
      ],
      partYearStates: [
        {
          state: "NY",
          residency: "part_year",
          stateSourceIncomeCents: 10_000_000,
          otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }],
        },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const nyWithOstc = withOstc.stateReturns?.find((row) => row.code === "NY");
    expect(nyWithOstc?.lines.find((line) => line.line === "31 NY")?.amountCents).toBe(10_600_000);
    expect(nyWithOstc?.lines.find((line) => line.line === "31")?.amountCents).toBe(22_600_000);
    expect(nyWithOstc?.inStatePtetAddbackCents).toBe(600_000);
    expect(nyWithOstc?.outOfStatePtetAddbackCents).toBe(2_000_000);
    expect(nyWithOstc?.ptetAddbackCents).toBe(2_600_000);
  });

  it("omits in-state add-back for CT, preserves MA Chapter 63D add-back with override, and gates single-state NY out-of-state PTET", () => {
    const singleDraft = (state: "CT" | "MA" | "NY", overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state,
      w2s: [{ id: "w1", owner: "primary", employer: "Home Corp", state, box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
      k1s: [{ entityName: "Local LP", entityType: "P", nonpassiveIncomeCents: 0 }],
      ...overrides,
    });

    const ct = calculateReturn(
      singleDraft("CT", {
        k1s: [
          {
            entityName: "Hartford Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "CT", entityPtetPaidCents: 1_000_000, ownerCreditCents: 875_000 }],
          },
        ],
      }),
    );
    expect(ct.state.inStatePtetAddbackCents).toBeUndefined();
    expect(ct.state.ptetAddbackCents).toBeUndefined();
    expect(ct.state.taxableIncomeCents).toBe(10_000_000);
    expect((ct.state.ptetCreditAppliedCents ?? 0) + (ct.state.ptetCreditRefundableCents ?? 0)).toBe(875_000);

    const ctWithOstc = calculateReturn(
      singleDraft("CT", {
        k1s: [
          {
            entityName: "TriState LP",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [
              { state: "CT", entityPtetPaidCents: 500_000, ownerCreditCents: 437_500 },
              { state: "NJ", entityPtetPaidCents: 600_000, ownerCreditCents: 600_000 },
            ],
          },
        ],
        partYearStates: [
          { state: "CT", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }] },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const ctMulti = ctWithOstc.stateReturns?.find((row) => row.code === "CT");
    expect(ctMulti?.inStatePtetAddbackCents).toBeUndefined();
    expect(ctMulti?.outOfStatePtetAddbackCents).toBe(600_000);
    expect(ctMulti?.ptetAddbackCents).toBe(600_000);
    expect(ctMulti?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(600_000);
    expect(ctMulti?.lines.find((line) => line.line === "PTET-ADD")).toBeUndefined();
    expect((ctMulti?.ptetCreditAppliedCents ?? 0) + (ctMulti?.ptetCreditRefundableCents ?? 0)).toBe(437_500);

    const maBase = calculateReturn(singleDraft("MA", { ptetNotElectedConfirmed: true }));
    const maWithPtet = calculateReturn(
      singleDraft("MA", {
        k1s: [
          {
            entityName: "Beacon Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "MA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 900_000 }],
          },
        ],
      }),
    );
    expect(maWithPtet.state.inStatePtetAddbackCents).toBe(1_000_000);
    expect(maWithPtet.state.ptetAddbackCents).toBe(1_000_000);
    expect(maWithPtet.state.taxableIncomeCents - maBase.state.taxableIncomeCents).toBe(1_000_000);
    expect((maWithPtet.state.ptetCreditAppliedCents ?? 0) + (maWithPtet.state.ptetCreditRefundableCents ?? 0)).toBe(900_000);

    const maZeroOverride = calculateReturn(
      singleDraft("MA", {
        k1s: [
          {
            entityName: "Beacon Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "MA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 900_000, federalDeductionAddbackCents: 0 }],
          },
        ],
      }),
    );
    expect(maZeroOverride.state.inStatePtetAddbackCents).toBeUndefined();
    expect(maZeroOverride.state.taxableIncomeCents).toBe(maBase.state.taxableIncomeCents);

    const nyBase = calculateReturn(singleDraft("NY", { ptetNotElectedConfirmed: true }));
    const nyWithNjPtet = calculateReturn(
      singleDraft("NY", {
        k1s: [
          {
            entityName: "Garden LP",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 1_000_000, ownerCreditCents: 1_000_000 }],
          },
        ],
      }),
    );
    expect(nyWithNjPtet.state.outOfStatePtetAddbackCents).toBeUndefined();
    expect(nyWithNjPtet.state.ptetAddbackCents).toBeUndefined();
    expect(nyWithNjPtet.state.taxableIncomeCents).toBe(nyBase.state.taxableIncomeCents);
    expect(nyWithNjPtet.state.totalTaxCents).toBe(nyBase.state.totalTaxCents);
  });

  it("handles explicit PTET OSTC opt-out, reverse-credit pairs, unclaimed explicit PTET, and Pass 2 OSTC cap recalculation", () => {
    const optedOut = calculateReturn(
      nyNycMfjBase({
        k1s: [
          {
            entityName: "Garden State Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 2_000_000, ownerCreditCents: 2_000_000 }],
          },
        ],
        partYearStates: [
          {
            state: "NY",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "NJ", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 400_000, entityLevelPtetPaidCents: 0 },
            ],
          },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const nyOptedOut = optedOut.stateReturns?.find((row) => row.code === "NY");
    expect(nyOptedOut?.otherStateTaxCreditCents).toBe(400_000);
    expect(nyOptedOut?.outOfStatePtetAddbackCents).toBeUndefined();
    expect(nyOptedOut?.ptetAddbackCents).toBeUndefined();

    const reverseCredit = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OR",
      w2s: [{ id: "w1", owner: "primary", employer: "Cascadia", state: "OR", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Pacific LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [{ state: "CA", entityPtetPaidCents: 930_000, ownerCreditCents: 930_000 }],
        },
      ],
      partYearStates: [
        { state: "OR", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const orRes = reverseCredit.stateReturns?.find((row) => row.code === "OR");
    const caNr = reverseCredit.stateReturns?.find((row) => row.code === "CA");
    expect(caNr?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
    expect(orRes?.otherStateTaxCreditCents).toBe(0);
    expect(orRes?.outOfStatePtetAddbackCents).toBeUndefined();

    const zeroOverlap = calculateReturn(
      nyNycMfjBase({
        k1s: [{ entityName: "Garden State Partners LP", entityType: "P", nonpassiveIncomeCents: 10_000_000 }],
        ptetNotElectedConfirmed: true,
        partYearStates: [
          {
            state: "NY",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "NJ", doubleTaxedIncomeCents: 0, actualOtherStateTaxPaidCents: 0, entityLevelPtetPaidCents: 350_000 },
            ],
          },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const nyZeroOverlap = zeroOverlap.stateReturns?.find((row) => row.code === "NY");
    expect(nyZeroOverlap?.otherStateTaxCreditCents).toBe(0);
    expect(nyZeroOverlap?.outOfStatePtetAddbackCents).toBeUndefined();

    const vaBase = (wagesCents: number, ptetCents: number, actualTaxCents: number): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "VA",
      w2s: [{ id: "w1", owner: "primary", employer: "Commonwealth", state: "VA", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "HighTax LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ...(ptetCents > 0 ? { ptetElections: [{ state: "NY" as const, entityPtetPaidCents: ptetCents, ownerCreditCents: 0 }] } : {}),
        },
      ],
      ptetNotElectedConfirmed: ptetCents === 0,
      partYearStates: [
        {
          state: "VA",
          residency: "full_year",
          otherStateCredits: [
            {
              otherState: "NY",
              doubleTaxedIncomeCents: 10_000_000,
              actualOtherStateTaxPaidCents: actualTaxCents,
              ...(ptetCents > 0 ? { entityLevelPtetPaidCents: ptetCents } : {}),
            },
          ],
        },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const vaPass1Ref = calculateReturn(vaBase(2_000_000, 0, 2_000_000)).stateReturns?.find((row) => row.code === "VA");
    const vaPass2Ref = calculateReturn(vaBase(4_000_000, 0, 2_000_000)).stateReturns?.find((row) => row.code === "VA");
    const vaCapped = calculateReturn(vaBase(2_000_000, 2_000_000, 0)).stateReturns?.find((row) => row.code === "VA");
    expect(vaCapped?.outOfStatePtetAddbackCents).toBe(2_000_000);
    expect(vaCapped?.taxableIncomeCents).toBe(vaPass2Ref?.taxableIncomeCents);
    expect(vaCapped?.otherStateTaxCreditCents).toBe(vaPass2Ref?.otherStateTaxCreditCents);
    expect(vaCapped?.otherStateTaxCreditCents).not.toBe(vaPass1Ref?.otherStateTaxCreditCents);
  });

  it("deduplicates K-1 ptetElections against otherStateCredits.entityLevelPtetPaidCents and warns when only otherStateCredits supplies it", () => {
    const bothProvided = calculateReturn(
      nyNycMfjBase({
        k1s: [
          {
            entityName: "Garden State Partners LP",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 5_000_000, ownerCreditCents: 5_000_000 }],
          },
        ],
        partYearStates: [
          {
            state: "NY",
            residency: "full_year",
            otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000, entityLevelPtetPaidCents: 5_000_000 }],
          },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const nyBoth = bothProvided.stateReturns?.find((row) => row.code === "NY");
    expect(nyBoth?.ptetAddbackCents).toBe(5_000_000);
    expect(nyBoth?.outOfStatePtetAddbackCents).toBe(5_000_000);
    expect(nyBoth?.warnings.some((w) => w.code === "STATE_OSTC_PTET_ADDBACK_REVIEW")).toBe(false);

    const ostcOnly = calculateReturn(
      nyNycMfjBase({
        k1s: [{ entityName: "Garden State Partners LP", entityType: "P", nonpassiveIncomeCents: 10_000_000 }],
        ptetNotElectedConfirmed: true,
        partYearStates: [
          {
            state: "NY",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "NJ", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 0, entityLevelPtetPaidCents: 350_000 },
            ],
          },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const nyOstcOnly = ostcOnly.stateReturns?.find((row) => row.code === "NY");
    expect(nyOstcOnly?.ptetAddbackCents).toBe(350_000);
    expect(nyOstcOnly?.outOfStatePtetAddbackCents).toBe(350_000);
    expect(nyOstcOnly?.warnings.some((w) => w.code === "STATE_OSTC_PTET_ADDBACK_REVIEW")).toBe(true);
    expect(ostcOnly.invariants).toEqual([]);
    expect(warningReadinessPolicy("STATE_OSTC_PTET_ADDBACK_REVIEW")?.disposition).toBe("advisory");
  });
});
