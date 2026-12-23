import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function w2(owner: "primary" | "spouse", dollars: number, state = "NC") {
  return { id: `w-${owner}-${dollars}-${state}`, owner, employer: "Employer", state, box1WagesCents: d(dollars), box2FedWithheldCents: 0 };
}
function pension(owner: "primary" | "spouse", dollars: number, box7DistributionCode = "7") {
  return {
    id: `r-${owner}-${dollars}-${box7DistributionCode}`,
    payer: "Pension",
    box1GrossDistributionCents: d(dollars),
    box2aTaxableAmountCents: d(dollars),
    box7DistributionCode,
    iraSepSimple: false,
    owner,
  };
}
function dep(age: number) {
  return { age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}
function rental(rentsReceived: number, expenses: number) {
  return [{ id: "rental-1", rentsReceivedCents: d(rentsReceived), insuranceCents: d(expenses) }];
}
function roundHalfUpCents(numerator: number, denominator: number): number {
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}
function scTableMidpointCents(taxableCents: number): number {
  if (taxableCents >= d(100_000)) return taxableCents;
  const width = taxableCents < d(7_000) ? d(50) : d(100);
  const lower = Math.floor(taxableCents / width) * width;
  return lower + width / 2;
}
function scTax2025(taxableCents: number): number {
  const mid = scTableMidpointCents(taxableCents);
  if (mid <= d(3_560)) return 0;
  const raw = mid <= d(17_830) ? (mid * 3) / 100 - d(107) : (mid * 6) / 100 - d(642);
  return taxableCents < d(100_000) ? Math.round(raw / 100) * 100 : roundHalfUpCents(mid * 6, 100) - d(642);
}
function scTax2026(taxableCents: number): number {
  const mid = scTableMidpointCents(taxableCents);
  const rawCents = mid < d(30_000) ? (mid * 199) / 10_000 : (mid * 521) / 10_000 - d(966);
  return taxableCents < d(100_000)
    ? Math.round(rawCents / 100) * 100
    : roundHalfUpCents(mid < d(30_000) ? mid * 199 : mid * 521, 10_000) - (mid < d(30_000) ? 0 : d(966));
}
function expectClean(result: ReturnType<typeof calculateReturn>) {
  expect(result.invariants).toEqual([]);
}

describe("NC 2025-2026 flat tax, standard deduction, and child deduction", () => {
  it.each([
    [2025, "single", 60_000, 12_750, 4_250],
    [2026, "single", 60_000, 12_750, 3_990],
    [2025, "mfj", 90_000, 25_500, 4_250],
    [2026, "mfj", 90_000, 25_500, 3_990],
    [2025, "hoh", 50_000, 19_125, 4_250],
    [2026, "mfs", 50_000, 12_750, 3_990],
  ] as const)("taxes %i %s wages at the enacted flat rate", (year, status, wages, std, rateE4) => {
    const result = calculateReturn({ taxYear: year, state: "NC", filingStatus: status, w2s: [w2("primary", wages)] });
    const taxable = d(wages - std);
    expect(result.state.taxableIncomeCents).toBe(taxable);
    expect(result.state.totalTaxCents).toBe(roundHalfUpCents(taxable * rateE4, 100_000));
    expectClean(result);
  });

  it.each([2025, 2026] as const)("MFJ child deduction at $90k AGI is $1,500 per child in %i", (year) => {
    const rateE4 = year === 2025 ? 4_250 : 3_990;
    const result = calculateReturn({
      taxYear: year,
      state: "NC",
      filingStatus: "mfj",
      w2s: [w2("primary", 90_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(8), dep(10)] },
    });
    expect(result.state.lines.find((line) => line.line === "10b")?.amountCents).toBe(d(3_000));
    expect(result.state.taxableIncomeCents).toBe(d(61_500));
    expect(result.state.totalTaxCents).toBe(roundHalfUpCents(d(61_500) * rateE4, 100_000));
    expectClean(result);
  });

  it("exempts Social Security and taxes a private pension after the standard deduction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "single",
      primaryAge: 67,
      form1099Rs: [pension("primary", 30_000)],
      ssa1099s: [{ box5NetBenefitsCents: d(20_000), recipient: "primary" }],
    });
    expect(result.state.taxableIncomeCents).toBe(d(17_250));
    expect(result.state.totalTaxCents).toBe(roundHalfUpCents(d(17_250) * 4_250, 100_000));
    expectClean(result);
  });

  it("caps mortgage interest plus property taxes at $20,000 when itemizing for NC", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "mfj",
      w2s: [w2("primary", 140_000)],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: d(22_000),
        realEstateTaxesCents: d(9_000),
        charitableCashCents: d(6_000),
      },
    });
    expect(result.state.lines.find((line) => line.line === "11")?.amountCents).toBe(d(26_000));
    expect(result.state.taxableIncomeCents).toBe(d(114_000));
    expect(result.state.totalTaxCents).toBe(d(4_845));
  });

  it("is monotonic in wages and zero below the standard deduction", () => {
    for (const year of [2025, 2026] as const) {
      let previous = -1;
      for (const wages of [0, 12_750, 13_000, 40_000, 80_000, 160_000]) {
        const tax = calculateReturn({ taxYear: year, state: "NC", filingStatus: "single", w2s: [w2("primary", wages)] }).state
          .totalTaxCents;
        expect(tax).toBeGreaterThanOrEqual(previous);
        previous = tax;
        if (wages <= 12_750) expect(tax).toBe(0);
      }
    }
  });
});

