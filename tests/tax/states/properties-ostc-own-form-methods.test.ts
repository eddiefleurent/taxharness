import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import type { FilingStateCode } from "../../../src/tax/states/types.js";
import { runProperty } from "../../helpers/property-harness.js";

const cents = (dollars: number) => dollars * 100;
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);

interface Case {
  taxYear: TaxYear;
  home: FilingStateCode;
  work: FilingStateCode;
  wages: number;
  source: number;
  extra?: Partial<TaxReturnInputDraft>;
  away?: NonNullable<TaxReturnInputDraft["partYearStates"]>[number];
}

function claim({ taxYear, home, work, wages, source, extra, away }: Case) {
  const result = calculateReturn({
    taxYear,
    filingStatus: "single",
    state: home,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wages), box2FedWithheldCents: 0 }],
    ...extra,
    partYearStates: [
      { state: home, residency: "full_year" },
      away ?? { state: work, residency: "nonresident", stateSourceIncomeCents: cents(source), actualOtherStateTaxPaidCents: cents(50_000) },
    ],
  });
  expect(result.invariants).toEqual([]);
  const row = result.stateReturns?.find((entry) => entry.code === home);
  const other = result.stateReturns?.find((entry) => entry.code === work);
  if (!row || !other) throw new Error(`missing ${home} or ${work}`);
  const line = (id: string) => (row.lines.find((entry) => entry.line === id)?.amountCents ?? 0) / 100;
  return {
    credit: row.otherStateTaxCreditCents / 100,
    taxable: row.taxableIncomeCents / 100,
    otherTaxable: other.taxableIncomeCents / 100,
    line,
  };
}

function progressive(taxable: number, edges: readonly number[], percents: readonly number[]): number {
  let tax = 0;
  let floor = 0;
  for (const [index, percent] of percents.entries()) {
    const top = edges[index] ?? Number.POSITIVE_INFINITY;
    tax += (Math.max(0, Math.min(taxable, top) - floor) * percent) / 100;
    floor = top;
  }
  return tax;
}

const marylandSingle = (taxable: number) =>
  progressive(taxable, [1_000, 2_000, 3_000, 100_000, 125_000, 150_000, 250_000], [2, 3, 4, 4.75, 5, 5.25, 5.5, 5.75]);

describe("Maryland Form 502CR Part A: Maryland tax with and without the other state's taxable net income", () => {
  it("saves 4.75% of the $38,375 Delaware taxed, plus Cecil County's 2.74%", () => {
    const base = { taxYear: 2025, home: "MD", work: "DE", wages: 80_000, source: 40_000 } as const;
    expect(claim(base).otherTaxable).toBe(38_375);
    expect(Math.abs(claim(base).credit - 38_375 * 0.0475)).toBeLessThanOrEqual(2);
    const cecil = claim({ ...base, extra: { mdCounty: "Cecil" } });
    expect(Math.abs(cecil.credit - 38_375 * (0.0475 + 0.0274))).toBeLessThanOrEqual(3);
  });

  it("follows lines 1 to 10 for any wages and Montgomery County's 3.2%", () => {
    runProperty({
      name: "MD_502CR_PART_A",
      runs: 40,
      baseSeed: 0x502c_0001,
      generate: (rng) => ({ taxYear: rng.pick([2022, 2023, 2024] as const), wages: rng.int(50_000, 240_000), share: rng.int(5, 95) }),
      check: ({ taxYear, wages, share }) => {
        const source = Math.round((wages * share) / 100);
        const { credit, taxable, otherTaxable } = claim({
          taxYear,
          home: "MD",
          work: "DE",
          wages,
          source,
          extra: { mdCounty: "Montgomery" },
        });
        const revised = Math.max(0, taxable - otherTaxable);
        const state = marylandSingle(taxable) - marylandSingle(revised);
        expect(Math.abs(credit - (state + 0.032 * (taxable - revised)))).toBeLessThanOrEqual(5);
      },
    });
  });
});

