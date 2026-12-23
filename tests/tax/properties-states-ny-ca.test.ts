import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

function line(result: ReturnType<typeof calculateReturn>, id: string): number {
  return result.state.lines.find((row) => row.line === id)?.amountCents ?? 0;
}

function pensionForm(id: string, owner: "primary" | "spouse", dollarsAmount: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    payer: "Synthetic Pension Trust",
    owner,
    box1GrossDistributionCents: d(dollarsAmount),
    box2aTaxableAmountCents: d(dollarsAmount),
    box7DistributionCode: "7",
    iraSepSimple: false,
    ...extra,
  };
}

describe("New York pension and annuity exclusion under Tax Law 612(c)(3-a)", () => {
  it("reproduces the IT-201-I married example: $30,000 primary pension and $15,000 spouse IRA exclude $35,000 total on line 29", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NY",
      primaryAge: 62,
      spouseAge: 65,
      form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(2_000) }],
      form1099Rs: [pensionForm("r-p", "primary", 30_000), pensionForm("r-s", "spouse", 15_000, { iraSepSimple: true })],
    });
    expect(line(result, "29")).toBe(d(35_000));
    expect(line(result, "33")).toBe(d(12_000));
    expect(result.invariants).toEqual([]);
  });

  it("caps a single 59-and-a-half-or-older retiree at $20,000 even with $60,000 of pension and IRA income", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 66,
      form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(2_000) }],
      form1099Rs: [pensionForm("r-pension", "primary", 45_000), pensionForm("r-ira", "primary", 15_000, { iraSepSimple: true })],
    });
    expect(line(result, "29")).toBe(d(20_000));
    expect(line(result, "33")).toBe(d(42_000));
    expect(result.invariants).toEqual([]);
  });

  it("does not transfer an unused spouse exclusion: only the primary spouse pension of $10,000 is excluded", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NY",
      primaryAge: 66,
      spouseAge: 66,
      form1099Rs: [pensionForm("r-p", "primary", 10_000)],
    });
    expect(line(result, "29")).toBe(d(10_000));
    expect(result.invariants).toEqual([]);
  });

  it("grants no exclusion at age 59 and the full exclusion at age 60 when 59 and a half fell before January 1", () => {
    const at59 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 59,
      form1099Rs: [pensionForm("r-p", "primary", 30_000)],
    });
    const at60 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 60,
      form1099Rs: [pensionForm("r-p", "primary", 30_000)],
    });
    expect(line(at59, "29")).toBe(0);
    expect(line(at60, "29")).toBe(d(20_000));
  });

  it("excludes no amount from a distribution flagged as received before age 59 and a half", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 66,
      form1099Rs: [pensionForm("r-p", "primary", 30_000, { recipientUnderAge59Half: true })],
    });
    expect(line(result, "29")).toBe(0);
    expect(result.invariants).toEqual([]);
  });

  it("property: the exclusion equals the lesser of $20,000 and the taxpayer own taxable pension for ages 60 and over", () => {
    runProperty({
      name: "NY pension exclusion cap",
      runs: 24,
      baseSeed: 0x612c_3a01,
      generate: (rng) => ({ age: rng.int(60, 85), pensionDollars: rng.int(0, 60_000), interestDollars: rng.int(0, 5_000) }),
      check: ({ age, pensionDollars, interestDollars }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "NY",
          primaryAge: age,
          form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(interestDollars) }],
          form1099Rs: [pensionForm("r-p", "primary", pensionDollars)],
        } satisfies TaxReturnInputDraft);
        const expectedExclusion = d(Math.min(20_000, pensionDollars));
        expect(line(result, "29")).toBe(expectedExclusion);
        expect(line(result, "33")).toBe(d(pensionDollars + interestDollars) - expectedExclusion);
        expect(result.invariants).toEqual([]);
      },
    });
  });
});