describe("SC 2025 brackets and 2026 H.4216 reform", () => {
  it("2025 single $65k wages: federal-taxable base plus $750 OBBBA addback gives $50,000 taxable", () => {
    const result = calculateReturn({ taxYear: 2025, state: "SC", filingStatus: "single", w2s: [w2("primary", 65_000, "SC")] });
    expect(result.state.taxableIncomeCents).toBe(d(50_000));
    expect(result.state.totalTaxCents).toBe(scTax2025(d(50_000)));
    expect(result.state.totalTaxCents).toBe(d(2_361));
    expectClean(result);
  });

  it.each([
    [2025, "single", 100_000],
    [2025, "mfj", 130_000],
    [2026, "single", 40_000],
    [2026, "mfj", 80_000],
    [2026, "hoh", 60_000],
    [2026, "mfs", 40_000],
  ] as const)("applies the full SCIAD/2025 base at the %i phaseout start for %s", (year, status, wages) => {
    const result = calculateReturn({ taxYear: year, state: "SC", filingStatus: status, w2s: [w2("primary", wages, "SC")] });
    if (year === 2026) {
      const sciad = status === "mfj" ? 30_000 : status === "hoh" ? 22_500 : 15_000;
      expect(result.state.lines.find((line) => line.line === "SCIAD")?.amountCents).toBe(d(sciad));
      expect(result.state.taxableIncomeCents).toBe(d(wages - sciad));
      expect(result.state.totalTaxCents).toBe(scTax2026(d(wages - sciad)));
    } else {
      expect(result.state.taxableIncomeCents).toBeGreaterThan(0);
      expect(result.state.totalTaxCents).toBe(scTax2025(result.state.taxableIncomeCents));
    }
    expectClean(result);
  });

  it("2026 SCIAD is gone at and above the single $95,000 endpoint and half-gone at the midpoint", () => {
    const at = (wages: number) =>
      calculateReturn({ taxYear: 2026, state: "SC", filingStatus: "single", w2s: [w2("primary", wages, "SC")] });
    expect(at(95_000).state.lines.find((line) => line.line === "SCIAD")?.amountCents).toBe(0);
    expect(at(120_000).state.lines.find((line) => line.line === "SCIAD")?.amountCents).toBe(0);
    expect(at(67_500).state.lines.find((line) => line.line === "SCIAD")?.amountCents).toBe(d(7_500));
    expect(at(120_000).state.taxableIncomeCents).toBe(d(120_000));
    expect(at(120_000).state.totalTaxCents).toBe(scTax2026(d(120_000)));
  });

  it("deducts 44% of net long-term capital gain in 2025 and 2026", () => {
    for (const year of [2025, 2026] as const) {
      const lot = {
        id: "lt",
        source: "1099-b" as const,
        broker: "B",
        description: "Asset",
        term: "long" as const,
        proceedsCents: d(20_000),
        costBasisCents: 0,
      };
      const result = calculateReturn({
        taxYear: year,
        state: "SC",
        filingStatus: "single",
        w2s: [w2("primary", 80_000, "SC")],
        capitalLots: [lot],
      });
      expect(result.state.lines.find((line) => line.line === "2b")?.amountCents).toBe(d(8_800));
      expectClean(result);
    }
  });
});

