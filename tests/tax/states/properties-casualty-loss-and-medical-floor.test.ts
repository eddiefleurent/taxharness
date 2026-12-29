import { describe, expect, it } from "vitest";
import { AZ_140_FIELDS, mapAz140Fields } from "../../../src/export/states/co-az-md-in-field-maps.js";
import { GA_500_FIELDS, mapGa500Fields } from "../../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../../helpers/property-harness.js";

type Draft = TaxReturnInputDraft;
type Kind = "qualified" | "regular" | "theft";

const usd = (dollars: number) => dollars * 100;

const itemizer = (state: StateCode, taxYear: TaxYear, wages: number, extra: Partial<Draft> = {}): Draft => ({
  taxYear,
  filingStatus: "single",
  state,
  roundingMode: "wholeDollar",
  primaryAge: 45,
  w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: usd(wages), box2FedWithheldCents: 0 }],
  scheduleA: { mortgageInterestCents: usd(10_000), charitableCashCents: usd(10_000) },
  ...extra,
});

const loss = (kind: Kind, dollars: number): Partial<Draft> => {
  if (kind === "theft") return { form4684: { sectionBEvents: [{ costOrAdjustedBasisCents: usd(dollars) }] } };
  const eventFloor = kind === "qualified" ? 500 : 100;
  return {
    form4684: {
      sectionAEvents: [
        {
          isQualifiedDisasterLoss: kind === "qualified",
          properties: [{ costOrAdjustedBasisCents: usd(dollars + eventFloor), fmvBeforeCents: usd(900_000) }],
        },
      ],
    },
  };
};

const itemizedDollars = (draft: Draft): number => {
  const { state } = calculateReturn(draft);
  const row = state.lines.find((line) =>
    /itemized deduction|^Georgia (?:standard )?deduction|^Maine .*deduction|^Itemized deductions/i.test(line.label),
  );
  return (row?.amountCents ?? Number.NaN) / 100;
};

const added = (state: StateCode, year: TaxYear, wages: number, kind: Kind, dollars: number): number =>
  itemizedDollars(itemizer(state, year, wages, loss(kind, dollars))) - itemizedDollars(itemizer(state, year, wages));

const FEDERAL_TOTAL_STATES = ["AZ", "DE", "GA", "MD", "MS", "OR", "VA", "DC"] as const;
const OWN_LIST_STATES = ["KS", "KY", "NC"] as const;

