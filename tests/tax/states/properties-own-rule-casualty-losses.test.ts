import { describe, expect, it } from "vitest";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../../helpers/property-harness.js";

type Draft = TaxReturnInputDraft;

const usd = (dollars: number) => dollars * 100;
const STATES = ["NY", "CA", "HI", "AR"] as const;
const SCHEDULE_A = { mortgageInterestCents: usd(12_000), charitableCashCents: usd(3_000), realEstateTaxesCents: usd(3_000) };

const filer = (state: StateCode, taxYear: TaxYear, wages: number, extra: Partial<Draft> = {}): Draft => ({
  taxYear,
  filingStatus: "single",
  state,
  roundingMode: "wholeDollar",
  primaryAge: 45,
  w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: usd(wages), box2FedWithheldCents: 0 }],
  scheduleA: SCHEDULE_A,
  ...extra,
});

const damage = (lossDollars: number, event: Record<string, unknown> = {}) => ({
  ...event,
  properties: [{ costOrAdjustedBasisCents: usd(lossDollars), fmvBeforeCents: usd(900_000) }],
});
const events = (...sectionAEvents: ReturnType<typeof damage>[]): Partial<Draft> => ({ form4684: { sectionAEvents } });
const HOUSE_FIRE = { federallyDeclaredDisaster: false };
const HURRICANE = { isQualifiedDisasterLoss: true };

const deduction = (draft: Draft): number => {
  const row = calculateReturn(draft).state.lines.find((line) => /itemized deduction|standard deduction/i.test(line.label));
  return (row?.amountCents ?? Number.NaN) / 100;
};
const added = (state: StateCode, year: TaxYear, wages: number, loss: Partial<Draft>): number =>
  deduction(filer(state, year, wages, loss)) - deduction(filer(state, year, wages));

