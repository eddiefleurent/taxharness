import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const halfUp = (numerator: number, denominator: number): number => Math.floor((2 * numerator + denominator) / (2 * denominator));

function w2(owner: "primary" | "spouse", dollars: number, state: string) {
  return { id: `w-${owner}-${dollars}-${state}`, owner, employer: "Employer", state, box1WagesCents: d(dollars), box2FedWithheldCents: 0 };
}
function dep(age: number) {
  return { age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}
function expectClean(result: ReturnType<typeof calculateReturn>) {
  expect(result.invariants).toEqual([]);
}
function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

const AR_EDGES_BY_YEAR: Record<2025 | 2026, readonly number[]> = {
  2025: [d(5_599), d(11_199), d(15_999), d(26_399)],
  2026: [d(5_799), d(11_499), d(16_499), d(27_199)],
};
const AR_RATES = [0, 20_000, 30_000, 34_000];
function arBracketTaxCents(taxableCents: number, year: 2025 | 2026): number {
  const rates = [...AR_RATES, year === 2025 ? 39_000 : 37_000];
  let lower = 0;
  let total = 0;
  for (const [index, edge] of [...AR_EDGES_BY_YEAR[year], Number.MAX_SAFE_INTEGER].entries()) {
    total += halfUp(Math.max(0, Math.min(taxableCents, edge) - lower) * rates[index]!, 1_000_000);
    lower = edge;
  }
  return total;
}
function arUpperTaxCents(taxableCents: number, year: 2025 | 2026): number {
  const top = year === 2025 ? 39_000 : 37_000;
  const highThreshold = year === 2025 ? d(100_000) : d(100_500);
  const base = year === 2025 ? d(3_809) : d(3_635);
  if (taxableCents >= highThreshold) return base + halfUp((taxableCents - highThreshold) * top, 1_000_000);
  const lowerLimit = year === 2025 ? d(94_700) : d(97_500);
  const bands = Math.ceil((taxableCents - lowerLimit) / d(100));
  const firstAdjustment = year === 2025 ? d(310) : d(290);
  const lastSubtraction = year === 2025 ? d(89) + 30 : d(81) + 60;
  const adjustment = Math.max(0, firstAdjustment - (bands - 1) * d(10));
  return Math.min(base, halfUp(taxableCents * top, 1_000_000) - lastSubtraction - adjustment);
}
function arTaxBeforeCreditCents(taxableCents: number, year: 2025 | 2026): number {
  const dollars = Math.floor(taxableCents / 100);
  const maxTableDollars = year === 2025 ? 100_000 : 100_500;
  if (taxableCents <= 0 || dollars > maxTableDollars) return arExactTaxCents(taxableCents, year);
  const rowStart = dollars <= 75_000 ? dollars - (dollars % 100) : dollars - ((dollars - 1) % 100);
  const midpointTax = arExactTaxCents(d(rowStart + 50), year);
  return Math.floor((midpointTax + 50) / 100) * 100;
}
function arExactTaxCents(taxableCents: number, year: 2025 | 2026): number {
  const lowerLimit = year === 2025 ? d(94_700) : d(97_500);
  if (taxableCents > lowerLimit) return arUpperTaxCents(taxableCents, year);
  return Math.min(arBracketTaxCents(taxableCents, year), arUpperTaxCents(lowerLimit + 1, year));
}
function arAdditionalQualifiedCreditCents(taxableCents: number, filers: number, year: 2025 | 2026): number {
  const fullDollars = year === 2025 ? 26_500 : 27_300;
  if (taxableCents > d(fullDollars + 1_100)) return 0;
  const perFiler = taxableCents <= d(fullDollars) ? 60 : Math.max(0, 60 - Math.ceil((taxableCents - d(fullDollars)) / d(100)) * 5);
  return d(perFiler) * filers;
}
interface ArCase {
  year: 2025 | 2026;
  status: "single" | "mfj" | "hoh" | "mfs";
  wages: number;
  deps?: number;
  blindFilarCount?: number;
  seniorFilarCount?: number;
  retirementExemptionCents?: number;
}
function arWagesOracle(input: ArCase): { taxableCents: number; totalCents: number; bracketCents: number; creditsCents: number } {
  const filers = input.status === "mfj" ? 2 : 1;
  const stdDed = input.year === 2025 ? d(2_470) : d(2_540);
  const netAgi = Math.max(0, d(input.wages) - (input.retirementExemptionCents ?? 0));
  const taxableCents = Math.max(0, netAgi - stdDed * filers);
  const bracketCents = arTaxBeforeCreditCents(taxableCents, input.year);
  const baseCount = input.status === "mfj" || input.status === "hoh" ? 2 : 1;
  const agedSpecial = (input.retirementExemptionCents ?? 0) === 0 ? (input.seniorFilarCount ?? 0) : 0;
  const personal = d(29) * (baseCount + (input.deps ?? 0) + (input.seniorFilarCount ?? 0) + (input.blindFilarCount ?? 0) + agedSpecial);
  const creditsCents = Math.min(bracketCents, personal + arAdditionalQualifiedCreditCents(taxableCents, filers, input.year));
  return { taxableCents, totalCents: bracketCents - creditsCents, bracketCents, creditsCents };
}

describe("AR 2025-2026 brackets, standard deduction, and personal credits", () => {
  it.each([
    { year: 2025, status: "single", wages: 50_000 },
    { year: 2026, status: "single", wages: 50_000 },
    { year: 2025, status: "mfj", wages: 80_000 },
    { year: 2026, status: "mfj", wages: 80_000 },
    { year: 2025, status: "hoh", wages: 40_000 },
    { year: 2026, status: "hoh", wages: 40_000 },
    { year: 2025, status: "mfs", wages: 50_000 },
    { year: 2026, status: "mfs", wages: 50_000 },
    { year: 2025, status: "single", wages: 150_000 },
    { year: 2026, status: "single", wages: 150_000 },
    { year: 2025, status: "single", wages: 95_500 },
    { year: 2026, status: "single", wages: 95_500 },
  ] as const)("wages-only %s %s $%i", (input) => {
    const expected = arWagesOracle(input);
    const result = calculateReturn({
      taxYear: input.year,
      state: "AR",
      filingStatus: input.status,
      w2s: [w2("primary", input.wages, "AR")],
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(lineCents(result, "6")).toBe(expected.bracketCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });
  it.each([2025, 2026] as const)("blind filer gets an extra $29 personal credit in %i", (year) => {
    const plain = arWagesOracle({ year, status: "single", wages: 50_000 });
    const blind = arWagesOracle({ year, status: "single", wages: 50_000, blindFilarCount: 1 });
    const result = calculateReturn({
      taxYear: year,
      state: "AR",
      filingStatus: "single",
      primaryBlind: true,
      w2s: [w2("primary", 50_000, "AR")],
    });
    expect(result.state.totalTaxCents).toBe(blind.totalCents);
    expect(result.state.totalTaxCents).toBe(plain.totalCents - d(29));
    expectClean(result);
  });
  it.each([2025, 2026] as const)("senior without retirement exemption gets age and 65-special credits in %i", (year) => {
    const expected = arWagesOracle({ year, status: "single", wages: 50_000, seniorFilarCount: 1 });
    const result = calculateReturn({
      taxYear: year,
      state: "AR",
      filingStatus: "single",
      primaryAge: 67,
      w2s: [w2("primary", 50_000, "AR")],
    });
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });
  it("applies the $6,000 retirement exemption and loses the 65-special credit", () => {
    const expected = arWagesOracle({
      year: 2025,
      status: "single",
      wages: 30_000,
      seniorFilarCount: 1,
      retirementExemptionCents: d(6_000),
    });
    const result = calculateReturn({
      taxYear: 2025,
      state: "AR",
      filingStatus: "single",
      primaryAge: 67,
      form1099Rs: [
        {
          id: "r-1",
          payer: "Pension",
          box1GrossDistributionCents: d(30_000),
          box2aTaxableAmountCents: d(30_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
    });
    expect(lineCents(result, "2c")).toBe(d(6_000));
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });
  it("exempts 50% of net long-term capital gain", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "AR",
      filingStatus: "single",
      w2s: [w2("primary", 20_000, "AR")],
      capitalLots: [
        {
          id: "lt-1",
          source: "1099-b",
          broker: "Broker",
          description: "Stock",
          term: "long",
          covered: true,
          proceedsCents: d(30_000),
          costBasisCents: d(10_000),
          washSaleDisallowedCents: 0,
          dateAcquired: "2023-01-01",
          dateSold: "2025-06-01",
        },
      ],
    });
    const taxable = d(40_000) - d(10_000) - d(2_470);
    const bracket = arTaxBeforeCreditCents(taxable, 2025);
    expect(lineCents(result, "2b")).toBe(d(10_000));
    expect(result.state.taxableIncomeCents).toBe(taxable);
    expect(result.state.totalTaxCents).toBe(bracket - d(29) - d(5));
    expectClean(result);
  });
  it("subtracts the $17,000 taxable Social Security amount when wages make 85% taxable", () => {
    const taxableCents = d(40_000) - d(2_470);
    const result = calculateReturn({
      taxYear: 2025,
      state: "AR",
      filingStatus: "single",
      primaryAge: 62,
      w2s: [w2("primary", 40_000, "AR")],
      ssa1099s: [{ box5NetBenefitsCents: d(20_000), recipient: "primary" }],
    });
    expect(result.federal.socialSecurityTaxableCents).toBe(d(17_000));
    expect(result.state.taxableIncomeCents).toBe(taxableCents);
    expect(result.state.totalTaxCents).toBe(arTaxBeforeCreditCents(taxableCents, 2025) - d(29));
    expectClean(result);
  });

  it("MFJ spouse blind gets an extra $29 personal credit; MFS spouse blind is ignored", () => {
    const mfjExpected = arWagesOracle({ year: 2025, status: "mfj", wages: 50_000, blindFilarCount: 1 });
    const mfj = calculateReturn({ taxYear: 2025, state: "AR", filingStatus: "mfj", spouseBlind: true, w2s: [w2("primary", 50_000, "AR")] });
    expect(lineCents(mfj, "7")).toBe(d(87));
    expect(mfj.state.totalTaxCents).toBe(mfjExpected.totalCents);
    const mfsExpected = arWagesOracle({ year: 2025, status: "mfs", wages: 50_000 });
    const mfs = calculateReturn({ taxYear: 2025, state: "AR", filingStatus: "mfs", spouseBlind: true, w2s: [w2("primary", 50_000, "AR")] });
    expect(lineCents(mfs, "7")).toBe(d(29));
    expect(mfs.state.totalTaxCents).toBe(mfsExpected.totalCents);
    expectClean(mfj);
    expectClean(mfs);
  });
  it("low-income table zeroes tax at the 2025 single threshold and caps at the ceiling", () => {
    const zeroResult = calculateReturn({ taxYear: 2025, state: "AR", filingStatus: "single", w2s: [w2("primary", 14_643, "AR")] });
    expect(zeroResult.state.totalTaxCents).toBe(0);
    const ceiling = calculateReturn({ taxYear: 2025, state: "AR", filingStatus: "single", w2s: [w2("primary", 17_500, "AR")] });
    expect(ceiling.state.totalTaxCents).toBe(d(222) - d(29) - d(60));
    const above = calculateReturn({ taxYear: 2025, state: "AR", filingStatus: "single", w2s: [w2("primary", 17_501, "AR")] });
    const regular = arWagesOracle({ year: 2025, status: "single", wages: 17_501 });
    expect(above.state.totalTaxCents).toBe(regular.totalCents);
    expectClean(zeroResult);
    expectClean(ceiling);
    expectClean(above);
  });
});

function idWagesOracle(input: {
  year: 2025 | 2026;
  status: "single" | "mfj" | "hoh" | "mfs";
  wages: number;
  exemptions: number;
  qualifyingChildren: number;
  schedule1ACents?: number;
  requiredToFile?: boolean;
  federalExtraStdCents?: number;
  pbfWaived?: boolean;
}): { taxableCents: number; taxBeforeCreditsCents: number; totalCents: number; refundableCents: number } {
  const federalStd = {
    2025: { single: 15_750, mfj: 31_500, hoh: 23_625, mfs: 15_750 },
    2026: { single: 16_100, mfj: 32_200, hoh: 24_150, mfs: 16_100 },
  }[input.year][input.status];
  const boundDollars = {
    2025: input.status === "single" || input.status === "mfs" ? 4_811 : 9_622,
    2026: input.status === "single" || input.status === "mfs" ? 4_938 : 9_876,
  }[input.year];
  const taxableCents = Math.max(0, d(input.wages) - d(federalStd) - (input.federalExtraStdCents ?? 0) - (input.schedule1ACents ?? 0));
  const excess = Math.max(0, taxableCents - d(boundDollars));
  const taxBeforeCreditsCents = halfUp(excess * 53_000, 1_000_000);
  const ctc = input.year === 2025 ? input.qualifyingChildren * d(205) : 0;
  const afterCtc = Math.max(0, taxBeforeCreditsCents - ctc);
  const required = input.requiredToFile ?? taxableCents > 0;
  const beforeGrocery = afterCtc + (required && input.pbfWaived !== true ? d(10) : 0);
  const grocery = input.exemptions * d(155);
  return {
    taxableCents,
    taxBeforeCreditsCents,
    totalCents: Math.max(0, beforeGrocery - grocery),
    refundableCents: Math.max(0, grocery - beforeGrocery),
  };
}

describe("ID 2025-2026 flat 5.3% rate, federal-standard conformity, and credits", () => {
  it.each([
    { year: 2025, status: "single", wages: 40_000, exemptions: 1 },
    { year: 2026, status: "single", wages: 40_000, exemptions: 1 },
    { year: 2025, status: "mfj", wages: 80_000, exemptions: 2 },
    { year: 2026, status: "mfj", wages: 80_000, exemptions: 2 },
    { year: 2025, status: "hoh", wages: 45_000, exemptions: 1 },
    { year: 2026, status: "mfs", wages: 35_000, exemptions: 1 },
  ] as const)("wages-only %s %s $%i", (input) => {
    const expected = idWagesOracle({ ...input, qualifyingChildren: 0 });
    const result = calculateReturn({
      taxYear: input.year,
      state: "ID",
      filingStatus: input.status,
      w2s: [w2("primary", input.wages, "ID")],
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(lineCents(result, "4")).toBe(expected.taxBeforeCreditsCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expect(result.state.refundableCreditsCents ?? 0).toBe(expected.refundableCents);
    expectClean(result);
  });

  it.each([2025, 2026] as const)("zero-tax threshold applies before the 5.3%% rate in %i", (year) => {
    const bound = year === 2025 ? 4_811 : 4_938;
    const federalStd = year === 2025 ? 15_750 : 16_100;
    const result = calculateReturn({ taxYear: year, state: "ID", filingStatus: "single", w2s: [w2("primary", federalStd + bound, "ID")] });
    expect(result.state.taxableIncomeCents).toBe(d(bound));
    expect(lineCents(result, "4")).toBe(0);
    expectClean(result);
  });

  it("allows the $205 Idaho child tax credit in 2025 and none after the 2026 sunset", () => {
    const cases = [
      { year: 2025, ctc: d(205) },
      { year: 2026, ctc: 0 },
    ] as const;
    for (const { year, ctc } of cases) {
      const expected = idWagesOracle({ year, status: "single", wages: 60_000, exemptions: 2, qualifyingChildren: 1 });
      const result = calculateReturn({
        taxYear: year,
        state: "ID",
        filingStatus: "single",
        w2s: [w2("primary", 60_000, "ID")],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [dep(8)] },
      });
      expect(lineCents(result, "4a")).toBe(ctc);
      expect(result.state.totalTaxCents).toBe(expected.totalCents);
      expectClean(result);
    }
  });

  it.each([2025, 2026] as const)("grocery credit is a flat $155 per exemption with no senior bonus in %i", (year) => {
    const result = calculateReturn({
      taxYear: year,
      state: "ID",
      filingStatus: "single",
      primaryAge: 67,
      w2s: [w2("primary", 40_000, "ID")],
    });
    expect(lineCents(result, "4b")).toBe(d(155));
    expectClean(result);
  });

  it("subtracts the full Schedule 1-A total including auto loan interest", () => {
    const expected = idWagesOracle({
      year: 2025,
      status: "single",
      wages: 60_000,
      exemptions: 1,
      qualifyingChildren: 0,
      schedule1ACents: d(5_000),
    });
    const result = calculateReturn({
      taxYear: 2025,
      state: "ID",
      filingStatus: "single",
      w2s: [w2("primary", 60_000, "ID")],
      obbbDeductions: { qualifiedAutoLoanInterestCents: d(5_000) },
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it("subtracts qualified tips through the same Schedule 1-A line", () => {
    const expected = idWagesOracle({
      year: 2025,
      status: "single",
      wages: 60_000,
      exemptions: 1,
      qualifyingChildren: 0,
      schedule1ACents: d(4_000),
    });
    const result = calculateReturn({
      taxYear: 2025,
      state: "ID",
      filingStatus: "single",
      w2s: [w2("primary", 60_000, "ID")],
      obbbDeductions: { qualifiedTipsCents: d(4_000) },
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it.each([
    { year: 2025, status: "single", wages: 40_000, exemptions: 1, federalExtraStdCents: d(2_000), blind: { primaryBlind: true } },
    { year: 2026, status: "single", wages: 40_000, exemptions: 1, federalExtraStdCents: d(2_050), blind: { primaryBlind: true } },
    { year: 2025, status: "mfj", wages: 60_000, exemptions: 2, federalExtraStdCents: d(1_600), blind: { spouseBlind: true } },
    { year: 2026, status: "mfj", wages: 60_000, exemptions: 2, federalExtraStdCents: d(1_650), blind: { spouseBlind: true } },
  ] as const)("waives the $10 Permanent Building Fund tax for a blind filer in %i %s", (input) => {
    const expected = idWagesOracle({ ...input, qualifyingChildren: 0, pbfWaived: true });
    const result = calculateReturn({
      taxYear: input.year,
      state: "ID",
      filingStatus: input.status,
      ...input.blind,
      w2s: [w2("primary", input.wages, "ID")],
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expect(result.state.lines.some((row) => row.line === "29")).toBe(false);
    expectClean(result);
  });

  it("still charges the $10 Permanent Building Fund tax when only an MFS spouse is blind", () => {
    const expected = idWagesOracle({ year: 2025, status: "mfs", wages: 40_000, exemptions: 1, qualifyingChildren: 0 });
    const result = calculateReturn({
      taxYear: 2025,
      state: "ID",
      filingStatus: "mfs",
      spouseBlind: true,
      w2s: [w2("primary", 40_000, "ID")],
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expect(lineCents(result, "29")).toBe(d(10));
    expectClean(result);
  });

  it("charges no Permanent Building Fund tax when no Idaho return is required", () => {
    const result = calculateReturn({ taxYear: 2025, state: "ID", filingStatus: "single", w2s: [w2("primary", 10_000, "ID")] });
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.refundableCreditsCents).toBe(d(155));
    expect(result.state.lines.some((row) => row.line === "29")).toBe(false);
    expectClean(result);
  });
});
