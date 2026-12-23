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

const OR_FEDERAL_EDGES: Record<string, readonly number[]> = {
  "2025-single": [d(11_925), d(48_475), d(103_350)],
  "2025-mfj": [d(23_850), d(96_950), d(206_700)],
  "2025-hoh": [d(17_000), d(64_850), d(103_350)],
  "2026-single": [d(12_400), d(50_400), d(105_700)],
  "2026-mfj": [d(24_800), d(100_800), d(211_400)],
  "2026-hoh": [d(17_700), d(67_450), d(105_700)],
};
const OR_FEDERAL_STD: Record<string, Record<string, number>> = {
  "2025": { single: d(15_750), mfj: d(31_500), hoh: d(23_625) },
  "2026": { single: d(16_100), mfj: d(32_200), hoh: d(24_150) },
};
function federalTaxWagesCents(
  year: 2025 | 2026,
  status: string,
  wagesDollars: number,
  extraStdCents = 0,
  stdOverrideCents?: number,
): number {
  const baseStatus = status === "mfj" ? "mfj" : status === "hoh" ? "hoh" : "single";
  const std = stdOverrideCents ?? OR_FEDERAL_STD[`${year}`]![baseStatus]!;
  const edges = OR_FEDERAL_EDGES[`${year}-${baseStatus}`]!;
  const rates = [100_000, 120_000, 220_000, 240_000];
  const taxable = Math.max(0, d(wagesDollars) - std - extraStdCents);
  let lower = 0;
  let total = 0;
  for (const [index, edge] of [...edges, Number.MAX_SAFE_INTEGER].entries()) {
    total += halfUp(Math.max(0, Math.min(taxable, edge) - lower) * rates[index]!, 1_000_000);
    lower = edge;
  }
  return total;
}
function orMidpointCents(taxableCents: number): number {
  if (taxableCents < d(20)) return 0;
  if (taxableCents < d(50)) return d(35);
  if (taxableCents < d(100)) return d(75);
  if (taxableCents >= d(50_000)) return taxableCents;
  return Math.floor(taxableCents / d(100)) * d(100) + d(50);
}
function orBracketTaxCents(taxableCents: number, year: 2025 | 2026, jointSchedule: boolean): number {
  const singleEdges = year === 2025 ? [d(4_400), d(11_100), d(125_000)] : [d(4_550), d(11_400), d(125_000)];
  const edges = jointSchedule ? singleEdges.map((edge) => edge * 2) : singleEdges;
  const rates = [47_500, 67_500, 87_500, 99_000];
  const income = orMidpointCents(Math.max(0, taxableCents));
  let lower = 0;
  let total = 0;
  for (const [index, edge] of [...edges, Number.MAX_SAFE_INTEGER].entries()) {
    const slice = Math.max(0, Math.min(income, edge) - lower);
    total += Math.floor((slice * rates[index]! + 50 * 1_000_000) / (100 * 1_000_000)) * 100;
    lower = edge;
  }
  return total;
}
function orFederalSubtractionCapCents(year: 2025 | 2026, status: string, agiCents: number): number {
  const cap = d(year === 2025 ? 8_500 : 8_750) * (status === "mfs" ? 0.5 : 1);
  const split = status === "single" || status === "mfs";
  const threshold = d(split ? 125_000 : 250_000);
  if (agiCents < threshold) return cap;
  const band = Math.floor((agiCents - threshold) / d(split ? 5_000 : 10_000)) + 1;
  if (band >= 5) return 0;
  return Math.max(0, cap - band * Math.floor(cap / 5));
}
interface OrCase {
  year: 2025 | 2026;
  status: "single" | "mfj" | "hoh" | "mfs";
  wages: number;
  exemptions?: number;
  blindOrSeniorBoxes?: number;
  spouseItemizes?: boolean;
  federalExtraStdCents?: number;
  federalDeductionOverrideCents?: number;
  federalObbbCents?: number;
  orObbbSubtractionCents?: number;
}
function orWagesOracle(input: OrCase): { taxableCents: number; taxCents: number; totalCents: number; federalSubtractionCents: number } {
  const fedTax = federalTaxWagesCents(
    input.year,
    input.status,
    input.wages,
    (input.federalExtraStdCents ?? 0) + (input.federalObbbCents ?? 0),
    input.federalDeductionOverrideCents,
  );
  const agi = d(input.wages);
  const federalSubtractionCents = Math.min(fedTax, orFederalSubtractionCapCents(input.year, input.status, agi));
  const stdBase = {
    2025: { single: 2_835, mfj: 5_670, hoh: 4_560, mfs: 2_835 },
    2026: { single: 2_910, mfj: 5_820, hoh: 4_685, mfs: 2_910 },
  }[input.year][input.status];
  const perBox = input.status === "single" || input.status === "hoh" ? d(1_200) : d(1_000);
  const stdDed = input.spouseItemizes ? 0 : d(stdBase) + (input.blindOrSeniorBoxes ?? 0) * perBox;
  const taxableCents = Math.max(0, agi - federalSubtractionCents - (input.orObbbSubtractionCents ?? 0) - stdDed);
  const jointSchedule = input.status === "mfj" || input.status === "hoh";
  const taxCents = orBracketTaxCents(taxableCents, input.year, jointSchedule);
  const exemptionLimit = d(input.status === "single" || input.status === "mfs" ? 100_000 : 200_000);
  const exemptionCredit =
    agi > exemptionLimit ? 0 : (input.exemptions ?? (input.status === "mfj" ? 2 : 1)) * d(input.year === 2025 ? 256 : 263);
  return { taxableCents, taxCents, totalCents: Math.max(0, taxCents - exemptionCredit), federalSubtractionCents };
}

