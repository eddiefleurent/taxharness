import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ID_43_FIELDS, mapId43Fields } from "../../src/export/states/pynr-hi-id-field-maps.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const RESIDENCIES = ["nonresident", "part_year"] as const;
const usd = (dollars: number) => Math.round(dollars * 100);

function halfUp(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

interface ScheduleRow {
  over: number;
  baseCents: number;
  ratePerMillion: bigint;
}

function scheduleTaxCents(taxableCents: number, schedule: readonly ScheduleRow[]): number {
  const row = schedule.filter((entry) => taxableCents > usd(entry.over)).at(-1);
  return row ? row.baseCents + halfUp(BigInt(taxableCents - usd(row.over)) * row.ratePerMillion, 1_000_000n) : 0;
}

const DE_RATE_SCHEDULE: readonly ScheduleRow[] = [
  { over: 2_000, baseCents: 0, ratePerMillion: 22_000n },
  { over: 5_000, baseCents: 6_600, ratePerMillion: 39_000n },
  { over: 10_000, baseCents: 26_100, ratePerMillion: 48_000n },
  { over: 20_000, baseCents: 74_100, ratePerMillion: 52_000n },
  { over: 25_000, baseCents: 100_100, ratePerMillion: 55_500n },
  { over: 60_000, baseCents: 294_350, ratePerMillion: 66_000n },
];

function pitNonTaxCents(sourceCents: number, deAgiCents: number, filingStatus: FilingStatus): number {
  const joint = filingStatus === "mfj";
  const decimal = BigInt(Math.min(10_000, halfUp(BigInt(sourceCents) * 10_000n, BigInt(deAgiCents))));
  const line42 = Math.max(0, deAgiCents - usd(joint ? 6_500 : 3_250));
  const line43 = halfUp(BigInt(scheduleTaxCents(line42, DE_RATE_SCHEDULE)) * decimal, 10_000n);
  const line44a = halfUp(BigInt(usd(joint ? 220 : 110)) * decimal, 10_000n);
  return Math.max(0, line43 - line44a);
}

const ID_LINE_20_SINGLE: Record<TaxYear, { federalDeduction: number; schedule: readonly ScheduleRow[]; food: number }> = {
  2022: {
    federalDeduction: 12_950,
    schedule: [
      { over: 0, baseCents: 0, ratePerMillion: 10_000n },
      { over: 1_662, baseCents: 1_662, ratePerMillion: 30_000n },
      { over: 4_987, baseCents: 11_637, ratePerMillion: 45_000n },
      { over: 8_311, baseCents: 26_595, ratePerMillion: 60_000n },
    ],
    food: 100,
  },
  2023: { federalDeduction: 13_850, schedule: [{ over: 4_489, baseCents: 0, ratePerMillion: 58_000n }], food: 120 },
  2024: { federalDeduction: 14_600, schedule: [{ over: 4_673, baseCents: 0, ratePerMillion: 56_950n }], food: 120 },
  2025: { federalDeduction: 15_750, schedule: [{ over: 4_811, baseCents: 0, ratePerMillion: 53_000n }], food: 155 },
  2026: { federalDeduction: 16_100, schedule: [{ over: 4_938, baseCents: 0, ratePerMillion: 53_000n }], food: 155 },
};

const PBF_CENTS = 1_000;

function draft(
  taxYear: TaxYear,
  state: "DE" | "ID" | "NY",
  wages: number,
  interest: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "cents",
    primaryAge: 40,
    spouseAge: 40,
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Corp", box1WagesCents: usd(wages), box2FedWithheldCents: 0, state }],
    form1099Ints: interest > 0 ? [{ id: "i", payer: "Synthetic Bank", owner: "primary", box1InterestCents: usd(interest) }] : [],
    ...extra,
  };
}

function rowFor(input: TaxReturnInputDraft, state: string) {
  const row = calculateReturn(input).stateReturns?.find((entry) => entry.code === state);
  if (!row) throw new Error(`Missing ${state} return`);
  return row;
}

