import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";
import { makeDependent, makeWageReturn, TAX_YEARS } from "../helpers/state-wage-return.js";

function pension1099R(id: string, owner: "primary" | "spouse", grossCents: number, taxableCents: number, iraSepSimple: boolean) {
  return {
    id,
    payer: "Synthetic Pension Trust",
    box1GrossDistributionCents: grossCents,
    box2aTaxableAmountCents: taxableCents,
    box7DistributionCode: "7",
    iraSepSimple,
    owner,
  };
}

function retireeReturn(
  state: "LA" | "KY",
  taxYear: 2024 | 2025 | 2026,
  filingStatus: "single" | "mfj",
  primaryAge: number,
  spouseAge?: number,
) {
  return calculateReturn({
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    primaryAge,
    ...(spouseAge === undefined ? {} : { spouseAge }),
    form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(2_000) }],
    form1099Rs: [
      pension1099R("r-pension", "primary", d(45_000), d(45_000), false),
      pension1099R("r-ira", filingStatus === "mfj" ? "spouse" : "primary", d(15_000), d(15_000), true),
    ],
  } as TaxReturnInputDraft);
}

describe("Kentucky pension exclusion and itemized deductions", () => {
  it("excludes taxable retirement income up to $31,110 per taxpayer regardless of age", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "KY",
      roundingMode: "cents",
      primaryAge: 45,
      form1099Rs: [pension1099R("r-pension", "primary", d(45_000), d(45_000), false)],
    });
    expect(res.state.taxableIncomeCents).toBe(d(45_000 - 31_110 - 3_270));
    expect(res.state.totalTaxCents).toBe(d(424.8));
  });

  it("gives MFJ spouses separate pension exclusions capped by each spouse's own retirement income", () => {
    const res = retireeReturn("KY", 2025, "mfj", 66, 65);
    expect(res.state.taxableIncomeCents).toBe(d(2_000 + 45_000 - 31_110 - 3_270 - 1_000));
    expect(res.state.totalTaxCents).toBe(d(11_620 * 0.04 - 80));
  });

  it("does not exclude gross distributions whose taxable amount is zero", () => {
    const excluded = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "KY",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: d(20_000), box2FedWithheldCents: 0 }],
      form1099Rs: [pension1099R("r-pension", "primary", d(45_000), 0, false)],
    });
    expect(excluded.federal.agiCents).toBe(d(20_000));
    expect(excluded.state.taxableIncomeCents).toBe(d(20_000 - 3_270));
  });

  it("allows Kentucky Schedule A itemized deductions of mortgage interest and contributions instead of the standard deduction", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "KY",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: d(140_000), box2FedWithheldCents: 0 }],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: d(22_000),
        realEstateTaxesCents: d(9_000),
        charitableCashCents: d(6_000),
      },
    });
    expect(res.state.taxableIncomeCents).toBe(d(140_000 - 28_000));
    expect(res.state.totalTaxCents).toBe(d(4_480));
  });

  it("keeps the standard deduction when it exceeds Kentucky itemized deductions and ignores real-estate taxes", () => {
    runProperty({
      name: "KY_ITEMIZED_VS_STANDARD",
      runs: 15,
      baseSeed: 0x4b59_4954,
      generate: (rng: SeededRng) => ({
        wagesCents: rng.int(60_000, 160_000) * 100,
        mortgageCents: rng.int(0, 30_000) * 100,
        charityCents: rng.int(0, 10_000) * 100,
        realEstateCents: rng.int(0, 15_000) * 100,
      }),
      check: ({ wagesCents, mortgageCents, charityCents, realEstateCents }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "KY",
          roundingMode: "cents",
          w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            mortgageInterestCents: mortgageCents,
            realEstateTaxesCents: realEstateCents,
            charitableCashCents: charityCents,
          },
        });
        const expectedDeduction = Math.max(d(3_270), mortgageCents + charityCents);
        expect(res.state.taxableIncomeCents).toBe(Math.max(0, wagesCents - expectedDeduction));
      },
    });
  });

  it("applies the 2026 Kentucky rate reduction", () => {
    const wages2025 = makeWageReturn("KY", 2025, "single", d(50_000));
    const wages2026 = makeWageReturn("KY", 2026, "single", d(50_000));
    expect(calculateReturn(wages2025).state.totalTaxCents).toBe(d(1_869.2));
    expect(calculateReturn(wages2026).state.totalTaxCents).toBe(163_240);
  });
});

