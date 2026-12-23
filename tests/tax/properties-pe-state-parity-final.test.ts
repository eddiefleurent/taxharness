import { describe, expect, it } from "vitest";
import { stateRichPolicyEngineDivergence } from "../../scripts/oracles/divergences.js";
import { mapToPolicyEngineRich } from "../../scripts/oracles/mapper.js";
import { d } from "../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type StateCode = NonNullable<TaxReturnInputDraft["state"]>;

const w2 = (id: string, owner: "primary" | "spouse", dollars: number) => ({
  id,
  owner,
  employer: "Co",
  box1WagesCents: d(dollars),
  box2FedWithheldCents: 0,
});

const oneChild = {
  federalDependentCredits: {
    dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
    primaryTin: "work_ssn" as const,
    specialSituations: false,
  },
};

function stateLine(draft: TaxReturnInputDraft, match: (label: string, line: string) => boolean): number | undefined {
  return calculateReturn(draft).state.lines.find((line) => match(line.label, line.line))?.amountCents;
}

function stateTax(draft: TaxReturnInputDraft): number {
  const state = calculateReturn(draft).state;
  return state.totalTaxCents - (state.refundableCreditsCents ?? 0);
}

describe("Colorado QSS files a single return (C.R.S. 39-22-104(3)(p.5), 39-22-129.5)", () => {
  const coDraft = (filingStatus: FilingStatus, qss: boolean, wages: number): TaxReturnInputDraft => ({
    taxYear: 2025,
    state: "CO",
    filingStatus,
    ...(qss ? { qualifyingSurvivingSpouse: true } : {}),
    ...(qss || filingStatus === "hoh" ? oneChild : {}),
    w2s: [w2("p", "primary", wages)],
  });

  it("QSS deduction addback uses the $12,000 single-return amount, MFJ uses $16,000", () => {
    const addback = (draft: TaxReturnInputDraft) => stateLine(draft, (label) => label === "Federal deduction addback") ?? 0;
    expect(addback(coDraft("mfj", true, 800_000))).toBe(d(31_500 - 12_000));
    expect(addback({ ...coDraft("mfj", false, 400_000), w2s: [w2("p", "primary", 400_000), w2("s", "spouse", 400_000)] })).toBe(
      d(31_500 - 16_000),
    );
  });

  it("QSS family affordability and child tax credits follow the single-return table, matching HOH at equal AGI", () => {
    for (const wages of [20_000, 45_000, 65_000, 80_000]) {
      const fatc = (draft: TaxReturnInputDraft) => stateLine(draft, (label) => label.includes("family affordability")) ?? 0;
      expect(fatc(coDraft("mfj", true, wages))).toBe(fatc(coDraft("hoh", false, wages)));
    }
  });
});

describe("New Jersey MFS property tax deduction (2025 NJ-1040 Worksheet H)", () => {
  const njDraft = (livedApart: boolean | undefined): TaxReturnInputDraft => ({
    taxYear: 2025,
    state: "NJ",
    filingStatus: "mfs",
    ...(livedApart === undefined ? {} : { mfsLivedApartAllYear: livedApart }),
    w2s: [w2("p", "primary", 140_000)],
    scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(22_000), realEstateTaxesCents: d(9_000), charitableCashCents: 0 },
  });
  const deduction = (draft: TaxReturnInputDraft) => stateLine(draft, (label) => label === "Property tax deduction") ?? 0;

  it("spouses sharing a main home deduct one-half of the property taxes, capped at $7,500", () => {
    expect(deduction(njDraft(undefined))).toBe(d(4_500));
    expect(deduction(njDraft(false))).toBe(d(4_500));
  });

  it("spouses with separate main homes deduct their own taxes up to $15,000", () => {
    expect(deduction(njDraft(true))).toBe(d(9_000));
  });
});

const retireeDraft = (state: StateCode): TaxReturnInputDraft => ({
  taxYear: 2025,
  state,
  filingStatus: "mfj",
  primaryAge: 67,
  spouseAge: 67,
  form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(2_000), owner: "primary" }],
  form1099Rs: [
    {
      id: "pension",
      payer: "Plan",
      box1GrossDistributionCents: d(45_000),
      box2aTaxableAmountCents: d(45_000),
      box7DistributionCode: "7",
      iraSepSimple: false,
      owner: "primary",
    },
    {
      id: "ira",
      payer: "IRA",
      box1GrossDistributionCents: d(15_000),
      box2aTaxableAmountCents: d(15_000),
      box7DistributionCode: "7",
      iraSepSimple: true,
      owner: "spouse",
    },
  ],
});

describe("Owner attribution on combined spouse returns", () => {
  it("KY: a spouse whose pension is fully excluded has no income for a second $3,270 standard deduction", () => {
    const kyAgi = 2_000 + (45_000 - 31_110) + (15_000 - 15_000);
    expect(calculateReturn(retireeDraft("KY")).state.taxableIncomeCents).toBe(d(kyAgi - 3_270));
  });

  it("AR: status 4 attributes owned interest and retirement income to the owner (AR1000F columns A/B)", () => {
    const primaryTaxable = 2_000 + 45_000 - 6_000 - 2_470;
    const spouseTaxable = 15_000 - 6_000 - 2_470;
    expect(primaryTaxable).toBe(38_530);
    expect(spouseTaxable).toBe(6_530);
    expect(stateLine(retireeDraft("AR"), (label) => label === "Arkansas income tax before credit")).toBe(d(1_083 + 19));
  });

  it("VA: owned interest stays with its owner on the Spouse Tax Adjustment Worksheet", () => {
    const adjustment = stateLine(retireeDraft("VA"), (label) => label === "Spouse tax adjustment") ?? 0;
    expect(adjustment).toBeGreaterThanOrEqual(d(722.3 - (25.4 + 658.5)) - 100);
    expect(adjustment).toBeLessThanOrEqual(d(722.3 - (25.4 + 658.5)) + 100);
  });
});