describe("SC retirement, age-65, Social Security, and dependent rules", () => {
  it("under-65 retiree gets the $3,000 retirement deduction in 2026", () => {
    const base = {
      taxYear: 2026 as const,
      state: "SC" as const,
      filingStatus: "single" as const,
      form1099Rs: [pension("primary", 30_000)],
    };
    const age60 = calculateReturn({ ...base, primaryAge: 60 });
    const age60WithZeroWages = calculateReturn({ ...base, primaryAge: 60, w2s: [w2("primary", 0, "SC")] });
    expect(age60.state.taxableIncomeCents).toBe(d(12_000));
    expect(age60.state.totalTaxCents).toBe(scTax2026(d(12_000)));
    expect(age60WithZeroWages.state.taxableIncomeCents).toBe(age60.state.taxableIncomeCents);
    expectClean(age60);
    for (const code of ["1", "S"] as const) {
      const early = calculateReturn({ ...base, primaryAge: 40, form1099Rs: [pension("primary", 30_000, code)] });
      expect(early.state.taxableIncomeCents).toBe(d(30_000 - 15_000));
      expect(early.state.totalTaxCents).toBe(scTax2026(d(30_000 - 15_000)));
      expectClean(early);
    }
  });

  it("age-65+ retiree: $10,000 retirement plus $5,000 remaining age deduction shelters a $30,000 pension", () => {
    const result = calculateReturn({
      taxYear: 2026,
      state: "SC",
      filingStatus: "single",
      primaryAge: 66,
      form1099Rs: [pension("primary", 30_000)],
    });
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
    expectClean(result);
  });

  it("age-65+ with only $5,000 pension gets $5,000 retirement plus $10,000 age deduction (same $15,000 ceiling)", () => {
    const result = calculateReturn({
      taxYear: 2026,
      state: "SC",
      filingStatus: "single",
      primaryAge: 66,
      w2s: [w2("primary", 25_000, "SC")],
      form1099Rs: [pension("primary", 5_000)],
    });
    expect(result.federal.agiCents).toBe(d(30_000));
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("MFJ under-65 spouses each get up to $3,000 of retirement deduction", () => {
    const result = calculateReturn({
      taxYear: 2026,
      state: "SC",
      filingStatus: "mfj",
      primaryAge: 60,
      spouseAge: 58,
      w2s: [w2("primary", 50_000, "SC")],
      form1099Rs: [pension("primary", 10_000), pension("spouse", 10_000)],
    });
    expect(result.federal.agiCents).toBe(d(70_000));
    expect(result.state.lines.find((line) => line.line === "SCIAD")?.amountCents).toBe(d(30_000));
    expect(result.state.taxableIncomeCents).toBe(d(34_000));
    expect(result.state.totalTaxCents).toBe(scTax2026(d(34_000)));
    expectClean(result);
  });

  it("MFJ with one spouse 65+ does not give the younger spouse the age-65 deduction", () => {
    const mk = (spouseAge: number) =>
      calculateReturn({ taxYear: 2026, state: "SC", filingStatus: "mfj", primaryAge: 66, spouseAge, w2s: [w2("primary", 70_000, "SC")] });
    expect(mk(60).state.taxableIncomeCents).toBe(d(70_000 - 30_000 - 15_000));
    expect(mk(66).state.taxableIncomeCents).toBe(d(70_000 - 30_000 - 30_000));
  });

  it.each(["single", "mfs"] as const)("spouse retirement and age-65 deductions are excluded on %s returns", (filingStatus) => {
    const base: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "SC",
      filingStatus,
      primaryAge: 40,
      spouseAge: 70,
      w2s: [w2("primary", 20_000, "SC")],
    };
    const result = calculateReturn({ ...base, form1099Rs: [pension("spouse", 10_000)] });
    expect(result.state.lines.find((line) => line.line === "2c")?.amountCents).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(d(20_000 - 15_000));
    expect(result.state.totalTaxCents).toBe(scTax2026(d(20_000 - 15_000)));
    expectClean(result);
  });

  it("Social Security taxed federally is subtracted for SC in 2025 and 2026", () => {
    for (const year of [2025, 2026] as const) {
      const withSs = calculateReturn({
        taxYear: year,
        state: "SC",
        filingStatus: "single",
        primaryAge: 67,
        w2s: [w2("primary", 20_000, "SC")],
        ssa1099s: [{ box5NetBenefitsCents: d(20_000), recipient: "primary" }],
      });
      const withoutSs = calculateReturn({
        taxYear: year,
        state: "SC",
        filingStatus: "single",
        primaryAge: 67,
        w2s: [w2("primary", 20_000, "SC")],
      });
      expect(withSs.federal.agiCents).toBeGreaterThan(withoutSs.federal.agiCents);
      expect(withSs.state.taxableIncomeCents).toBe(withoutSs.state.taxableIncomeCents);
      expectClean(withSs);
    }
  });

  it("adds an extra dependent exemption for each dependent under age 6", () => {
    const result2025 = calculateReturn({
      taxYear: 2025,
      state: "SC",
      filingStatus: "single",
      w2s: [w2("primary", 100_000, "SC")],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(5), dep(10)] },
    });
    expect(result2025.state.taxableIncomeCents).toBe(d(85_000 - 3 * 4_930));
    expect(result2025.state.totalTaxCents).toBe(scTax2025(d(85_000 - 3 * 4_930)));
    const result2026 = calculateReturn({
      taxYear: 2026,
      state: "SC",
      filingStatus: "single",
      w2s: [w2("primary", 30_000, "SC")],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(4)] },
    });
    expect(result2026.state.taxableIncomeCents).toBe(d(30_000 - 15_000 - 2 * 5_040));
    expect(result2026.state.totalTaxCents).toBe(scTax2026(d(30_000 - 15_000 - 2 * 5_040)));
    expectClean(result2025);
    expectClean(result2026);
    const scBase = { taxYear: 2026 as const, state: "SC" as const, filingStatus: "single" as const, w2s: [w2("primary", 30_000, "SC")] };
    const boundary = (age: number) =>
      calculateReturn({ ...scBase, federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(age)] } });
    expect(boundary(5).state.taxableIncomeCents).toBe(d(30_000 - 15_000 - 2 * 5_040));
    expect(boundary(6).state.taxableIncomeCents).toBe(d(30_000 - 15_000 - 5_040));
  });

  it("is zero-tax below the deduction floor and monotonic above it", () => {
    let previous = -1;
    for (const wages of [0, 30_000, 50_000, 90_000, 150_000]) {
      const tax = calculateReturn({ taxYear: 2026, state: "SC", filingStatus: "single", w2s: [w2("primary", wages, "SC")] }).state
        .totalTaxCents;
      expect(tax).toBeGreaterThanOrEqual(previous);
      previous = tax;
    }
    expect(
      calculateReturn({ taxYear: 2026, state: "SC", filingStatus: "single", w2s: [w2("primary", 10_000, "SC")] }).state.totalTaxCents,
    ).toBe(0);
  });
});