describe("Kentucky Worksheet A: tax savings had the other state's income been omitted", () => {
  const rates: Record<TaxYear, number> = { 2022: 5, 2023: 4.5, 2024: 4, 2025: 4, 2026: 3.5 };

  it("allows 4% of $40,000 in 2025, not half of the tax", () => {
    expect(claim({ taxYear: 2025, home: "KY", work: "CA", wages: 80_000, source: 40_000 }).credit).toBe(1_600);
  });

  it("taxes lines 1 and 7 at that year's rate and subtracts", () => {
    runProperty({
      name: "KY_WORKSHEET_A",
      runs: 40,
      baseSeed: 0x0740_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(45_000, 200_000),
        share: rng.int(5, 100),
      }),
      check: ({ taxYear, wages, share }) => {
        const source = Math.round((wages * share) / 100);
        const { credit, taxable } = claim({ taxYear, home: "KY", work: "CA", wages, source });
        const withIncome = halfUp((taxable * rates[taxYear]) / 100);
        const without = halfUp((Math.max(0, taxable - source) * rates[taxYear]) / 100);
        expect(credit).toBe(withIncome - without);
      },
    });
  });
});

describe("Arkansas AR1000TC line 2: tax with the other state's income, minus tax without it", () => {
  it("equals the drop in tax when the same wages are taken off the return", () => {
    runProperty({
      name: "AR_1000TC_THREE_STEPS",
      runs: 25,
      baseSeed: 0x1000_0002,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(110_000, 220_000),
        share: rng.int(5, 50),
      }),
      check: ({ taxYear, wages, share }) => {
        const source = Math.round((wages * share) / 100);
        const full = claim({ taxYear, home: "AR", work: "MO", wages, source });
        const without = claim({ taxYear, home: "AR", work: "MO", wages: wages - source, source: 0 });
        expect(full.credit).toBe(full.line("6") - without.line("6"));
      },
    });
  });
});

describe("Arkansas couples filing separately on the same return: redo the return without the other state's income", () => {
  const couple = (taxYear: TaxYear, missouri: number, primaryHere: number, spouseHere: number, missouriCode = "MO") => {
    const wage = (id: string, owner: "primary" | "spouse", state: string, dollars: number) => ({
      id,
      owner,
      state,
      employer: `Synthetic ${id}`,
      box1WagesCents: cents(dollars),
      box2FedWithheldCents: 0,
    });
    const w2s = [
      ...(missouri > 0 ? [wage("away", "primary", missouriCode, missouri)] : []),
      wage("home", "primary", "AR", primaryHere),
      wage("spouse", "spouse", "AR", spouseHere),
    ];
    return claim({ taxYear, home: "AR", work: "MO", wages: 0, source: missouri, extra: { filingStatus: "mfj", w2s } });
  };

  it("takes the income off the spouse who earned it", () => {
    runProperty({
      name: "AR_1000TC_STATUS_4",
      runs: 25,
      baseSeed: 0x1000_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        missouri: rng.int(5_000, 60_000),
        primaryHere: rng.int(110_000, 150_000),
        spouseHere: rng.int(110_000, 150_000),
        missouriCode: rng.pick(["MO", "mo", " MO "] as const),
      }),
      check: ({ taxYear, missouri, primaryHere, spouseHere, missouriCode }) => {
        const full = couple(taxYear, missouri, primaryHere, spouseHere, missouriCode);
        expect(full.credit).toBe(full.line("6") - couple(taxYear, 0, primaryHere, spouseHere).line("6"));
      },
    });
  });
});

describe("Arkansas couples whose W-2s list wages in two states", () => {
  it("takes $10,000 off one spouse and $20,000 off the other, as the state rows say", () => {
    const wages = (primary: number, spouse: number) => [
      { id: "p", owner: "primary" as const, employer: "Synthetic North", box1WagesCents: cents(primary), box2FedWithheldCents: 0 },
      { id: "s", owner: "spouse" as const, employer: "Synthetic South", box1WagesCents: cents(spouse), box2FedWithheldCents: 0 },
    ];
    const [primary, spouse] = wages(150_000, 60_000);
    if (!primary || !spouse) throw new Error("missing wages");
    const both = (w2s: NonNullable<TaxReturnInputDraft["w2s"]>, source: number) =>
      claim({ taxYear: 2025, home: "AR", work: "MO", wages: 0, source, extra: { filingStatus: "mfj", w2s } });
    const away = (dollars: number) => [{ state: "MO", withheldCents: 0, incomeCents: cents(dollars) }];
    const here = { state: "AR" };
    const rows = [
      { ...primary, ...here, box16StateWagesCents: cents(140_000), additionalStates: away(10_000) },
      { ...spouse, state: "MO", box16StateWagesCents: cents(20_000) },
    ];
    const without = both(wages(140_000, 40_000), 0);
    const full = both(rows, 30_000);
    expect(full.credit).toBe(full.line("6") - without.line("6"));
  });
});