describe("Arkansas 2025 Regular Income Tax Table (AR1000F instructions pages 24-30)", () => {
  const published: readonly (readonly [number, number])[] = [
    [5_650, 1],
    [21_050, 428],
    [26_050, 598],
    [36_450, 1_002],
    [74_850, 2_499],
    [81_050, 2_741],
    [82_350, 2_792],
    [92_530, 3_190],
    [94_750, 3_296],
    [97_950, 3_731],
    [99_950, 3_809],
  ];

  it("taxes net taxable income at the published table amount", () => {
    for (const [taxable, tax] of published) {
      const draft: TaxReturnInputDraft = { taxYear: 2025, state: "AR", filingStatus: "single", w2s: [w2("p", "primary", taxable + 2_470)] };
      expect(stateLine(draft, (label) => label === "Arkansas income tax before credit")).toBe(d(tax));
    }
  });

  it("status 4 prorates itemized deductions by AGI rounded to the nearest whole percent (AR3 lines 31-35)", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "AR",
      filingStatus: "mfj",
      w2s: [w2("p", "primary", 140_000), w2("s", "spouse", 80_000)],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: d(22_000),
        realEstateTaxesCents: d(9_000),
        charitableCashCents: d(6_000),
      },
    };
    const primaryTax = d(3_809) + d(116_320 - 100_000) * 0.039;
    expect(stateLine(draft, (label) => label === "Arkansas income tax before credit")).toBe(Math.round(primaryTax) + d(2_179));
  });
});

describe("Missouri combined return and Form MO-A", () => {
  it("MO-A Line 6 adds Additional Medicare Tax (Form 8959) to Medicare tax for itemizers", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfs",
      w2s: [w2("p", "primary", 140_000)],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: d(22_000),
        realEstateTaxesCents: d(9_000),
        charitableCashCents: d(6_000),
      },
    };
    const fica = 140_000 * 0.0765 + (140_000 - 125_000) * 0.009;
    expect(stateLine(draft, (label) => label.startsWith("Missouri itemized deductions"))).toBe(d(37_000 + fica));
  });

  it("MFJ spouse shares of Missouri taxable income include each spouse's taxable Social Security", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "MO",
      filingStatus: "mfj",
      primaryAge: 67,
      spouseAge: 67,
      w2s: [w2("p", "primary", 30_000), w2("s", "spouse", 15_000)],
      ssa1099s: [
        { box5NetBenefitsCents: d(28_000), recipient: "primary" },
        { box5NetBenefitsCents: d(18_000), recipient: "spouse" },
      ],
    };
    expect(Math.abs(stateTax(draft) - 18_749)).toBeLessThanOrEqual(100);
  });
});

describe("PolicyEngine divergence classification guards", () => {
  const ctx = (state: string, filingStatus: string, profile: string, externalDelta: number, externalOracle = 1_000) => ({
    stratum: { state, filingStatus, taxYear: 2025, profile },
    taxharness: externalOracle - externalDelta,
    externalOracle,
    externalDelta,
    tolerance: 1,
  });

  it("classifies only the verified magnitudes", () => {
    expect(stateRichPolicyEngineDivergence(ctx("MS", "single", "investor_ltcg", -88))).toContain("non-qualified dividends");
    expect(stateRichPolicyEngineDivergence(ctx("MS", "single", "investor_ltcg", -50))).toBeUndefined();
    expect(stateRichPolicyEngineDivergence(ctx("VA", "mfj", "itemized", 1.5))).toContain("$259");
    expect(stateRichPolicyEngineDivergence(ctx("VA", "mfj", "itemized", 5))).toBeUndefined();
    expect(stateRichPolicyEngineDivergence(ctx("NY", "single", "standard_w2", -2))).toContain("Tax Table");
    expect(stateRichPolicyEngineDivergence(ctx("NY", "single", "standard_w2", -3))).toBeUndefined();
    expect(stateRichPolicyEngineDivergence(ctx("CO", "qss", "standard_w2", 337.89))).toBeUndefined();
    expect(stateRichPolicyEngineDivergence(ctx("AR", "mfj", "low_income_family", 1.33))).toBeUndefined();
    expect(stateRichPolicyEngineDivergence(ctx("MA", "qss", "itemized", -120))).toContain("Single ($4,400)");
  });

  it("maps zero state income tax paid so PolicyEngine does not impute withholding into SALT add-backs", () => {
    const mapped = mapToPolicyEngineRich(
      { taxYear: 2025, state: "MO", filingStatus: "single", w2s: [w2("p", "primary", 140_000)], scheduleA: { stateAndLocalTaxesCents: 0 } },
      1,
    );
    if ("scopeGap" in mapped) throw new Error(mapped.scopeGap);
    expect(mapped.input.situation.tax_units.filer.state_withheld_income_tax).toEqual({ 2025: 0 });
  });
});
