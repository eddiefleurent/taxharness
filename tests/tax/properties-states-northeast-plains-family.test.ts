import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

import { makeDependent, makeWageReturn, TAX_YEARS } from "../helpers/state-wage-return.js";

describe("State family credits and Pennsylvania tax forgiveness", () => {
  it("PA Schedule SP forgives 100% of tax below statutory threshold", () => {
    runProperty({
      name: "PA_SCHEDULE_SP",
      runs: 15,
      baseSeed: 0x5041_5350,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj"] as const),
        deps: rng.int(0, 2),
      }),
      check: ({ taxYear, filingStatus, deps }) => {
        const threshold = (filingStatus === "mfj" ? 13_000 : 6_500) + deps * 9_500;
        const dependents = Array.from({ length: deps }, () => makeDependent(true));
        const res = calculateReturn(
          makeWageReturn("PA", taxYear, filingStatus, d(threshold - 500), 0, {
            federalDependentCredits: {
              primaryTin: "work_ssn",
              ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
              specialSituations: false,
              dependents,
            },
          }),
        ).state;
        expect(res.totalTaxCents).toBe(0);
      },
    });
  });

  it("enforces exact 2022–2024 statutory EITC, CDCC, and warning rules across ME, CT, IL, RI, MI, WV, PA", () => {
    runProperty({
      name: "STATUTORY_YEAR_RATES",
      runs: 10,
      baseSeed: 0x5952_4731,
      generate: (rng: SeededRng) => ({ wagesCents: rng.int(14_000, 22_000) * 100 }),
      check: ({ wagesCents }) => {
        const withChild = (state: StateCode, taxYear: TaxYear) =>
          calculateReturn(
            makeWageReturn(state, taxYear, "single", wagesCents, 0, {
              earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
              federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [makeDependent(true)] },
            }),
          );
        const noChild = (state: StateCode, taxYear: TaxYear) =>
          calculateReturn(
            makeWageReturn(state, taxYear, "single", d(10_000), 0, {
              earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
            }),
          );
        const lineAmount = (res: ReturnType<typeof calculateReturn>, line: string) =>
          res.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;

        const meChildless = noChild("ME", 2024);
        const meWithChild = withChild("ME", 2024);
        expect(meChildless.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
        expect(lineAmount(meChildless, "25a") / meChildless.federal.earnedIncomeCreditCents).toBeGreaterThan(0.49);
        expect(lineAmount(meWithChild, "25a") / meWithChild.federal.earnedIncomeCreditCents).toBeLessThan(0.26);

        const ct2024 = withChild("CT", 2024);
        const ct2025 = withChild("CT", 2025);
        expect(lineAmount(ct2025, "20a")).toBeGreaterThan(lineAmount(ct2024, "20a"));

        const il2024 = withChild("IL", 2024);
        expect(il2024.state.warnings.some((w) => w.code === "IL_CHILD_TAX_CREDIT_UNDER_12")).toBe(true);

        const ri2022 = withChild("RI", 2022);
        const ri2023 = withChild("RI", 2023);
        const ri2024 = withChild("RI", 2024);
        expect(lineAmount(ri2023, "14b") / ri2023.federal.earnedIncomeCreditCents).toBeCloseTo(
          lineAmount(ri2022, "14b") / ri2022.federal.earnedIncomeCreditCents,
          4,
        );
        expect(lineAmount(ri2024, "14b") / ri2024.federal.earnedIncomeCreditCents).toBeGreaterThan(
          lineAmount(ri2023, "14b") / ri2023.federal.earnedIncomeCreditCents,
        );

        const netTax = (s: { totalTaxCents: number; refundableCreditsCents?: number }) => s.totalTaxCents - (s.refundableCreditsCents ?? 0);
        const mi2022 = withChild("MI", 2022);
        const mi2023 = withChild("MI", 2023);
        expect(netTax(mi2023.state)).toBeLessThan(netTax(mi2022.state));
      },
    });

    const miSe = calculateReturn({
      taxYear: 2024,
      filingStatus: "single",
      state: "MI",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(60_000),
    });
    expect(miSe.state.taxableIncomeCents).toBe(d(60_000 - 5_600));

    const miSenior = calculateReturn(
      makeWageReturn("MI", 2024, "single", d(50_000), 0, {
        obbbDeductions: {
          primaryAge65OrOlder: true,
          spouseAge65OrOlder: false,
          qualifiedTipsCents: 0,
          qualifiedOvertimeCents: 0,
          qualifiedAutoLoanInterestCents: 0,
          nonItemizerCharitableCashCents: 0,
        },
      }),
    );
    expect(miSenior.state.taxableIncomeCents).toBe(d(50_000 - 5_600));
    expect(miSenior.state.warnings.some((w) => w.code === "MI_SENIOR_DEDUCTION_BIRTH_YEAR")).toBe(true);

    const careOverrides = {
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        spouseTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [makeDependent(true)],
      },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    };
    const noCareOverrides = { federalDependentCredits: careOverrides.federalDependentCredits };
    expect(
      calculateReturn(makeWageReturn("WV", 2023, "mfj", d(45_000), d(35_000), careOverrides)).state.lines.find((l) => l.line === "9")
        ?.amountCents,
    ).toBe(0);
    expect(
      calculateReturn(makeWageReturn("WV", 2024, "mfj", d(45_000), d(35_000), careOverrides)).state.lines.find((l) => l.line === "9")
        ?.amountCents,
    ).toBe(30_000);

    const pa2022 = calculateReturn(makeWageReturn("PA", 2022, "mfj", d(45_000), d(35_000), careOverrides));
    const pa2022NoCare = calculateReturn(makeWageReturn("PA", 2022, "mfj", d(45_000), d(35_000), noCareOverrides));
    expect(pa2022NoCare.state.totalTaxCents - pa2022.state.totalTaxCents).toBe(18_000);
    const pa2024 = calculateReturn(makeWageReturn("PA", 2024, "mfj", d(45_000), d(35_000), careOverrides));
    const pa2024NoCare = calculateReturn(makeWageReturn("PA", 2024, "mfj", d(45_000), d(35_000), noCareOverrides));
    expect(pa2024NoCare.state.totalTaxCents - pa2024.state.totalTaxCents).toBe(60_000);
  });

  it("computes refundable state CDCCs (NY, NE) from tentative Form 2441 credit when federal tax is $0", () => {
    for (const state of ["NY", "NE"] as const) {
      const base = calculateReturn(
        makeWageReturn(state, 2024, "mfj", d(18_000), d(10_000), {
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: false,
            dependents: [makeDependent(true)],
          },
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        }),
      );
      const withCare = calculateReturn(
        makeWageReturn(state, 2024, "mfj", d(18_000), d(10_000), {
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: false,
            dependents: [makeDependent(true)],
          },
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
          dependentCareExpensesCents: d(3_000),
          dependentCareQualifyingPersons: 1,
        }),
      );
      expect(withCare.federal.childAndDependentCareCreditCents).toBe(0);
      expect(withCare.state.totalTaxCents - (withCare.state.refundableCreditsCents ?? 0)).toBeLessThan(
        base.state.totalTaxCents - (base.state.refundableCreditsCents ?? 0),
      );
    }

    const meWithCare = calculateReturn(
      makeWageReturn("ME", 2024, "mfj", d(35_000), d(15_000), {
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [makeDependent(true), makeDependent(true)],
        },
        earnedIncomeCredit: { qualifyingChildrenCount: 2, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        dependentCareExpensesCents: d(6_000),
        dependentCareQualifyingPersons: 2,
      }),
    );
    const meCareLine = meWithCare.state.lines.find((l) => l.line === "25b")?.amountCents ?? 0;
    expect(meCareLine).toBeGreaterThan(0);
    expect(meCareLine).toBeLessThanOrEqual(d(300));
  });

  it("uses EITC qualifyingChildrenCount (not under-17 count) for Maine 25% vs 50% EITC rate", () => {
    runProperty({
      name: "ME_EITC_17YO_QUALIFYING_CHILD",
      runs: 10,
      baseSeed: 0x4d45_3137,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick(TAX_YEARS), wagesCents: rng.int(14_000, 22_000) * 100 }),
      check: ({ taxYear, wagesCents }) => {
        const olderChild = calculateReturn(
          makeWageReturn("ME", taxYear, "single", wagesCents, 0, {
            earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
            federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [makeDependent(false)] },
          }),
        );
        const youngerChild = calculateReturn(
          makeWageReturn("ME", taxYear, "single", wagesCents, 0, {
            earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
            federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [makeDependent(true)] },
          }),
        );
        expect(olderChild.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
        const olderLine = olderChild.state.lines.find((entry) => entry.line === "25a")?.amountCents ?? 0;
        const youngerLine = youngerChild.state.lines.find((entry) => entry.line === "25a")?.amountCents ?? 0;
        expect(olderLine).toBe(youngerLine);
        expect(olderLine / olderChild.federal.earnedIncomeCreditCents).toBeLessThan(0.26);
      },
    });
  });

  it("uses allowed federal CDCC (not tentative CDCC) for Nebraska nonrefundable CDCC above $29,000 AGI", () => {
    runProperty({
      name: "NE_CDCC_ABOVE_29K_USES_ALLOWED",
      runs: 10,
      baseSeed: 0x4e45_3330,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2025, 2026] as const), careExpensesCents: rng.int(1_500, 3_000) * 100 }),
      check: ({ taxYear, careExpensesCents }) => {
        const base = calculateReturn(
          makeWageReturn("NE", taxYear, "mfj", d(18_000), d(12_000), {
            federalDependentCredits: {
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              specialSituations: false,
              dependents: [makeDependent(true)],
            },
            earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
          }),
        );
        const withCare = calculateReturn(
          makeWageReturn("NE", taxYear, "mfj", d(18_000), d(12_000), {
            federalDependentCredits: {
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              specialSituations: false,
              dependents: [makeDependent(true)],
            },
            earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
            dependentCareExpensesCents: careExpensesCents,
            dependentCareQualifyingPersons: 1,
          }),
        );
        expect(withCare.federal.agiCents).toBe(d(30_000));
        expect(withCare.federal.taxableIncomeCents).toBe(0);
        expect(withCare.federal.childAndDependentCareCreditCents).toBe(0);
        expect(withCare.state.totalTaxCents).toBe(base.state.totalTaxCents);
      },
    });
  });
});