describe("New York earned income credit and statutory MFS bars", () => {
  it("credits 30 percent of the federal earned income credit on line 65 for a head-of-household senior with wages and a qualifying child", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      primaryAge: 67,
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(30_000), box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
      federalDependentCredits: {
        dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
      },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 1,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    });
    expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(line(result, "65")).toBe(Math.round((result.federal.earnedIncomeCreditCents ?? 0) * 0.3));
    expect(result.invariants).toEqual([]);
  });

  it("bars both the federal and New York earned income credits for married filing separately outside the separated-spouse exception", () => {
    const facts = (filingStatus: "single" | "mfs"): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus,
      state: "NY",
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(28_000), box2FedWithheldCents: 0 }],
      federalDependentCredits: {
        dependents: [
          { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
        primaryTin: "work_ssn",
      },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    });
    const single = calculateReturn(facts("single"));
    const mfs = calculateReturn(facts("mfs"));
    expect(single.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(line(single, "65")).toBeGreaterThan(0);
    expect(mfs.federal.earnedIncomeCreditCents ?? 0).toBe(0);
    expect(line(mfs, "65")).toBe(0);
    expect(mfs.invariants).toEqual([]);
  });

  it("bars the California earned income credit for married filing separately while granting it to a single filer on the same facts", () => {
    const facts = (filingStatus: "single" | "mfs"): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus,
      state: "CA",
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(28_000), box2FedWithheldCents: 0 }],
      federalDependentCredits: {
        dependents: [
          { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
        primaryTin: "work_ssn",
      },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
        mfsSeparatedSpouseException: false,
      },
    });
    const single = calculateReturn(facts("single"));
    const mfs = calculateReturn(facts("mfs"));
    expect(line(single, "75")).toBeGreaterThan(0);
    expect(line(mfs, "75")).toBe(0);
    expect(mfs.invariants).toEqual([]);
  });
});

describe("New York modifications in every supported year", () => {
  it("property: welfare surcharge and business addback additions and HELP interest subtraction move New York AGI dollar for dollar in 2022 through 2026", () => {
    runProperty({
      name: "NY modifications all years",
      runs: 30,
      baseSeed: 0x2250_2026,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wagesDollars: rng.int(60_000, 90_000),
        welfareDollars: rng.int(0, 4_000),
        businessDollars: rng.int(0, 4_000),
        helpDollars: rng.int(0, 4_000),
      }),
      check: ({ taxYear, wagesDollars, welfareDollars, businessDollars, helpDollars }) => {
        const result = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "NY",
          w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
          nyModifications: {
            welfareSurchargeCents: d(welfareDollars),
            businessTaxAddbackCents: d(businessDollars),
            helpInterestCents: d(helpDollars),
          },
        });
        expect(line(result, "33")).toBe(result.federal.agiCents + d(welfareDollars + businessDollars - helpDollars));
        expect(result.state.warnings.map((warning) => warning.code)).not.toContain("NY_MODIFICATIONS_YEAR_UNSUPPORTED");
        expect(result.invariants).toEqual([]);
      },
    });
  });
});

describe("California alternative minimum tax under FTB Schedule P bands for 2022 through 2026", () => {
  it("charges the published single-filer AMT for $120,000 wages plus a $500,000 ISO bargain element in each year", () => {
    const expectedAmtCents: Record<number, number> = {
      2022: d(35_353),
      2023: d(35_113),
      2024: d(34_850),
      2025: d(34_603),
      2026: d(34_314),
    };
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CA",
        roundingMode: "wholeDollar",
        isoBargainElementCents: d(500_000),
        w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(120_000), box2FedWithheldCents: 0 }],
      });
      expect(line(result, "61"), `tax year ${taxYear}`).toBe(expectedAmtCents[taxYear]);
      expect(result.state.warnings.map((warning) => warning.code)).not.toContain("CA_AMT_YEAR_UNSUPPORTED");
      expect(result.invariants).toEqual([]);
    }
  });

  it("property: AMT never falls as the ISO bargain element grows in any supported year", () => {
    runProperty({
      name: "CA AMT monotone ISO all years",
      runs: 30,
      baseSeed: 0x5405_2022,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wagesDollars: rng.int(80_000, 300_000),
        isoDollars: rng.int(0, 400_000),
        extraDollars: rng.int(0, 300_000),
      }),
      check: ({ taxYear, wagesDollars, isoDollars, extraDollars }) => {
        const withIso = (iso: number) =>
          calculateReturn({
            taxYear,
            filingStatus: "single",
            state: "CA",
            roundingMode: "wholeDollar",
            isoBargainElementCents: d(iso),
            w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
          });
        const low = withIso(isoDollars);
        const high = withIso(isoDollars + extraDollars);
        expect(line(high, "61")).toBeGreaterThanOrEqual(line(low, "61"));
        expect(high.state.totalTaxCents).toBeGreaterThanOrEqual(low.state.totalTaxCents);
        expect(high.invariants).toEqual([]);
      },
    });
  });
});

