import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { PTET_RULES } from "../../src/tax/states/ptet-rules.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

const ALL_RULES = Object.values(PTET_RULES);
const ADDBACK_STATES = ALL_RULES.filter((r) => r.hasPtet && r.addbackTreatment === "addback").map((r) => r.state);
const EXCLUSION_STATES = ALL_RULES.filter((r) => r.hasPtet && r.addbackTreatment === "exclusion").map((r) => r.state);

function makeNonresidentPtetDraft(params: {
  nrState: FilingStateCode;
  residency?: "nonresident" | "part_year";
  homeWagesCents: number;
  stateWagesCents?: number;
  k1Cents: number;
  stateSourceIncomeCents?: number;
  apportionmentRatio?: number;
  entityPtetPaidCents: number;
  ownerCreditCents: number;
  excludedPassThroughIncomeCents?: number;
  taxYear?: 2022 | 2023 | 2024 | 2025 | 2026;
}): TaxReturnInputDraft {
  const {
    nrState,
    residency = "nonresident",
    homeWagesCents,
    stateWagesCents = 0,
    k1Cents,
    stateSourceIncomeCents = k1Cents + stateWagesCents,
    apportionmentRatio,
    entityPtetPaidCents,
    ownerCreditCents,
    excludedPassThroughIncomeCents,
    taxYear = 2025,
  } = params;
  const w2s = [
    ...(homeWagesCents > 0
      ? [
          {
            id: "w-home",
            employer: "Texas Corp",
            owner: "primary" as const,
            state: "TX",
            box1WagesCents: homeWagesCents,
            box2FedWithheldCents: 0,
          },
        ]
      : []),
    ...(stateWagesCents > 0
      ? [
          {
            id: "w-state",
            employer: `${nrState} Corp`,
            owner: "primary" as const,
            state: nrState,
            box1WagesCents: stateWagesCents,
            box2FedWithheldCents: 0,
          },
        ]
      : []),
  ];
  return {
    taxYear,
    filingStatus: "single",
    roundingMode: "cents",
    state: "TX",
    partYearStates: [
      { state: nrState, residency, ...(apportionmentRatio !== undefined ? { apportionmentRatio } : { stateSourceIncomeCents }) },
    ],
    w2s,
    k1s: [
      {
        id: "k1",
        entityName: `${nrState} Partners LP`,
        entityType: "P",
        nonpassiveIncomeCents: k1Cents,
        ptetElections: [
          {
            state: nrState,
            entityPtetPaidCents,
            ownerCreditCents,
            ...(excludedPassThroughIncomeCents !== undefined ? { excludedPassThroughIncomeCents } : {}),
          },
        ],
      },
    ],
  };
}

