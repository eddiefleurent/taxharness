import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { d } from "../../src/tax/core/params-years.js";
import type { FederalDependent, FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { OR_PARAMS, orFederalTaxSubtractionCents, orKidsCreditCents, orTaxCents } from "../../src/tax/states/jurisdictions/or.js";
import { runProperty } from "../helpers/property-harness.js";

function wages(
  state: "AR" | "ID" | "OR",
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  amountCents: number,
  dependents: FederalDependent[] = [],
): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    roundingMode: "cents",
    federalDependentCredits: { dependents },
    w2s: [{ id: "w", employer: "Example", owner: "primary", state, box1WagesCents: amountCents, box2FedWithheldCents: 0 }],
  };
}

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

const qualifyingChild = { qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true } as const;

describe("Oregon printed tax tables and Chart S/J", () => {
  it("reproduces official 2025 OR-40 tax table rows in Columns S and J", () => {
    const rows = [
      [0, 0, 0],
      [20, 2, 2],
      [50, 4, 4],
      [100, 7, 7],
      [1_000, 50, 50],
      [4_000, 192, 192],
      [4_400, 212, 211],
      [4_500, 219, 216],
      [5_000, 253, 240],
      [6_000, 320, 287],
      [7_000, 388, 335],
      [8_000, 455, 382],
      [9_000, 523, 435],
      [10_000, 590, 502],
      [11_000, 658, 570],
      [11_100, 665, 577],
      [12_000, 744, 637],
      [14_000, 919, 772],
      [16_000, 1_094, 907],
      [18_000, 1_269, 1_042],
      [19_300, 1_383, 1_130],
      [24_300, 1_820, 1_511],
      [29_300, 2_258, 1_949],
      [34_300, 2_695, 2_386],
    ] as const;
    const single = OR_PARAMS[2025].brackets.single;
    const joint = OR_PARAMS[2025].brackets.mfj;
    for (const [bandStart, taxS, taxJ] of rows) {
      expect(orTaxCents(d(bandStart), single), `S band ${bandStart}`).toBe(d(taxS));
      expect(orTaxCents(d(bandStart) + 99, single), `S band end ${bandStart}`).toBe(d(taxS));
      expect(orTaxCents(d(bandStart), joint), `J band ${bandStart}`).toBe(d(taxJ));
      expect(orTaxCents(d(bandStart) + 99, joint), `J band end ${bandStart}`).toBe(d(taxJ));
    }
    expect(orTaxCents(d(19_525), single)).toBe(d(1_400));
    expect(orTaxCents(d(19_500), single)).toBe(d(1_400));
    expect(orTaxCents(d(19_600), single)).toBe(d(1_409));
  });

  it("reproduces official 2025 Chart S and Chart J bases at and above $50,000", () => {
    const single = OR_PARAMS[2025].brackets.single;
    const joint = OR_PARAMS[2025].brackets.mfj;
    expect(orTaxCents(d(50_000), single)).toBe(d(4_065));
    expect(orTaxCents(d(125_000), single)).toBe(d(10_627));
    expect(orTaxCents(d(200_000), single)).toBe(d(18_052));
    expect(orTaxCents(d(50_000), joint)).toBe(d(3_756));
    expect(orTaxCents(d(75_500), joint)).toBe(d(5_987));
    expect(orTaxCents(d(250_000), joint)).toBe(d(21_256));
    expect(orTaxCents(d(25), single)).toBe(d(2));
    expect(orTaxCents(d(19), single)).toBe(0);
    expect(orTaxCents(d(75), single)).toBe(d(4));
  });

  it("pins 2026 Oregon indexed parameters from the 2026 withholding formulas and estimate charts", () => {
    const params2026 = OR_PARAMS[2026];
    expect(params2026.standardDeductionCents).toEqual({ single: d(2_910), mfj: d(5_820), hoh: d(4_685), mfs: d(2_910) });
    expect(params2026.federalTaxSubtractionCapCents).toBe(d(8_750));
    expect(params2026.exemptionCreditCents).toBe(d(263));
    expect(params2026.brackets.single.map((bracket) => bracket.upToCents)).toEqual([
      d(4_550),
      d(11_400),
      d(125_000),
      Number.POSITIVE_INFINITY,
    ]);
    expect(params2026.brackets.single.map((bracket) => bracket.rateMillionths)).toEqual([47_500, 67_500, 87_500, 99_000]);
    expect(orTaxCents(d(11_400), params2026.brackets.single)).toBe(d(682));
    expect(orTaxCents(d(11_399), params2026.brackets.single)).toBe(d(675));
    expect(orTaxCents(d(125_000), params2026.brackets.single)).toBe(d(10_618));
    expect(orTaxCents(d(50_000), params2026.brackets.single)).toBe(d(4_056));
    expect(orTaxCents(d(22_800), params2026.brackets.mfj)).toBe(d(1_361));
    expect(orTaxCents(d(250_000), params2026.brackets.mfj)).toBe(d(21_237));
    expect(orTaxCents(d(19_525), params2026.brackets.single)).toBe(d(1_391));
    expect(orTaxCents(d(19_599), params2026.brackets.single)).toBe(d(1_391));
    expect(orTaxCents(d(19_600), params2026.brackets.single)).toBe(d(1_400));
  });

  it("phases out the 2026 federal tax subtraction in $5,000 and $10,000 AGI bands", () => {
    expect(orFederalTaxSubtractionCents(d(124_999), 2026, "single")).toBe(d(8_750));
    expect(orFederalTaxSubtractionCents(d(125_000), 2026, "single")).toBe(d(7_000));
    expect(orFederalTaxSubtractionCents(d(129_999), 2026, "single")).toBe(d(7_000));
    expect(orFederalTaxSubtractionCents(d(130_000), 2026, "single")).toBe(d(5_250));
    expect(orFederalTaxSubtractionCents(d(140_000), 2026, "single")).toBe(d(1_750));
    expect(orFederalTaxSubtractionCents(d(145_000), 2026, "single")).toBe(0);
    expect(orFederalTaxSubtractionCents(d(249_999), 2026, "mfj")).toBe(d(8_750));
    expect(orFederalTaxSubtractionCents(d(250_000), 2026, "mfj")).toBe(d(7_000));
    expect(orFederalTaxSubtractionCents(d(290_000), 2026, "mfj")).toBe(0);
    expect(orFederalTaxSubtractionCents(d(100_000), 2026, "mfs")).toBe(d(4_375));
    expect(orFederalTaxSubtractionCents(d(135_000), 2026, "mfs")).toBe(d(1_750));
  });

  it("applies the 2026 Oregon exemption credit cliff and Kids Credit indexed carryover", () => {
    const underSingle = calculateReturn(wages("OR", 2026, "single", d(99_000)));
    expect(lineAmount(underSingle, "25")).toBe(d(263));
    const overSingle = calculateReturn(wages("OR", 2026, "single", d(100_001)));
    expect(lineAmount(overSingle, "25")).toBe(0);
    const math = makeLineMath("cents");
    expect(orKidsCreditCents(d(27_250), 2026, "single", 1, math)).toBe(d(1_050));
    expect(orKidsCreditCents(d(29_750), 2026, "single", 1, math)).toBe(d(525));
    expect(orKidsCreditCents(d(32_250), 2026, "single", 1, math)).toBe(0);
    expect(orKidsCreditCents(d(20_000), 2026, "mfj", 2, math)).toBe(d(2_100));
    expect(orKidsCreditCents(d(20_000), 2026, "mfs", 2, math)).toBe(0);
  });

  it("emits Oregon Kids Credit end-to-end on Form OR-40 from dependent age and birthYear", () => {
    const mixedChildren: FederalDependent[] = [
      { ...qualifyingChild, age: 2 },
      { ...qualifyingChild, eicDetails: { birthYear: 2021 } },
      { ...qualifyingChild, age: 6 },
      { ...qualifyingChild, eicDetails: { birthYear: 2019 } },
    ];
    const eligible2026 = calculateReturn(wages("OR", 2026, "mfj", d(24_000), mixedChildren));
    expect(lineAmount(eligible2026, "35")).toBe(d(2_100));
    expect(eligible2026.state.refundableCreditsCents).toBe(d(2_100));

    const phasedOut2026 = calculateReturn(wages("OR", 2026, "single", d(29_050), [{ ...qualifyingChild, age: 4 }]));
    expect(lineAmount(phasedOut2026, "35")).toBe(94_500);

    const aboveLimit2026 = calculateReturn(wages("OR", 2026, "single", d(35_000), [{ ...qualifyingChild, age: 4 }]));
    expect(lineAmount(aboveLimit2026, "35")).toBe(undefined);

    const mfs2026 = calculateReturn(wages("OR", 2026, "mfs", d(20_000), [{ ...qualifyingChild, age: 3 }]));
    expect(lineAmount(mfs2026, "35")).toBe(undefined);

    const year2022 = calculateReturn(wages("OR", 2022, "single", d(20_000), [{ ...qualifyingChild, age: 3 }]));
    expect(lineAmount(year2022, "35")).toBe(undefined);

    const year2023 = calculateReturn(wages("OR", 2023, "hoh", d(25_000), [{ ...qualifyingChild, eicDetails: { birthYear: 2020 } }]));
    expect(lineAmount(year2023, "35")).toBe(d(1_000));
  });

  it("Property: OR-40-P and OR-40-N pay prorated Kids Credit and EITC as refundable credits instead of clamping at zero tax", () => {
    runProperty({
      name: "Oregon part-year and nonresident refundable credits",
      baseSeed: 0x0e_4040,
      runs: 40,
      generate: (rng) => ({
        residency: rng.pick(["part_year", "nonresident"] as const),
        ratioBp: rng.int(2_000, 9_000),
        wages: rng.int(d(8_000), d(24_000)),
      }),
      check: ({ residency, ratioBp, wages: amount }) => {
        const input = wages("OR", 2026, "mfj", amount, [{ ...qualifyingChild, age: 3 }]);
        const resident = calculateReturn(input);
        const kids = lineAmount(resident, "35") ?? 0;
        expect(kids).toBeGreaterThan(0);
        const result = calculateReturn({ ...input, partYearStates: [{ state: "OR", residency, apportionmentRatio: ratioBp / 10_000 }] });
        const row = result.stateReturns![0]!;
        const refundable = row.refundableCreditsCents ?? 0;
        expect(refundable).toBeGreaterThanOrEqual(Math.floor((kids * Math.floor(ratioBp / 10)) / 1_000) - 1);
        expect(row.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(row.refundCents - row.amountOwedCents).toBe(
          row.withholdingCents + row.estimatedPaymentsCents + refundable - row.totalTaxCents,
        );
        if (row.totalTaxCents === 0) expect(row.refundCents).toBe(refundable);
        expect(row.lines.some((line) => line.line === "KIDS")).toBe(true);
      },
    });
  });

  it("applies the 2026 SB 1507 Oregon EITC rates (14% general, 17% with child under age 3) vs 2025 (9% / 12%)", () => {
    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    const childAge2: FederalDependent = { ...qualifyingChild, age: 2 };
    const childAge5: FederalDependent = { ...qualifyingChild, age: 5 };

    const or2025General = calculateReturn({ ...wages("OR", 2025, "single", d(18_000), [childAge5]), earnedIncomeCredit: eic });
    const or2026General = calculateReturn({ ...wages("OR", 2026, "single", d(18_000), [childAge5]), earnedIncomeCredit: eic });
    expect(or2025General.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(or2026General.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(lineAmount(or2025General, "34")).toBe(Math.round((or2025General.federal.earnedIncomeCreditCents * 9) / 100));
    expect(lineAmount(or2026General, "34")).toBe(Math.round((or2026General.federal.earnedIncomeCreditCents * 14) / 100));

    const or2025Young = calculateReturn({ ...wages("OR", 2025, "single", d(18_000), [childAge2]), earnedIncomeCredit: eic });
    const or2026Young = calculateReturn({ ...wages("OR", 2026, "single", d(18_000), [childAge2]), earnedIncomeCredit: eic });
    expect(lineAmount(or2025Young, "34")).toBe(Math.round((or2025Young.federal.earnedIncomeCreditCents * 12) / 100));
    expect(lineAmount(or2026Young, "34")).toBe(Math.round((or2026Young.federal.earnedIncomeCreditCents * 17) / 100));
    const preRefundTax = Math.max(0, (lineAmount(or2026Young, "20") ?? 0) - (lineAmount(or2026Young, "25") ?? 0));
    const totalRefundable = (lineAmount(or2026Young, "34") ?? 0) + (lineAmount(or2026Young, "35") ?? 0);
    expect(or2026Young.state.refundCents - or2026Young.state.amountOwedCents).toBe(totalRefundable - preRefundTax);
    expect(or2026Young.invariants).toEqual([]);
  });

  it("Property: 2026 Oregon EITC matches 14%/17% SB 1507 schedule and sums with Kids Credit into net refund", () => {
    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    runProperty({
      name: "Oregon 2026 SB 1507 EITC and Kids Credit",
      baseSeed: 0x0e_1507,
      runs: 40,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "hoh"] as const),
        amount: rng.int(d(8_000), d(30_000)),
        childAge: rng.int(0, 8),
      }),
      check: ({ status, amount, childAge }) => {
        const result = calculateReturn({
          ...wages("OR", 2026, status, amount, [{ ...qualifyingChild, age: childAge }]),
          earnedIncomeCredit: eic,
        });
        const fedEitc = result.federal.earnedIncomeCreditCents;
        const expectedRate = childAge < 3 ? 17 : 14;
        const expectedOrEitc = Math.round((fedEitc * expectedRate) / 100);
        const orEitc = lineAmount(result, "34") ?? 0;
        const orKids = lineAmount(result, "35") ?? 0;
        expect(orEitc).toBe(expectedOrEitc);
        if (childAge >= 6) expect(orKids).toBe(0);
        const preRefundTax = Math.max(0, (lineAmount(result, "20") ?? 0) - (lineAmount(result, "25") ?? 0));
        expect(result.state.refundCents - result.state.amountOwedCents).toBe(orEitc + orKids - preRefundTax);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("Property: resident line 20 equals the printed-table tax of taxable income and is nondecreasing", () => {
    runProperty({
      name: "Oregon tax table integration",
      baseSeed: 0x0e_2026,
      runs: 40,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        amount: rng.int(d(5_000), d(400_000)),
      }),
      check: ({ year, status, amount }) => {
        const result = calculateReturn(wages("OR", year, status, amount));
        expect(result.state.taxableIncomeCents).toBeGreaterThanOrEqual(0);
        expect(lineAmount(result, "20")).toBe(orTaxCents(result.state.taxableIncomeCents, OR_PARAMS[year].brackets[status]));
        expect(lineAmount(result, "20")! % 100).toBe(0);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  const oracleOrFederalSubtractionCents = (
    result: ReturnType<typeof calculateReturn>,
    year: TaxYear,
    status: FilingStatus,
    roundingMode: "cents" | "wholeDollar",
  ): number => {
    const caps: Record<TaxYear, number> = { 2022: d(7_250), 2023: d(7_800), 2024: d(8_250), 2025: d(8_500), 2026: d(8_750) };
    const fullCap = status === "mfs" ? Math.floor(caps[year] / 2) : caps[year];
    const split = status === "single" || status === "mfs";
    const threshold = split ? d(125_000) : d(250_000);
    const bandWidth = split ? d(5_000) : d(10_000);
    const agi = result.federal.agiCents;
    let cap = fullCap;
    if (agi >= threshold) {
      const band = Math.floor((agi - threshold) / bandWidth) + 1;
      cap = band >= 5 ? 0 : Math.max(0, fullCap - band * Math.floor(fullCap / 5));
    }
    const f = result.federal;
    const form5329NonPartOne = f.form5329 ? f.form5329.totalAdditionalTaxCents - f.form5329.totalPartOneTaxCents : 0;
    const line22 =
      f.totalTaxCents -
      f.seTaxCents -
      f.niitCents -
      f.additionalMedicareTaxCents -
      f.earlyDistributionPenaltyCents -
      form5329NonPartOne -
      (f.hsa?.additionalTaxesCents ?? 0) -
      f.otherTaxesCents;
    const refundable =
      f.earnedIncomeCreditCents +
      f.additionalChildTaxCreditCents +
      f.educationRefundableCreditCents +
      (f.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0) +
      f.netPremiumTaxCreditCents;
    const base = Math.max(0, line22 - refundable);
    const rounded = roundingMode === "wholeDollar" ? Math.round(base / 100) * 100 : base;
    return Math.min(rounded, cap);
  };

  it("Property: Oregon Line 10 matches Form 1040 Line 22 minus refundable credits across years, statuses, and rounding modes", () => {
    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    runProperty({
      name: "Oregon Line 10 Form 1040 Line 22 minus refundable credits",
      baseSeed: 0x0e_1040,
      runs: 60,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        kind: rng.pick(["form5329", "niit_medicare", "se_eitc", "actc_aotc", "adoption_ptc"] as const),
        wageCents: rng.int(d(22_000), d(65_000)),
        extraCents: rng.int(d(2_000), d(15_000)),
      }),
      check: ({ year, status, roundingMode, kind, wageCents, extraCents }) => {
        const base: TaxReturnInputDraft = {
          ...wages("OR", year, status, wageCents),
          federalDependentCredits:
            kind === "se_eitc" || kind === "actc_aotc"
              ? { dependents: [{ ...qualifyingChild, age: 8 }], primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false }
              : undefined,
          roundingMode,
        };
        let input: TaxReturnInputDraft = base;
        if (kind === "form5329") {
          input = { ...base, form5329: { primaryRothIraExcess: { priorYearExcessCents: extraCents * 4 } } };
        } else if (kind === "niit_medicare") {
          const highWages = status === "mfs" ? d(126_000) : status === "mfj" ? d(252_000) : d(132_000);
          input = {
            ...wages("OR", year, status, highWages),
            roundingMode,
            form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: extraCents }],
          };
        } else if (kind === "se_eitc") {
          input = { ...base, scheduleCNetProfitCents: extraCents, earnedIncomeCredit: status === "mfs" ? undefined : eic };
        } else if (kind === "actc_aotc") {
          input = {
            ...base,
            form8863: status === "mfs" ? undefined : { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
          };
        } else {
          input = {
            ...base,
            adoptionCredit: year >= 2025 && status !== "mfs" ? { children: [{ id: "c1", qualifiedExpensesCents: d(12_000) }] } : undefined,
            form8962:
              status === "mfs"
                ? undefined
                : { familySize: 1, annual: { enrollmentPremiumsCents: d(6_000), slcspCents: d(6_000), aptcCents: 0 } },
          };
        }
        const result = calculateReturn(input);
        const line10 = lineAmount(result, "10");
        expect(line10).toBe(oracleOrFederalSubtractionCents(result, year, status, roundingMode));
        expect(line10!).toBeGreaterThanOrEqual(0);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("excludes Form 5329, NIIT, Additional Medicare, and SE tax and subtracts EITC, ACTC, AOTC, adoption, and Net PTC", () => {
    const eic = {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
    };
    const with5329 = calculateReturn({
      ...wages("OR", 2025, "single", d(50_000)),
      form5329: { primaryRothIraExcess: { priorYearExcessCents: d(57_000) } },
    });
    const without5329 = calculateReturn(wages("OR", 2025, "single", d(50_000)));
    expect(with5329.federal.form5329?.totalPartFourTaxCents).toBe(d(3_000));
    expect(lineAmount(with5329, "10")).toBe(lineAmount(without5329, "10"));
    expect(with5329.state.totalTaxCents).toBe(without5329.state.totalTaxCents);

    for (const year of [2024, 2025] as const) {
      const hohEitc = calculateReturn({
        ...wages("OR", year, "hoh", d(42_000), [{ ...qualifyingChild, age: 8 }]),
        earnedIncomeCredit: eic,
      });
      expect(hohEitc.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(lineAmount(hohEitc, "10")).toBe(oracleOrFederalSubtractionCents(hohEitc, year, "hoh", "cents"));
    }

    const niitAddlMed = calculateReturn({
      ...wages("OR", 2025, "mfs", d(126_000)),
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(6_000) }],
      scheduleA: { charitableCashCents: d(50_000), mortgageInterestCents: d(60_000) },
    });
    expect(niitAddlMed.federal.niitCents).toBeGreaterThan(0);
    expect(niitAddlMed.federal.additionalMedicareTaxCents).toBeGreaterThan(0);
    expect(lineAmount(niitAddlMed, "10")).toBe(oracleOrFederalSubtractionCents(niitAddlMed, 2025, "mfs", "cents"));

    const actcAotc = calculateReturn({
      ...wages("OR", 2025, "hoh", d(38_000)),
      federalDependentCredits: {
        dependents: [
          { ...qualifyingChild, age: 8 },
          { ...qualifyingChild, age: 10 },
        ],
        primaryTin: "work_ssn",
        specialSituations: false,
      },
      form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
    });
    expect(actcAotc.federal.additionalChildTaxCreditCents).toBeGreaterThan(0);
    expect(actcAotc.federal.educationRefundableCreditCents).toBeGreaterThan(0);
    expect(lineAmount(actcAotc, "10")).toBe(0);

    const adoptionAndPtc = calculateReturn({
      ...wages("OR", 2025, "single", d(45_000)),
      adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: d(10_000) }] },
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: d(6_000), slcspCents: d(6_000), aptcCents: 0 } },
    });
    expect(adoptionAndPtc.federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0).toBeGreaterThan(0);
    expect(adoptionAndPtc.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
    expect(lineAmount(adoptionAndPtc, "10")).toBe(oracleOrFederalSubtractionCents(adoptionAndPtc, 2025, "single", "cents"));
    expect(lineAmount(adoptionAndPtc, "10")).toBe(0);
  });
});

describe("Idaho 2026 indexed thresholds", () => {
  it("holds the 5.3% rate above the 2026 zero-tax edge for every filing status", () => {
    const edges = [
      ["single", 16_100, 4_938],
      ["mfs", 16_100, 4_938],
      ["mfj", 32_200, 9_876],
      ["hoh", 24_150, 9_876],
    ] as const;
    for (const [status, federalStandardDeduction, zeroEdge] of edges) {
      const atEdge = calculateReturn(wages("ID", 2026, status, d(federalStandardDeduction + zeroEdge)));
      expect(atEdge.state.taxableIncomeCents).toBe(d(zeroEdge));
      expect(lineAmount(atEdge, "4")).toBe(0);
      const aboveEdge = calculateReturn(wages("ID", 2026, status, d(federalStandardDeduction + zeroEdge + 1_000)));
      expect(lineAmount(aboveEdge, "4")).toBe(d(53));
    }
    const at2025Edge = calculateReturn(wages("ID", 2025, "single", d(15_750 + 4_811)));
    expect(at2025Edge.state.taxableIncomeCents).toBe(d(4_811));
    expect(lineAmount(at2025Edge, "4")).toBe(0);
  });

  it("applies the $155 food tax credit per exemption and ends the child tax credit after 2025", () => {
    const single2026 = calculateReturn(wages("ID", 2026, "single", d(40_000)));
    expect(lineAmount(single2026, "4b")).toBe(d(155));
    const mfjWithChildren = calculateReturn(wages("ID", 2026, "mfj", d(80_000), [qualifyingChild, qualifyingChild]));
    expect(lineAmount(mfjWithChildren, "4b")).toBe(d(620));
    expect(lineAmount(mfjWithChildren, "4a")).toBe(0);
    const mfj2025 = calculateReturn(wages("ID", 2025, "mfj", d(80_000), [qualifyingChild]));
    expect(lineAmount(mfj2025, "4a")).toBe(d(205));
    expect(lineAmount(mfj2025, "4b")).toBe(d(465));
  });

  it("applies $0 senior grocery bonus and OBBB subtractions in 2026 Idaho returns", () => {
    const senior2024 = calculateReturn({ ...wages("ID", 2024, "single", d(40_000)), obbbDeductions: { primaryAge65OrOlder: true } });
    expect(lineAmount(senior2024, "4b")).toBe(d(140));

    const nonSenior2026 = calculateReturn(wages("ID", 2026, "single", d(50_000)));
    const senior2026 = calculateReturn({ ...wages("ID", 2026, "single", d(50_000)), obbbDeductions: { primaryAge65OrOlder: true } });
    expect(lineAmount(senior2026, "4b")).toBe(d(155));
    expect(nonSenior2026.state.taxableIncomeCents - senior2026.state.taxableIncomeCents).toBeGreaterThan(0);
    expect(senior2026.invariants).toEqual([]);
  });

  it("Property: Idaho tax is zero at the status zero edge and rises at 5.3% beyond it", () => {
    runProperty({
      name: "Idaho 2026 zero bracket",
      baseSeed: 0x1d_2026,
      runs: 30,
      generate: (rng) => ({ status: rng.pick(["single", "mfj", "hoh", "mfs"] as const), excess: rng.int(0, 200_000) }),
      check: ({ status, excess }) => {
        const federalStandardDeduction = { single: 16_100, mfs: 16_100, mfj: 32_200, hoh: 24_150 }[status];
        const zeroEdge = status === "mfj" || status === "hoh" ? 9_876 : 4_938;
        const result = calculateReturn(wages("ID", 2026, status, d(federalStandardDeduction + zeroEdge) + excess));
        expect(result.state.taxableIncomeCents).toBe(d(zeroEdge) + excess);
        expect(lineAmount(result, "4")).toBe(Math.floor((excess * 53 + 500) / 1000));
        expect(result.invariants).toEqual([]);
      },
    });
  });
});

describe("Arkansas 2026 confirmed Form AR1000F schedule", () => {
  it("applies the $2,540 standard deduction and confirmed 2026 regular tax table edges", () => {
    const atFirstEdge = calculateReturn(wages("AR", 2026, "single", d(5_799 + 2_540)));
    expect(lineAmount(atFirstEdge, "3")).toBe(d(2_540));
    expect(lineAmount(atFirstEdge, "6")).toBe(0);
    const aboveFirstEdge = calculateReturn(wages("AR", 2026, "single", d(11_499 + 2_540)));
    expect(lineAmount(aboveFirstEdge, "6")).toBe(d(113));
    const atTopOfLowerSchedule = calculateReturn(wages("AR", 2026, "single", d(27_200 + 2_540)));
    expect(lineAmount(atTopOfLowerSchedule, "6")).toBe(d(630));
  });

  it("phases out the additional qualified credit at the confirmed 2026 limits ($27,300-$28,400)", () => {
    const fullCredit = calculateReturn(wages("AR", 2026, "single", d(27_300 + 2_540)));
    expect(lineAmount(fullCredit, "7")).toBe(d(89));
    const lastPartialCredit = calculateReturn(wages("AR", 2026, "single", d(28_400 + 2_540)));
    expect(lineAmount(lastPartialCredit, "7")).toBe(d(34));
    const noCredit = calculateReturn(wages("AR", 2026, "single", d(28_401 + 2_540)));
    expect(lineAmount(noCredit, "7")).toBe(d(29));
  });

  it("matches the confirmed 2026 Arkansas Form AR1000F upper-income transition ($97,501–$100,500) and 3.7% top rate", () => {
    const at97500 = calculateReturn(wages("AR", 2026, "single", d(97_500 + 2_540)));
    expect(lineAmount(at97500, "6")).toBe(322_700);
    const at97551 = calculateReturn(wages("AR", 2026, "single", d(97_551 + 2_540)));
    expect(lineAmount(at97551, "6")).toBe(323_800);
    const at97651 = calculateReturn(wages("AR", 2026, "single", d(97_651 + 2_540)));
    expect(lineAmount(at97651, "6")).toBe(325_100);
    const at100451 = calculateReturn(wages("AR", 2026, "single", d(100_451 + 2_540)));
    expect(lineAmount(at100451, "6")).toBe(363_500);
    const at100500 = calculateReturn(wages("AR", 2026, "single", d(100_500 + 2_540)));
    expect(lineAmount(at100500, "6")).toBe(363_500);
    const at120000 = calculateReturn(wages("AR", 2026, "single", d(120_000 + 2_540)));
    expect(lineAmount(at120000, "6")).toBe(435_650);
  });

  it("Property: 2026 Arkansas upper-income tax is nondecreasing and grows at 3.7% above $100,500", () => {
    runProperty({
      name: "Arkansas 2026 confirmed upper-income schedule",
      baseSeed: 0xae_2026,
      runs: 35,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        taxableCents: rng.int(d(97_501), d(150_000)),
        stepCents: rng.int(100, d(5_000)),
      }),
      check: ({ status, taxableCents, stepCents }) => {
        const stdDed = status === "mfj" ? d(5_080) : d(2_540);
        const lower = calculateReturn(wages("AR", 2026, status, taxableCents + stdDed));
        const higher = calculateReturn(wages("AR", 2026, status, taxableCents + stepCents + stdDed));
        expect(lineAmount(higher, "6")!).toBeGreaterThanOrEqual(lineAmount(lower, "6")!);
        if (taxableCents >= d(100_501)) {
          const expectedDelta = Math.floor((stepCents * 37 + 500) / 1000);
          expect(Math.abs(lineAmount(higher, "6")! - lineAmount(lower, "6")! - expectedDelta)).toBeLessThanOrEqual(1);
        }
        expect(lower.invariants).toEqual([]);
        expect(higher.invariants).toEqual([]);
      },
    });
  });

  it("uses the confirmed 2026 low-income table ($18,000 single ceiling) with no provisional estimate warning", () => {
    const atCeiling = calculateReturn(wages("AR", 2026, "single", d(18_000)));
    expect(atCeiling.state.totalTaxCents).toBe(d(143));
    expect(atCeiling.state.warnings.some((warning) => warning.code === "AR_LOW_INCOME_TABLE_2026_ESTIMATE")).toBe(false);
    const aboveCeiling = calculateReturn(wages("AR", 2026, "single", d(18_001)));
    expect(aboveCeiling.state.totalTaxCents).toBe(d(144));
    expect(aboveCeiling.state.warnings.some((warning) => warning.code === "AR_LOW_INCOME_TABLE_2026_ESTIMATE")).toBe(false);
    const wellAboveCeiling = calculateReturn(wages("AR", 2026, "single", d(20_000)));
    expect(wellAboveCeiling.state.warnings.some((warning) => warning.code === "AR_LOW_INCOME_TABLE_2026_ESTIMATE")).toBe(false);
  });
});
