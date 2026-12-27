import { describe, expect, it } from "vitest";
import { IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type State = "IL" | "PA" | "OH" | "MI" | "CA";

const wage = (state: State, dollars: number, owner: "primary" | "spouse" = "primary") => ({
  id: `w-${owner}`,
  owner,
  employer: "Synthetic Employer",
  state,
  box1WagesCents: dollars * 100,
  box2FedWithheldCents: 0,
});

function exportState(state: State, extra: Partial<TaxReturnInputDraft>) {
  const draft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar", state, ...extra });
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  const plan = planStatePdfExports(draft, result).find((entry) => entry.code === state);
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error(`Missing PDF spec for ${state}`);
  const stateReturn = result.stateReturns?.find((row) => row.code === state) ?? result.state;
  const mapped = spec.mapFields(draft, stateReturn, result, plan.residency);
  reconcileStateReadback(spec, mapped, draft, stateReturn, result, plan.residency);
  return { result, text: mapped.text, checkboxes: mapped.checkboxes, warnings: mapped.warnings };
}

const dollars = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");
const ohioNonbusinessTax2025 = (taxable: number): number =>
  taxable <= 26_050 ? 0 : taxable <= 100_000 ? 342 + (taxable - 26_050) * 0.0275 : 2_394.32 + (taxable - 100_000) * 0.03125;

describe("Ohio IT 1040 lines 6 through 10", () => {
  it("property: Lines 8a, 8b, and 9 show tax before credits, business tax, and nonrefundable credits separately", () => {
    runProperty({
      name: "OH_IT1040_GROSS_TAX_AND_CREDITS",
      runs: 40,
      baseSeed: 0x4f48_0701,
      generate: (rng) => ({
        primary: rng.int(30_000, 120_000),
        spouse: rng.int(1_000, 90_000),
        scheduleE: rng.pick([0, 60_000, 320_000]),
        farm: rng.pick([0, 40_000]),
      }),
      check: ({ primary, spouse, scheduleE, farm }) => {
        const { text, warnings } = exportState("OH", {
          filingStatus: "mfj",
          w2s: [wage("OH", primary), wage("OH", spouse, "spouse")],
          ...(scheduleE > 0
            ? {
                k1s: [{ id: "k", entityType: "S" as const, entityName: "Synthetic S", nonpassiveIncomeCents: scheduleE * 100 }],
                ohioScheduleEBusinessCents: scheduleE * 100,
              }
            : {}),
          ...(farm > 0 ? { scheduleF: { raisedProductsSalesCents: farm * 100 } } : {}),
        });
        const excess = Math.max(0, scheduleE + farm - 250_000);
        const taxable = dollars(text, OH_IT1040_FIELDS.taxableIncome);
        expect(dollars(text, OH_IT1040_FIELDS.businessIncome)).toBe(Math.min(excess, taxable));
        expect(dollars(text, OH_IT1040_FIELDS.businessTax)).toBe(Math.round(Math.min(excess, taxable) * 0.03));
        const nonbusiness = dollars(text, OH_IT1040_FIELDS.nonbusinessIncome);
        expect(Math.abs(dollars(text, OH_IT1040_FIELDS.nonbusinessTax) - ohioNonbusinessTax2025(nonbusiness))).toBeLessThanOrEqual(1);
        expect(dollars(text, OH_IT1040_FIELDS.creditsLine9)).toBeGreaterThan(0);
        expect(dollars(text, OH_IT1040_FIELDS.schedCTotalNonrefCredits)).toBe(dollars(text, OH_IT1040_FIELDS.creditsLine9));
        expect(dollars(text, OH_IT1040_FIELDS.taxBeforeCredits) - dollars(text, OH_IT1040_FIELDS.creditsLine9)).toBe(
          dollars(text, OH_IT1040_FIELDS.taxAfterCredits),
        );
        expect(warnings.some((warning) => warning.startsWith("OH_NONREFUNDABLE_CREDITS_DETAIL:"))).toBe(true);
        expect(warnings.some((warning) => warning.startsWith("OH_SCHEDULE_IT_BUS_REQUIRED:"))).toBe(scheduleE + farm > 0);
      },
    });
  });

  it("keeps the joint filing credit beside a resident credit when payments are present or absent", () => {
    for (const withheld of [0, 90_000]) {
      const { text, warnings } = exportState("OH", {
        filingStatus: "mfj",
        w2s: [
          { ...wage("OH", 40_000), box17StateWithheldCents: withheld },
          { ...wage("CA", 50_000, "spouse"), box16StateWagesCents: 5_000_000 },
        ],
        partYearStates: [
          { state: "OH", residency: "full_year" },
          {
            state: "CA",
            residency: "nonresident",
            stateSourceIncomeCents: 5_000_000,
            doubleTaxedIncomeCents: 5_000_000,
            actualOtherStateTaxPaidCents: 60_000,
          },
        ],
      });
      expect(text[OH_IT1040_FIELDS.taxBeforeCredits]).toBe("1996");
      expect(text[OH_IT1040_FIELDS.schedCResidentCredit]).toBe("600");
      expect(text[OH_IT1040_FIELDS.creditsLine9]).toBe("700");
      expect(text[OH_IT1040_FIELDS.schedCTotalNonrefCredits]).toBe("700");
      expect(text[OH_IT1040_FIELDS.taxAfterCredits]).toBe("1296");
      expect(warnings.some((warning) => warning.startsWith("OH_NONREFUNDABLE_CREDITS_DETAIL:"))).toBe(true);
    }
  });
});

describe("income lines when deductions fall below the exemption", () => {
  it("Ohio IT 1040 Line 3 is $1,750 after $8,250 of medical deductions on $10,000 of wages", () => {
    const { text } = exportState("OH", { w2s: [wage("OH", 10_000)], scheduleA: { medicalExpensesCents: 900_000 } });
    expect(text[OH_IT1040_FIELDS.deductions]).toBe("8250");
    expect(text[OH_IT1040_FIELDS.ohioAgi]).toBe("1750");
    expect(text[OH_IT1040_FIELDS.exemption]).toBe("2400");
    expect(text[OH_IT1040_FIELDS.taxableIncome]).toBe("0");
  });

  it("property: Ohio Line 3 and Michigan Line 14 are income less deductions, never the exemption added back", () => {
    runProperty({
      name: "OH_MI_INCOME_BELOW_EXEMPTION",
      runs: 40,
      baseSeed: 0x4f48_0702,
      generate: (rng) => ({ wages: rng.int(500, 30_000), medical: rng.int(0, 20_000), treasury: rng.int(0, 9_000) }),
      check: ({ wages, medical, treasury }) => {
        const income = {
          form1099Ints: [{ id: "i", payer: "Synthetic Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasury * 100 }],
          scheduleA: { medicalExpensesCents: medical * 100 },
        };
        const agi = wages + treasury;
        const ohio = exportState("OH", { w2s: [wage("OH", wages)], ...income }).text;
        const care = Math.max(0, medical - Math.round(agi * 0.075));
        expect(dollars(ohio, OH_IT1040_FIELDS.ohioAgi)).toBe(Math.max(0, wages - care));
        expect(dollars(ohio, OH_IT1040_FIELDS.deductions)).toBe(agi - Math.max(0, wages - care));
        const michigan = exportState("MI", { w2s: [wage("MI", wages)], ...income }).text;
        expect(dollars(michigan, MI_1040_FIELDS.incomeSubjectToTax)).toBe(wages);
        expect(dollars(michigan, MI_1040_FIELDS.subtractions)).toBe(treasury);
      },
    });
  });
});

describe("Pennsylvania, Michigan, and Illinois exemption and deduction lines", () => {
  it("PA-40 Line 9 stays before deductions and Line 11 is after them", () => {
    const { text, warnings } = exportState("PA", { w2s: [wage("PA", 60_000)], studentLoanInterest: { interestPaidCents: 250_000 } });
    expect(text[PA_40_FIELDS.totalTaxable]).toBe("60000");
    expect(text[PA_40_FIELDS.adjustedTaxable]).toBe("57500");
    expect(text[PA_40_FIELDS.taxLiability]).toBe("1765");
    expect(warnings.some((warning) => warning.startsWith("PA_OTHER_DEDUCTIONS_MANUAL_LINE:"))).toBe(true);
  });

  it("MI-1040 shows no personal exemption and a $1,500 allowance for a claimable filer", () => {
    const { text, checkboxes, warnings } = exportState("MI", { primaryClaimable: true, w2s: [wage("MI", 20_000)] });
    expect(text[MI_1040_FIELDS.exemptionCount]).toBe("0");
    expect(text[MI_1040_FIELDS.exemptionAmount]).toBe("0");
    expect(text[MI_1040_FIELDS.exemptionAllowance]).toBe("1500");
    expect(text[MI_1040_FIELDS.incomeSubjectToTax]).toBe("20000");
    expect(text[MI_1040_FIELDS.taxableIncome]).toBe("18500");
    expect(checkboxes[MI_1040_FIELDS.dependentCheckbox]).toBe(true);
    expect(warnings.some((warning) => warning.startsWith("MI_DEPENDENT_FILER_EXEMPTION:"))).toBe(true);
  });

  it("IL-1040 keeps the refund subtraction in total subtractions and says which line it belongs on", () => {
    const { text, warnings } = exportState("IL", {
      w2s: [wage("IL", 80_000)],
      form1099Gs: [{ id: "g", state: "IL", box2StateLocalRefundCents: 200_000 }],
      priorYearStateRefundWorksheet: {
        itemizedDeductions: true,
        saltPaidCents: 800_000,
        saltCapCents: 1_000_000,
        itemizedExcessOverStandardCents: 500_000,
      },
    });
    expect(text[IL_1040_FIELDS.federalAgi]).toBe("82000");
    expect(text[IL_1040_FIELDS.totalSubtractions]).toBe("2000");
    expect(text[IL_1040_FIELDS.baseIncome]).toBe("80000");
    expect(warnings.some((warning) => warning.startsWith("IL_REFUND_SUBTRACTION_LINE6:"))).toBe(true);
  });
});
