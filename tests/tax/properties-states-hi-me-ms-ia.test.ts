import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const retirementForm = (id: string, amountCents: number, iraSepSimple: boolean, owner: "primary" | "spouse" = "primary") => ({
  id,
  payer: "Synthetic Plan",
  box1GrossDistributionCents: amountCents,
  box2aTaxableAmountCents: amountCents,
  box7DistributionCode: "7",
  iraSepSimple,
  owner,
});

const w2 = (id: string, owner: "primary" | "spouse", box1WagesCents: number) => ({
  id,
  owner,
  employer: "Synthetic Corp",
  box1WagesCents,
  box2FedWithheldCents: 0,
});

const lineAmount = (result: TaxCalculationResult, line: string): number | undefined =>
  result.state.lines.find((row) => row.line === line)?.amountCents;

const scheduleA = {
  mortgageInterestCents: 2_200_000,
  realEstateTaxesCents: 900_000,
  charitableCashCents: 600_000,
  stateAndLocalTaxesCents: 0,
};

describe("Hawaii pension subtraction and itemized deductions", () => {
  it("subtracts taxable non-IRA pension income but not IRA distributions", () => {
    const base: TaxReturnInputDraft = {
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
    };
    const pension = calculateReturn({
      ...base,
      form1099Rs: [retirementForm("pension", 4_500_000, false), retirementForm("ira", 1_500_000, true)],
    });
    expect(lineAmount(pension, "13")).toBe(4_500_000);
    expect(pension.state.taxableIncomeCents).toBe(1_031_200);
    expect(pension.state.totalTaxCents).toBe(15_718);
    expect(pension.state.warnings.map((warning) => warning.code)).toContain("HI_PENSION_CONTRIBUTORY_REVIEW");

    const iraOnly = calculateReturn({ ...base, form1099Rs: [retirementForm("ira", 4_500_000, true)] });
    expect(lineAmount(iraOnly, "13")).toBeUndefined();
    expect(iraOnly.state.taxableIncomeCents).toBe(4_031_200);
    expect(iraOnly.state.totalTaxCents).toBe(198_566);
  });

  it("does not subtract a spouse pension on a qualifying surviving spouse return", () => {
    const result = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 65,
      w2s: [w2("w-p", "primary", 10_000_000)],
      form1099Rs: [retirementForm("pension-p", 4_500_000, false), retirementForm("pension-s", 1_500_000, false, "spouse")],
    });
    expect(lineAmount(result, "13")).toBe(4_500_000);
    expect(result.state.taxableIncomeCents).toBe(8_891_200);
  });

  it("allows Hawaii itemized deductions above the standard deduction", () => {
    const result = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 14_000_000)],
      scheduleA,
    });
    expect(lineAmount(result, "SD")).toBe(3_700_000);
    expect(result.state.taxableIncomeCents).toBe(10_185_600);
    expect(result.state.totalTaxCents).toBe(663_226);
  });

  it("reduces itemized deductions by 3% of Hawaii AGI over $166,800", () => {
    const joint = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 14_000_000), w2("w-s", "spouse", 8_000_000)],
      scheduleA,
    });
    expect(lineAmount(joint, "SD")).toBe(3_540_400);
    expect(joint.state.taxableIncomeCents).toBe(18_230_800);
  });

  it("uses the $83,400 phaseout threshold for married filing separately", () => {
    const result = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 14_000_000)],
      scheduleA,
    });
    expect(lineAmount(result, "SD")).toBe(3_530_200);
    expect(result.state.taxableIncomeCents).toBe(10_355_400);
  });

  it("allows state and local income taxes in Hawaii itemized deductions only below the Hawaii AGI gate", () => {
    const withSalt = { ...scheduleA, stateAndLocalTaxesCents: 500_000 };
    const belowGate = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 9_000_000)],
      scheduleA: withSalt,
    });
    const atGate = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 11_000_000)],
      scheduleA: withSalt,
    });
    expect(lineAmount(belowGate, "SD")).toBe(4_200_000);
    expect(lineAmount(atGate, "SD")).toBe(3_700_000);
  });

  it("denies the income tax deduction at federal AGI of $100,000 even when Hawaii AGI is lower (HRS 235-2.4(k))", () => {
    const withSalt = { ...scheduleA, stateAndLocalTaxesCents: 500_000 };
    const base: TaxReturnInputDraft = {
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 9_000_000)],
      scheduleA: withSalt,
    };
    const pension = calculateReturn({ ...base, form1099Rs: [retirementForm("pension", 2_500_000, false)] });
    const socialSecurity = calculateReturn({
      ...base,
      ssa1099s: [{ box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
    });
    const treasury = calculateReturn({
      ...base,
      form1099Ints: [{ id: "tsy", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_000 }],
    });
    for (const result of [pension, socialSecurity, treasury]) {
      expect(result.federal.agiCents).toBeGreaterThanOrEqual(10_000_000);
      expect(lineAmount(result, "20")).toBe(9_000_000);
      expect(lineAmount(result, "SD")).toBe(3_700_000);
    }
  });

  it("allows the income tax deduction below federal AGI of $100,000 even when Hawaii AGI is higher (HRS 235-2.4(k))", () => {
    const withSalt = { ...scheduleA, stateAndLocalTaxesCents: 500_000 };
    const base: TaxReturnInputDraft = {
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 9_000_000)],
      scheduleA: withSalt,
    };
    const outOfStateMuni = calculateReturn({
      ...base,
      form1099Ints: [{ id: "muni", payer: "Broker", box1InterestCents: 0, box8TaxExemptInterestCents: 1_500_000, state: "CA" }],
    });
    const ptetAddback = calculateReturn({
      ...base,
      k1s: [
        {
          id: "k1",
          entityName: "Aloha LP",
          entityType: "P",
          nonpassiveIncomeCents: 0,
          ptetElections: [{ state: "HI", entityPtetPaidCents: 1_500_000, ownerCreditCents: 1_500_000 }],
        },
      ],
    });
    for (const result of [outOfStateMuni, ptetAddback]) {
      expect(result.federal.agiCents).toBe(9_000_000);
      expect(lineAmount(result, "20")).toBe(10_500_000);
      expect(lineAmount(result, "SD")).toBe(4_200_000);
    }
  });

  it("enforces exact Hawaii AGI SALT threshold boundaries across all filing statuses", () => {
    const withSalt = { ...scheduleA, stateAndLocalTaxesCents: 500_000 };
    const cases: readonly (readonly ["single" | "mfs" | "hoh" | "mfj", number, number, number])[] = [
      ["single", 10_000_000, 4_200_000, 3_700_000],
      ["mfs", 10_000_000, 4_150_203, 3_650_200],
      ["hoh", 15_000_000, 4_200_000, 3_700_000],
      ["mfj", 20_000_000, 4_100_403, 3_600_400],
    ];
    for (const [filingStatus, gateCents, expectedBelowCents, expectedAtCents] of cases) {
      const below = calculateReturn({
        state: "HI",
        taxYear: 2025,
        filingStatus,
        roundingMode: "cents",
        w2s: [w2("w-p", "primary", gateCents - 100)],
        scheduleA: withSalt,
      });
      const at = calculateReturn({
        state: "HI",
        taxYear: 2025,
        filingStatus,
        roundingMode: "cents",
        w2s: [w2("w-p", "primary", gateCents)],
        scheduleA: withSalt,
      });
      expect(lineAmount(below, "20")).toBe(gateCents - 100);
      expect(lineAmount(below, "SD")).toBe(expectedBelowCents);
      expect(lineAmount(at, "20")).toBe(gateCents);
      expect(lineAmount(at, "SD")).toBe(expectedAtCents);
    }
  });

  it("applies the capital gain worksheet threshold amount before the 7.25% rate", () => {
    const result = calculateReturn({
      state: "HI",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 2_000_000)],
      capitalLots: [
        {
          id: "lot",
          source: "1099-b",
          broker: "Broker",
          description: "Index ETF",
          term: "long",
          proceedsCents: 9_000_000,
          costBasisCents: 1_000_000,
        },
      ],
    });
    expect(result.state.taxableIncomeCents).toBe(9_445_600);
    expect(result.state.totalTaxCents).toBe(596_726);
  });
});