describe("casualty and disaster losses on state itemized deductions", () => {
  it.each([
    ["AZ", 1_550, 1_050],
    ["DE", 2_966, 1_835],
    ["GA", 2_918, 1_880],
    ["MD", 2_742, 1_792],
    ["MS", 2_024, 1_144],
    ["OK", 2_709, 2_614],
    ["AL", 2_439, 1_439],
  ] as const)("lowers a 2025 %s return with a qualified disaster loss of 20,000 dollars", (state, before, after) => {
    const draft = (extra: Partial<Draft>) =>
      calculateReturn(
        itemizer(state, 2025, 80_000, {
          scheduleA: { mortgageInterestCents: usd(12_000), charitableCashCents: usd(3_000), realEstateTaxesCents: usd(3_000) },
          ...extra,
        }),
      ).state.totalTaxCents;
    if (state !== "AL") expect(draft({})).toBe(usd(before));
    expect(draft(loss("qualified", 20_000))).toBe(usd(after));
  });

  it("follows the federal Schedule A amount where the state starts from it (property)", () => {
    runProperty({
      name: "state casualty loss equals federal amount",
      runs: 60,
      baseSeed: 0x46_84,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        state: rng.pick(FEDERAL_TOTAL_STATES),
        kind: rng.pick(["qualified", "regular", "theft"] as const),
        wages: rng.int(5, 15) * 10_000,
        dollars: rng.int(1_000, 40_000),
      }),
      check: ({ year, state, kind, wages, dollars }) => {
        const allowed = kind === "regular" ? Math.max(0, dollars - wages / 10) : dollars;
        expect(added(state, year, wages, kind, dollars)).toBe(allowed);
      },
    });
  });

  it("keeps Oklahoma losses under the $17,000 limit (property)", () => {
    runProperty({
      name: "OK Schedule 511-D line 8",
      runs: 25,
      baseSeed: 0x5_11d,
      generate: (rng) => ({ year: rng.pick(TAX_YEARS), dollars: rng.int(500, 30_000) }),
      check: ({ year, dollars }) => {
        expect(added("OK", year, 90_000, "qualified", dollars)).toBe(Math.min(7_000, dollars));
      },
    });
  });

  it("puts Maine losses under the annual limit only when the federal return itemizes", () => {
    expect(added("ME", 2025, 80_000, "qualified", 8_000)).toBe(8_000);
    expect(added("ME", 2025, 80_000, "qualified", 60_000)).toBe(16_300);
    const lossOnly = itemizer("ME", 2025, 80_000, { ...loss("qualified", 50_000), scheduleA: undefined });
    expect(calculateReturn(lossOnly).federal.deductionUsed).toBe("standard");
    expect(itemizedDollars(lossOnly)).toBe(15_000);
  });

  it("applies Alabama's own 10% floor to losses that are not qualified disaster losses (property)", () => {
    const addback = usd(20_000);
    runProperty({
      name: "AL Schedule A line 19",
      runs: 40,
      baseSeed: 0xa1_19,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        kind: rng.pick(["qualified", "regular"] as const),
        wages: rng.int(5, 15) * 10_000,
        dollars: rng.int(1_000, 40_000),
      }),
      check: ({ year, kind, wages, dollars }) => {
        expect(added("AL", year, wages, kind, dollars)).toBe(kind === "qualified" ? dollars : Math.max(0, dollars - wages / 10));
        const muni = {
          form1099Ints: [{ id: "i", payer: "Bond", owner: "primary" as const, box1InterestCents: 0, box8TaxExemptInterestCents: addback }],
        };
        const withMuni = (extra: Partial<Draft>) => itemizedDollars(itemizer("AL", year, wages, { ...muni, ...extra }));
        const alabamaFloor = (wages + 20_000) / 10;
        expect(withMuni(loss(kind, dollars)) - withMuni({})).toBe(kind === "qualified" ? dollars : Math.max(0, dollars - alabamaFloor));
      },
    });
  });

  it.each(OWN_LIST_STATES)("leaves %s alone because its itemized deductions exclude casualty losses", (state) => {
    for (const year of TAX_YEARS) expect(added(state, year, 80_000, "qualified", 20_000)).toBe(0);
  });

  it("itemizes a filer whose only federal deduction is a casualty loss, on the return and the Georgia PDF", () => {
    const draft = (state: StateCode) => itemizer(state, 2025, 80_000, { ...loss("regular", 48_000), scheduleA: undefined });
    for (const state of FEDERAL_TOTAL_STATES) expect(itemizedDollars(draft(state))).toBe(40_000);
    const input = draft("GA");
    const calculated = calculateReturn(input);
    const mapped = mapGa500Fields(input, calculated.state, calculated);
    expect(mapped.text[GA_500_FIELDS.itemizedDeduction]).toBe("40000");
  });

  it("keeps the loss when the other federal deductions were entered as one total", () => {
    const draft = (state: StateCode) =>
      itemizer(state, 2025, 90_000, { ...loss("qualified", 20_000), scheduleA: undefined, itemizedDeductionsCents: usd(30_000) });
    for (const state of ["AZ", "DE", "MD", "MS", "OR"] as const) expect(itemizedDollars(draft(state))).toBe(20_000);
    const arizona = draft("AZ");
    const calculated = calculateReturn(arizona);
    expect(mapAz140Fields(arizona, calculated.state, calculated).text[AZ_140_FIELDS.deduction]).toBe("20000");
    const georgia = draft("GA");
    const georgiaResult = calculateReturn(georgia);
    const form500 = mapGa500Fields(georgia, georgiaResult.state, georgiaResult).text;
    expect(itemizedDollars(georgia)).toBe(12_000);
    expect(form500[GA_500_FIELDS.standardDeduction]).toBe("12000");
    expect(form500[GA_500_FIELDS.itemizedDeduction] || "0").toBe("0");
    expect(calculateReturn(draft("OK")).state.lines.some((line) => line.label === "Oklahoma standard deduction")).toBe(true);
  });
});

