import { describe, expect, it } from "vitest";
import { d, makeLineMath } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  CALCULATED_STATES,
  inStateExemptInterestCents,
  MUNI_INTEREST_RULES,
  muniInterestWarnings,
  outOfStateMuniInterestCents,
  stateMuniInterestSummary,
} from "../../src/tax/states/index.js";
import { runProperty } from "../helpers/property-harness.js";

function baseDraft(
  state: TaxReturnInputDraft["state"],
  wagesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    state,
    filingStatus: "single",
    w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function intMuni(cents: number, state?: string, bondIssuerState?: string) {
  return {
    id: "i-muni",
    payer: "Muni Bond",
    box1InterestCents: 0,
    box8TaxExemptInterestCents: cents,
    ...(state !== undefined ? { state } : {}),
    ...(bondIssuerState !== undefined ? { bondIssuerState } : {}),
  };
}

function divMuni(cents: number, state?: string, inStateExemptInterestDividendsCents?: number) {
  return {
    id: "d-muni",
    payer: "Muni Fund",
    box1aOrdinaryDividendsCents: 0,
    exemptInterestDividendsCents: cents,
    ...(state !== undefined ? { state } : {}),
    ...(inStateExemptInterestDividendsCents !== undefined ? { inStateExemptInterestDividendsCents } : {}),
  };
}

describe("Municipal bond interest rules table and shared helper", () => {
  it("covers every jurisdiction in CALCULATED_STATES with valid statutory treatment", () => {
    for (const code of CALCULATED_STATES) {
      const rule = MUNI_INTEREST_RULES[code];
      expect(rule?.state, `missing rule for ${code}`).toBe(code);
      expect(["out_of_state_taxable", "all_muni_taxable", "all_muni_exempt", "reciprocal_taxable"]).toContain(rule?.treatment);
    }
    expect(Object.keys(MUNI_INTEREST_RULES).sort()).toEqual([...CALCULATED_STATES].sort());

    const exempt = CALCULATED_STATES.filter((c) => MUNI_INTEREST_RULES[c]?.treatment === "all_muni_exempt").sort();
    const allTaxable = CALCULATED_STATES.filter((c) => MUNI_INTEREST_RULES[c]?.treatment === "all_muni_taxable").sort();
    const reciprocal = CALCULATED_STATES.filter((c) => MUNI_INTEREST_RULES[c]?.treatment === "reciprocal_taxable").sort();
    expect(exempt).toEqual(["DC", "IN", "ND"]);
    expect(allTaxable).toEqual(["IA", "IL", "OK", "WI"]);
    expect(reciprocal).toEqual(["UT"]);
  });

  it("satisfies exact cent conservation between taxable and in-state exempt municipal interest", () => {
    const math = makeLineMath("cents");
    runProperty({
      name: "muni interest partition conservation",
      runs: 80,
      baseSeed: 0x4d_554e,
      generate: (rng) => ({
        state: rng.pick(CALCULATED_STATES),
        intInStateCents: rng.int(0, d(20_000)),
        intOutStateCents: rng.int(0, d(20_000)),
        intUnlabeledCents: rng.int(0, d(10_000)),
        divTotalCents: rng.int(0, d(20_000)),
        divInStateFracNum: rng.int(0, 100),
      }),
      check: ({ state, intInStateCents, intOutStateCents, intUnlabeledCents, divTotalCents, divInStateFracNum }) => {
        const divInStateCents = Math.floor((divTotalCents * divInStateFracNum) / 100);
        const outState = state === "CA" ? "NY" : "CA";
        const input = {
          form1099Ints: [intMuni(intInStateCents, state), intMuni(intOutStateCents, outState), intMuni(intUnlabeledCents)],
          form1099Divs: [divMuni(divTotalCents, undefined, divInStateCents)],
        };
        const totalCents = intInStateCents + intOutStateCents + intUnlabeledCents + divTotalCents;
        const taxableCents = outOfStateMuniInterestCents(input, state, math);
        const exemptCents = inStateExemptInterestCents(input, state, math);
        const summary = stateMuniInterestSummary(input, state, math);

        expect(taxableCents + exemptCents).toBe(totalCents);
        expect(summary.outOfStateMuniInterestCents).toBe(taxableCents);
        expect(summary.inStateExemptInterestCents).toBe(exemptCents);
        expect(summary.taxableIntCents + summary.taxableDivCents).toBe(taxableCents);

        const treatment = MUNI_INTEREST_RULES[state]?.treatment;
        if (treatment === "all_muni_exempt") {
          expect(taxableCents).toBe(0);
          expect(exemptCents).toBe(totalCents);
          expect(summary.muniInterestWarnings).toEqual([]);
        } else if (treatment === "all_muni_taxable") {
          expect(taxableCents).toBe(totalCents);
          expect(exemptCents).toBe(0);
          expect(summary.muniInterestWarnings).toEqual([]);
        } else {
          const expectedExempt = (state === "PA" ? 0 : intInStateCents) + divInStateCents;
          expect(exemptCents).toBe(expectedExempt);
          expect(taxableCents).toBe(totalCents - expectedExempt);
        }
      },
    });
  });

  it("supports multi-state muni fund inStateExemptInterestDividendsCents without splitting forms or emitting unlabeled warnings", () => {
    const math = makeLineMath("cents");
    const nyInput = { form1099Ints: [], form1099Divs: [divMuni(d(10_000), undefined, d(3_500))] };
    const nySummary = stateMuniInterestSummary(nyInput, "NY", math);
    expect(nySummary.outOfStateMuniInterestCents).toBe(d(6_500));
    expect(nySummary.inStateExemptInterestCents).toBe(d(3_500));
    expect(nySummary.muniInterestWarnings).toEqual([]);
    expect(muniInterestWarnings(nyInput, "NY")).toEqual([]);

    const caVerifiedInput = {
      form1099Ints: [],
      form1099Divs: [{ ...divMuni(d(10_000), undefined, d(3_500)), inStateMuniAssetPercent: 60 }],
    };
    const caVerifiedSummary = stateMuniInterestSummary(caVerifiedInput, "CA", math);
    expect(caVerifiedSummary.outOfStateMuniInterestCents).toBe(d(6_500));
    expect(caVerifiedSummary.inStateExemptInterestCents).toBe(d(3_500));
    expect(caVerifiedSummary.muniInterestWarnings).toEqual([]);

    const caUnverifiedSummary = stateMuniInterestSummary(nyInput, "CA", math);
    expect(caUnverifiedSummary.outOfStateMuniInterestCents).toBe(d(6_500));
    expect(caUnverifiedSummary.inStateExemptInterestCents).toBe(d(3_500));
    expect(caUnverifiedSummary.muniInterestWarnings.map((w) => w.code)).toEqual(["STATE_MUNI_FUND_THRESHOLD_UNVERIFIED"]);
  });

  it("clamps inStateExemptInterestDividendsCents to exemptInterestDividendsCents", () => {
    const math = makeLineMath("cents");
    const input = { form1099Ints: [], form1099Divs: [divMuni(d(4_000), undefined, d(9_000))] };
    expect(outOfStateMuniInterestCents(input, "NY", math)).toBe(0);
    expect(inStateExemptInterestCents(input, "NY", math)).toBe(d(4_000));
  });
});

describe("Statutory municipal bond interest tax impact across major states", () => {
  const highBracketCases: Array<{
    state: TaxReturnInputDraft["state"];
    wagesDollars: number;
    expectedDeltaCents: number;
    extra?: Partial<TaxReturnInputDraft>;
    expectedLine: string;
    expectedDivLine?: string;
  }> = [
    { state: "CA", wagesDollars: 1_200_000, expectedDeltaCents: d(1_330), expectedLine: "Sch CA 2b" },
    {
      state: "NY",
      wagesDollars: 26_000_000,
      expectedDeltaCents: 147_760,
      extra: { nyLocalResidency: { nycFullYearResident: true } },
      expectedLine: "20",
    },
    { state: "NJ", wagesDollars: 1_200_000, expectedDeltaCents: d(1_075), expectedLine: "16a", expectedDivLine: "17" },
    { state: "OR", wagesDollars: 250_000, expectedDeltaCents: d(990), expectedLine: "8" },
    { state: "MN", wagesDollars: 300_000, expectedDeltaCents: d(985), expectedLine: "M1M-1" },
    { state: "VA", wagesDollars: 150_000, expectedDeltaCents: d(575), expectedLine: "2" },
    { state: "MD", wagesDollars: 300_000, expectedDeltaCents: d(575), expectedLine: "3" },
    { state: "IL", wagesDollars: 150_000, expectedDeltaCents: d(495), expectedLine: "2" },
    { state: "NC", wagesDollars: 150_000, expectedDeltaCents: d(425), expectedLine: "7" },
  ];

  for (const tc of highBracketCases) {
    it(`adds $10,000 of out-of-state 1099-INT Box 8 and 1099-DIV Box 12 in ${tc.state}`, () => {
      const base = calculateReturn(baseDraft(tc.state, tc.wagesDollars, tc.extra));
      const withInt = calculateReturn(baseDraft(tc.state, tc.wagesDollars, { ...tc.extra, form1099Ints: [intMuni(d(10_000), "TX")] }));
      const withDiv = calculateReturn(baseDraft(tc.state, tc.wagesDollars, { ...tc.extra, form1099Divs: [divMuni(d(10_000), "TX")] }));

      const intTaxDelta = withInt.state.totalTaxCents - base.state.totalTaxCents;
      const divTaxDelta = withDiv.state.totalTaxCents - base.state.totalTaxCents;

      expect(intTaxDelta).toBe(tc.expectedDeltaCents);
      expect(divTaxDelta).toBe(tc.expectedDeltaCents);
      expect(withInt.state.lines.find((l) => l.line === tc.expectedLine)?.amountCents).toBeGreaterThanOrEqual(d(10_000));
      expect(withDiv.state.lines.find((l) => l.line === (tc.expectedDivLine ?? tc.expectedLine))?.amountCents).toBeGreaterThanOrEqual(
        d(10_000),
      );
      expect(withInt.invariants).toEqual([]);
      expect(withDiv.invariants).toEqual([]);
    });
  }

  it("propagates NY out-of-state municipal interest into NYC and Yonkers local taxes", () => {
    const nycBase = calculateReturn(baseDraft("NY", 200_000, { nyLocalResidency: { nycFullYearResident: true } }));
    const nycWithMuni = calculateReturn(
      baseDraft("NY", 200_000, { nyLocalResidency: { nycFullYearResident: true }, form1099Divs: [divMuni(d(10_000), "CA")] }),
    );
    expect((nycWithMuni.state.localTaxCents ?? 0) - (nycBase.state.localTaxCents ?? 0)).toBeGreaterThan(d(380));

    const yonkersBase = calculateReturn(baseDraft("NY", 200_000, { nyLocalResidency: { yonkersFullYearResident: true } }));
    const yonkersWithMuni = calculateReturn(
      baseDraft("NY", 200_000, { nyLocalResidency: { yonkersFullYearResident: true }, form1099Ints: [intMuni(d(10_000), "CA")] }),
    );
    expect((yonkersWithMuni.state.localTaxCents ?? 0) - (yonkersBase.state.localTaxCents ?? 0)).toBeGreaterThan(d(90));
  });

  it("excludes in-state bonds in out-of-state-taxing states and taxes them in all-muni-taxing states", () => {
    for (const state of ["CA", "NY", "NJ", "OR", "MN", "VA", "MD", "NC"] as const) {
      const base = calculateReturn(baseDraft(state, 150_000));
      const withInStateInt = calculateReturn(baseDraft(state, 150_000, { form1099Ints: [intMuni(d(10_000), state)] }));
      const withInStateDiv = calculateReturn(baseDraft(state, 150_000, { form1099Divs: [divMuni(d(10_000), undefined, d(10_000))] }));
      expect(withInStateInt.state.totalTaxCents).toBe(base.state.totalTaxCents);
      expect(withInStateDiv.state.totalTaxCents).toBe(base.state.totalTaxCents);
      expect(withInStateInt.state.warnings.some((w) => w.code.includes("MUNI_BOND_STATE_REVIEW"))).toBe(false);
      expect(withInStateDiv.state.warnings.some((w) => w.code.includes("MUNI_BOND_STATE_REVIEW"))).toBe(false);
    }

    for (const state of ["IL", "IA", "OK", "WI"] as const) {
      const base = calculateReturn(baseDraft(state, 150_000));
      const withInState = calculateReturn(
        baseDraft(state, 150_000, { form1099Ints: [intMuni(d(5_000), state)], form1099Divs: [divMuni(d(5_000), state, d(5_000))] }),
      );
      expect(withInState.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(10_000));
      expect(withInState.state.totalTaxCents).toBeGreaterThan(base.state.totalTaxCents);
      expect(withInState.state.warnings.some((w) => w.code.includes("MUNI_BOND_STATE_REVIEW"))).toBe(false);
    }
  });

  it("emits standardized review warning and conservatively taxes unlabeled records in out-of-state-taxing states", () => {
    for (const state of ["CA", "NY", "OR", "MN", "VA", "MD", "NC", "MA", "CT"] as const) {
      const base = calculateReturn(baseDraft(state, 150_000));
      const unlabeledInt = calculateReturn(baseDraft(state, 150_000, { form1099Ints: [intMuni(d(5_000))] }));
      const unlabeledDiv = calculateReturn(baseDraft(state, 150_000, { form1099Divs: [divMuni(d(5_000))] }));

      expect(unlabeledInt.state.totalTaxCents).toBeGreaterThan(base.state.totalTaxCents);
      expect(unlabeledDiv.state.totalTaxCents).toBeGreaterThan(base.state.totalTaxCents);
      expect(unlabeledInt.state.warnings.some((w) => w.code === "STATE_MUNI_BOND_STATE_REVIEW")).toBe(true);
      expect(unlabeledDiv.state.warnings.some((w) => w.code === "STATE_MUNI_BOND_STATE_REVIEW")).toBe(true);
    }

    const njUnlabeled = calculateReturn(baseDraft("NJ", 150_000, { form1099Divs: [divMuni(d(5_000))] }));
    expect(njUnlabeled.state.warnings.some((w) => w.code === "NJ_MUNI_BOND_STATE_REVIEW")).toBe(true);

    const paUnlabeled = calculateReturn(baseDraft("PA", 150_000, { form1099Divs: [divMuni(d(5_000))] }));
    expect(paUnlabeled.state.warnings.some((w) => w.code === "PA_MUNI_BOND_STATE_REVIEW")).toBe(true);
  });

  it("preserves manual state additions alongside automatic municipal bond interest additions", () => {
    const caRes = calculateReturn(
      baseDraft("CA", 150_000, { caScheduleCaAdditionsCents: d(2_000), form1099Ints: [intMuni(d(3_000), "NY")] }),
    );
    const caBase = calculateReturn(baseDraft("CA", 150_000));
    expect(caRes.state.taxableIncomeCents - caBase.state.taxableIncomeCents).toBe(d(5_000));

    const ilRes = calculateReturn(
      baseDraft("IL", 150_000, { ilScheduleMOtherAdditionsCents: d(2_000), form1099Divs: [divMuni(d(3_000), "IL")] }),
    );
    const ilBase = calculateReturn(baseDraft("IL", 150_000));
    expect(ilRes.state.taxableIncomeCents - ilBase.state.taxableIncomeCents).toBe(d(5_000));
  });
});

describe("All-muni-exempt states, no-income-tax states, and credit-reader zero double-counting", () => {
  it("exempts direct U.S. territory municipal bonds (PR, GU, VI, AS, MP) in every state and disallows mutual fund pass-through in IL", () => {
    const territories = ["PR", "GU", "VI", "AS", "MP"] as const;
    for (const state of CALCULATED_STATES) {
      const base = calculateReturn(baseDraft(state, 150_000));
      for (const territory of territories) {
        const withTerritoryInt = calculateReturn(baseDraft(state, 150_000, { form1099Ints: [intMuni(d(10_000), territory, territory)] }));
        const withTerritoryDiv = calculateReturn(baseDraft(state, 150_000, { form1099Divs: [divMuni(d(10_000), territory)] }));
        expect(withTerritoryInt.state.taxableIncomeCents, `${state} must exempt ${territory} 1099-INT`).toBe(base.state.taxableIncomeCents);
        expect(withTerritoryInt.state.totalTaxCents, `${state} must not tax ${territory} 1099-INT`).toBe(base.state.totalTaxCents);
        expect(withTerritoryInt.state.warnings.some((w) => w.code.includes("MUNI_BOND_STATE_REVIEW"))).toBe(false);
        expect(withTerritoryDiv.state.warnings.some((w) => w.code.includes("MUNI_BOND_STATE_REVIEW"))).toBe(false);
        if (state === "IL") {
          expect(withTerritoryDiv.state.taxableIncomeCents - base.state.taxableIncomeCents, `IL must tax ${territory} 1099-DIV`).toBe(
            d(10_000),
          );
          expect(withTerritoryDiv.state.totalTaxCents, `IL must tax ${territory} 1099-DIV`).toBeGreaterThan(base.state.totalTaxCents);
          expect(withTerritoryDiv.state.warnings.map((w) => w.code)).toContain("STATE_MUNI_TERRITORY_FUND_DISALLOWED");
        } else {
          expect(withTerritoryDiv.state.taxableIncomeCents, `${state} must exempt ${territory} 1099-DIV`).toBe(
            base.state.taxableIncomeCents,
          );
          expect(withTerritoryDiv.state.totalTaxCents, `${state} must not tax ${territory} 1099-DIV`).toBe(base.state.totalTaxCents);
        }
      }
    }
  });

  it("adds zero municipal interest in all-muni-exempt states (DC, IN, ND) and no-income-tax states", () => {
    for (const state of ["DC", "IN", "ND", "TX", "FL", "NH"] as const) {
      const base = calculateReturn(baseDraft(state, 150_000));
      const withMuni = calculateReturn(
        baseDraft(state, 150_000, { form1099Ints: [intMuni(d(10_000), "CA")], form1099Divs: [divMuni(d(10_000), "NY")] }),
      );
      expect(withMuni.state.taxableIncomeCents).toBe(base.state.taxableIncomeCents);
      expect(withMuni.state.totalTaxCents).toBe(base.state.totalTaxCents);
      expect(withMuni.state.warnings.some((w) => w.code.includes("MUNI_BOND_STATE_REVIEW"))).toBe(false);
    }
  });

  it("enforces Utah municipal bond reciprocity (Utah Code § 59-10-114(1)(g)) without double-counting SS credit MAGI", () => {
    const base = calculateReturn(baseDraft("UT", 150_000));
    const withTaxingState = calculateReturn(
      baseDraft("UT", 150_000, { form1099Ints: [intMuni(d(10_000), "CA")], form1099Divs: [divMuni(d(10_000), "NY")] }),
    );
    expect(withTaxingState.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(20_000));
    expect(withTaxingState.state.totalTaxCents - base.state.totalTaxCents).toBe(d(900));

    for (const exemptIssuer of ["UT", "TX", "FL", "DC", "IN", "ND", "PR", "GU"] as const) {
      const withExempt = calculateReturn(
        baseDraft("UT", 150_000, { form1099Ints: [intMuni(d(10_000), exemptIssuer)], form1099Divs: [divMuni(d(10_000), exemptIssuer)] }),
      );
      expect(withExempt.state.taxableIncomeCents, `UT should exempt ${exemptIssuer}`).toBe(base.state.taxableIncomeCents);
      expect(withExempt.state.totalTaxCents, `UT should not tax ${exemptIssuer}`).toBe(base.state.totalTaxCents);
      expect(withExempt.state.warnings.some((w) => w.code === "STATE_MUNI_BOND_STATE_REVIEW")).toBe(false);
    }

    const unlabeledUt = calculateReturn(baseDraft("UT", 150_000, { form1099Ints: [intMuni(d(5_000))] }));
    expect(unlabeledUt.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(5_000));
    expect(unlabeledUt.state.warnings.some((w) => w.code === "STATE_MUNI_BOND_STATE_REVIEW")).toBe(true);

    const ssBase = calculateReturn(baseDraft("UT", 45_000, { primaryAge: 67, ssa1099s: [{ box5NetBenefitsCents: d(20_000) }] }));
    const ssWithExemptMuni = calculateReturn(
      baseDraft("UT", 45_000, {
        primaryAge: 67,
        ssa1099s: [{ box5NetBenefitsCents: d(20_000) }],
        form1099Ints: [intMuni(d(10_000), "TX")],
      }),
    );
    expect(ssWithExemptMuni.state.taxableIncomeCents).toBe(ssBase.state.taxableIncomeCents);
    expect(ssWithExemptMuni.state.totalTaxCents).toBeGreaterThan(ssBase.state.totalTaxCents);

    const ssWithTaxableMuni = calculateReturn(
      baseDraft("UT", 45_000, {
        primaryAge: 67,
        ssa1099s: [{ box5NetBenefitsCents: d(20_000) }],
        form1099Ints: [intMuni(d(10_000), "CA")],
      }),
    );
    expect(ssWithTaxableMuni.state.taxableIncomeCents - ssBase.state.taxableIncomeCents).toBe(d(10_000));
    expect(ssWithTaxableMuni.state.lines.find((l) => l.line === "4a")?.amountCents).toBe(
      ssWithExemptMuni.state.lines.find((l) => l.line === "4a")?.amountCents,
    );
  });

  it("avoids double-counting municipal interest in credit-only reader states (MN, WV, OK, KY, AR, NM)", () => {
    for (const state of ["MN", "WV", "OK", "KY", "AR", "NM"] as const) {
      const base = calculateReturn(baseDraft(state, 150_000));
      const withOutState = calculateReturn(
        baseDraft(state, 150_000, { form1099Ints: [intMuni(d(6_000), "TX")], form1099Divs: [divMuni(d(4_000), "TX")] }),
      );
      expect(withOutState.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(10_000));
      expect(withOutState.invariants).toEqual([]);
    }
  });

  it("verifies statutory taxable-income delta across all 42 CALCULATED_STATES", () => {
    for (const state of CALCULATED_STATES) {
      const base = calculateReturn(baseDraft(state, 120_000));
      const outIssuer = state === "CA" ? "NY" : "CA";
      const withMuni = calculateReturn(
        baseDraft(state, 120_000, { form1099Ints: [intMuni(d(5_000), outIssuer)], form1099Divs: [divMuni(d(5_000), outIssuer)] }),
      );
      const treatment = MUNI_INTEREST_RULES[state]?.treatment;
      const taxableDelta = withMuni.state.taxableIncomeCents - base.state.taxableIncomeCents;
      if (treatment === "all_muni_exempt") {
        expect(taxableDelta, `${state} should exempt muni interest`).toBe(0);
      } else {
        expect(taxableDelta, `${state} should add muni interest to taxable income`).toBeGreaterThan(0);
        expect(withMuni.state.totalTaxCents, `${state} tax should increase`).toBeGreaterThan(base.state.totalTaxCents);
      }
      expect(withMuni.invariants).toEqual([]);
    }
  });
});
