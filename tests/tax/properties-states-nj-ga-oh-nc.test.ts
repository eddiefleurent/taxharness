import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function w2(owner: "primary" | "spouse", wagesDollars: number): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return { id: `w2-${owner}-${wagesDollars}`, owner, employer: "Employer", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 };
}

function form1099R(
  owner: "primary" | "spouse",
  amountDollars: number,
  ira: boolean,
): NonNullable<TaxReturnInputDraft["form1099Rs"]>[number] {
  return {
    id: `r-${owner}-${amountDollars}-${ira}`,
    payer: "Payer",
    box1GrossDistributionCents: d(amountDollars),
    box2aTaxableAmountCents: d(amountDollars),
    box7DistributionCode: "7",
    iraSepSimple: ira,
    owner,
  };
}

function lineCents(draft: TaxReturnInputDraft, line: string): number {
  return calculateReturn(draft).state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("NJ pension and other retirement exclusions (N.J.S.A. 54A:6-10, 54A:6-15)", () => {
  const retireeBase = { form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: d(2_000), owner: "primary" as const }] };

  it("excludes the full $60,000 pension for a single filer age 66 with $62,000 gross income", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 66,
      ...retireeBase,
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("primary", 15_000, true)],
    });
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.lines.find((row) => row.line === "28a")?.amountCents).toBe(d(60_000));
    expect(result.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(2_000));
  });

  it("excludes the full $60,000 pension for a joint filer when both spouses are 62 or older", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 65,
      ...retireeBase,
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("spouse", 15_000, true)],
    });
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.lines.find((row) => row.line === "28a")?.amountCents).toBe(d(60_000));
    expect(result.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(2_000));
  });

  it("caps the pension exclusion at $50,000 for married filing separately and allows no other exclusion", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfs",
      primaryAge: 66,
      ...retireeBase,
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("primary", 15_000, true)],
    });
    expect(result.state.lines.find((row) => row.line === "28a")?.amountCents).toBe(d(50_000));
    expect(result.state.lines.find((row) => row.line === "28b")).toBeUndefined();
    expect(result.state.taxableIncomeCents).toBe(d(10_000));
    expect(result.state.totalTaxCents).toBe(d(140));
  });

  it("excludes only the eligible spouse pension when only one joint spouse is 62 or older", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 40,
      ...retireeBase,
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("spouse", 15_000, true)],
    });
    expect(result.state.lines.find((row) => row.line === "28a")?.amountCents).toBe(d(45_000));
    expect(result.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(2_000));
    expect(result.state.lines.find((row) => row.line === "29")?.amountCents).toBe(d(15_000));
    expect(result.state.lines.find((row) => row.line === "42")?.amountCents).toBe(d(12_000));
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("applies the 37.5 and 18.75 percent tiers between $100,000 and $150,000 of gross income", () => {
    const at110k = {
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 66,
      form1099Rs: [form1099R("primary", 60_000, false)],
    } satisfies TaxReturnInputDraft;
    expect(lineCents({ ...at110k, form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(50_000) }] }, "28a")).toBe(d(22_500));
    expect(lineCents({ ...at110k, form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(50_000) }] }, "28b")).toBe(d(18_750));
    expect(lineCents({ ...at110k, form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(80_000) }] }, "28a")).toBe(d(11_250));
    expect(lineCents({ ...at110k, form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(80_000) }] }, "28b")).toBe(d(15_000));
  });

  it("allows no exclusion above $150,000 of gross income or below age 62", () => {
    const over = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 66,
      form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(60_000) }],
      form1099Rs: [form1099R("primary", 100_000, false)],
    });
    expect(over.state.lines.find((row) => row.line === "28a")).toBeUndefined();
    expect(over.state.taxableIncomeCents).toBe(d(158_000));

    const under62 = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 61,
      ...retireeBase,
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("primary", 15_000, true)],
    });
    expect(under62.state.lines.find((row) => row.line === "28a")).toBeUndefined();
    expect(under62.state.lines.find((row) => row.line === "28b")).toBeUndefined();
  });

  it("denies the other retirement exclusion when wages exceed $3,000 but allows it for interest income", () => {
    const withWages = calculateReturn({ taxYear: 2025, state: "NJ", filingStatus: "single", primaryAge: 67, w2s: [w2("primary", 30_000)] });
    expect(withWages.state.lines.find((row) => row.line === "28b")).toBeUndefined();
    expect(withWages.state.totalTaxCents).toBe(d(420));

    const interestOnly = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      primaryAge: 66,
      form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(10_000) }],
    });
    expect(interestOnly.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(10_000));
    expect(interestOnly.state.totalTaxCents).toBe(0);
  });

  it("bases the NJ dependent care credit on the allowed federal credit, not the tentative credit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "hoh",
      w2s: [w2("primary", 28_000)],
      federalDependentCredits: {
        dependents: [
          { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
        primaryTin: "work_ssn",
      },
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    });
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.refundableCreditsCents).toBe(233_783);
  });

  it("excludes spouse Schedule C/1099-NEC/1099-MISC income and applies single retirement tiers on NJ QSS returns", () => {
    const qss: TaxReturnInputDraft = { taxYear: 2025, state: "NJ", filingStatus: "mfj", qualifyingSurvivingSpouse: true };
    const base: TaxReturnInputDraft = {
      ...qss,
      w2s: [w2("primary", 50_000)],
      spouseScheduleCNetProfitCents: d(12_000),
      form1099Necs: [{ id: "nec-s", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: d(8_000) }],
      form1099Miscs: [{ id: "misc-s", payer: "Landlord", owner: "spouse", box1RentsCents: d(5_000), subjectToSeTax: false }],
    };
    expect([lineCents(base, "29"), lineCents({ ...base, qualifyingSurvivingSpouse: false }, "29")]).toEqual([d(50_000), d(75_000)]);
    const r = (i: number, form1099Rs = [form1099R("primary", 60_000, false)]): TaxReturnInputDraft => {
      return { ...qss, primaryAge: 66, spouseAge: 66, form1099Rs, form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(i) }] };
    };
    const at95k = r(5_000, [form1099R("primary", 90_000, false), form1099R("spouse", 10_000, false)]);
    expect([lineCents(at95k, "28a"), lineCents(at95k, "28b")]).toEqual([d(75_000), 0]);
    at95k.partYearStates = [{ state: "NJ", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }];
    expect((calculateReturn(at95k).stateReturns?.[0] ?? calculateReturn(at95k).state).taxableIncomeCents).toBe(d(9_000));
    expect([lineCents(r(50_000), "28a"), lineCents(r(50_000), "28b")]).toEqual([d(22_500), d(18_750)]);
    expect([lineCents(r(80_000), "28a"), lineCents(r(80_000), "28b")]).toEqual([d(11_250), d(15_000)]);
  });
});