describe("medical expense floor on whole-dollar state returns", () => {
  it("matches NC DOR's 2025 Schedule A exercise: $17,500 of medical on $125,300 of AGI leaves $8,102", () => {
    const scheduleA = { mortgageInterestCents: usd(15_000), medicalExpensesCents: usd(17_500) };
    expect(itemizedDollars(itemizer("NC", 2025, 125_300, { scheduleA }))).toBe(15_000 + 8_102);
  });

  it("rounds the floor half up to a dollar in every state that uses it (property)", () => {
    runProperty({
      name: "state medical floor in whole dollars",
      runs: 60,
      baseSeed: 0x75_00,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        state: rng.pick(["AL", "DE", "GA", "KS", "MD", "MS", "NC", "OK"] as const),
        wages: rng.bool() ? rng.int(50_000, 150_000) : 20 + 40 * rng.int(1_250, 3_750),
      }),
      check: ({ year, state, wages }) => {
        const mortgage = { mortgageInterestCents: usd(16_500) };
        const medical = { ...mortgage, medicalExpensesCents: usd(20_000) };
        const tenths = state === "AL" ? wages * 40 : wages * 75;
        const floor = Math.floor((tenths + 500) / 1_000);
        const withScheduleA = (scheduleA: Draft["scheduleA"]) => itemizedDollars(itemizer(state, year, wages, { scheduleA }));
        expect(withScheduleA(medical) - withScheduleA(mortgage)).toBe(20_000 - floor);
      },
    });
  });
});

describe("Maryland Form 505 tax table covers less than $50,000 of taxable income", () => {
  const taxOn = (year: TaxYear, taxable: number): readonly [number, number] => {
    const draft = itemizer("MD", year, taxable + 23_200, {
      scheduleA: { mortgageInterestCents: usd(20_000) },
      partYearStates: [{ state: "MD", residency: "nonresident", stateSourceIncomeCents: usd(taxable + 23_200) }],
    });
    const row = calculateReturn(draft).stateReturns?.[0];
    const amount = (line: string) => (row?.lines.find((entry) => entry.line === line)?.amountCents ?? Number.NaN) / 100;
    return [amount("505NR 1"), amount("505NR 14")];
  };

  it.each(TAX_YEARS)("prints table tax on 49,999 and worksheet tax from 50,000 in %i", (year) => {
    expect(taxOn(year, 49_999)).toEqual([49_999, 2_321]);
    expect(taxOn(year, 50_000)).toEqual([50_000, 2_323]);
    expect(taxOn(year, 59_999)).toEqual([59_999, 2_797]);
    expect(taxOn(year, 75_999)).toEqual([75_999, 3_557]);
  });

  it("matches Worksheet 19A for taxable income from $50,000 (property)", () => {
    runProperty({
      name: "MD Form 505 worksheet 19A",
      runs: 40,
      baseSeed: 0x5_05,
      generate: (rng) => ({ year: rng.pick(TAX_YEARS), taxable: rng.int(50_000, 76_800) }),
      check: ({ year, taxable }) => {
        const tenThousandths = taxable * 475 - 525_000;
        expect(taxOn(year, taxable)).toEqual([taxable, Math.floor((tenThousandths + 5_000) / 10_000)]);
      },
    });
  });
});
