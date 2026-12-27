import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { CA_540_S_FIELDS, mapCaScheduleSFields } from "../../../src/export/states/ca-schedule-s-field-map.js";
import { mapCa540Fields, mapCa540NrFields } from "../../../src/export/states/state-field-maps.js";
import { d } from "../../../src/tax/core/params-years.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { testWithOfficialForms } from "../../helpers/official-forms.js";
import { runProperty } from "../../helpers/property-harness.js";

type Status = "single" | "mfs" | "mfj" | "hoh";
type Claim = NonNullable<TaxReturnInputDraft["caRentersCredit"]>;

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const PRINTED_LIMITS: Record<TaxYear, readonly [number, number]> = {
  2022: [49_220, 98_440],
  2023: [50_746, 101_492],
  2024: [52_421, 104_842],
  2025: [53_994, 107_988],
  2026: [55_830, 111_660],
};
const PRINTED_540NR_CHART: ReadonlyArray<readonly [number, number, number]> = [
  [6, 30, 60],
  [7, 35, 70],
  [8, 40, 80],
  [9, 45, 90],
  [10, 50, 100],
  [11, 55, 110],
];

const draft = (taxYear: TaxYear, status: Status, wages: number, claim?: Claim, extra: Partial<TaxReturnInputDraft> = {}) =>
  ({
    taxYear,
    filingStatus: status,
    state: "CA",
    roundingMode: "wholeDollar",
    primaryAge: 40,
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "E",
        state: "CA",
        box1WagesCents: d(wages),
        box2FedWithheldCents: 0,
        box16StateWagesCents: d(wages),
      },
    ],
    ...(claim && { caRentersCredit: claim }),
    ...extra,
  }) satisfies TaxReturnInputDraft;

const resident = (input: TaxReturnInputDraft) => {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const line = (id: string) => (result.state.lines.find((row) => row.line === id)?.amountCents ?? 0) / 100;
  return { result, line, tax: result.state.totalTaxCents / 100 };
};

const partYear = (input: TaxReturnInputDraft, months: number, residency: "part_year" | "nonresident" = "part_year") => {
  const result = calculateReturn({
    ...input,
    partYearStates: [{ state: "CA", residency, apportionmentRatio: 0.75, ...(residency === "part_year" && { residentMonths: months }) }],
  });
  const row = result.stateReturns?.find((entry) => entry.code === "CA");
  if (!row) throw new Error("Missing California return");
  return { result, row, credit: (row.lines.find((entry) => entry.line === "61")?.amountCents ?? 0) / 100 };
};