describe("Georgia IT-511 worksheet: Georgia rates on the other income less its share of deductions", () => {
  const georgiaSingle = (taxable: number) => progressive(taxable, [750, 2_250, 3_750, 5_250, 7_000], [1, 2, 3, 4, 5, 5.75]);

  it("starts the 2023 brackets again for $40,000 of $80,000", () => {
    const deductions = 5_400 + 2_700;
    const { credit } = claim({ taxYear: 2023, home: "GA", work: "SC", wages: 80_000, source: 40_000 });
    expect(credit).toBe(halfUp(georgiaSingle(40_000 - deductions / 2)));
    expect(credit).toBe(1_895);
  });

  it("matches lines 1 to 9 for any share in 2022 and 2023", () => {
    runProperty({
      name: "GA_IT511_WORKSHEET",
      runs: 40,
      baseSeed: 0x0511_0001,
      generate: (rng) => ({ taxYear: rng.pick([2022, 2023] as const), wages: rng.int(40_000, 200_000), share: rng.int(10, 100) }),
      check: ({ taxYear, wages, share }) => {
        const source = Math.round((wages * share) / 100);
        const { credit } = claim({ taxYear, home: "GA", work: "SC", wages, source });
        expect(Math.abs(credit - georgiaSingle(source - (8_100 * source) / wages))).toBeLessThanOrEqual(1);
      },
    });
  });
});

describe("Missouri Form MO-CR line 8: the percentage is rounded before it multiplies the tax", () => {
  it("uses whole percents through 2025, one decimal in 2026, and the exact share below half a percent", () => {
    runProperty({
      name: "MO_CR_LINE_8",
      runs: 40,
      baseSeed: 0x0c12_0008,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(60_000, 200_000),
        perMille: rng.int(1, 999),
      }),
      check: ({ taxYear, wages, perMille }) => {
        const source = Math.round((wages * perMille) / 1_000);
        const { credit, line } = claim({ taxYear, home: "MO", work: "KS", wages, source });
        const share = source / wages;
        const step = taxYear === 2026 ? 1_000 : 100;
        const printed = share < 0.005 ? share : halfUp(share * step) / step;
        expect(Math.abs(credit - line("7") * printed)).toBeLessThanOrEqual(0.51);
      },
    });
  });
});

describe("South Carolina SC1040TC lines 1 to 5: the share multiplies the tax before other credits", () => {
  const couple = (taxYear: TaxYear, away: number, home: number) =>
    claim({
      taxYear,
      home: "SC",
      work: "NC",
      wages: away,
      source: away,
      extra: {
        filingStatus: "mfj",
        w2s: [
          { id: "p", owner: "primary", employer: "Synthetic North", box1WagesCents: cents(away), box2FedWithheldCents: 0 },
          { id: "s", owner: "spouse", employer: "Synthetic South", box1WagesCents: cents(home), box2FedWithheldCents: 0 },
        ],
      },
    });

  it("multiplies the total tax, not the tax left after the two wage earner credit", () => {
    runProperty({
      name: "SC_1040TC_LINE_4",
      runs: 30,
      baseSeed: 0x1040_7c04,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        away: rng.int(20_000, 90_000),
        home: rng.int(30_000, 90_000),
      }),
      check: ({ taxYear, away, home }) => {
        const { credit, line } = couple(taxYear, away, home);
        const percent = halfUp((away / (away + home)) * 10_000) / 10_000;
        expect(line("CR-WAGE")).toBeGreaterThan(0);
        expect(credit).toBe(Math.min(halfUp(line("TAX") * percent), line("4")));
      },
    });
  });
});