const amountOf = (row: ReturnType<typeof rowFor>, line: string) => row.lines.find((entry) => entry.line === line)?.amountCents;

function children(count: number): Partial<TaxReturnInputDraft> {
  return {
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      dependents: Array.from({ length: count }, () => ({
        age: 8,
        tin: "work_ssn" as const,
        meetsCitizenshipRequirement: true,
        qualifyingChildUnder17: true,
      })),
    },
  };
}

describe("Delaware PIT-NON proration (30 Del. C. 1121, PIT-NON tax liability computation)", () => {
  it("charges 55% of the full-income tax on $66,000 of $120,000", () => {
    for (const taxYear of YEARS) {
      for (const residency of RESIDENCIES) {
        const row = rowFor(
          draft(taxYear, "DE", 110_000, 10_000, { partYearStates: [{ state: "DE", residency, stateSourceIncomeCents: usd(66_000) }] }),
          "DE",
        );
        expect(row.totalTaxCents).toBe(361_845);
      }
    }
  });

  it("matches the form's rate schedule and four-place decimal across years, incomes and shares", () => {
    for (const taxYear of YEARS) {
      for (const filingStatus of ["single", "mfj", "mfs", "hoh"] as const) {
        for (const residency of RESIDENCIES) {
          for (const income of [4_100, 12_000, 31_777, 63_251, 120_000, 407_313]) {
            for (const share of [0, 1, 37, 41.667, 83.3333, 100]) {
              const sourceCents = Math.round(income * share);
              const input = draft(taxYear, "DE", income, 0, {
                filingStatus,
                partYearStates: [{ state: "DE", residency, stateSourceIncomeCents: sourceCents }],
              });
              expect(rowFor(input, "DE").totalTaxCents).toBe(pitNonTaxCents(sourceCents, usd(income), filingStatus));
            }
          }
        }
      }
    }
  });

  it("rounds 5,000 / 12,000 to the 0.4167 shown in the instructions", () => {
    const row = rowFor(
      draft(2025, "DE", 12_000, 0, { partYearStates: [{ state: "DE", residency: "nonresident", stateSourceIncomeCents: usd(5_000) }] }),
      "DE",
    );
    expect(row.apportionmentRatio).toBe(0.4167);
    expect(row.totalTaxCents).toBe(4_260);
  });

  it("taxes a fixed Delaware amount at a higher average rate as outside income rises", () => {
    for (const taxYear of YEARS) {
      const taxes = [30_000, 60_000, 120_000, 480_000].map(
        (income) =>
          rowFor(
            draft(taxYear, "DE", income, 0, {
              partYearStates: [{ state: "DE", residency: "nonresident", stateSourceIncomeCents: usd(30_000) }],
            }),
            "DE",
          ).totalTaxCents,
      );
      expect(taxes).toEqual([...taxes].sort((left, right) => left - right));
      expect(new Set(taxes).size).toBe(taxes.length);
    }
  });
});

