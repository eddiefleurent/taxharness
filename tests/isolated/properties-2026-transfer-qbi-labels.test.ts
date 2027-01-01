import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapForm8995Fields } from "../../src/export/federal/f8995-fields.js";
import { mapForm8995AFields } from "../../src/export/federal/f8995a-fields.js";
import { ExportReconciliationError, reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildTraceIndex, mirrorTrace, traceForFormLine, traceForRow } from "../../src/ui/shared/form-preview-model.js";

const dollars = (value: number): number => value * 100;

function expected1040TotalTaxLine(taxYear: number): string {
  return taxYear >= 2026 ? "24c" : "24";
}

function expected1040OtherPaymentsLine(taxYear: number): string {
  return taxYear >= 2026 ? "32c" : "32";
}

function expectedForm8962RepaymentLine(taxYear: number): string {
  return taxYear >= 2026 ? "27 (Sch 2 L1a)" : "29 (Sch 2 L1a)";
}

function expected1040QbiLine(taxYear: number): string {
  if (taxYear >= 2026) return "13b";
  if (taxYear >= 2025) return "13a";
  return "13";
}

function marketplaceDraft(
  taxYear: 2023 | 2024 | 2025 | 2026,
  wagesDollars: number,
  annualAptcDollars: number,
  withEic: boolean,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    earnedIncomeCredit: withEic ? { qualifyingChildrenCount: 0 } : undefined,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: dollars(wagesDollars), box2FedWithheldCents: dollars(2_000) }],
    form8962: {
      familySize: 1,
      annual: { enrollmentPremiumsCents: dollars(6_000), slcspCents: dollars(6_000), aptcCents: dollars(annualAptcDollars) },
    },
  };
}

function aboveThresholdQbiDraft(taxYear: 2024 | 2025 | 2026, wagesDollars: number, scheduleCDollars: number): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer",
        box1WagesCents: dollars(wagesDollars),
        box2FedWithheldCents: dollars(90_000),
        box3SsWagesCents: dollars(168_600),
      },
    ],
    scheduleCNetProfitCents: dollars(scheduleCDollars),
    qbiW2WagesCents: dollars(100_000),
    qbiMaterialParticipation: true,
  };
}

