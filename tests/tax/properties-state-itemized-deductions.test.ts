import { describe, expect, it } from "vitest";
import { azDeductionDetails } from "../../src/export/states/co-az-md-in-field-maps.js";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const w2For = (state: StateCode, cents: number) => [
  {
    id: "w1",
    owner: "primary" as const,
    employer: "Acme",
    box1WagesCents: cents,
    box2FedWithheldCents: Math.round(cents * 0.25),
    state,
    box16StateWagesCents: cents,
    box17StateWithheldCents: Math.round(cents * 0.08),
  },
];

function stateDraft(state: StateCode, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    state,
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    ...(state === "NY" ? { nyLocalResidency: { nycFullYearResident: false, yonkersFullYearResident: false } } : {}),
    ...overrides,
  };
}

const NEW_BLOCKING_CODES = new Set([
  "AL_OTHER_TAXES_REVIEW",
  "AR_MORTGAGE_ORIGINATION_REVIEW",
  "CA_MORTGAGE_ORIGINATION_REVIEW",
  "HI_MORTGAGE_ORIGINATION_REVIEW",
  "MS_GAMBLING_LOSSES_REVIEW",
  "NY_MORTGAGE_ORIGINATION_REVIEW",
  "WI_SECOND_HOME_BOAT_RV_REVIEW",
]);

