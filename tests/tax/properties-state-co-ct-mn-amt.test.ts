import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { calculateCoAmt } from "../../src/tax/states/jurisdictions/co-amt.js";

import { calculateMnAmt } from "../../src/tax/states/jurisdictions/mn-amt.js";
import { runProperty } from "../helpers/property-harness.js";

type AmtState = "CA" | "CO" | "CT" | "MN";
const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function stateReturn(
  state: AmtState,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  const cents = wagesDollars * 100;
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: cents,
        box2FedWithheldCents: 0,
        state,
        box16StateWagesCents: cents,
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  };
}

function stateLine(result: ReturnType<typeof calculateReturn>, id: string): number {
  return result.state.lines.find((row) => row.line === id)?.amountCents ?? 0;
}

describe("Colorado, Connecticut, and Minnesota state AMT", () => {
  it("uses M1MT lines 21–25 for each year and filing status", () => {
    for (const [year, single, joint, separate] of [
      [2022, 61610, 82150, 41080],
      [2023, 65970, 87960, 43990],
      [2024, 69530, 92710, 46360],
      [2025, 71470, 95300, 47660],
      [2026, 73100, 97470, 48740],
    ] as const) {
      for (const [filingStatus, threshold, amount] of [
        ["single", 112500, single],
        ["hoh", 112500, single],
        ["mfj", 150000, joint],
        ["mfs", 75000, separate],
      ] as const) {
        for (const [extra, reduction] of [
          [0, 0],
          [4000, 1000],
        ] as const) {
          const result = calculateMnAmt(
            {
              filingStatus,
              fedModifiedAgiCents: threshold * 100,
              isoBargainElementCents: extra * 100,
              privateActivityBondInterestCents: 0,
              otherAmtPreferencesCents: 0,
              mnAmtItemizedDeductionCents: 0,
              regularTaxCents: 0,
            },
            makeLineMath("wholeDollar"),
            year,
          );
          expect(result.exemptionCents).toBe((amount - reduction) * 100);
        }
      }
    }
  });
  it("flags missing DR 0104AMT worksheet sourcing for a nonresident ISO", () => {
    const result = calculateReturn(
      stateReturn("CO", 2025, "single", 150000, {
        isoBargainElementCents: 25000000,
        partYearStates: [{ state: "CO", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    expect(result.stateReturns?.find((row) => row.code === "CO")?.warnings.map((w) => w.code)).toContain("CO_AMT_SOURCE_REQUIRED");
  });
  it("computes positive state AMT lines for 2025 single returns with $150,000 wages and $250,000 ISO in CO, CT, and MN", () => {
    const co = calculateReturn(stateReturn("CO", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
    const coAmt = stateLine(co, "DR 0104AMT");
    const fedExcess = co.federal.form6251?.amtTaxableExcessCents ?? 0;
    expect(fedExcess).toBe(31_190_000);
    expect(coAmt).toBe(Math.round((31_190_000 * 0.0347) / 100) * 100 - Math.round((co.state.taxableIncomeCents * 0.044) / 100) * 100);
    expect(coAmt).toBeGreaterThan(0);
    expect(co.invariants).toEqual([]);

    const ct = calculateReturn(stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
    const ctAmt = stateLine(ct, "CT-6251");
    const fedTmt = ct.federal.form6251?.tentativeMinimumTaxCents ?? 0;
    const fedAmti = ct.federal.form6251?.amtiCents ?? 0;
    const ctMinTax = Math.min(Math.round((fedTmt * 0.19) / 100) * 100, Math.round((fedAmti * 0.055) / 100) * 100);
    const ctBase = calculateReturn(stateReturn("CT", 2025, "single", 150_000));
    expect(ctAmt).toBe(ctMinTax - ctBase.state.totalTaxCents);
    expect(ctAmt).toBeGreaterThan(0);
    expect(ct.state.totalTaxCents).toBe(sumSafeCents([ctBase.state.totalTaxCents, ctAmt]));
    expect(ct.invariants).toEqual([]);

    const mn = calculateReturn(stateReturn("MN", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
    const mnAmt = stateLine(mn, "M1MT");
    const mnBase = calculateReturn(stateReturn("MN", 2025, "single", 150_000));
    const mnTmt = 2_700_000;
    expect(mnAmt).toBe(mnTmt - stateLine(mn, "7"));
    expect(mnAmt).toBeGreaterThan(0);
    expect(mn.state.totalTaxCents).toBe(sumSafeCents([mnBase.state.totalTaxCents, mnAmt]));
    expect(mn.invariants).toEqual([]);
  });

  it("matches statutory worked examples across tax years 2022 through 2026 for CO, CT, and MN", () => {
    const whole = makeLineMath("wholeDollar");
    for (const year of ALL_YEARS) {
      const co = calculateReturn(stateReturn("CO", year, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
      const coBase = calculateReturn(stateReturn("CO", year, "single", 150_000));
      const coAmt = stateLine(co, "DR 0104AMT");
      expect(coAmt).toBeGreaterThan(0);
      expect(co.state.totalTaxCents).toBe(sumSafeCents([coBase.state.totalTaxCents, coAmt]));

      const ct = calculateReturn(stateReturn("CT", year, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
      const ctBase = calculateReturn(stateReturn("CT", year, "single", 150_000));
      const ctAmt = stateLine(ct, "CT-6251");
      expect(ctAmt).toBeGreaterThan(0);
      expect(ct.state.totalTaxCents).toBe(sumSafeCents([ctBase.state.totalTaxCents, ctAmt]));

      const mn = calculateReturn(stateReturn("MN", year, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
      const mnBase = calculateReturn(stateReturn("MN", year, "single", 150_000));
      const mnAmt = stateLine(mn, "M1MT");
      expect(mnAmt).toBeGreaterThan(0);
      expect(mn.state.totalTaxCents).toBe(sumSafeCents([mnBase.state.totalTaxCents, mnAmt]));
    }

    const coWorked = calculateCoAmt(
      { federalAmtTaxableExcessCents: 30_000_000, coAdditionsCents: 0, coSubtractionsCents: 0, regularTaxCents: 500_000 },
      whole,
    );
    expect(coWorked.tentativeCoAmtCents).toBe(1_041_000);
    expect(coWorked.amtCents).toBe(541_000);

    const treasury = calculateReturn(
      stateReturn("CT", 2025, "single", 150000, {
        isoBargainElementCents: 15000000,
        form1099Ints: [{ id: "t", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 10000000 }],
      }),
    );
    expect(stateLine(treasury, "CT-6251")).toBeGreaterThan(0);
    expect(treasury.state.totalTaxCents).toBe(1_046_800);

    const mnWorked = calculateMnAmt(
      {
        filingStatus: "mfj",
        fedModifiedAgiCents: 20_000_000,
        isoBargainElementCents: 20_000_000,
        privateActivityBondInterestCents: 0,
        otherAmtPreferencesCents: 0,
        mnAmtItemizedDeductionCents: 0,
        regularTaxCents: 1_100_000,
      },
      whole,
      2025,
    );
    expect(mnWorked.exemptionCents).toBe(3_280_000);
    expect(mnWorked.tentativeMinimumTaxCents).toBe(2_478_600);
    expect(mnWorked.amtCents).toBe(1_378_600);
  });

  it("apportions state AMT on part-year and nonresident returns for CO (DR 0104PN), CT (CT-1040NR/PY), and MN (Schedule M1NR)", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const coPy = calculateReturn(
        stateReturn("CO", 2025, "single", 150_000, {
          isoBargainElementCents: 25_000_000,
          partYearStates: [{ state: "CO", residency, apportionmentRatio: 0.5, coSourceModifiedAmtiCents: 30_000_000 }],
        }),
      );
      const coRow = coPy.stateReturns?.find((entry) => entry.code === "CO");
      const coPyAmt = coRow?.lines.find((row) => row.line === "DR 0104AMT")?.amountCents ?? 0;
      expect(coRow?.formName).toBe("Form DR 0104PN");
      expect(coPyAmt).toBeGreaterThan(0);
      expect(coPyAmt).toBe(516_300);

      const ctFull = calculateReturn(stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
      const ctPy = calculateReturn(
        stateReturn("CT", 2025, "single", 150_000, {
          isoBargainElementCents: 25_000_000,
          partYearStates: [{ state: "CT", residency, apportionmentRatio: 0.5 }],
        }),
      );
      const ctRow = ctPy.stateReturns?.find((entry) => entry.code === "CT");
      const ctPyAmt = ctRow?.lines.find((row) => row.line === "CT-6251")?.amountCents ?? 0;
      expect(ctRow?.formName).toBe("Form CT-1040NR/PY");
      expect(ctPyAmt).toBeGreaterThan(0);
      expect(Math.abs(ctPyAmt * 2 - stateLine(ctFull, "CT-6251"))).toBeLessThanOrEqual(200);

      const mnFull = calculateReturn(stateReturn("MN", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000 }));
      const mnPy = calculateReturn(
        stateReturn("MN", 2025, "single", 150_000, {
          isoBargainElementCents: 25_000_000,
          partYearStates: [{ state: "MN", residency, apportionmentRatio: 0.5 }],
        }),
      );
      const mnRow = mnPy.stateReturns?.find((entry) => entry.code === "MN");
      const mnPyAmt = mnRow?.lines.find((row) => row.line === "M1MT")?.amountCents ?? 0;
      expect(mnRow?.formName).toBe("Minnesota Form M1 (Schedule M1NR)");
      expect(mnPyAmt).toBeGreaterThan(0);
      expect(Math.abs(mnPyAmt * 2 - stateLine(mnFull, "M1MT"))).toBeLessThanOrEqual(200);
    }
  });

  it("never blocks filing readiness on zero-AMT CO, CT, and MN returns and emits advisory warnings for priorYearAmtCreditCents", () => {
    const noAmtBlockers = (draft: TaxReturnInputDraft, result: ReturnType<typeof calculateReturn>) =>
      filingReadiness(draft, result).reasons.filter((r) => r.code.startsWith(`${draft.state}_`) || r.code.includes("AMT"));

    for (const state of ["CO", "CT", "MN"] as const) {
      for (const year of ALL_YEARS) {
        const draft = stateReturn(state, year, "single", 90_000);
        const clean = calculateReturn(draft);
        expect(noAmtBlockers(draft, clean)).toEqual([]);
        expect(clean.invariants).toEqual([]);
      }
    }

    const mn2026AmtDraft = stateReturn("MN", 2026, "single", 150_000, { isoBargainElementCents: 25_000_000 });
    const mn2026Amt = calculateReturn(mn2026AmtDraft);
    expect(mn2026Amt.state.warnings.map((w) => w.code)).not.toContain("MN_AMT_EXEMPTION_2026_ESTIMATE");

    const caPriorDraft = stateReturn("CA", 2025, "single", 120_000, { priorYearAmtCreditCents: 500_000 });
    const caPrior = calculateReturn(caPriorDraft);
    expect(caPrior.state.warnings.map((w) => w.code)).toContain("CA_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED");
    expect(noAmtBlockers(caPriorDraft, caPrior)).toEqual([]);

    const ctPriorDraft = stateReturn("CT", 2025, "single", 120_000, { priorYearAmtCreditCents: 500_000 });
    const ctPrior = calculateReturn(ctPriorDraft);
    expect(ctPrior.state.warnings.map((w) => w.code)).toContain("CT_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED");
    expect(noAmtBlockers(ctPriorDraft, ctPrior)).toEqual([]);

    const mnPriorDraft = stateReturn("MN", 2025, "single", 120_000, { priorYearAmtCreditCents: 500_000 });
    const mnPrior = calculateReturn(mnPriorDraft);
    expect(mnPrior.state.warnings.map((w) => w.code)).toContain("MN_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED");
    expect(noAmtBlockers(mnPriorDraft, mnPrior)).toEqual([]);
  });

  it("counts non-CT private activity bond income once across federal AMTI and Connecticut additions", () => {
    for (const year of ALL_YEARS) {
      for (const residency of ["resident", "part_year", "nonresident"] as const) {
        const compute = (pab: number, excluded: number) =>
          calculateReturn(
            stateReturn("CT", year, "single", 150_000, {
              isoBargainElementCents: 25_000_000,
              privateActivityBondExcludedCents: excluded,
              form1099Ints: [
                {
                  id: "ny",
                  payer: "NY",
                  state: "NY",
                  box1InterestCents: 0,
                  box8TaxExemptInterestCents: 3_000_000,
                  box9PrivateActivityBondInterestCents: pab,
                },
              ],
              form1099Divs: [
                {
                  id: "ma",
                  payer: "MA",
                  state: "MA",
                  box1aOrdinaryDividendsCents: 0,
                  exemptInterestDividendsCents: 2_000_000,
                  box13SpecifiedPrivateActivityBondInterestCents: pab,
                },
              ],
              ...(residency === "resident" ? {} : { partYearStates: [{ state: "CT", residency, apportionmentRatio: 0.5 }] }),
            }),
          );
        const baseline = compute(0, 0);
        for (const excluded of [0, 500_000]) {
          const result = compute(1_000_000, excluded);
          expect(result.federal.form6251?.privateActivityBondInterestCents).toBe(2_000_000 - excluded);
          const row = result.stateReturns?.find((entry) => entry.code === "CT") ?? result.state;
          const reference = baseline.stateReturns?.find((entry) => entry.code === "CT") ?? baseline.state;
          expect(row.lines.find((line) => line.line === "CT-6251")?.amountCents).toBeGreaterThan(0);
          expect(row.totalTaxCents).toBe(reference.totalTaxCents);
        }
      }
    }
  });

  it("includes Connecticut Schedule 1 additions (PTET and out-of-state muni interest) in Form CT-6251 AMT", () => {
    const roundDollar = (cents: number) => Math.round(cents / 100) * 100;
    const expectedCtMinTax2025 = (filingStatus: "single" | "mfj", adjustedAmtiCents: number) => {
      const baseExemption = filingStatus === "mfj" ? 13_700_000 : 8_810_000;
      const phaseoutStart = filingStatus === "mfj" ? 125_270_000 : 62_635_000;
      const bracket28Start = 23_910_000;
      const reduction = roundDollar(Math.max(0, adjustedAmtiCents - phaseoutStart) * 0.25);
      const exemption = Math.max(0, baseExemption - reduction);
      const excess = Math.max(0, adjustedAmtiCents - exemption);
      const tmt = roundDollar(Math.min(excess, bracket28Start) * 0.26 + Math.max(0, excess - bracket28Start) * 0.28);
      return Math.min(roundDollar(tmt * 0.19), roundDollar(adjustedAmtiCents * 0.055));
    };

    const baseline = calculateReturn(stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000 }));

    const ptetAddbackCents = 4_000_000;
    const ptetK1: TaxReturnInputDraft["k1s"] = [
      {
        entityName: "Nutmeg Partners LLC",
        entityType: "P",
        nonpassiveIncomeCents: 0,
        ptetElections: [{ state: "CT", entityPtetPaidCents: ptetAddbackCents, ownerCreditCents: 3_500_000 }],
      },
    ];
    const ctPtet = calculateReturn(stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000, k1s: ptetK1 }));
    expect([stateLine(ctPtet, "PTET-ADD"), stateLine(ctPtet, "CT-6251")]).toEqual([0, stateLine(baseline, "CT-6251")]);
    expect(ctPtet.invariants).toEqual([]);

    const ctOosPtet = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, {
        isoBargainElementCents: 25_000_000,
        k1s: [
          {
            entityName: "Garden State LLC",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: ptetAddbackCents, ownerCreditCents: ptetAddbackCents }],
          },
        ],
        partYearStates: [
          { state: "CT", residency: "full_year", otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 10_000_000 }] },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const ctOosRow = ctOosPtet.stateReturns?.find((r) => r.code === "CT");
    expect(ctOosRow?.lines.find((l) => l.line === "PTET-OOS-ADD")?.amountCents).toBe(ptetAddbackCents);
    expect(ctOosRow?.lines.find((l) => l.line === "CT-6251")?.amountCents ?? 0).toBeGreaterThan(0);

    const muniAddbackCents = 5_000_000;
    const outOfStateMuni = [
      { id: "m-ny", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniAddbackCents, state: "NY" },
    ];
    const ctMuni = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000, form1099Ints: outOfStateMuni }),
    );
    const ctMuniRegular = calculateReturn(stateReturn("CT", 2025, "single", 150_000, { form1099Ints: outOfStateMuni }));
    const muniFedAmti = ctMuni.federal.form6251?.amtiCents ?? 0;
    const expectedMuniMinTax = expectedCtMinTax2025("single", sumSafeCents([muniFedAmti, muniAddbackCents]));
    expect(stateLine(ctMuni, "MUNI-ADD")).toBe(muniAddbackCents);
    expect(stateLine(ctMuni, "CT-6251")).toBe(Math.max(0, sumSafeCents([expectedMuniMinTax, -ctMuniRegular.state.totalTaxCents])));
    expect(ctMuni.state.totalTaxCents).toBeGreaterThan(baseline.state.totalTaxCents);
    expect(ctMuni.invariants).toEqual([]);

    const ctInStateMuni = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, {
        isoBargainElementCents: 25_000_000,
        form1099Ints: [{ id: "m-ct", payer: "CT Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniAddbackCents, state: "CT" }],
      }),
    );
    expect(stateLine(ctInStateMuni, "MUNI-ADD")).toBe(0);
    expect(stateLine(ctInStateMuni, "CT-6251")).toBe(stateLine(baseline, "CT-6251"));

    const treasuryCents = 2_000_000;
    const combinedInts = [
      { id: "m-ny", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniAddbackCents, state: "NY" },
      { id: "t-us", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents },
    ];
    const ctCombined = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000, k1s: ptetK1, form1099Ints: combinedInts }),
    );
    const ctCombinedRegular = calculateReturn(stateReturn("CT", 2025, "single", 150_000, { k1s: ptetK1, form1099Ints: combinedInts }));
    const ctCombinedRegBeforeCredit = sumSafeCents([
      ctCombinedRegular.state.totalTaxCents,
      ctCombinedRegular.state.ptetCreditAppliedCents ?? 0,
    ]);
    const combinedFedAmti = ctCombined.federal.form6251?.amtiCents ?? 0;
    const expectedCombinedMinTax = expectedCtMinTax2025("single", sumSafeCents([combinedFedAmti, muniAddbackCents, -treasuryCents]));
    expect(stateLine(ctCombined, "CT-6251")).toBe(Math.max(0, sumSafeCents([expectedCombinedMinTax, -ctCombinedRegBeforeCredit])));
    expect(ctCombined.invariants).toEqual([]);
  });

  it("apportions Connecticut AMT with Schedule 1 additions on part-year, nonresident, and out-of-state loss returns", () => {
    const muniAddbackCents = 5_000_000;
    const outOfStateMuni = [
      { id: "m-ny", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniAddbackCents, state: "NY" },
    ];
    const ctFull = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, { isoBargainElementCents: 25_000_000, form1099Ints: outOfStateMuni }),
    );
    for (const residency of ["part_year", "nonresident"] as const) {
      const ctPy = calculateReturn(
        stateReturn("CT", 2025, "single", 150_000, {
          isoBargainElementCents: 25_000_000,
          form1099Ints: outOfStateMuni,
          partYearStates: [{ state: "CT", residency, apportionmentRatio: 0.5 }],
        }),
      );
      const ctRow = ctPy.stateReturns?.find((entry) => entry.code === "CT");
      const ctPyAmt = ctRow?.lines.find((row) => row.line === "CT-6251")?.amountCents ?? 0;
      expect(ctRow?.formName).toBe("Form CT-1040NR/PY");
      expect(ctPyAmt).toBeGreaterThan(0);
      expect(Math.abs(ctPyAmt * 2 - stateLine(ctFull, "CT-6251"))).toBeLessThanOrEqual(200);
      expect(Math.abs((ctRow?.totalTaxCents ?? 0) * 2 - ctFull.state.totalTaxCents)).toBeLessThanOrEqual(200);
    }

    const ctLossNoMuni = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, {
        isoBargainElementCents: 25_000_000,
        partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: 25_000_000 }],
      }),
    );
    const ctLossWithMuni = calculateReturn(
      stateReturn("CT", 2025, "single", 150_000, {
        isoBargainElementCents: 25_000_000,
        form1099Ints: outOfStateMuni,
        partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: 25_000_000 }],
      }),
    );
    const lossRowNoMuni = ctLossNoMuni.stateReturns?.find((entry) => entry.code === "CT");
    const lossRowWithMuni = ctLossWithMuni.stateReturns?.find((entry) => entry.code === "CT");
    expect(lossRowWithMuni?.warnings.map((w) => w.code)).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
    expect(lossRowWithMuni?.totalTaxCents).toBe(ctFull.state.totalTaxCents);
    expect(lossRowWithMuni?.totalTaxCents ?? 0).toBeGreaterThan(lossRowNoMuni?.totalTaxCents ?? 0);
  });

  it("property: Connecticut Form CT-6251 matches statutory oracle with Schedule 1 additions", () => {
    const roundDollar = (cents: number) => Math.round(cents / 100) * 100;
    runProperty({
      name: "CT_AMT_SCHEDULE_1_ADDITIONS",
      runs: 25,
      baseSeed: 0xc7_6251_25,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj"] as const),
        wages: rng.int(120_000, 260_000),
        iso: rng.int(200_000, 350_000),
        ptetAddback: rng.int(0, 60_000),
        muniAddback: rng.int(0, 60_000),
      }),
      check: ({ status, wages, iso, ptetAddback, muniAddback }) => {
        const ptetCents = ptetAddback * 100;
        const muniCents = muniAddback * 100;
        const extra: Partial<TaxReturnInputDraft> = {
          ...(ptetCents > 0
            ? {
                k1s: [
                  {
                    entityName: "Synthetic CT LLC",
                    entityType: "P",
                    nonpassiveIncomeCents: 0,
                    ptetElections: [{ state: "CT", entityPtetPaidCents: ptetCents, ownerCreditCents: 0 }],
                  },
                ],
              }
            : {}),
          ...(muniCents > 0
            ? { form1099Ints: [{ id: "m-ny", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: muniCents, state: "NY" }] }
            : {}),
        };
        const withAmt = calculateReturn(stateReturn("CT", 2025, status, wages, { ...extra, isoBargainElementCents: iso * 100 }));
        const regular = calculateReturn(stateReturn("CT", 2025, status, wages, extra));
        const noAdditions = calculateReturn(stateReturn("CT", 2025, status, wages, { isoBargainElementCents: iso * 100 }));

        const fedAmti = withAmt.federal.form6251?.amtiCents ?? 0;
        const adjustedAmti = sumSafeCents([fedAmti, muniCents]);
        const baseExemption = status === "mfj" ? 13_700_000 : 8_810_000;
        const phaseoutStart = status === "mfj" ? 125_270_000 : 62_635_000;
        const reduction = roundDollar(Math.max(0, adjustedAmti - phaseoutStart) * 0.25);
        const exemption = Math.max(0, baseExemption - reduction);
        const excess = Math.max(0, adjustedAmti - exemption);
        const tmt = roundDollar(Math.min(excess, 23_910_000) * 0.26 + Math.max(0, excess - 23_910_000) * 0.28);
        const ctMinTax = Math.min(roundDollar(tmt * 0.19), roundDollar(adjustedAmti * 0.055));
        const expectedAmt = Math.max(0, sumSafeCents([ctMinTax, -regular.state.totalTaxCents]));

        expect(stateLine(withAmt, "CT-6251")).toBe(expectedAmt);
        expect(withAmt.state.totalTaxCents).toBeGreaterThanOrEqual(noAdditions.state.totalTaxCents);
        expect(withAmt.invariants).toEqual([]);
      },
    });
  });

  it("property: CO, CT, and MN AMT are non-negative, zero without preferences, and monotone in ISO bargain element", () => {
    runProperty({
      name: "CO_CT_MN_AMT_MONOTONE",
      runs: 25,
      baseSeed: 0xc0_c7_2025,
      generate: (rng) => ({
        state: rng.pick(["CO", "CT", "MN"] as const),
        status: rng.pick(["single", "mfj"] as const),
        wages: rng.int(80_000, 300_000),
        lowIso: rng.int(0, 150_000),
        deltaIso: rng.int(0, 200_000),
      }),
      check: ({ state, status, wages, lowIso, deltaIso }) => {
        const lineId = state === "CO" ? "DR 0104AMT" : state === "CT" ? "CT-6251" : "M1MT";
        const base = calculateReturn(stateReturn(state, 2025, status, wages));
        expect(stateLine(base, lineId)).toBe(0);
        const low = calculateReturn(stateReturn(state, 2025, status, wages, { isoBargainElementCents: lowIso * 100 }));
        const high = calculateReturn(stateReturn(state, 2025, status, wages, { isoBargainElementCents: (lowIso + deltaIso) * 100 }));
        expect(stateLine(low, lineId)).toBeGreaterThanOrEqual(0);
        expect(stateLine(high, lineId)).toBeGreaterThanOrEqual(stateLine(low, lineId));
        expect(high.state.totalTaxCents).toBeGreaterThanOrEqual(low.state.totalTaxCents);
      },
    });
  });

  const coK1 = (ptet: number, credit = 0) => [
    {
      entityName: "CO",
      entityType: "P" as const,
      nonpassiveIncomeCents: 0,
      ptetElections: [{ state: "CO" as const, entityPtetPaidCents: ptet, ownerCreditCents: credit }],
    },
  ];
  const muniInt = (state: string, amt: number, pab = 0) => ({
    id: state,
    payer: state,
    state,
    box1InterestCents: 0,
    box8TaxExemptInterestCents: amt,
    ...(pab > 0 ? { box9PrivateActivityBondInterestCents: pab } : {}),
  });
  const coOracleAmt = (res: ReturnType<typeof calculateReturn>, add: number, sub = 0) => {
    const amti = Math.max(0, sumSafeCents([res.federal.form6251?.amtTaxableExcessCents ?? 0, add, -sub]));
    return Math.max(0, Math.round((amti * 0.0347) / 100) * 100 - Math.round((res.state.taxableIncomeCents * 0.044) / 100) * 100);
  };

  it("includes Colorado PTET, muni, and PAB overlap in DR 0104AMT and flags part-year sourcing", () => {
    const run = (extra: Partial<TaxReturnInputDraft>, year: TaxYear = 2025) =>
      calculateReturn(stateReturn("CO", year, "single", 150_000, { isoBargainElementCents: 25_000_000, ...extra }));
    const coRow = (r: ReturnType<typeof calculateReturn>) => r.stateReturns?.find((e) => e.code === "CO") ?? r.state;
    const [base, ptet, muni, ust] = [run({}), 4_000_000, 5_000_000, 2_000_000];
    const [coPtet, coMuni, coIn] = [
      run({ k1s: coK1(ptet, 3_500_000) }),
      run({ form1099Ints: [muniInt("NY", muni)] }),
      run({ form1099Ints: [muniInt("CO", muni)] }),
    ];
    const coAll = run({
      k1s: coK1(ptet, 3_500_000),
      form1099Ints: [muniInt("NY", muni), { id: "t", payer: "UST", box1InterestCents: 0, box3UsTreasuryInterestCents: ust }],
    });
    expect([stateLine(coPtet, "PTET-ADD"), stateLine(coPtet, "DR 0104AMT")]).toEqual([ptet, coOracleAmt(coPtet, ptet)]);
    expect([stateLine(coMuni, "MUNI-ADD"), stateLine(coMuni, "DR 0104AMT")]).toEqual([muni, coOracleAmt(coMuni, muni)]);
    expect([stateLine(coIn, "MUNI-ADD"), stateLine(coIn, "DR 0104AMT")]).toEqual([0, stateLine(base, "DR 0104AMT")]);
    expect(stateLine(coAll, "DR 0104AMT")).toBe(coOracleAmt(coAll, sumSafeCents([ptet, muni]), ust));
    expect([coPtet, coMuni, coIn, coAll].flatMap((r) => r.invariants)).toEqual([]);

    for (const year of ALL_YEARS) {
      for (const residency of ["resident", "part_year", "nonresident"] as const) {
        const partYearStates =
          residency === "resident"
            ? undefined
            : [{ state: "CO" as const, residency, apportionmentRatio: 0.5, coSourceModifiedAmtiCents: 30_000_000 }];
        const runPab = (pab: number, excluded: number) =>
          run(
            {
              privateActivityBondExcludedCents: excluded,
              form1099Ints: [muniInt("NY", 3_000_000, pab)],
              form1099Divs: [
                {
                  id: "ma",
                  payer: "MA",
                  state: "MA",
                  box1aOrdinaryDividendsCents: 0,
                  exemptInterestDividendsCents: 2_000_000,
                  box13SpecifiedPrivateActivityBondInterestCents: pab,
                },
              ],
              ...(partYearStates ? { partYearStates } : {}),
            },
            year,
          );
        const refRow = coRow(runPab(0, 0));
        for (const excluded of [0, 500_000]) {
          const res = runPab(1_000_000, excluded);
          const row = coRow(res);
          expect([res.federal.form6251?.privateActivityBondInterestCents, row.totalTaxCents]).toEqual([
            2_000_000 - excluded,
            refRow.totalTaxCents,
          ]);
          expect(row.lines.find((l) => l.line === "DR 0104AMT")?.amountCents).toBeGreaterThan(0);
        }
      }
    }
    const pyOpts = { partYearStates: [{ state: "CO" as const, residency: "part_year" as const, apportionmentRatio: 0.5 }] };
    for (const extra of [{ form1099Ints: [muniInt("NY", 5_000_000)] }, { k1s: coK1(4_000_000) }]) {
      const warns = coRow(calculateReturn(stateReturn("CO", 2025, "single", 150_000, { ...pyOpts, ...extra }))).warnings;
      expect(warns.map((w) => w.code)).toContain("CO_AMT_SOURCE_REQUIRED");
    }
  });
});
