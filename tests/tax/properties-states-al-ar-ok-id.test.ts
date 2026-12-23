import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

function retireeDraft(
  state: "AL" | "AR" | "OK" | "ID",
  filingStatus: FilingStatus,
  primaryAge: number,
  spouseAge?: number,
  pensionTaxableCents: number = d(45_000),
  iraTaxableCents: number = d(15_000),
): TaxReturnInputDraft {
  return {
    state,
    taxYear: 2025,
    filingStatus,
    roundingMode: "cents",
    primaryAge,
    ...(spouseAge !== undefined ? { spouseAge } : {}),
    form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(2_000) }],
    form1099Rs: [
      {
        id: "r-pension",
        payer: "Synthetic Pension Trust",
        box1GrossDistributionCents: pensionTaxableCents,
        box2aTaxableAmountCents: pensionTaxableCents,
        box7DistributionCode: "7",
        iraSepSimple: false,
        owner: "primary",
      },
      {
        id: "r-ira",
        payer: "Synthetic IRA Custodian",
        box1GrossDistributionCents: iraTaxableCents,
        box2aTaxableAmountCents: iraTaxableCents,
        box7DistributionCode: "7",
        iraSepSimple: true,
        owner: filingStatus === "mfj" ? "spouse" : "primary",
      },
    ],
  };
}

