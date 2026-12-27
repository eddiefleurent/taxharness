import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type St = "CA" | "CO";

const EIC_ONE_CHILD = {
  qualifyingChildrenCount: 1,
  meetsAgeAndResidencyRules: true,
  allRequiredSsnsValidForEmployment: true,
  mfsSeparatedSpouseException: false,
  electNontaxableCombatPay: false,
};

function kids(ages: readonly number[]) {
  return {
    primaryTin: "work_ssn" as const,
    spouseTin: "work_ssn" as const,
    specialSituations: false,
    dependents: ages.map((age) => ({ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age })),
  };
}

function ret(state: St, filingStatus: FilingStatus, wagesCents: number, ages: readonly number[], withEic = false): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    state,
    roundingMode: "wholeDollar",
    w2s: [
      { id: "w", owner: "primary", employer: "E", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
    ],
    federalDependentCredits: kids(ages),
    ...(withEic ? { earnedIncomeCredit: EIC_ONE_CHILD } : {}),
  };
}

const partYear = (base: TaxReturnInputDraft, state: St, ratio: number): TaxReturnInputDraft => ({
  ...base,
  partYearStates: [{ state, residency: "part_year", residentDays: 200, apportionmentRatio: ratio }],
});

const line = (rows: { line: string; amountCents: number }[], id: string) => rows.find((l) => l.line === id)?.amountCents ?? 0;

