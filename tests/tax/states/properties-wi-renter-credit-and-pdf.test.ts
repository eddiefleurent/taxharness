import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { decryptPdfIfEncrypted } from "../../../src/export/pdf/pdf-decrypt.js";
import { mapWiForm1Fields, WI_FORM1_FIELDS } from "../../../src/export/states/wi-mn-field-maps.js";
import { dispatchReasoningTool } from "../../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../../src/mcp/core/tax-break-discovery.js";
import { applyFilerToStateDocument } from "../../../src/mcp/filer/fields.js";
import { parseFiler } from "../../../src/mcp/filer/input.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { fillStateOnly } from "../../helpers/state-only-fill.js";

const d = (dollars: number): number => Math.round(dollars * 100);
const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const hasWiForm1Asset = existsSync(resolve(FORMS_DIR, "states/wi_form1.pdf"));

const PRINTED_RENTER_TABLE_ROWS: readonly (readonly [number, number, number])[] = [
  [1, 1, 2],
  [99, 1, 2],
  [100, 4, 5],
  [900, 23, 29],
  [1_000, 25, 32],
  [3_500, 85, 107],
  [6_000, 145, 182],
  [9_900, 239, 299],
  [10_000, 241, 300],
  [12_400, 299, 300],
  [12_500, 300, 300],
  [14_400, 300, 300],
];

function wiDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "WI",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        state: "WI",
        box1WagesCents: d(wagesDollars),
        box2FedWithheldCents: d(Math.round(wagesDollars * 0.12)),
        box16StateWagesCents: d(wagesDollars),
        box17StateWithheldCents: d(Math.round(wagesDollars * 0.05)),
      },
    ],
    ...extra,
  };
}

function stateLineCents(result: ReturnType<typeof calculateReturn>, lineKey: string): number {
  return result.state.lines.find((row) => row.line === lineKey)?.amountCents ?? 0;
}

function explainWiLine(
  input: TaxReturnInputDraft,
  line: string,
): { line: string; label: string; amountCents: number; citations: string[] } {
  const res = dispatchReasoningTool("taxharness_explain_line", { input, state: "WI", line });
  expect(res.isError).not.toBe(true);
  const parsed = JSON.parse(res.content[0]?.text ?? "{}") as {
    line?: { line: string; label: string; amountCents: number; steps?: Array<{ citation?: string }> };
  };
  if (!parsed.line) throw new Error(`explain_line returned no line for WI ${line}`);
  return {
    line: parsed.line.line,
    label: parsed.line.label,
    amountCents: parsed.line.amountCents,
    citations: (parsed.line.steps ?? []).map((s) => s.citation ?? ""),
  };
}

function discoverBreaks(draft: TaxReturnInputDraft): Map<string, EligibleTaxBreak> {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  return new Map(discoverEligibleTaxBreaks(input, result).map((item) => [item.id, item]));
}

