import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import {
  type FederalDependent,
  FILING_STATUSES,
  type FilingStatus,
  type StateCode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/apportionment.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function makeDeps(count: number, under17 = true): FederalDependent[] {
  return Array.from({ length: count }, () => ({
    qualifyingChildUnder17: under17,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
}

function makeReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  primaryWagesCents: number,
  opts: {
    spouseWagesCents?: number;
    deps?: number;
    under17?: boolean;
    primarySenior?: boolean;
    spouseSenior?: boolean;
    cdccExpensesCents?: number;
    scheduleCNetProfitCents?: number;
  } = {},
): TaxReturnInputDraft {
  const {
    spouseWagesCents = 0,
    deps = 0,
    under17 = true,
    primarySenior = false,
    spouseSenior = false,
    cdccExpensesCents = 0,
    scheduleCNetProfitCents = 0,
  } = opts;
  const w2s = [
    {
      id: "w2-1",
      owner: "primary" as const,
      employer: "Primary Co",
      state,
      box1WagesCents: primaryWagesCents,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: 0,
    },
    ...(filingStatus === "mfj" && spouseWagesCents > 0
      ? [
          {
            id: "w2-2",
            owner: "spouse" as const,
            employer: "Spouse Co",
            state,
            box1WagesCents: spouseWagesCents,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ]
      : []),
  ];
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s,
    scheduleCNetProfitCents,
    ...(deps > 0
      ? {
          federalDependentCredits: {
            primaryTin: "work_ssn",
            ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
            specialSituations: false,
            dependents: makeDeps(deps, under17),
          },
          earnedIncomeCredit: { allRequiredSsnsValidForEmployment: true, qualifyingChildrenCount: deps },
        }
      : { earnedIncomeCredit: { allRequiredSsnsValidForEmployment: true, qualifyingChildrenCount: 0 } }),
    ...(primarySenior || spouseSenior ? { obbbDeductions: { primaryAge65OrOlder: primarySenior, spouseAge65OrOlder: spouseSenior } } : {}),
    ...(cdccExpensesCents > 0 ? { dependentCareExpensesCents: cdccExpensesCents, dependentCareQualifyingPersons: Math.max(1, deps) } : {}),
  };
}

describe("Midwest and South state credits, exemptions, and deductions", () => {
  it("AR: $29 dependent/senior credits, Status 4 spouse split, and 20% CDCC reduce or preserve tax", () => {
    runProperty({
      name: "AR credits and Status 4",
      runs: 80,
      baseSeed: 0xa2_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        w1: rng.int(2_000_000, 9_000_000),
        w2: rng.int(1_500_000, 6_000_000),
        deps: rng.int(1, 3),
        care: rng.int(100_000, 300_000),
      }),
      check: ({ taxYear, w1, w2, deps, care }) => {
        const singleEarner = calculateReturn(makeReturn("AR", taxYear, "mfj", w1 + w2));
        const dualEarner = calculateReturn(makeReturn("AR", taxYear, "mfj", w1, { spouseWagesCents: w2 }));
        expect(dualEarner.state.totalTaxCents).toBeLessThanOrEqual(singleEarner.state.totalTaxCents);

        const withCredits = calculateReturn(
          makeReturn("AR", taxYear, "mfj", w1, { spouseWagesCents: w2, deps, primarySenior: true, cdccExpensesCents: care }),
        );
        expect(withCredits.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(withCredits.state.totalTaxCents).toBeLessThanOrEqual(dualEarner.state.totalTaxCents);
      },
    });
  });

  it("SC: dependent exemption, two-wage credit, age-65 deduction, CDCC, and nonrefundable EITC", () => {
    runProperty({
      name: "SC exemptions and credits",
      runs: 80,
      baseSeed: 0x5c_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        w1: rng.int(2_000_000, 8_000_000),
        w2: rng.int(1_000_000, 5_000_000),
        deps: rng.int(1, 2),
      }),
      check: ({ taxYear, w1, w2, deps }) => {
        const singleEarner = calculateReturn(makeReturn("SC", taxYear, "mfj", w1 + w2));
        const dualEarner = calculateReturn(makeReturn("SC", taxYear, "mfj", w1, { spouseWagesCents: w2 }));
        expect(dualEarner.state.totalTaxCents).toBeLessThanOrEqual(singleEarner.state.totalTaxCents);

        const withDepsSenior = calculateReturn(
          makeReturn("SC", taxYear, "mfj", w1, { spouseWagesCents: w2, deps, primarySenior: true, cdccExpensesCents: d(3_000) }),
        );
        expect(withDepsSenior.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(withDepsSenior.state.taxableIncomeCents).toBeLessThanOrEqual(dualEarner.state.taxableIncomeCents);
        expect(withDepsSenior.state.totalTaxCents).toBeLessThanOrEqual(dualEarner.state.totalTaxCents);

        const lowIncome = calculateReturn(makeReturn("SC", taxYear, "hoh", d(18_000), { deps: 1 }));
        expect(lowIncome.state.totalTaxCents).toBe(0);
      },
    });
  });

  it("WI: $700/$250 exemptions, married couple credit, EITC, and 2024+ 100% CDCC", () => {
    runProperty({
      name: "WI exemptions, married credit, EITC, and CDCC",
      runs: 80,
      baseSeed: 0x57_0003,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), w1: rng.int(2_500_000, 7_000_000), w2: rng.int(1_000_000, 4_000_000) }),
      check: ({ taxYear, w1, w2 }) => {
        const singleEarner = calculateReturn(makeReturn("WI", taxYear, "mfj", w1 + w2));
        const dualEarner = calculateReturn(makeReturn("WI", taxYear, "mfj", w1, { spouseWagesCents: w2 }));
        expect(dualEarner.state.totalTaxCents).toBeLessThanOrEqual(singleEarner.state.totalTaxCents);

        const withDepAndSenior = calculateReturn(
          makeReturn("WI", taxYear, "mfj", w1, { spouseWagesCents: w2, deps: 1, primarySenior: true, cdccExpensesCents: d(8_000) }),
        );
        expect(withDepAndSenior.state.taxableIncomeCents).toBeLessThanOrEqual(dualEarner.state.taxableIncomeCents);
        expect(withDepAndSenior.state.totalTaxCents).toBeLessThanOrEqual(dualEarner.state.totalTaxCents);

        const eitc1 = calculateReturn(makeReturn("WI", 2024, "hoh", d(35_000), { deps: 1 }));
        const eitc3 = calculateReturn(makeReturn("WI", 2024, "hoh", d(35_000), { deps: 3 }));
        expect(eitc3.state.totalTaxCents).toBeLessThan(eitc1.state.totalTaxCents);
      },
    });
  });

  it("MN: dependent exemption w/ phaseout, Marriage Credit, CTC/WFC, and CDCC", () => {
    runProperty({
      name: "MN exemptions and refundable credits",
      runs: 80,
      baseSeed: 0x4d_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        w1: rng.int(4_000_000, 12_000_000),
        w2: rng.int(3_500_000, 9_000_000),
      }),
      check: ({ taxYear, w1, w2 }) => {
        const singleEarner = calculateReturn(makeReturn("MN", taxYear, "mfj", w1 + w2));
        const dualEarner = calculateReturn(makeReturn("MN", taxYear, "mfj", w1, { spouseWagesCents: w2 }));
        expect(dualEarner.state.totalTaxCents).toBeLessThanOrEqual(singleEarner.state.totalTaxCents);

        const withDep = calculateReturn(makeReturn("MN", taxYear, "mfj", w1, { spouseWagesCents: w2, deps: 1 }));
        expect(withDep.state.taxableIncomeCents).toBeLessThan(dualEarner.state.taxableIncomeCents);

        const highAgiNoDep = calculateReturn(makeReturn("MN", taxYear, "single", d(400_000)));
        const highAgiWithDep = calculateReturn(makeReturn("MN", taxYear, "single", d(400_000), { deps: 1 }));
        expect(highAgiWithDep.state.taxableIncomeCents).toBe(highAgiNoDep.state.taxableIncomeCents);

        const lowIncomeCtc = calculateReturn(makeReturn("MN", taxYear, "single", d(35_000), { deps: 1 }));
        expect(lowIncomeCtc.state.totalTaxCents).toBe(0);
      },
    });
  });

  it("GA: $3k/$4k dependent exemption, age-65 retirement exclusion, and 30% CDCC", () => {
    runProperty({
      name: "GA exemptions, senior exclusion, and CDCC",
      runs: 80,
      baseSeed: 0x47_0005,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), status: rng.pick(FILING_STATUSES), wages: rng.int(3_000_000, 12_000_000) }),
      check: ({ taxYear, status, wages }) => {
        const base = calculateReturn(makeReturn("GA", taxYear, status, wages));
        const withDepSenior = calculateReturn(
          makeReturn("GA", taxYear, status, wages, { deps: 1, primarySenior: true, cdccExpensesCents: d(3_000) }),
        );
        expect(withDepSenior.state.taxableIncomeCents).toBeLessThan(base.state.taxableIncomeCents);
        expect(withDepSenior.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);
        expect(withDepSenior.state.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("KS: dependent exemption, senior std deduction, 17% EITC, and 25%/50% CDCC", () => {
    runProperty({
      name: "KS exemptions, EITC, and CDCC",
      runs: 80,
      baseSeed: 0x4b_0006,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), status: rng.pick(FILING_STATUSES), wages: rng.int(2_500_000, 10_000_000) }),
      check: ({ taxYear, status, wages }) => {
        const base = calculateReturn(makeReturn("KS", taxYear, status, wages));
        const withBreaks = calculateReturn(
          makeReturn("KS", taxYear, status, wages, { deps: 1, primarySenior: true, cdccExpensesCents: d(3_000) }),
        );
        expect(withBreaks.state.taxableIncomeCents).toBeLessThan(base.state.taxableIncomeCents);
        expect(withBreaks.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);

        const cdcc2023 = calculateReturn(makeReturn("KS", 2023, "single", d(50_000), { deps: 1, cdccExpensesCents: d(3_000) }));
        const cdcc2024 = calculateReturn(makeReturn("KS", 2024, "single", d(50_000), { deps: 1, cdccExpensesCents: d(3_000) }));
        expect(cdcc2024.state.totalTaxCents).toBeLessThan(cdcc2023.state.totalTaxCents);
      },
    });
  });

  it("IN: $1,000 dep exemption, $1,000 (+$500 low-income) senior exemption, and 10% EITC", () => {
    runProperty({
      name: "IN senior exemption and EITC",
      runs: 80,
      baseSeed: 0x49_0007,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), status: rng.pick(FILING_STATUSES), wages: rng.int(1_500_000, 8_000_000) }),
      check: ({ taxYear, status, wages }) => {
        const base = calculateReturn(makeReturn("IN", taxYear, status, wages));
        const withSenior = calculateReturn(makeReturn("IN", taxYear, status, wages, { primarySenior: true }));
        expect(withSenior.state.taxableIncomeCents).toBeLessThan(base.state.taxableIncomeCents);
        expect(withSenior.state.totalTaxCents).toBeLessThanOrEqual(base.state.totalTaxCents);

        const withDep = calculateReturn(makeReturn("IN", taxYear, status, wages, { deps: 1 }));
        expect(base.state.taxableIncomeCents - withDep.state.taxableIncomeCents).toBe(d(2_500));
        expect(withDep.state.warnings.some((w) => w.code === "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED")).toBe(false);
      },
    });
  });

  it("OH: business income deduction, $20 exemption credit, $50 senior credit, joint credit, and CDCC", () => {
    runProperty({
      name: "OH business deduction and credits",
      runs: 80,
      baseSeed: 0x4f_0008,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        w1: rng.int(1_500_000, 6_000_000),
        w2: rng.int(1_000_000, 4_000_000),
        se: rng.int(1_000_000, 15_000_000),
      }),
      check: ({ taxYear, w1, w2, se }) => {
        const singleEarner = calculateReturn(makeReturn("OH", taxYear, "mfj", w1 + w2));
        const dualEarner = calculateReturn(makeReturn("OH", taxYear, "mfj", w1, { spouseWagesCents: w2 }));
        expect(dualEarner.state.totalTaxCents).toBeLessThanOrEqual(singleEarner.state.totalTaxCents);

        const withSe = calculateReturn(makeReturn("OH", taxYear, "single", w1, { scheduleCNetProfitCents: se }));
        const withoutSe = calculateReturn(makeReturn("OH", taxYear, "single", w1));
        expect(withSe.state.taxableIncomeCents).toBeLessThanOrEqual(withoutSe.state.taxableIncomeCents);

        const lowSenior = calculateReturn(
          makeReturn("OH", taxYear, "single", d(25_000), { primarySenior: true, cdccExpensesCents: d(2_000) }),
        );
        expect(lowSenior.state.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("OH: excess business income above $250k BID is taxed only at 3%, never double-taxed in progressive brackets", () => {
    const bizOnly = calculateReturn(makeReturn("OH", 2024, "single", 0, { scheduleCNetProfitCents: d(300_000) }));
    const taxableCents = bizOnly.state.taxableIncomeCents;
    expect(taxableCents).toBeLessThanOrEqual(d(50_000));
    expect(bizOnly.state.totalTaxCents).toBe(Math.round(taxableCents * 0.03));

    const mixed = calculateReturn(makeReturn("OH", 2024, "single", d(100_000), { scheduleCNetProfitCents: d(300_000) }));
    const wageOnly = calculateReturn(makeReturn("OH", 2024, "single", d(100_000)));
    expect(mixed.state.totalTaxCents).toBeLessThanOrEqual(wageOnly.state.totalTaxCents + d(1_500));
    expect(mixed.state.totalTaxCents).toBeGreaterThan(wageOnly.state.totalTaxCents);
  });

  it("MN, WI, KS, IN: excess refundable credits flow into refundCents while keeping totalTaxCents >= 0", () => {
    for (const state of ["MN", "WI", "KS", "IN"] as const) {
      const result = calculateReturn(
        makeReturn(state, 2024, "hoh", d(18_000), { deps: 2, cdccExpensesCents: state === "MN" ? d(3_000) : 0 }),
      );
      expect(result.state.totalTaxCents).toBe(0);
      expect(result.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);
      expect(result.state.refundCents).toBe(result.state.refundableCreditsCents);
      expect(result.state.amountOwedCents).toBe(0);
    }
  });

  it("GA: mixed-age MFJ restricts retirement exclusion to qualifying 65+ spouse and apportions 30% CDCC", () => {
    const youngEarnerSeniorSpouse = calculateReturn(makeReturn("GA", 2024, "mfj", d(100_000), { spouseWagesCents: 0, spouseSenior: true }));
    const youngEarnerNoSenior = calculateReturn(makeReturn("GA", 2024, "mfj", d(100_000)));
    expect(youngEarnerSeniorSpouse.state.taxableIncomeCents).toBe(youngEarnerNoSenior.state.taxableIncomeCents);

    const seniorWithPension = calculateReturn({
      ...makeReturn("GA", 2024, "mfj", d(100_000), { spouseSenior: true }),
      form1099Rs: [
        { id: "r-spouse", payer: "Pension", owner: "spouse", box1GrossDistributionCents: d(30_000), box2aTaxableAmountCents: d(30_000) },
      ],
    });
    expect(seniorWithPension.state.taxableIncomeCents).toBe(youngEarnerNoSenior.state.taxableIncomeCents);

    const mixedWithJointInt = calculateReturn({
      ...makeReturn("GA", 2024, "mfj", d(100_000), { spouseSenior: true }),
      form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: d(5_000), box3UsTreasuryInterestCents: 0 }],
    });
    expect(mixedWithJointInt.state.warnings.some((w) => w.code === "GA_MIXED_AGE_RETIREMENT_EXCLUSION_REVIEW")).toBe(true);

    const partYearNoCdcc = calculateReturn({
      ...makeReturn("GA", 2024, "single", d(60_000), { deps: 1 }),
      partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const partYearWithCdcc = calculateReturn({
      ...makeReturn("GA", 2024, "single", d(60_000), { deps: 1, cdccExpensesCents: d(3_000) }),
      partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    expect(partYearWithCdcc.stateReturns?.[0]?.totalTaxCents).toBeLessThan(partYearNoCdcc.stateReturns?.[0]?.totalTaxCents ?? 0);
  });

  it("KS: restricts CDCC to full-year residents ($0 for nonresidents and part-year residents)", () => {
    for (const residency of ["nonresident", "part_year"] as const) {
      const noCdcc = calculateReturn({
        ...makeReturn("KS", 2024, "single", d(50_000), { deps: 1 }),
        partYearStates: [{ state: "KS", residency, apportionmentRatio: 0.5 }],
      });
      const withCdcc = calculateReturn({
        ...makeReturn("KS", 2024, "single", d(50_000), { deps: 1, cdccExpensesCents: d(3_000) }),
        partYearStates: [{ state: "KS", residency, apportionmentRatio: 0.5 }],
      });
      expect(withCdcc.stateReturns?.[0]?.totalTaxCents).toBe(noCdcc.stateReturns?.[0]?.totalTaxCents);
    }
  });

  it("MN: uses Form 2441 tentative credit when federal tax is $0, warns on non-under-17 dependents, and apportions part-year credits", () => {
    const lowFedTaxNoCdcc = calculateReturn(makeReturn("MN", 2024, "hoh", d(20_000), { deps: 1 }));
    const lowFedTaxWithCdcc = calculateReturn(makeReturn("MN", 2024, "hoh", d(20_000), { deps: 1, cdccExpensesCents: d(3_000) }));
    expect(lowFedTaxWithCdcc.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lowFedTaxWithCdcc.state.refundCents).toBeGreaterThan(lowFedTaxNoCdcc.state.refundCents);

    const withAdultDep = calculateReturn(makeReturn("MN", 2024, "single", d(10_000), { deps: 1, under17: false }));
    const withoutDep = calculateReturn(makeReturn("MN", 2024, "single", d(10_000)));
    expect(withAdultDep.state.refundCents).toBe(withoutDep.state.refundCents);
    expect(withAdultDep.state.warnings.some((w) => w.code === "MN_OLDER_CHILD_WFC_REVIEW")).toBe(true);

    const partYearMn = calculateReturn({
      ...makeReturn("MN", 2024, "hoh", d(20_000), { deps: 1, cdccExpensesCents: d(3_000) }),
      partYearStates: [{ state: "MN", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const mnRow = partYearMn.stateReturns?.[0];
    expect(mnRow?.totalTaxCents).toBe(0);
    expect(mnRow?.refundCents).toBeGreaterThan(0);
    expect(mnRow?.refundCents).toBeLessThan(lowFedTaxWithCdcc.state.refundCents);
  });

  it("WI: uses EITC qualifyingChildrenCount rather than adult dependents for 4%/11%/34% tier", () => {
    const adultDepOnly = calculateReturn({
      ...makeReturn("WI", 2024, "single", d(15_000), { deps: 2, under17: false }),
      earnedIncomeCredit: { allRequiredSsnsValidForEmployment: true, qualifyingChildrenCount: 0 },
    });
    const noDep = calculateReturn(makeReturn("WI", 2024, "single", d(15_000)));
    expect(adultDepOnly.state.refundCents).toBe(noDep.state.refundCents);
  });

  it("SC: applies $46,667 two-wage cap for 2022 and $50,000 cap for 2023+", () => {
    const sc2022At46667 = calculateReturn(makeReturn("SC", 2022, "mfj", d(100_000), { spouseWagesCents: d(46_667) }));
    const sc2022At50000 = calculateReturn(makeReturn("SC", 2022, "mfj", d(100_000), { spouseWagesCents: d(50_000) }));
    const sc2022TaxDiff = sc2022At50000.state.totalTaxCents - sc2022At46667.state.totalTaxCents;
    expect(sc2022TaxDiff).toBeGreaterThanOrEqual(d(216));

    const sc2023At46667 = calculateReturn(makeReturn("SC", 2023, "mfj", d(100_000), { spouseWagesCents: d(46_667) }));
    const sc2023At50000 = calculateReturn(makeReturn("SC", 2023, "mfj", d(100_000), { spouseWagesCents: d(50_000) }));
    const sc2023TaxDiff = sc2023At50000.state.totalTaxCents - sc2023At46667.state.totalTaxCents;
    expect(sc2023TaxDiff).toBe(Math.round(d(3_333) * 0.064) - Math.round(d(3_333) * 0.007));
  });

  it("WI and SC: spouse SE-taxable 1099-MISC earns the same married-filer credit as spouse Schedule C", () => {
    for (const state of ["WI", "SC"] as const) {
      const expectedCreditCents = state === "WI" ? d(480) : d(350);
      const misc = calculateReturn({
        ...makeReturn(state, 2025, "mfj", d(100_000)),
        form1099Miscs: [{ id: "misc-spouse", payer: "Payer", owner: "spouse", box2RoyaltiesCents: 7_000_000, subjectToSeTax: true }],
      });
      const spouseScheduleC = calculateReturn({
        ...makeReturn(state, 2025, "mfj", d(100_000)),
        scheduleCOwner: "spouse",
        scheduleCNetProfitCents: 7_000_000,
      });
      const primaryScheduleC = calculateReturn({
        ...makeReturn(state, 2025, "mfj", d(100_000)),
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: 7_000_000,
      });
      expect(misc.state.totalTaxCents).toBe(spouseScheduleC.state.totalTaxCents);
      expect(primaryScheduleC.state.totalTaxCents - misc.state.totalTaxCents).toBe(expectedCreditCents);
    }
  });

  it("WI and SC: spouse Schedule C loss reduces spouse qualified earnings for the married-filer credit", () => {
    for (const state of ["WI", "SC"] as const) {
      const actual = calculateReturn({
        ...makeReturn(state, 2025, "mfj", d(100_000), { spouseWagesCents: d(15_000) }),
        scheduleCOwner: "spouse",
        scheduleCNetProfitCents: -1_000_000,
      });
      const control = calculateReturn({
        ...makeReturn(state, 2025, "mfj", d(115_000)),
        scheduleCOwner: "spouse",
        scheduleCNetProfitCents: -1_000_000,
      });
      expect(control.state.totalTaxCents - actual.state.totalTaxCents).toBe(state === "WI" ? 15_000 : 3_500);
    }
  });

  it("apportionment: KS excludes part-year EITC and IN IT-40PNR prorates refundable credits, and zero apportioned credit never leaks resident credit", () => {
    runProperty({
      name: "Apportioned refundable credits reconciliation",
      runs: 40,
      baseSeed: 0x4b_494e,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wages: rng.int(1_200_000, 1_800_000),
        deps: 2,
        ratio: rng.pick([0.25, 0.5, 0.75, 1] as const),
      }),
      check: ({ taxYear, wages, deps, ratio }) => {
        const ksResident = calculateReturn(makeReturn("KS", taxYear, "hoh", wages, { deps }));
        const ksApportioned = calculateReturn({
          ...makeReturn("KS", taxYear, "hoh", wages, { deps }),
          partYearStates: [{ state: "KS", residency: "part_year", apportionmentRatio: ratio }],
        });
        expect(ksApportioned.stateReturns).toHaveLength(1);
        const ksRow = ksApportioned.stateReturns?.[0];
        if (!ksRow) throw new Error("Missing ksRow");
        const resRefundable = ksResident.state.refundableCreditsCents ?? 0;
        expect(resRefundable).toBeGreaterThan(0);
        expect(ksRow.refundableCreditsCents ?? 0).toBe(0);
        const ksExpectedBalance =
          ksRow.withholdingCents + ksRow.estimatedPaymentsCents + (ksRow.refundableCreditsCents ?? 0) - ksRow.totalTaxCents;
        expect(ksRow.refundCents - ksRow.amountOwedCents).toBe(ksExpectedBalance);

        const inResident = calculateReturn(makeReturn("IN", taxYear, "hoh", wages, { deps }));
        const inApportioned = calculateReturn({
          ...makeReturn("IN", taxYear, "hoh", wages, { deps }),
          partYearStates: [{ state: "IN", residency: "part_year", apportionmentRatio: ratio }],
        });
        expect(inApportioned.stateReturns).toHaveLength(1);
        const inRow = inApportioned.stateReturns?.[0];
        if (!inRow) throw new Error("Missing inRow");
        expect(inResident.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);
        expect(inRow.refundableCreditsCents ?? 0).toBeGreaterThan(0);
        if (ratio === 1) {
          expect(inRow.refundableCreditsCents).toBe(inResident.state.refundableCreditsCents);
        } else {
          expect(inRow.refundableCreditsCents ?? 0).toBeLessThan(inResident.state.refundableCreditsCents ?? 0);
        }
        const inExpectedBalance =
          inRow.withholdingCents + inRow.estimatedPaymentsCents + (inRow.refundableCreditsCents ?? 0) - inRow.totalTaxCents;
        expect(inRow.refundCents - inRow.amountOwedCents).toBe(inExpectedBalance);

        const mnResident = calculateReturn(makeReturn("MN", 2024, "hoh", wages, { deps, cdccExpensesCents: d(3_000) }));
        expect(mnResident.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);
        const mnNonresident = calculateReturn({
          ...makeReturn("MN", 2024, "hoh", wages, { deps, cdccExpensesCents: d(3_000) }),
          partYearStates: [{ state: "MN", residency: "nonresident", apportionmentRatio: ratio }],
        });
        expect(mnNonresident.stateReturns).toHaveLength(1);
        const mnNrRow = mnNonresident.stateReturns?.[0];
        if (!mnNrRow) throw new Error("Missing mnNrRow");
        expect(mnNrRow.refundableCreditsCents ?? 0).toBe(0);
        expect(mnNrRow.refundableCreditsCents).toBeUndefined();
        const mnExpectedBalance = mnNrRow.withholdingCents + mnNrRow.estimatedPaymentsCents - mnNrRow.totalTaxCents;
        expect(mnNrRow.refundCents - mnNrRow.amountOwedCents).toBe(mnExpectedBalance);
        expect(mnNonresident.state.refundableCreditsCents).toBeUndefined();
        expect(summarizeMultiStateReturns(mnNonresident.stateReturns!).totalPaymentsCents).toBe(
          mnNrRow.withholdingCents + mnNrRow.estimatedPaymentsCents,
        );
      },
    });
  });
});
