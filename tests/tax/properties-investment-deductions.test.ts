import { expect, it } from "vitest";
import { mapHousehold, mergeExtractedInput } from "../../scripts/eval/taxcalcbench/mapper.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleAFields, SCHEDULE_A_FIELDS, scheduleATriggered } from "../../src/export/federal/f1040sa-fields.js";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { FORM_8960_FIELDS, form8960Triggered, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { triggeredSupportingForms } from "../../src/export/federal/supporting-forms.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { d } from "../../src/tax/core/params-years.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const wages = { id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: d(300000), box2FedWithheldCents: 0 };
const base = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar", w2s: [wages] };
it("limits investment interest to eligible income and reduces NIIT only when itemized", () => {
  runProperty({
    name: "Investment interest above available income cannot change tax",
    runs: 15,
    baseSeed: 9678,
    generate: (rng) => rng.int(2000, 35000),
    check: (expense) => {
      for (const electItemized of [true, false]) {
        const input = TaxReturnInputSchema.parse({
          ...base,
          electItemized,
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(2000) }],
          scheduleA: { investmentInterest: { expensesCents: d(expense) } },
        });
        const result = calculateReturn(input);
        expect(result.federal.scheduleA?.investmentInterestCents).toBe(d(2000));
        expect(result.federal.niitCents).toBe(electItemized ? 0 : d(76));
        expect(result.invariants).toEqual([]);
      }
    },
  });
});

it("moves elected gain out of the preferential rate and reconciles Schedule A and Form 8960", () => {
  const { input: questionnaire } = mapHousehold(
    {
      input: {
        return_data: {
          irs1040: { filing_status: "single" },
          f4952: { currentYearExpenses: 18000, COfromBefore: 2000, qualDivLineElectedInvest: 20000 },
          f6251: { stockOption: 1000 },
          addtl_income: { OtherGamblingIncomeAmtTP: 90 },
        },
      },
    },
    "us",
  );
  const input = mergeExtractedInput(
    questionnaire,
    TaxReturnInputSchema.parse({
      ...base,
      capitalLots: [
        { id: "g", source: "1099-b", broker: "Synthetic", description: "Stock", term: "long", proceedsCents: d(30000), costBasisCents: 0 },
      ],
    }),
  );
  const result = calculateReturn(input);
  expect(result.federal.deductionCents).toBe(d(20000));
  expect(result.federal.preferentialTaxCents).toBe(d(1500));
  expect(result.federal.form6251?.isoBargainElementCents).toBe(d(1000));
  expect(result.federal.niitCents).toBe(d(380));
  expect(mapForm6251Fields(input, result).text[FORM_6251_FIELDS.partThree[13]!]).toBe("10,000");
  expect(mapScheduleAFields(input, result).text[SCHEDULE_A_FIELDS.line9Interest]).toBe("20,000");
  expect(mapForm8960Fields(input, result).text[FORM_8960_FIELDS.line9aInvestmentInterest]).toBe("20,000");
  expect(mapForm8960Fields(input, result).text[FORM_8960_FIELDS.line9dDeductionsSubtotal]).toBe("20,000");
  expect(mapForm8960Fields(input, result).text[FORM_8960_FIELDS.line11Deductions]).toBe("20,000");
  expect(mapSchedule1Fields(input, result).text[SCHEDULE_1_FIELDS.line8bGambling]).toBe("90");
});

it("applies a single qualified-disaster reduction per event to either deduction path", () => {
  const asset = { cost: 5000, beforeFMV: 4000, afterFMV: 2000, insurance: 500, casualtyInstance: "1", propertyUse: "P" };
  const { input } = mapHousehold(
    {
      input: {
        return_data: {
          irs1040: { filing_status: "single" },
          f4684caslist: [{ lossType: "Q", FEMADisasterDecNum: "synthetic" }],
          f4684list: [asset, asset, { ...asset, casualtyInstance: "2" }],
        },
      },
    },
    "us",
  );
  for (const [cash, expected] of [
    [0, 18250],
    [20000, 22500],
  ] as const) {
    const parsed = TaxReturnInputSchema.parse({
      ...input,
      isoBargainElementCents: d(1000),
      w2s: [wages],
      scheduleA: { charitableCashCents: d(cash) },
    });
    const result = calculateReturn(parsed);
    expect(result.federal.deductionCents).toBe(d(expected));
    if (!cash) expect(mapForm6251Fields(parsed, result).text[FORM_6251_FIELDS.line3OtherAdjustments]).toBe("15,750");
    expect(scheduleATriggered(parsed, result)).toBe(true);
    expect(mapScheduleAFields(parsed, result).divergence).toBeUndefined();
  }
});

it("property: personal-residence home-sale short-term gain does not unlock Form 4952 investment interest", () => {
  runProperty({
    name: "4952 excludes non-investment home-sale gain from eligible investment income",
    runs: 8,
    baseSeed: 0x4952_0001,
    generate: (rng) => rng.int(0, 3),
    check: () => {
      const common = { ...base, electItemized: true, scheduleA: { investmentInterest: { expensesCents: d(20000) } } };
      const homeSale = calculateReturn(
        TaxReturnInputSchema.parse({
          ...common,
          homeSale: { salePriceCents: d(120000), adjustedBasisCents: d(100000), ownershipMonths: 6, useMonths: 6, isShortTerm: true },
        }),
      );
      expect(homeSale.federal.scheduleD.homeSaleShortTermGainCents).toBe(d(20000));
      expect(homeSale.federal.scheduleA?.investmentInterestCents).toBe(0);
      expect(homeSale.invariants).toEqual([]);
      const stock = calculateReturn(
        TaxReturnInputSchema.parse({
          ...common,
          capitalLots: [
            {
              id: "st",
              source: "1099-b",
              broker: "Synthetic",
              description: "Stock",
              term: "short",
              proceedsCents: d(20000),
              costBasisCents: 0,
            },
          ],
        }),
      );
      expect(stock.federal.scheduleA?.investmentInterestCents).toBe(d(20000));
      expect(stock.invariants).toEqual([]);
    },
  });
});