describe("CA 540NR refundable credits and CalEITC table", () => {
  it("keeps CalEITC and YCTC refundable on 540NR when tax is zero (FTB 3514 reproducer)", () => {
    const base = ret("CA", "hoh", d(12_000), [3], true);
    const row = calculateReturn(partYear(base, "CA", 1)).stateReturns![0]!;
    expect(row.formName).toBe("Form 540NR");
    expect(line(row.lines, "85")).toBe(d(629));
    expect(line(row.lines, "86")).toBe(d(1_189));
    expect(row.totalTaxCents).toBe(0);
    expect(row.refundCents).toBe(d(1_818));
    expect(calculateReturn(base).state.refundCents).toBe(d(1_818));
  });

  it("540NR credits require part-year residency over half the year", () => {
    const base = ret("CA", "hoh", d(12_000), [3], true);
    const nonresident = calculateReturn({
      ...base,
      partYearStates: [{ state: "CA", residency: "nonresident", residentDays: 0, apportionmentRatio: 1 }],
    }).stateReturns![0]!;
    expect(line(nonresident.lines, "85")).toBe(0);
    expect(line(nonresident.lines, "86")).toBe(0);
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);

    const tooFewDays = calculateReturn({
      ...base,
      partYearStates: [{ state: "CA", residency: "part_year", residentDays: 182, apportionmentRatio: 1 }],
    }).stateReturns![0]!;
    expect(line(tooFewDays.lines, "85")).toBe(0);
    expect(line(tooFewDays.lines, "86")).toBe(0);
    expect(tooFewDays.refundableCreditsCents ?? 0).toBe(0);

    const enoughDays = calculateReturn(partYear(base, "CA", 1)).stateReturns![0]!;
    expect(line(enoughDays.lines, "85") + line(enoughDays.lines, "86")).toBe(d(1_818));
  });

  it("540NR CalEITC lookup uses California earned income, not worldwide wages", () => {
    const base = ret("CA", "hoh", d(12_000), [3], true);
    const split: TaxReturnInputDraft = {
      ...base,
      w2s: [
        {
          id: "ca",
          owner: "primary",
          employer: "CA Co",
          state: "CA",
          box1WagesCents: d(1_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
        {
          id: "nv",
          owner: "primary",
          employer: "NV Co",
          state: "NV",
          box1WagesCents: d(11_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    };
    const row = calculateReturn(partYear(split, "CA", 0.0833)).stateReturns![0]!;
    expect(line(row.lines, "85")).toBe(d(23));
    expect(line(row.lines, "85")).not.toBe(d(52));
  });

  it("CalEITC lookup uses federal AGI, not California AGI after the Treasury subtraction", () => {
    const base = ret("CA", "hoh", d(12_000), [3], true);
    const withTreasury: TaxReturnInputDraft = {
      ...base,
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: d(4_000) }],
    };
    expect(line(calculateReturn(withTreasury).state.lines, "75")).toBe(d(509));
  });

  it("Worksheet 4 yields 100% when worldwide and California taxable income are both negative pre-floor", () => {
    const base = ret("CA", "single", d(5_700), [3], true);
    const row = calculateReturn(partYear(base, "CA", 0.5)).stateReturns![0]!;
    expect(line(row.lines, "86")).toBe(d(1_189));
    expect(line(row.lines, "86")).not.toBe(d(595));
  });

  it("YCTC phaseout starts at $27,425 in 2025 and requires a qualifying under-6 child", () => {
    const base = ret("CA", "single", d(28_000), [3], true);
    expect(line(calculateReturn(base).state.lines, "76")).toBe(d(1_064));

    const noQualifyingChild = calculateReturn({ ...base, earnedIncomeCredit: { ...EIC_ONE_CHILD, qualifyingChildrenCount: 0 } }).state;
    expect(line(noQualifyingChild.lines, "76")).toBe(0);

    const nonQualifyingDep = calculateReturn({
      ...base,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, age: 3 }],
      },
    }).state;
    expect(line(nonQualifyingDep.lines, "76")).toBe(0);
  });

  it("does not count an elderly parent or adult relative with omitted child flags as a CalEITC qualifying child", () => {
    runProperty({
      name: "CalEITC qualifying children require affirmative evidence",
      runs: 20,
      baseSeed: 0xca1e_0002,
      generate: (rng) => ({ age: rng.pick([40, 75]) }),
      check: ({ age }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          roundingMode: "wholeDollar",
          primaryAge: 50,
          w2s: [{ id: "w", owner: "primary", employer: "E", state: "CA", box1WagesCents: d(20_025), box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [
              { age, meetsCitizenshipRequirement: true, tin: "work_ssn", eicDetails: { relationship: "parent", birthYear: 2025 - age } },
            ],
          },
        });
        expect(line(res.state.lines, "75")).toBe(d(119));
      },
    });
  });

  it("denies 2025 YCTC above the $35,640 net-loss ceiling while the ceiling loss stays eligible", () => {
    runProperty({
      name: "2025 YCTC net-loss ceiling",
      runs: 20,
      baseSeed: 0x3514_0003,
      generate: (rng) => ({ lossDollars: rng.pick([35_640, 36_000]) }),
      check: ({ lossDollars }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "hoh",
          state: "CA",
          roundingMode: "wholeDollar",
          scheduleCNetProfitCents: -d(lossDollars),
          w2s: [],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 3 }],
          },
        });
        expect(line(res.state.lines, "76")).toBe(lossDollars === 35_640 ? d(1_189) : 0);
      },
    });
  });

  it("matches rows of the official 2025 FTB 3514 EITC table for 0-3 children", () => {
    const officialRows: readonly (readonly [number, readonly number[]])[] = [
      [1_025, [67, 296, 349, 392]],
      [5_025, [279, 1_452, 1_709, 1_922]],
      [12_025, [192, 628, 2_591, 2_915]],
      [15_025, [165, 538, 1_571, 1_767]],
      [20_025, [119, 387, 540, 548]],
      [30_025, [27, 86, 120, 122]],
    ];
    for (const [earned, expected] of officialRows) {
      for (let kidsCount = 0; kidsCount <= 3; kidsCount++) {
        const res = calculateReturn(
          ret(
            "CA",
            "single",
            d(earned),
            Array.from({ length: kidsCount }, () => 10),
          ),
        );
        expect(line(res.state.lines, "75")).toBe(d(expected[kidsCount]!));
      }
    }
  });

  it("540NR at 100% keeps the resident refundable credits, and part-year credits never exceed them", () => {
    runProperty({
      name: "CA 540NR refundable credits",
      runs: 40,
      baseSeed: 0x5a_0001,
      generate: (rng) => ({
        status: rng.pick(["single", "hoh", "mfj"] as const),
        wages: rng.cents(6_000, 30_000, false),
        ages: Array.from({ length: rng.int(0, 3) }, () => rng.int(0, 15)),
        ratioBp: rng.int(1_000, 9_999),
      }),
      check: ({ status, wages, ages, ratioBp }) => {
        const base = ret("CA", status, wages, ages);
        const resident = calculateReturn(base).state;
        const full = calculateReturn(partYear(base, "CA", 1)).stateReturns![0]!;
        expect(full.refundableCreditsCents ?? 0).toBe(line(resident.lines, "75") + line(resident.lines, "76"));
        const part = calculateReturn(partYear(base, "CA", ratioBp / 10_000)).stateReturns![0]!;
        expect(part.refundableCreditsCents ?? 0).toBeLessThanOrEqual(full.refundableCreditsCents ?? 0);
        expect(part.refundCents).toBeGreaterThanOrEqual(0);
      },
    });
  });
});