describe("State itemized deductions: federal conformity, own rules, and readiness guards", () => {
  it("applies the federal $750,000 post-Dec-2017 mortgage cap across federal-conforming states", () => {
    runProperty({
      name: "federal-conforming states match 3/8 capped mortgage interest on $2M post-2017 debt",
      runs: 33,
      baseSeed: 9201,
      generate: (r) => ({
        state: r.pick(["VA", "MN", "OR", "MD", "DC", "GA", "DE", "AZ", "KY", "KS", "MS"] as const),
        interestUnits: r.int(50, 90),
      }),
      check: (g) => {
        const rawInterestCents = g.interestUnits * d(800);
        const cappedInterestCents = g.interestUnits * d(300);
        const base = { w2s: w2For(g.state, d(180_000)), electItemized: true };
        const withCap = calculateReturn(
          stateDraft(g.state, {
            ...base,
            scheduleA: {
              mortgageInterestCents: rawInterestCents,
              mortgagePostDec2017AverageBalanceCents: d(2_000_000),
              realEstateTaxesCents: d(5_000),
              charitableCashCents: d(4_000),
            },
          }),
        );
        const expectedControl = calculateReturn(
          stateDraft(g.state, {
            ...base,
            scheduleA: { mortgageInterestCents: cappedInterestCents, realEstateTaxesCents: d(5_000), charitableCashCents: d(4_000) },
          }),
        );
        const uncappedControl = calculateReturn(
          stateDraft(g.state, {
            ...base,
            scheduleA: { mortgageInterestCents: rawInterestCents, realEstateTaxesCents: d(5_000), charitableCashCents: d(4_000) },
          }),
        );
        expect(withCap.state.taxableIncomeCents).toBe(expectedControl.state.taxableIncomeCents);
        expect(withCap.state.totalTaxCents).toBe(expectedControl.state.totalTaxCents);
        expect(withCap.state.taxableIncomeCents).toBeGreaterThan(uncappedControl.state.taxableIncomeCents);
      },
    });
  });

  it("matches hand-derived 2025 VA and NC official tax after applying the federal $750,000 debt cap", () => {
    const vaInput = stateDraft("VA", {
      roundingMode: "wholeDollar",
      w2s: w2For("VA", d(180_000)),
      scheduleA: {
        mortgageInterestCents: d(100_000),
        mortgagePostDec2017AverageBalanceCents: d(2_000_000),
        realEstateTaxesCents: d(10_000),
        charitableCashCents: d(5_000),
      },
    });
    const vaRes = calculateReturn(vaInput);
    expect(vaRes.state.taxableIncomeCents).toBe(d(126_570));
    expect(vaRes.state.totalTaxCents).toBe(d(7_020));
    expect(filingReadiness(vaInput, vaRes).status).toBe("ready");

    const ncInput = stateDraft("NC", {
      w2s: w2For("NC", d(100_000)),
      scheduleA: { mortgageInterestCents: d(32_000), mortgagePostDec2017AverageBalanceCents: d(2_000_000), realEstateTaxesCents: d(5_000) },
    });
    const ncRes = calculateReturn(ncInput);
    expect(ncRes.state.taxableIncomeCents).toBe(d(83_000));
    expect(ncRes.state.totalTaxCents).toBe(d(3_528));
    expect(filingReadiness(ncInput, ncRes).status).toBe("ready");

    const okInput = stateDraft("OK", {
      w2s: w2For("OK", d(100_000)),
      scheduleA: { mortgageInterestCents: d(32_000), mortgagePostDec2017AverageBalanceCents: d(2_000_000), realEstateTaxesCents: d(2_000) },
    });
    const okCapped = calculateReturn(okInput);
    const okExpected = calculateReturn(
      stateDraft("OK", { w2s: w2For("OK", d(100_000)), scheduleA: { mortgageInterestCents: d(12_000), realEstateTaxesCents: d(2_000) } }),
    );
    expect(okCapped.state.taxableIncomeCents).toBe(okExpected.state.taxableIncomeCents);
    expect(okCapped.state.totalTaxCents).toBe(okExpected.state.totalTaxCents);

    const meCapped = calculateReturn(
      stateDraft("ME", {
        w2s: w2For("ME", d(120_000)),
        scheduleA: {
          mortgageInterestCents: d(64_000),
          mortgagePostDec2017AverageBalanceCents: d(2_000_000),
          realEstateTaxesCents: d(6_000),
        },
      }),
    );
    const meExpected = calculateReturn(
      stateDraft("ME", { w2s: w2For("ME", d(120_000)), scheduleA: { mortgageInterestCents: d(24_000), realEstateTaxesCents: d(6_000) } }),
    );
    expect(meCapped.state.taxableIncomeCents).toBe(meExpected.state.taxableIncomeCents);
    expect(meCapped.state.totalTaxCents).toBe(meExpected.state.totalTaxCents);
  });

  it("applies pre-2018 $1,000,000 mortgage debt cap in NY, CA, HI, and AR without federal $750,000 reduction", () => {
    const pre2018States = ["NY", "CA", "HI", "AR"] as const;
    for (const state of pre2018States) {
      const under1M = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(180_000)),
          scheduleA: {
            mortgageInterestCents: d(40_000),
            mortgagePostDec2017AverageBalanceCents: d(1_000_000),
            realEstateTaxesCents: d(6_000),
            charitableCashCents: d(3_000),
          },
        }),
      );
      const uncapped40k = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(180_000)),
          scheduleA: { mortgageInterestCents: d(40_000), realEstateTaxesCents: d(6_000), charitableCashCents: d(3_000) },
        }),
      );
      expect(under1M.federal.scheduleA?.mortgageInterestCents).toBe(d(30_000));
      expect(under1M.state.taxableIncomeCents).toBe(uncapped40k.state.taxableIncomeCents);
      expect(under1M.state.totalTaxCents).toBe(uncapped40k.state.totalTaxCents);

      const post2017Over1MInput = stateDraft(state, {
        w2s: w2For(state, d(180_000)),
        scheduleA: {
          mortgageInterestCents: d(100_000),
          mortgagePostDec2017AverageBalanceCents: d(2_000_000),
          realEstateTaxesCents: d(6_000),
          charitableCashCents: d(3_000),
        },
      });
      const post2017Over1M = calculateReturn(post2017Over1MInput);
      const capped50k = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(180_000)),
          scheduleA: { mortgageInterestCents: d(50_000), realEstateTaxesCents: d(6_000), charitableCashCents: d(3_000) },
        }),
      );
      expect(post2017Over1M.state.taxableIncomeCents).toBe(capped50k.state.taxableIncomeCents);
      expect(post2017Over1M.state.totalTaxCents).toBe(capped50k.state.totalTaxCents);
      expect(post2017Over1M.warnings.some((w) => w.code === `${state}_MORTGAGE_ORIGINATION_REVIEW`)).toBe(false);
      expect(filingReadiness(post2017Over1MInput, post2017Over1M).status).toBe("ready");
    }
  });

  it("blocks NY, CA, HI, and AR on unverified debt over $1M only when it changes the state deduction", () => {
    const cases = [
      ["NY", "NY_MORTGAGE_ORIGINATION_REVIEW"],
      ["CA", "CA_MORTGAGE_ORIGINATION_REVIEW"],
      ["HI", "HI_MORTGAGE_ORIGINATION_REVIEW"],
      ["AR", "AR_MORTGAGE_ORIGINATION_REVIEW"],
    ] as const;
    for (const [state, code] of cases) {
      const changedInput = stateDraft(state, {
        w2s: w2For(state, d(180_000)),
        scheduleA: { mortgageInterestCents: d(100_000), mortgageAverageBalanceCents: d(2_000_000), realEstateTaxesCents: d(6_000) },
      });
      const changedRes = calculateReturn(changedInput);
      const changedReadiness = filingReadiness(changedInput, changedRes);
      expect(changedRes.warnings.some((w) => w.code === code)).toBe(true);
      expect(changedReadiness.status).toBe("draft");
      expect(changedReadiness.reasons.some((r) => r.code === code)).toBe(true);

      const unchangedInput = stateDraft(state, {
        w2s: w2For(state, d(120_000)),
        scheduleA: { mortgageInterestCents: d(2_000), mortgageAverageBalanceCents: d(2_000_000) },
      });
      const unchangedRes = calculateReturn(unchangedInput);
      expect(unchangedRes.warnings.some((w) => w.code === code)).toBe(false);
      expect(filingReadiness(unchangedInput, unchangedRes).status).toBe("ready");
    }
  });

  it("handles qualified boat/RV second-home interest and blocks WI only when it changes WI credit", () => {
    const qualifiedBoat = {
      interestCents: d(8_000),
      averageBalanceCents: d(150_000),
      hasSleepingSpace: true,
      hasCookingFacilities: true,
      hasToiletFacilities: true,
    };
    const unqualifiedBoat = { ...qualifiedBoat, hasToiletFacilities: false };
    for (const state of ["VA", "MN", "OR", "MD", "DC", "GA", "DE", "AZ", "KY", "KS", "CA", "NY", "HI", "AR"] as const) {
      const baseSch = { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(6_000), charitableCashCents: d(4_000) };
      const withQualified = calculateReturn(
        stateDraft(state, { w2s: w2For(state, d(140_000)), scheduleA: { ...baseSch, secondHomeBoatOrRv: qualifiedBoat } }),
      );
      const withUnqualified = calculateReturn(
        stateDraft(state, { w2s: w2For(state, d(140_000)), scheduleA: { ...baseSch, secondHomeBoatOrRv: unqualifiedBoat } }),
      );
      const plain = calculateReturn(stateDraft(state, { w2s: w2For(state, d(140_000)), scheduleA: baseSch }));
      const expectedEquivalent = calculateReturn(
        stateDraft(state, { w2s: w2For(state, d(140_000)), scheduleA: { ...baseSch, mortgageInterestCents: d(28_000) } }),
      );
      expect(withQualified.state.taxableIncomeCents).toBe(expectedEquivalent.state.taxableIncomeCents);
      expect(withUnqualified.state.taxableIncomeCents).toBe(plain.state.taxableIncomeCents);
    }

    const wiChangedInput = stateDraft("WI", {
      w2s: w2For("WI", d(120_000)),
      scheduleA: { mortgageInterestCents: d(20_000), charitableCashCents: d(4_000), secondHomeBoatOrRv: qualifiedBoat },
    });
    const wiPlain = calculateReturn(
      stateDraft("WI", { w2s: w2For("WI", d(120_000)), scheduleA: { mortgageInterestCents: d(20_000), charitableCashCents: d(4_000) } }),
    );
    const wiChangedRes = calculateReturn(wiChangedInput);
    const wiChangedReadiness = filingReadiness(wiChangedInput, wiChangedRes);
    expect(wiChangedRes.state.totalTaxCents).toBe(wiPlain.state.totalTaxCents);
    expect(wiChangedRes.warnings.some((w) => w.code === "WI_SECOND_HOME_BOAT_RV_REVIEW")).toBe(true);
    expect(wiChangedReadiness.status).toBe("draft");
    expect(wiChangedReadiness.reasons.some((r) => r.code === "WI_SECOND_HOME_BOAT_RV_REVIEW")).toBe(true);

    const wiSmallInput = stateDraft("WI", {
      w2s: w2For("WI", d(50_000)),
      scheduleA: { mortgageInterestCents: d(1_000), secondHomeBoatOrRv: { ...qualifiedBoat, interestCents: d(1_000) } },
    });
    const wiSmallRes = calculateReturn(wiSmallInput);
    expect(wiSmallRes.warnings.some((w) => w.code === "WI_SECOND_HOME_BOAT_RV_REVIEW")).toBe(false);
    expect(filingReadiness(wiSmallInput, wiSmallRes).status).toBe("ready");
  });

  it("handles gambling losses per state rule, HI Pease exemption, MS blocking guard, and 2026 90% OBBB conformity", () => {
    for (const state of ["VA", "MN", "OR", "MD", "DC", "GA", "DE", "AZ", "KY", "AL", "CA", "HI", "AR", "ME"] as const) {
      const baseSch = { mortgageInterestCents: d(18_000), realEstateTaxesCents: d(5_000), charitableCashCents: d(3_000) };
      const withoutLoss = calculateReturn(
        stateDraft(state, { w2s: w2For(state, d(120_000)), gamblingWinningsCents: d(12_000), scheduleA: baseSch }),
      );
      const withLoss = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(120_000)),
          gamblingWinningsCents: d(12_000),
          scheduleA: { ...baseSch, gamblingLossesCents: d(10_000) },
        }),
      );
      const excessLoss = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(120_000)),
          gamblingWinningsCents: d(12_000),
          scheduleA: { ...baseSch, gamblingLossesCents: d(18_000) },
        }),
      );
      const cappedAt12k = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(120_000)),
          gamblingWinningsCents: d(12_000),
          scheduleA: { ...baseSch, gamblingLossesCents: d(12_000) },
        }),
      );
      expect(withLoss.state.taxableIncomeCents).toBeLessThan(withoutLoss.state.taxableIncomeCents);
      expect(excessLoss.state.taxableIncomeCents).toBe(cappedAt12k.state.taxableIncomeCents);
    }

    const okBelowCapBase = { mortgageInterestCents: d(6_000), realEstateTaxesCents: d(2_000), charitableCashCents: d(10_000) };
    const okNoGambling = calculateReturn(
      stateDraft("OK", { w2s: w2For("OK", d(120_000)), gamblingWinningsCents: d(12_000), scheduleA: okBelowCapBase }),
    );
    const okWithGambling = calculateReturn(
      stateDraft("OK", {
        w2s: w2For("OK", d(120_000)),
        gamblingWinningsCents: d(12_000),
        scheduleA: { ...okBelowCapBase, gamblingLossesCents: d(5_000) },
      }),
    );
    const okAt17kCap = calculateReturn(
      stateDraft("OK", {
        w2s: w2For("OK", d(120_000)),
        gamblingWinningsCents: d(12_000),
        scheduleA: { ...okBelowCapBase, gamblingLossesCents: d(12_000) },
      }),
    );
    expect(okNoGambling.state.taxableIncomeCents - okWithGambling.state.taxableIncomeCents).toBe(d(5_000));
    expect(okNoGambling.state.taxableIncomeCents - okAt17kCap.state.taxableIncomeCents).toBe(d(9_000));

    for (const state of ["NC", "KS", "WI"] as const) {
      const baseSch = { mortgageInterestCents: d(18_000), realEstateTaxesCents: d(5_000), charitableCashCents: d(3_000) };
      const withoutLoss = calculateReturn(
        stateDraft(state, { w2s: w2For(state, d(120_000)), gamblingWinningsCents: d(12_000), scheduleA: baseSch }),
      );
      const withLoss = calculateReturn(
        stateDraft(state, {
          w2s: w2For(state, d(120_000)),
          gamblingWinningsCents: d(12_000),
          scheduleA: { ...baseSch, gamblingLossesCents: d(10_000) },
        }),
      );
      expect(withLoss.state.taxableIncomeCents).toBe(withoutLoss.state.taxableIncomeCents);
      expect(withLoss.state.totalTaxCents).toBe(withoutLoss.state.totalTaxCents);
    }

    const hiHighAgiBase = { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(6_000), charitableCashCents: d(4_000) };
    const hiNoGambling = calculateReturn(
      stateDraft("HI", { w2s: w2For("HI", d(250_000)), gamblingWinningsCents: d(15_000), scheduleA: hiHighAgiBase }),
    );
    const hiWithGambling = calculateReturn(
      stateDraft("HI", {
        w2s: w2For("HI", d(250_000)),
        gamblingWinningsCents: d(15_000),
        scheduleA: { ...hiHighAgiBase, gamblingLossesCents: d(10_000) },
      }),
    );
    expect(hiNoGambling.state.taxableIncomeCents - hiWithGambling.state.taxableIncomeCents).toBe(d(10_000));

    const msChangedInput = stateDraft("MS", {
      w2s: w2For("MS", d(100_000)),
      gamblingWinningsCents: d(12_000),
      scheduleA: { mortgageInterestCents: d(10_000), gamblingLossesCents: d(8_000) },
    });
    const msChanged = calculateReturn(msChangedInput);
    const msChangedReadiness = filingReadiness(msChangedInput, msChanged);
    expect(msChanged.warnings.some((w) => w.code === "MS_GAMBLING_LOSSES_REVIEW")).toBe(true);
    expect(msChangedReadiness.status).toBe("draft");
    expect(msChangedReadiness.reasons.some((r) => r.code === "MS_GAMBLING_LOSSES_REVIEW")).toBe(true);

    const msUnchangedInput = stateDraft("MS", {
      w2s: w2For("MS", d(100_000)),
      gamblingWinningsCents: d(1_000),
      scheduleA: { mortgageInterestCents: d(500), gamblingLossesCents: d(500) },
    });
    const msUnchanged = calculateReturn(msUnchangedInput);
    expect(msUnchanged.warnings.some((w) => w.code === "MS_GAMBLING_LOSSES_REVIEW")).toBe(false);
    expect(filingReadiness(msUnchangedInput, msUnchanged).status).toBe("ready");

    for (const staticState of ["CA", "HI", "AR", "MN"] as const) {
      const noLoss2026 = calculateReturn(
        stateDraft(staticState, {
          taxYear: 2026,
          w2s: w2For(staticState, d(120_000)),
          gamblingWinningsCents: d(20_000),
          scheduleA: { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(6_000) },
        }),
      );
      const loss2026 = calculateReturn(
        stateDraft(staticState, {
          taxYear: 2026,
          w2s: w2For(staticState, d(120_000)),
          gamblingWinningsCents: d(20_000),
          scheduleA: { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(6_000), gamblingLossesCents: d(20_000) },
        }),
      );
      expect(noLoss2026.state.taxableIncomeCents - loss2026.state.taxableIncomeCents).toBe(d(20_000));
    }

    const va2026NoLoss = calculateReturn(
      stateDraft("VA", {
        taxYear: 2026,
        w2s: w2For("VA", d(120_000)),
        gamblingWinningsCents: d(20_000),
        scheduleA: { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(6_000) },
      }),
    );
    const va2026Loss = calculateReturn(
      stateDraft("VA", {
        taxYear: 2026,
        w2s: w2For("VA", d(120_000)),
        gamblingWinningsCents: d(20_000),
        scheduleA: { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(6_000), gamblingLossesCents: d(20_000) },
      }),
    );
    expect(va2026NoLoss.state.taxableIncomeCents - va2026Loss.state.taxableIncomeCents).toBe(d(18_000));
  });

  it("applies AL full Line 26 LTC deduction, medical home improvements, DE 40c/mi volunteer mileage, MA/VT charity, and otherTaxes rules", () => {
    const alBase = {
      w2s: w2For("AL", d(100_000)),
      primaryAge: 62,
      scheduleA: { mortgageInterestCents: d(15_000), realEstateTaxesCents: d(4_000) },
    };
    const alPlain = calculateReturn(stateDraft("AL", alBase));
    const alWithLtc = calculateReturn(
      stateDraft("AL", {
        ...alBase,
        scheduleA: {
          ...alBase.scheduleA,
          longTermCarePremiums: [{ owner: "primary", insuredAge: 62, premiumsPaidCents: d(7_000), qualifiedContract: true }],
        },
      }),
    );
    expect(alPlain.state.taxableIncomeCents - alWithLtc.state.taxableIncomeCents).toBe(d(7_000));

    const alOtherTaxChangedInput = stateDraft("AL", { ...alBase, scheduleA: { ...alBase.scheduleA, otherTaxesCents: d(2_000) } });
    const alOtherTaxChanged = calculateReturn(alOtherTaxChangedInput);
    const alFedTaxDeltaCents = alPlain.federal.totalTaxCents - alOtherTaxChanged.federal.totalTaxCents;
    expect(alOtherTaxChanged.state.taxableIncomeCents - alPlain.state.taxableIncomeCents).toBe(alFedTaxDeltaCents);
    expect(alOtherTaxChanged.warnings.some((w) => w.code === "AL_OTHER_TAXES_REVIEW")).toBe(true);
    const alOtherTaxReadiness = filingReadiness(alOtherTaxChangedInput, alOtherTaxChanged);
    expect(alOtherTaxReadiness.status).toBe("draft");
    expect(alOtherTaxReadiness.reasons.some((r) => r.code === "AL_OTHER_TAXES_REVIEW")).toBe(true);

    const alOtherTaxUnchangedInput = stateDraft("AL", { w2s: w2For("AL", d(20_000)), scheduleA: { otherTaxesCents: d(500) } });
    const alOtherTaxUnchanged = calculateReturn(alOtherTaxUnchangedInput);
    expect(alOtherTaxUnchanged.warnings.some((w) => w.code === "AL_OTHER_TAXES_REVIEW")).toBe(false);
    expect(filingReadiness(alOtherTaxUnchangedInput, alOtherTaxUnchanged).status).toBe("ready");

    const dePlain = calculateReturn(
      stateDraft("DE", {
        w2s: w2For("DE", d(100_000)),
        scheduleA: { mortgageInterestCents: d(15_000), realEstateTaxesCents: d(4_000), charitableCashCents: d(2_000) },
      }),
    );
    const deWithMiles = calculateReturn(
      stateDraft("DE", {
        w2s: w2For("DE", d(100_000)),
        scheduleA: {
          mortgageInterestCents: d(15_000),
          realEstateTaxesCents: d(4_000),
          charitableCashCents: d(2_000),
          charitableVolunteerMiles: 1_000,
        },
      }),
    );
    expect(dePlain.state.taxableIncomeCents - deWithMiles.state.taxableIncomeCents).toBe(d(400));

    const maPlain = calculateReturn(stateDraft("MA", { w2s: w2For("MA", d(100_000)), scheduleA: { charitableCashCents: d(2_000) } }));
    const maMiles = calculateReturn(
      stateDraft("MA", { w2s: w2For("MA", d(100_000)), scheduleA: { charitableCashCents: d(2_000), charitableVolunteerMiles: 10_000 } }),
    );
    expect(maPlain.state.totalTaxCents - maMiles.state.totalTaxCents).toBe(d(70));

    const vtPlain = calculateReturn(stateDraft("VT", { w2s: w2For("VT", d(100_000)), scheduleA: { charitableCashCents: d(2_000) } }));
    const vtMiles = calculateReturn(
      stateDraft("VT", { w2s: w2For("VT", d(100_000)), scheduleA: { charitableCashCents: d(2_000), charitableVolunteerMiles: 10_000 } }),
    );
    expect(vtPlain.state.totalTaxCents - vtMiles.state.totalTaxCents).toBe(d(70));

    const kyPlain = calculateReturn(
      stateDraft("KY", {
        w2s: w2For("KY", d(100_000)),
        primaryAge: 62,
        scheduleA: { mortgageInterestCents: d(15_000), charitableCashCents: d(3_000) },
      }),
    );
    const kyMedicalAndOtherTax = calculateReturn(
      stateDraft("KY", {
        w2s: w2For("KY", d(100_000)),
        primaryAge: 62,
        scheduleA: {
          mortgageInterestCents: d(15_000),
          charitableCashCents: d(3_000),
          medicalExpensesCents: d(20_000),
          longTermCarePremiums: [{ owner: "primary", insuredAge: 62, premiumsPaidCents: d(4_810), qualifiedContract: true }],
          medicalHomeImprovements: [{ description: "Ramp", costCents: d(5_000), homeValueIncreaseCents: 0, disabilityAccessibility: true }],
          otherTaxesCents: d(3_000),
        },
      }),
    );
    expect(kyMedicalAndOtherTax.state.taxableIncomeCents).toBe(kyPlain.state.taxableIncomeCents);

    for (const disallowOtherTax of ["NC", "KS", "WI"] as const) {
      const sch = { mortgageInterestCents: d(15_000), realEstateTaxesCents: d(4_000), charitableCashCents: d(3_000) };
      const plain = calculateReturn(stateDraft(disallowOtherTax, { w2s: w2For(disallowOtherTax, d(100_000)), scheduleA: sch }));
      const withOtherTax = calculateReturn(
        stateDraft(disallowOtherTax, { w2s: w2For(disallowOtherTax, d(100_000)), scheduleA: { ...sch, otherTaxesCents: d(3_000) } }),
      );
      expect(withOtherTax.state.taxableIncomeCents).toBe(plain.state.taxableIncomeCents);
      expect(withOtherTax.state.totalTaxCents).toBe(plain.state.totalTaxCents);
    }

    const orPlain = calculateReturn(
      stateDraft("OR", {
        w2s: w2For("OR", d(100_000)),
        primaryAge: 62,
        scheduleA: { mortgageInterestCents: d(15_000), medicalExpensesCents: d(8_000) },
      }),
    );
    const orWithSubfields = calculateReturn(
      stateDraft("OR", {
        w2s: w2For("OR", d(100_000)),
        primaryAge: 62,
        scheduleA: {
          mortgageInterestCents: d(15_000),
          medicalExpensesCents: d(8_000),
          longTermCarePremiums: [{ owner: "primary", insuredAge: 62, premiumsPaidCents: d(6_000), qualifiedContract: true }],
          medicalHomeImprovements: [
            { description: "Ramp", costCents: d(4_000), homeValueIncreaseCents: d(1_000), disabilityAccessibility: false },
          ],
          charitableVolunteerMiles: 1_000,
          otherTaxesCents: d(2_000),
        },
      }),
    );
    expect(orPlain.state.taxableIncomeCents - orWithSubfields.state.taxableIncomeCents).toBe(d(4_810) + d(3_000) + d(140) + d(2_000));
  });

  it("keeps ordinary returns unchanged with zero new warnings across all 20 itemized states plus MA and VT", () => {
    const allStates = [
      "AL",
      "AR",
      "AZ",
      "CA",
      "DC",
      "DE",
      "GA",
      "HI",
      "KS",
      "KY",
      "MD",
      "ME",
      "MN",
      "MS",
      "NC",
      "NY",
      "OK",
      "OR",
      "VA",
      "WI",
      "MA",
      "VT",
    ] as const;
    for (const state of allStates) {
      const ordinaryInput = stateDraft(state, {
        w2s: w2For(state, d(120_000)),
        scheduleA: {
          mortgageInterestCents: d(15_000),
          mortgagePostDec2017AverageBalanceCents: d(300_000),
          realEstateTaxesCents: d(6_000),
          charitableCashCents: d(3_000),
        },
      });
      const withoutBalance = stateDraft(state, {
        w2s: w2For(state, d(120_000)),
        scheduleA: { mortgageInterestCents: d(15_000), realEstateTaxesCents: d(6_000), charitableCashCents: d(3_000) },
      });
      const res = calculateReturn(ordinaryInput);
      const control = calculateReturn(withoutBalance);
      expect(res.state.taxableIncomeCents).toBe(control.state.taxableIncomeCents);
      expect(res.state.totalTaxCents).toBe(control.state.totalTaxCents);
      expect(res.warnings.filter((w) => NEW_BLOCKING_CODES.has(w.code))).toEqual([]);
      const rd = filingReadiness(ordinaryInput, res);
      const controlRd = filingReadiness(withoutBalance, control);
      expect(rd.status).toBe(controlRd.status);
      if (state !== "MD") expect(rd.status).toBe("ready");
    }
  });

  it("matches Arizona Form 140 export itemized deduction with az.ts when LTC premiums are used for SEHI", () => {
    const azInput = stateDraft("AZ", {
      primaryAge: 62,
      w2s: w2For("AZ", d(100_000)),
      scheduleCNetProfitCents: d(40_000),
      seHealthInsurance: { owner: "primary", premiumsPaidCents: 0, ltcPremiumsPaidCents: d(4_000), ltcInsuredAge: 62 },
      scheduleA: {
        mortgageInterestCents: d(15_000),
        realEstateTaxesCents: d(5_000),
        longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: d(4_000), qualifiedContract: true }],
      },
    });
    const res = calculateReturn(azInput);
    const details = azDeductionDetails(azInput, res);
    expect(details.usingItemized).toBe(true);
    expect(details.azItemized).toBe(res.federal.agiCents - res.state.taxableIncomeCents);
    expect(details.azItemized).toBeLessThan(d(24_000));
  });
});