describe("Property: Wisconsin Renter's School Property Tax Credit (2025 & 2026)", () => {
  it("matches official 2025 Form 1 Renter's School Property Tax Credit Table rows for heat included and not included", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const [rentDollars, col1HeatIncluded, col2HeatNotIncluded] of PRINTED_RENTER_TABLE_ROWS) {
        const heatInc = calculateReturn(wiDraft(taxYear, "single", 70_000, { wiRentPaidCents: d(rentDollars), wiRentHeatIncluded: true }));
        const heatNot = calculateReturn(wiDraft(taxYear, "single", 70_000, { wiRentPaidCents: d(rentDollars), wiRentHeatIncluded: false }));
        expect(stateLineCents(heatInc, "16a"), `${taxYear} rent=${rentDollars} heat=true`).toBe(d(col1HeatIncluded));
        expect(stateLineCents(heatNot, "16a"), `${taxYear} rent=${rentDollars} heat=false`).toBe(d(col2HeatNotIncluded));
      }
    }
  });

  it("awards $300 for $14,400 rent (heat not included) for Single/HoH/MFJ/QSS and $150 for MFS and Married HoH", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const status of ["single", "hoh", "mfj"] as const) {
        const base = calculateReturn(wiDraft(taxYear, status, 70_000));
        const rented = calculateReturn(wiDraft(taxYear, status, 70_000, { wiRentPaidCents: d(14_400) }));
        expect(stateLineCents(rented, "16a")).toBe(d(300));
        expect(base.state.totalTaxCents - rented.state.totalTaxCents).toBe(d(300));
      }
      const qss = calculateReturn(wiDraft(taxYear, "mfj", 70_000, { qualifyingSurvivingSpouse: true, wiRentPaidCents: d(14_400) }));
      expect(stateLineCents(qss, "16a")).toBe(d(300));

      const mfsBase = calculateReturn(wiDraft(taxYear, "mfs", 70_000));
      const mfsRent = calculateReturn(wiDraft(taxYear, "mfs", 70_000, { wiRentPaidCents: d(14_400) }));
      expect(stateLineCents(mfsRent, "16a")).toBe(d(150));
      expect(mfsBase.state.totalTaxCents - mfsRent.state.totalTaxCents).toBe(d(150));

      const marriedHoh = calculateReturn(wiDraft(taxYear, "hoh", 70_000, { wiMarriedHeadOfHousehold: true, wiRentPaidCents: d(14_400) }));
      expect(stateLineCents(marriedHoh, "16a")).toBe(d(150));
    }
  });

  it("enforces renter monotonicity, heat-not-included dominance, and combined homeowner+renter statutory caps across randomized inputs", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.constantFrom<FilingStatus>("single", "hoh", "mfj", "mfs"),
        fc.boolean(),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        async (taxYear, filingStatus, heatIncluded, rentDollars, extraRentDollars, realEstateDollars) => {
          const capDollars = filingStatus === "mfs" ? 150 : 300;
          const base = calculateReturn(wiDraft(taxYear, filingStatus, 90_000));
          const withRentOnly = calculateReturn(
            wiDraft(taxYear, filingStatus, 90_000, { wiRentPaidCents: d(rentDollars), wiRentHeatIncluded: heatIncluded }),
          );
          const renterCredit = stateLineCents(withRentOnly, "16a");
          expect(renterCredit).toBeGreaterThanOrEqual(0);
          expect(renterCredit).toBeLessThanOrEqual(d(capDollars));
          expect(base.state.totalTaxCents - withRentOnly.state.totalTaxCents).toBe(renterCredit);

          const higherRent = calculateReturn(
            wiDraft(taxYear, filingStatus, 90_000, {
              wiRentPaidCents: d(rentDollars + extraRentDollars),
              wiRentHeatIncluded: heatIncluded,
            }),
          );
          expect(stateLineCents(higherRent, "16a")).toBeGreaterThanOrEqual(renterCredit);

          const noHeat = calculateReturn(
            wiDraft(taxYear, filingStatus, 90_000, { wiRentPaidCents: d(rentDollars), wiRentHeatIncluded: false }),
          );
          const withHeat = calculateReturn(
            wiDraft(taxYear, filingStatus, 90_000, { wiRentPaidCents: d(rentDollars), wiRentHeatIncluded: true }),
          );
          expect(stateLineCents(noHeat, "16a")).toBeGreaterThanOrEqual(stateLineCents(withHeat, "16a"));

          const withHomeOnly = calculateReturn(
            wiDraft(taxYear, filingStatus, 90_000, {
              ...(realEstateDollars > 0 ? { scheduleA: { realEstateTaxesCents: d(realEstateDollars) } } : {}),
            }),
          );
          const homeOnlyCredit = stateLineCents(withHomeOnly, "16b");

          const combined = calculateReturn(
            wiDraft(taxYear, filingStatus, 90_000, {
              wiRentPaidCents: d(rentDollars),
              wiRentHeatIncluded: heatIncluded,
              ...(realEstateDollars > 0 ? { scheduleA: { realEstateTaxesCents: d(realEstateDollars) } } : {}),
            }),
          );
          const line16a = stateLineCents(combined, "16a");
          const line16b = stateLineCents(combined, "16b");
          const combinedCredit = line16a + line16b;
          const expectedCombined = Math.min(d(capDollars), renterCredit + homeOnlyCredit);
          expect(combinedCredit).toBeLessThanOrEqual(d(capDollars));
          expect(combinedCredit).toBe(expectedCombined);
          expect(base.state.totalTaxCents - combined.state.totalTaxCents).toBe(expectedCombined);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("denies renter credit to WI nonresidents and prorates it on Form 1NPR for part-year residents", () => {
    const basePartYear = calculateReturn(
      wiDraft(2025, "single", 80_000, { partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: 0.5 }] }),
    );
    const rentPartYear = calculateReturn(
      wiDraft(2025, "single", 80_000, {
        wiRentPaidCents: d(14_400),
        partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const basePyRow = basePartYear.stateReturns!.find((r) => r.code === "WI")!;
    const rentPyRow = rentPartYear.stateReturns!.find((r) => r.code === "WI")!;
    expect(basePyRow.totalTaxCents - rentPyRow.totalTaxCents).toBe(d(150));

    const baseNr = calculateReturn(
      wiDraft(2025, "single", 80_000, { partYearStates: [{ state: "WI", residency: "nonresident", apportionmentRatio: 0.5 }] }),
    );
    const rentNr = calculateReturn(
      wiDraft(2025, "single", 80_000, {
        wiRentPaidCents: d(14_400),
        partYearStates: [{ state: "WI", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    expect(rentNr.stateReturns!.find((r) => r.code === "WI")!.totalTaxCents).toBe(
      baseNr.stateReturns!.find((r) => r.code === "WI")!.totalTaxCents,
    );
  });
});

describe.skipIf(!hasWiForm1Asset)("Property: WI Form 1 PDF read-back completeness and multi-page identity", () => {
  it("populates line 3 wages, line 16a rent fields, line 30 EIC supporting fields across 1/2/3 children, and pages 2-5 identity", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<1 | 2 | 3>(1, 2, 3),
        fc.boolean(),
        fc.integer({ min: 6_000, max: 15_000 }),
        async (children, heatIncluded, rentDollars) => {
          const expectedPct = children === 1 ? 4 : children === 2 ? 11 : 34;
          const draft = wiDraft(2025, "hoh", 28_000, {
            wiRentPaidCents: d(rentDollars),
            wiRentHeatIncluded: heatIncluded,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              specialSituations: false,
              dependents: Array.from({ length: children }, () => ({ age: 7, qualifyingChildUnder17: true })),
            },
            earnedIncomeCredit: {
              qualifyingChildrenCount: children,
              meetsAgeAndResidencyRules: true,
              allRequiredSsnsValidForEmployment: true,
            },
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);

          const filled = await fillStateOnly(input, result);
          expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
          const text = filled.text("wi_form1");

          expect(text[WI_FORM1_FIELDS.w2Wages]).toBe("28000");
          const expectedRentCredit = stateLineCents(result, "16a") / 100;
          expect(expectedRentCredit).toBeGreaterThan(0);
          expect(expectedRentCredit).toBeLessThanOrEqual(300);
          expect(text[WI_FORM1_FIELDS.schoolRentCredit]).toBe(String(expectedRentCredit));
          if (heatIncluded) {
            expect(text[WI_FORM1_FIELDS.rentPaidHeatIncluded]).toBe(String(rentDollars));
            expect(text[WI_FORM1_FIELDS.rentPaidHeatNotIncluded] ?? "").toBe("");
          } else {
            expect(text[WI_FORM1_FIELDS.rentPaidHeatNotIncluded]).toBe(String(rentDollars));
            expect(text[WI_FORM1_FIELDS.rentPaidHeatIncluded] ?? "").toBe("");
          }

          const fedEicDollars = Math.round((result.federal.earnedIncomeCreditCents ?? 0) / 100);
          const wiEicDollars = Math.round((fedEicDollars * expectedPct) / 100);
          expect(text[WI_FORM1_FIELDS.eitcChildren]).toBe(String(children));
          expect(text[WI_FORM1_FIELDS.eitcFederal]).toBe(String(fedEicDollars));
          expect(text[WI_FORM1_FIELDS.eitcPercentage]).toBe(String(expectedPct));
          expect(Math.abs(Number(text[WI_FORM1_FIELDS.eitc]) - wiEicDollars)).toBeLessThanOrEqual(1);
          expect(Number(text[WI_FORM1_FIELDS.tax]) - Number(text[WI_FORM1_FIELDS.totalCredits])).toBe(Number(text[WI_FORM1_FIELDS.netTax]));
        },
      ),
      { numRuns: 9 },
    );
  }, 30_000);

  it("leaves line 30 supporting fields blank when WI EIC is zero and fills pages 2-5 header identity fields", async () => {
    const draft = wiDraft(2025, "single", 95_000, { wiRentPaidCents: d(14_400), wiRentHeatIncluded: false });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const mapped = mapWiForm1Fields(input, result.state, result);
    expect(mapped.text[WI_FORM1_FIELDS.w2Wages]).toBe("95000");
    expect(mapped.text[WI_FORM1_FIELDS.eitc]).toBe("0");
    expect(mapped.text[WI_FORM1_FIELDS.eitcChildren]).toBeUndefined();
    expect(mapped.text[WI_FORM1_FIELDS.eitcFederal]).toBeUndefined();
    expect(mapped.text[WI_FORM1_FIELDS.eitcPercentage]).toBeUndefined();

    const bytes = await decryptPdfIfEncrypted(new Uint8Array(readFileSync(resolve(FORMS_DIR, "states/wi_form1.pdf"))));
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const parsedFiler = parseFiler({
      firstName: "Testa",
      lastName: "Syntheticson",
      ssn: "900-12-3456",
      streetAddress: "100 State St",
      city: "Madison",
      state: "WI",
      zip: "53703",
    });
    if (!parsedFiler.ok || !parsedFiler.filer) throw new Error("filer parse failed");
    applyFilerToStateDocument(doc, "wi_form1", parsedFiler.filer, false);
    const form = doc.getForm();
    for (const [field, expected] of [
      ["lnamepg2", "Syntheticson"],
      ["fnamepg2", "Testa"],
      ["ss3pg2", "900"],
      ["ss2pg2", "12"],
      ["ss4pg2", "3456"],
      ["lnamepg3", "Syntheticson"],
      ["fnamepg3", "Testa"],
      ["ss3pg3", "900"],
      ["ss2pg3", "12"],
      ["ss4pg3", "3456"],
      ["lnamepg4", "Syntheticson"],
      ["fnamepg4", "Testa"],
      ["ss3pg4", "900"],
      ["ss2pg4", "12"],
      ["ss4pg4", "3456"],
      ["lnamepg5", "Syntheticson"],
      ["fnamepg5", "Testa"],
    ] as const) {
      expect(form.getTextField(field).getText(), field).toBe(expected);
    }
  });
});

describe("Property: WI explain_line official 2025 Form 1 line numbers and WI/IL check_gaps discovery", () => {
  it("explains official 2025 WI Form 1 lines 8, 10c, 11, 12, 16a, 22, 27, 28, 30, 37, and 41 with exact reconciliation", () => {
    const draft = wiDraft(2025, "hoh", 32_000, {
      wiRentPaidCents: d(14_400),
      wiRentHeatIncluded: false,
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [{ age: 6, qualifyingChildUnder17: true }] },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
    });
    const result = calculateReturn(draft);
    const l8 = explainWiLine(draft, "8");
    const l10c = explainWiLine(draft, "10c");
    const l11 = explainWiLine(draft, "11");
    const l12 = explainWiLine(draft, "12");
    const l16a = explainWiLine(draft, "16a");
    const l22 = explainWiLine(draft, "22");
    const l27 = explainWiLine(draft, "27");
    const l28 = explainWiLine(draft, "28");
    const l30 = explainWiLine(draft, "30");
    const l37 = explainWiLine(draft, "37");
    const l41 = explainWiLine(draft, "41");

    expect(l8.amountCents).toBeGreaterThan(0);
    expect(l10c.amountCents).toBe(d(1_400));
    expect(l11.amountCents).toBe(result.state.taxableIncomeCents);
    expect(l12.amountCents).toBeGreaterThan(0);
    expect(l16a.amountCents).toBe(d(300));
    expect(l16a.citations.some((c) => c.includes("71.07(9)"))).toBe(true);
    expect(l22.amountCents).toBe(Math.max(0, l12.amountCents - l16a.amountCents));
    expect(l27.amountCents).toBe(l22.amountCents);
    expect(l28.amountCents).toBe(result.state.withholdingCents);
    expect(l30.amountCents).toBeGreaterThan(0);
    expect(l37.amountCents).toBe(l28.amountCents + l30.amountCents);
    expect(l41.amountCents).toBe(result.state.refundCents);
    expect(l41.amountCents).toBe(l37.amountCents - l27.amountCents);
  });

  it("surfaces WI renter credit in check_gaps and suppresses once capped, and surfaces IL Schedule 1299-C educator credit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "hoh", "mfj", "mfs"),
        fc.integer({ min: 40_000, max: 120_000 }),
        async (filingStatus, wagesDollars) => {
          const capCents = filingStatus === "mfs" ? d(150) : d(300);
          const unrented = discoverBreaks(wiDraft(2025, filingStatus, wagesDollars));
          expect(unrented.get("wi_renters_school_property_tax_credit")).toMatchObject({
            scope: "WI",
            inputField: "wiRentPaidCents",
            maxPotentialBenefitCents: capCents,
          });
          expect(unrented.get("wi_school_property_tax_credit")?.maxPotentialBenefitCents).toBe(capCents);

          const cappedRenter = discoverBreaks(wiDraft(2025, filingStatus, wagesDollars, { wiRentPaidCents: d(14_400) }));
          expect(cappedRenter.has("wi_renters_school_property_tax_credit")).toBe(false);
          expect(cappedRenter.has("wi_school_property_tax_credit")).toBe(false);
        },
      ),
      { numRuns: 20 },
    );

    const ilBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "IL",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "School", state: "IL", box1WagesCents: d(65_000), box2FedWithheldCents: d(6_000) }],
    };
    const ilDefault = discoverBreaks(ilBase);
    expect(ilDefault.get("il_educator_expense_credit")).toMatchObject({
      scope: "IL",
      inputField: "ilCredits.primaryEducatorCents",
      maxPotentialBenefitCents: d(500),
    });

    const ilHighAgiWithFedEd = discoverBreaks({
      ...ilBase,
      w2s: [{ id: "w1", owner: "primary", employer: "School", state: "IL", box1WagesCents: d(300_000), box2FedWithheldCents: d(60_000) }],
      educatorExpenses: { primaryExpensesCents: d(300), spouseExpensesCents: 0 },
    });
    expect(ilHighAgiWithFedEd.get("il_educator_expense_credit")).toMatchObject({
      scope: "IL",
      inputField: "ilCredits.primaryEducatorCents",
      maxPotentialBenefitCents: d(500),
    });

    const ilSpouseOnlyFedEd = discoverBreaks({
      ...ilBase,
      filingStatus: "mfj",
      educatorExpenses: { primaryExpensesCents: 0, spouseExpensesCents: d(300) },
    });
    expect(ilSpouseOnlyFedEd.get("il_educator_expense_credit")).toMatchObject({
      scope: "IL",
      inputField: "ilCredits.spouseEducatorCents",
      maxPotentialBenefitCents: d(500),
    });

    const ilClaimed = discoverBreaks({
      ...ilBase,
      educatorExpenses: { primaryExpensesCents: d(300), spouseExpensesCents: 0 },
      ilCredits: { primaryEducatorCents: d(500) },
    });
    expect(ilClaimed.has("il_educator_expense_credit")).toBe(false);

    const ilJointSpouseOnlyEntered = discoverBreaks({ ...ilBase, filingStatus: "mfj", ilCredits: { spouseEducatorCents: d(400) } });
    expect(ilJointSpouseOnlyEntered.get("il_educator_expense_credit")).toMatchObject({
      scope: "IL",
      inputField: "ilCredits.primaryEducatorCents",
      maxPotentialBenefitCents: d(500),
    });

    const wiWithOstc = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      partYearStates: [
        { state: "WI", residency: "full_year", apportionmentRatio: 1 },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: d(20_000) },
      ],
      w2s: [
        {
          id: "w-wi",
          owner: "primary",
          employer: "WI Co",
          state: "WI",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: d(6_000),
          box16StateWagesCents: d(60_000),
          box17StateWithheldCents: d(2_500),
        },
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Co",
          state: "CA",
          box1WagesCents: d(20_000),
          box2FedWithheldCents: d(2_000),
          box16StateWagesCents: d(20_000),
          box17StateWithheldCents: d(800),
        },
      ],
    });
    const wiOstcRow = wiWithOstc.stateReturns?.find((row) => row.code === "WI");
    expect(wiOstcRow?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(wiOstcRow?.lines.some((line) => line.line === "28")).toBe(false);
    expect(wiOstcRow?.lines.some((line) => line.line === "37")).toBe(false);
    expect(wiOstcRow?.lines.some((line) => line.line === "Payments")).toBe(true);
    expect(wiOstcRow?.lines.find((line) => line.line === "Payments")?.amountCents).toBe(d(2_500));

    const rentAndOwnInput = TaxReturnInputSchema.parse(
      wiDraft(2025, "single", 95_000, {
        wiRentPaidCents: d(14_400),
        wiRentHeatIncluded: false,
        scheduleA: { realEstateTaxesCents: d(2_500) },
      }),
    );
    const rentAndOwnResult = calculateReturn(rentAndOwnInput);
    const rentAndOwnMapped = mapWiForm1Fields(rentAndOwnInput, rentAndOwnResult.state, rentAndOwnResult);
    expect(rentAndOwnMapped.text[WI_FORM1_FIELDS.schoolRentCredit]).toBe("300");
    expect(rentAndOwnMapped.text[WI_FORM1_FIELDS.schoolPropCredit]).toBe("0");
    expect(rentAndOwnMapped.text[WI_FORM1_FIELDS.propertyTaxesPaid]).toBe("2500");
  });
});