describe("Idaho credit for tax paid to other states (Form 39R Part C, Form 40)", () => {
  it("credits $1,054.05 on $24,000 of $120,000 taxed by New York in 2025", () => {
    const row = rowFor(
      draft(2025, "ID", 110_000, 10_000, {
        partYearStates: [
          { state: "ID", residency: "full_year" },
          { state: "NY", residency: "nonresident", stateSourceIncomeCents: usd(24_000) },
        ],
      }),
      "ID",
    );
    expect(row.otherStateTaxCreditCents).toBe(105_405);
    expect(row.totalTaxCents).toBe(527_027 + PBF_CENTS - 15_500 - 105_405);
  });

  it("limits the credit to its share of income tax and never to the permanent building fund tax", () => {
    for (const taxYear of YEARS) {
      const { federalDeduction, schedule, food } = ID_LINE_20_SINGLE[taxYear];
      for (const income of [45_000, 120_000, 260_000]) {
        const line20 = scheduleTaxCents(usd(income - federalDeduction), schedule);
        for (const percent of [1, 20, 55, 100]) {
          const row = rowFor(
            draft(taxYear, "ID", income, 0, {
              partYearStates: [
                {
                  state: "ID",
                  residency: "full_year",
                  otherStateCredits: [
                    { otherState: "NY", doubleTaxedIncomeCents: income * percent, actualOtherStateTaxPaidCents: usd(100_000) },
                  ],
                },
                { state: "NY", residency: "nonresident", stateSourceIncomeCents: income * percent },
              ],
            }),
            "ID",
          );
          const credit = halfUp(BigInt(line20) * BigInt(percent), 100n);
          expect(row.otherStateTaxCreditCents).toBe(credit);
          expect(row.totalTaxCents - (row.refundableCreditsCents ?? 0)).toBe(line20 - credit + PBF_CENTS - usd(food));
        }
      }
    }
  });

  it("applies the child tax credit only to tax left after the other-state credit", () => {
    for (const taxYear of [2022, 2023, 2024, 2025] as const) {
      const settle = (percent: number) => {
        const row = rowFor(
          draft(taxYear, "ID", 70_000, 0, {
            filingStatus: "mfj",
            ...children(3),
            partYearStates: [
              {
                state: "ID",
                residency: "full_year",
                otherStateCredits: [
                  { otherState: "NY", doubleTaxedIncomeCents: 70_000 * percent, actualOtherStateTaxPaidCents: usd(100_000) },
                ],
              },
              { state: "NY", residency: "nonresident", stateSourceIncomeCents: 70_000 * percent },
            ],
          }),
          "ID",
        );
        const line20 = amountOf(row, "4") ?? 0;
        const credit = halfUp(BigInt(line20) * BigInt(percent), 100n);
        const childCredit = Math.min(usd(3 * 205), line20 - credit);
        expect(row.otherStateTaxCreditCents).toBe(credit);
        expect(amountOf(row, "4a")).toBe(childCredit);
        expect(row.totalTaxCents - (row.refundableCreditsCents ?? 0)).toBe(
          line20 - credit - childCredit + PBF_CENTS - usd(5 * ID_LINE_20_SINGLE[taxYear].food),
        );
      };
      for (const percent of [10, 60, 85, 100]) settle(percent);
    }
  });

  it("uses Form 43 line 42 tax, without the building fund tax, for a part-year resident", () => {
    for (const taxYear of YEARS) {
      const { federalDeduction, schedule } = ID_LINE_20_SINGLE[taxYear];
      const row = rowFor(
        draft(taxYear, "ID", 120_000, 0, {
          partYearStates: [
            {
              state: "ID",
              residency: "part_year",
              stateSourceIncomeCents: usd(60_000),
              otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: usd(15_000), actualOtherStateTaxPaidCents: usd(100_000) }],
            },
            { state: "NY", residency: "nonresident", stateSourceIncomeCents: usd(15_000) },
          ],
        }),
        "ID",
      );
      const line42 = scheduleTaxCents(halfUp(BigInt(usd(120_000 - federalDeduction)), 2n), schedule);
      expect(row.otherStateTaxCreditCents).toBe(halfUp(BigInt(line42), 4n));
    }
  });

  it("counts Idaho tax net of the child tax credit when another state credits it", () => {
    const row = rowFor(
      draft(2025, "NY", 100_000, 0, {
        filingStatus: "mfj",
        ...children(2),
        partYearStates: [
          {
            state: "NY",
            residency: "part_year",
            stateSourceIncomeCents: usd(80_000),
            otherStateCredits: [{ otherState: "ID", doubleTaxedIncomeCents: usd(50_000) }],
          },
          { state: "ID", residency: "part_year", stateSourceIncomeCents: usd(50_000), residentDays: 365 },
        ],
      }),
      "NY",
    );
    const line42 = halfUp(BigInt(usd(34_250 - 9_622)) * 53n, 1_000n);
    expect(row.otherStateTaxCredits.map((item) => item.nonresidentTaxPaidOnOverlapCents)).toEqual([line42 - usd(410 + 4 * 155)]);
  });
});