describe("GA itemized deductions and eligible itemizer credit (O.C.G.A. 48-7-27, 48-7-27.1)", () => {
  const itemizedScheduleA = {
    stateAndLocalTaxesCents: 0,
    mortgageInterestCents: d(22_000),
    realEstateTaxesCents: d(9_000),
    charitableCashCents: d(6_000),
  };

  it("uses the $37,000 federal itemized total and the $300 itemizer credit for a single filer", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "single",
      w2s: [w2("primary", 140_000)],
      scheduleA: itemizedScheduleA,
    });
    expect(result.state.taxableIncomeCents).toBe(d(103_000));
    expect(result.state.totalTaxCents).toBe(504_570);
  });

  it("grants $600 of itemizer credit on a joint return", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "mfj",
      w2s: [w2("primary", 140_000), w2("spouse", 80_000)],
      scheduleA: itemizedScheduleA,
    });
    expect(result.state.taxableIncomeCents).toBe(d(183_000));
    expect(result.state.totalTaxCents).toBe(889_770);
  });

  it("requires the Georgia standard deduction when the federal return takes the standard deduction", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "single",
      w2s: [w2("primary", 50_000)],
      scheduleA: { mortgageInterestCents: d(1_000) },
    });
    expect(result.state.taxableIncomeCents).toBe(d(38_000));
    expect(result.state.totalTaxCents).toBe(197_220);
  });

  it("caps the SALT portion of the federal itemized total at the Georgia $10,000 limit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "GA",
      filingStatus: "single",
      w2s: [w2("primary", 300_000)],
      scheduleA: {
        stateAndLocalTaxesCents: d(50_000),
        realEstateTaxesCents: d(20_000),
        mortgageInterestCents: d(10_000),
        charitableCashCents: d(5_000),
      },
    });
    expect(result.state.taxableIncomeCents).toBe(d(275_000));
    expect(result.state.totalTaxCents).toBe(1_397_250);
  });

  it("does not grant the itemizer credit before tax year 2024", () => {
    const result = calculateReturn({
      taxYear: 2023,
      state: "GA",
      filingStatus: "single",
      w2s: [w2("primary", 140_000)],
      scheduleA: itemizedScheduleA,
    });
    expect(result.state.taxableIncomeCents).toBe(d(100_300));
    expect(result.state.totalTaxCents).toBe(559_475);
  });
});