describe("income entered as a percentage gives the same credit as the same income in dollars", () => {
  it.each(["MD", "KY", "AR", "GA", "MO", "SC"] as const)("%s", (home) => {
    runProperty({
      name: `${home} credit from a percentage`,
      runs: 15,
      baseSeed: 0x7e4c_0000 + home.charCodeAt(0) * 256 + home.charCodeAt(1),
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        thousands: rng.int(50, 200),
        percent: rng.int(5, 95),
      }),
      check: ({ taxYear, thousands, percent }) => {
        const wages = thousands * 1_000;
        const source = thousands * 10 * percent;
        const entered = { taxYear, home, work: "CA", wages, source } as const;
        const result = (income: { apportionmentRatio: number } | { stateSourceIncomeCents: number }) =>
          claim({ ...entered, away: { state: "CA", residency: "nonresident", actualOtherStateTaxPaidCents: cents(50_000), ...income } });
        expect(result({ apportionmentRatio: percent / 100 }).credit).toBe(result({ stateSourceIncomeCents: cents(source) }).credit);
      },
    });
  });

  it("counts the whole income there when the other state subtracts part of it on its own return", () => {
    const longTermGain = {
      id: "lot",
      source: "1099-b",
      broker: "Synthetic Broker",
      owner: "primary",
      term: "long",
      description: "100 shares",
      dateAcquired: "2016-02-01",
      dateSold: "2025-06-02",
      proceedsCents: cents(40_000),
      costBasisCents: 0,
    } as const;
    const credit = (income: { apportionmentRatio: number } | { stateSourceIncomeCents: number }) =>
      claim({
        taxYear: 2025,
        home: "KY",
        work: "AZ",
        wages: 60_000,
        source: 50_000,
        extra: { capitalLots: [longTermGain] },
        away: { state: "AZ", residency: "nonresident", actualOtherStateTaxPaidCents: cents(50_000), ...income },
      }).credit;
    expect(credit({ apportionmentRatio: 0.5 })).toBe(2_000);
    expect(credit({ stateSourceIncomeCents: cents(50_000) })).toBe(2_000);
  });
});

describe("states with their own credit form keep the shared limits", () => {
  it("never credits more than either state's tax, in any order of the residency rows", () => {
    runProperty({
      name: "OWN_FORM_CREDIT_LIMITS",
      runs: 80,
      baseSeed: 0x1e5c_0001,
      generate: (rng) => ({
        home: rng.pick(["AR", "GA", "KY", "MD", "MO", "SC"] as const),
        work: rng.pick(["AL", "CA", "CO", "ID", "NY", "VT"] as const),
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wages: rng.int(30_000, 400_000),
        apportionmentRatio: rng.int(1, 10_000) / 10_000,
      }),
      check: ({ home, work, wages, apportionmentRatio, ...filing }) => {
        const homeRow = { state: home, residency: "full_year" } as const;
        const awayRow = { state: work, residency: "nonresident", apportionmentRatio } as const;
        const run = (partYearStates: TaxReturnInputDraft["partYearStates"]) => {
          const result = calculateReturn({
            ...filing,
            state: home,
            w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: cents(wages), box2FedWithheldCents: 0 }],
            partYearStates,
          });
          expect(result.invariants).toEqual([]);
          const find = (code: FilingStateCode) => {
            const row = result.stateReturns?.find((entry) => entry.code === code);
            if (!row) throw new Error(`missing ${code}`);
            return row;
          };
          return [find(home), find(work)] as const;
        };
        const [resident, away] = run([homeRow, awayRow]);
        const [swapped] = run([awayRow, homeRow]);
        const tax = resident.apportionedTaxBeforeCreditsCents;
        expect(resident.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(resident.otherStateTaxCreditCents).toBeLessThanOrEqual(Math.min(tax, away.apportionedTaxBeforeCreditsCents));
        expect(resident.totalTaxCents).toBe(tax - resident.otherStateTaxCreditCents);
        expect(away.otherStateTaxCreditCents).toBe(0);
        expect(swapped.otherStateTaxCreditCents).toBe(resident.otherStateTaxCreditCents);
      },
    });
  });
});