describe("official state tax tables rather than continuous brackets", () => {
  it("property: New York tax before credits is flat inside a $50 tax-table range below $65,000 of taxable income", () => {
    runProperty({
      name: "NY tax table ranges",
      runs: 20,
      baseSeed: 0x7ab1_2025,
      generate: (rng) => ({ wagesDollars: rng.int(20_000, 70_000), offsetDollars: rng.int(1, 9) }),
      check: ({ wagesDollars, offsetDollars }) => {
        const withWages = (wages: number) =>
          calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            state: "NY",
            w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(wages), box2FedWithheldCents: 0 }],
          });
        const base = withWages(wagesDollars);
        const shifted = withWages(wagesDollars + offsetDollars);
        expect(line(shifted, "38")).toBe(line(base, "38") + d(offsetDollars));
        expect(Math.abs(line(shifted, "39") - line(base, "39"))).toBeLessThanOrEqual(d(10));
      },
    });
    const tableCase = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(65_000), box2FedWithheldCents: 0 }],
    });
    expect(line(tableCase, "38")).toBe(d(57_000));
    expect(line(tableCase, "39")).toBe(d(2_972));
  });

  it("charges California tax from the whole-dollar tax table on the $82,582.46 taxable income of a $95,000 self-employed single filer", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      scheduleCNetProfitCents: d(95_000),
      scheduleCOwner: "primary",
    });
    expect(line(result, "31")).toBe(d(4_120));
    expect(result.state.totalTaxCents).toBe(d(3_967));
    expect(result.invariants).toEqual([]);
  });

  it("never excludes rollovers/undetermined 1099-R boxes on NY line 29 and warns when age is under 60 or omitted", () => {
    const rollover = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 65,
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(40_000), box2FedWithheldCents: 0 }],
      form1099Rs: [
        { id: "r-roll", owner: "primary", payer: "Custodian", box1GrossDistributionCents: d(50_000), box7DistributionCode: "G" },
      ],
    });
    expect(line(rollover, "29")).toBe(0);
    expect(rollover.invariants).toEqual([]);

    const undetermined = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 65,
      form1099Rs: [
        {
          id: "r-und",
          owner: "primary",
          payer: "Custodian",
          box1GrossDistributionCents: d(30_000),
          box2aTaxableAmountCents: d(30_000),
          box2bTaxableAmountNotDetermined: true,
        },
      ],
    });
    expect(line(undetermined, "29")).toBe(0);

    const age59 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      primaryAge: 59,
      form1099Rs: [
        { id: "r-59", owner: "primary", payer: "Pension", box1GrossDistributionCents: d(25_000), box2aTaxableAmountCents: d(25_000) },
      ],
    });
    expect(line(age59, "29")).toBe(0);
    expect(age59.state.warnings.map((w) => w.code)).toContain("NY_PENSION_EXCLUSION_AGE_CHECK");
    expect(age59.invariants).toEqual([]);

    const ageOmitted = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      form1099Rs: [
        { id: "r-na", owner: "primary", payer: "Pension", box1GrossDistributionCents: d(25_000), box2aTaxableAmountCents: d(25_000) },
      ],
    });
    expect(line(ageOmitted, "29")).toBe(0);
    expect(ageOmitted.state.warnings.map((w) => w.code)).toContain("NY_PENSION_EXCLUSION_AGE_CHECK");
  });

  it("enables 2022 to 2024 California itemized deductions with year-specific phaseoutStart thresholds", () => {
    const expectedLine18: Record<2022 | 2023 | 2024, number> = {
      2022: d(25_000) - Math.round((d(260_000 - 229_908) * 6) / 100),
      2023: d(25_000) - Math.round((d(260_000 - 237_035) * 6) / 100),
      2024: d(25_000) - Math.round((d(260_000 - 244_857) * 6) / 100),
    };
    for (const taxYear of [2022, 2023, 2024] as const) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CA",
        w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(260_000), box2FedWithheldCents: 0 }],
        scheduleA: {
          stateAndLocalTaxesCents: d(10_000),
          realEstateTaxesCents: d(10_000),
          mortgageInterestCents: d(15_000),
          charitableCashCents: 0,
        },
      });
      const row18 = result.state.lines.find((entry) => entry.line === "18");
      expect(row18?.label).toBe("California itemized deductions");
      expect(row18?.amountCents).toBe(expectedLine18[taxYear]);
      expect(result.invariants).toEqual([]);
    }
  });

  it("uses FTB dependent standard deduction parameters for 2022 to 2026 including $1,400 in 2026", () => {
    const expectedMin: Record<2022 | 2023 | 2024 | 2025 | 2026, number> = {
      2022: d(1_150),
      2023: d(1_250),
      2024: d(1_300),
      2025: d(1_350),
      2026: d(1_400),
    };
    const expectedAddon: Record<2022 | 2023 | 2024 | 2025 | 2026, number> = {
      2022: d(400),
      2023: d(400),
      2024: d(450),
      2025: d(450),
      2026: d(450),
    };
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const unearnedOnly = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CA",
        primaryClaimable: true,
        form1099Ints: [{ id: "i-1", owner: "primary", payer: "Bank", box1InterestCents: d(5_000) }],
      });
      expect(line(unearnedOnly, "18")).toBe(expectedMin[taxYear]);

      const withEarned = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CA",
        primaryClaimable: true,
        w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(2_000), box2FedWithheldCents: 0 }],
        form1099Ints: [{ id: "i-1", owner: "primary", payer: "Bank", box1InterestCents: d(5_000) }],
      });
      expect(line(withEarned, "18")).toBe(d(2_000) + expectedAddon[taxYear]);
    }
  });

  it("labels New York Line 34 as itemized deduction when itemized exceeds standard deduction", () => {
    const itemized = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }],
      scheduleA: { stateAndLocalTaxesCents: 0, realEstateTaxesCents: d(6_000), mortgageInterestCents: d(12_000), charitableCashCents: 0 },
    });
    const row34Itemized = itemized.state.lines.find((entry) => entry.line === "34");
    expect(row34Itemized?.label).toBe("New York itemized deduction");
    expect(row34Itemized?.amountCents).toBe(d(18_000));

    const standard = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }],
    });
    const row34Standard = standard.state.lines.find((entry) => entry.line === "34");
    expect(row34Standard?.label).toBe("New York standard deduction");
    expect(row34Standard?.amountCents).toBe(d(8_000));
  });

  it("computes the New York 10% medical floor from federal AGI while keeping NY AGI for phaseouts in 2022 through 2026", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const mfjRetired = calculateReturn({
        taxYear,
        filingStatus: "mfj",
        state: "NY",
        primaryAge: 66,
        w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }],
        form1099Rs: [pensionForm("r-p", "primary", 20_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          medicalExpensesCents: d(15_000),
          realEstateTaxesCents: d(10_000),
          mortgageInterestCents: d(15_000),
          charitableCashCents: 0,
        },
      });
      expect(mfjRetired.invariants).toEqual([]);
      expect(mfjRetired.federal.agiCents).toBe(d(100_000));
      expect(line(mfjRetired, "33")).toBe(d(80_000));
      expect(line(mfjRetired, "34")).toBe(d(30_000));

      const singleBelowNyPhaseout = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NY",
        primaryAge: 66,
        w2s: [{ id: "w-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: d(90_000), box2FedWithheldCents: 0 }],
        form1099Rs: [pensionForm("r-p", "primary", 20_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          medicalExpensesCents: d(15_000),
          realEstateTaxesCents: d(10_000),
          mortgageInterestCents: d(15_000),
          charitableCashCents: 0,
        },
      });
      expect(singleBelowNyPhaseout.invariants).toEqual([]);
      expect(singleBelowNyPhaseout.federal.agiCents).toBe(d(110_000));
      expect(line(singleBelowNyPhaseout, "33")).toBe(d(90_000));
      expect(line(singleBelowNyPhaseout, "34")).toBe(d(29_000));
    }
  });
});