describe("casualty losses in states that kept the pre-2018 rule", () => {
  it.each([
    ["NY", 3_247, 2_565],
    ["CA", 2_191, 1_358],
    ["HI", 3_516, 2_574],
    ["AR", 1_971, 1_487],
  ] as const)("lowers 2025 %s tax for a house fire the federal return ignores", (state, before, after) => {
    const tax = (extra: Partial<Draft>) => calculateReturn(filer(state, 2025, 80_000, extra)).state.totalTaxCents;
    expect(tax({})).toBe(usd(before));
    expect(tax(events(damage(20_500, HOUSE_FIRE)))).toBe(usd(after));
  });

  it("deducts what is left after $100 per event and 10% of AGI, declared disaster or not (property)", () => {
    runProperty({
      name: "2017 Form 4684 lines 11 to 18",
      runs: 120,
      baseSeed: 0x20_17,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        state: rng.pick(STATES),
        wages: rng.int(6, 9) * 10_000,
        losses: Array.from({ length: rng.int(1, 3) }, () => rng.pick([rng.int(1, 300), rng.int(5_000, 30_000)])),
        kinds: [0, 1, 2].map(() => rng.pick([HOUSE_FIRE, HURRICANE, {}])),
      }),
      check: ({ year, state, wages, losses, kinds }) => {
        const aboveEventFloor = losses.reduce((sum, dollars) => sum + Math.max(0, dollars - 100), 0);
        const loss = events(...losses.map((dollars, index) => damage(dollars, kinds[index])));
        expect(added(state, year, wages, loss)).toBe(Math.max(0, aboveEventFloor - wages / 10));
      },
    });
  });

  it("takes 10% of federal AGI in New York and California but of state AGI in Hawaii and Arkansas", () => {
    const muni = {
      form1099Ints: [
        {
          id: "i",
          payer: "Bond",
          owner: "primary" as const,
          box1InterestCents: 0,
          box8TaxExemptInterestCents: usd(10_000),
          state: "TX" as const,
        },
      ],
    };
    const lossOver = (state: StateCode) =>
      deduction(filer(state, 2025, 80_000, { ...muni, ...events(damage(20_100, HOUSE_FIRE)) })) -
      deduction(filer(state, 2025, 80_000, muni));
    expect([lossOver("NY"), lossOver("CA"), lossOver("HI"), lossOver("AR")]).toEqual([12_000, 12_000, 11_000, 11_000]);
  });

  it.each(STATES)("nets %s losses against insurance gains and leaves out a loss moved to last year", (state) => {
    const gain = {
      federallyDeclaredDisaster: false,
      properties: [{ costOrAdjustedBasisCents: usd(1_000), insuranceOrReimbursementCents: usd(5_000) }],
    };
    expect(added(state, 2025, 80_000, { form4684: { sectionAEvents: [damage(20_100, HOUSE_FIRE), gain] } })).toBe(8_000);
    expect(added(state, 2025, 80_000, events(damage(20_100, { electPriorYear165i: true })))).toBe(0);
  });

  it.each(STATES)("deducts theft in %s: investment theft in full, personal theft over the limits", (state) => {
    const theft = (profitMotivated: boolean) => ({
      form4684: { sectionBEvents: [{ costOrAdjustedBasisCents: usd(22_100), insuranceOrReimbursementCents: usd(2_000), profitMotivated }] },
    });
    expect(added(state, 2025, 80_000, theft(true))).toBe(20_100);
    expect(added(state, 2025, 80_000, theft(false))).toBe(12_000);
  });

  it.each(STATES)("reads the single disaster loss field in %s and restores the smaller event limit", (state) => {
    expect(added(state, 2025, 80_000, { qualifiedDisasterLossCents: usd(20_000) })).toBe(12_400);
    expect(added(state, 2025, 80_000, { qualifiedDisasterLossCents: 0 })).toBe(0);
  });

  it.each(STATES)("lets a %s filer with no other deductions itemize the loss", (state) => {
    const only = (dollars: number, extra: Partial<Draft> = {}) =>
      filer(state, 2025, 80_000, { ...events(damage(dollars, HOUSE_FIRE)), scheduleA: undefined, ...extra });
    expect(deduction(only(28_100))).toBe(20_000);
    expect(deduction(only(8_200))).toBe(deduction(filer(state, 2025, 80_000, { scheduleA: undefined })));
    expect(deduction(only(28_100, { itemizedDeductionsCents: usd(30_000) }))).toBe(20_000);
  });

  it("keeps the loss out of the high-income limits on itemized deductions", () => {
    const big = events(damage(100_100, HOUSE_FIRE));
    expect(added("HI", 2025, 200_000, big)).toBe(80_000);
    expect(added("CA", 2025, 300_000, big)).toBe(70_000);
    const investment = { form4684: { sectionBEvents: [{ costOrAdjustedBasisCents: usd(50_000) }] } };
    expect(added("HI", 2025, 200_000, investment)).toBe(50_000);
    const smallSchedule = (loss: Partial<Draft>) =>
      deduction(filer("CA", 2025, 300_000, { scheduleA: { realEstateTaxesCents: usd(3_000) }, ...loss }));
    const excessCut = Math.round((300_000 - 252_203) * 0.06);
    expect(smallSchedule(investment)).toBe(53_000 - excessCut);
  });
});

describe("Arkansas medical floor", () => {
  it("is 10% of Arkansas AGI on AR3 line 3 (property)", () => {
    runProperty({
      name: "AR3 line 3",
      runs: 40,
      baseSeed: 0xa3_03,
      generate: (rng) => ({ year: rng.pick(TAX_YEARS), wages: rng.int(40_000, 120_000), medical: rng.int(1_000, 20_000) }),
      check: ({ year, wages, medical }) => {
        const scheduleA = { ...SCHEDULE_A, medicalExpensesCents: usd(medical) };
        expect(added("AR", year, wages, { scheduleA })).toBe(Math.max(0, medical - Math.floor((wages + 5) / 10)));
      },
    });
  });
});

describe("Hawaii deduction for income or sales tax", () => {
  it.each([
    ["single", 100_000],
    ["mfs", 100_000],
    ["hoh", 150_000],
    ["mfj", 200_000],
  ] as const)("ends at federal AGI of the %s limit and takes the larger tax", (filingStatus, limit) => {
    const taxes = { ...SCHEDULE_A, stateAndLocalTaxesCents: usd(4_000), stateAndLocalGeneralSalesTaxCents: usd(5_000) };
    const extra = (wages: number, scheduleA: Draft["scheduleA"]) => deduction(filer("HI", 2025, wages, { filingStatus, scheduleA }));
    expect(extra(limit - 1, taxes) - extra(limit - 1, SCHEDULE_A)).toBe(5_000);
    expect(extra(limit, taxes)).toBe(extra(limit, SCHEDULE_A));
  });
});