describe("GA 2025-2026 flat tax, standard deduction, and dependent exemption", () => {
  it.each([
    [2025, "single", 60_000, 12_000, 5_190],
    [2026, "single", 60_000, 15_000, 4_990],
    [2025, "mfj", 90_000, 24_000, 5_190],
    [2026, "mfj", 90_000, 30_000, 4_990],
    [2025, "hoh", 50_000, 12_000, 5_190],
    [2026, "mfs", 50_000, 15_000, 4_990],
  ] as const)("taxes %i %s wages at the enacted flat rate", (year, status, wages, std, rateE4) => {
    const result = calculateReturn({ taxYear: year, state: "GA", filingStatus: status, w2s: [w2("primary", wages, "GA")] });
    const taxable = d(wages - std);
    expect(result.state.taxableIncomeCents).toBe(taxable);
    expect(result.state.totalTaxCents).toBe(roundHalfUpCents(taxable * rateE4, 100_000));
    expectClean(result);
  });

  it.each([
    [2025, 4_000, 5_190],
    [2026, 5_000, 4_990],
  ] as const)("dependent exemption is $%i per dependent in %i", (year, perDep, rateE4) => {
    const result = calculateReturn({
      taxYear: year,
      state: "GA",
      filingStatus: "single",
      w2s: [w2("primary", 60_000, "GA")],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(9), dep(12)] },
    });
    const taxable = d(60_000 - (year === 2025 ? 12_000 : 15_000) - 2 * perDep);
    expect(result.state.taxableIncomeCents).toBe(taxable);
    expect(result.state.totalTaxCents).toBe(roundHalfUpCents(taxable * rateE4, 100_000));
    expectClean(result);
  });
});

