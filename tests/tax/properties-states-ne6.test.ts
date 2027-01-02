import { describe, expect, it } from "vitest";
import { FEDERAL_YEAR_TABLES } from "../../src/tax/core/params-years.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type StateCode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const NORTHEAST = ["CT", "DE", "ME", "RI", "VT", "DC"] as const;
type Northeast = (typeof NORTHEAST)[number];

const dollars = (amount: number): number => amount * 100;

const wageReturn = (
  state: Northeast,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extras: { withholdingCents?: number; treasuryCents?: number; roundingMode?: RoundingMode } = {},
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  state,
  roundingMode: extras.roundingMode ?? "cents",
  w2s: [
    {
      id: "w2",
      owner: "primary",
      employer: "Employer",
      state,
      box1WagesCents: wagesCents,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: extras.withholdingCents ?? 0,
    },
  ],
  form1099Ints:
    (extras.treasuryCents ?? 0) > 0
      ? [{ id: "treasury", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: extras.treasuryCents ?? 0 }]
      : [],
});

const stateTax = (draft: TaxReturnInputDraft): number => calculateReturn(draft).state.totalTaxCents;

describe("Northeast and DC resident returns", () => {
  it("NE-1: tax is a non-negative integer, payments reconcile, and the NC view stays zero", () => {
    for (const state of NORTHEAST) {
      runProperty({
        name: `NE-1 ${state} Integer Tax And Payment Identity`,
        runs: 24,
        baseSeed: 0x4e_4501,
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wagesCents: rng.int(0, 200_000_000),
          withholdingCents: rng.int(0, 5_000_000),
          treasuryCents: rng.int(0, 2_000_000),
        }),
        check: ({ taxYear, filingStatus, roundingMode, wagesCents, withholdingCents, treasuryCents }) => {
          const result = calculateReturn(
            wageReturn(state, taxYear, filingStatus, wagesCents, { withholdingCents, treasuryCents, roundingMode }),
          );
          expect(Number.isSafeInteger(result.state.totalTaxCents)).toBe(true);
          expect(Number.isSafeInteger(result.state.taxableIncomeCents)).toBe(true);
          expect(result.state.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(result.state.taxableIncomeCents).toBeGreaterThanOrEqual(0);
          expect(result.state.refundCents - result.state.amountOwedCents).toBe(result.state.withholdingCents - result.state.totalTaxCents);
          expect(result.state.status).toBe("calculated");
          expect(result.state.code).toBe(state);
          expect(result.invariants).toEqual([]);
        },
      });
    }
  });

  it("NE-2: higher W-2 wages never decrease state tax", () => {
    for (const state of NORTHEAST) {
      runProperty({
        name: `NE-2 ${state} Wage Monotonicity`,
        runs: 20,
        baseSeed: 0x4e_4502,
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wagesCents: rng.int(0, 150_000_000),
          extraCents: rng.int(1, 20_000_000),
        }),
        check: ({ taxYear, filingStatus, roundingMode, wagesCents, extraCents }) => {
          const low = stateTax(wageReturn(state, taxYear, filingStatus, wagesCents, { roundingMode }));
          const high = stateTax(wageReturn(state, taxYear, filingStatus, wagesCents + extraCents, { roundingMode }));
          expect(high).toBeGreaterThanOrEqual(low);
        },
      });
    }
  });

  it("NE-3: U.S. Treasury interest never increases state tax", () => {
    for (const state of NORTHEAST.filter((s) => s !== "VT")) {
      runProperty({
        name: `NE-3 ${state} Treasury Exemption`,
        runs: 20,
        baseSeed: 0x4e_4503,
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.int(0, 180_000_000),
          treasuryCents: rng.int(1, 5_000_000),
        }),
        check: ({ taxYear, filingStatus, wagesCents, treasuryCents }) => {
          const plain = stateTax(wageReturn(state, taxYear, filingStatus, wagesCents));
          const exempt = stateTax(wageReturn(state, taxYear, filingStatus, wagesCents, { treasuryCents }));
          expect(exempt).toBe(plain);
        },
      });
    }
  });

  it("NE-4: Connecticut uses a 2% bottom bracket from 2024 and a 3% bottom bracket before that", () => {
    const agiByStatus: Record<FilingStatus, number> = {
      single: dollars(16_000),
      mfj: dollars(25_000),
      hoh: dollars(20_000),
      mfs: dollars(13_000),
    };
    for (const status of FILING_STATUSES) {
      const early = TAX_YEARS.filter((year) => year <= 2023).map((year) => stateTax(wageReturn("CT", year, status, agiByStatus[status])));
      const mid = TAX_YEARS.filter((year) => year === 2024 || year === 2025).map((year) =>
        stateTax(wageReturn("CT", year, status, agiByStatus[status])),
      );
      const ty2026 = stateTax(wageReturn("CT", 2026, status, agiByStatus[status]));
      expect(early).toEqual([775, 775]);
      expect(mid).toEqual([525, 525]);
      expect(ty2026).toBe(500);
      expect(mid[0]!).toBeLessThan(early[0]!);
      expect(ty2026).toBeLessThan(early[0]!);
    }
    for (const year of [2024, 2025] as const) {
      expect(stateTax(wageReturn("CT", year, "single", dollars(28_000)))).toBe(28_560);
      expect(stateTax(wageReturn("CT", year, "single", dollars(106_000)))).toBe(538_500);
    }
    expect(stateTax(wageReturn("CT", 2026, "single", dollars(28_000)))).toBe(28_400);
    expect(stateTax(wageReturn("CT", 2026, "single", dollars(106_000)))).toBe(538_500);
    for (const year of [2022, 2023] as const) {
      expect(stateTax(wageReturn("CT", year, "single", dollars(28_000)))).toBe(38_335);
      expect(stateTax(wageReturn("CT", year, "single", dollars(106_000)))).toBe(561_000);
    }
  });

  it("NE-5: Delaware allows a $110 personal credit per filer and $220 on a joint return", () => {
    for (const year of TAX_YEARS) {
      for (const status of ["single", "hoh", "mfs"] as const) {
        const result = calculateReturn(wageReturn("DE", year, status, dollars(13_250)));
        expect(result.state.lines.find((line) => line.label === "Personal credit")?.amountCents).toBe(11_000);
        expect(result.state.totalTaxCents).toBe(15_100);
      }
      const joint = calculateReturn(wageReturn("DE", year, "mfj", dollars(16_500)));
      expect(joint.state.lines.find((line) => line.label === "Personal credit")?.amountCents).toBe(22_000);
      expect(joint.state.totalTaxCents).toBe(4_100);
      const wiped = calculateReturn(wageReturn("DE", year, "single", dollars(6_250)));
      expect(wiped.state.totalTaxCents).toBe(0);
      expect(wiped.state.lines.find((line) => line.label === "Personal credit")?.amountCents).toBe(2_200);
    }
  });

  it("NE-6: the District of Columbia taxes income over $1,000,000 at 10.75%", () => {
    for (const year of TAX_YEARS) {
      for (const status of FILING_STATUSES) {
        const standard =
          year >= 2025
            ? { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 }[status]
            : FEDERAL_YEAR_TABLES[year].byStatus[status].standardDeductionCents;
        const atCap = stateTax(wageReturn("DC", year, status, standard + dollars(1_000_000)));
        const over = stateTax(wageReturn("DC", year, status, standard + dollars(1_000_100)));
        expect(atCap).toBe(9_152_500);
        expect(over - atCap).toBe(1_075);
      }
    }
  });

  it("NE-8: DC deductions stay fixed after federal changes", () => {
    expect(stateTax(wageReturn("DC", 2025, "single", 10_000_000))).toBe(562_600);
    for (const year of [2025, 2026] as const) {
      for (const status of FILING_STATUSES) {
        const expected = { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 }[status];
        const result = calculateReturn(wageReturn("DC", year, status, 10_000_000));
        expect(result.state.lines.find((line) => line.line === "2")?.amountCents).toBe(expected);
      }
    }
  });

  it("NE-9: Maine deduction phases out across years and filing statuses", () => {
    expect(calculateReturn(wageReturn("ME", 2025, "single", 18_000_000)).state.lines.find((line) => line.line === "2")?.amountCents).toBe(
      0,
    );
    const starts: Record<TaxYear, readonly [number, number, number]> = {
      2022: [8_585_000, 12_875_000, 17_170_000],
      2023: [9_150_000, 13_730_000, 18_305_000],
      2024: [9_715_000, 14_575_000, 19_430_000],
      2025: [10_000_000, 15_000_000, 20_005_000],
      2026: [10_225_000, 15_340_000, 20_455_000],
    };
    for (const year of TAX_YEARS)
      for (const status of FILING_STATUSES) {
        const index = status === "mfj" ? 2 : status === "hoh" ? 1 : 0;
        const start = starts[year][index]!;
        const width = [7_500_000, 11_250_000, 15_000_000][index]!;
        const deduction = (wages: number) =>
          calculateReturn(wageReturn("ME", year, status, wages)).state.lines.find((line) => line.line === "2")!.amountCents;
        const full = deduction(start);
        expect(full).toBeGreaterThan(0);
        expect(deduction(start + width / 2)).toBe(full / 2);
        expect(deduction(start + width)).toBe(0);
        expect(deduction(start + width + 100)).toBe(0);
      }
  });

  it("NE-10: Vermont minimum tax uses federal AGI for the gate", () => {
    expect(stateTax(wageReturn("VT", 2025, "single", 5_000_000, { treasuryCents: 35_000_000 }))).toBe(150_000);
    for (const year of TAX_YEARS)
      for (const status of FILING_STATUSES) {
        const tax = stateTax(wageReturn("VT", year, status, 5_000_000, { treasuryCents: 35_000_000 }));
        expect(tax).toBeGreaterThanOrEqual(150_000);
      }
  });

  it("NE-7: an omitted Box 15 does not assign withholding on a calculated northeast return", () => {
    for (const state of NORTHEAST) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: state satisfies StateCode,
        w2s: [
          {
            id: "w2",
            owner: "primary",
            employer: "Employer",
            box1WagesCents: dollars(80_000),
            box2FedWithheldCents: 0,
            box17StateWithheldCents: dollars(4_000),
          },
        ],
      });
      expect(result.state.withholdingCents).toBe(0);
    }
  });
});
