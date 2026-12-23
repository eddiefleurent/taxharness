import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";
import { coupleReturn, type Extra, run, usd, wageReturn, warningCodes } from "../helpers/obbba-and-credits-reference-helpers.js";

describe("retirement savings contributions credit, IRC 25B", () => {
  type TierRow = readonly [year: TaxYear, status: FilingStatus, fifty: number, twenty: number, ten: number];
  const tiers: TierRow[] = [
    [2025, "single", 23_750, 25_500, 39_500],
    [2025, "hoh", 35_625, 38_250, 59_250],
    [2025, "mfj", 47_500, 51_000, 79_000],
    [2025, "mfs", 23_750, 25_500, 39_500],
    [2026, "single", 24_250, 26_250, 40_250],
    [2026, "hoh", 36_375, 39_375, 60_375],
    [2026, "mfj", 48_500, 52_500, 80_500],
    [2026, "mfs", 24_250, 26_250, 40_250],
  ];

  function saversAt(year: TaxYear, status: FilingStatus, agi: number) {
    const contribution = { contributionsCents: usd(2_000) };
    const input = wageReturn(year, status, agi, {
      saversCredit: { primary: contribution, ...(status === "mfj" ? { spouse: contribution } : {}) },
    });
    return run(input).federal.individualBreaks?.saversCredit;
  }

  it.each(tiers)("%i %s steps 50/20/10/0 percent at the Rev. Proc. AGI ceilings", (year, status, fifty, twenty, ten) => {
    const people = status === "mfj" ? 2 : 1;
    const tentative = (percent: number) => usd((people * 2_000 * percent) / 100);
    const at = (agi: number) => saversAt(year, status, agi);
    expect([at(fifty)?.ratePercent, at(fifty)?.tentativeCreditCents]).toEqual([50, tentative(50)]);
    expect([at(fifty + 1)?.ratePercent, at(fifty + 1)?.tentativeCreditCents]).toEqual([20, tentative(20)]);
    expect([at(twenty)?.ratePercent, at(twenty)?.tentativeCreditCents]).toEqual([20, tentative(20)]);
    expect([at(twenty + 1)?.ratePercent, at(twenty + 1)?.tentativeCreditCents]).toEqual([10, tentative(10)]);
    expect([at(ten)?.ratePercent, at(ten)?.tentativeCreditCents]).toEqual([10, tentative(10)]);
    expect([at(ten + 1)?.ratePercent, at(ten + 1)?.tentativeCreditCents]).toEqual([0, 0]);
  });

  it("caps each person's contribution base at $2,000 and sums spouses on a joint return", () => {
    const credit = (primary: number, spouse: number) =>
      run(
        wageReturn(2025, "mfj", 40_000, {
          saversCredit: { primary: { contributionsCents: usd(primary) }, spouse: { contributionsCents: usd(spouse) } },
        }),
      ).federal.individualBreaks?.saversCredit;
    expect(credit(3_500, 0)).toMatchObject({ contributionBaseCents: usd(2_000), tentativeCreditCents: usd(1_000) });
    expect(credit(1_500, 0)).toMatchObject({ contributionBaseCents: usd(1_500), tentativeCreditCents: usd(750) });
    expect(credit(2_000, 500)).toMatchObject({ contributionBaseCents: usd(2_500), tentativeCreditCents: usd(1_250) });
    expect(credit(5_000, 5_000)).toMatchObject({ contributionBaseCents: usd(4_000), tentativeCreditCents: usd(2_000) });
  });

  it("nets distributions against contributions and drops ineligible contributors", () => {
    const credit = (primary: { contributionsCents: number; distributionsCents?: number; ineligible?: boolean }) =>
      run(wageReturn(2025, "single", 20_000, { saversCredit: { primary } })).federal.individualBreaks?.saversCredit;
    expect(credit({ contributionsCents: usd(1_500), distributionsCents: usd(1_000) })?.contributionBaseCents).toBe(usd(500));
    expect(credit({ contributionsCents: usd(1_000), distributionsCents: usd(3_000) })?.tentativeCreditCents).toBe(0);
    expect(credit({ contributionsCents: usd(2_000), ineligible: true })?.tentativeCreditCents).toBe(0);
  });

  it("is nonrefundable: a single filer at 50% is held to the tax on a $23,750 AGI", () => {
    const federal = run(wageReturn(2025, "single", 23_750, { saversCredit: { primary: { contributionsCents: usd(2_000) } } })).federal;
    expect(federal.incomeTaxCents).toBe(usd(800));
    expect(federal.individualBreaks?.saversCredit).toMatchObject({
      tentativeCreditCents: usd(1_000),
      taxLimitCents: usd(800),
      creditCents: usd(800),
    });
    expect(federal.totalTaxCents).toBe(0);
  });

  it("uses the full credit once tax exceeds it", () => {
    const federal = run(wageReturn(2025, "hoh", 35_625, { saversCredit: { primary: { contributionsCents: usd(2_000) } } })).federal;
    expect(federal.incomeTaxCents).toBe(usd(1_200));
    expect(federal.individualBreaks?.saversCredit?.creditCents).toBe(usd(1_000));
    expect(federal.totalTaxCents).toBe(usd(200));
  });
});
describe("child and dependent care credit, IRC 21", () => {
  type RateRow = readonly [year: TaxYear, status: FilingStatus, agi: number, rate: number];
  const rateRows: RateRow[] = [
    [2025, "single", 15_000, 35],
    [2025, "single", 15_001, 34],
    [2025, "single", 17_000, 34],
    [2025, "single", 17_001, 33],
    [2025, "single", 43_000, 21],
    [2025, "single", 43_001, 20],
    [2025, "mfj", 120_000, 20],
    [2026, "single", 15_000, 50],
    [2026, "single", 15_001, 49],
    [2026, "hoh", 16_000, 49],
    [2026, "single", 45_000, 35],
    [2026, "hoh", 60_000, 35],
    [2026, "single", 75_000, 35],
    [2026, "single", 75_001, 34],
    [2026, "hoh", 90_000, 27],
    [2026, "single", 105_000, 20],
    [2026, "single", 200_000, 20],
    [2026, "mfj", 100_000, 35],
    [2026, "mfj", 150_000, 35],
    [2026, "mfj", 150_001, 34],
    [2026, "mfj", 170_000, 30],
    [2026, "mfj", 210_000, 20],
    [2026, "mfj", 400_000, 20],
  ];

  it.each(rateRows)("%i %s AGI %i uses the %i%% rate", (year, status, agi, rate) => {
    const care = { dependentCareExpensesCents: usd(1_000), dependentCareQualifyingPersons: 1 };
    const input = status === "mfj" ? coupleReturn(year, agi / 2, agi / 2, care) : wageReturn(year, status, agi, care);
    expect(run(input).federal.form2441).toMatchObject({ applicableRatePercent: rate, tentativeCreditCents: rate * 1_000 });
  });

  type CareRow = readonly [
    name: string,
    year: TaxYear,
    persons: 1 | 2,
    expenses: number,
    spouseWages: number,
    rate: number,
    credit: number,
  ];
  const careRows: CareRow[] = [
    ["2025 two persons, $6,000 expense limit", 2025, 2, 8_000, 20_000, 20, 1_200],
    ["2025 one person, $3,000 expense limit", 2025, 1, 5_000, 20_000, 20, 600],
    ["2025 earned-income limit from the lower earner", 2025, 1, 4_000, 2_800, 21, 588],
    ["2025 expenses below every limit", 2025, 2, 2_000, 20_000, 20, 400],
    ["2026 two persons at the OBBBA 35% plateau", 2026, 2, 8_000, 20_000, 35, 2_100],
    ["2026 one person at the OBBBA 35% plateau", 2026, 1, 5_000, 20_000, 35, 1_050],
  ];

  it.each(careRows)("%s", (_name, year, persons, expenses, spouseWages, rate, credit) => {
    const care = { dependentCareExpensesCents: usd(expenses), dependentCareQualifyingPersons: persons };
    const federal = run(coupleReturn(year, 40_000, spouseWages, care)).federal;
    expect(federal.form2441?.applicableRatePercent).toBe(rate);
    expect(federal.childAndDependentCareCreditCents).toBe(usd(credit));
  });

  it("is nonrefundable and capped at the tax owed", () => {
    const care = { dependentCareExpensesCents: usd(3_000), dependentCareQualifyingPersons: 1 as const };
    const federal = run(wageReturn(2026, "hoh", 30_000, care)).federal;
    expect(federal.incomeTaxCents).toBe(usd(585));
    expect(federal.form2441).toMatchObject({ applicableRatePercent: 42, tentativeCreditCents: usd(1_260), creditCents: usd(585) });
    expect(federal.totalTaxCents).toBe(0);
  });

  it("denies married filing separately without the abandoned-spouse exception", () => {
    const care = { dependentCareExpensesCents: usd(3_000), dependentCareQualifyingPersons: 1 as const };
    const denied = run(wageReturn(2025, "mfs", 60_000, care));
    expect(denied.federal.childAndDependentCareCreditCents).toBe(0);
    expect(warningCodes(denied)).toContain("FORM_2441_MFS_INELIGIBLE");
    const allowed = run(wageReturn(2025, "mfs", 60_000, { ...care, dependentCareMfsException: true }));
    expect(allowed.federal.childAndDependentCareCreditCents).toBe(usd(600));
  });

  it("warns when there is no qualifying person", () => {
    const result = run(wageReturn(2025, "single", 50_000, { dependentCareExpensesCents: usd(3_000) }));
    expect(result.federal.childAndDependentCareCreditCents).toBe(0);
    expect(warningCodes(result)).toContain("FORM_2441_NO_QUALIFYING_PERSONS");
  });

  it("excludes up to $5,000 of employer benefits in 2025 and $7,500 in 2026", () => {
    const benefits = (year: TaxYear) =>
      run(
        wageReturn(year, "single", 60_000, {
          employerDependentCareBenefitsCents: usd(7_500),
          dependentCareExpensesCents: usd(8_000),
          dependentCareQualifyingPersons: 1,
        }),
      ).federal.form2441;
    expect(benefits(2025)).toMatchObject({
      excludedEmployerBenefitsCents: usd(5_000),
      taxableEmployerBenefitsCents: usd(2_500),
      eligibleExpensesCents: 0,
    });
    expect(benefits(2026)).toMatchObject({
      excludedEmployerBenefitsCents: usd(7_500),
      taxableEmployerBenefitsCents: 0,
      eligibleExpensesCents: 0,
    });
  });

  it("reduces the dollar limit by excluded benefits before the credit", () => {
    const form = run(
      wageReturn(2026, "single", 60_000, {
        employerDependentCareBenefitsCents: usd(1_000),
        dependentCareExpensesCents: usd(4_000),
        dependentCareQualifyingPersons: 1,
      }),
    ).federal.form2441;
    expect(form).toMatchObject({ reducedDollarLimitCents: usd(2_000), eligibleExpensesCents: usd(2_000), creditCents: usd(700) });
  });
});
describe("child tax credit with care and savers credits, Schedule 8812 (2025)", () => {
  const child = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
  const teen = { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
  const family = (...dependents: Array<typeof child | typeof teen>): Extra => ({
    federalDependentCredits: { dependents, primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false },
  });

  it("splits $4,400 into nonrefundable and additional credit around the tax owed", () => {
    const federal = run(coupleReturn(2025, 40_000, 20_000, family(child, child))).federal;
    expect(federal.incomeTaxCents).toBe(usd(2_943));
    expect(federal.childTaxCreditAndOdcCents).toBe(usd(2_943));
    expect(federal.additionalChildTaxCreditCents).toBe(usd(1_457));
    expect(federal.totalTaxCents).toBe(0);
    expect(federal.refundOrOwedCents).toBe(usd(1_457));
  });

  it("applies the care credit before the child tax credit", () => {
    const federal = run(
      coupleReturn(2025, 40_000, 20_000, {
        ...family(child, child),
        dependentCareExpensesCents: usd(6_000),
        dependentCareQualifyingPersons: 2,
      }),
    ).federal;
    expect(federal.childAndDependentCareCreditCents).toBe(usd(1_200));
    expect(federal.childTaxCreditAndOdcCents).toBe(usd(1_743));
    expect(federal.additionalChildTaxCreditCents).toBe(usd(2_657));
    expect(federal.refundOrOwedCents).toBe(usd(2_657));
  });

  it("applies the savers credit before the child tax credit as well", () => {
    const federal = run(
      coupleReturn(2025, 40_000, 20_000, {
        ...family(child, child),
        dependentCareExpensesCents: usd(6_000),
        dependentCareQualifyingPersons: 2,
        saversCredit: { primary: { contributionsCents: usd(2_000) }, spouse: { contributionsCents: usd(2_000) } },
      }),
    ).federal;
    expect(federal.individualBreaks?.saversCredit).toMatchObject({ ratePercent: 10, creditCents: usd(400) });
    expect(federal.childTaxCreditAndOdcCents).toBe(usd(1_343));
    expect(federal.additionalChildTaxCreditCents).toBe(usd(3_057));
    expect(federal.totalTaxCents).toBe(0);
    expect(federal.refundOrOwedCents).toBe(usd(3_057));
  });

  it("passes the care credit through to the refund dollar for dollar without shrinking the child credit", () => {
    const base = run(coupleReturn(2025, 40_000, 20_000, family(child, child))).federal;
    const stacked = run(
      coupleReturn(2025, 40_000, 20_000, {
        ...family(child, child),
        dependentCareExpensesCents: usd(6_000),
        dependentCareQualifyingPersons: 2,
      }),
    ).federal;
    const ctcTotal = (f: typeof base) => f.childTaxCreditAndOdcCents + f.additionalChildTaxCreditCents;
    expect(ctcTotal(base)).toBe(usd(4_400));
    expect(ctcTotal(stacked)).toBe(usd(4_400));
    expect(stacked.refundOrOwedCents - base.refundOrOwedCents).toBe(usd(1_200));
  });

  type PhaseoutRow = readonly [status: FilingStatus, agi: number, children: number, reduction: number, credit: number];
  const phaseoutRows: PhaseoutRow[] = [
    ["hoh", 200_000, 1, 0, 2_200],
    ["hoh", 200_001, 1, 50, 2_150],
    ["hoh", 201_000, 1, 50, 2_150],
    ["hoh", 201_001, 1, 100, 2_100],
    ["hoh", 243_000, 1, 2_150, 50],
    ["hoh", 243_001, 1, 2_200, 0],
    ["mfj", 400_000, 2, 0, 4_400],
    ["mfj", 400_001, 2, 50, 4_350],
    ["mfj", 440_000, 2, 2_000, 2_400],
    ["single", 200_001, 1, 50, 2_150],
  ];

  it.each(phaseoutRows)("%s AGI %i with %i child(ren) loses %d leaving %d", (status, agi, children, reduction, credit) => {
    const dependents = Array.from({ length: children }, () => child);
    const federal = run(wageReturn(2025, status, agi, family(...dependents))).federal;
    expect(federal.dependentCredits.schedule8812?.lines[11]).toBe(usd(reduction));
    expect(federal.childTaxCreditAndOdcCents + federal.additionalChildTaxCreditCents).toBe(usd(credit));
  });

  it("adds $500 for each other dependent beside the $2,200 child credit", () => {
    const federal = run(wageReturn(2025, "hoh", 100_000, family(child, teen))).federal;
    expect(federal.dependentCredits.dependentClasses).toEqual(["ctc", "odc"]);
    expect(federal.childTaxCreditAndOdcCents).toBe(usd(2_700));
    expect(federal.additionalChildTaxCreditCents).toBe(0);
  });

  it("caps the additional credit at $1,700 per child", () => {
    const federal = run(wageReturn(2025, "hoh", 14_000, family(child))).federal;
    expect(federal.childTaxCreditAndOdcCents).toBe(0);
    expect(federal.additionalChildTaxCreditCents).toBe(usd(1_700));
  });

  it("limits the additional credit to 15% of earnings above $2,500", () => {
    const federal = run(wageReturn(2025, "hoh", 10_000, family(child))).federal;
    expect(federal.additionalChildTaxCreditCents).toBe(usd(1_125));
  });

  it("pays no additional credit below the earnings floor", () => {
    const federal = run(wageReturn(2025, "hoh", 2_500, family(child))).federal;
    expect(federal.additionalChildTaxCreditCents).toBe(0);
  });
});
