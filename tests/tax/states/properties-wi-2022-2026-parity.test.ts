import { describe, expect, it } from "vitest";
import { mapWi1NprFields, WI_1NPR_FIELDS } from "../../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { mapWiForm1Fields, WI_FORM1_FIELDS } from "../../../src/export/states/wi-mn-field-maps.js";
import type { StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const d = (dollars: number): number => Math.round(dollars * 100);

function wages(dollars: number, extra: { owner?: "primary" | "spouse"; state?: string } = {}) {
  const { owner = "primary", state = "WI" } = extra;
  return {
    id: `w-${owner}-${state}-${dollars}`,
    owner,
    employer: "Synthetic Employer",
    state,
    box1WagesCents: d(dollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(dollars),
  };
}

function pension(dollars: number) {
  return {
    id: "p",
    payer: "Plan",
    owner: "primary" as const,
    box1GrossDistributionCents: d(dollars),
    box2aTaxableCents: d(dollars),
    box7Code: "7",
  };
}

function draft(taxYear: TaxYear, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return { taxYear, state: "WI", filingStatus: "single", roundingMode: "cents", ...extra };
}

type StateRow = TaxCalculationResult["state"];
const line = (state: Pick<StateRow, "lines">, id: string): number => state.lines.find((row) => row.line === id)?.amountCents ?? 0;

function form1npr(input: TaxReturnInputDraft, residency: "part_year" | "nonresident", sourceDollars: number) {
  const entry: StateResidency = { state: "WI", residency, stateSourceIncomeCents: d(sourceDollars) };
  const result = calculateReturn({ ...input, partYearStates: [entry] });
  const row = result.stateReturns!.find((item) => item.code === "WI")!;
  return { row, text: mapWi1NprFields(input, row, result, entry).text };
}

describe("Wisconsin Form 1 and Form 1NPR parity with the 2022-2026 forms", () => {
  it("prorates the school property tax credit on Form 1NPR line 43c for part-year residents only", () => {
    runProperty({
      name: "Form 1NPR line 43c",
      runs: 60,
      baseSeed: 0x57_49_01,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(["single", "mfs"] as const),
        propertyTax: rng.int(100, 6_000),
        percent: rng.int(20, 90),
      }),
      check: ({ taxYear, filingStatus, propertyTax, percent }) => {
        const base = draft(taxYear, { filingStatus, w2s: [wages(90_000)] });
        const input = { ...base, scheduleA: { realEstateTaxesCents: d(propertyTax) } };
        const source = 900 * percent;
        const line43b = Math.min(filingStatus === "mfs" ? 150 : 300, propertyTax * 0.12);
        const line43c = Math.round(d(line43b) * (percent / 100));
        const partYear = form1npr(input, "part_year", source);
        expect(form1npr(base, "part_year", source).row.totalTaxCents - partYear.row.totalTaxCents).toBe(line43c);
        expect(partYear.text[WI_1NPR_FIELDS.schoolCredit]).toBe(String(Math.round(line43c / 100)));
        const nonresident = form1npr(input, "nonresident", source).row;
        expect(nonresident.totalTaxCents).toBe(form1npr(base, "nonresident", source).row.totalTaxCents);
      },
    });
  });

  it("allows $150 of the $300 credit for a half-year homeowner", () => {
    const base = draft(2025, { w2s: [wages(60_000)] });
    const input = { ...base, scheduleA: { realEstateTaxesCents: d(4_000) } };
    const { row, text } = form1npr(input, "part_year", 30_000);
    expect(form1npr(base, "part_year", 30_000).row.totalTaxCents - row.totalTaxCents).toBe(d(150));
    expect(text[WI_1NPR_FIELDS.schoolCredit]).toBe("150");
    expect(text[WI_1NPR_FIELDS.itemizedCredit]).toBe("0");
  });

  it("subtracts a taxable state income tax refund on Schedule SB line 1", () => {
    for (const taxYear of YEARS) {
      const base = draft(taxYear, { w2s: [wages(80_000)] });
      const input: TaxReturnInputDraft = {
        ...base,
        form1099Gs: [{ id: "g", payerName: "State", box2StateLocalRefundCents: d(1_200), box3RefundYear: taxYear - 1 }],
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: d(9_000),
        priorYearItemizedExcessOverStandardCents: d(9_000),
      };
      const result = calculateReturn(input);
      expect(result.federal.agiCents).toBe(d(81_200));
      expect(result.state.totalTaxCents).toBe(calculateReturn(base).state.totalTaxCents);
      expect(mapWiForm1Fields(input, result.state, result).text[WI_FORM1_FIELDS.subtractions]).toBe("1200");
    }
  });

  it("limits the 2022 capital loss deduction to $500 and follows the federal limit from 2023", () => {
    for (const taxYear of YEARS) {
      const base = draft(taxYear, { w2s: [wages(80_000)] });
      const input = {
        ...base,
        capitalLots: [
          {
            id: "lot",
            source: "1099-b" as const,
            broker: "Broker",
            description: "Stock",
            term: "long" as const,
            dateAcquired: "2015-01-02",
            dateSold: `${taxYear}-03-01`,
            proceedsCents: 0,
            costBasisCents: d(9_000),
          },
        ],
      };
      const result = calculateReturn(input);
      expect(result.federal.agiCents).toBe(d(77_000));
      const wisconsinIncome = taxYear === 2022 ? 79_500 : 77_000;
      expect(result.state.totalTaxCents).toBe(calculateReturn(draft(taxYear, { w2s: [wages(wisconsinIncome)] })).state.totalTaxCents);
      const text = mapWiForm1Fields(input, result.state, result).text;
      expect(text[WI_FORM1_FIELDS.wiIncome]).toBe(String(wisconsinIncome));
    }
  });

  it("gives a filer another taxpayer can claim no personal exemption and the dependent standard deduction", () => {
    const worksheet = { 2022: [1_150, 400], 2023: [1_250, 400], 2024: [1_300, 450], 2025: [1_350, 450], 2026: [1_350, 450] } as const;
    for (const taxYear of YEARS) {
      const [minimum, addon] = worksheet[taxYear];
      for (const earned of [0, 4_000]) {
        const input = draft(taxYear, {
          primaryClaimable: true,
          w2s: earned > 0 ? [wages(earned)] : [],
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(9_000) }],
        });
        const result = calculateReturn(input);
        const deduction = Math.max(minimum, earned + addon);
        expect(line(result.state, "8")).toBe(d(deduction));
        expect(result.state.taxableIncomeCents).toBe(d(9_000 + earned - deduction));
        const text = mapWiForm1Fields(input, result.state, result).text;
        expect(text[WI_FORM1_FIELDS.exemptionCount]).toBe("0");
        expect(text[WI_FORM1_FIELDS.exemptionsTotal]).toBe("0");
      }
    }
  });

  it("nets IRA and SEP deductions from each spouse's earnings on Schedule 2 line 4", () => {
    for (const taxYear of YEARS) {
      const couple = (extra: Partial<TaxReturnInputDraft>) =>
        calculateReturn(
          draft(taxYear, {
            filingStatus: "mfj",
            primaryAge: 40,
            spouseAge: 40,
            w2s: [wages(60_000), wages(10_000, { owner: "spouse" })],
            ...extra,
          }),
        );
      const result = couple({ iraDeduction: { spouse: { traditionalContributionCents: d(4_000), coveredByWorkplacePlan: false } } });
      expect(result.federal.agiCents).toBe(d(66_000));
      const single = calculateReturn(draft(taxYear, { filingStatus: "mfj", primaryAge: 40, spouseAge: 40, w2s: [wages(66_000)] }));
      expect(single.state.totalTaxCents - result.state.totalTaxCents).toBe(d(6_000 * 0.03));
    }
  });

  it("bases the 2022 and 2023 care credit on Form 2441 line 9c rather than the tax-limited credit", () => {
    for (const taxYear of [2022, 2023] as const) {
      const base = draft(taxYear, {
        w2s: [wages(20_000)],
        form1099Divs: [{ id: "v", payer: "Fund", box1aOrdinaryDividendsCents: d(25_000), box1bQualifiedDividendsCents: d(25_000) }],
      });
      const input = { ...base, dependentCareExpensesCents: d(6_000), dependentCareQualifyingPersons: 2 };
      const result = calculateReturn(input);
      const line9c = d(6_000 * 0.2);
      expect(result.federal.childAndDependentCareCreditCents).toBeLessThan(line9c);
      expect(calculateReturn(base).state.totalTaxCents - result.state.totalTaxCents).toBe(line9c / 2);
      expect(mapWiForm1Fields(input, result.state, result).text[WI_FORM1_FIELDS.cdccCredit]).toBe("600");
    }
  });

  it("figures the Form 1NPR itemized deduction credit against the line 34c standard deduction", () => {
    const base = draft(2025, {
      primaryAge: 68,
      w2s: [wages(50_000)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(24_000) }],
    });
    const input = { ...base, scheduleA: { mortgageInterestCents: d(20_000) } };
    const before = form1npr(base, "part_year", 25_000).row;
    const { row, text } = form1npr(input, "part_year", 25_000);
    const ratio = Math.round((d(25_000) / calculateReturn(input).federal.agiCents) * 10_000) / 10_000;
    const credit = (d(20_000) - line(row, "Std")) * 0.05 * ratio;
    expect(Math.abs(before.totalTaxCents - row.totalTaxCents - credit)).toBeLessThanOrEqual(5);
    expect(text[WI_1NPR_FIELDS.itemizedCredit]).toBe(String(Math.round(credit / 100)));
  });

  it("bars the other-state credit when the age-67 retirement subtraction is taken", () => {
    const input = draft(2025, {
      primaryAge: 70,
      w2s: [wages(30_000, { state: "MN" })],
      form1099Rs: [pension(60_000)],
      partYearStates: [
        { state: "WI", residency: "full_year" },
        { state: "MN", residency: "nonresident", stateSourceIncomeCents: d(30_000) },
      ],
    });
    const result = calculateReturn(input);
    const wisconsin = result.stateReturns!.find((row) => row.code === "WI")!;
    expect(line(wisconsin, "4d")).toBe(d(24_000));
    expect(wisconsin.otherStateTaxCreditCents ?? 0).toBe(0);
    expect(wisconsin.warnings.some((warning) => warning.code === "WI_RETIREMENT_EXCLUSION_OTHER_STATE_CREDIT")).toBe(true);
  });

  it("still counts Wisconsin tax as paid when another part-year state gives the credit", () => {
    const input = draft(2025, {
      primaryAge: 70,
      w2s: [wages(30_000)],
      form1099Rs: [pension(60_000)],
      partYearStates: [
        {
          state: "IL",
          residency: "part_year",
          stateSourceIncomeCents: d(60_000),
          otherStateCredits: [{ otherState: "WI", doubleTaxedIncomeCents: d(20_000) }],
        },
        {
          state: "WI",
          residency: "part_year",
          stateSourceIncomeCents: d(50_000),
          otherStateCredits: [{ otherState: "IL", doubleTaxedIncomeCents: d(20_000) }],
        },
      ],
    });
    const rows = calculateReturn(input).stateReturns!;
    const wisconsin = rows.find((row) => row.code === "WI")!;
    const illinois = rows.find((row) => row.code === "IL")!;
    expect(line(wisconsin, "RetSub")).toBeGreaterThan(0);
    expect(wisconsin.totalTaxCents).toBeGreaterThan(0);
    expect(wisconsin.otherStateTaxCreditCents ?? 0).toBe(0);
    expect(illinois.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
  });

  it("keeps the federal capital loss in the Form 1NPR federal column, as the 2022 line 7 instructions say", () => {
    const input = draft(2022, { w2s: [wages(80_000)], k1ShortTermCapitalGainCents: d(-9_000) });
    expect(calculateReturn(input).federal.agiCents).toBe(d(77_000));
    expect(line(calculateReturn(input).state, "WD-ADD")).toBe(d(2_500));
    const { text } = form1npr(input, "part_year", 39_500);
    expect(text[WI_1NPR_FIELDS.fedIncome]).toBe("77000");
    expect(text[WI_1NPR_FIELDS.largerIncome]).toBe("77000");
  });

  it("keeps the married couple credit for nonresidents, who cannot take the age-67 subtraction", () => {
    const input = draft(2025, {
      filingStatus: "mfj",
      primaryAge: 70,
      spouseAge: 70,
      w2s: [wages(40_000), wages(40_000, { owner: "spouse" })],
      form1099Rs: [pension(50_000)],
    });
    const { row, text } = form1npr(input, "nonresident", 80_000);
    expect(line(row, "48")).toBe(d(480));
    expect(text[WI_1NPR_FIELDS.marriedCoupleCredit]).toBe("480");
    expect(row.totalTaxCents).toBe(line(row, "Apportioned") - d(480));
  });
});