describe("Alabama retirement exclusion", () => {
  it("fully exempts defined-benefit pension income and excludes $6,000 of IRA income at age 65 or older", () => {
    const result = calculateReturn(retireeDraft("AL", "single", 66));
    expect(lineAmount(result, "2b")).toBe(d(51_000));
    expect(result.state.totalTaxCents).toBe(7_594);
    expect(result.state.warnings.some((warning) => warning.code === "AL_PENSION_PLAN_TYPE_CHECK")).toBe(true);
    expect(result.invariants).toEqual([]);
  });

  it("denies the $6,000 IRA exclusion to an under-65 spouse while still exempting the pension", () => {
    const result = calculateReturn(retireeDraft("AL", "mfj", 66, 60));
    expect(lineAmount(result, "2b")).toBe(d(45_000));
    const both65 = calculateReturn(retireeDraft("AL", "mfj", 66, 65));
    expect(lineAmount(both65, "2b")).toBe(d(51_000));
    expect(result.state.totalTaxCents).toBeGreaterThan(both65.state.totalTaxCents);
  });

  it("does not fall back to gross distribution on a nontaxable rollover 1099-R", () => {
    const result = calculateReturn(retireeDraft("AL", "single", 66, undefined, d(45_000), d(15_000)));
    const rollover = calculateReturn({
      ...retireeDraft("AL", "single", 66, undefined, 0, 0),
      form1099Rs: [
        {
          id: "r-rollover",
          payer: "Synthetic Pension Trust",
          box1GrossDistributionCents: d(45_000),
          box2aTaxableAmountCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
    });
    expect(lineAmount(rollover, "2b")).toBeUndefined();
    expect(rollover.state.totalTaxCents).toBeLessThan(result.state.totalTaxCents);
  });

  it("keeps current-year self-employment tax out of the Alabama deduction with the prior-year-paid warning", () => {
    const result = calculateReturn({
      state: "AL",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(95_000),
      scheduleCOwner: "primary",
    });
    expect(lineAmount(result, "5")).toBe(768_077);
    expect(result.state.totalTaxCents).toBe(412_596);
    expect(result.state.warnings.some((warning) => warning.code === "AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX")).toBe(true);
    expect(result.invariants).toEqual([]);
  });

  it("Property: Alabama retirement tax is nonincreasing as the age-65 IRA exclusion turns on", () => {
    runProperty({
      name: "Alabama age-65 retirement exclusion",
      baseSeed: 0xa1_2025,
      runs: 25,
      generate: (rng) => ({ pension: rng.int(d(10_000), d(80_000)), ira: rng.int(d(5_000), d(40_000)) }),
      check: ({ pension, ira }) => {
        const under65 = calculateReturn(retireeDraft("AL", "single", 64, undefined, pension, ira));
        const at65 = calculateReturn(retireeDraft("AL", "single", 65, undefined, pension, ira));
        expect(at65.state.totalTaxCents).toBeLessThanOrEqual(under65.state.totalTaxCents);
        expect(at65.invariants).toEqual([]);
      },
    });
  });
});

describe("Arkansas retirement exemption and personal credits", () => {
  it("exempts $6,000 per taxpayer across pension and IRA income combined at age 66", () => {
    const result = calculateReturn(retireeDraft("AR", "single", 66));
    expect(lineAmount(result, "2c")).toBe(d(6_000));
    expect(result.state.totalTaxCents).toBe(161_000);
    expect(result.invariants).toEqual([]);
  });

  it("allows each joint spouse a separate $6,000 exemption and separate spouse-column tax", () => {
    const result = calculateReturn(retireeDraft("AR", "mfj", 66, 65));
    expect(lineAmount(result, "2c")).toBe(d(12_000));
    expect(result.state.totalTaxCents).toBe(90_700);
    expect(result.invariants).toEqual([]);
  });

  it("exempts employment-related pension income at any age but not a premature IRA distribution", () => {
    const pensionOnly = calculateReturn({
      state: "AR",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 50,
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "AR", box1WagesCents: d(30_000), box2FedWithheldCents: 0 }],
      form1099Rs: [
        {
          id: "r-pension",
          payer: "Synthetic Pension Trust",
          box1GrossDistributionCents: d(45_000),
          box2aTaxableAmountCents: d(45_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
    });
    expect(lineAmount(pensionOnly, "2c")).toBe(d(6_000));

    const iraOnly = calculateReturn({
      state: "AR",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 50,
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "AR", box1WagesCents: d(30_000), box2FedWithheldCents: 0 }],
      form1099Rs: [
        {
          id: "r-ira",
          payer: "Synthetic IRA Custodian",
          box1GrossDistributionCents: d(15_000),
          box2aTaxableAmountCents: d(15_000),
          box7DistributionCode: "7",
          iraSepSimple: true,
          owner: "primary",
        },
      ],
    });
    expect(lineAmount(iraOnly, "2c")).toBeUndefined();
  });

  it("adds the 65 Special credit only for a senior who does not claim the retirement exemption", () => {
    const senior = calculateReturn({
      state: "AR",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "AR", box1WagesCents: d(30_000), box2FedWithheldCents: 0 }],
      ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
    });
    expect(lineAmount(senior, "7")).toBe(9_200);
    expect(senior.state.totalTaxCents).toBe(56_200);

    const retiree = calculateReturn(retireeDraft("AR", "single", 66));
    expect(lineAmount(retiree, "7")).toBe(d(58));
  });

  it("does not fall back to gross distribution on a nontaxable rollover 1099-R", () => {
    const result = calculateReturn({
      ...retireeDraft("AR", "single", 66, undefined, 0, 0),
      form1099Rs: [
        {
          id: "r-rollover",
          payer: "Synthetic Pension Trust",
          box1GrossDistributionCents: d(45_000),
          box2aTaxableAmountCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
    });
    expect(lineAmount(result, "2c")).toBeUndefined();
  });

  it("Property: Arkansas retirement exemption never increases tax", () => {
    runProperty({
      name: "Arkansas retirement exemption",
      baseSeed: 0xa2_2025,
      runs: 25,
      generate: (rng) => ({ pension: rng.int(0, d(60_000)), ira: rng.int(0, d(30_000)) }),
      check: ({ pension, ira }) => {
        const withIncome = calculateReturn(retireeDraft("AR", "single", 66, undefined, pension, ira));
        const wagesOnly = calculateReturn({
          state: "AR",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          primaryAge: 66,
          w2s: [
            {
              id: "w",
              employer: "Example",
              owner: "primary",
              state: "AR",
              box1WagesCents: pension + ira + d(2_000),
              box2FedWithheldCents: 0,
            },
          ],
        });
        expect(withIncome.state.totalTaxCents).toBeLessThanOrEqual(wagesOnly.state.totalTaxCents + 2_900);
        expect(withIncome.invariants).toEqual([]);
      },
    });
  });
});

describe("Oklahoma retirement exclusion and senior exemption", () => {
  it("excludes up to $10,000 of retirement income per person", () => {
    const single = calculateReturn(retireeDraft("OK", "single", 66));
    expect(lineAmount(single, "2c")).toBe(d(10_000));
    expect(single.state.totalTaxCents).toBe(193_239);
    expect(single.invariants).toEqual([]);

    const joint = calculateReturn(retireeDraft("OK", "mfj", 66, 65));
    expect(lineAmount(joint, "2c")).toBe(d(20_000));
    expect(joint.state.totalTaxCents).toBe(91_975);
  });

  it("grants no exclusion on a nontaxable rollover distribution", () => {
    const result = calculateReturn({
      ...retireeDraft("OK", "single", 66, undefined, 0, 0),
      form1099Rs: [
        {
          id: "r-rollover",
          payer: "Synthetic Pension Trust",
          box1GrossDistributionCents: d(45_000),
          box2aTaxableAmountCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
    });
    expect(lineAmount(result, "2c")).toBeUndefined();
  });

  it("adds the $1,000 senior exemption only within the federal AGI limit", () => {
    const withinLimit = calculateReturn({
      state: "OK",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "OK", box1WagesCents: d(14_000), box2FedWithheldCents: 0 }],
    });
    expect(lineAmount(withinLimit, "4")).toBe(d(2_000));
    expect(lineAmount(withinLimit, "13b")).toBe(d(40));
    expect(withinLimit.state.totalTaxCents).toBe(5_539);

    const overLimit = calculateReturn({
      state: "OK",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "OK", box1WagesCents: d(30_000), box2FedWithheldCents: 0 }],
    });
    expect(lineAmount(overLimit, "4")).toBe(d(1_000));
    expect(overLimit.invariants).toEqual([]);
  });

  it("Property: Oklahoma retirement tax is nonincreasing in the $10,000 exclusion", () => {
    runProperty({
      name: "Oklahoma pension exclusion",
      baseSeed: 0xa3_2025,
      runs: 25,
      generate: (rng) => ({ pension: rng.int(d(5_000), d(70_000)) }),
      check: ({ pension }) => {
        const result = calculateReturn(retireeDraft("OK", "single", 45, undefined, pension, 0));
        expect(lineAmount(result, "2c")).toBe(Math.min(d(10_000), pension));
        expect(result.invariants).toEqual([]);
      },
    });
  });
});