describe("CA nonrefundable renter's credit, Form 540 line 46", () => {
  it("property: allows $60 or $120 through each year's printed AGI limit and nothing one dollar above it", () => {
    runProperty({
      name: "CA renter's credit AGI limit",
      runs: 40,
      baseSeed: 0x5400_0046,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(["single", "mfs", "mfj", "hoh"] as const),
        months: rng.int(6, 12),
        below: rng.pick([0, rng.int(0, 9_000)]),
      }),
      check: ({ year, status, months, below }) => {
        const larger = status === "mfj" || status === "hoh";
        const limit = PRINTED_LIMITS[year][larger ? 1 : 0];
        const claim = { fullMonthsRented: months };
        const wages = limit - below;
        const claimed = resident(draft(year, status, wages, claim));
        expect(claimed.line("46")).toBe(larger ? 120 : 60);
        expect(resident(draft(year, status, wages)).tax - claimed.tax).toBe(larger ? 120 : 60);
        expect(resident(draft(year, status, limit + 1, claim)).line("46")).toBe(0);
        expect(claimed.result.state.warnings.some((row) => row.code === "CA_RENTERS_CREDIT_2026_AMOUNT_REVIEW")).toBe(year === 2026);
      },
    });
  });

  it("follows the qualification record for short rentals, exempt property, dependents and homeowner's exemptions", () => {
    const credit = (status: Status, claim: Partial<Claim>, extra: Partial<TaxReturnInputDraft> = {}) =>
      resident(draft(2025, status, 48_000, { fullMonthsRented: 12, ...claim }, extra)).line("46");
    expect(credit("single", { fullMonthsRented: 5 })).toBe(0);
    expect(credit("single", { rentalExemptFromPropertyTax: true })).toBe(0);
    expect(credit("single", { livedWithPersonClaimingYou: true }, { primaryClaimable: true })).toBe(0);
    expect(credit("single", {}, { primaryClaimable: true })).toBe(60);
    expect(credit("single", { homeownersExemption: "taxpayer" })).toBe(0);
    expect(credit("mfs", { homeownersExemption: "taxpayer", spousesLivedApartAllYear: true })).toBe(0);
    expect(credit("mfs", { homeownersExemption: "spouse" })).toBe(0);
    expect(credit("mfs", { homeownersExemption: "spouse", spousesLivedApartAllYear: true })).toBe(60);
    expect(credit("mfs", { claimsBothSpousesShare: true })).toBe(120);
    expect(credit("mfs", { claimsBothSpousesShare: true, spousesLivedApartAllYear: true })).toBe(60);
    expect(credit("mfj", { homeownersExemption: "both", spousesLivedApartAllYear: true })).toBe(0);
    expect(credit("mfj", { homeownersExemption: "spouse" })).toBe(0);
    expect(credit("mfj", { homeownersExemption: "spouse", spousesLivedApartAllYear: true })).toBe(60);
    expect(credit("mfj", { homeownersExemption: "taxpayer", spousesLivedApartAllYear: true })).toBe(60);
  });

  it("is nonrefundable but may take regular tax below tentative minimum tax", () => {
    const small = resident(draft(2025, "single", 21_000, { fullMonthsRented: 12 }));
    expect(small.line("46")).toBe(small.line("31") - small.line("32"));
    expect(small.line("46")).toBeLessThan(60);
    expect(small.line("64")).toBe(0);
    const iso = { isoBargainElementCents: d(200_000) };
    const claimed = resident(draft(2025, "single", 50_000, { fullMonthsRented: 12 }, iso));
    expect(claimed.line("61")).toBeGreaterThan(0);
    expect(resident(draft(2025, "single", 50_000, undefined, iso)).tax - claimed.tax).toBe(60);
  });
});

describe("CA nonrefundable renter's credit, Form 540NR line 61", () => {
  it("matches the printed month chart without the 540NR percentage and denies nonresidents", () => {
    for (const [months, smaller, larger] of PRINTED_540NR_CHART) {
      expect(partYear(draft(2023, "single", 45_000, { fullMonthsRented: months }), months).credit).toBe(smaller);
      expect(partYear(draft(2023, "hoh", 80_000, { fullMonthsRented: months }), months).credit).toBe(larger);
      expect(partYear(draft(2023, "mfj", 95_000, { fullMonthsRented: 12 }), months).credit).toBe(larger);
    }
    expect(partYear(draft(2023, "single", 45_000, { fullMonthsRented: 5 }), 9).credit).toBe(0);
    expect(partYear(draft(2023, "single", 45_000, { fullMonthsRented: 12 }), 5).credit).toBe(0);
    expect(partYear(draft(2023, "single", 45_000, { fullMonthsRented: 12 }), 12, "nonresident").credit).toBe(0);
  });
});

describe("CA part-year renter's credit and move dates", () => {
  const credit = (entry: { startDate?: string; endDate?: string; residentDays?: number }, fullMonthsRented = 12) => {
    const result = calculateReturn({
      ...draft(2025, "single", 45_000, { fullMonthsRented }),
      partYearStates: [{ state: "CA", residency: "part_year", apportionmentRatio: 0.75, ...entry }],
    });
    const row = result.stateReturns?.find((state) => state.code === "CA");
    if (!row) throw new Error("Missing California return");
    return (row.lines.find((entryLine) => entryLine.line === "61")?.amountCents ?? 0) / 100;
  };

  it("counts only full calendar months of California residence", () => {
    expect(credit({ startDate: "2025-09-01", endDate: "2025-12-31" }, 6)).toBe(0);
    expect(credit({ startDate: "2025-07-01", endDate: "2025-12-31" })).toBe(30);
    expect(credit({ startDate: "2025-07-02", endDate: "2025-12-31" })).toBe(0);
    expect(credit({ startDate: "2025-01-01", endDate: "2025-08-31" })).toBe(40);
    expect(credit({ residentDays: 122 }, 6)).toBe(0);
    expect(credit({ residentDays: 273 })).toBe(45);
  });
});

