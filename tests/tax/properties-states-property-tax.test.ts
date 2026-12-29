import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function w2Input(
  state: TaxReturnInputDraft["state"],
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra?: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    w2s: [{ id: "w1", owner: "primary", employer: "Emp", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function ssa(grossCents: number) {
  return [{ id: "ssa1", owner: "primary" as const, box5NetBenefitsCents: grossCents, box6FederalTaxWithheldCents: 0 }];
}

function pension1099R(grossCents: number) {
  return [
    {
      id: "r1",
      owner: "primary" as const,
      payer: "Pension",
      box1GrossDistributionCents: grossCents,
      box2aTaxableAmountCents: grossCents,
      box2bTaxableAmountNotDetermined: false,
      box4FedWithheldCents: 0,
      box7DistributionCode: "7",
      isIraSepSimple: false,
    },
  ];
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((l) => l.line === line)?.amountCents ?? 0;
}

describe("Property tax, age, and Social Security rules", () => {
  it("exempts 100% of Social Security in IN, WI, NC, OK, ME, and NJ across all years and statuses", () => {
    const states = ["IN", "WI", "NC", "OK", "ME", "NJ"] as const;
    for (const state of states) {
      runProperty({
        name: `SS-100-${state}`,
        runs: 25,
        baseSeed: 0x72_0001,
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wages: rng.int(2_000_000, 12_000_000),
          ssGross: rng.int(500_000, 4_500_000),
        }),
        check: ({ taxYear, filingStatus, wages, ssGross }) => {
          const base = calculateReturn(w2Input(state, taxYear, filingStatus, wages));
          const withSs = calculateReturn(w2Input(state, taxYear, filingStatus, wages, { ssa1099s: ssa(ssGross) }));
          expect(withSs.federal.agiCents).toBeGreaterThanOrEqual(base.federal.agiCents);
          expect(withSs.state.taxableIncomeCents).toBe(base.state.taxableIncomeCents);
          if (state !== "ME") expect(withSs.state.totalTaxCents).toBe(base.state.totalTaxCents);
        },
      });
    }
  });

  it("enforces CT Social Security 100% exemption below $75k/$100k and 25% cap above", () => {
    const belowSingle = calculateReturn(w2Input("CT", 2025, "single", 3_000_000, { ssa1099s: ssa(2_000_000) }));
    const baseSingle = calculateReturn(w2Input("CT", 2025, "single", 3_000_000));
    expect(belowSingle.federal.agiCents).toBeLessThan(7_500_000);
    expect(lineCents(belowSingle.state.lines, "1")).toBe(lineCents(baseSingle.state.lines, "1"));

    const belowMfj = calculateReturn(w2Input("CT", 2025, "mfj", 4_500_000, { ssa1099s: ssa(2_400_000) }));
    const baseMfj = calculateReturn(w2Input("CT", 2025, "mfj", 4_500_000));
    expect(belowMfj.federal.agiCents).toBeLessThan(10_000_000);
    expect(lineCents(belowMfj.state.lines, "1")).toBe(lineCents(baseMfj.state.lines, "1"));

    const aboveSingle = calculateReturn(w2Input("CT", 2025, "single", 12_000_000, { ssa1099s: ssa(4_000_000) }));
    const ctAgi = lineCents(aboveSingle.state.lines, "1");
    expect(ctAgi).toBe(12_000_000 + 1_000_000);
  });

  it("enforces CT Property Tax Credit $300 cap, phaseout tables, nonrefundability, and full-year residency", () => {
    const full2023 = calculateReturn(w2Input("CT", 2023, "single", 4_950_000, { scheduleA: { realEstateTaxesCents: 600_000 } }));
    expect(lineCents(full2023.state.lines, "11")).toBe(30_000);

    const phased2023 = calculateReturn(w2Input("CT", 2023, "single", 5_000_000, { scheduleA: { realEstateTaxesCents: 600_000 } }));
    expect(lineCents(phased2023.state.lines, "11")).toBe(25_500);

    const full2024 = calculateReturn(w2Input("CT", 2024, "single", 4_950_000, { scheduleA: { realEstateTaxesCents: 600_000 } }));
    expect(lineCents(full2024.state.lines, "11")).toBe(30_000);

    const zeroAboveCap = calculateReturn(w2Input("CT", 2025, "mfj", 13_100_000, { scheduleA: { realEstateTaxesCents: 800_000 } }));
    expect(lineCents(zeroAboveCap.state.lines, "11")).toBe(0);

    const partYear = calculateReturn(
      w2Input("CT", 2025, "single", 4_000_000, {
        scheduleA: { realEstateTaxesCents: 500_000 },
        partYearStates: [{ state: "CT", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }],
      }),
    );
    expect(lineCents(partYear.state.lines, "11")).toBe(0);
    expect(partYear.state.warnings.some((w) => w.code === "CT_PART_YEAR_PROP_TAX_NOT_MODELED")).toBe(true);
    expect(partYear.state.warnings.some((w) => w.code === "CT_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(false);

    runProperty({
      name: "CT-proptax-monotonic-and-capped",
      runs: 30,
      baseSeed: 0x72_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.int(2_000_000, 14_000_000),
        propTax: rng.int(50_000, 1_000_000),
      }),
      check: ({ taxYear, filingStatus, wages, propTax }) => {
        const res = calculateReturn(w2Input("CT", taxYear, filingStatus, wages, { scheduleA: { realEstateTaxesCents: propTax } }));
        const credit = lineCents(res.state.lines, "11");
        expect(credit).toBeLessThanOrEqual(30_000);
        expect(credit).toBeLessThanOrEqual(propTax);
        expect(res.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(res.state.warnings.some((w) => w.code === "CT_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(credit > 0);
      },
    });
  });

  it("enforces IN Homeowner Property Tax Deduction $2,500 ($1,250 MFS) cap and advisory warning across all years", () => {
    runProperty({
      name: "IN-proptax-cap",
      runs: 25,
      baseSeed: 0x72_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.int(3_000_000, 12_000_000),
        propTax: rng.int(0, 800_000),
      }),
      check: ({ taxYear, filingStatus, wages, propTax }) => {
        const base = calculateReturn(w2Input("IN", taxYear, filingStatus, wages));
        const withProp = calculateReturn(w2Input("IN", taxYear, filingStatus, wages, { scheduleA: { realEstateTaxesCents: propTax } }));
        const cap = filingStatus === "mfs" ? 125_000 : 250_000;
        const expectedDeduction = Math.min(cap, propTax);
        expect(base.state.taxableIncomeCents - withProp.state.taxableIncomeCents).toBe(expectedDeduction);
        expect(withProp.state.warnings.some((w) => w.code === "IN_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(expectedDeduction > 0);
        expect(withProp.invariants).toEqual([]);
      },
    });
  });

  it("enforces MI birth-year Tier 1/2/3 senior rules and warning suppression", () => {
    const tier1 = calculateReturn(w2Input("MI", 2025, "single", 0, { primaryAge: 81, form1099Rs: pension1099R(8_000_000) }));
    expect(tier1.state.warnings.some((w) => w.code === "MI_SENIOR_DEDUCTION_BIRTH_YEAR")).toBe(false);
    expect(tier1.state.taxableIncomeCents).toBe(8_000_000 - 6_589_700 - 580_000);

    const tier2 = calculateReturn(w2Input("MI", 2025, "single", 4_000_000, { primaryAge: 75, ssa1099s: ssa(2_000_000) }));
    expect(tier2.state.taxableIncomeCents).toBe(4_000_000 - 2_000_000 - 580_000);

    const tier3_2025 = calculateReturn(w2Input("MI", 2025, "single", 4_000_000, { primaryAge: 68, ssa1099s: ssa(1_000_000) }));
    const tier3_2025_noSs = calculateReturn(w2Input("MI", 2025, "single", 4_000_000, { primaryAge: 68 }));
    expect(tier3_2025.state.taxableIncomeCents).toBeGreaterThan(tier3_2025_noSs.state.taxableIncomeCents);

    const tier3_2026 = calculateReturn(w2Input("MI", 2026, "single", 4_000_000, { primaryAge: 68, ssa1099s: ssa(1_000_000) }));
    const tier3_2026_noSs = calculateReturn(w2Input("MI", 2026, "single", 4_000_000, { primaryAge: 68 }));
    expect(tier3_2026.state.taxableIncomeCents).toBe(tier3_2026_noSs.state.taxableIncomeCents);

    const missingAge = calculateReturn(w2Input("MI", 2025, "single", 4_000_000, { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(missingAge.state.warnings.some((w) => w.code === "MI_SENIOR_DEDUCTION_BIRTH_YEAR")).toBe(true);
  });

  it("chooses optimal NJ Property Tax Deduction ($15k/$7.5k) vs $50/$25 refundable credit and gates on filing threshold", () => {
    const belowThreshold = calculateReturn(w2Input("NJ", 2025, "single", 900_000, { scheduleA: { realEstateTaxesCents: 200_000 } }));
    expect(lineCents(belowThreshold.state.lines, "41")).toBe(0);
    expect(lineCents(belowThreshold.state.lines, "56")).toBe(0);
    expect(belowThreshold.state.refundableCreditsCents ?? 0).toBe(0);
    expect(belowThreshold.state.refundCents).toBe(0);

    const seniorBelowThreshold = calculateReturn(
      w2Input("NJ", 2025, "single", 900_000, { primaryAge: 65, scheduleA: { realEstateTaxesCents: 200_000 } }),
    );
    expect(lineCents(seniorBelowThreshold.state.lines, "56")).toBe(5_000);
    expect(seniorBelowThreshold.state.refundableCreditsCents).toBe(5_000);
    expect(seniorBelowThreshold.state.refundCents).toBe(5_000);

    runProperty({
      name: "NJ-threshold-gate-non-senior",
      runs: 30,
      baseSeed: 0x72_0004,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const thresholdCents = filingStatus === "mfj" || filingStatus === "hoh" ? 2_000_000 : 1_000_000;
        return { taxYear: rng.pick(TAX_YEARS), filingStatus, wages: rng.int(0, thresholdCents), propTax: rng.int(10_000, 1_500_000) };
      },
      check: ({ taxYear, filingStatus, wages, propTax }) => {
        const nonSenior = calculateReturn(w2Input("NJ", taxYear, filingStatus, wages, { scheduleA: { realEstateTaxesCents: propTax } }));
        expect(lineCents(nonSenior.state.lines, "41")).toBe(0);
        expect(lineCents(nonSenior.state.lines, "56")).toBe(0);
        expect(nonSenior.state.refundableCreditsCents ?? 0).toBe(0);

        const senior = calculateReturn(
          w2Input("NJ", taxYear, filingStatus, wages, { primaryAge: 65, scheduleA: { realEstateTaxesCents: propTax } }),
        );
        expect(lineCents(senior.state.lines, "56")).toBe(filingStatus === "mfs" ? 2_500 : 5_000);
      },
    });

    const partYearNj = calculateReturn(
      w2Input("NJ", 2025, "single", 6_000_000, {
        scheduleA: { realEstateTaxesCents: 500_000 },
        partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }],
      }),
    );
    expect(lineCents(partYearNj.state.lines, "41")).toBe(250_000);
    expect(lineCents(partYearNj.state.lines, "56")).toBe(0);
    expect(partYearNj.state.warnings.some((w) => String(w.code) === "NJ_PART_YEAR_PROP_TAX_NOT_MODELED")).toBe(false);
    expect(partYearNj.state.warnings.some((w) => w.code === "NJ_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(true);

    const lowIncome = calculateReturn(w2Input("NJ", 2025, "single", 1_800_000, { scheduleA: { realEstateTaxesCents: 200_000 } }));
    expect(lineCents(lowIncome.state.lines, "56")).toBe(5_000);
    expect(lowIncome.state.totalTaxCents).toBe(18_800);

    const lowMfs = calculateReturn(w2Input("NJ", 2025, "mfs", 1_800_000, { scheduleA: { realEstateTaxesCents: 100_000 } }));
    expect(lineCents(lowMfs.state.lines, "56")).toBe(2_500);

    const highIncome = calculateReturn(w2Input("NJ", 2025, "single", 12_000_000, { scheduleA: { realEstateTaxesCents: 2_000_000 } }));
    expect(lineCents(highIncome.state.lines, "41")).toBe(1_500_000);
    expect(lineCents(highIncome.state.lines, "56")).toBe(0);
    expect(highIncome.state.warnings.some((w) => w.code === "NJ_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(true);

    const highMfs = calculateReturn(w2Input("NJ", 2025, "mfs", 12_000_000, { scheduleA: { realEstateTaxesCents: 2_000_000 } }));
    expect(lineCents(highMfs.state.lines, "41")).toBe(750_000);
  });

  it("enforces WI School Property Tax Credit 12% up to $2,500 ($1,250 MFS) cap", () => {
    const single = calculateReturn(w2Input("WI", 2025, "single", 6_000_000, { scheduleA: { realEstateTaxesCents: 500_000 } }));
    expect(lineCents(single.state.lines, "16b")).toBe(30_000);
    expect(single.state.warnings.some((w) => w.code === "WI_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(true);

    const mfs = calculateReturn(w2Input("WI", 2025, "mfs", 6_000_000, { scheduleA: { realEstateTaxesCents: 500_000 } }));
    expect(lineCents(mfs.state.lines, "16b")).toBe(15_000);

    const partYear = calculateReturn(
      w2Input("WI", 2025, "single", 6_000_000, {
        scheduleA: { realEstateTaxesCents: 500_000 },
        partYearStates: [{ state: "WI", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }],
      }),
    );
    expect(lineCents(partYear.state.lines, "43c")).toBe(15_000);
    expect(partYear.state.warnings.some((w) => w.code === "WI_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK")).toBe(true);
  });

  it("flows ScheduleA.realEstateTaxesCents through NC Schedule S $20k/$10k cap", () => {
    const single = calculateReturn(
      w2Input("NC", 2025, "single", 15_000_000, { scheduleA: { mortgageInterestCents: 1_800_000, realEstateTaxesCents: 600_000 } }),
    );
    expect(lineCents(single.state.lines, "11")).toBe(2_000_000);

    const mfs = calculateReturn(
      w2Input("NC", 2025, "mfs", 15_000_000, { scheduleA: { mortgageInterestCents: 600_000, realEstateTaxesCents: 800_000 } }),
    );
    expect(lineCents(mfs.state.lines, "11")).toBe(1_275_000);
    expect(mfs.state.warnings.some((w) => w.code === "NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW")).toBe(true);
  });

  it("includes gross Social Security in OK Form 538-S household income and updates warning", () => {
    const belowLimit = calculateReturn(w2Input("OK", 2025, "single", 1_200_000, { ssa1099s: ssa(600_000) }));
    expect(lineCents(belowLimit.state.lines, "13b")).toBe(4_000);
    expect(belowLimit.state.warnings[0]?.message).toContain("includes reported SSA-1099");

    const pushedOver = calculateReturn(w2Input("OK", 2025, "single", 1_200_000, { ssa1099s: ssa(1_500_000) }));
    expect(lineCents(pushedOver.state.lines, "13b")).toBe(0);
  });
});