describe("Centralized PTET sourced income alignment in shared apportionment", () => {
  it("keeps Illinois nonresident ratio at 1.0000 and eliminates understatement on a $200,000 IL K-1 with $9,900 IL PTET", () => {
    const k1Cents = 20_000_000;
    const ptetCents = 990_000;
    const fullYear = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IL",
      k1s: [
        {
          id: "k1",
          entityName: "Prairie LP",
          entityType: "P",
          nonpassiveIncomeCents: k1Cents,
          ptetElections: [{ state: "IL", entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }],
        },
      ],
    });
    const nr = calculateReturn(
      makeNonresidentPtetDraft({ nrState: "IL", homeWagesCents: 0, k1Cents, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }),
    );
    const ilNr = nr.stateReturns?.find((r) => r.code === "IL");
    expect(ilNr?.status).toBe("calculated");
    expect(ilNr?.apportionmentRatio).toBe(1);
    const fullYearBeforePtetCredit = fullYear.state.totalTaxCents + (fullYear.state.ptetCreditAppliedCents ?? 0);
    expect(ilNr?.apportionedTaxBeforeCreditsCents).toBe(fullYearBeforePtetCredit);
  });

  it("computes 0.0000 ratio and $0 state tax for Georgia and North Carolina nonresidents when all state-source income is excluded PTET", () => {
    for (const nrState of ["GA", "NC"] as const) {
      const result = calculateReturn(
        makeNonresidentPtetDraft({
          nrState,
          homeWagesCents: 10_000_000,
          k1Cents: 20_000_000,
          entityPtetPaidCents: 1_000_000,
          ownerCreditCents: 0,
          excludedPassThroughIncomeCents: 20_000_000,
        }),
      );
      const st = result.stateReturns?.find((r) => r.code === nrState);
      expect(st?.status, `${nrState} status`).toBe("calculated");
      expect(st?.apportionmentRatio, `${nrState} ratio`).toBe(0);
      expect(st?.apportionedTaxBeforeCreditsCents, `${nrState} tax before credits`).toBe(0);
      expect(st?.totalTaxCents, `${nrState} total tax`).toBe(0);
    }
  });

  it("aligns Iowa worldwideIncomeCents with ptetAddbackCents and outOfStateMuniInterestCents", () => {
    const k1Cents = 20_000_000;
    const wagesCents = 10_000_000;
    const ptetCents = 990_000;
    const muniCents = 1_000_000;

    const mixed = calculateReturn({
      ...makeNonresidentPtetDraft({
        nrState: "IA",
        homeWagesCents: wagesCents,
        k1Cents,
        entityPtetPaidCents: ptetCents,
        ownerCreditCents: ptetCents,
      }),
      form1099Ints: [{ id: "i1", payer: "Muni Fund", owner: "primary", box1InterestCents: 0, box8TaxExemptInterestCents: muniCents }],
    });
    const iaMixed = mixed.stateReturns?.find((r) => r.code === "IA");
    expect(iaMixed?.status).toBe("calculated");
    const expectedRatio = (k1Cents + ptetCents) / (wagesCents + k1Cents + ptetCents + muniCents);
    expect(iaMixed?.apportionmentRatio).toBeCloseTo(expectedRatio, 4);

    const allIa = calculateReturn(
      makeNonresidentPtetDraft({ nrState: "IA", homeWagesCents: 0, k1Cents, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }),
    );
    const iaAll = allIa.stateReturns?.find((r) => r.code === "IA");
    expect(iaAll?.apportionmentRatio).toBe(1);
    expect(iaAll?.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW")).toBe(false);
  });

  it("applies PTET add-back exactly once without double-counting for CA, NJ, and NY nonresident and part-year returns", () => {
    const wagesCents = 15_000_000;
    const k1Cents = 5_000_000;
    const ptetCents = 500_000;
    const expectedRatio = (k1Cents + ptetCents) / (wagesCents + k1Cents + ptetCents);
    const doubleCountedRatio = (k1Cents + 2 * ptetCents) / (wagesCents + k1Cents + ptetCents);

    for (const nrState of ["CA", "NJ", "NY"] as const) {
      for (const residency of ["nonresident", "part_year"] as const) {
        const result = calculateReturn(
          makeNonresidentPtetDraft({
            nrState,
            residency,
            homeWagesCents: wagesCents,
            k1Cents,
            entityPtetPaidCents: ptetCents,
            ownerCreditCents: ptetCents,
          }),
        );
        const st = result.stateReturns?.find((r) => r.code === nrState);
        expect(st?.status, `${nrState} ${residency} status`).toBe("calculated");
        expect(st?.ptetAddbackCents, `${nrState} ${residency} ptetAddbackCents`).toBe(ptetCents);
        expect(st?.apportionmentRatio, `${nrState} ${residency} ratio`).toBeCloseTo(expectedRatio, 3);
        expect(Math.abs((st?.apportionmentRatio ?? 0) - doubleCountedRatio), `${nrState} ${residency} not double-counted`).toBeGreaterThan(
          0.01,
        );
      }
    }
  });

  it("aligns numerator and denominator across all 26 PTET add-back states for nonresident and part-year returns", () => {
    expect(ADDBACK_STATES).toHaveLength(26);
    const k1Cents = 20_000_000;
    const wagesCents = 10_000_000;
    const ptetCents = 1_000_000;
    const expectedMixedRatio = (k1Cents + ptetCents) / (wagesCents + k1Cents + ptetCents);
    const kentuckyLine34Ratio = (k1Cents + ptetCents) / (wagesCents + k1Cents);

    for (const code of ADDBACK_STATES) {
      for (const residency of ["nonresident", "part_year"] as const) {
        const fullSource = calculateReturn(
          makeNonresidentPtetDraft({
            nrState: code,
            residency,
            homeWagesCents: 0,
            k1Cents,
            entityPtetPaidCents: ptetCents,
            ownerCreditCents: ptetCents,
          }),
        );
        const fullState = fullSource.stateReturns?.find((r) => r.code === code);
        expect(fullState?.status, `${code} ${residency} full-source status`).toBe("calculated");
        expect(fullState?.apportionmentRatio, `${code} ${residency} 100% K-1 ratio`).toBe(1);
        expect(
          fullState?.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW"),
          `${code} ${residency} no spurious out-of-state loss warning`,
        ).toBe(false);
      }

      const mixed = calculateReturn(
        makeNonresidentPtetDraft({
          nrState: code,
          homeWagesCents: wagesCents,
          k1Cents,
          entityPtetPaidCents: ptetCents,
          ownerCreditCents: ptetCents,
        }),
      );
      const mixedState = mixed.stateReturns?.find((r) => r.code === code);
      expect(mixedState?.status, `${code} mixed status`).toBe("calculated");
      const expectedRatio = code === "KY" ? kentuckyLine34Ratio : expectedMixedRatio;
      expect(Math.abs((mixedState?.apportionmentRatio ?? 0) - expectedRatio), `${code} mixed parity`).toBeLessThanOrEqual(0.0055);
    }
  });

  it("aligns numerator and denominator across all 8 PTET exclusion states for nonresident and part-year returns", () => {
    expect(EXCLUSION_STATES).toHaveLength(8);
    const homeWagesCents = 10_000_000;
    const stateWagesCents = 5_000_000;
    const k1Cents = 20_000_000;
    const expectedMixedRatio = stateWagesCents / (homeWagesCents + stateWagesCents);

    for (const code of EXCLUSION_STATES) {
      for (const residency of ["nonresident", "part_year"] as const) {
        const excludedOnly = calculateReturn(
          makeNonresidentPtetDraft({
            nrState: code,
            residency,
            homeWagesCents,
            k1Cents,
            entityPtetPaidCents: 1_000_000,
            ownerCreditCents: 0,
            excludedPassThroughIncomeCents: k1Cents,
          }),
        );
        const st = excludedOnly.stateReturns?.find((r) => r.code === code);
        expect(st?.status, `${code} ${residency} status`).toBe("calculated");
        expect(st?.apportionmentRatio, `${code} ${residency} ratio`).toBe(0);
        expect(st?.apportionedTaxBeforeCreditsCents, `${code} ${residency} tax before credits`).toBe(0);
        expect(st?.totalTaxCents, `${code} ${residency} total tax`).toBe(0);
      }

      const mixed = calculateReturn(
        makeNonresidentPtetDraft({
          nrState: code,
          homeWagesCents,
          stateWagesCents,
          k1Cents,
          entityPtetPaidCents: 1_000_000,
          ownerCreditCents: 0,
          excludedPassThroughIncomeCents: k1Cents,
        }),
      );
      const mixedState = mixed.stateReturns?.find((r) => r.code === code);
      expect(mixedState?.status, `${code} mixed status`).toBe("calculated");
      expect(Math.abs((mixedState?.apportionmentRatio ?? 0) - expectedMixedRatio), `${code} mixed parity`).toBeLessThanOrEqual(0.0055);
    }
  });

  it("preserves explicit apportionmentRatio, clamps negative adjusted sourced income to 0, and skips inactive/none PTET states", () => {
    const explicit = calculateReturn(
      makeNonresidentPtetDraft({
        nrState: "IL",
        homeWagesCents: 10_000_000,
        k1Cents: 20_000_000,
        apportionmentRatio: 0.425,
        entityPtetPaidCents: 990_000,
        ownerCreditCents: 990_000,
      }),
    );
    expect(explicit.stateReturns?.find((r) => r.code === "IL")?.apportionmentRatio).toBe(0.425);

    const negativeAdjusted = calculateReturn(
      makeNonresidentPtetDraft({
        nrState: "GA",
        homeWagesCents: 10_000_000,
        k1Cents: 20_000_000,
        stateSourceIncomeCents: 15_000_000,
        entityPtetPaidCents: 1_000_000,
        ownerCreditCents: 0,
        excludedPassThroughIncomeCents: 20_000_000,
      }),
    );
    const gaNeg = negativeAdjusted.stateReturns?.find((r) => r.code === "GA");
    expect(gaNeg?.apportionmentRatio).toBe(0);
    expect(gaNeg?.totalTaxCents).toBe(0);

    const hiInactive = calculateReturn(
      makeNonresidentPtetDraft({
        nrState: "HI",
        taxYear: 2022,
        homeWagesCents: 10_000_000,
        k1Cents: 10_000_000,
        entityPtetPaidCents: 1_000_000,
        ownerCreditCents: 1_000_000,
      }),
    );
    expect(hiInactive.stateReturns?.find((r) => r.code === "HI")?.apportionmentRatio).toBe(0.5);

    for (const noneState of ["AL", "CT"] as const) {
      const noneResult = calculateReturn(
        makeNonresidentPtetDraft({
          nrState: noneState,
          homeWagesCents: 10_000_000,
          k1Cents: 10_000_000,
          entityPtetPaidCents: 1_000_000,
          ownerCreditCents: 1_000_000,
        }),
      );
      expect(noneResult.stateReturns?.find((r) => r.code === noneState)?.apportionmentRatio, `${noneState} ratio`).toBe(0.5);
    }
  });

  it("does not generate a negative Form 502SU hh adjustment when MD PTET add-back crosses an exemption cliff", () => {
    const k1Cents = 9_671_894;
    const ptetCents = 1_249_752;
    const fullSource = calculateReturn(
      makeNonresidentPtetDraft({ nrState: "MD", homeWagesCents: 0, k1Cents, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }),
    );
    const mdFull = fullSource.stateReturns?.find((r) => r.code === "MD");
    expect(mdFull?.status).toBe("calculated");
    expect(mdFull?.ptetAddbackCents).toBe(ptetCents);
    expect(mdFull?.apportionmentRatio).toBe(1);
    expect(mdFull?.lines.find((l) => l.line === "505NR 3")?.amountCents).toBe(k1Cents + ptetCents);
    expect(mdFull?.lines.find((l) => l.line === "505NR 8")?.amountCents).toBe(k1Cents + ptetCents);

    const nearFull = calculateReturn(
      makeNonresidentPtetDraft({ nrState: "MD", homeWagesCents: 15, k1Cents, entityPtetPaidCents: ptetCents, ownerCreditCents: ptetCents }),
    );
    const mdNearFull = nearFull.stateReturns?.find((r) => r.code === "MD");
    expect(mdNearFull?.status).toBe("calculated");
    expect(mdNearFull?.lines.find((l) => l.line === "505NR 3")?.amountCents).toBe(k1Cents + ptetCents + 15);
    expect(mdNearFull?.apportionmentRatio).toBeCloseTo((k1Cents + ptetCents) / (k1Cents + ptetCents + 15), 5);
  });

  it("keeps wage reciprocity exclusions independent of PTET adjustments", () => {
    const ilWagesCents = 5_000_000;
    const ilK1Cents = 20_000_000;
    const ilPtetCents = 990_000;
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IA",
      partYearStates: [
        { state: "IA", residency: "full_year" },
        { state: "IL", residency: "nonresident", stateSourceIncomeCents: ilWagesCents + ilK1Cents },
      ],
      w2s: [{ id: "w-il", employer: "Chicago Co", owner: "primary", state: "IL", box1WagesCents: ilWagesCents, box2FedWithheldCents: 0 }],
      k1s: [
        {
          id: "k1",
          entityName: "Prairie LP",
          entityType: "P",
          nonpassiveIncomeCents: ilK1Cents,
          ptetElections: [{ state: "IL", entityPtetPaidCents: ilPtetCents, ownerCreditCents: ilPtetCents }],
        },
      ],
    });
    const il = result.stateReturns?.find((r) => r.code === "IL");
    expect(il?.status).toBe("calculated");
    const expectedRatio = (ilK1Cents + ilPtetCents) / (ilWagesCents + ilK1Cents + ilPtetCents);
    expect(il?.apportionmentRatio).toBeCloseTo(expectedRatio, 3);
    expect(il?.lines.find((l) => l.line === "Reciprocity")?.amountCents).toBe(ilWagesCents);
  });

  it("satisfies numerator/denominator parity across arbitrary incomes and PTET add-backs/exclusions", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ADDBACK_STATES),
        fc.integer({ min: 1_000_000, max: 30_000_000 }),
        fc.integer({ min: 0, max: 30_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        (code, k1Cents, homeWagesCents, ptetCents) => {
          const result = calculateReturn(
            makeNonresidentPtetDraft({
              nrState: code,
              homeWagesCents,
              k1Cents,
              entityPtetPaidCents: ptetCents,
              ownerCreditCents: ptetCents,
            }),
          );
          const st = result.stateReturns?.find((r) => r.code === code);
          expect(st?.status).toBe("calculated");
          const columnAOmitsAddback = code === "KY";
          const allIncomeCents = homeWagesCents + k1Cents + (columnAOmitsAddback ? 0 : ptetCents);
          const expected = Math.min(1, (k1Cents + ptetCents) / allIncomeCents);
          expect(Math.abs((st?.apportionmentRatio ?? 0) - expected)).toBeLessThanOrEqual(0.0055);
        },
      ),
      { numRuns: 40 },
    );

    fc.assert(
      fc.property(
        fc.constantFrom(...EXCLUSION_STATES),
        fc.integer({ min: 1_000_000, max: 30_000_000 }),
        fc.integer({ min: 1_000_000, max: 30_000_000 }),
        (code, k1Cents, homeWagesCents) => {
          const result = calculateReturn(
            makeNonresidentPtetDraft({
              nrState: code,
              homeWagesCents,
              k1Cents,
              entityPtetPaidCents: Math.floor(k1Cents / 20),
              ownerCreditCents: 0,
              excludedPassThroughIncomeCents: k1Cents,
            }),
          );
          const st = result.stateReturns?.find((r) => r.code === code);
          expect(st?.status).toBe("calculated");
          expect(st?.apportionmentRatio).toBe(0);
          expect(st?.totalTaxCents).toBe(0);
        },
      ),
      { numRuns: 30 },
    );
  });
});