describe("CO part-year refundable credits and 2025 DR 0104CN tables", () => {
  it("keeps CO EITC and FATC on DR 0104PN (6-year-old reproducer) and excludes TABOR for part-year residents", () => {
    const base = ret("CO", "hoh", d(12_000), [6], true);
    const row = calculateReturn(partYear(base, "CO", 1)).stateReturns![0]!;
    expect(row.refundCents).toBe(d(4_500));
    expect(calculateReturn(base).state.refundCents).toBe(d(4_519));
  });

  it("adds the regular child tax credit for a child under 6 (full-year reproducer)", () => {
    const base = ret("CO", "hoh", d(12_000), [3], true);
    const res = calculateReturn(base).state;
    expect(line(res.lines, "CN 4")).toBe(d(1_200));
    expect(res.refundCents).toBe(d(6_537));
    expect(calculateReturn(partYear(base, "CO", 1)).stateReturns![0]!.refundCents).toBe(d(6_518));
  });

  it("full-year nonresidents get no CO EITC, regular CTC, or FATC", () => {
    const base = ret("CO", "hoh", d(12_000), [3], true);
    const row = calculateReturn({
      ...base,
      partYearStates: [{ state: "CO", residency: "nonresident", residentDays: 0, apportionmentRatio: 1 }],
    }).stateReturns![0]!;
    expect(line(row.lines, "DR 0104CR 6")).toBe(0);
    expect(line(row.lines, "DR 0104CN 13")).toBe(0);
    expect(row.refundableCreditsCents ?? 0).toBe(0);
  });

  it("part-year CO lines are rounded separately (50% of the 6-year-old fixture is $2,251)", () => {
    const base = ret("CO", "hoh", d(12_000), [6], true);
    const row = calculateReturn(partYear(base, "CO", 0.5)).stateReturns![0]!;
    expect(line(row.lines, "DR 0104CR 6")).toBe(d(1_023));
    expect(line(row.lines, "DR 0104CN 13")).toBe(d(1_228));
    expect(row.refundableCreditsCents ?? 0).toBe(d(2_251));
  });

  it("derives under-6 status from birthYear when age is omitted", () => {
    const base: TaxReturnInputDraft = {
      ...ret("CO", "hoh", d(12_000), [], true),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const, eicDetails: { birthYear: 2022 } },
        ],
      },
    };
    const res = calculateReturn(base).state;
    expect(line(res.lines, "CN 4") + line(res.lines, "32")).toBe(d(4_473));
  });

  it("follows the DR 0104CN AGI bands and filing-status columns", () => {
    const credit = (status: FilingStatus, agi: number, ages: number[], id: string) =>
      line(calculateReturn(ret("CO", status, d(agi), ages)).state.lines, id);
    expect(credit("single", 15_000, [3], "32")).toBe(d(3_273));
    expect(credit("single", 15_001, [3], "32")).toBe(d(3_048));
    expect(credit("single", 85_000, [3], "32")).toBe(d(123));
    expect(credit("single", 85_001, [3], "32")).toBe(0);
    expect(credit("single", 15_000, [6], "32")).toBe(d(2_455));
    expect(credit("single", 85_000, [16], "32")).toBe(d(92));
    expect(credit("mfj", 26_000, [3], "32")).toBe(d(3_273));
    expect(credit("mfj", 96_000, [3], "32")).toBe(d(123));
    expect(credit("single", 26_000, [3], "CN 4")).toBe(d(1_200));
    expect(credit("single", 26_001, [3], "CN 4")).toBe(d(600));
    expect(credit("single", 77_000, [3], "CN 4")).toBe(d(200));
    expect(credit("single", 77_001, [3], "CN 4")).toBe(0);
    expect(credit("mfj", 36_000, [3], "CN 4")).toBe(d(1_200));
    expect(credit("mfj", 87_000, [3], "CN 4")).toBe(d(200));
    expect(credit("mfj", 87_001, [3], "CN 4")).toBe(0);
  });

  it("regular credit needs a child under 6; part-year at 100% equals full-year; credits scale with the apportionment", () => {
    runProperty({
      name: "CO child credits by age and residency",
      runs: 40,
      baseSeed: 0x5a_0002,
      generate: (rng) => ({
        status: rng.pick(["single", "hoh", "mfj", "mfs"] as const),
        wages: rng.cents(8_000, 70_000, false),
        ages: Array.from({ length: rng.int(1, 3) }, () => rng.int(0, 16)),
        ratioBp: rng.int(1_000, 9_999),
      }),
      check: ({ status, wages, ages, ratioBp }) => {
        const base = ret("CO", status, wages, ages);
        const resident = calculateReturn(base).state;
        if (ages.every((age) => age >= 6)) expect(line(resident.lines, "CN 4")).toBe(0);
        const full = calculateReturn(partYear(base, "CO", 1)).stateReturns![0]!;
        expect(full.refundableCreditsCents ?? 0).toBe(
          line(resident.lines, "31") + line(resident.lines, "32") + line(resident.lines, "CN 4"),
        );
        const part = calculateReturn(partYear(base, "CO", ratioBp / 10_000)).stateReturns![0]!;
        expect(part.refundableCreditsCents ?? 0).toBeLessThanOrEqual(full.refundableCreditsCents ?? 0);
      },
    });
  });
});