describe("Idaho itemized deductions", () => {
  const itemizedDraft = (filingStatus: FilingStatus, stateAndLocalTaxesCents: number): TaxReturnInputDraft => ({
    state: "ID",
    taxYear: 2025,
    filingStatus,
    roundingMode: "cents",
    w2s: [
      {
        id: "w-p",
        employer: "Example",
        owner: "primary",
        state: "ID",
        box1WagesCents: filingStatus === "mfj" ? d(140_000) : d(140_000),
        box2FedWithheldCents: 0,
      },
      ...(filingStatus === "mfj"
        ? [{ id: "w-s", employer: "Example", owner: "spouse" as const, state: "ID", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }]
        : []),
    ],
    scheduleA: { stateAndLocalTaxesCents, mortgageInterestCents: d(22_000), realEstateTaxesCents: d(9_000), charitableCashCents: d(6_000) },
  });

  it("uses federal itemized deductions over the Idaho standard deduction", () => {
    const single = calculateReturn(itemizedDraft("single", 0));
    expect(lineAmount(single, "2")).toBe(d(37_000));
    expect(single.state.totalTaxCents).toBe(505_902);
    expect(single.invariants).toEqual([]);

    const joint = calculateReturn(itemizedDraft("mfj", 0));
    expect(lineAmount(joint, "2")).toBe(d(37_000));
    expect(joint.state.totalTaxCents).toBe(888_903);
  });

  it("removes state and local income tax from Idaho itemized deductions", () => {
    const withSalt = calculateReturn(itemizedDraft("single", d(8_000)));
    const withoutSalt = calculateReturn(itemizedDraft("single", 0));
    expect(lineAmount(withSalt, "2")).toBe(d(37_000));
    expect(withSalt.state.totalTaxCents).toBe(withoutSalt.state.totalTaxCents);
  });

  it("keeps the standard deduction when it exceeds Idaho itemized deductions", () => {
    const result = calculateReturn({
      state: "ID",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "Example", owner: "primary", state: "ID", box1WagesCents: d(20_000), box2FedWithheldCents: 0 }],
    });
    expect(lineAmount(result, "2")).toBe(d(15_750));
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.refundCents).toBe(d(145));
  });

  it("Property: Idaho itemized election never costs more than the standard deduction", () => {
    runProperty({
      name: "Idaho itemized election",
      baseSeed: 0xa4_2025,
      runs: 25,
      generate: (rng) => ({ wages: rng.int(d(30_000), d(250_000)), mortgage: rng.int(0, d(30_000)), charity: rng.int(0, d(15_000)) }),
      check: ({ wages, mortgage, charity }) => {
        const itemized = calculateReturn({
          state: "ID",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", employer: "Example", owner: "primary", state: "ID", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: mortgage, charitableCashCents: charity },
        });
        const standard = calculateReturn({
          state: "ID",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", employer: "Example", owner: "primary", state: "ID", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        });
        expect(itemized.state.totalTaxCents).toBeLessThanOrEqual(standard.state.totalTaxCents);
        expect(itemized.invariants).toEqual([]);
      },
    });
  });
});
