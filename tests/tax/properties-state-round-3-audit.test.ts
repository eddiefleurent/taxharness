import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateMuniInterestSummary } from "../../src/tax/states/muni-interest.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";
import { makeDependent } from "../helpers/state-wage-return.js";

function singleW2(wagesCents: number, id = "w") {
  return { id, employer: "Employer", owner: "primary" as const, box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function child(age: number) {
  return { ...makeDependent(true), age };
}

function itemizedScheduleA() {
  return { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(22_000), realEstateTaxesCents: d(9_000), charitableCashCents: d(6_000) };
}

function muniInt(cents: number, issuer: string) {
  return { id: "muni-int", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: cents, state: issuer, bondIssuerState: issuer };
}

function muniDiv(cents: number, issuer: string) {
  return { id: "muni-div", payer: "Muni Fund", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: cents, state: issuer };
}

describe("State tax round 3 audit fixes", () => {
  it("property: Maryland CDCC uses allowed federal CDCC, not tentative credit, when federal tax is zero", () => {
    runProperty({
      name: "MD_CDCC_ALLOWED_FEDERAL",
      runs: 8,
      baseSeed: 0x4d44_4344,
      generate: (rng: SeededRng) => ({ wagesDollars: rng.pick([10_000, 11_000, 12_000]), careDollars: rng.pick([1_500, 2_500, 3_000]) }),
      check: ({ wagesDollars, careDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          state: "MD",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [singleW2(d(wagesDollars))],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(10)] },
        };
        const noCare = calculateReturn(base);
        const withCare = calculateReturn({ ...base, dependentCareExpensesCents: d(careDollars), dependentCareQualifyingPersons: 1 });
        expect(withCare.federal.childAndDependentCareCreditCents).toBe(0);
        expect(withCare.federal.form2441?.tentativeCreditCents ?? 0).toBeGreaterThan(0);
        expect(withCare.state.refundableCreditsCents ?? 0).toBe(noCare.state.refundableCreditsCents ?? 0);
      },
    });
    const exact = calculateReturn({
      taxYear: 2025,
      state: "MD",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [singleW2(d(12_000))],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(10)] },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    });
    expect(exact.federal.childAndDependentCareCreditCents).toBe(0);
    expect(exact.state.refundableCreditsCents ?? 0).toBe(0);
  });

  it("property: South Carolina EITC is uncapped in 2025 and capped at $200 in 2026", () => {
    runProperty({
      name: "SC_EITC_2026_CAP",
      runs: 12,
      baseSeed: 0x5343_4549,
      generate: (rng: SeededRng) => ({ wagesDollars: rng.int(42_000, 48_000) }),
      check: ({ wagesDollars }) => {
        const build = (taxYear: TaxYear, withEitc: boolean): TaxReturnInputDraft => ({
          taxYear,
          state: "SC",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [singleW2(d(wagesDollars))],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
          ...(withEitc
            ? {
                earnedIncomeCredit: {
                  qualifyingChildrenCount: 1,
                  allRequiredSsnsValidForEmployment: true,
                  meetsAgeAndResidencyRules: true,
                },
              }
            : {}),
        });
        for (const taxYear of [2025, 2026] as const) {
          const base = calculateReturn(build(taxYear, false));
          const withEitc = calculateReturn(build(taxYear, true));
          const baselineTax = base.state.totalTaxCents;
          const reduction = baselineTax - withEitc.state.totalTaxCents;
          const fedEitc = withEitc.federal.earnedIncomeCreditCents;
          const rawStateEitc = Math.floor((fedEitc * 125 + 50) / 100);
          const expected = taxYear >= 2026 ? Math.min(baselineTax, d(200), rawStateEitc) : Math.min(baselineTax, rawStateEitc);
          expect(reduction).toBe(expected);
          if (taxYear === 2025) expect(reduction).toBeGreaterThan(d(200));
          else expect(reduction).toBe(d(200));
        }
      },
    });
  });

  it("property: Pennsylvania Schedule SP eligibility income includes in-state municipal bond interest", () => {
    runProperty({
      name: "PA_SCHEDULE_SP_ELIGIBILITY_INCOME",
      runs: 10,
      baseSeed: 0x5041_5350,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        muniDollars: rng.pick([1_000, 2_500, 5_000, 8_000]),
      }),
      check: ({ taxYear, muniDollars }) => {
        const result = calculateReturn({
          taxYear,
          state: "PA",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [singleW2(d(8_000))],
          form1099Ints: [muniInt(d(muniDollars), "PA")],
        });
        expect(result.state.taxableIncomeCents).toBe(d(8_000));
        expect(result.state.totalTaxCents).toBe(24_560);
        expect(result.state.lines.find((row) => row.line === "SP")).toBeUndefined();
      },
    });
    const exact = calculateReturn({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [singleW2(d(8_000))],
      form1099Ints: [muniInt(d(5_000), "PA")],
    });
    expect(exact.state.totalTaxCents).toBe(24_560);
  });

  it("property: Utah taxes New Hampshire municipal bonds through 2024 and exempts them from 2025", () => {
    runProperty({
      name: "UT_NH_MUNI_RECIPROCITY_YEAR",
      runs: 12,
      baseSeed: 0x5554_4e48,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2023, 2024, 2025, 2026] as const), muniDollars: rng.int(1_000, 20_000) }),
      check: ({ taxYear, muniDollars }) => {
        const base = calculateReturn({ taxYear, state: "UT", filingStatus: "single", roundingMode: "cents", w2s: [singleW2(d(150_000))] });
        const withNh = calculateReturn({
          taxYear,
          state: "UT",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [singleW2(d(150_000))],
          form1099Ints: [muniInt(d(muniDollars), "NH")],
          form1099Divs: [muniDiv(d(muniDollars), "NH")],
        });
        const delta = withNh.state.taxableIncomeCents - base.state.taxableIncomeCents;
        const summary = stateMuniInterestSummary(
          { taxYear, form1099Ints: [muniInt(d(muniDollars), "NH")], form1099Divs: [muniDiv(d(muniDollars), "NH")] },
          "UT",
        );
        if (taxYear <= 2024) {
          expect(delta).toBe(d(muniDollars * 2));
          expect(withNh.state.totalTaxCents).toBeGreaterThan(base.state.totalTaxCents);
          expect(summary.outOfStateMuniInterestCents).toBe(d(muniDollars * 2));
        } else {
          expect(delta).toBe(0);
          expect(withNh.state.totalTaxCents).toBe(base.state.totalTaxCents);
          expect(summary.outOfStateMuniInterestCents).toBe(0);
          expect(summary.inStateExemptInterestCents).toBe(d(muniDollars * 2));
        }
      },
    });
  });

  it("property: Georgia $300 itemizer credit requires full-year residency, 183 days, or December 31 residence", () => {
    runProperty({
      name: "GA_ITEMIZER_CREDIT_PART_YEAR_ELIGIBILITY",
      runs: 12,
      baseSeed: 0x4741_4954,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        residentDays: rng.int(1, 365),
        endsOnLastDay: rng.bool(),
      }),
      check: ({ taxYear, residentDays, endsOnLastDay }) => {
        const base = {
          taxYear,
          state: "GA" as const,
          filingStatus: "single" as const,
          roundingMode: "cents" as const,
          w2s: [singleW2(d(140_000))],
          scheduleA: itemizedScheduleA(),
        };
        const fullYear = calculateReturn(base);
        const entry = endsOnLastDay
          ? {
              state: "GA" as const,
              residency: "part_year" as const,
              apportionmentRatio: 1,
              startDate: `${taxYear}-10-01`,
              endDate: `${taxYear}-12-31`,
            }
          : { state: "GA" as const, residency: "part_year" as const, apportionmentRatio: 1, residentDays };
        const partYear = calculateReturn({ ...base, partYearStates: [entry] });
        const eligible = residentDays >= 183 || endsOnLastDay;
        expect(partYear.state.totalTaxCents).toBe(eligible ? fullYear.state.totalTaxCents : fullYear.state.totalTaxCents + d(300));
        const nonresident = calculateReturn({
          ...base,
          partYearStates: [{ state: "GA", residency: "nonresident", apportionmentRatio: 1 }],
        });
        expect(nonresident.state.totalTaxCents).toBe(fullYear.state.totalTaxCents + d(300));
      },
    });
  });

  it("property: South Carolina child and dependent care credit is disallowed for married filing separately", () => {
    runProperty({
      name: "SC_CDCC_MFS_DISALLOWED",
      runs: 10,
      baseSeed: 0x5343_4d46,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2024, 2025] as const), wagesDollars: rng.int(45_000, 75_000) }),
      check: ({ taxYear, wagesDollars }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          state: "SC",
          filingStatus: "mfs",
          roundingMode: "cents",
          w2s: [singleW2(d(wagesDollars))],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
          dependentCareMfsException: true,
        };
        const mfsNoCare = calculateReturn(base);
        const mfsWithCare = calculateReturn({ ...base, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 });
        expect(mfsWithCare.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
        expect(mfsWithCare.state.totalTaxCents).toBe(mfsNoCare.state.totalTaxCents);

        const singleBase: TaxReturnInputDraft = { ...base, filingStatus: "single" };
        const singleNoCare = calculateReturn(singleBase);
        const singleWithCare = calculateReturn({ ...singleBase, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 });
        expect(singleNoCare.state.totalTaxCents - singleWithCare.state.totalTaxCents).toBe(d(210));
      },
    });
  });

  it("property: NYC part-year school tax fixed credit follows the statutory monthly Table 2 amounts", () => {
    const singleTable = [5, 10, 16, 21, 26, 31, 36, 42, 47, 52, 57, 63];
    const jointTable = [10, 21, 31, 42, 52, 63, 73, 83, 94, 104, 115, 125];
    const expectedFixed = (status: FilingStatus, months: number): number =>
      d((status === "mfj" ? jointTable : singleTable)[months - 1] ?? 0);
    runProperty({
      name: "NYC_PART_YEAR_SCHOOL_TAX_TABLE_2",
      runs: 24,
      baseSeed: 0x4e59_4332,
      generate: (rng: SeededRng) => ({ filingStatus: rng.pick<FilingStatus>(["single", "mfs", "hoh", "mfj"]), months: rng.int(1, 12) }),
      check: ({ filingStatus, months }) => {
        const result = calculateReturn({
          taxYear: 2025,
          state: "NY",
          filingStatus,
          roundingMode: "cents",
          w2s: [singleW2(d(100_000))],
          nyLocalResidency: {
            nycPartYearResident: true,
            nycMonthsResident: months,
            nycPartYearTaxableIncomeCents: d(20_000),
            useTaxCents: 0,
          },
        });
        const line = result.state.lines.find((row) => row.line === "69")?.amountCents;
        expect(line).toBe(expectedFixed(filingStatus, months));
      },
    });
    const sevenMonthSingle = calculateReturn({
      taxYear: 2025,
      state: "NY",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [singleW2(d(100_000))],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 7, nycPartYearTaxableIncomeCents: d(20_000), useTaxCents: 0 },
    });
    expect(sevenMonthSingle.state.lines.find((row) => row.line === "69")?.amountCents).toBe(d(36));
  });
});