describe("CA Form 540 lines 13/14/16/17 reconciliation", () => {
  it("property: line 13 minus line 14 plus line 16 equals line 17 CA AGI", () => {
    runProperty({
      name: "CA 540 subtractions and additions reconcile to CA AGI",
      runs: 24,
      baseSeed: 0xca54_0014,
      generate: (rng) => ({
        wagesCents: rng.cents(20_000, 90_000, false),
        benefitsCents: rng.cents(0, 40_000, false),
        treasuryCents: rng.pick([0, rng.cents(0, 5_000, false)]),
        hsaCents: rng.pick([0, d(1_000), d(2_000)]),
      }),
      check: (c) => {
        const ints =
          c.treasuryCents > 0
            ? [{ id: "i", payer: "Bank", box1InterestCents: c.treasuryCents, box3UsTreasuryInterestCents: c.treasuryCents }]
            : [];
        const ssa = c.benefitsCents > 0 ? [{ box5NetBenefitsCents: c.benefitsCents, box6FederalTaxWithheldCents: 0 }] : [];
        const hsa = c.hsaCents > 0 ? { hsa: { coverage: "self" as const, directContributionsCents: c.hsaCents, eligibleMonths: 12 } } : {};
        const result = calculateReturn({ ...ret("CA", "single", c.wagesCents, []), ssa1099s: ssa, form1099Ints: ints, ...hsa });
        expect(result.invariants).toEqual([]);
        const lines = result.state.lines;
        expect(line(lines, "13") - line(lines, "14") + line(lines, "16")).toBe(line(lines, "17"));
      },
    });
  });

  it("reports $10,000 of taxable Social Security on line 14 with no Treasury interest", () => {
    const base = { ...ret("CA", "single", 3_047_100, []), ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0 }] };
    const result = calculateReturn(base);
    expect(result.invariants).toEqual([]);
    expect(result.federal.socialSecurityTaxableCents).toBe(d(10_000));
    const lines = result.state.lines;
    expect(line(lines, "14")).toBe(d(10_000));
    expect(line(lines, "13") - line(lines, "14") + line(lines, "16")).toBe(line(lines, "17"));
  });
});

function preObbbaForm2441RateOracle(agiDollars: number): number {
  if (agiDollars <= 15_000) return 35;
  return Math.max(20, 35 - Math.ceil((agiDollars - 15_000) / 2_000));
}

function caCdccTierOracle(agiDollars: number): number {
  if (agiDollars <= 40_000) return 50;
  if (agiDollars <= 70_000) return 43;
  if (agiDollars <= 100_000) return 34;
  return 0;
}

function roundHalfUpDollars(num: number, den: number): number {
  return Math.floor((num * 2 + den) / (den * 2));
}