describe("OH retirement, joint filing, and earned income credits (R.C. 5747.055, 5747.05, 5747.71)", () => {
  it("grants the $200 retirement income credit plus the $50 senior credit to a single retiree", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      primaryAge: 66,
      form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(2_000) }],
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("primary", 15_000, true)],
    });
    expect(result.state.totalTaxCents).toBe(102_150);
  });

  it("bases the joint filing credit on tax after the retirement and senior credits", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "mfj",
      primaryAge: 66,
      spouseAge: 65,
      form1099Ints: [{ id: "i", payer: "B", box1InterestCents: d(2_000) }],
      form1099Rs: [form1099R("primary", 45_000, false), form1099R("spouse", 15_000, true)],
    });
    expect(result.state.totalTaxCents).toBe(86_614);
  });

  it("steps the retirement credit at each table boundary", () => {
    const taxForPension = (amountDollars: number) =>
      calculateReturn({
        taxYear: 2025,
        state: "OH",
        filingStatus: "single",
        w2s: [w2("primary", 60_000)],
        form1099Rs: [form1099R("primary", amountDollars, false)],
      }).state.totalTaxCents;
    expect(taxForPension(500) - taxForPension(501)).toBe(2_497);
    expect(taxForPension(1_500) - taxForPension(1_501)).toBe(2_497);
    expect(taxForPension(3_000) - taxForPension(3_001)).toBe(2_997);
    expect(taxForPension(5_000) - taxForPension(5_001)).toBe(4_997);
    expect(taxForPension(8_000) - taxForPension(8_001)).toBe(6_997);
  });

  it("denies the retirement credit when MAGI less exemptions reaches $100,000", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "single",
      primaryAge: 66,
      w2s: [w2("primary", 120_000)],
      form1099Rs: [form1099R("primary", 60_000, false)],
    });
    expect(result.state.totalTaxCents).toBe(483_495);
  });

  it("requires $500 of qualifying income from each spouse for the joint filing credit", () => {
    const with499 = calculateReturn({ taxYear: 2025, state: "OH", filingStatus: "mfj", w2s: [w2("primary", 60_000), w2("spouse", 499)] });
    const with500 = calculateReturn({ taxYear: 2025, state: "OH", filingStatus: "mfj", w2s: [w2("primary", 60_000), w2("spouse", 500)] });
    expect(with499.state.totalTaxCents).toBe(117_110);
    expect(with500.state.totalTaxCents).toBe(105_402);
  });

  it("denies the joint filing credit at or above the MAGI limit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "mfj",
      w2s: [w2("primary", 400_000), w2("spouse", 400_000)],
    });
    expect(result.state.totalTaxCents).toBe(2_426_932);
  });

  it("grants 30 percent of the federal earned income credit as a nonrefundable credit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "OH",
      filingStatus: "mfj",
      w2s: [w2("primary", 28_000), w2("spouse", 12_000)],
      federalDependentCredits: {
        dependents: [
          { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
      },
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    });
    expect(result.federal.earnedIncomeCreditCents).toBe(514_498);
    expect(result.state.totalTaxCents).toBe(0);
  });
});

