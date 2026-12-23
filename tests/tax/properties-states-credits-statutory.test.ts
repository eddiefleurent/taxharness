import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type FilingStatus, type StateCode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function makeStateReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              state,
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ]
        : [],
    ...extra,
  };
}

function makeDeps(under17: number, over17 = 0) {
  return {
    primaryTin: "work_ssn" as const,
    spouseTin: "work_ssn" as const,
    specialSituations: false,
    dependents: [
      ...Array.from({ length: under17 }, () => ({
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
      ...Array.from({ length: over17 }, () => ({
        qualifyingChildUnder17: false,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    ],
  };
}

function makeCare(expensesCents: number, under17 = 1) {
  return { federalDependentCredits: makeDeps(under17), dependentCareQualifyingPersons: 1, dependentCareExpensesCents: expensesCents };
}

describe("statutory state tax credit properties", () => {
  it("KY: combined-separate standard deduction for two-earner MFJ (Form 740 Status 2) and 20% CDCC after personal/family/education credits (KRS § 141.067)", () => {
    const kyStdDed: Record<TaxYear, number> = { 2022: d(2_770), 2023: d(2_980), 2024: d(3_160), 2025: d(3_270), 2026: d(3_360) };

    runProperty({
      name: "KY std ded and 20% CDCC",
      runs: 25,
      baseSeed: 0x91_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesDollars: rng.int(45_000, 120_000),
        careDollars: rng.int(1_000, 3_000),
        primarySenior: rng.bool(),
      }),
      check: ({ taxYear, filingStatus, wagesDollars, careDollars, primarySenior }) => {
        const w2s =
          filingStatus === "mfj"
            ? [
                {
                  id: "w1",
                  owner: "primary" as const,
                  employer: "Employer",
                  state: "KY" as const,
                  box1WagesCents: d(Math.floor(wagesDollars / 2)),
                  box2FedWithheldCents: 0,
                  box17StateWithheldCents: 0,
                },
                {
                  id: "w2",
                  owner: "spouse" as const,
                  employer: "Employer 2",
                  state: "KY" as const,
                  box1WagesCents: d(wagesDollars - Math.floor(wagesDollars / 2)),
                  box2FedWithheldCents: 0,
                  box17StateWithheldCents: 0,
                },
              ]
            : undefined;
        const base = calculateReturn(
          makeStateReturn("KY", taxYear, filingStatus, d(wagesDollars), {
            ...(w2s ? { w2s } : {}),
            obbbDeductions: { primaryAge65OrOlder: primarySenior, spouseAge65OrOlder: false },
          }),
        );
        const withCare = calculateReturn(
          makeStateReturn("KY", taxYear, filingStatus, d(wagesDollars), {
            ...(w2s ? { w2s } : {}),
            obbbDeductions: { primaryAge65OrOlder: primarySenior, spouseAge65OrOlder: false },
            ...makeCare(d(careDollars), 1),
          }),
        );

        const expectedDeduction = filingStatus === "mfj" ? kyStdDed[taxYear] * 2 : kyStdDed[taxYear];
        const expectedTaxable = Math.max(0, base.federal.agiCents - expectedDeduction);
        expect(base.state.taxableIncomeCents).toBe(expectedTaxable);

        const fedCdcc = withCare.federal.childAndDependentCareCreditCents ?? 0;
        expect(fedCdcc).toBeGreaterThan(0);
        const expectedKyCdcc = Math.round((fedCdcc * 20) / 100);
        const appliedKyCdcc = Math.min(base.state.totalTaxCents, expectedKyCdcc);
        expect(base.state.totalTaxCents - withCare.state.totalTaxCents).toBe(appliedKyCdcc);
        expect(appliedKyCdcc).toBeGreaterThan(0);
        const line24 = withCare.state.lines.find((l) => l.line === "24");
        expect(line24?.amountCents).toBe(appliedKyCdcc);
        const idx4 = withCare.state.lines.findIndex((l) => l.line === "4");
        const idx24 = withCare.state.lines.findIndex((l) => l.line === "24");
        expect(idx4).toBeGreaterThanOrEqual(0);
        expect(idx24).toBeGreaterThan(idx4);
      },
    });
  });

  it("AZ: 2026 under-17 dependent credit increases to $125 (HB 4168 / A.R.S. § 43-1073.01)", () => {
    const phaseThreshold: Record<FilingStatus, number> = { single: d(200_000), mfs: d(200_000), hoh: d(200_000), mfj: d(400_000) };

    runProperty({
      name: "AZ 2025 vs 2026 dependent credit",
      runs: 25,
      baseSeed: 0x91_0002,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        under17: rng.int(1, 3),
        over17: rng.int(0, 2),
        wagesDollars: rng.int(150_000, 430_000),
      }),
      check: ({ taxYear, filingStatus, under17, over17, wagesDollars }) => {
        const result = calculateReturn(
          makeStateReturn("AZ", taxYear, filingStatus, d(wagesDollars), { federalDependentCredits: makeDeps(under17, over17) }),
        );
        const perUnder17 = taxYear >= 2026 ? d(125) : d(100);
        const baseCredit = under17 * perUnder17 + over17 * d(25);
        const threshold = phaseThreshold[filingStatus];
        const steps = result.federal.agiCents <= threshold ? 0 : Math.ceil((result.federal.agiCents - threshold) / d(1_000));
        const pct = Math.max(0, 100 - steps * 5);
        const expectedCredit = Math.round((baseCredit * pct) / 100);
        const line49 = result.state.lines.find((l) => l.line === "49")?.amountCents ?? 0;
        expect(line49).toBe(expectedCredit);
      },
    });
  });

  it("AR: Additional Tax Credit for Qualified Individuals ($60/$120 with $5/$100 phaseout, Ark. Code Ann. § 26-51-501)", () => {
    const dorTableCases: readonly { taxYear: TaxYear; filingStatus: "single" | "mfj"; wagesDollars: number; expectedLine7Cents: number }[] =
      [
        { taxYear: 2022, filingStatus: "single", wagesDollars: 26_570, expectedLine7Cents: d(89) },
        { taxYear: 2022, filingStatus: "single", wagesDollars: 26_571, expectedLine7Cents: d(84) },
        { taxYear: 2022, filingStatus: "single", wagesDollars: 26_670, expectedLine7Cents: d(84) },
        { taxYear: 2022, filingStatus: "single", wagesDollars: 27_670, expectedLine7Cents: d(34) },
        { taxYear: 2022, filingStatus: "single", wagesDollars: 27_671, expectedLine7Cents: d(29) },
        { taxYear: 2022, filingStatus: "mfj", wagesDollars: 28_840, expectedLine7Cents: d(178) },
        { taxYear: 2022, filingStatus: "mfj", wagesDollars: 28_841, expectedLine7Cents: d(168) },
        { taxYear: 2023, filingStatus: "single", wagesDollars: 27_340, expectedLine7Cents: d(89) },
        { taxYear: 2023, filingStatus: "single", wagesDollars: 27_341, expectedLine7Cents: d(84) },
        { taxYear: 2023, filingStatus: "mfj", wagesDollars: 29_680, expectedLine7Cents: d(178) },
        { taxYear: 2024, filingStatus: "single", wagesDollars: 28_210, expectedLine7Cents: d(89) },
        { taxYear: 2024, filingStatus: "single", wagesDollars: 28_211, expectedLine7Cents: d(84) },
        { taxYear: 2024, filingStatus: "mfj", wagesDollars: 30_620, expectedLine7Cents: d(178) },
        { taxYear: 2025, filingStatus: "single", wagesDollars: 28_970, expectedLine7Cents: d(89) },
        { taxYear: 2025, filingStatus: "single", wagesDollars: 28_971, expectedLine7Cents: d(84) },
        { taxYear: 2025, filingStatus: "single", wagesDollars: 30_070, expectedLine7Cents: d(34) },
        { taxYear: 2025, filingStatus: "single", wagesDollars: 30_071, expectedLine7Cents: d(29) },
        { taxYear: 2025, filingStatus: "mfj", wagesDollars: 31_440, expectedLine7Cents: d(178) },
        { taxYear: 2025, filingStatus: "mfj", wagesDollars: 31_441, expectedLine7Cents: d(168) },
        { taxYear: 2025, filingStatus: "mfj", wagesDollars: 32_540, expectedLine7Cents: d(68) },
        { taxYear: 2025, filingStatus: "mfj", wagesDollars: 32_541, expectedLine7Cents: d(58) },
      ];

    for (const { taxYear, filingStatus, wagesDollars, expectedLine7Cents } of dorTableCases) {
      const res = calculateReturn(makeStateReturn("AR", taxYear, filingStatus, d(wagesDollars)));
      const line7 = res.state.lines.find((l) => l.line === "7")?.amountCents ?? 0;
      expect(line7).toBe(expectedLine7Cents);
    }

    runProperty({
      name: "AR Additional Tax Credit monotonicity",
      runs: 25,
      baseSeed: 0x91_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj", "mfs"] as const),
        wagesDollars: rng.int(22_000, 34_000),
      }),
      check: ({ taxYear, filingStatus, wagesDollars }) => {
        const res = calculateReturn(makeStateReturn("AR", taxYear, filingStatus, d(wagesDollars)));
        const higher = calculateReturn(makeStateReturn("AR", taxYear, filingStatus, d(wagesDollars + 2_000)));
        expect(higher.state.totalTaxCents).toBeGreaterThanOrEqual(res.state.totalTaxCents);
      },
    });
  });

  it("DC: age 65+ additional standard deduction (D.C. Code § 47-1803.03(c)) in single, joint, and Schedule S combined-separate", () => {
    const addlByYear: Record<TaxYear, { married: number; unmarried: number }> = {
      2022: { married: d(1_400), unmarried: d(1_750) },
      2023: { married: d(1_500), unmarried: d(1_850) },
      2024: { married: d(1_550), unmarried: d(1_950) },
      2025: { married: d(1_600), unmarried: d(2_000) },
      2026: { married: d(1_650), unmarried: d(2_050) },
    };

    runProperty({
      name: "DC age 65+ additional standard deduction",
      runs: 25,
      baseSeed: 0x91_0004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesDollars: rng.int(45_000, 140_000),
      }),
      check: ({ taxYear, filingStatus, wagesDollars }) => {
        const nonSenior = calculateReturn(makeStateReturn("DC", taxYear, filingStatus, d(wagesDollars)));
        const senior = calculateReturn(
          makeStateReturn("DC", taxYear, filingStatus, d(wagesDollars), {
            obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: filingStatus === "mfj" },
          }),
        );
        const perSenior = filingStatus === "single" || filingStatus === "hoh" ? addlByYear[taxYear].unmarried : addlByYear[taxYear].married;
        const count = filingStatus === "mfj" ? 2 : 1;
        const schedule1a = taxYear >= 2026 ? (senior.state.lines.find((l) => l.line === "1a")?.amountCents ?? 0) : 0;
        expect(senior.state.taxableIncomeCents).toBe(Math.max(0, nonSenior.state.taxableIncomeCents - perSenior * count - schedule1a));
        expect(senior.state.totalTaxCents).toBeLessThan(nonSenior.state.totalTaxCents);
      },
    });
  });

  it("NY: Household Credit (N.Y. Tax Law § 606(b) / IT-201 Line 40) across Table 1, Table 2, and Table 3", () => {
    const table1SingleCases: readonly [number, number][] = [
      [15_000, d(45)],
      [20_000, d(45)],
      [20_001, d(40)],
      [25_000, d(40)],
      [25_001, d(20)],
      [28_000, d(20)],
      [28_001, 0],
    ];
    for (const [wagesDollars, expectedCents] of table1SingleCases) {
      const res = calculateReturn(makeStateReturn("NY", 2025, "single", d(wagesDollars)));
      const line40 = res.state.lines.find((l) => l.line === "40")?.amountCents ?? 0;
      expect(line40 === expectedCents).toBe(true);
      expect(res.state.warnings.some((w) => w.code === "NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK")).toBe(expectedCents > 0);
      expect(res.invariants).toEqual([]);
    }

    const table2FamilyCases: readonly { filingStatus: "mfj" | "hoh"; deps: number; wagesDollars: number; expectedCents: number }[] = [
      { filingStatus: "mfj", deps: 1, wagesDollars: 20_000, expectedCents: d(90) },
      { filingStatus: "mfj", deps: 1, wagesDollars: 22_000, expectedCents: d(80) },
      { filingStatus: "mfj", deps: 1, wagesDollars: 25_000, expectedCents: d(70) },
      { filingStatus: "mfj", deps: 1, wagesDollars: 28_000, expectedCents: d(50) },
      { filingStatus: "mfj", deps: 1, wagesDollars: 32_000, expectedCents: d(30) },
      { filingStatus: "mfj", deps: 1, wagesDollars: 32_001, expectedCents: 0 },
      { filingStatus: "hoh", deps: 2, wagesDollars: 18_000, expectedCents: d(90) },
      { filingStatus: "hoh", deps: 2, wagesDollars: 21_000, expectedCents: d(80) },
      { filingStatus: "hoh", deps: 2, wagesDollars: 24_000, expectedCents: d(70) },
      { filingStatus: "hoh", deps: 2, wagesDollars: 27_000, expectedCents: d(50) },
      { filingStatus: "hoh", deps: 2, wagesDollars: 30_000, expectedCents: d(30) },
      { filingStatus: "hoh", deps: 2, wagesDollars: 32_001, expectedCents: 0 },
    ];
    for (const { filingStatus, deps, wagesDollars, expectedCents } of table2FamilyCases) {
      const res = calculateReturn(makeStateReturn("NY", 2025, filingStatus, d(wagesDollars), { federalDependentCredits: makeDeps(deps) }));
      const line40 = res.state.lines.find((l) => l.line === "40")?.amountCents ?? 0;
      expect(line40 === expectedCents).toBe(true);
      expect(res.state.warnings.some((w) => w.code === "NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK")).toBe(expectedCents > 0);
      expect(res.invariants).toEqual([]);
    }

    for (const wagesDollars of [15_000, 20_000, 27_000]) {
      const mfsRes = calculateReturn(makeStateReturn("NY", 2025, "mfs", d(wagesDollars), { federalDependentCredits: makeDeps(1) }));
      const line40 = mfsRes.state.lines.find((l) => l.line === "40")?.amountCents ?? 0;
      expect(line40 === 0).toBe(true);
      expect(mfsRes.state.warnings.some((w) => w.code === "NY_MFS_HOUSEHOLD_COMBINED_AGI")).toBe(true);
      expect(mfsRes.state.warnings.some((w) => w.code === "NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK")).toBe(false);
      expect(mfsRes.invariants).toEqual([]);
    }
  });

  it("UT: TC-40 Line 12 Taxpayer Tax Credit includes the federal standard deduction amount allowed for age 65+ (Utah Code § 59-10-1018)", () => {
    runProperty({
      name: "UT includes senior std ded in taxpayer credit",
      runs: 25,
      baseSeed: 0x91_0006,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesDollars: rng.int(25_000, 120_000),
      }),
      check: ({ taxYear, filingStatus, wagesDollars }) => {
        const nonSenior = calculateReturn(makeStateReturn("UT", taxYear, filingStatus, d(wagesDollars)));
        const senior = calculateReturn(
          makeStateReturn("UT", taxYear, filingStatus, d(wagesDollars), {
            obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: filingStatus === "mfj" },
          }),
        );
        const seniorCredit = senior.state.lines.find((l) => l.line === "4")?.amountCents ?? 0;
        const nonSeniorCredit = nonSenior.state.lines.find((l) => l.line === "4")?.amountCents ?? 0;
        expect(seniorCredit).toBeGreaterThanOrEqual(nonSeniorCredit);
        expect(senior.state.totalTaxCents).toBeLessThanOrEqual(nonSenior.state.totalTaxCents);
        expect(senior.state.warnings.some((w) => w.code === "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW")).toBe(true);
      },
    });
  });
});