describe("CA Child and Dependent Care Expenses Credit (FTB Form 3506)", () => {
  it("uses pre-limit tentative federal Form 2441 credit when 2025 federal tax is zero", () => {
    const res = calculateReturn({
      ...ret("CA", "single", d(15_000), [4, 7]),
      caScheduleCaAdditionsCents: d(80_000),
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
    });
    expect(res.invariants).toEqual([]);
    expect(res.federal.totalTaxCents).toBe(0);
    expect(res.federal.form2441?.creditCents).toBe(0);
    expect(res.federal.form2441?.tentativeCreditCents).toBe(d(2_100));
    expect(line(res.state.lines, "40")).toBe(d(1_050));
  });

  it("rescales 2026 OBBBA Form 2441 rates back to 2025 pre-OBBBA rates", () => {
    const midAgi = calculateReturn({
      ...ret("CA", "single", d(30_000), [5]),
      taxYear: 2026,
      caScheduleCaAdditionsCents: d(30_000),
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    });
    expect(midAgi.invariants).toEqual([]);
    expect(midAgi.federal.form2441?.applicableRatePercent).toBe(42);
    expect(midAgi.federal.form2441?.tentativeCreditCents).toBe(d(1_260));
    expect(line(midAgi.state.lines, "40")).toBe(d(405));

    const zeroFedTax2026 = calculateReturn({
      ...ret("CA", "single", d(15_000), [4, 7]),
      taxYear: 2026,
      caScheduleCaAdditionsCents: d(80_000),
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
    });
    expect(zeroFedTax2026.invariants).toEqual([]);
    expect(zeroFedTax2026.federal.totalTaxCents).toBe(0);
    expect(zeroFedTax2026.federal.form2441?.applicableRatePercent).toBe(50);
    expect(zeroFedTax2026.federal.form2441?.tentativeCreditCents).toBe(d(3_000));
    expect(line(zeroFedTax2026.state.lines, "40")).toBe(d(1_050));
  });

  it("zeros out CA CDCC when federal AGI exceeds $100,000 while keeping $100,000 eligible", () => {
    for (const taxYear of [2025, 2026] as const) {
      const atCeiling = calculateReturn({
        ...ret("CA", "single", d(100_000), [5]),
        taxYear,
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
      });
      expect(line(atCeiling.state.lines, "40")).toBe(d(204));

      const overCeiling = calculateReturn({
        ...ret("CA", "single", d(100_001), [5]),
        taxYear,
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
      });
      expect(line(overCeiling.state.lines, "40")).toBe(0);
    }
  });

  it("claims the pre-limit pre-OBBBA CA CDCC in full on Form 540NR line 50", () => {
    for (const taxYear of [2025, 2026] as const) {
      const base: TaxReturnInputDraft = {
        ...ret("CA", "single", d(15_000), [4, 7]),
        taxYear,
        caScheduleCaAdditionsCents: d(80_000),
        dependentCareExpensesCents: d(6_000),
        dependentCareQualifyingPersons: 2,
      };
      const nrRow = calculateReturn(partYear(base, "CA", 0.5)).stateReturns![0]!;
      expect(nrRow.formName).toBe("Form 540NR");
      expect(line(nrRow.lines, "41")).toBe(d(1_050));
    }
  });

  it("property: CA CDCC matches independent FTB 3506 pre-OBBBA oracle identically across 2025 and 2026", () => {
    runProperty({
      name: "CA CDCC pre-limit and 2026 pre-OBBBA conformity",
      runs: 30,
      baseSeed: 0x3506_2026,
      generate: (rng) => ({
        agiDollars: rng.pick([15_000, 25_000, 40_000, 55_000, 70_000, 85_000, 100_000, 105_000]),
        persons: rng.pick([1, 2] as const),
        expensesDollars: rng.pick([1_000, 3_000, 6_000]),
      }),
      check: ({ agiDollars, persons, expensesDollars }) => {
        const ages = persons === 1 ? [5] : [4, 7];
        const base: TaxReturnInputDraft = {
          ...ret("CA", "single", d(agiDollars), ages),
          caScheduleCaAdditionsCents: d(80_000),
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
        };
        const res2025 = calculateReturn({ ...base, taxYear: 2025 });
        const res2026 = calculateReturn({ ...base, taxYear: 2026 });
        expect(res2025.invariants).toEqual([]);
        expect(res2026.invariants).toEqual([]);
        const eligibleDollars = Math.min(expensesDollars, persons * 3_000, agiDollars);
        const fedTentativeDollars = roundHalfUpDollars(eligibleDollars * preObbbaForm2441RateOracle(agiDollars), 100);
        const expectedDollars = roundHalfUpDollars(fedTentativeDollars * caCdccTierOracle(agiDollars), 100);
        expect(line(res2025.state.lines, "40")).toBe(d(expectedDollars));
        expect(line(res2026.state.lines, "40")).toBe(d(expectedDollars));
      },
    });
  });
});
