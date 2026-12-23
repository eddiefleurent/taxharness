import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type StateCode, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

import { makeDependent, makeWageReturn, TAX_YEARS } from "../helpers/state-wage-return.js";

describe("Northeast and Plains state credits, exemptions, and senior provisions", () => {
  it("EITC states reduce net tax by exact statutory rates when federal EIC is positive", () => {
    const eitcStates: readonly StateCode[] = ["CT", "DE", "IL", "ME", "MI", "NE", "NJ", "NY", "RI", "VA", "VT", "PA"];
    const netLiability = (r: ReturnType<typeof calculateReturn>) => r.state.totalTaxCents - (r.state.refundableCreditsCents ?? 0);
    const eitcDelta = (state: StateCode, taxYear: TaxYear, wagesCents: number) => {
      const withDep = calculateReturn(
        makeWageReturn(state, taxYear, "single", wagesCents, 0, {
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [makeDependent(true)] },
        }),
      );
      const noEic = calculateReturn(
        makeWageReturn(state, taxYear, "single", wagesCents, 0, {
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: false, meetsAgeAndResidencyRules: true },
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [makeDependent(true)] },
        }),
      );
      return { withDep, noEic, delta: netLiability(noEic) - netLiability(withDep) };
    };

    const holdouts: readonly [StateCode, TaxYear, number][] = [
      ["CT", 2022, 154_920],
      ["IL", 2022, 67_194],
      ["MI", 2022, 22_398],
      ["RI", 2022, 55_995],
      ["PA", 2022, 0],
      ["CT", 2023, 159_800],
      ["IL", 2023, 79_900],
      ["MI", 2023, 119_850],
      ["RI", 2023, 63_920],
      ["ME", 2025, 108_200],
      ["NE", 2025, 43_280],
      ["NJ", 2025, 173_120],
      ["NY", 2025, 125_340],
      ["PA", 2025, 43_280],
      ["VT", 2025, 164_464],
      ["VA", 2025, 62_660],
      ["DE", 2025, 26_900],
    ];
    for (const [state, year, expectedDelta] of holdouts) {
      expect(eitcDelta(state, year, d(18_000)).delta).toBe(expectedDelta);
    }

    const refundableStates = new Set<StateCode>(["CT", "IL", "ME", "MI", "NE", "NJ", "NY", "RI", "VT"]);
    for (const state of eitcStates) {
      runProperty({
        name: `EITC_${state}`,
        runs: 12,
        baseSeed: 0x4549_5443 + state.charCodeAt(0) * 17 + state.charCodeAt(1),
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          wagesCents: rng.int(state === "VA" ? 22_000 : 12_000, state === "VA" ? 28_000 : 24_000) * 100,
        }),
        check: ({ taxYear, wagesCents }) => {
          const { withDep, noEic, delta } = eitcDelta(state, taxYear, wagesCents);
          const fedEic = withDep.federal.earnedIncomeCreditCents ?? 0;
          expect(fedEic).toBeGreaterThan(0);
          expect(noEic.federal.earnedIncomeCreditCents).toBe(0);
          expect(withDep.state.taxableIncomeCents).toBe(noEic.state.taxableIncomeCents);
          if (state === "PA" && taxYear < 2025) {
            expect(delta).toBe(0);
          } else {
            expect(delta).toBeGreaterThan(0);
            expect(delta).toBeLessThanOrEqual(fedEic + (state === "CT" && taxYear >= 2025 ? d(250) : 0));
            if ((refundableStates.has(state) || (state === "PA" && taxYear >= 2025)) && delta > netLiability(noEic)) {
              expect(netLiability(withDep)).toBeLessThan(0);
              expect(withDep.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);
            }
          }
        },
      });
    }
  });

  it("CDCC states reduce or hold non-increasing tax when federal CDCC is claimed", () => {
    const cdccStates: readonly StateCode[] = ["DE", "ME", "NE", "NJ", "NY", "PA", "RI", "VA", "VT", "WV"];
    for (const state of cdccStates) {
      runProperty({
        name: `CDCC_${state}`,
        runs: 10,
        baseSeed: 0x4344_4343 + state.charCodeAt(0) * 19 + state.charCodeAt(1),
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          primaryWagesCents: rng.int(35_000, 75_000) * 100,
          spouseWagesCents: rng.int(25_000, 50_000) * 100,
        }),
        check: ({ taxYear, primaryWagesCents, spouseWagesCents }) => {
          const base = calculateReturn(
            makeWageReturn(state, taxYear, "mfj", primaryWagesCents, spouseWagesCents, {
              federalDependentCredits: {
                primaryTin: "work_ssn",
                spouseTin: "work_ssn",
                specialSituations: false,
                dependents: [makeDependent(true)],
              },
            }),
          );
          const withCare = calculateReturn(
            makeWageReturn(state, taxYear, "mfj", primaryWagesCents, spouseWagesCents, {
              federalDependentCredits: {
                primaryTin: "work_ssn",
                spouseTin: "work_ssn",
                specialSituations: false,
                dependents: [makeDependent(true)],
              },
              dependentCareExpensesCents: d(3_000),
              dependentCareQualifyingPersons: 1,
            }),
          );
          expect(withCare.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
          const net = (r: ReturnType<typeof calculateReturn>) => r.state.totalTaxCents - (r.state.refundableCreditsCents ?? 0);
          if (state === "WV" && taxYear < 2024) {
            expect(net(withCare)).toBe(net(base));
          } else {
            expect(net(withCare)).toBeLessThan(net(base));
          }
        },
      });
    }
  });

  it("senior age-65+ provisions never increase state tax across senior-adjusting states", () => {
    const seniorStates: readonly StateCode[] = ["DE", "IL", "ME", "MI", "NE", "NJ", "VA", "VT", "WV"];
    for (const state of seniorStates) {
      runProperty({
        name: `SENIOR_${state}`,
        runs: 12,
        baseSeed: 0x5345_4e52 + state.charCodeAt(0) * 23 + state.charCodeAt(1),
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
          wagesCents: rng.int(25_000, 120_000) * 100,
        }),
        check: ({ taxYear, filingStatus, wagesCents }) => {
          const nonSenior = calculateReturn(makeWageReturn(state, taxYear, filingStatus, wagesCents)).state;
          const senior = calculateReturn(
            makeWageReturn(state, taxYear, filingStatus, wagesCents, 0, {
              obbbDeductions: {
                primaryAge65OrOlder: true,
                spouseAge65OrOlder: filingStatus === "mfj",
                qualifiedTipsCents: 0,
                qualifiedOvertimeCents: 0,
                qualifiedAutoLoanInterestCents: 0,
                nonItemizerCharitableCashCents: 0,
              },
            }),
          ).state;
          expect(senior.totalTaxCents).toBeLessThanOrEqual(nonSenior.totalTaxCents);
        },
      });
    }
  });

  it("VA, NJ, WV, NY, NE, ME dependent exemptions and credits reduce state tax", () => {
    const depStates: readonly StateCode[] = ["VA", "NJ", "WV", "NY", "NE", "ME"];
    for (const state of depStates) {
      runProperty({
        name: `DEP_${state}`,
        runs: 12,
        baseSeed: 0x4445_5053 + state.charCodeAt(0) * 29 + state.charCodeAt(1),
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.int(35_000, state === "ME" ? 74_000 : 140_000) * 100,
        }),
        check: ({ taxYear, filingStatus, wagesCents }) => {
          const noDep = calculateReturn(makeWageReturn(state, taxYear, filingStatus, wagesCents)).state;
          const oneDep = calculateReturn(
            makeWageReturn(state, taxYear, filingStatus, wagesCents, 0, {
              federalDependentCredits: {
                primaryTin: "work_ssn",
                ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
                specialSituations: false,
                dependents: [makeDependent(true)],
              },
            }),
          ).state;
          expect(oneDep.totalTaxCents).toBeLessThan(noDep.totalTaxCents);
        },
      });
    }
  });

  it("ND marriage penalty credit, VA spouse tax adjustment, DE combined separate, and DC split reduce dual-earner MFJ tax", () => {
    const dualEarnerStates = ["ND", "VA", "DE", "DC"] as const;
    runProperty({
      name: "DUAL_EARNER_MFJ_BENEFIT",
      runs: 15,
      baseSeed: 0x4d46_4a32,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        primaryWagesCents: rng.int(65_000, 150_000) * 100,
        spouseWagesCents: rng.int(45_000, 120_000) * 100,
      }),
      check: ({ taxYear, primaryWagesCents, spouseWagesCents }) => {
        const totalWages = primaryWagesCents + spouseWagesCents;
        for (const state of dualEarnerStates) {
          const singleEarner = calculateReturn(makeWageReturn(state, taxYear, "mfj", totalWages, 0)).state;
          const dualEarner = calculateReturn(makeWageReturn(state, taxYear, "mfj", primaryWagesCents, spouseWagesCents)).state;
          expect(dualEarner.totalTaxCents).toBeLessThanOrEqual(singleEarner.totalTaxCents);
          if (state === "VA") {
            expect(singleEarner.totalTaxCents - dualEarner.totalTaxCents).toBeLessThanOrEqual(d(259));
          }
          if (state === "ND") {
            expect(singleEarner.totalTaxCents - dualEarner.totalTaxCents).toBeLessThanOrEqual(d(325));
          }
        }
      },
    });

    runProperty({
      name: "DUAL_EARNER_MFJ_SELF_EMPLOYMENT",
      runs: 12,
      baseSeed: 0x4d46_4a53,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        primaryWagesCents: rng.int(45_000, 75_000) * 100,
        seProfitCents: rng.int(35_000, 65_000) * 100,
      }),
      check: ({ taxYear, primaryWagesCents, seProfitCents }) => {
        const nec = (owner: "primary" | "spouse") => [
          { id: `nec-${owner}`, payer: "Client", owner, box1NonemployeeCompensationCents: seProfitCents, box4FedWithheldCents: 0 },
        ];
        for (const state of dualEarnerStates) {
          const singleEarnerSe = calculateReturn(
            makeWageReturn(state, taxYear, "mfj", primaryWagesCents, 0, { form1099Necs: nec("primary") }),
          );
          const dualEarnerSe = calculateReturn(
            makeWageReturn(state, taxYear, "mfj", primaryWagesCents, 0, { form1099Necs: nec("spouse") }),
          );
          expect(dualEarnerSe.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
          expect(dualEarnerSe.federal.agiCents).toBe(singleEarnerSe.federal.agiCents);
          expect(dualEarnerSe.state.totalTaxCents).toBeLessThanOrEqual(singleEarnerSe.state.totalTaxCents);
        }
      },
    });

    for (const state of dualEarnerStates) {
      expect(calculateReturn(makeWageReturn(state, 2025, "mfj", 0, 0)).state.totalTaxCents).toBe(0);
      const singleEarner = calculateReturn(makeWageReturn(state, 2025, "mfj", d(120_000), 0)).state;
      const zeroSpouseW2 = calculateReturn(
        makeWageReturn(state, 2025, "mfj", d(120_000), 0, {
          w2s: [
            ...makeWageReturn(state, 2025, "mfj", d(120_000), 0).w2s!,
            {
              id: "w2-spouse-0",
              employer: "Spouse",
              owner: "spouse",
              box1WagesCents: 0,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
              state,
            },
          ],
        }),
      ).state;
      expect(zeroSpouseW2.totalTaxCents).toBe(singleEarner.totalTaxCents);
      const interestOnly = calculateReturn({
        taxYear: 2025,
        filingStatus: "mfj",
        state,
        roundingMode: "cents",
        form1099Ints: [
          { id: "int-1", payer: "Bank", box1InterestCents: d(120_000), box3UsTreasuryInterestCents: 0, box4FedWithheldCents: 0 },
        ],
      }).state;
      expect(interestOnly.totalTaxCents).toBe(singleEarner.totalTaxCents);
    }
  });
});
