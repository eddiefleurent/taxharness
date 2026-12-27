import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { nyIt203RefundableCredits } from "../../src/tax/states/jurisdictions/ny-credits.js";
import { runProperty } from "../helpers/property-harness.js";

function wage(cents: number) {
  return {
    id: "w1",
    owner: "primary" as const,
    employer: "Synthetic Employer",
    box1WagesCents: cents,
    box2FedWithheldCents: 0,
    state: "NY",
    box16StateWagesCents: cents,
    box17StateWithheldCents: 0,
  };
}

function child(age: number, qualifyingChildUnder17 = true) {
  return { qualifyingChildUnder17, age, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}

function nyReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "hoh", state: "NY", roundingMode: "wholeDollar", w2s: [], ...overrides };
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

function assertNoIt201CreditLineCollisions(lines: readonly { line: string; label: string; amountCents: number }[]) {
  expect(lines.some((entry) => ["63", "67", "71"].includes(entry.line))).toBe(false);
  const line68Rows = lines.filter((entry) => entry.line === "68");
  expect(line68Rows.length).toBeLessThanOrEqual(1);
  for (const row of line68Rows) {
    expect(row.label.toLowerCase()).toContain("refund");
  }
}

const EIC_ARGS = {
  earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
};

describe("NY Empire State Child Credit, EITC residency, and gross-tax presentation", () => {
  it("pays $1,000 for a child under 4 in both 2025 and 2026 at $0 income", () => {
    for (const taxYear of [2025, 2026] as const) {
      const result = calculateReturn(nyReturn({ taxYear, federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(3)] } }));
      expect(lineCents(result.state.lines, "63")).toBe(100_000);
      expect(result.state.refundableCreditsCents ?? 0).toBe(100_000);
      expect(result.state.refundCents).toBe(100_000);
      expect(result.state.amountOwedCents).toBe(0);
    }
  });

  it("pays $330 (2025) / $500 (2026) for a child ages 4-16 and $0 at age 17", () => {
    const cases: readonly (readonly [2025 | 2026, number])[] = [
      [2025, 33_000],
      [2026, 50_000],
    ];
    for (const [taxYear, expected] of cases) {
      const result = calculateReturn(nyReturn({ taxYear, federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(4)] } }));
      expect(lineCents(result.state.lines, "63")).toBe(expected);
      expect(result.state.refundCents).toBe(expected);
    }
    const seventeen = calculateReturn(nyReturn({ federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(17, false)] } }));
    expect(lineCents(seventeen.state.lines, "63")).toBe(0);
    expect(seventeen.state.refundCents).toBe(0);
  });

  it("floors the ESCC phaseout to full $1,000 federal-AGI bands (IT-213 Line 6)", () => {
    const justOver = calculateReturn(
      nyReturn({ w2s: [wage(7_510_000)], federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(4)] } }),
    );
    expect(justOver.federal.agiCents).toBe(7_510_000);
    expect(lineCents(justOver.state.lines, "63")).toBe(33_000);

    const treasury = calculateReturn(
      nyReturn({
        w2s: [wage(7_500_000)],
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_000 }],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(4)] },
      }),
    );
    expect(treasury.federal.agiCents).toBe(8_500_000);
    expect(lineCents(treasury.state.lines, "33")).toBe(7_500_000);
    expect(lineCents(treasury.state.lines, "63")).toBe(16_500);
  });

  it("keeps IT-201 Line 46 gross and refundable credits full (P1-16 reproducer)", () => {
    const result = calculateReturn(
      nyReturn({ w2s: [wage(6_000_000)], federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(4)] } }),
    );
    expect(lineCents(result.state.lines, "46")).toBe(238_200);
    expect(lineCents(result.state.lines, "63")).toBe(33_000);
    expect(result.state.totalTaxCents).toBe(238_200);
    expect(result.state.refundableCreditsCents ?? 0).toBe(33_000);
    expect(result.state.refundCents).toBe(0);
    expect(result.state.amountOwedCents).toBe(205_200);
    expect(result.state.amountOwedCents).toBe(
      result.state.totalTaxCents -
        (result.state.refundableCreditsCents ?? 0) -
        result.state.withholdingCents -
        result.state.estimatedPaymentsCents,
    );
  });

  it("shows the NY EIC on Line 65 and reconciles resident refund/owed identically", () => {
    const result = calculateReturn(
      nyReturn({ w2s: [wage(1_200_000)], ...EIC_ARGS, federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(8)] } }),
    );
    expect(result.federal.earnedIncomeCreditCents).toBe(408_900);
    expect(lineCents(result.state.lines, "65")).toBe(122_700);
    expect(result.state.refundCents - result.state.amountOwedCents).toBe(
      result.state.withholdingCents +
        result.state.estimatedPaymentsCents +
        (result.state.refundableCreditsCents ?? 0) -
        result.state.totalTaxCents,
    );
  });

  it("keeps 2024 ESCC ceil-of-excess phaseout and excludes dependents without TIN or citizenship", () => {
    const midBand2024 = calculateReturn(
      nyReturn({
        taxYear: 2024,
        roundingMode: "cents",
        w2s: [wage(7_550_000)],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [child(5)] },
      }),
    );
    expect(lineCents(midBand2024.state.lines, "63")).toBe(31_350);

    const noTin = calculateReturn(
      nyReturn({ w2s: [wage(2_000_000)], federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 5, tin: "none" }] } }),
    );
    expect(lineCents(noTin.state.lines, "63")).toBe(0);
  });

  it("denies full-year-only ESCC to both nonresident and part-year IT-203 filers", () => {
    for (const residency of ["nonresident", "part_year"] as const) {
      const result = calculateReturn(
        nyReturn({
          w2s: [wage(1_200_000)],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(2), child(3)] },
          partYearStates: [{ state: "NY", residency, apportionmentRatio: 0.5 }],
        }),
      );
      const row = result.stateReturns?.[0];
      expect(row?.refundCents).toBe(0);
      expect(row?.refundableCreditsCents ?? 0).toBe(0);
      expect(row?.totalTaxCents).toBe(0);
      expect(row?.lines.some((entry) => entry.line === "63")).toBe(false);
    }
  });

  it("denies IT-272 tuition and IT-214 real-property credits on IT-203 while keeping part-year STAR on IT-203 line 61", () => {
    const baseCredits: Partial<TaxReturnInputDraft> = {
      taxYear: 2025,
      filingStatus: "single",
      w2s: [wage(1_000_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(1), child(3)] },
      form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 600_000, nyQualifiedTuitionCents: 600_000 }] },
      nyRealPropertyTaxCredit: { tenure: "homeowner", propertyTaxesPaidCents: 300_000, occupiedSixMonthsOrMore: true },
      nyStarCreditCents: 45_000,
    };
    const partYear = calculateReturn(
      nyReturn({ ...baseCredits, partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }] }),
    );
    const pyRow = partYear.stateReturns?.[0];
    expect(lineCents(pyRow?.lines ?? [], "61")).toBe(45_000);
    expect(pyRow?.refundableCreditsCents ?? 0).toBe(45_000);
    assertNoIt201CreditLineCollisions(pyRow?.lines ?? []);

    const partYearNoStar = calculateReturn(
      nyReturn({
        ...baseCredits,
        nyStarCreditCents: 0,
        partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const pyNoStarRow = partYearNoStar.stateReturns?.[0];
    expect(pyNoStarRow?.refundableCreditsCents ?? 0).toBe(0);
    expect(pyNoStarRow?.refundCents).toBe(0);
    assertNoIt201CreditLineCollisions(pyNoStarRow?.lines ?? []);

    const nonresident = calculateReturn(
      nyReturn({ ...baseCredits, partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.5 }] }),
    );
    const nrRow = nonresident.stateReturns?.[0];
    expect(lineCents(nrRow?.lines ?? [], "61")).toBe(0);
    expect(nrRow?.refundableCreditsCents ?? 0).toBe(0);
    expect(nrRow?.refundCents).toBe(0);
    assertNoIt201CreditLineCollisions(nrRow?.lines ?? []);
  });

  it("applies care then EIC before allocation and refunds only part-year excess", () => {
    const input = {
      prorate: (amount: number) => Math.round(amount * 0.6),
      taxAfterHouseholdCents: 120_000,
      cdccCents: 100_000,
      eitcCents: 50_000,
      starCreditCents: 0,
      localRefundableCreditsCents: 0,
    };
    const nr = nyIt203RefundableCredits({ ...input, isNonresident: true });
    expect(nr.baseTaxCents).toBe(0);
    expect(nr.refundableCreditsCents).toBe(0);
    const py = nyIt203RefundableCredits({ ...input, isNonresident: false });
    expect(py.lines.find(([line]) => line === "42")?.[2]).toBe(20_000);
    expect(py.refundableCreditsCents).toBe(18_000);
    const care = nyIt203RefundableCredits({ ...input, cdccCents: 150_000, isNonresident: false });
    expect(care.lines.find(([line]) => line === "IT-203-ATT-9")?.[2]).toBe(18_000);
    expect(care.refundableCreditsCents).toBe(48_000);
    const zeroTaxBase = nyReturn({
      w2s: [wage(1_200_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(2), child(3)] },
      dependentCareExpensesCents: 400_000,
      dependentCareQualifyingPersons: 2,
    });
    const zeroTaxResident = calculateReturn(zeroTaxBase);
    expect(lineCents(zeroTaxResident.state.lines, "64")).toBeGreaterThan(0);

    const zeroTaxNonresident = calculateReturn({
      ...zeroTaxBase,
      partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.6 }],
    });
    const zeroNrRow = zeroTaxNonresident.stateReturns?.[0];
    expect(zeroNrRow?.totalTaxCents).toBe(0);
    expect(zeroNrRow?.refundableCreditsCents ?? 0).toBe(0);
    expect(zeroNrRow?.refundCents).toBe(0);
    assertNoIt201CreditLineCollisions(zeroNrRow?.lines ?? []);

    const positiveTaxBase = nyReturn({
      w2s: [wage(5_500_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 2,
    });
    const positiveTaxResident = calculateReturn(positiveTaxBase);
    const fullYearCdcc = lineCents(positiveTaxResident.state.lines, "64");
    expect(fullYearCdcc).toBeGreaterThan(0);

    const positiveTaxNonresidentNoCdcc = calculateReturn({
      ...positiveTaxBase,
      dependentCareExpensesCents: 0,
      partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.6 }],
    });
    const positiveTaxNonresident = calculateReturn({
      ...positiveTaxBase,
      partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.6 }],
    });
    const grossNrTax = positiveTaxNonresidentNoCdcc.stateReturns?.[0]?.totalTaxCents ?? 0;
    const netNrRow = positiveTaxNonresident.stateReturns?.[0];
    expect(lineCents(netNrRow?.lines ?? [], "41")).toBe(fullYearCdcc);
    expect(netNrRow?.totalTaxCents).toBeLessThan(grossNrTax);
    expect(netNrRow?.refundableCreditsCents ?? 0).toBe(0);
    expect(netNrRow?.refundCents).toBe(0);

    const positiveTaxPartYear = calculateReturn({
      ...positiveTaxBase,
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.6 }],
    });
    const pyRow = positiveTaxPartYear.stateReturns?.[0];
    expect(lineCents(pyRow?.lines ?? [], "41")).toBe(fullYearCdcc);
    expect(pyRow?.refundableCreditsCents ?? 0).toBe(lineCents(pyRow?.lines ?? [], "IT-203-ATT-9"));
    expect(pyRow?.totalTaxCents).toBe(netNrRow?.totalTaxCents);
  });

  it("caps combined nonresident CDCC and EITC at allocated NY tax with zero refundable payout", () => {
    runProperty({
      name: "NY_IT203_NONRESIDENT_CDCC_EITC_CAP",
      runs: 20,
      baseSeed: 0x4e59_0203,
      generate: (rng) => ({
        wagesDollars: rng.int(12_000, 48_000),
        careDollars: rng.int(1_000, 6_000),
        ratioBasisPoints: rng.int(1_000, 9_000),
      }),
      check: ({ wagesDollars, careDollars, ratioBasisPoints }) => {
        const ratio = ratioBasisPoints / 10_000;
        const base = nyReturn({
          w2s: [wage(wagesDollars * 100)],
          ...EIC_ARGS,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(2), child(6)] },
          dependentCareExpensesCents: careDollars * 100,
          dependentCareQualifyingPersons: 2,
          form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 600_000, nyQualifiedTuitionCents: 600_000 }] },
          nyRealPropertyTaxCredit: { tenure: "homeowner", propertyTaxesPaidCents: 300_000, occupiedSixMonthsOrMore: true },
        });
        const nr = calculateReturn({ ...base, partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: ratio }] });
        const nrRow = nr.stateReturns?.[0];
        expect(nrRow?.refundableCreditsCents ?? 0).toBe(0);
        expect(nrRow?.refundCents).toBe(0);
        expect(nrRow?.totalTaxCents ?? -1).toBeGreaterThanOrEqual(0);
        assertNoIt201CreditLineCollisions(nrRow?.lines ?? []);

        const py = calculateReturn({ ...base, partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: ratio }] });
        const pyRow = py.stateReturns?.[0];
        const pyCreditSum = lineCents(pyRow?.lines ?? [], "IT-203-ATT-9") + lineCents(pyRow?.lines ?? [], "IT-203-ATT-10");
        expect(pyRow?.refundableCreditsCents ?? 0).toBe(pyCreditSum);
        assertNoIt201CreditLineCollisions(pyRow?.lines ?? []);
      },
    });
  });

  it("never refunds unused nonresident EITC, but keeps part-year EITC refundable", () => {
    const base = nyReturn({
      w2s: [wage(1_200_000)],
      ...EIC_ARGS,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(17, false)] },
    });
    const resident = calculateReturn(base);
    expect(resident.federal.earnedIncomeCreditCents).toBe(408_900);
    expect(resident.state.refundCents).toBeGreaterThan(0);

    const nonresident = calculateReturn({ ...base, partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.5 }] });
    const nrRow = nonresident.stateReturns?.[0];
    if (!nrRow) throw new Error("Missing NY return");
    expect(nrRow.totalTaxCents).toBe(0);
    expect(nrRow.refundableCreditsCents ?? 0).toBe(0);
    expect(nrRow.refundCents).toBe(0);
    expect(nrRow.amountOwedCents).toBe(0);

    const partYear = calculateReturn({ ...base, partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }] });
    const pyRow = partYear.stateReturns?.[0];
    if (!pyRow) throw new Error("Missing NY return");
    expect(pyRow.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(pyRow.refundCents).toBe(pyRow.refundableCreditsCents ?? 0);
  });

  it("keeps part-year totalTaxCents gross before refundable credits for other-state credit caps", () => {
    const base = nyReturn({
      w2s: [wage(4_500_000)],
      ...EIC_ARGS,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(8)] },
    });
    const resident = calculateReturn(base);
    expect(resident.state.totalTaxCents).toBeGreaterThan(0);
    const partYear = calculateReturn({ ...base, partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }] });
    const row = partYear.stateReturns?.[0];
    if (!row) throw new Error("Missing NY return");
    expect(row.apportionedTaxBeforeCreditsCents).toBeGreaterThan(0);
    expect(row.apportionedTaxBeforeCreditsCents).toBeLessThan(resident.state.totalTaxCents);
    expect(row.totalTaxCents).toBe(row.apportionedTaxBeforeCreditsCents - row.otherStateTaxCreditCents);
    expect(row.refundCents - row.amountOwedCents).toBe(
      row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
    );
  });

  it("ESCC is nonincreasing in federal AGI, invariant within a floored $1,000 band, and larger under age 4", () => {
    runProperty({
      name: "NY_ESCC_PHASEOUT_LAWS",
      runs: 24,
      baseSeed: 0x4e59_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        under4Age: rng.int(0, 3),
        olderAge: rng.int(4, 16),
        wagesDollars: rng.int(70_000, 95_000),
        bandOffsetDollars: rng.int(0, 999),
      }),
      check: ({ taxYear, under4Age, olderAge, wagesDollars, bandOffsetDollars }) => {
        const at = (age: number, dollars: number) =>
          lineCents(
            calculateReturn(
              nyReturn({
                taxYear,
                w2s: [wage(dollars * 100)],
                federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(age)] },
              }),
            ).state.lines,
            "63",
          );
        const younger = at(under4Age, wagesDollars);
        const older = at(olderAge, wagesDollars);
        expect(younger).toBeGreaterThanOrEqual(older);
        expect(at(olderAge, wagesDollars + 5_000)).toBeLessThanOrEqual(older);
        const flooredWages = wagesDollars - (wagesDollars % 1_000);
        expect(at(olderAge, flooredWages + bandOffsetDollars)).toBe(at(olderAge, flooredWages));
      },
    });
  });
});