describe("GA retirement exclusion by age, per spouse, with the earned-income cap", () => {
  it("age 62-64 caps the exclusion at $35,000; age 65+ raises it to $65,000", () => {
    const mk = (age: number, year: 2025 | 2026) =>
      calculateReturn({ taxYear: year, state: "GA", filingStatus: "single", primaryAge: age, form1099Rs: [pension("primary", 60_000)] });
    const std = (year: number) => (year === 2025 ? 12_000 : 15_000);
    for (const year of [2025, 2026] as const) {
      expect(mk(63, year).state.taxableIncomeCents).toBe(d(60_000 - std(year) - 35_000));
      expect(mk(66, year).state.taxableIncomeCents).toBe(0);
      expect(mk(61, year).state.taxableIncomeCents).toBe(d(60_000 - std(year)));
      expectClean(mk(63, year));
    }
  });

  it("at most $5,000 of earned income counts inside the retirement exclusion (2025-2026)", () => {
    const mk = (age: number) =>
      calculateReturn({
        taxYear: 2025,
        state: "GA",
        filingStatus: "single",
        primaryAge: age,
        w2s: [w2("primary", 60_000, "GA")],
        form1099Rs: [pension("primary", 10_000)],
      });
    expect(mk(61).state.taxableIncomeCents).toBe(d(70_000 - 12_000));
    expect(mk(66).state.taxableIncomeCents).toBe(d(70_000 - 12_000 - 15_000));
    const wagesOnly66 = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "single",
      primaryAge: 66,
      w2s: [w2("primary", 60_000, "GA")],
    });
    expect(wagesOnly66.state.taxableIncomeCents).toBe(d(60_000 - 12_000 - 5_000));
  });

  it("each spouse gets a separate exclusion on MFJ; only the qualifying spouse counts when ages differ", () => {
    const bothSenior = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 66,
      form1099Rs: [pension("primary", 60_000), pension("spouse", 60_000)],
    });
    expect(bothSenior.state.taxableIncomeCents).toBe(0);
    const oneSenior = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 40,
      w2s: [w2("spouse", 60_000, "GA")],
      form1099Rs: [pension("primary", 60_000)],
    });
    expect(oneSenior.state.taxableIncomeCents).toBe(d(120_000 - 24_000 - 60_000));
    expect(oneSenior.state.totalTaxCents).toBe(roundHalfUpCents(d(36_000) * 5_190, 100_000));
    expectClean(oneSenior);
  });

  it("monotonic in pension income for a 65+ filer", () => {
    let previous = -1;
    const base: TaxReturnInputDraft = { taxYear: 2026, state: "GA", filingStatus: "single", primaryAge: 66 };
    for (const amount of [0, 20_000, 65_000, 66_000, 120_000]) {
      const tax = calculateReturn({ ...base, form1099Rs: [pension("primary", amount)] }).state.totalTaxCents;
      expect(tax).toBeGreaterThanOrEqual(previous);
      previous = tax;
    }
  });
});

describe("Rental Schedule E profit and loss through NC, SC, and GA", () => {
  it("NC: $15,000 rental profit flows into AGI in 2025 and 2026", () => {
    for (const year of [2025, 2026] as const) {
      const base: TaxReturnInputDraft = { taxYear: year, state: "NC", filingStatus: "single", w2s: [w2("primary", 50_000)] };
      const result = calculateReturn({ ...base, scheduleEProperties: rental(24_000, 9_000) });
      expect(result.federal.agiCents).toBe(d(65_000));
      expect(result.state.taxableIncomeCents).toBe(d(65_000 - 12_750));
      expectClean(result);
    }
  });

  it("NC: active rental loss is allowed up to $25,000 (Form 8582) on MFJ", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, state: "NC", filingStatus: "mfj", w2s: [w2("primary", 80_000)] };
    const result = calculateReturn({ ...base, scheduleEProperties: rental(10_000, 40_000) });
    expect(result.federal.agiCents).toBe(d(55_000));
    expect(result.state.taxableIncomeCents).toBe(d(55_000 - 25_500));
    expect(result.state.totalTaxCents).toBe(roundHalfUpCents(d(29_500) * 4_250, 100_000));
    expectClean(result);
  });

  it("SC 2026: rental profit is in the AGI base after the SCIAD", () => {
    const result = calculateReturn({
      taxYear: 2026,
      state: "SC",
      filingStatus: "single",
      w2s: [w2("primary", 20_000, "SC")],
      scheduleEProperties: rental(20_000, 5_000),
    });
    expect(result.federal.agiCents).toBe(d(35_000));
    expect(result.state.taxableIncomeCents).toBe(d(20_000));
    expect(result.state.totalTaxCents).toBe(scTax2026(d(20_000)));
    expectClean(result);
  });

  it("SC 2025: $25,000 active rental loss allowance reduces the federal-taxable base", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, state: "SC", filingStatus: "mfj", w2s: [w2("primary", 80_000, "SC")] };
    const result = calculateReturn({ ...base, scheduleEProperties: rental(10_000, 40_000) });
    expect(result.federal.agiCents).toBe(d(55_000));
    expect(result.state.taxableIncomeCents).toBe(d(25_000));
    expect(result.state.totalTaxCents).toBe(scTax2025(d(25_000)));
    expectClean(result);
  });

  it("GA: rental profit and $25,000 active loss flow through in 2026", () => {
    const profit = calculateReturn({
      taxYear: 2026,
      state: "GA",
      filingStatus: "single",
      w2s: [w2("primary", 30_000, "GA")],
      scheduleEProperties: rental(25_000, 5_000),
    });
    expect(profit.federal.agiCents).toBe(d(50_000));
    expect(profit.state.taxableIncomeCents).toBe(d(35_000));
    expect(profit.state.totalTaxCents).toBe(roundHalfUpCents(d(35_000) * 4_990, 100_000));
    const loss = calculateReturn({
      taxYear: 2026,
      state: "GA",
      filingStatus: "mfj",
      w2s: [w2("primary", 80_000, "GA")],
      scheduleEProperties: rental(10_000, 40_000),
    });
    expect(loss.federal.agiCents).toBe(d(55_000));
    expect(loss.state.taxableIncomeCents).toBe(d(25_000));
    expect(loss.state.totalTaxCents).toBe(roundHalfUpCents(d(25_000) * 4_990, 100_000));
    expectClean(profit);
    expectClean(loss);
  });
});