describe("Year-aware transfer sheet and QBI notice line labels", () => {
  it("Property: transfer sheet emits year-aware Form 8962 repayment, Form 1040 total tax, and Form 1040 other payments labels across 2023-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2023 | 2024 | 2025 | 2026>(2023, 2024, 2025, 2026),
        fc.integer({ min: 18_000, max: 110_000 }),
        fc.integer({ min: 100, max: 6_000 }),
        (taxYear, wagesDollars, annualAptcDollars) => {
          const input = TaxReturnInputSchema.parse(marketplaceDraft(taxYear, wagesDollars, annualAptcDollars, wagesDollars < 20_000));
          const result = calculateReturn(input);
          expect(result.federal.form8962 === undefined).toBe(false);
          const sheet = buildFilingTransferSheet(result);
          const expectedTotalTax = expected1040TotalTaxLine(taxYear);
          const staleTotalTax = taxYear >= 2026 ? "24" : "24c";
          const expectedOtherPayments = expected1040OtherPaymentsLine(taxYear);
          const staleOtherPayments = taxYear >= 2026 ? "32" : "32c";
          const expectedRepayment = expectedForm8962RepaymentLine(taxYear);
          const staleRepayment = taxYear >= 2026 ? "29 (Sch 2 L1a)" : "27 (Sch 2 L1a)";

          const totalTaxRow = sheet.find((row) => row.form === "Form 1040" && row.line === expectedTotalTax);
          expect(totalTaxRow?.amountCents).toBe(result.federal.totalTaxCents);
          expect(sheet.some((row) => row.form === "Form 1040" && row.line === staleTotalTax)).toBe(false);

          const repaymentRow = sheet.find((row) => row.form === "Form 8962" && row.line === expectedRepayment);
          expect(repaymentRow?.amountCents).toBe(result.federal.excessAptcRepaymentCents);
          expect(sheet.some((row) => row.form === "Form 8962" && row.line === staleRepayment)).toBe(false);

          const otherPaymentsRow = sheet.find((row) => row.form === "Form 1040" && row.line === expectedOtherPayments);
          expect(sheet.some((row) => row.form === "Form 1040" && row.line === staleOtherPayments)).toBe(false);
          if (result.federal.netPremiumTaxCreditCents > 0 || result.federal.earnedIncomeCreditCents > 0) {
            expect(otherPaymentsRow?.amountCents).toBeGreaterThan(0);
          }

          expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
        },
      ),
      { numRuns: 40, seed: 20260401 },
    );
  });

  it("handles both zero and positive Form 8962 excess APTC repayment on 2026 returns and rejects drifted 2025 labels in reconciliation", () => {
    const zeroRepaymentInput = TaxReturnInputSchema.parse(marketplaceDraft(2026, 28_000, 1_200, false));
    const zeroRepaymentResult = calculateReturn(zeroRepaymentInput);
    expect(zeroRepaymentResult.federal.excessAptcRepaymentCents).toBe(0);
    expect(zeroRepaymentResult.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
    const zeroSheet = buildFilingTransferSheet(zeroRepaymentResult);
    expect(zeroSheet.find((row) => row.form === "Form 8962" && row.line === "27 (Sch 2 L1a)")?.amountCents).toBe(0);
    expect(zeroSheet.find((row) => row.form === "Form 1040" && row.line === "32c")?.amountCents).toBe(
      zeroRepaymentResult.federal.netPremiumTaxCreditCents,
    );
    expect(zeroSheet.find((row) => row.form === "Form 1040" && row.line === "24c")?.amountCents).toBe(
      zeroRepaymentResult.federal.totalTaxCents,
    );
    expect(() => reconcileTransferSheet(zeroRepaymentResult, zeroSheet)).not.toThrow();

    const positiveRepaymentInput = TaxReturnInputSchema.parse(marketplaceDraft(2026, 95_000, 5_400, false));
    const positiveRepaymentResult = calculateReturn(positiveRepaymentInput);
    expect(positiveRepaymentResult.federal.excessAptcRepaymentCents).toBeGreaterThan(0);
    const positiveSheet = buildFilingTransferSheet(positiveRepaymentResult);
    expect(positiveSheet.find((row) => row.form === "Form 8962" && row.line === "27 (Sch 2 L1a)")?.amountCents).toBe(
      positiveRepaymentResult.federal.excessAptcRepaymentCents,
    );
    expect(() => reconcileTransferSheet(positiveRepaymentResult, positiveSheet)).not.toThrow();

    const drifted8962 = positiveSheet.map((row) =>
      row.form === "Form 8962" && row.line === "27 (Sch 2 L1a)" ? { ...row, line: "29 (Sch 2 L1a)" } : row,
    );
    expect(() => reconcileTransferSheet(positiveRepaymentResult, drifted8962)).toThrow(ExportReconciliationError);

    const drifted24 = positiveSheet.map((row) => (row.form === "Form 1040" && row.line === "24c" ? { ...row, line: "24" } : row));
    expect(() => reconcileTransferSheet(positiveRepaymentResult, drifted24)).toThrow(ExportReconciliationError);

    const drifted32 = zeroSheet.map((row) => (row.form === "Form 1040" && row.line === "32c" ? { ...row, line: "32" } : row));
    expect(() => reconcileTransferSheet(zeroRepaymentResult, drifted32)).toThrow(ExportReconciliationError);
  });

  it("cites Form 1040 line 13b in 2026 Form 8995 and Form 8995-A section 199A(i) minimum notices", () => {
    const f8995Input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: dollars(50_000), box2FedWithheldCents: dollars(1_000) }],
      qbiTrades: [
        { id: "t1", name: "Trade 1", qbiCents: dollars(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "t2", name: "Trade 2", qbiCents: dollars(600), w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
    });
    const f8995Result = calculateReturn(f8995Input);
    expect(f8995Result.invariants).toEqual([]);
    const f8995Mapped = mapForm8995Fields(f8995Input, f8995Result);
    const f8995Notice = f8995Mapped.manualSteps.find((step) => step.code === "FORM_8995_QBI_MINIMUM_2026");
    expect(f8995Notice?.message).toContain("Form 1040, line 13b.");
    expect(f8995Notice?.message).not.toContain("Form 1040, line 13a");

    const f8995aInput = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: dollars(300_000),
          box2FedWithheldCents: dollars(90_000),
          box3SsWagesCents: dollars(184_500),
        },
      ],
      scheduleCNetProfitCents: dollars(1_500),
      qbiMaterialParticipation: true,
    });
    const f8995aResult = calculateReturn(f8995aInput);
    expect(f8995aResult.invariants).toEqual([]);
    const f8995aMapped = mapForm8995AFields(f8995aInput, f8995aResult);
    const f8995aNotice = f8995aMapped.manualSteps.find((step) => step.code === "FORM_8995A_QBI_MINIMUM_2026");
    expect(f8995aNotice?.message).toContain("Form 1040, line 13b.");
    expect(f8995aNotice?.message).not.toContain("Form 1040, line 13a");
  });

  it("Property: FORM_8995A_MISMATCH cites line 13 for 2024, line 13a for 2025, and line 13b for 2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2024 | 2025 | 2026>(2024, 2025, 2026),
        fc.integer({ min: 300_000, max: 450_000 }),
        fc.integer({ min: 20_000, max: 80_000 }),
        (taxYear, wagesDollars, scheduleCDollars) => {
          const input = TaxReturnInputSchema.parse(aboveThresholdQbiDraft(taxYear, wagesDollars, scheduleCDollars));
          const result = calculateReturn(input);
          expect(result.federal.qbiAboveThreshold).toBe(true);
          expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);

          const mismatchedResult = {
            ...result,
            federal: { ...result.federal, qbiDeductionCents: result.federal.qbiDeductionCents - dollars(50) },
          };
          const mapped = mapForm8995AFields(input, mismatchedResult);
          expect(mapped.divergence?.code).toBe("FORM_8995A_MISMATCH");
          expect(mapped.divergence?.message).toContain(`Form 1040, line ${expected1040QbiLine(taxYear)}.`);
        },
      ),
      { numRuns: 15, seed: 20260402 },
    );
  });

  it("Property: Inspect resolves calculation traces for year-aware Form 1040 total tax, other payments, and Form 8962 repayment rows in 2023-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<2023 | 2024 | 2025 | 2026>(2023, 2024, 2025, 2026),
        fc.integer({ min: 18_000, max: 110_000 }),
        fc.integer({ min: 100, max: 6_000 }),
        (taxYear, wagesDollars, annualAptcDollars) => {
          const input = TaxReturnInputSchema.parse(marketplaceDraft(taxYear, wagesDollars, annualAptcDollars, wagesDollars < 20_000));
          const result = calculateReturn(input);
          const sheet = buildFilingTransferSheet(result);
          const traces = mirrorTrace(input, result);
          const index = buildTraceIndex(traces);

          const expectedTotalTaxLine = expected1040TotalTaxLine(taxYear);
          const expectedOtherPaymentsLine = expected1040OtherPaymentsLine(taxYear);
          const expectedRepaymentLine = taxYear >= 2026 ? "27" : "29";
          const expectedRepaymentSheetLine = expectedForm8962RepaymentLine(taxYear);

          const totalTaxRow = sheet.find((row) => row.form === "Form 1040" && row.line === expectedTotalTaxLine);
          if (!totalTaxRow) throw new Error(`Missing Form 1040 ${expectedTotalTaxLine} row for ${taxYear}`);
          const totalTaxTrace = traceForRow(totalTaxRow, index);
          expect(totalTaxTrace?.form).toBe("Form 1040");
          expect(totalTaxTrace?.line).toBe(expectedTotalTaxLine);
          expect(totalTaxTrace?.amountCents).toBe(result.federal.totalTaxCents);
          expect(totalTaxTrace?.steps.length).toBeGreaterThan(0);
          expect(traceForFormLine("Form 1040", expectedTotalTaxLine, index)).toBe(totalTaxTrace);

          const repaymentRow = sheet.find((row) => row.form === "Form 8962" && row.line === expectedRepaymentSheetLine);
          if (!repaymentRow) throw new Error(`Missing Form 8962 ${expectedRepaymentSheetLine} row for ${taxYear}`);
          const repaymentTrace = traceForRow(repaymentRow, index);
          expect(repaymentTrace?.form).toBe("Form 8962");
          expect(repaymentTrace?.line).toBe(expectedRepaymentLine);
          expect(repaymentTrace?.amountCents).toBe(result.federal.excessAptcRepaymentCents);
          expect(repaymentTrace?.steps.length).toBeGreaterThan(0);
          expect(traceForFormLine("Form 8962", expectedRepaymentSheetLine, index)).toBe(repaymentTrace);

          const otherPaymentsRow = sheet.find((row) => row.form === "Form 1040" && row.line === expectedOtherPaymentsLine);
          if (otherPaymentsRow) {
            const otherPaymentsTrace = traceForRow(otherPaymentsRow, index);
            expect(otherPaymentsTrace?.form).toBe("Form 1040");
            expect(otherPaymentsTrace?.line).toBe(expectedOtherPaymentsLine);
            expect(otherPaymentsTrace?.amountCents).toBe(otherPaymentsRow.amountCents);
            expect(otherPaymentsTrace?.steps.length).toBeGreaterThan(0);
            expect(traceForFormLine("Form 1040", expectedOtherPaymentsLine, index)).toBe(otherPaymentsTrace);
          }

          const staleTotalTax = taxYear >= 2026 ? "24" : "24c";
          const staleOtherPayments = taxYear >= 2026 ? "32" : "32c";
          const staleRepayment = taxYear >= 2026 ? "29" : "27";
          expect(traces.some((trace) => trace.form === "Form 1040" && trace.line === staleTotalTax)).toBe(false);
          expect(traces.some((trace) => trace.form === "Form 1040" && trace.line === staleOtherPayments)).toBe(false);
          expect(traces.some((trace) => trace.form === "Form 8962" && trace.line === staleRepayment)).toBe(false);
        },
      ),
      { numRuns: 40, seed: 20260403 },
    );
  });
});
