import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const TAX_YEARS: readonly TaxYear[] = [2024, 2025, 2026];
const NJ_SINGLE_EXEMPTION_CENTS = d(1_000);

type StructuredState = "NJ" | "PA";

interface StructuredCase {
  state: StructuredState;
  taxYear: TaxYear;
  entityType: "P" | "S";
  wagesCents: number;
  nonpassiveIncomeCents: number;
  nonpassiveLossCents: number;
  section179Cents: number;
  passiveIncomeCents: number;
  passiveLossCents: number;
  rentsCents: number;
  expensesCents: number;
}

function wageReturn(state: StructuredState, taxYear: TaxYear, wagesCents: number): TaxReturnInputDraft {
  return {
    taxYear,
    state,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [
      {
        id: "w-1",
        owner: "primary",
        employer: "Synthetic Employer",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
  };
}

function structuredReturn(
  state: StructuredState,
  taxYear: TaxYear,
  wagesCents: number,
  c: {
    entityType?: "P" | "S";
    nonpassiveIncomeCents: number;
    nonpassiveLossCents: number;
    section179Cents: number;
    passiveIncomeCents: number;
    passiveLossCents: number;
    rentsCents: number;
    expensesCents: number;
  },
): TaxReturnInputDraft {
  return {
    ...wageReturn(state, taxYear, wagesCents),
    k1s: [
      {
        id: "k1-1",
        entityName: c.entityType === "S" ? "Synthetic S Corporation" : "Synthetic Partners LP",
        entityType: c.entityType ?? "P",
        nonpassiveIncomeCents: c.nonpassiveIncomeCents,
        nonpassiveLossCents: c.nonpassiveLossCents,
        section179Cents: c.section179Cents,
        passiveIncomeCents: c.passiveIncomeCents,
        passiveLossCents: c.passiveLossCents,
      },
    ],
    scheduleEProperties: [{ id: "rental-1", name: "Synthetic Rental", rentsReceivedCents: c.rentsCents, insuranceCents: c.expensesCents }],
  };
}

function k1NetOracle(c: StructuredCase): number {
  return c.nonpassiveIncomeCents - c.nonpassiveLossCents - c.section179Cents + c.passiveIncomeCents - c.passiveLossCents;
}

function rentalNetOracle(c: StructuredCase): number {
  return c.rentsCents - c.expensesCents;
}

function stateGrossContributionOracle(c: StructuredCase): number {
  return Math.max(0, k1NetOracle(c)) + Math.max(0, rentalNetOracle(c));
}

function paFlatTaxOracle(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  return Math.floor((taxableCents * 307 + 5_000) / 10_000);
}

function lineAmount(result: ReturnType<typeof calculateReturn>, line: string): number | undefined {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

function generateCase(rng: SeededRng): StructuredCase {
  return {
    state: rng.pick(["NJ", "PA"] as const),
    taxYear: rng.pick(TAX_YEARS),
    entityType: rng.pick(["P", "S"] as const),
    wagesCents: rng.cents(40_000, 120_000),
    nonpassiveIncomeCents: rng.cents(0, 20_000),
    nonpassiveLossCents: rng.cents(0, 15_000),
    section179Cents: rng.cents(0, 5_000),
    passiveIncomeCents: rng.cents(0, 10_000),
    passiveLossCents: rng.cents(0, 10_000),
    rentsCents: rng.cents(0, 30_000),
    expensesCents: rng.cents(0, 30_000),
  };
}

describe("NJ and PA structured Schedule E K-1 and rental parity", () => {
  it("includes structured K-1 ordinary income and rental net income with separate class loss floors", () => {
    runProperty({
      name: "NJ and PA structured Schedule E class parity",
      runs: 60,
      baseSeed: 0x4e4a_5041,
      generate: generateCase,
      check: (c) => {
        const structured = calculateReturn(structuredReturn(c.state, c.taxYear, c.wagesCents, c));
        expect(structured.invariants).toEqual([]);
        const contribution = stateGrossContributionOracle(c);
        const scalar = calculateReturn({ ...wageReturn(c.state, c.taxYear, c.wagesCents), scheduleEOrdinaryIncomeCents: contribution });
        expect(scalar.invariants).toEqual([]);
        expect(structured.state.taxableIncomeCents).toBe(scalar.state.taxableIncomeCents);
        expect(structured.state.totalTaxCents).toBe(scalar.state.totalTaxCents);
        if (c.state === "NJ") {
          const expectedGross = c.wagesCents + contribution;
          expect(lineAmount(structured, "29")).toBe(expectedGross);
          expect(lineAmount(structured, "42")).toBe(expectedGross - NJ_SINGLE_EXEMPTION_CENTS);
          expect(lineAmount(scalar, "29")).toBe(expectedGross);
          expect(lineAmount(scalar, "42")).toBe(expectedGross - NJ_SINGLE_EXEMPTION_CENTS);
        } else {
          const expectedTaxable = c.wagesCents + contribution;
          expect(lineAmount(structured, "6")).toBe(contribution);
          expect(lineAmount(structured, "11")).toBe(expectedTaxable);
          expect(lineAmount(scalar, "6")).toBe(contribution);
          expect(lineAmount(scalar, "11")).toBe(expectedTaxable);
          expect(structured.state.totalTaxCents).toBe(paFlatTaxOracle(expectedTaxable));
        }
      },
    });
  });

  it("does not let a structured rental loss offset K-1 income or wages", () => {
    for (const state of ["NJ", "PA"] as const) {
      const result = calculateReturn(
        structuredReturn(state, 2025, d(90_000), {
          nonpassiveIncomeCents: d(12_000),
          nonpassiveLossCents: 0,
          section179Cents: 0,
          passiveIncomeCents: 0,
          passiveLossCents: 0,
          rentsCents: d(5_000),
          expensesCents: d(13_000),
        }),
      );
      expect(result.invariants).toEqual([]);
      if (state === "NJ") {
        expect(lineAmount(result, "29")).toBe(d(102_000));
        expect(lineAmount(result, "42")).toBe(d(101_000));
      } else {
        expect(lineAmount(result, "6")).toBe(d(12_000));
        expect(lineAmount(result, "11")).toBe(d(102_000));
        expect(result.state.totalTaxCents).toBe(paFlatTaxOracle(d(102_000)));
      }
    }
  });

  it("does not let a structured K-1 loss offset rental income or wages", () => {
    for (const state of ["NJ", "PA"] as const) {
      const result = calculateReturn(
        structuredReturn(state, 2025, d(90_000), {
          nonpassiveIncomeCents: d(4_000),
          nonpassiveLossCents: d(9_000),
          section179Cents: d(1_000),
          passiveIncomeCents: 0,
          passiveLossCents: d(2_000),
          rentsCents: d(14_000),
          expensesCents: d(2_000),
        }),
      );
      expect(result.invariants).toEqual([]);
      if (state === "NJ") {
        expect(lineAmount(result, "29")).toBe(d(102_000));
        expect(lineAmount(result, "42")).toBe(d(101_000));
      } else {
        expect(lineAmount(result, "6")).toBe(d(12_000));
        expect(lineAmount(result, "11")).toBe(d(102_000));
        expect(result.state.totalTaxCents).toBe(paFlatTaxOracle(d(102_000)));
      }
    }
  });

  it("floors NJ partnership and S corporation K-1 classes independently while PA nets them together", () => {
    const cases = [
      { partnershipIncome: 0, partnershipLoss: d(10_000), sCorpIncome: d(16_000), sCorpLoss: 0 },
      { partnershipIncome: d(16_000), partnershipLoss: 0, sCorpIncome: 0, sCorpLoss: d(10_000) },
    ];
    for (const state of ["NJ", "PA"] as const) {
      for (const c of cases) {
        const result = calculateReturn({
          ...wageReturn(state, 2025, d(90_000)),
          k1s: [
            {
              id: "k1-p",
              entityName: "Synthetic Partners LP",
              entityType: "P",
              nonpassiveIncomeCents: c.partnershipIncome,
              nonpassiveLossCents: c.partnershipLoss,
            },
            {
              id: "k1-s",
              entityName: "Synthetic S Corporation",
              entityType: "S",
              nonpassiveIncomeCents: c.sCorpIncome,
              nonpassiveLossCents: c.sCorpLoss,
            },
          ],
        });
        expect(result.invariants).toEqual([]);
        const partnershipNet = c.partnershipIncome - c.partnershipLoss;
        const sCorpNet = c.sCorpIncome - c.sCorpLoss;
        if (state === "NJ") {
          const njContribution = Math.max(0, partnershipNet) + Math.max(0, sCorpNet);
          expect(njContribution).toBe(d(16_000));
          expect(lineAmount(result, "29")).toBe(d(90_000) + njContribution);
          expect(lineAmount(result, "42")).toBe(d(90_000) + njContribution - NJ_SINGLE_EXEMPTION_CENTS);
        } else {
          const paContribution = Math.max(0, partnershipNet + sCorpNet);
          expect(paContribution).toBe(d(6_000));
          expect(lineAmount(result, "6")).toBe(paContribution);
          expect(lineAmount(result, "11")).toBe(d(90_000) + paContribution);
          expect(result.state.totalTaxCents).toBe(paFlatTaxOracle(d(90_000) + paContribution));
        }
      }
    }
  });

  it("keeps scalar Schedule E and structured Schedule E amounts additive without double-counting either once", () => {
    for (const state of ["NJ", "PA"] as const) {
      const result = calculateReturn({
        ...structuredReturn(state, 2025, d(80_000), {
          nonpassiveIncomeCents: d(3_000),
          nonpassiveLossCents: 0,
          section179Cents: 0,
          passiveIncomeCents: 0,
          passiveLossCents: 0,
          rentsCents: d(2_500),
          expensesCents: d(500),
        }),
        scheduleEOrdinaryIncomeCents: d(5_000),
      });
      expect(result.invariants).toEqual([]);
      if (state === "NJ") {
        expect(lineAmount(result, "29")).toBe(d(90_000));
        expect(lineAmount(result, "42")).toBe(d(89_000));
      } else {
        expect(lineAmount(result, "6")).toBe(d(10_000));
        expect(lineAmount(result, "11")).toBe(d(90_000));
        expect(result.state.totalTaxCents).toBe(paFlatTaxOracle(d(90_000)));
      }
    }
  });

  it("preserves scalar-only Schedule E behavior for both states", () => {
    for (const state of ["NJ", "PA"] as const) {
      const scalar = calculateReturn({ ...wageReturn(state, 2025, d(80_000)), scheduleEOrdinaryIncomeCents: d(7_000) });
      expect(scalar.invariants).toEqual([]);
      if (state === "NJ") {
        expect(lineAmount(scalar, "29")).toBe(d(87_000));
        expect(lineAmount(scalar, "42")).toBe(d(86_000));
      } else {
        expect(lineAmount(scalar, "6")).toBe(d(7_000));
        expect(lineAmount(scalar, "11")).toBe(d(87_000));
        expect(scalar.state.totalTaxCents).toBe(paFlatTaxOracle(d(87_000)));
      }
    }
  });
});
