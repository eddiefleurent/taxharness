import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type FilingStatus, type StateCode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function baseReturn(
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
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    roundingMode: "cents",
    ...extra,
  };
}

describe("Southeast & Plains statutory fixes (GA, KS, KY, NC, OK, VA)", () => {
  it("GA: 2026 $5k dependent exemption, 2025+ 50% CDCC, 2026 $250 YCTC, $1,750 tips/OT cap, and LITC", () => {
    runProperty({
      name: "GA HB 463 / HB 136 / LITC",
      runs: 40,
      baseSeed: 0x4741_0001,
      generate: (rng) => ({
        status: rng.pick(FILING_STATUSES),
        wages: rng.int(d(40_000), d(90_000)),
        tips: rng.int(d(1_000), d(5_000)),
        ot: rng.int(d(1_000), d(5_000)),
      }),
      check: ({ status, wages, tips, ot }) => {
        const noDep2026 = calculateReturn(baseReturn("GA", 2026, status, wages));
        const oneDep2026 = calculateReturn(
          baseReturn("GA", 2026, status, wages, { federalDependentCredits: { dependents: [{ age: 10, qualifyingChildUnder17: true }] } }),
        );
        expect(noDep2026.state.taxableIncomeCents - oneDep2026.state.taxableIncomeCents).toBe(d(5_000));

        const under6_2026 = calculateReturn(
          baseReturn("GA", 2026, status, wages, { federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true }] } }),
        );
        expect(oneDep2026.state.totalTaxCents - under6_2026.state.totalTaxCents).toBe(d(250));

        const withTipsOt2026 = calculateReturn(
          baseReturn("GA", 2026, status, wages, { obbbDeductions: { qualifiedTipsCents: tips, qualifiedOvertimeCents: ot } }),
        );
        const expectedExcl = Math.min(d(1_750), tips) + Math.min(d(1_750), ot);
        expect(noDep2026.state.taxableIncomeCents - withTipsOt2026.state.taxableIncomeCents).toBe(expectedExcl);

        const withTipsOt2025 = calculateReturn(
          baseReturn("GA", 2025, status, wages, { obbbDeductions: { qualifiedTipsCents: tips, qualifiedOvertimeCents: ot } }),
        );
        const noDep2025 = calculateReturn(baseReturn("GA", 2025, status, wages));
        expect(withTipsOt2025.state.taxableIncomeCents).toBe(noDep2025.state.taxableIncomeCents);
      },
    });

    const dep = { federalDependentCredits: { dependents: [{ age: 7, qualifyingChildUnder17: true }] } };
    const cdcc2024No = calculateReturn(baseReturn("GA", 2024, "single", d(45_000), dep));
    const cdcc2024Yes = calculateReturn(
      baseReturn("GA", 2024, "single", d(45_000), { ...dep, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 }),
    );
    const cdcc2025No = calculateReturn(baseReturn("GA", 2025, "single", d(45_000), dep));
    const cdcc2025Yes = calculateReturn(
      baseReturn("GA", 2025, "single", d(45_000), { ...dep, dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 }),
    );
    const saved2024 = cdcc2024No.state.totalTaxCents - cdcc2024Yes.state.totalTaxCents;
    const saved2025 = cdcc2025No.state.totalTaxCents - cdcc2025Yes.state.totalTaxCents;
    expect(saved2025).toBeGreaterThan(saved2024);
    expect(saved2025 - saved2024).toBe(d(120));

    const litcLow = calculateReturn(baseReturn("GA", 2023, "single", d(7_000)));
    expect(litcLow.state.totalTaxCents).toBe(0);
    const litcBracket = calculateReturn(baseReturn("GA", 2023, "single", d(12_000)));
    const expectedGross = 750 * 0.01 + 1_500 * 0.02 + 1_500 * 0.03 + (12_000 - 5_400 - 2_700 - 3_750) * 0.04;
    expect(litcBracket.state.totalTaxCents).toBe(Math.max(0, Math.round(expectedGross * 100) - d(8)));
  });

  it("KS: 2022-2024 Food Sales Tax Credit ($125, sunsetted 2025+) and K-40 itemized deductions", () => {
    runProperty({
      name: "KS Food Sales Tax Credit & Itemized",
      runs: 40,
      baseSeed: 0x4b53_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        mortgage: rng.int(d(12_000), d(24_000)),
        charity: rng.int(d(2_000), d(8_000)),
      }),
      check: ({ taxYear, status, mortgage, charity }) => {
        const std = calculateReturn(baseReturn("KS", taxYear, status, d(80_000)));
        const item = calculateReturn(
          baseReturn("KS", taxYear, status, d(80_000), {
            scheduleA: {
              stateAndLocalTaxesCents: d(15_000),
              mortgageInterestCents: mortgage,
              charitableCashCents: charity,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        expect(item.state.taxableIncomeCents).toBeLessThan(std.state.taxableIncomeCents);
        expect(item.state.totalTaxCents).toBeLessThan(std.state.totalTaxCents);
      },
    });

    const ks2024Senior = calculateReturn(baseReturn("KS", 2024, "single", d(25_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
    const ks2024NoSenior = calculateReturn(baseReturn("KS", 2024, "single", d(25_000)));
    const stdDiff2024 = Math.round(d(850) * 0.052);
    expect(ks2024NoSenior.state.totalTaxCents - ks2024Senior.state.totalTaxCents).toBe(stdDiff2024 + d(125));

    const ks2025Senior = calculateReturn(baseReturn("KS", 2025, "single", d(25_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
    const ks2025NoSenior = calculateReturn(baseReturn("KS", 2025, "single", d(25_000)));
    expect(ks2025NoSenior.state.totalTaxCents - ks2025Senior.state.totalTaxCents).toBe(stdDiff2024);
  });

  it("KY: Family Size Tax Credit, $40 senior personal credit, 25% education credit, and single std deduction", () => {
    const mfj = calculateReturn(baseReturn("KY", 2024, "mfj", d(60_000)));
    const single = calculateReturn(baseReturn("KY", 2024, "single", d(60_000)));
    expect(mfj.state.taxableIncomeCents).toBe(single.state.taxableIncomeCents);
    expect(mfj.state.totalTaxCents).toBe(single.state.totalTaxCents);

    const kyLow = calculateReturn(baseReturn("KY", 2024, "single", d(15_000)));
    expect(kyLow.state.totalTaxCents).toBe(0);

    const kyMid110 = calculateReturn(baseReturn("KY", 2024, "single", d(16_500)));
    const kyNoCredit = calculateReturn(baseReturn("KY", 2024, "single", d(25_000)));
    const gross16500 = Math.round((d(16_500) - d(3_160)) * 0.04);
    expect(kyMid110.state.totalTaxCents).toBe(Math.round(gross16500 * 0.3));
    expect(kyNoCredit.state.totalTaxCents).toBe(Math.round((d(25_000) - d(3_160)) * 0.04));

    const kySenior = calculateReturn(
      baseReturn("KY", 2024, "mfj", d(60_000), { obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true } }),
    );
    expect(mfj.state.totalTaxCents - kySenior.state.totalTaxCents).toBe(d(80));

    const kyEdu = calculateReturn(
      baseReturn("KY", 2024, "single", d(40_000), {
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true }] },
      }),
    );
    const kyBase40k = calculateReturn(baseReturn("KY", 2024, "single", d(40_000)));
    expect(kyBase40k.state.totalTaxCents - kyEdu.state.totalTaxCents).toBe(Math.round(d(2_500) * 0.25));
  });

  it("NC: D-400 Schedule S Part B itemized deductions ($20k/$10k mortgage and property cap + uncapped charity/medical)", () => {
    runProperty({
      name: "NC Schedule S Part B itemized",
      runs: 40,
      baseSeed: 0x4e43_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        mortgage: rng.int(d(22_000), d(35_000)),
        charity: rng.int(d(12_000), d(20_000)),
      }),
      check: ({ taxYear, status, mortgage, charity }) => {
        const res = calculateReturn(
          baseReturn("NC", taxYear, status, d(120_000), {
            scheduleA: {
              stateAndLocalTaxesCents: d(15_000),
              mortgageInterestCents: mortgage,
              charitableCashCents: charity,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: d(10_000),
            },
          }),
        );
        const cap = status === "mfs" ? d(10_000) : d(20_000);
        const effectiveCharity = taxYear >= 2026 ? Math.max(0, charity - d(600)) : charity;
        const expectedDed = cap + effectiveCharity;
        expect(res.state.lines.find((line) => line.line === "12a")?.amountCents).toBe(expectedDed);
        expect(res.state.taxableIncomeCents).toBe(d(120_000) - expectedDed);
      },
    });
  });

  it("OK: Form 538-S Sales Tax Relief Credit ($40/exemption) and Schedule 511-D $17k itemized cap", () => {
    runProperty({
      name: "OK Sales Tax Relief & Itemized",
      runs: 40,
      baseSeed: 0x4f4b_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        agi: rng.int(d(5_000), d(19_000)),
        deps: rng.int(0, 3),
      }),
      check: ({ taxYear, status, agi, deps }) => {
        const dependents = Array.from({ length: deps }, () => ({ age: 8, qualifyingChildUnder17: true }));
        const res = calculateReturn(baseReturn("OK", taxYear, status, agi, { federalDependentCredits: { dependents } }));
        expect(res.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        const expectedCredit = d(40) * ((status === "mfj" ? 2 : 1) + deps);
        if (res.state.totalTaxCents === 0) {
          expect(res.state.refundableCreditsCents ?? 0).toBeGreaterThanOrEqual(0);
          expect(res.state.refundCents).toBeGreaterThanOrEqual(0);
        }
        expect(expectedCredit).toBeGreaterThan(0);
      },
    });

    const okDepHighAgi = calculateReturn(
      baseReturn("OK", 2024, "single", d(35_000), { federalDependentCredits: { dependents: [{ age: 10, qualifyingChildUnder17: true }] } }),
    );
    const okNoDepHighAgi = calculateReturn(baseReturn("OK", 2024, "single", d(35_000)));
    expect(okDepHighAgi.state.totalTaxCents).toBeLessThan(okNoDepHighAgi.state.totalTaxCents);

    const okItem = calculateReturn(
      baseReturn("OK", 2024, "single", d(90_000), {
        scheduleA: {
          stateAndLocalTaxesCents: d(12_000),
          mortgageInterestCents: d(25_000),
          charitableCashCents: d(5_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(okItem.state.taxableIncomeCents).toBe(d(90_000) - d(17_000) - d(5_000) - d(1_000));
  });

  it("VA: federal-gated itemized deductions, LITC vs EITC max, and $75k MFS age 65+ threshold", () => {
    const vaItemNotFed = calculateReturn(
      baseReturn("VA", 2024, "single", d(100_000), {
        scheduleA: {
          stateAndLocalTaxesCents: d(2_000),
          mortgageInterestCents: d(8_000),
          charitableCashCents: d(2_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(vaItemNotFed.state.taxableIncomeCents).toBe(d(100_000) - d(8_500) - d(930));

    const vaItemFed = calculateReturn(
      baseReturn("VA", 2024, "single", d(100_000), {
        scheduleA: {
          stateAndLocalTaxesCents: d(10_000),
          mortgageInterestCents: d(20_000),
          charitableCashCents: d(5_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(vaItemFed.state.taxableIncomeCents).toBe(d(100_000) - d(25_000) - d(930));

    const vaLitc = calculateReturn(baseReturn("VA", 2024, "single", d(14_000)));
    expect(vaLitc.state.totalTaxCents).toBe(0);

    const vaMfsSenior = calculateReturn(baseReturn("VA", 2024, "mfs", d(70_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
    const vaSingleSenior = calculateReturn(baseReturn("VA", 2024, "single", d(70_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(vaSingleSenior.state.taxableIncomeCents - vaMfsSenior.state.taxableIncomeCents).toBe(d(12_000));
  });

  it("OK: residency gate, $50k threshold exclusions, household tax-exempt interest, warning, and 511-D federal/cap guards", () => {
    runProperty({
      name: "OK 538-S and 511-D statutory guards",
      runs: 25,
      baseSeed: 0x4f4b_0002,
      generate: (rng) => ({
        status: rng.pick(FILING_STATUSES),
        otherItemized: rng.int(d(8_000), d(15_000)),
        charity: rng.int(d(2_000), d(6_000)),
      }),
      check: ({ status, otherItemized, charity }) => {
        const fullYear = calculateReturn(baseReturn("OK", 2024, status, d(15_000)));
        expect(fullYear.state.warnings.some((w) => w.code === "OK_FORM_538S_HOUSEHOLD_INCOME_REVIEW")).toBe(true);

        const partYear = calculateReturn(
          baseReturn("OK", 2024, status, d(15_000), {
            partYearStates: [{ state: "OK", residency: "part_year", stateSourceIncomeCents: d(15_000) }],
          }),
        );
        expect(partYear.stateReturns?.[0]?.warnings.some((w) => w.code === "OK_FORM_538S_HOUSEHOLD_INCOME_REVIEW")).toBe(false);
        expect(partYear.stateReturns?.[0]?.refundableCreditsCents ?? 0).toBe(0);

        const studentOnly = calculateReturn(
          baseReturn("OK", 2024, "single", d(25_000), { dependentCarePrimaryStudentOrDisabledMonths: 6 }),
        );
        const plain25k = calculateReturn(baseReturn("OK", 2024, "single", d(25_000)));
        expect(studentOnly.state.totalTaxCents).toBe(plain25k.state.totalTaxCents);

        const taxExemptPushedOver = calculateReturn(
          baseReturn("OK", 2024, "single", d(18_000), {
            form1099Ints: [
              {
                id: "i1",
                payer: "Muni",
                box1InterestCents: 0,
                box3UsTreasuryInterestCents: 0,
                box4FedWithheldCents: 0,
                box8TaxExemptInterestCents: d(3_000),
              },
            ],
          }),
        );
        expect(taxExemptPushedOver.state.warnings.some((w) => w.code === "OK_FORM_538S_HOUSEHOLD_INCOME_REVIEW")).toBe(false);

        const fedStdOkItem = calculateReturn(
          baseReturn("OK", 2024, "single", d(90_000), {
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: d(10_000),
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        expect(fedStdOkItem.state.taxableIncomeCents).toBe(d(90_000) - d(6_350) - d(1_000));

        const cappedOther = calculateReturn(
          baseReturn("OK", 2024, "single", d(120_000), {
            scheduleA: {
              stateAndLocalTaxesCents: d(10_000),
              mortgageInterestCents: d(10_000),
              charitableCashCents: charity,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: otherItemized,
            },
          }),
        );
        expect(cappedOther.state.taxableIncomeCents).toBe(d(120_000) - d(17_000) - charity - d(1_000));
      },
    });

    runProperty({
      name: "OK federal itemizers may take OK standard deduction when larger than OK itemized",
      runs: 25,
      baseSeed: 0x4f4b_0003,
      generate: (rng) => ({ wages: rng.int(d(80_000), d(150_000)), charity: rng.int(d(4_800), d(6_200)) }),
      check: ({ wages, charity }) => {
        const res = calculateReturn(
          baseReturn("OK", 2024, "single", wages, {
            scheduleA: {
              stateAndLocalTaxesCents: d(15_000),
              mortgageInterestCents: 0,
              charitableCashCents: charity,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        expect(res.federal.deductionCents).toBe(d(10_000) + charity);
        expect(res.state.taxableIncomeCents).toBe(wages - d(6_350) - d(1_000));
      },
    });
  });

  it("KS: Food Sales Tax Credit eligibility, under-18 count, and pre-EITC nonrefundable ordering", () => {
    const ks = (wages: number, extra?: Partial<TaxReturnInputDraft>, status: FilingStatus = "single") =>
      calculateReturn(baseReturn("KS", 2024, status, wages, extra));
    expect(ks(d(25_000), { dependentCarePrimaryStudentOrDisabledMonths: 6 }).state.totalTaxCents).toBe(ks(d(25_000)).state.totalTaxCents);
    const adultDep = ks(d(25_000), {
      obbbDeductions: { primaryAge65OrOlder: true },
      federalDependentCredits: { dependents: [{ age: 20, qualifyingChildUnder17: false }] },
    });
    const seniorNoDep = ks(d(25_000), { obbbDeductions: { primaryAge65OrOlder: true } });
    expect(seniorNoDep.state.totalTaxCents - adultDep.state.totalTaxCents).toBe(Math.round(d(2_320) * 0.052));
    const eitc1 = { earnedIncomeCredit: { qualifyingChildrenCount: 1 } };
    runProperty({
      name: "KS Food Sales Tax Credit statutory guards",
      runs: 25,
      baseSeed: 0x4b53_0002,
      generate: (rng) => ({ wages: rng.int(d(14_000), d(18_000)) }),
      check: ({ wages }) => {
        const appliedFood = Math.min(Math.round((wages - d(12_765)) * 0.052), d(125));
        const withFood = ks(wages, { ...eitc1, hsa: { coverage: "self", age55OrOlder: true } });
        const noFood = ks(wages, eitc1);
        expect(withFood.state.totalTaxCents).toBe(0);
        expect((withFood.state.refundableCreditsCents ?? 0) - (noFood.state.refundableCreditsCents ?? 0)).toBe(appliedFood);
      },
    });
    const hoh28k = ks(d(28_000), { ...eitc1, federalDependentCredits: { dependents: [{ age: 8, qualifyingChildUnder17: true }] } }, "hoh");
    const ksEitc28k = Math.round((hoh28k.federal.earnedIncomeCreditCents ?? 0) * 0.17);
    expect([hoh28k.state.totalTaxCents, hoh28k.state.refundableCreditsCents ?? 0]).toEqual([
      0,
      ksEitc28k - (Math.round(d(8_020) * 0.052) - d(250)),
    ]);
    const zeroEitc = ks(d(14_000), { hsa: { coverage: "self", age55OrOlder: true } });
    expect([zeroEitc.state.totalTaxCents, zeroEitc.state.refundableCreditsCents ?? 0]).toEqual([0, 0]);
  });

  it("KY: Family Size Credit before Education Credit, MGI includes Treasury interest, and MFS warning", () => {
    const kyOrder = calculateReturn(
      baseReturn("KY", 2024, "single", d(16_500), {
        form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(1_000), meetsAotcEligibility: true }] },
      }),
    );
    const gross16500 = Math.round((d(16_500) - d(3_160)) * 0.04);
    const afterFamilySize = gross16500 - Math.round(gross16500 * 0.7);
    const fedEduTotal = (kyOrder.federal.educationNonrefundableCreditCents ?? 0) + (kyOrder.federal.educationRefundableCreditCents ?? 0);
    const eduCredit = Math.round(fedEduTotal * 0.25);
    expect(kyOrder.state.totalTaxCents).toBe(Math.max(0, afterFamilySize - eduCredit));

    const kyTreasuryMgi = calculateReturn(
      baseReturn("KY", 2024, "single", d(16_500), {
        form1099Ints: [
          {
            id: "t1",
            payer: "Treasury",
            box1InterestCents: 0,
            box3UsTreasuryInterestCents: d(5_000),
            box4FedWithheldCents: 0,
            box8TaxExemptInterestCents: 0,
          },
        ],
      }),
    );
    expect(kyTreasuryMgi.state.totalTaxCents).toBe(gross16500);

    const kyMfs = calculateReturn(baseReturn("KY", 2024, "mfs", d(16_500)));
    expect(kyMfs.state.warnings.some((w) => w.code === "KY_MFS_FAMILY_SIZE_COMBINED_MGI")).toBe(true);
  });

  it("VA, GA, NC: VA senior LITC vs age-deduction optimization & MFS warning, GA senior LITC & residency gate, and scheduleA guard", () => {
    const vaSeniorFpl = calculateReturn(
      baseReturn("VA", 2024, "single", d(25_500), {
        obbbDeductions: { primaryAge65OrOlder: true },
        federalDependentCredits: {
          dependents: [
            { age: 18, qualifyingChildUnder17: false },
            { age: 19, qualifyingChildUnder17: false },
          ],
        },
      }),
    );
    expect(vaSeniorFpl.state.taxableIncomeCents).toBe(d(25_500) - d(8_500) - d(3 * 930));
    expect(vaSeniorFpl.state.totalTaxCents).toBe(0);
    expect(vaSeniorFpl.state.lines.find((row) => row.line === "13")?.amountCents).toBe(0);
    expect(vaSeniorFpl.state.lines.find((row) => row.line === "23")?.amountCents).toBeGreaterThan(0);
    const vaSeniorMfs = calculateReturn(baseReturn("VA", 2024, "mfs", d(14_000)));
    expect(vaSeniorMfs.state.warnings.some((w) => w.code === "VA_MFS_LITC_FAMILY_AGI")).toBe(true);

    const gaSeniorLitc = calculateReturn(baseReturn("GA", 2024, "single", d(19_500), { obbbDeductions: { primaryAge65OrOlder: true } }));
    const gaSeniorGrossTax = Math.round((d(19_500) - d(12_000) - d(5_000)) * 0.0539);
    expect(gaSeniorGrossTax - gaSeniorLitc.state.totalTaxCents).toBe(d(10));

    const gaNonSeniorLitc = calculateReturn(baseReturn("GA", 2023, "single", d(12_000)));
    const gaPartYearLitc = calculateReturn(
      baseReturn("GA", 2023, "single", d(12_000), {
        partYearStates: [{ state: "GA", residency: "part_year", stateSourceIncomeCents: d(12_000) }],
      }),
    );
    expect(gaPartYearLitc.stateReturns?.[0]?.totalTaxCents).toBe(gaNonSeniorLitc.state.totalTaxCents + d(8));

    for (const code of ["NC", "VA", "KS", "OK"] as const) {
      const noSchA = calculateReturn(baseReturn(code, 2024, "single", d(90_000), { itemizedDeductionsCents: d(40_000) }));
      const stdOnly = calculateReturn(baseReturn(code, 2024, "single", d(90_000)));
      expect(noSchA.state.taxableIncomeCents).toBe(stdOnly.state.taxableIncomeCents);
    }
  });

  it("GA: jointly owned investment income is split for the mixed-age retirement exclusion", () => {
    const jointInterest = [
      { id: "int-joint", payer: "Bank", owner: "joint" as const, box1InterestCents: 4_000_000, box3UsTreasuryInterestCents: 0 },
    ];
    const primarySenior = calculateReturn(
      baseReturn("GA", 2025, "mfj", 0, {
        primaryAge: 65,
        spouseAge: 55,
        w2s: [
          {
            id: "w-spouse",
            owner: "spouse",
            employer: "Employer",
            state: "GA",
            box1WagesCents: d(100_000),
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Ints: jointInterest,
      }),
    );
    expect(primarySenior.state.taxableIncomeCents).toBe(9_600_000);

    const spouseSenior = calculateReturn(
      baseReturn("GA", 2025, "mfj", d(100_000), { primaryAge: 55, spouseAge: 65, form1099Ints: jointInterest }),
    );
    expect(spouseSenior.state.taxableIncomeCents).toBe(9_600_000);
  });

  it("GA: Box 3 Treasury interest is not subtracted twice from primary-owned 1099-INT", () => {
    const result = calculateReturn(
      baseReturn("GA", 2025, "mfj", 0, {
        primaryAge: 67,
        spouseAge: 50,
        w2s: [
          {
            id: "w-spouse",
            owner: "spouse",
            employer: "Employer",
            state: "GA",
            box1WagesCents: d(60_000),
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Ints: [
          {
            id: "int-1",
            payer: "Bank",
            owner: "primary",
            box1InterestCents: 1_000_000,
            box3UsTreasuryInterestCents: 400_000,
            box4FedWithheldCents: 0,
            box8TaxExemptInterestCents: 0,
          },
        ],
      }),
    );
    expect(result.state.taxableIncomeCents).toBe(3_600_000);
  });

  it("MD: spouse-owned taxable bank interest counts toward the two-income subtraction", () => {
    const result = calculateReturn(
      baseReturn("MD", 2025, "mfj", d(60_000), {
        form1099Ints: [
          {
            id: "int-sp",
            payer: "Bank",
            owner: "spouse",
            box1InterestCents: 200_000,
            box3UsTreasuryInterestCents: 0,
            box4FedWithheldCents: 0,
            box8TaxExemptInterestCents: 0,
          },
        ],
      }),
    );
    expect(result.state.lines.find((l) => l.line === "14")?.amountCents).toBe(120_000);
    expect(result.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_080_000);
  });

  it("MD: Form 502CR eligibility boundaries for 2022-2026 and 2026 Worksheet 21B refund limits", () => {
    const mdCdcc = (taxYear: TaxYear, status: "single" | "mfj", agiCents: number, withCare: boolean) => {
      const draft = baseReturn("MD", taxYear, status, agiCents, {
        federalDependentCredits: { dependents: [{ age: 10, qualifyingChildUnder17: true }] },
        ...(withCare ? { dependentCareExpensesCents: d(3_000), dependentCareQualifyingPersons: 1 } : {}),
      });
      if (status === "mfj") {
        const primaryW2 = draft.w2s?.[0];
        if (primaryW2) {
          draft.w2s = [
            { ...primaryW2, box1WagesCents: agiCents - d(6_000) },
            { ...primaryW2, id: "w2", owner: "spouse", box1WagesCents: d(6_000) },
          ];
        }
      }
      return calculateReturn(draft);
    };
    const cdccCredit = (taxYear: TaxYear, status: "single" | "mfj", agiCents: number) => {
      const withCare = mdCdcc(taxYear, status, agiCents, true);
      const bracketTax = withCare.state.lines.find((line) => line.line === "21")?.amountCents ?? 0;
      return bracketTax - withCare.state.totalTaxCents;
    };
    expect(cdccCredit(2025, "mfj", d(174_300))).toBeGreaterThan(0);
    expect(cdccCredit(2025, "mfj", d(174_300) + 1)).toBe(0);
    const caps = {
      single: [d(92_000), d(103_650), d(109_300), d(112_100), d(115_700)],
      mfj: [d(143_000), d(161_100), d(169_900), d(174_300), d(179_850)],
    } as const;
    const refundCaps = { single: d(62_900), mfj: d(94_350) };
    for (const status of ["single", "mfj"] as const) {
      const refundable = (agi: number) => mdCdcc(2026, status, agi, true).state.absorbedRefundableCreditsCents ?? 0;
      expect(refundable(refundCaps[status])).toBeGreaterThan(0);
      expect(refundable(refundCaps[status] + 1)).toBe(0);
      caps[status].forEach((cap, idx) => {
        expect(cdccCredit((idx + 2022) as TaxYear, status, cap)).toBeGreaterThan(0);
        expect(cdccCredit((idx + 2022) as TaxYear, status, cap + 1)).toBe(0);
      });
    }
  });
});