describe("Maine pension income deduction", () => {
  it("applies the per-recipient caps for each year", () => {
    const expected: readonly (readonly [2022 | 2023 | 2024 | 2025, number])[] = [
      [2022, 2_500_000],
      [2023, 3_000_000],
      [2024, 4_586_400],
      [2025, 4_821_600],
    ];
    for (const [taxYear, pensionCents] of expected) {
      const result = calculateReturn({
        state: "ME",
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        form1099Rs: [retirementForm("pension", 6_000_000, false)],
      });
      expect(lineAmount(result, "1p")).toBe(pensionCents);
    }
  });

  it("deducts pension and IRA income for both spouses on a joint return", () => {
    const result = calculateReturn({
      state: "ME",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 65,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [retirementForm("pension-p", 4_500_000, false), retirementForm("ira-s", 1_500_000, true, "spouse")],
    });
    expect(lineAmount(result, "1p")).toBe(6_000_000);
    expect(lineAmount(result, "1")).toBe(200_000);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("does not deduct a spouse IRA on a qualifying surviving spouse return", () => {
    const result = calculateReturn({
      state: "ME",
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 65,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [retirementForm("pension-p", 4_500_000, false), retirementForm("ira-s", 1_500_000, true, "spouse")],
    });
    expect(lineAmount(result, "1p")).toBe(4_500_000);
    expect(lineAmount(result, "1")).toBe(200_000);
  });

  it("reduces the cap by Social Security benefits received, taxable or not", () => {
    const result = calculateReturn({
      state: "ME",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      form1099Rs: [retirementForm("pension", 6_000_000, false)],
      ssa1099s: [{ box5NetBenefitsCents: 2_800_000, box6FederalTaxWithheldCents: 0, recipient: "primary" }],
    });
    expect(lineAmount(result, "1p")).toBe(2_021_600);
    expect(lineAmount(result, "1")).toBe(3_978_400);
  });

  it("phases out the deduction from 2025 over the federal AGI threshold", () => {
    const partial = calculateReturn({
      state: "ME",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 10_000_000)],
      form1099Rs: [retirementForm("pension", 6_000_000, false)],
    });
    expect(lineAmount(partial, "1p")).toBe(3_134_040);

    const fullyPhasedOut = calculateReturn({
      state: "ME",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 20_000_000)],
      form1099Rs: [retirementForm("pension", 6_000_000, false)],
    });
    expect(lineAmount(fullyPhasedOut, "1p")).toBeUndefined();
    expect(lineAmount(fullyPhasedOut, "1")).toBe(26_000_000);
  });

  it("uses federal total income plus nontaxable Social Security for the sales tax fairness credit", () => {
    const result = calculateReturn({
      state: "ME",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [retirementForm("pension", 4_500_000, false), retirementForm("ira", 1_500_000, true)],
    });
    expect(lineAmount(result, "1p")).toBe(4_821_600);
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.refundableCreditsCents).toBeUndefined();
  });
});

