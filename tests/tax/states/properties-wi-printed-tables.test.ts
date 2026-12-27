import { describe, expect, it } from "vitest";
import { mapWiForm1Fields, WI_FORM1_FIELDS } from "../../../src/export/states/wi-mn-field-maps.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const d = (dollars: number): number => Math.round(dollars * 100);

function wageDraft(taxYear: TaxYear, filingStatus: FilingStatus, dollars: number, primaryAge = 40): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    primaryAge,
    state: "WI",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        state: "WI",
        box1WagesCents: d(dollars),
        box2FedWithheldCents: 0,
        box16StateWagesCents: d(dollars),
      },
    ],
  };
}

function form1(taxYear: TaxYear, filingStatus: FilingStatus, dollars: number, primaryAge = 40) {
  const input = wageDraft(taxYear, filingStatus, dollars, primaryAge);
  const result = calculateReturn(input);
  const text = mapWiForm1Fields(input, result.state, result).text;
  return {
    deduction: Number(text[WI_FORM1_FIELDS.standardDeduction]),
    taxable: Number(text[WI_FORM1_FIELDS.taxableIncome]),
    tax: Number(text[WI_FORM1_FIELDS.tax]),
    totalTaxCents: result.state.totalTaxCents,
  };
}

function taxOnTaxableIncome(taxYear: TaxYear, filingStatus: FilingStatus, taxable: number): number {
  for (const primaryAge of [40, 65]) {
    let below = 0;
    let atLeast = 200_000;
    while (atLeast - below > 1) {
      const middle = Math.floor((below + atLeast) / 2);
      if (form1(taxYear, filingStatus, middle, primaryAge).taxable >= taxable) atLeast = middle;
      else below = middle;
    }
    const filed = form1(taxYear, filingStatus, atLeast, primaryAge);
    if (filed.taxable === taxable) return filed.tax;
  }
  throw new Error(`No wages give Wisconsin taxable income of ${taxable}`);
}

describe("Wisconsin printed tables in the 2022-2026 Form 1 instructions", () => {
  it("reads line 8 from the Standard Deduction Table rows", () => {
    const rows: readonly (readonly [TaxYear, number, readonly [number, number, number, number]])[] = [
      [2022, 11_500, [11_790, 21_820, 10_348, 15_230]],
      [2022, 42_499, [8_759, 18_313, 4_316, 9_543]],
      [2022, 134_500, [0, 34, 0, 0]],
      [2022, 134_845, [0, 0, 0, 0]],
      [2023, 12_599, [12_760, 23_620, 11_181, 16_480]],
      [2023, 60_000, [7_738, 16_955, 1_796, 7_738]],
      [2024, 13_000, [13_230, 24_490, 11_592, 17_090]],
      [2024, 60_499, [8_288, 18_017, 2_297, 8_288]],
      [2025, 13_390, [13_560, 25_110, 11_919, 17_520]],
      [2025, 30_000, [12_276, 24_707, 8_595, 15_111]],
      [2025, 73_000, [7_116, 16_202, 91, 7_116]],
      [2025, 50_000, [9_876, 20_751, 4_640, 10_608]],
      [2025, 72_500, [7_176, 16_301, 190, 7_176]],
      [2025, 155_000, [0, 17, 0, 0]],
      [2026, 13_778, [13_960, 25_840, 12_280, 18_030]],
      [2026, 13_779, [13_960, 25_840, 12_258, 18_030]],
      [2026, 60_000, [9_144, 19_667, 3_089, 9_144]],
      [2026, 132_500, [444, 5_328, 0, 444]],
    ];
    for (const [taxYear, income, amounts] of rows) {
      STATUSES.forEach((status, index) => {
        expect([taxYear, income, status, form1(taxYear, status, income).deduction]).toEqual([taxYear, income, status, amounts[index]]);
      });
    }
  });

  it("matches the Smiths' joint return example in the Tax Table instructions", () => {
    for (const [taxYear, tax] of [
      [2022, 1_143],
      [2025, 1_084],
      [2026, 1_079],
    ] as const) {
      expect(taxOnTaxableIncome(taxYear, "mfj", 28_653)).toBe(tax);
    }
  });

  it("reads line 12 from published Tax Table rows below $100,000", () => {
    const rows: readonly (readonly [TaxYear, number, number, number, number])[] = [
      [2022, 11_050, 391, 391, 419],
      [2022, 17_099, 651, 604, 699],
      [2022, 28_999, 1_227, 1_157, 1_329],
      [2025, 19, 0, 0, 0],
      [2025, 20, 1, 1, 1],
      [2025, 99, 2, 2, 2],
      [2025, 100, 5, 5, 5],
      [2025, 9_900, 348, 348, 350],
      [2025, 16_700, 605, 586, 649],
      [2025, 28_500, 1_124, 1_080, 1_168],
      [2025, 44_600, 1_832, 1_788, 1_975],
      [2024, 34_200, 1_429, 1_335, 1_557],
      [2023, 40_300, 1_766, 1_641, 1_890],
      [2022, 75_100, 3_675, 3_573, 3_778],
      [2026, 28_999, 1_138, 1_092, 1_183],
    ];
    for (const [taxYear, taxable, single, mfj, mfs] of rows) {
      const amounts = { single, mfj, mfs };
      for (const status of ["single", "mfj", "mfs"] as const) {
        const tax = taxOnTaxableIncome(taxYear, status, taxable);
        expect([taxYear, taxable, status, tax]).toEqual([taxYear, taxable, status, amounts[status]]);
      }
    }
  });

  it("keeps deduction rows $500 wide, tax rows $100 wide, and the worksheet at $100,000 and above", () => {
    runProperty({
      name: "Wisconsin table rows",
      runs: 120,
      baseSeed: 0x57_49_02,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), filingStatus: rng.pick(STATUSES), row: rng.int(40, 260), offset: rng.int(0, 499) }),
      check: ({ taxYear, filingStatus, row, offset }) => {
        const first = form1(taxYear, filingStatus, row * 500);
        const inside = form1(taxYear, filingStatus, row * 500 + offset);
        expect(inside.deduction).toBe(first.deduction);
        if (inside.taxable < 100_000) {
          const base = Math.floor(inside.taxable / 100) * 100;
          expect(form1(taxYear, filingStatus, row * 500 + offset).tax).toBe(inside.tax);
          if (base >= first.taxable) {
            expect(form1(taxYear, filingStatus, row * 500 + (base - first.taxable)).tax).toBe(inside.tax);
          }
        }
        expect(inside.totalTaxCents).toBe(d(inside.tax));
      },
    });
  });
});
