import { describe, expect, it } from "vitest";
import { mapPa40XFields, PA_40X_ROWS } from "../../src/export/amendments/state-amendment-pa-nc-maps.js";
import { IL_1040_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS, PA_40_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";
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
  return { draft, result, text: mapped.text, checkboxes: mapped.checkboxes, warnings: mapped.warnings };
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
        const joint = Math.min(650, Math.round(dollars(text, "SchedC_L11") * (dollars(text, "SchedC_L12_JFC") / 100)));
        expect(Math.abs(dollars(text, "SchedC_L12") - joint)).toBeLessThanOrEqual(1);
        expect(dollars(text, "SchedC_L1") - dollars(text, "SchedC_L10") - dollars(text, "SchedC_L36")).toBe(dollars(text, "SchedC_L37"));
        expect(dollars(text, "SchedITBUS_L4") + dollars(text, "SchedITBUS_L6")).toBe(scheduleE + farm);
        expect(dollars(text, "SchedITBUS_L13")).toBe(Math.min(250_000, scheduleE + farm));
        expect(dollars(text, "SchedITBUS_L15")).toBe(dollars(text, OH_IT1040_FIELDS.businessIncome));
        expect(dollars(text, "SchedA_L13")).toBe(dollars(text, "SchedITBUS_L13"));
        expect(warnings.some((warning) => warning.startsWith("OH_SCHEDULE_IT_BUS_REQUIRED:"))).toBe(scheduleE + farm > 0);
      },
    });
  });

  it("keeps the joint filing credit beside a resident credit when payments are present or absent", () => {
    for (const withheld of [0, 90_000]) {
      const { text } = exportState("OH", {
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
      expect([text.SchedC_L12_JFC, text.SchedC_L12, text.SchedC_L36]).toEqual(["5", "100", "100"]);
      expect([text.SchedC_L38, text.SchedC_L39, text.SchedC_L40]).toEqual([undefined, "600", "700"]);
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
    expect([text.Code, text["10.  Other Deductions"]]).toEqual(["S", "2500"]);
    expect(warnings.some((warning) => warning.startsWith("PA_SCHEDULE_O_REQUIRED:"))).toBe(true);
  });

  it("MI-1040 shows no personal exemption and a $1,500 allowance for a claimable filer", () => {
    const { text, checkboxes } = exportState("MI", { primaryClaimable: true, w2s: [wage("MI", 20_000)] });
    expect(text[MI_1040_FIELDS.exemptionCount]).toBe("0");
    expect(text[MI_1040_FIELDS.exemptionAmount]).toBe("0");
    expect(text[MI_1040_FIELDS.exemptionAllowance]).toBe("1500");
    expect(text[MI_1040_FIELDS.incomeSubjectToTax]).toBe("20000");
    expect(text[MI_1040_FIELDS.taxableIncome]).toBe("18500");
    expect(checkboxes[MI_1040_FIELDS.dependentCheckbox]).toBe(true);
    expect([text["Line 9e"], text["Line 9f"]]).toEqual(["1500", "1500"]);
  });

  it("IL-1040 enters the refund subtraction on Line 6 and leaves Line 7 for other subtractions", () => {
    const { text } = exportState("IL", {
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
    expect([text["step3-5"], text["step3-6"], text["step3-7"]]).toEqual(["0", "2000", "0"]);
  });
});

describe("PA-40 lines 12 and 19 through 24", () => {
  it("shows $614 of tax and $614 of forgiveness for a $20,000 worker with two children", () => {
    const { text, checkboxes, warnings } = exportState("PA", {
      filingStatus: "hoh",
      w2s: [{ ...wage("PA", 20_000), box17StateWithheldCents: 61_400 }],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [6, 8].map((age) => ({
          age,
          qualifyingChildUnder17: true,
          meetsCitizenshipRequirement: true,
          tin: "work_ssn" as const,
        })),
      },
    });
    expect(text[PA_40_FIELDS.taxLiability]).toBe("614");
    expect(text["21. Tax Forgiveness Credit"]).toBe("614");
    expect([text.Dependents, text["20. Total Eligibility Income"], checkboxes["Tax Forgiveness"]]).toEqual(["2", "20000", "1"]);
    expect(text[PA_40_FIELDS.totalPayments]).toBe("1228");
    expect(text[PA_40_FIELDS.refund]).toBe("614");
    expect(warnings.some((warning) => warning.startsWith("PA_SCHEDULE_SP_REQUIRED:"))).toBe(true);
  });

  it("property: line 24 less line 12 equals the refund or tax due for any mix of credits", () => {
    runProperty({
      name: "PA_40_CREDIT_LINES",
      runs: 40,
      baseSeed: 0x5041_0801,
      generate: (rng) => ({ wages: rng.int(3_000, 60_000), withheld: rng.int(0, 2_000), eitc: rng.bool(0.6), partYear: rng.bool(0.3) }),
      check: ({ wages, withheld, eitc, partYear }) => {
        const { text } = exportState("PA", {
          w2s: [{ ...wage("PA", wages), box17StateWithheldCents: withheld * 100 }],
          ...(eitc
            ? {
                earnedIncomeCredit: {
                  qualifyingChildrenCount: 1,
                  allRequiredSsnsValidForEmployment: true,
                  meetsAgeAndResidencyRules: true,
                },
              }
            : {}),
          ...(partYear ? { partYearStates: [{ state: "PA" as const, residency: "part_year" as const, apportionmentRatio: 0.5 }] } : {}),
        });
        const F = PA_40_FIELDS;
        const gross = Math.round((dollars(text, F.adjustedTaxable) * 307) / 10_000);
        expect(dollars(text, F.taxLiability)).toBe(gross);
        const lines18To23 = ["18.Total Estimated Payments and Credits", "21. Tax Forgiveness Credit", F.residentCredit, F.otherCredits];
        const credits = lines18To23.reduce((sum, field) => sum + dollars(text, field), dollars(text, F.withholding));
        expect(dollars(text, F.totalPayments)).toBe(credits);
        expect(dollars(text, F.refund)).toBe(Math.max(0, credits - gross));
        expect(dollars(text, F.totalDue)).toBe(Math.max(0, gross - credits));
      },
    });
  });
});

describe("Schedule PA-40 X columns", () => {
  it("matches the amended PA-40 for deductions, tax before credits, and forgiveness", () => {
    const original = exportState("PA", { w2s: [wage("PA", 8_000)] });
    const amended = exportState("PA", { w2s: [wage("PA", 9_000)], studentLoanInterest: { interestPaidCents: 100_000 } });
    const report = calculateAmendment(
      amended.draft,
      {
        original: original.draft,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { PA: { paidCents: 0, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find((entry) => entry.code === "PA");
    if (!stateReport) throw new Error("Missing Pennsylvania amendment report");
    const { text } = mapPa40XFields(original.result.state, amended.result.state, stateReport, report);
    const column = (row: keyof typeof PA_40X_ROWS, index: 0 | 2) => text[PA_40X_ROWS[row][index]];
    expect([column("totalTaxable", 2), column("otherDeductions", 2), column("adjustedTaxable", 2)]).toEqual(["9000", "1000", "8000"]);
    expect([column("taxLiability", 0), column("taxLiability", 2)]).toEqual(["246", "246"]);
    expect(column("taxForgiveness", 2)).toBe(amended.text[PA_40_FIELDS.forgivenessCredit] ?? "0");
    expect(column("totalPaymentsCredits", 2)).toBe(amended.text[PA_40_FIELDS.totalPayments]);
  });
});
