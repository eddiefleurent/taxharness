import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeChild, makeReturn, oraclePct } from "../helpers/properties-states-northeast-statutory-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

describe("Northeast and Midwest statutory fixes (12 states)", () => {
  it("MD: dependent exemptions, senior $1,000 exemption & credit, EITC, CDCC, and itemized deductions", () => {
    const mdBase = calculateReturn(makeReturn("MD", 2025, "single", d(60_000))).state;
    const mdDep = calculateReturn(
      makeReturn("MD", 2025, "single", d(60_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(10)] } }),
    ).state;
    expect(mdBase.taxableIncomeCents - mdDep.taxableIncomeCents).toBe(d(3_200));

    const mdSenior = calculateReturn(
      makeReturn("MD", 2025, "single", d(60_000), 0, {
        obbbDeductions: {
          primaryAge65OrOlder: true,
          spouseAge65OrOlder: false,
          qualifiedTipsCents: 0,
          qualifiedOvertimeCents: 0,
          qualifiedAutoLoanInterestCents: 0,
          nonItemizerCharitableCashCents: 0,
        },
      }),
    ).state;
    expect(mdBase.taxableIncomeCents - mdSenior.taxableIncomeCents).toBe(d(1_000));
    expect(mdSenior.totalTaxCents).toBeLessThanOrEqual(mdBase.totalTaxCents - d(1_000));

    const mdItemized = calculateReturn(
      makeReturn("MD", 2025, "single", d(80_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: d(10_000),
          mortgageInterestCents: d(15_000),
          charitableCashCents: d(5_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(mdItemized.lines.find((l) => l.line === "17")?.amountCents).toBe(d(20_000));

    const mdEic = calculateReturn(
      makeReturn("MD", 2025, "single", d(8_000), 0, {
        earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
    );
    expect(mdEic.state.totalTaxCents).toBe(0);
    expect(mdEic.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);

    const mdCdcc = calculateReturn(
      makeReturn("MD", 2025, "single", d(45_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(5)] },
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
      }),
    );
    expect(mdCdcc.state.totalTaxCents).toBeLessThan(
      calculateReturn(
        makeReturn("MD", 2025, "single", d(45_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(5)] } }),
      ).state.totalTaxCents,
    );
  });

  it("ME: Sales Tax Fairness Credit and capped itemized deductions", () => {
    const meLow = calculateReturn(makeReturn("ME", 2025, "single", d(18_000))).state;
    const meMfs = calculateReturn(makeReturn("ME", 2025, "mfs", d(18_000))).state;
    expect(meLow.lines.find((l) => l.line === "25c")?.amountCents).toBe(d(155));
    expect(meMfs.lines.find((l) => l.line === "25c")?.amountCents).toBe(0);

    const meItemized = calculateReturn(
      makeReturn("ME", 2025, "single", d(90_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: d(10_000),
          mortgageInterestCents: d(35_000),
          charitableCashCents: d(10_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(meItemized.lines.find((l) => l.line === "2")?.amountCents).toBe(d(36_300));
  });

  it("NY: College Tuition Credit (IT-272) and itemized deduction phaseout (IT-196)", () => {
    const tuition3 = { nyQualifiedTuitionCents: d(3_000) };
    const tuition12 = { nyQualifiedTuitionCents: d(12_000) };
    const nyTuitionSmall = calculateReturn(
      makeReturn("NY", 2025, "single", d(50_000), 0, {
        form8863: {
          students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(3_000), ...tuition3 }],
          underAge24KiddieTaxIneligible: false,
        },
      }),
    ).state;
    const nyNoTuition = calculateReturn(makeReturn("NY", 2025, "single", d(50_000))).state;
    expect(nyTuitionSmall.totalTaxCents).toBe(nyNoTuition.totalTaxCents);
    expect((nyTuitionSmall.refundableCreditsCents ?? 0) - (nyNoTuition.refundableCreditsCents ?? 0)).toBe(d(200));

    const nyTuitionFull = calculateReturn(
      makeReturn("NY", 2025, "single", d(50_000), 0, {
        form8863: {
          students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(12_000), ...tuition12 }],
          underAge24KiddieTaxIneligible: false,
        },
      }),
    ).state;
    expect((nyTuitionFull.refundableCreditsCents ?? 0) - (nyNoTuition.refundableCreditsCents ?? 0)).toBe(d(400));

    const nyItemHigh = calculateReturn(
      makeReturn("NY", 2025, "single", d(600_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: d(20_000),
          mortgageInterestCents: d(30_000),
          charitableCashCents: d(10_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(nyItemHigh.lines.find((l) => l.line === "34")?.amountCents).toBe(1_740_750);
  });

  it("OH: $20 exemption credit applies when Ohio taxable income < $30,000 even if MAGI >= $30,000", () => {
    const ohSingle = calculateReturn(makeReturn("OH", 2025, "single", d(31_000))).state;
    const ohSingleAbove = calculateReturn(makeReturn("OH", 2025, "single", d(33_000))).state;
    expect(ohSingle.taxableIncomeCents).toBe(d(28_600));
    expect(ohSingleAbove.taxableIncomeCents).toBe(d(30_600));
    expect(ohSingle.totalTaxCents).toBe(oraclePct(d(28_600) - d(26_050), 275, 10_000) + 34_200 - d(20));
    expect(ohSingleAbove.totalTaxCents).toBe(oraclePct(d(30_600) - d(26_050), 275, 10_000) + 34_200);
  });

  it("VT: Child Tax Credit ($1,000, age <= 5/6, phased out over $125k) and 5% charitable credit", () => {
    const vt2024Age6 = calculateReturn(
      makeReturn("VT", 2024, "single", d(60_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(6)] } }),
    ).state;
    const vt2025Age6 = calculateReturn(
      makeReturn("VT", 2025, "single", d(60_000), 0, { federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(6)] } }),
    ).state;
    expect(vt2024Age6.totalTaxCents - vt2025Age6.totalTaxCents).toBeGreaterThan(d(900));

    const vtNoChar = calculateReturn(makeReturn("VT", 2025, "single", d(80_000))).state;
    const vtChar = calculateReturn(
      makeReturn("VT", 2025, "single", d(80_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 0,
          charitableCashCents: d(25_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(vtNoChar.totalTaxCents - vtChar.totalTaxCents).toBe(d(1_000));
  });

  it("DE: per-individual $12,500 exclusion caps single-owner pools and splits unattributed joint pools up to $25,000", () => {
    const obbbBoth = {
      primaryAge65OrOlder: true,
      spouseAge65OrOlder: true,
      qualifiedTipsCents: 0,
      qualifiedOvertimeCents: 0,
      qualifiedAutoLoanInterestCents: 0,
      nonItemizerCharitableCashCents: 0,
    };
    const r = (id: string, amt: number, owner?: "primary" | "spouse") => ({
      id,
      payer: "Pension",
      box1GrossDistributionCents: amt,
      box2aTaxableAmountCents: amt,
      box4FedWithheldCents: 0,
      distributionCode: "7",
      ...(owner ? { owner } : {}),
    });
    const oneOwner = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, { obbbDeductions: obbbBoth, form1099Rs: [r("r1", d(25_000), "primary")] }),
    ).state;
    const twoOwners = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        obbbDeductions: obbbBoth,
        form1099Rs: [r("r1", d(15_000), "primary"), r("r2", d(15_000), "spouse")],
      }),
    ).state;
    const unattributed = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, { obbbDeductions: obbbBoth, form1099Rs: [r("r1", d(30_000))] }),
    ).state;
    const oneOwnerDiv = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        primaryAge: 62,
        spouseAge: 62,
        form1099Divs: [
          { id: "d1", payer: "Broker", owner: "primary", box1aOrdinaryDividendsCents: d(30_000), box1bQualifiedDividendsCents: 0 },
        ],
      }),
    ).state;
    const jointDivWithPrimaryPension = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        primaryAge: 62,
        spouseAge: 62,
        form1099Rs: [r("r1", d(12_500), "primary")],
        form1099Divs: [
          { id: "d1", payer: "Broker", owner: "joint", box1aOrdinaryDividendsCents: d(20_000), box1bQualifiedDividendsCents: 0 },
        ],
      }),
    ).state;
    const oneAge60Spouse = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        primaryAge: 62,
        spouseAge: 58,
        form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: d(30_000), box1bQualifiedDividendsCents: 0 }],
      }),
    ).state;
    const maxedBothPlusDiv = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        obbbDeductions: obbbBoth,
        form1099Rs: [r("r1", d(15_000), "primary"), r("r2", d(15_000), "spouse")],
        form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: d(5_000), box1bQualifiedDividendsCents: 0 }],
      }),
    ).state;
    expect(oneOwner.lines.find((l) => l.line === "1")?.amountCents).toBe(d(32_500));
    expect(twoOwners.lines.find((l) => l.line === "1")?.amountCents).toBe(d(25_000));
    expect(unattributed.lines.find((l) => l.line === "1")?.amountCents).toBe(d(25_000));
    expect(unattributed.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(true);
    expect(oneOwnerDiv.lines.find((l) => l.line === "1")?.amountCents).toBe(d(37_500));
    expect(oneOwnerDiv.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);
    expect(jointDivWithPrimaryPension.lines.find((l) => l.line === "1")?.amountCents).toBe(d(30_000));
    expect(jointDivWithPrimaryPension.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);
    expect(oneAge60Spouse.lines.find((l) => l.line === "1")?.amountCents).toBe(d(37_500));
    expect(maxedBothPlusDiv.lines.find((l) => l.line === "1")?.amountCents).toBe(d(30_000));
    expect(maxedBothPlusDiv.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);
  });

  it("DE: property — dual age-60+ joint filers exclude up to $25,000 of unattributed dividends", () => {
    const deOracleTaxCents = (taxableCents: number): number => {
      const bands: readonly (readonly [number, number, number, number])[] = [
        [d(2_000), d(5_000), 220, 10_000],
        [d(5_000), d(10_000), 390, 10_000],
        [d(10_000), d(20_000), 480, 10_000],
        [d(20_000), d(25_000), 520, 10_000],
        [d(25_000), d(60_000), 555, 10_000],
        [d(60_000), Number.POSITIVE_INFINITY, 660, 10_000],
      ];
      let tax = 0;
      for (const [lo, hi, num, den] of bands) {
        if (taxableCents > lo) {
          tax += oraclePct(Math.min(taxableCents, hi) - lo, num, den);
        }
      }
      return tax;
    };

    const repro = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(100_000), 0, {
        primaryAge: 62,
        spouseAge: 62,
        form1099Divs: [{ id: "div1", payer: "Broker", box1aOrdinaryDividendsCents: d(30_000), box1bQualifiedDividendsCents: 0 }],
      }),
    ).state;
    expect(repro.lines.find((l) => l.line === "1")?.amountCents).toBe(d(105_000));
    expect(repro.totalTaxCents).toBe(504_450);

    runProperty({
      name: "DE dual age-60+ joint dividend exclusion up to $25,000",
      runs: 40,
      baseSeed: 0x4445_6025,
      generate: (rng) => ({
        wagesDollars: rng.int(70_000, 120_000),
        divDollars: rng.int(1_000, 31_000),
        primaryAge: rng.int(60, 64),
        spouseAge: rng.int(60, 64),
      }),
      check: ({ wagesDollars, divDollars, primaryAge, spouseAge }) => {
        const res = calculateReturn(
          makeReturn("DE", 2025, "mfj", d(wagesDollars), 0, {
            primaryAge,
            spouseAge,
            form1099Divs: [{ id: "div1", payer: "Broker", box1aOrdinaryDividendsCents: d(divDollars), box1bQualifiedDividendsCents: 0 }],
          }),
        ).state;
        const expectedExclusion = Math.min(d(divDollars), d(25_000));
        const expectedAgi = d(wagesDollars) + d(divDollars) - expectedExclusion;
        const expectedTaxable = Math.max(0, expectedAgi - d(6_500));
        const expectedTax = Math.max(0, deOracleTaxCents(expectedTaxable) - d(440));
        expect(res.lines.find((l) => l.line === "1")?.amountCents).toBe(expectedAgi);
        expect(res.totalTaxCents).toBe(expectedTax);
      },
    });
  });

  it("DE: property — owned 1099-R with blank Box 2a stays capped at $12,500 per spouse on a dual age-60+ joint return", () => {
    runProperty({
      name: "DE owned 1099-R with blank Box 2a per-spouse cap",
      runs: 40,
      baseSeed: 0x4445_2a00,
      generate: (rng) => ({
        wagesDollars: rng.int(20_000, 80_000),
        grossDollars: rng.int(5_000, 45_000),
        owner: rng.int(0, 1) === 0 ? ("primary" as const) : ("spouse" as const),
        notDetermined: rng.int(0, 1) === 1,
        primaryAge: rng.int(60, 70),
        spouseAge: rng.int(60, 70),
      }),
      check: ({ wagesDollars, grossDollars, owner, notDetermined, primaryAge, spouseAge }) => {
        const res = calculateReturn(
          makeReturn("DE", 2025, "mfj", d(wagesDollars), 0, {
            primaryAge,
            spouseAge,
            form1099Rs: [
              {
                id: "r-blank-2a",
                payer: "Pension",
                owner,
                box1GrossDistributionCents: d(grossDollars),
                box2bTaxableAmountNotDetermined: notDetermined,
                box4FedWithheldCents: 0,
                box7DistributionCode: "7",
                iraSepSimple: false,
              },
            ],
          }),
        ).state;
        const expectedExclusion = Math.min(d(grossDollars), d(12_500));
        const expectedAgi = d(wagesDollars) + d(grossDollars) - expectedExclusion;
        expect(res.lines.find((l) => l.line === "1")?.amountCents).toBe(expectedAgi);
        expect(res.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);

        const code1 = calculateReturn(
          makeReturn("DE", 2025, "mfj", d(wagesDollars), 0, {
            primaryAge,
            spouseAge,
            form1099Rs: [
              {
                id: "r-blank-2a-c1",
                payer: "Pension",
                owner,
                box1GrossDistributionCents: d(grossDollars),
                box2bTaxableAmountNotDetermined: notDetermined,
                box4FedWithheldCents: 0,
                box7DistributionCode: "1",
                iraSepSimple: false,
              },
            ],
          }),
        ).state;
        expect(code1.lines.find((l) => l.line === "1")?.amountCents).toBe(d(wagesDollars) + d(grossDollars));
      },
    });
  });

  it("DE: Form 8606 basis recovery, code-1 early pension isolation, and spouseForm8606 Roth conversions", () => {
    const f8606 = (priorBasisCents: number, traditionalIraDistributionsCents: number, rothConversionCents = 0) => ({
      nondeductibleBasisCents: 0,
      priorBasisCents,
      yearEndTraditionalIraValueCents: 0,
      traditionalIraDistributionsCents,
      rothConversionCents,
    });
    const iraBlank2a = (id: string, owner: "primary" | "spouse", grossCents: number) => ({
      id,
      payer: "IRA",
      owner,
      box1GrossDistributionCents: grossCents,
      box2bTaxableAmountNotDetermined: true,
      box4FedWithheldCents: 0,
      box7DistributionCode: "7",
      iraSepSimple: true,
    });
    const pension = (id: string, owner: "primary" | "spouse", amtCents: number, box7DistributionCode = "7") => ({
      id,
      payer: "Pension",
      owner,
      box1GrossDistributionCents: amtCents,
      box2aTaxableAmountCents: amtCents,
      box4FedWithheldCents: 0,
      box7DistributionCode,
      iraSepSimple: false,
    });

    const exactRepro = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        primaryAge: 62,
        spouseAge: 62,
        form8606: f8606(d(80_000), d(100_000)),
        form1099Rs: [iraBlank2a("r-primary-ira", "primary", d(100_000)), pension("r-spouse-pension", "spouse", d(30_000))],
      }),
    );
    expect(exactRepro.federal.agiCents).toBe(d(70_000));
    expect(exactRepro.state.lines.find((l) => l.line === "1")?.amountCents).toBe(d(45_000));
    expect(exactRepro.state.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);

    const code1WithIraBasis = calculateReturn(
      makeReturn("DE", 2025, "single", d(20_000), 0, {
        primaryAge: 60,
        form8606: f8606(d(90_000), d(100_000)),
        form1099Rs: [pension("r-early-pension", "primary", d(30_000), "1"), iraBlank2a("r-ira", "primary", d(100_000))],
      }),
    );
    expect(code1WithIraBasis.federal.agiCents).toBe(d(60_000));
    expect(code1WithIraBasis.state.lines.find((l) => l.line === "1")?.amountCents).toBe(d(50_000));

    const spouseConversion = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        primaryAge: 62,
        spouseAge: 62,
        spouseForm8606: f8606(0, 0, d(50_000)),
        form1099Rs: [pension("r-primary-pension", "primary", d(20_000))],
      }),
    );
    expect(spouseConversion.federal.agiCents).toBe(d(90_000));
    expect(spouseConversion.state.lines.find((l) => l.line === "1")?.amountCents).toBe(d(65_000));
    expect(spouseConversion.state.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);

    const basisCoveredSpouseConv = calculateReturn(
      makeReturn("DE", 2025, "mfj", d(20_000), 0, {
        primaryAge: 62,
        spouseAge: 62,
        spouseForm8606: f8606(d(50_000), 0, d(50_000)),
        form1099Rs: [{ ...iraBlank2a("r-p-conv", "primary", d(50_000)), box2aTaxableAmountCents: d(50_000), isRothConversion: true }],
      }),
    );
    expect(basisCoveredSpouseConv.federal.agiCents).toBe(d(70_000));
    expect(basisCoveredSpouseConv.state.lines.find((l) => l.line === "1")?.amountCents).toBe(d(57_500));
    expect(basisCoveredSpouseConv.state.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);

    runProperty({
      name: "DE Form 8606 primary IRA basis reduction with spouse pension",
      runs: 30,
      baseSeed: 0x4445_8606,
      generate: (rng) => ({
        wagesDollars: rng.int(10_000, 50_000),
        primaryBasisDollars: rng.int(75_000, 100_000),
        spousePensionDollars: rng.int(5_000, 40_000),
      }),
      check: ({ wagesDollars, primaryBasisDollars, spousePensionDollars }) => {
        const res = calculateReturn(
          makeReturn("DE", 2025, "mfj", d(wagesDollars), 0, {
            primaryAge: 62,
            spouseAge: 62,
            form8606: f8606(d(primaryBasisDollars), d(100_000)),
            form1099Rs: [iraBlank2a("r-p", "primary", d(100_000)), pension("r-s", "spouse", d(spousePensionDollars))],
          }),
        );
        const primaryTaxable = d(100_000 - primaryBasisDollars);
        const spouseTaxable = d(spousePensionDollars);
        const expectedExclusion = Math.min(d(12_500), primaryTaxable) + Math.min(d(12_500), spouseTaxable);
        const expectedDeAgi = d(wagesDollars) + primaryTaxable + spouseTaxable - expectedExclusion;
        expect(res.state.lines.find((l) => l.line === "1")?.amountCents).toBe(expectedDeAgi);
        expect(res.state.warnings.some((w) => w.code === "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER")).toBe(false);
      },
    });
  });

  it("NY: IT-272 tuition credit totals all students and is full-year resident only", () => {
    const tuition3 = { nyQualifiedTuitionCents: d(3_000) };
    const twoStudents = calculateReturn(
      makeReturn("NY", 2025, "single", d(50_000), 0, {
        form8863: {
          students: [
            { id: "s1", creditType: "aotc", qualifiedExpensesCents: d(3_000), ...tuition3 },
            { id: "s2", creditType: "aotc", qualifiedExpensesCents: d(3_000), ...tuition3 },
          ],
          underAge24KiddieTaxIneligible: false,
        },
      }),
    ).state;
    const base = calculateReturn(makeReturn("NY", 2025, "single", d(50_000))).state;
    expect(base.totalTaxCents - twoStudents.totalTaxCents).toBe(0);
    expect((twoStudents.refundableCreditsCents ?? 0) - (base.refundableCreditsCents ?? 0)).toBe(d(240));

    const nrBase = calculateReturn(
      makeReturn("NY", 2025, "single", d(50_000), 0, {
        partYearStates: [{ state: "NY", residency: "nonresident", stateSourceIncomeCents: d(25_000) }],
      }),
    ).stateReturns?.find((s) => s.code === "NY");
    const nrTuition = calculateReturn(
      makeReturn("NY", 2025, "single", d(50_000), 0, {
        partYearStates: [{ state: "NY", residency: "nonresident", stateSourceIncomeCents: d(25_000) }],
        form8863: {
          students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(10_000), meetsAotcEligibility: true }],
          underAge24KiddieTaxIneligible: false,
        },
      }),
    ).stateReturns?.find((s) => s.code === "NY");
    expect(nrTuition?.totalTaxCents).toBe(nrBase?.totalTaxCents);
  });

  it("MD: requires federal itemizing, applies 2025+ 7.5% phaseout, and labels line 17", () => {
    const smallSchA = {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: d(10_000),
      charitableCashCents: 0,
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    };
    const nonFedItem = calculateReturn(makeReturn("MD", 2025, "single", d(80_000), 0, { scheduleA: smallSchA })).state;
    expect(nonFedItem.lines.find((l) => l.line === "17")?.amountCents).toBe(d(3_350));
    expect(nonFedItem.lines.find((l) => l.line === "17")?.label).toBe("Maryland standard deduction");

    const bigSchA = { ...smallSchA, mortgageInterestCents: d(30_000) };
    const mdSingle2025 = calculateReturn(makeReturn("MD", 2025, "single", d(240_000), 0, { scheduleA: bigSchA })).state;
    const mdMfs2025 = calculateReturn(makeReturn("MD", 2025, "mfs", d(140_000), 0, { scheduleA: bigSchA })).state;
    expect(mdSingle2025.lines.find((l) => l.line === "17")?.amountCents).toBe(d(27_000));
    expect(mdSingle2025.lines.find((l) => l.line === "17")?.label).toBe("Maryland itemized deduction");
    expect(mdMfs2025.lines.find((l) => l.line === "17")?.amountCents).toBe(d(27_000));
  });

  it("DC/DE/MD/ME/NY ignore raw itemizedDeductionsCents without scheduleA, and MA/VT avoid charity double-count", () => {
    for (const st of ["DC", "DE", "MD", "ME", "NY"] as const) {
      const base = calculateReturn(makeReturn(st, 2025, "single", d(80_000))).state;
      const rawOnly = calculateReturn(makeReturn(st, 2025, "single", d(80_000), 0, { itemizedDeductionsCents: d(40_000) })).state;
      expect(rawOnly.taxableIncomeCents).toBe(base.taxableIncomeCents);
    }
    const charitySchA = {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: 0,
      charitableCashCents: d(2_000),
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    };
    const bothObbb = {
      primaryAge65OrOlder: false,
      spouseAge65OrOlder: false,
      qualifiedTipsCents: 0,
      qualifiedOvertimeCents: 0,
      qualifiedAutoLoanInterestCents: 0,
      nonItemizerCharitableCashCents: d(1_000),
    };
    for (const st of ["MA", "VT"] as const) {
      const schOnly = calculateReturn(makeReturn(st, 2025, "single", d(60_000), 0, { scheduleA: charitySchA })).state;
      const both = calculateReturn(
        makeReturn(st, 2025, "single", d(60_000), 0, { scheduleA: charitySchA, obbbDeductions: bothObbb }),
      ).state;
      expect(both.totalTaxCents).toBe(schOnly.totalTaxCents);
    }
  });
});