describe("Louisiana retirement income exemption", () => {
  it("excludes up to $12,000 of retirement income for a 2025 taxpayer age 65 or older", () => {
    const res = retireeReturn("LA", 2025, "single", 66);
    expect(res.state.taxableIncomeCents).toBe(d(62_000 - 12_500 - 12_000));
    expect(res.state.totalTaxCents).toBe(d(1_125));
  });

  it("excludes up to $12,000 per spouse on a 2025 MFJ return when both spouses are 65 or older", () => {
    const res = retireeReturn("LA", 2025, "mfj", 66, 65);
    expect(res.state.taxableIncomeCents).toBe(d(62_000 - 25_000 - 24_000));
    expect(res.state.totalTaxCents).toBe(d(390));
  });

  it("does not grant the spouse exclusion when only one MFJ spouse is 65 or older", () => {
    const res = retireeReturn("LA", 2025, "mfj", 66, 60);
    expect(res.state.taxableIncomeCents).toBe(d(62_000 - 25_000 - 12_000));
    expect(res.state.totalTaxCents).toBe(d(750));
  });

  it("grants no retirement exemption under age 65", () => {
    const res = retireeReturn("LA", 2025, "single", 60);
    expect(res.state.taxableIncomeCents).toBe(d(62_000 - 12_500));
    expect(res.state.totalTaxCents).toBe(d(1_485));
  });

  it("uses the $6,000 pre-2025 exemption cap and the indexed $12,324 cap in 2026", () => {
    const res2024 = retireeReturn("LA", 2024, "single", 66);
    expect(res2024.state.taxableIncomeCents).toBe(d(62_000 - 4_500 - 1_000 - 6_000));
    const res2026 = retireeReturn("LA", 2026, "single", 66);
    expect(res2026.state.taxableIncomeCents).toBe(d(62_000 - 12_838 - 12_324));
  });

  it("does not grant a QSS spouse retirement exemption for a deceased spouse's income", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      state: "LA",
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 70,
      form1099Rs: [pension1099R("r-pension", "spouse", d(30_000), d(30_000), false)],
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: d(20_000), box2FedWithheldCents: 0 }],
    });
    expect(res.federal.agiCents).toBe(d(20_000));
    expect(res.state.taxableIncomeCents).toBe(0);
  });
});

describe("Pennsylvania Schedule SP tax forgiveness claimant tables", () => {
  const twoDependents = { primaryTin: "work_ssn" as const, dependents: [makeDependent(true), makeDependent(true)] };

  it("uses the married claimant table for married filing separately", () => {
    const res = calculateReturn(makeWageReturn("PA", 2025, "mfs", d(28_000), 0, { federalDependentCredits: twoDependents }));
    expect(res.state.totalTaxCents).toBe(0);
    expect(res.state.warnings.some((w) => w.code === "PA_SP_MFS_SPOUSE_INCOME_REVIEW")).toBe(true);
  });

  it("uses the unmarried claimant table for single filers at the same income", () => {
    const res = calculateReturn(makeWageReturn("PA", 2025, "single", d(28_000), 0, { federalDependentCredits: twoDependents }));
    expect(res.state.totalTaxCents).toBe(85_960);
  });

  it("uses the unmarried claimant table for a qualifying surviving spouse", () => {
    const res = calculateReturn(
      makeWageReturn("PA", 2025, "mfj", d(28_000), 0, { qualifyingSurvivingSpouse: true, federalDependentCredits: twoDependents }),
    );
    expect(res.state.totalTaxCents).toBe(85_960);
  });

  it("forgives all tax for an MFJ couple below the married threshold", () => {
    const res = calculateReturn(
      makeWageReturn("PA", 2025, "mfj", d(28_000), 0, { federalDependentCredits: { ...twoDependents, spouseTin: "work_ssn" as const } }),
    );
    expect(res.state.totalTaxCents).toBe(0);
  });

  it("phases out forgiveness by ten percent per $250 above the threshold", () => {
    runProperty({
      name: "PA_SP_PHASEOUT",
      runs: 12,
      baseSeed: 0x5041_5350,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick(TAX_YEARS), excessDollars: rng.int(250, 2_250) }),
      check: ({ taxYear, excessDollars }) => {
        const threshold = 6_500;
        const res = calculateReturn(makeWageReturn("PA", taxYear, "single", d(threshold + excessDollars)));
        const taxBeforeForgiveness = Math.round((threshold + excessDollars) * 100 * 0.0307);
        const steps = Math.ceil(excessDollars / 250);
        const pct = Math.max(0, 100 - 10 * steps);
        expect(Math.abs(res.state.totalTaxCents - Math.round((taxBeforeForgiveness * (100 - pct)) / 100))).toBeLessThanOrEqual(1);
      },
    });
  });
});

describe("South Carolina printed tax table", () => {
  it("taxes a $50,000 SC taxable income at the printed SC1040TT amount", () => {
    const res = calculateReturn(makeWageReturn("SC", 2025, "single", d(65_000)));
    expect(res.state.taxableIncomeCents).toBe(d(50_000));
    expect(res.state.totalTaxCents).toBe(d(2_361));
  });

  it("subtracts taxable Social Security benefits from the SC income base", () => {
    const withSs = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "SC",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
    });
    const withoutSs = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "SC",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }],
    });
    expect(withSs.federal.agiCents).toBeGreaterThan(withoutSs.federal.agiCents);
    expect(withSs.state.taxableIncomeCents).toBe(withoutSs.state.taxableIncomeCents);
  });

  it("does not treat a deceased spouse's wages as living-spouse earnings for a qualifying surviving spouse", () => {
    const qssBase = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      qualifyingSurvivingSpouse: true,
      state: "SC" as const,
      roundingMode: "cents" as const,
      w2s: [{ id: "w", employer: "E", owner: "primary" as const, box1WagesCents: d(65_000), box2FedWithheldCents: 0 }],
    };
    const withoutSpouseWages = calculateReturn(qssBase);
    const withSpouseWages = calculateReturn({
      ...qssBase,
      w2s: [...qssBase.w2s, { id: "w2", employer: "E", owner: "spouse" as const, box1WagesCents: d(45_000), box2FedWithheldCents: 0 }],
    });
    expect(withSpouseWages.federal.agiCents).toBe(withoutSpouseWages.federal.agiCents);
    expect(withSpouseWages.state.totalTaxCents).toBe(withoutSpouseWages.state.totalTaxCents);
  });
});