describe("NC child deduction derivation and itemized cap (G.S. 105-153.5)", () => {
  it("derives the child deduction from dependents qualifying for the federal child tax credit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "hoh",
      w2s: [w2("primary", 65_000)],
      federalDependentCredits: {
        dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
      },
    });
    expect(result.state.lines.find((row) => row.line === "10b")?.amountCents).toBe(d(1_500));
    expect(result.state.totalTaxCents).toBe(188_594);
  });

  it("grants no child deduction for a dependent who is not a qualifying child", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "hoh",
      w2s: [w2("primary", 65_000)],
      federalDependentCredits: {
        dependents: [{ age: 18, qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
      },
    });
    expect(result.state.lines.find((row) => row.line === "10b")?.amountCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(194_969);
  });

  it("honors the explicit qualifying child count when dependents are absent", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "mfj",
      w2s: [w2("primary", 40_000)],
      ncQualifyingChildCount: 1,
    });
    expect(result.state.lines.find((row) => row.line === "10b")?.amountCents).toBe(d(3_000));
    expect(result.state.totalTaxCents).toBe(48_875);
  });

  it("applies the $10,000 mortgage and property tax cap and warning to married filing separately", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "mfs",
      w2s: [w2("primary", 140_000)],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: d(22_000),
        realEstateTaxesCents: d(9_000),
        charitableCashCents: d(6_000),
      },
    });
    expect(result.state.lines.find((row) => row.line === "11")?.amountCents).toBe(d(16_000));
    expect(result.state.totalTaxCents).toBe(d(5_270));
    expect(result.state.warnings.some((warning) => warning.code === "NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW")).toBe(true);
  });

  it("honors explicit ncQualifyingChildCount: 0 even when federal CTC dependents exist", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "mfj",
      w2s: [w2("primary", 40_000)],
      ncQualifyingChildCount: 0,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        dependents: [{ age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(result.state.lines.find((row) => row.line === "10b")?.amountCents).toBe(0);
  });

  it("caps NJ 54A:6-15 other-retirement exclusion at pct of total income ($55k at $110k MFJ) and gates GA $300 itemizer credit by residency", () => {
    const nj110k = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "mfj",
      primaryAge: 65,
      spouseAge: 65,
      form1099Ints: [{ id: "i1", owner: "primary", payer: "Bank", box1InterestCents: d(110_000) }],
    });
    expect(nj110k.state.lines.find((row) => row.line === "28b")?.amountCents).toBe(d(55_000));

    const gaBase = {
      taxYear: 2025 as const,
      state: "GA" as const,
      filingStatus: "single" as const,
      w2s: [w2("primary", 100_000)],
      scheduleA: {
        stateAndLocalTaxesCents: d(10_000),
        mortgageInterestCents: d(18_000),
        realEstateTaxesCents: 0,
        charitableCashCents: d(6_000),
      },
    };
    const gaNonres = calculateReturn({ ...gaBase, partYearStates: [{ state: "GA", residency: "nonresident", apportionmentRatio: 0.5 }] });
    const gaPartYear = calculateReturn({ ...gaBase, partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5 }] });
    expect(gaNonres.state.totalTaxCents - gaPartYear.state.totalTaxCents).toBe(d(300));
  });

  it("taxes non-NJ Box 8 municipal interest, excludes NJ bonds, and warns when Box 8 state is omitted", () => {
    const outOfStateMuni = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      w2s: [w2("primary", 50_000)],
      form1099Ints: [
        { id: "i-ny", owner: "primary", payer: "NY Muni", box1InterestCents: d(1_000), box8TaxExemptInterestCents: d(4_000), state: "NY" },
        { id: "i-nj", owner: "primary", payer: "NJ Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(3_000), state: "NJ" },
      ],
    });
    expect(outOfStateMuni.state.lines.find((row) => row.line === "16a")?.amountCents).toBe(d(5_000));
    expect(outOfStateMuni.state.warnings.some((w) => w.code === "NJ_MUNI_BOND_STATE_REVIEW")).toBe(false);

    const omittedState = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      w2s: [w2("primary", 50_000)],
      form1099Ints: [{ id: "i-none", owner: "primary", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: d(2_000) }],
    });
    expect(omittedState.state.lines.find((row) => row.line === "16a")?.amountCents).toBe(d(2_000));
    expect(omittedState.state.warnings.some((w) => w.code === "NJ_MUNI_BOND_STATE_REVIEW")).toBe(true);
  });

  it("prorates NJ part-year property tax deduction/credit under statutory caps and includes prorated part-year CDCC", () => {
    const cappedPartYear = calculateReturn({
      taxYear: 2025,
      state: "NJ",
      filingStatus: "single",
      w2s: [w2("primary", 80_000)],
      scheduleA: { realEstateTaxesCents: d(20_000) },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 4, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }],
    });
    const pyRow = cappedPartYear.stateReturns?.[0] ?? cappedPartYear.state;
    expect(pyRow.lines.find((row) => row.line === "41")?.amountCents).toBe(d(7_500));
    expect(pyRow.lines.find((row) => row.line === "64")?.amountCents).toBeGreaterThan(0);
    expect(pyRow.refundableCreditsCents ?? 0).toBeGreaterThanOrEqual(pyRow.lines.find((row) => row.line === "64")?.amountCents ?? 0);
    expect(pyRow.warnings.some((w) => String(w.code) === "NJ_PART_YEAR_PROP_TAX_NOT_MODELED")).toBe(false);
    expect(cappedPartYear.invariants).toEqual([]);
  });

  it("adds Schedule S manual additions and out-of-state tax-exempt interest/dividends into Line 7, Line 8, and taxable income", () => {
    const result = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "single",
      w2s: [w2("primary", 60_000)],
      ncScheduleSAdditionsCents: d(1_500),
      form1099Ints: [
        { id: "i-ny", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(2_000), state: "NY" },
        { id: "i-nc", payer: "NC Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(5_000), state: "NC" },
        { id: "i-none", payer: "Unknown Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(3_000) },
      ],
      form1099Divs: [
        { id: "d-ca", payer: "CA Muni Fund", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: d(800), state: "ca" },
        { id: "d-nc", payer: "NC Muni Fund", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: d(900), state: " nc " },
      ],
    });
    expect(result.state.lines.find((row) => row.line === "7")?.amountCents).toBe(d(7_300));
    expect(result.state.lines.find((row) => row.line === "8")?.amountCents).toBe(d(67_300));
    expect(result.state.taxableIncomeCents).toBe(d(67_300 - 12_750));
    expect(result.state.warnings.some((w) => w.code === "STATE_MUNI_BOND_STATE_REVIEW")).toBe(true);
  });

  it("includes NC use tax in balance due and caps Lines 29-34 allocations at available overpayment", () => {
    const owedWithUseTax = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "single",
      w2s: [{ ...w2("primary", 50_000), state: "NC", box17StateWithheldCents: d(1_000) }],
      ncUseTaxCents: d(125),
      ncApplyToEstimatedTaxCents: d(50),
      ncVoluntaryContributionsCents: d(25),
    });
    const baseTax = owedWithUseTax.state.totalTaxCents;
    expect(owedWithUseTax.state.lines.find((row) => row.line === "29")).toBeUndefined();
    expect(owedWithUseTax.state.lines.find((row) => row.line === "30")).toBeUndefined();
    expect(owedWithUseTax.state.amountOwedCents).toBe(baseTax + d(125) - d(1_000));
    expect(owedWithUseTax.state.lines.find((row) => row.line === "18")?.amountCents).toBe(d(125));
    expect(owedWithUseTax.state.lines.find((row) => row.line === "27")?.amountCents).toBe(baseTax + d(125) - d(1_000));
    expect(owedWithUseTax.state.lines.find((row) => row.line === "34")).toBeUndefined();

    const cappedRefund = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "single",
      w2s: [{ ...w2("primary", 50_000), state: "NC", box17StateWithheldCents: d(2_000) }],
      ncUseTaxCents: d(100),
      ncApplyToEstimatedTaxCents: d(250),
      ncVoluntaryContributionsCents: d(500),
    });
    const overpayment = d(2_000) - cappedRefund.state.totalTaxCents - d(100);
    const expectedVoluntary = overpayment - d(250);
    expect(cappedRefund.state.refundCents).toBe(0);
    expect(cappedRefund.state.lines.find((row) => row.line === "28")?.amountCents).toBe(overpayment);
    expect(cappedRefund.state.lines.find((row) => row.line === "29")?.amountCents).toBe(d(250));
    expect(cappedRefund.state.lines.find((row) => row.line === "30")?.amountCents).toBe(expectedVoluntary);
    expect(cappedRefund.state.lines.find((row) => row.line === "31")?.amountCents).toBe(0);
    expect(cappedRefund.state.lines.find((row) => row.line === "32")?.amountCents).toBe(0);
    expect(cappedRefund.state.lines.find((row) => row.line === "33")?.amountCents).toBe(overpayment);
    expect(cappedRefund.state.lines.find((row) => row.line === "34")?.amountCents).toBe(0);

    const partialRefund = calculateReturn({
      taxYear: 2025,
      state: "NC",
      filingStatus: "single",
      w2s: [{ ...w2("primary", 50_000), state: "NC", box17StateWithheldCents: d(2_500) }],
      ncApplyToEstimatedTaxCents: d(200),
      ncVoluntaryContributionsCents: d(50),
    });
    const partialOverpayment = d(2_500) - partialRefund.state.totalTaxCents;
    expect(partialRefund.state.lines.find((row) => row.line === "33")?.amountCents).toBe(d(250));
    expect(partialRefund.state.lines.find((row) => row.line === "34")?.amountCents).toBe(partialOverpayment - d(250));
    expect(partialRefund.state.refundCents).toBe(partialOverpayment - d(250));
  });
});