describe("Mississippi retirement exemption and combined returns", () => {
  const retiree: TaxReturnInputDraft = {
    state: "MS",
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
    form1099Rs: [retirementForm("pension", 4_500_000, false), retirementForm("ira", 1_500_000, true)],
  };

  it("exempts all retirement income for a recipient age 60 or older", () => {
    const result = calculateReturn({ ...retiree, primaryAge: 66 });
    expect(lineAmount(result, "Ret")).toBe(6_000_000);
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("exempts qualified non-early retirement income before age 60 and emits review warning", () => {
    const result = calculateReturn({ ...retiree, primaryAge: 50 });
    expect(lineAmount(result, "Ret")).toBe(6_000_000);
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.warnings.map((warning) => warning.code)).toContain("MS_UNDER60_RETIREMENT_REVIEW");
  });

  it("property: exempts under-60 normal code-7 distributions while taxing early code-1 distributions", () => {
    const repro = calculateReturn({
      state: "MS",
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 59,
      form1099Rs: [retirementForm("r-repro", 5_000_000, false)],
    });
    expect(lineAmount(repro, "Ret")).toBe(5_000_000);
    expect(repro.state.totalTaxCents).toBe(0);
    expect(repro.state.warnings.map((warning) => warning.code)).toContain("MS_UNDER60_RETIREMENT_REVIEW");

    runProperty({
      name: "MS under-60 normal vs early retirement distributions",
      runs: 40,
      baseSeed: 0x4d53_0059,
      generate: (rng) => {
        const years: readonly (2025 | 2026)[] = [2025, 2026];
        return { age: rng.int(30, 59), amountDollars: rng.int(20_000, 80_000), taxYear: years[rng.int(0, 1)] ?? 2025 };
      },
      check: ({ age, amountDollars, taxYear }) => {
        const amountCents = amountDollars * 100;
        const normal = calculateReturn({
          state: "MS",
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          primaryAge: age,
          form1099Rs: [retirementForm("r-normal", amountCents, false)],
        });
        expect(lineAmount(normal, "Ret")).toBe(amountCents);
        expect(normal.state.totalTaxCents).toBe(0);
        expect(normal.state.warnings.map((warning) => warning.code)).toContain("MS_UNDER60_RETIREMENT_REVIEW");

        const early = calculateReturn({
          state: "MS",
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          primaryAge: age,
          form1099Rs: [{ ...retirementForm("r-early", amountCents, false), box7DistributionCode: "1" }],
        });
        const expectedTaxable = Math.max(0, amountCents - 230_000 - 600_000);
        const rateBps = taxYear === 2025 ? 440 : 400;
        const expectedTax = Math.round((Math.max(0, expectedTaxable - 1_000_000) * rateBps) / 10_000);
        expect(lineAmount(early, "Ret")).toBeUndefined();
        expect(early.state.totalTaxCents).toBe(expectedTax);
        expect(early.state.warnings.map((warning) => warning.code)).not.toContain("MS_UNDER60_RETIREMENT_REVIEW");
      },
    });
  });

  it("gives each spouse the $10,000 zero bracket on a combined return with self-employment income", () => {
    const result = calculateReturn({
      state: "MS",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      scheduleCNetProfitCents: 9_500_000,
      scheduleCOwner: "primary",
      w2s: [w2("w-s", "spouse", 2_500_000)],
    });
    expect(result.state.taxableIncomeCents).toBe(9_668_846);
    expect(result.state.totalTaxCents).toBe(337_429);
  });

  it("gives each spouse the $10,000 zero bracket on a combined wage return", () => {
    const result = calculateReturn({
      state: "MS",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 6_500_000), w2("w-s", "spouse", 4_500_000)],
    });
    expect(result.state.taxableIncomeCents).toBe(9_340_000);
    expect(result.state.totalTaxCents).toBe(322_960);
  });
});