describe("Indiana exemptions and rates", () => {
  it("warns that county income tax is not included", () => {
    const res = calculateReturn(makeWageReturn("IN", 2025, "single", d(50_000)));
    expect(res.state.warnings.some((warning) => warning.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(true);
  });

  it("applies the 3.00% 2025 rate and the 2.95% 2026 rate after the $1,000 personal exemption", () => {
    expect(calculateReturn(makeWageReturn("IN", 2025, "single", d(50_000))).state.totalTaxCents).toBe(d(1_470));
    expect(calculateReturn(makeWageReturn("IN", 2026, "single", d(50_000))).state.totalTaxCents).toBe(144_550);
  });

  it("grants the additional $1,500 exemption for a dependent child under 19", () => {
    const res = calculateReturn(
      makeWageReturn("IN", 2025, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeDependent(true)] },
      }),
    );
    expect(res.state.taxableIncomeCents).toBe(d(50_000 - 1_000 - 1_000 - 1_500));
    expect(res.state.totalTaxCents).toBe(d(1_395));
  });

  it("does not grant the additional child exemption to a dependent age 19 or older who is not a student", () => {
    runProperty({
      name: "IN_CHILD_EXEMPTION_AGE",
      runs: 10,
      baseSeed: 0x494e_4348,
      generate: (rng: SeededRng) => ({ age: rng.int(19, 40) }),
      check: ({ age }) => {
        const res = calculateReturn(
          makeWageReturn("IN", 2025, "single", d(50_000), 0, {
            federalDependentCredits: {
              primaryTin: "work_ssn",
              dependents: [{ ...makeDependent(false), age, qualifyingChildUnder17: false }],
            },
          }),
        );
        expect(res.state.taxableIncomeCents).toBe(d(50_000 - 1_000 - 1_000));
      },
    });
  });

  it("adds $3,000 to the $1,500 child exemption for an eligible adopted child (Schedule 3 lines 3 and 6)", () => {
    const standardChild = calculateReturn(
      makeWageReturn("IN", 2025, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeDependent(true)] },
      }),
    );
    const adoptedChild = calculateReturn(
      makeWageReturn("IN", 2025, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ ...makeDependent(true), adoptedInTaxYear: true }] },
      }),
    );
    expect(standardChild.state.taxableIncomeCents - adoptedChild.state.taxableIncomeCents).toBe(d(3_000));
    expect(adoptedChild.state.taxableIncomeCents).toBe(d(50_000 - 1_000 - 1_000 - 1_500 - 3_000));
    expect(adoptedChild.state.totalTaxCents).toBe(d(1_305));

    const ineligibleAdult = calculateReturn(
      makeWageReturn("IN", 2025, "single", d(50_000), 0, {
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [{ ...makeDependent(false), age: 25, qualifyingChildUnder17: false, adoptedInTaxYear: true }],
        },
      }),
    );
    expect(ineligibleAdult.state.taxableIncomeCents).toBe(d(50_000 - 1_000 - 1_000));
  });

  it("applies the homeowner property tax deduction on Form IT-40PNR for part-year residents only", () => {
    const base = makeWageReturn("IN", 2025, "single", d(80_000), 0, { scheduleA: { realEstateTaxesCents: d(4_000) } });
    const partYear = calculateReturn({ ...base, partYearStates: [{ state: "IN", residency: "part_year", apportionmentRatio: 0.5 }] });
    const nonresident = calculateReturn({ ...base, partYearStates: [{ state: "IN", residency: "nonresident", apportionmentRatio: 0.5 }] });
    const pyState = partYear.stateReturns!.find((row) => row.code === "IN")!;
    const nrState = nonresident.stateReturns!.find((row) => row.code === "IN")!;
    expect(pyState.lines.find((line) => line.line === "Sch C 2")?.amountCents).toBe(d(2_500));
    expect(nrState.lines.find((line) => line.line === "Sch C 2")).toBeUndefined();
    expect(nrState.taxableIncomeCents - pyState.taxableIncomeCents).toBe(d(2_500));
    expect(nrState.totalTaxCents - pyState.totalTaxCents).toBe(d(75));
    expect(pyState.warnings.some((warning) => warning.code === "IN_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(true);
  });
});