describe("OR 2025-2026 brackets, standard deduction, exemption, and federal subtraction", () => {
  it.each([
    { year: 2025, status: "single", wages: 30_000 },
    { year: 2026, status: "single", wages: 30_000 },
    { year: 2025, status: "mfj", wages: 60_000 },
    { year: 2026, status: "mfj", wages: 60_000 },
    { year: 2025, status: "hoh", wages: 45_000 },
    { year: 2026, status: "hoh", wages: 45_000 },
    { year: 2025, status: "mfs", wages: 30_000 },
    { year: 2025, status: "single", wages: 120_000 },
    { year: 2026, status: "single", wages: 125_000 },
    { year: 2025, status: "single", wages: 145_000 },
    { year: 2026, status: "mfj", wages: 260_000 },
  ] as const)("wages-only %s %s $%i", (input) => {
    const expected = orWagesOracle(input);
    const result = calculateReturn({
      taxYear: input.year,
      state: "OR",
      filingStatus: input.status,
      w2s: [w2("primary", input.wages, "OR")],
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(lineCents(result, "20")).toBe(expected.taxCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it.each([2025, 2026] as const)("blind filer gets the $1,200 single standard-deduction addition in %i", (year) => {
    const expected = orWagesOracle({
      year,
      status: "single",
      wages: 30_000,
      blindOrSeniorBoxes: 1,
      federalExtraStdCents: d(year === 2025 ? 2_000 : 2_050),
    });
    const result = calculateReturn({
      taxYear: year,
      state: "OR",
      filingStatus: "single",
      primaryBlind: true,
      w2s: [w2("primary", 30_000, "OR")],
    });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it("MFJ spouse age 65 gets the $1,000 addition", () => {
    const expected = orWagesOracle({
      year: 2025,
      status: "mfj",
      wages: 60_000,
      blindOrSeniorBoxes: 1,
      federalExtraStdCents: d(1_600) + d(6_000),
    });
    const result = calculateReturn({ taxYear: 2025, state: "OR", filingStatus: "mfj", spouseAge: 67, w2s: [w2("primary", 60_000, "OR")] });
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it("MFS standard deduction is zero when the spouse itemizes", () => {
    const expected = orWagesOracle({ year: 2025, status: "mfs", wages: 30_000, spouseItemizes: true, federalDeductionOverrideCents: 0 });
    const result = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "mfs",
      spouseItemizes: true,
      w2s: [w2("primary", 30_000, "OR")],
    });
    expect(lineCents(result, "17")).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expectClean(result);
  });

  it("subtracts the $17,000 taxable Social Security amount when wages make 85% taxable", () => {
    const federalTaxCents = d(1_192.5) + halfUp(d(29_325) * 120_000, 1_000_000);
    const taxableCents = d(57_000) - federalTaxCents - d(17_000) - d(2_835);
    const result = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "single",
      primaryAge: 62,
      w2s: [w2("primary", 40_000, "OR")],
      ssa1099s: [{ box5NetBenefitsCents: d(20_000), recipient: "primary" }],
    });
    expect(result.federal.socialSecurityTaxableCents).toBe(d(17_000));
    expect(lineCents(result, "10")).toBe(federalTaxCents);
    expect(result.state.taxableIncomeCents).toBe(taxableCents);
    expect(result.state.totalTaxCents).toBe(orBracketTaxCents(taxableCents, 2025, false) - d(256));
    expectClean(result);
  });

  it.each([2025, 2026] as const)("MFJ spouse blind gets the $1,000 addition in %i", (year) => {
    const expected = orWagesOracle({ year, status: "mfj", wages: 30_000, blindOrSeniorBoxes: 1 });
    const result = calculateReturn({
      taxYear: year,
      state: "OR",
      filingStatus: "mfj",
      spouseBlind: true,
      w2s: [w2("primary", 30_000, "OR")],
    });
    expect(lineCents(result, "17")).toBe(d(year === 2025 ? 6_670 : 6_820));
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it("MFS spouse blind is ignored for the Oregon standard deduction", () => {
    const expected = orWagesOracle({ year: 2025, status: "mfs", wages: 30_000 });
    const result = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "mfs",
      spouseBlind: true,
      w2s: [w2("primary", 30_000, "OR")],
    });
    expect(lineCents(result, "17")).toBe(d(2_835));
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it("MFS spouse itemizing zeroes the standard deduction even with blind and age-65 boxes", () => {
    const expected = orWagesOracle({
      year: 2025,
      status: "mfs",
      wages: 30_000,
      blindOrSeniorBoxes: 2,
      spouseItemizes: true,
      federalDeductionOverrideCents: 0,
    });
    const result = calculateReturn({
      taxYear: 2025,
      state: "OR",
      filingStatus: "mfs",
      spouseItemizes: true,
      primaryBlind: true,
      primaryAge: 67,
      w2s: [w2("primary", 30_000, "OR")],
    });
    expect(lineCents(result, "17")).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it.each([2025, 2026] as const)("subtracts OBBB tips and overtime, plus vehicle loan interest only in %i", (year) => {
    const orSubtractionCents = d(year === 2025 ? 12_000 : 7_000);
    const expected = orWagesOracle({
      year,
      status: "single",
      wages: 60_000,
      federalObbbCents: d(12_000),
      orObbbSubtractionCents: orSubtractionCents,
    });
    const result = calculateReturn({
      taxYear: year,
      state: "OR",
      filingStatus: "single",
      w2s: [w2("primary", 60_000, "OR")],
      obbbDeductions: { qualifiedTipsCents: d(4_000), qualifiedOvertimeCents: d(3_000), qualifiedAutoLoanInterestCents: d(5_000) },
    });
    expect(lineCents(result, "13")).toBe(orSubtractionCents);
    expect(result.state.taxableIncomeCents).toBe(expected.taxableCents);
    expect(result.state.totalTaxCents).toBe(expected.totalCents);
    expectClean(result);
  });

  it.each([2025, 2026] as const)("exemption credit ends above the AGI limit in %i", (year) => {
    const atLimit = calculateReturn({ taxYear: year, state: "OR", filingStatus: "single", w2s: [w2("primary", 100_000, "OR")] });
    const aboveLimit = calculateReturn({ taxYear: year, state: "OR", filingStatus: "single", w2s: [w2("primary", 100_001, "OR")] });
    expect(lineCents(atLimit, "25")).toBe(d(year === 2025 ? 256 : 263));
    expect(lineCents(aboveLimit, "25")).toBe(0);
    expectClean(atLimit);
    expectClean(aboveLimit);
  });
});

describe("OR Kids Credit and earned income credit 2025-2026", () => {
  function kidsReturn(
    year: 2025 | 2026,
    wages: number,
    ages: number[],
    status: "single" | "mfj" | "mfs" = "mfj",
    obbbDeductions?: { qualifiedTipsCents?: number; qualifiedOvertimeCents?: number; qualifiedAutoLoanInterestCents?: number },
  ) {
    return calculateReturn({
      taxYear: year,
      state: "OR",
      filingStatus: status,
      w2s: [w2("primary", wages, "OR")],
      ...(obbbDeductions ? { obbbDeductions } : {}),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: ages.map(dep) },
    });
  }

  it("pays $1,050 per child under 6 up to five children, none for MFS or age 6", () => {
    expect(lineCents(kidsReturn(2025, 20_000, [2, 4]), "35")).toBe(d(2_100));
    expect(lineCents(kidsReturn(2025, 20_000, [0, 1, 2, 3, 4, 5, 5]), "35")).toBe(d(5_250));
    expect(lineCents(kidsReturn(2025, 20_000, [6]), "35")).toBe(0);
    expect(lineCents(kidsReturn(2025, 20_000, [2], "mfs"), "35")).toBe(0);
    expectClean(kidsReturn(2025, 20_000, [2]));
  });

  it("uses Oregon qualifying income, not federal AGI, for the $26,550 to $31,550 phaseout", () => {
    expect(lineCents(kidsReturn(2025, 26_550, [2]), "35")).toBe(d(1_050));
    expect(lineCents(kidsReturn(2025, 29_050, [2]), "35")).toBe(d(525));
    expect(lineCents(kidsReturn(2025, 31_550, [2]), "35")).toBe(0);
    expect(lineCents(kidsReturn(2025, 32_000, [2]), "35")).toBe(0);
  });

  it("single $29,050 wages: the $1,357.50 federal tax subtraction raises the credit above the $525 AGI midpoint", () => {
    const federalTaxCents = 119_250 + halfUp(d(1_375) * 120_000, 1_000_000);
    const qualifyingCents = d(29_050) - federalTaxCents;
    const excessCents = qualifyingCents - d(26_550);
    const pctPoints = Math.floor((excessCents * 100 + d(2_500)) / d(5_000));
    const expectedCents = d(1_050) - halfUp(d(1_050) * pctPoints, 100);
    const result = kidsReturn(2025, 29_050, [2], "single");
    expect(lineCents(result, "10")).toBe(federalTaxCents);
    expect(expectedCents).toBe(80_850);
    expect(lineCents(result, "35")).toBe(expectedCents);
    expectClean(result);
  });

  it.each([2025, 2026] as const)("adds deducted tips, overtime, and 2025 vehicle interest back for Kids Credit in %i", (year) => {
    const obbbDeductions = { qualifiedTipsCents: d(2_000), qualifiedOvertimeCents: d(1_500), qualifiedAutoLoanInterestCents: d(5_000) };
    const result = kidsReturn(year, 29_050, [2], "mfj", obbbDeductions);
    expect(lineCents(result, "13")).toBe(year === 2025 ? d(8_500) : d(3_500));
    expect(lineCents(result, "35")).toBe(year === 2025 ? d(525) : d(672));
    expectClean(result);
  });

  it.each([
    [2025, 2, 12],
    [2025, 5, 9],
    [2026, 2, 17],
    [2026, 5, 14],
  ] as const)("Oregon EITC is %i%% of federal in %i with youngest dependent age %i", (year, age, pct) => {
    const result = calculateReturn({
      taxYear: year,
      state: "OR",
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      w2s: [w2("primary", 12_000, "OR")],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [dep(age)] },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    });
    const federalEic = result.federal.earnedIncomeCreditCents;
    expect(federalEic).toBeGreaterThan(0);
    expect(lineCents(result, "34")).toBe(Math.round((federalEic * pct) / 100 / 100) * 100);
    expectClean(result);
  });
});