describe("Cross-state: NC resident OSTC and SC/GA nonresident apportionment", () => {
  it("NC resident with $60,000 SC-source wages gets a $2,000 other-state credit in 2025", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NC",
      w2s: [w2("primary", 120_000)],
      partYearStates: [
        { state: "NC", residency: "full_year" },
        {
          state: "SC",
          residency: "nonresident",
          stateSourceIncomeCents: d(60_000),
          doubleTaxedIncomeCents: d(60_000),
          actualOtherStateTaxPaidCents: d(2_000),
        },
      ],
    });
    const nc = result.stateReturns!.find((row) => row.code === "NC")!;
    expect(nc.apportionedTaxBeforeCreditsCents).toBe(d(4_558));
    expect(nc.otherStateTaxCreditCents).toBe(d(2_000));
    expect(nc.totalTaxCents).toBe(d(2_558));
    expectClean(result);
  });

  it("GA nonresident taxes only the Georgia-source half after prorated deductions", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, state: "GA", filingStatus: "single", w2s: [w2("primary", 100_000, "GA")] };
    const result = calculateReturn({
      ...base,
      partYearStates: [{ state: "GA", residency: "nonresident", stateSourceIncomeCents: d(50_000) }],
    });
    const ga = result.stateReturns!.find((row) => row.code === "GA")!;
    expect(ga.taxableIncomeCents).toBe(d(44_000));
    expect(ga.totalTaxCents).toBe(roundHalfUpCents(d(44_000) * 5_190, 100_000));
    expectClean(result);
  });

  it("SC part-year ratio follows SC-source over federal AGI and tax stays below the resident tax", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, state: "SC", filingStatus: "single", w2s: [w2("primary", 100_000, "SC")] };
    const resident = calculateReturn(base);
    const partYear = calculateReturn({
      ...base,
      partYearStates: [{ state: "SC", residency: "part_year", stateSourceIncomeCents: d(50_000) }],
    });
    const row = partYear.stateReturns!.find((entry) => entry.code === "SC")!;
    expect(row.apportionmentRatio).toBeCloseTo(0.5, 10);
    expect(row.totalTaxCents).toBeLessThan(resident.state.totalTaxCents);
    expect(row.totalTaxCents).toBeGreaterThan(0);
    expectClean(partYear);
  });

  it("NC resident with GA-source wages gets OSTC capped at the NC tax attributable to that income", () => {
    const result = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NC",
      w2s: [w2("primary", 100_000)],
      partYearStates: [
        { state: "NC", residency: "full_year" },
        {
          state: "GA",
          residency: "nonresident",
          stateSourceIncomeCents: d(100_000),
          doubleTaxedIncomeCents: d(100_000),
          actualOtherStateTaxPaidCents: d(9_999),
        },
      ],
    });
    const nc = result.stateReturns!.find((row) => row.code === "NC")!;
    expect(nc.otherStateTaxCreditCents).toBe(nc.apportionedTaxBeforeCreditsCents);
    expect(nc.totalTaxCents).toBe(0);
    expectClean(result);
  });
});