const ID_GROCERY_RATES: Record<TaxYear, { perPerson: number; seniorBonus: number }> = {
  2022: { perPerson: 100, seniorBonus: 20 },
  2023: { perPerson: 120, seniorBonus: 20 },
  2024: { perPerson: 120, seniorBonus: 20 },
  2025: { perPerson: 155, seniorBonus: 0 },
  2026: { perPerson: 155, seniorBonus: 0 },
};

function calendarMonthsOver15Days(startIso: string, endIso: string): number {
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const counts = new Array<number>(12).fill(0);
  for (
    let cur = Date.UTC(sy ?? 0, (sm ?? 1) - 1, sd ?? 1), end = Date.UTC(ey ?? 0, (em ?? 1) - 1, ed ?? 1);
    cur <= end;
    cur += 86_400_000
  ) {
    const m = new Date(cur).getUTCMonth();
    counts[m] = (counts[m] ?? 0) + 1;
  }
  return counts.filter((days) => days > 15).length;
}

describe("Idaho Form 43 part-year grocery credit residency-month proration (Idaho Code 63-3024A(8))", () => {
  it("prorates by qualifying residency months divided by 12 regardless of income share across 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2022, 2023, 2024, 2025, 2026),
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
        fc.constantFrom(35, 65),
        fc.constantFrom(35, 65),
        fc.integer({ min: 0, max: 3 }),
        fc.constantFrom(0, 10, 50, 90, 100),
        fc.integer({ min: 0, max: 12 }),
        (taxYear, filingStatus, primaryAge, spouseAge, depCount, incomePct, residentMonths) => {
          const input = draft(taxYear, "ID", 80_000, 0, {
            filingStatus,
            primaryAge,
            spouseAge,
            ...(depCount > 0 ? children(depCount) : {}),
            partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: incomePct / 100, residentMonths }],
          });
          const row = rowFor(input, "ID");
          const { perPerson, seniorBonus } = ID_GROCERY_RATES[taxYear];
          const filers = filingStatus === "mfj" ? 2 : 1;
          const seniors = (primaryAge >= 65 ? 1 : 0) + (filingStatus === "mfj" && spouseAge >= 65 ? 1 : 0);
          const fullGroceryCents = usd((filers + depCount) * perPerson + seniors * seniorBonus);
          const proratedGroceryCents = halfUp(BigInt(fullGroceryCents) * BigInt(residentMonths), 12n);
          const taxBefore = amountOf(row, "3") ?? 0;
          const ctc = amountOf(row, "4a") ?? 0;
          const expectedGroceryCents = taxYear >= 2025 ? Math.min(proratedGroceryCents, taxBefore) : proratedGroceryCents;

          expect(amountOf(row, "4b")).toBe(expectedGroceryCents);
          expect(row.warnings.some((w) => w.code === "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED")).toBe(false);

          const pbf = row.taxableIncomeCents > 0 ? PBF_CENTS : 0;
          const netBeforeGrocery = Math.max(0, taxBefore - ctc) + pbf;
          expect(row.totalTaxCents - (row.refundableCreditsCents ?? 0)).toBe(netBeforeGrocery - expectedGroceryCents);

          if (incomePct === 0 && residentMonths > 0) {
            expect(row.totalTaxCents).toBe(0);
            expect(row.refundableCreditsCents ?? 0).toBe(taxYear >= 2025 ? 0 : expectedGroceryCents);
          }
        },
      ),
      { numRuns: 120 },
    );
  });

  it("counts calendar months strictly exceeding 15 days (15 -> 0, 16 -> 1) including leap years and Form 43 PDF alignment", () => {
    const spans: readonly (readonly [TaxYear, string, string])[] = [
      [2025, "2025-03-01", "2025-03-15"],
      [2025, "2025-03-01", "2025-03-16"],
      [2024, "2024-02-15", "2024-02-29"],
      [2024, "2024-02-14", "2024-02-29"],
      [2025, "2025-01-17", "2025-04-15"],
      [2025, "2025-01-16", "2025-04-16"],
      [2024, "2024-01-01", "2024-12-31"],
    ];
    for (const [taxYear, startDate, endDate] of spans) {
      const expectedMonths = calendarMonthsOver15Days(startDate, endDate);
      const entry = { state: "ID" as const, residency: "part_year" as const, apportionmentRatio: 0.9, startDate, endDate };
      const input = draft(taxYear, "ID", 100_000, 0, { filingStatus: "mfj", primaryAge: 66, spouseAge: 40, partYearStates: [entry] });
      const result = calculateReturn(input);
      const row = result.stateReturns?.find((r) => r.code === "ID");
      if (!row) throw new Error("Missing ID return");
      const { perPerson, seniorBonus } = ID_GROCERY_RATES[taxYear];
      const expectedGrocery = halfUp(BigInt(usd(2 * perPerson + seniorBonus)) * BigInt(expectedMonths), 12n);
      expect(amountOf(row, "4b")).toBe(expectedGrocery);
      expect(row.warnings.some((w) => w.code === "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED")).toBe(false);

      const pdf = mapId43Fields(input, row, result, entry);
      expect(pdf.text[ID_43_FIELDS.yourselfMonth]).toBe(String(expectedMonths));
      expect(pdf.text[ID_43_FIELDS.spouseMonth]).toBe(String(expectedMonths));
    }
  });

  it("rounds residentDays half-up to twelfths using leap-year length and blocks when residency duration is missing", () => {
    const leapHalf = rowFor(
      draft(2024, "ID", 80_000, 0, {
        partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.1, residentDays: 183 }],
      }),
      "ID",
    );
    expect(amountOf(leapHalf, "4b")).toBe(halfUp(BigInt(usd(120)) * 6n, 12n));

    const days15 = rowFor(
      draft(2025, "ID", 80_000, 0, {
        partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.9, residentDays: 15 }],
      }),
      "ID",
    );
    expect(amountOf(days15, "4b")).toBe(0);

    const days16 = rowFor(
      draft(2025, "ID", 80_000, 0, {
        partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.9, residentDays: 16 }],
      }),
      "ID",
    );
    expect(amountOf(days16, "4b")).toBe(halfUp(BigInt(usd(155)), 12n));

    const missing = rowFor(
      draft(2025, "ID", 80_000, 0, { partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.5 }] }),
      "ID",
    );
    expect(amountOf(missing, "4b")).toBe(0);
    expect(missing.warnings.some((w) => w.code === "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED")).toBe(true);

    const nonresident = rowFor(
      draft(2025, "ID", 80_000, 0, { partYearStates: [{ state: "ID", residency: "nonresident", apportionmentRatio: 0.5 }] }),
      "ID",
    );
    expect(amountOf(nonresident, "4b")).toBe(0);
    expect(nonresident.warnings.some((w) => w.code === "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED")).toBe(false);

    const fullYear = calculateReturn(draft(2025, "ID", 80_000, 0)).state;
    expect(fullYear.formName).toBe("Form 40");
    expect(fullYear.lines.find((entry) => entry.line === "4b")?.amountCents).toBe(usd(155));
  });
});