it("property: allocable state tax reduces NIIT only when itemized and exports on Form 8960 line 9b", () => {
  runProperty({
    name: "8960 line 9b allocable state tax capped by deductible SALT and gated by itemization",
    runs: 8,
    baseSeed: 0x8960_0009,
    generate: (rng) => rng.int(0, 3),
    check: () => {
      const build = (electItemized: boolean) =>
        TaxReturnInputSchema.parse({
          ...base,
          electItemized,
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(50000) }],
          scheduleA: { stateAndLocalTaxesCents: d(5000), niitAllocableStateTaxCents: d(5000) },
        });
      const itemizedInput = build(true);
      const itemized = calculateReturn(itemizedInput);
      expect(itemized.federal.deductionUsed).toBe("itemized");
      expect(itemized.federal.scheduleA?.niitAllocableStateTaxCents).toBe(d(5000));
      expect(itemized.federal.niitCents).toBe(d(1710));
      const form = mapForm8960Fields(itemizedInput, itemized);
      expect(form.divergence).toBeUndefined();
      expect(form.text[FORM_8960_FIELDS.line9bStateLocalForeignTax]).toBe("5,000");
      expect(form.text[FORM_8960_FIELDS.line9dDeductionsSubtotal]).toBe("5,000");
      expect(form.text[FORM_8960_FIELDS.line11Deductions]).toBe("5,000");
      expect(() => reconcileOfficialPdfFields(itemizedInput, itemized, { supportingForms: { f8960: [form] } })).not.toThrow();
      const standardInput = build(false);
      const standard = calculateReturn(standardInput);
      expect(standard.federal.deductionUsed).toBe("standard");
      expect(standard.federal.niitCents).toBe(d(1900));
      expect(standard.federal.niitCents - itemized.federal.niitCents).toBe(19_000);
      expect(mapForm8960Fields(standardInput, standard).text[FORM_8960_FIELDS.line9bStateLocalForeignTax]).toBeUndefined();
      const capped = calculateReturn(
        TaxReturnInputSchema.parse({
          ...build(true),
          scheduleA: { stateAndLocalTaxesCents: d(5000), niitAllocableStateTaxCents: d(50000) },
        }),
      );
      expect(capped.federal.scheduleA?.niitAllocableStateTaxCents).toBe(d(5000));
      expect(capped.federal.niitCents).toBe(d(1710));
    },
  });
});

it("attaches Form 8960 when MAGI exceeds the NIIT threshold even though deductible investment interest reduces NIIT to zero", () => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    electItemized: true,
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: d(300000), box2FedWithheldCents: 0 }],
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(2000) }],
    scheduleA: { investmentInterest: { expensesCents: d(2000) } },
  });
  const result = calculateReturn(input);
  expect(result.federal.agiCents).toBeGreaterThan(d(200000));
  expect(result.federal.niitCents).toBe(0);
  expect(form8960Triggered(input, result)).toBe(true);
  expect(triggeredSupportingForms(input, result)).toContain("f8960");
  const form = mapForm8960Fields(input, result);
  expect(form.divergence).toBeUndefined();
  expect(form.text[FORM_8960_FIELDS.line9aInvestmentInterest]).toBe("2,000");
  expect(form.text[FORM_8960_FIELDS.line13Magi]).toBe("302,000");
  expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe("0");
  expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f8960: [form] } })).not.toThrow();
  expect(result.invariants).toEqual([]);
});

it("attaches Form 8960 only above the MAGI threshold for wages-only returns at each status threshold", () => {
  for (const [filingStatus, thresholdDollars] of [
    ["single", 200000],
    ["hoh", 200000],
    ["mfj", 250000],
    ["mfs", 125000],
  ] as const) {
    for (const extraDollars of [0, 1]) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus,
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [
          { id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: d(thresholdDollars + extraDollars), box2FedWithheldCents: 0 },
        ],
      });
      const result = calculateReturn(input);
      expect(result.federal.agiCents).toBe(d(thresholdDollars + extraDollars));
      expect(result.federal.niitCents).toBe(0);
      expect(form8960Triggered(input, result)).toBe(extraDollars === 1);
      expect(triggeredSupportingForms(input, result).includes("f8960")).toBe(extraDollars === 1);
      if (extraDollars === 1) {
        const form = mapForm8960Fields(input, result);
        expect(form.divergence).toBeUndefined();
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe("0");
        expect(form.text[FORM_8960_FIELDS.line13Magi]).toBe((thresholdDollars + 1).toLocaleString("en-US"));
      }
    }
  }
});

it("excludes nonpassive section 162 rental losses from NIIT but retains portfolio interest", () => {
  for (const section162RentalBusiness of [false, true]) {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        ...base,
        realEstateProfessional: true,
        passiveActivities: [{ materialParticipation: true, section162RentalBusiness, currentIncomeOrLossCents: -d(3000) }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(1000) }],
      }),
    );
    expect(result.federal.agiCents).toBe(d(298000));
    expect(result.federal.niitCents).toBe(section162RentalBusiness ? d(38) : 0);
  }
});