describe("Iowa retirement income exclusion", () => {
  it("excludes all retirement income from 2023 for a recipient age 55 or older", () => {
    const result = calculateReturn({
      state: "IA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [retirementForm("pension", 4_500_000, false), retirementForm("ira", 1_500_000, true)],
    });
    expect(lineAmount(result, "2r")).toBe(6_000_000);
    expect(result.state.taxableIncomeCents).toBe(0);
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("does not exclude retirement income before age 55", () => {
    const younger = calculateReturn({
      state: "IA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 50,
      form1099Rs: [retirementForm("pension", 6_000_000, false)],
    });
    const eligible = calculateReturn({
      state: "IA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 55,
      form1099Rs: [retirementForm("pension", 6_000_000, false)],
    });
    expect(lineAmount(younger, "2r")).toBeUndefined();
    expect(younger.state.totalTaxCents).toBe(164_150);
    expect(lineAmount(eligible, "2r")).toBe(6_000_000);
    expect(eligible.state.totalTaxCents).toBe(0);
  });

  it("caps the exclusion at $6,000 single and $12,000 joint for 2022", () => {
    const single = calculateReturn({
      state: "IA",
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 66,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [retirementForm("pension", 4_500_000, false), retirementForm("ira", 1_500_000, true)],
    });
    const joint = calculateReturn({
      state: "IA",
      taxYear: 2022,
      filingStatus: "mfj",
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 65,
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 200_000 }],
      form1099Rs: [retirementForm("pension-p", 4_500_000, false), retirementForm("ira-s", 1_500_000, true, "spouse")],
    });
    expect(lineAmount(single, "2r")).toBe(600_000);
    expect(lineAmount(joint, "2r")).toBe(1_200_000);
  });

  it("does not exclude a spouse IRA on a qualifying surviving spouse return", () => {
    const result = calculateReturn({
      state: "IA",
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      primaryAge: 66,
      spouseAge: 65,
      w2s: [w2("w-p", "primary", 10_000_000)],
      form1099Rs: [retirementForm("pension-p", 4_500_000, false), retirementForm("ira-s", 1_500_000, true, "spouse")],
    });
    expect(lineAmount(result, "2r")).toBe(4_500_000);
    expect(result.state.taxableIncomeCents).toBe(6_510_000);
    expect(result.state.totalTaxCents).toBe(241_380);
  });

  it("caps IA TY2022 QSS retirement exclusion at $6,000 and does not double-count MS 1099-NEC earned income", () => {
    const iaQss2022 = calculateReturn({
      state: "IA",
      taxYear: 2022,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      primaryAge: 66,
      form1099Rs: [retirementForm("pension-p", 2_000_000, false)],
    });
    expect(lineAmount(iaQss2022, "2r")).toBe(600_000);

    const msNec = calculateReturn({
      state: "MS",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 8_000_000)],
      form1099Necs: [{ id: "nec-s", owner: "spouse", payer: "Client", box1NonemployeeCompensationCents: 600_000 }],
    });
    const msSchedC = calculateReturn({
      state: "MS",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("w-p", "primary", 8_000_000)],
      scheduleCNetProfitCents: 600_000,
      scheduleCOwner: "spouse",
    });
    expect(msNec.state.totalTaxCents).toBe(msSchedC.state.totalTaxCents);
  });
});