describe("Idaho part-year grocery credit estimated from residentDays alone", () => {
  const estimateCode = "ID_GROCERY_RESIDENCY_MONTHS_ESTIMATED";
  const isoDay = (taxYear: number, dayIndex: number) => new Date(Date.UTC(taxYear, 0, 1 + dayIndex)).toISOString().slice(0, 10);
  const idRow = (taxYear: TaxYear, duration: { residentDays?: number; residentMonths?: number; startDate?: string; endDate?: string }) => {
    const result = calculateReturn(
      draft(taxYear, "ID", 80_000, 0, { partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.5, ...duration }] }),
    );
    const row = result.stateReturns?.find((r) => r.code === "ID");
    if (!row) throw new Error("Missing ID return");
    return { row, result, estimated: row.warnings.filter((w) => w.code === estimateCode).length };
  };

  it("warns for a partial year known only by day count and stays quiet when months or dates are supplied", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2022, 2023, 2024, 2025, 2026),
        fc.integer({ min: 0, max: 364 }),
        fc.integer({ min: 1, max: 364 }),
        (taxYear, offset, days) => {
          const start = Math.min(offset, 365 - days);
          const dates = { startDate: isoDay(taxYear, start), endDate: isoDay(taxYear, start + days - 1) };

          const daysOnly = idRow(taxYear, { residentDays: days });
          expect(daysOnly.estimated).toBe(1);
          expect(daysOnly.result.invariants).toEqual([]);

          expect(idRow(taxYear, { residentDays: days, ...dates }).estimated).toBe(0);
          expect(idRow(taxYear, { residentDays: days, residentMonths: 3 }).estimated).toBe(0);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("flags the January 1 to February 15 case where day rounding overstates the dated credit", () => {
    const daysOnly = idRow(2025, { residentDays: 46 });
    const dated = idRow(2025, { startDate: "2025-01-01", endDate: "2025-02-15" });
    expect(amountOf(daysOnly.row, "4b")).toBe(2_583);
    expect(amountOf(dated.row, "4b")).toBe(1_292);
    expect(daysOnly.estimated).toBe(1);
    expect(dated.estimated).toBe(0);
  });

  it("does not warn when the day count covers none or all of the year", () => {
    expect(idRow(2025, { residentDays: 0 }).estimated).toBe(0);
    expect(idRow(2025, { residentDays: 365 }).estimated).toBe(0);
    expect(idRow(2024, { residentDays: 366 }).estimated).toBe(0);
    expect(idRow(2024, { residentDays: 365 }).estimated).toBe(1);
  });
});