describe("CA other state tax credit limit, Schedule S line 2", () => {
  it("prints Form 540 line 48, after the renter's credit, as the tax the credit is limited to", () => {
    const input = draft(
      2025,
      "single",
      50_000,
      { fullMonthsRented: 12 },
      {
        partYearStates: [
          { state: "CA", residency: "full_year" },
          {
            state: "NY",
            residency: "nonresident",
            stateSourceIncomeCents: d(50_000),
            doubleTaxedIncomeCents: d(50_000),
            actualOtherStateTaxPaidCents: d(5_000),
          },
        ],
      },
    );
    const result = calculateReturn(input);
    const row = result.stateReturns?.find((entry) => entry.code === "CA");
    if (!row) throw new Error("Missing California return");
    const line = (id: string) => (row.lines.find((entry) => entry.line === id)?.amountCents ?? 0) / 100;
    const printed = mapCaScheduleSFields(input, row, result, { state: "CA", residency: "full_year" }).text;
    expect(line("46")).toBe(60);
    expect(printed[CA_540_S_FIELDS.caTaxLiability]).toBe(String(line("31") - line("32") - 60));
    expect(printed[CA_540_S_FIELDS.credit]).toBe(printed[CA_540_S_FIELDS.caTaxLiability]);
  });

  it("never offsets California alternative minimum tax", () => {
    const taxed = (iso: number) => {
      const result = calculateReturn(
        draft(2025, "single", 150_000, undefined, {
          isoBargainElementCents: d(iso),
          partYearStates: [
            { state: "CA", residency: "full_year" },
            {
              state: "NY",
              residency: "nonresident",
              stateSourceIncomeCents: d(150_000),
              doubleTaxedIncomeCents: d(150_000),
              actualOtherStateTaxPaidCents: d(40_000),
            },
          ],
        }),
      );
      const row = result.stateReturns?.find((entry) => entry.code === "CA");
      const line = (id: string) => row?.lines.find((entry) => entry.line === id)?.amountCents ?? 0;
      return {
        regular: line("31") - line("32"),
        amt: line("61"),
        credit: row?.otherStateTaxCreditCents ?? 0,
        tax: row?.totalTaxCents ?? 0,
      };
    };
    const withAmt = taxed(300_000);
    expect(withAmt.amt).toBeGreaterThan(0);
    expect(withAmt.credit).toBe(withAmt.regular);
    expect(withAmt.credit).toBe(taxed(0).credit);
    expect(withAmt.tax).toBe(withAmt.amt);
  });
});

describe("CA renter's credit on the official PDFs", () => {
  const fullYear = draft(2025, "single", 50_000, { fullMonthsRented: 12 });

  it("fills the renter's credit, total credits and tax after credits", () => {
    const { result, line } = resident(fullYear);
    const text = mapCa540Fields(fullYear, result.state, result).text;
    expect(["540_form_3004", "540_form_3005", "540_form_3006"].map((field) => text[field])).toEqual([
      "60",
      "60",
      String(line("31") - line("32") - 60),
    ]);
    const input = draft(2025, "single", 50_000, { fullMonthsRented: 9 });
    const { result: nrResult, row } = partYear(input, 9);
    const nrText = mapCa540NrFields(TaxReturnInputSchema.parse(input), row, nrResult).text;
    expect([nrText["540NR_form_3008"], nrText["540NR_form_3009"]]).toEqual(["45", "45"]);
  });

  testWithOfficialForms("places the renter's credit box directly above total credits on both templates", async () => {
    for (const [template, rent, total] of [
      ["ca_540", "540_form_3004", "540_form_3005"],
      ["ca_540nr", "540NR_form_3008", "540NR_form_3009"],
    ] as const) {
      const doc = await PDFDocument.load(readFileSync(resolve(process.cwd(), `assets/forms/2025/states/${template}.pdf`)));
      const boxes = doc
        .getForm()
        .getFields()
        .map((field) => ({ name: field.getName(), ...field.acroField.getWidgets()[0]?.getRectangle() }));
      const totalBox = boxes.find((box) => box.name === total);
      const rentBox = boxes.find((box) => box.name === rent);
      expect(rentBox?.x).toBeCloseTo(totalBox?.x ?? -1, 0);
      expect(rentBox?.width).toBeCloseTo(totalBox?.width ?? -1, 0);
      const gap = (rentBox?.y ?? 0) - (totalBox?.y ?? 0);
      expect(gap).toBeGreaterThan(5);
      expect(gap).toBeLessThan(40);
    }
  });
});