describe("Idaho Form 43 direct tax schedule on apportioned taxable income (Idaho Code 63-3024, 63-3026A)", () => {
  const stdDed: Record<2025 | 2026, Record<FilingStatus, number>> = {
    2025: { single: 15_750, mfs: 15_750, hoh: 23_625, mfj: 31_500 },
    2026: { single: 16_100, mfs: 16_100, hoh: 24_150, mfj: 32_200 },
  };
  const blindAddDed: Record<2025 | 2026, Record<FilingStatus, number>> = {
    2025: { single: 2_000, mfs: 1_600, hoh: 2_000, mfj: 1_600 },
    2026: { single: 2_050, mfs: 1_650, hoh: 2_050, mfj: 1_650 },
  };
  const zeroThreshold: Record<2025 | 2026, Record<FilingStatus, number>> = {
    2025: { single: 4_811, mfs: 4_811, hoh: 9_622, mfj: 9_622 },
    2026: { single: 4_938, mfs: 4_938, hoh: 9_876, mfj: 9_876 },
  };
  const roundRate = (amountCents: number, num: bigint, den: bigint, mode: "cents" | "wholeDollar") => {
    const prod = BigInt(amountCents) * num;
    if (mode === "wholeDollar") return Number(((prod + 50n * den) / (100n * den)) * 100n);
    return Number((2n * prod + den) / (2n * den));
  };

  it("applies the full statutory zero-tax threshold directly to Form 43 taxable income across years, statuses, ratios, and rounding modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs", "hoh"),
        fc.constantFrom("part_year" as const, "nonresident" as const),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.constantFrom(40_000, 65_000, 100_000, 180_000),
        fc.oneof(fc.constantFrom(0, 500, 1_000, 1_400, 1_500, 2_500, 5_000, 10_000), fc.integer({ min: 1, max: 9_999 })),
        fc.boolean(),
        (taxYear, filingStatus, residency, roundingMode, wages, ratioBp, primaryBlind) => {
          const entry = { state: "ID" as const, residency, apportionmentRatio: ratioBp / 10_000 };
          const input = draft(taxYear, "ID", wages, 0, { filingStatus, roundingMode, primaryBlind, partYearStates: [entry] });
          const result = calculateReturn(input);
          const row = result.stateReturns?.find((r) => r.code === "ID");
          if (!row) throw new Error("Missing ID return");

          const ded = stdDed[taxYear][filingStatus] + (primaryBlind ? blindAddDed[taxYear][filingStatus] : 0);
          const fullTaxableCents = Math.max(0, usd(wages - ded));
          const expTaxableCents = roundRate(fullTaxableCents, BigInt(ratioBp), 10_000n, roundingMode);
          const thresholdCents = usd(zeroThreshold[taxYear][filingStatus]);
          const excessCents = Math.max(0, expTaxableCents - thresholdCents);
          const expLine42Cents = roundRate(excessCents, 53_000n, 1_000_000n, roundingMode);
          const expPbfCents = expTaxableCents > 0 && !primaryBlind ? PBF_CENTS : 0;

          expect(row.formName).toBe("Form 43");
          expect(row.taxableIncomeCents).toBe(expTaxableCents);
          expect(amountOf(row, "3")).toBe(expLine42Cents);
          expect(row.ostcEligibleTaxCents).toBe(expLine42Cents);
          expect(row.totalTaxCents).toBe(expLine42Cents + expPbfCents);
          if (expTaxableCents > 0 && expTaxableCents <= thresholdCents) {
            expect(amountOf(row, "3")).toBe(0);
            expect(row.totalTaxCents).toBe(primaryBlind ? 0 : PBF_CENTS);
          }

          const pdf = mapId43Fields(input, row, result, entry);
          expect(pdf.text[ID_43_FIELDS.taxableIncome41]).toBe(String(Math.round(expTaxableCents / 100)));
          expect(pdf.text[ID_43_FIELDS.tax42]).toBe(String(Math.round(expLine42Cents / 100)));
        },
      ),
      { numRuns: 160 },
    );
  });

  it("gives full zero-tax threshold to MFJ nonresidents at 50% and 10% ratios and caps part-year child tax credit at Line 42", () => {
    for (const [taxYear, ded, threshold] of [
      [2025, 31_500, 9_622],
      [2026, 32_200, 9_876],
    ] as const) {
      const half = rowFor(
        draft(taxYear, "ID", 100_000, 0, {
          filingStatus: "mfj",
          partYearStates: [{ state: "ID", residency: "nonresident", apportionmentRatio: 0.5 }],
        }),
        "ID",
      );
      const halfTaxable = usd((100_000 - ded) / 2);
      expect(amountOf(half, "3")).toBe(halfUp(BigInt(halfTaxable - usd(threshold)) * 53n, 1_000n));

      const tenth = rowFor(
        draft(taxYear, "ID", 100_000, 0, {
          filingStatus: "mfj",
          partYearStates: [{ state: "ID", residency: "nonresident", apportionmentRatio: 0.1 }],
        }),
        "ID",
      );
      expect(tenth.taxableIncomeCents).toBe(usd((100_000 - ded) / 10));
      expect(amountOf(tenth, "3")).toBe(0);
      expect(tenth.totalTaxCents).toBe(PBF_CENTS);
    }

    const lowTaxWithCtc = rowFor(
      draft(2025, "ID", 100_000, 0, {
        filingStatus: "mfj",
        ...children(3),
        partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.15, residentDays: 365, residentMonths: 0 }],
      }),
      "ID",
    );
    const line42 = halfUp(BigInt(usd(10_275 - 9_622)) * 53n, 1_000n);
    expect(amountOf(lowTaxWithCtc, "3")).toBe(line42);
    expect(amountOf(lowTaxWithCtc, "4a")).toBe(line42);
    expect(lowTaxWithCtc.totalTaxCents).toBe(PBF_CENTS);
  });
});
