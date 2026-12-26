import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { reconcileOfficialPdfFields, reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

function roundHalfUp(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const rounded = Math.floor((abs + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

function parseDollars(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[$,\s]/g, "");
  const negative = cleaned.startsWith("(") && cleaned.endsWith(")");
  const body = negative ? cleaned.slice(1, -1) : cleaned;
  return Math.round(Number(body) * 100) * (negative ? -1 : 1);
}

describe("Form 1040 line 1a / 1h / 1z clergy excess housing allowance export", () => {
  it("reports excess clergy housing allowance on line 1h instead of line 1a for 2025 and 2026", () => {
    runProperty({
      name: "clergy-excess-housing-allowance-line1h-roundtrip",
      runs: 80,
      baseSeed: 0xc1e7_1040,
      generate: (rng) => {
        const taxYear = rng.pick([2025, 2026] as const);
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        const filingStatus = rng.pick(["single", "mfj", "mfs"] as const);
        const w2WagesCents = rng.cents(10_000, 120_000, true);
        const housingAllowanceCents = rng.cents(8_000, 36_000, true);
        const hasExcess = rng.bool(0.75);
        const bindingExpenses = hasExcess
          ? rng.cents(1_000, Math.max(1_000, Math.floor(housingAllowanceCents / 100) - 500), true)
          : housingAllowanceCents + rng.cents(0, 10_000, true);
        const fairRentalValueCents = rng.bool(0.5)
          ? bindingExpenses + rng.cents(0, 15_000, true)
          : hasExcess
            ? rng.cents(1_000, Math.max(1_000, Math.floor(housingAllowanceCents / 100) - 500), true)
            : housingAllowanceCents + rng.cents(0, 15_000, true);
        const includeExcessDeferral = rng.bool(0.35);
        const deferralLimit = taxYear === 2026 ? 24_500 : 23_500;
        const box12D = includeExcessDeferral ? d(deferralLimit) + rng.cents(500, 4_000, true) : d(10_000);
        return {
          taxYear,
          roundingMode,
          filingStatus,
          w2WagesCents,
          housingAllowanceCents,
          housingExpensesCents: bindingExpenses,
          fairRentalValueCents,
          includeExcessDeferral,
          deferralLimitCents: d(deferralLimit),
          box12D,
        };
      },
      check: (g) => {
        const wholeDollar = g.roundingMode === "wholeDollar";
        const draft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          roundingMode: g.roundingMode,
          state: "none",
          primaryAge: 42,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "First Community Church",
              box1WagesCents: g.w2WagesCents,
              box2FedWithheldCents: d(5_000),
              box12: [{ code: "D", amountCents: g.box12D }],
            },
          ],
          clergyTax: {
            owner: "primary",
            housingAllowanceCents: g.housingAllowanceCents,
            housingExpensesCents: g.housingExpensesCents,
            fairRentalValueCents: g.fairRentalValueCents,
          },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const rHousing = roundHalfUp(g.housingAllowanceCents, wholeDollar);
        const rExpenses = roundHalfUp(g.housingExpensesCents, wholeDollar);
        const rFrv = roundHalfUp(g.fairRentalValueCents, wholeDollar);
        const expectedExcluded = Math.min(rHousing, rExpenses, rFrv);
        const expectedClergyExcess = Math.max(0, rHousing - expectedExcluded);
        const expectedDeferralExcess = g.includeExcessDeferral ? Math.max(0, roundHalfUp(g.box12D, wholeDollar) - g.deferralLimitCents) : 0;
        const expectedLine1a = roundHalfUp(g.w2WagesCents, wholeDollar);
        const expectedLine1h = expectedClergyExcess + expectedDeferralExcess;
        const expectedLine1z = expectedLine1a + expectedLine1h;

        expect(result.federal.clergyTax?.taxableExcessHousingAllowanceCents).toBe(expectedClergyExcess);
        expect(result.federal.wagesCents).toBe(expectedLine1z);

        const F = g.taxYear === 2026 ? FORM_1040_2026_FIELDS : FORM_1040_FIELDS;
        const f1040 = g.taxYear === 2026 ? mapForm10402026Fields(input, result) : mapForm1040Fields(input, result);
        expect(parseDollars(f1040.text[F.line1aWages])).toBe(expectedLine1a);
        expect(parseDollars(f1040.text[F.line1hOtherEarnedIncome])).toBe(expectedLine1h);
        expect(parseDollars(f1040.text[F.line1zTotalWages])).toBe(expectedLine1z);

        if (expectedLine1h === 0) {
          expect(f1040.text[F.line1hOtherEarnedIncome]).toBeUndefined();
          expect(f1040.text[F.line1hOtherEarnedIncomeType]).toBeUndefined();
        } else if (expectedClergyExcess > 0 && expectedDeferralExcess === 0) {
          expect(f1040.text[F.line1hOtherEarnedIncomeType]).toBe("Excess allowance");
        } else if (expectedDeferralExcess > 0 && expectedClergyExcess === 0) {
          expect(f1040.text[F.line1hOtherEarnedIncomeType]).toBe("Excess 402(g) deferrals");
        } else {
          const typeText = f1040.text[F.line1hOtherEarnedIncomeType] ?? "";
          expect(typeText).toContain("402(g)");
          expect(typeText.toLowerCase()).toContain("allowance");
        }

        const sheet = buildFilingTransferSheet(result);
        const row1a = sheet.find((r) => r.form === "Form 1040" && r.line === "1a");
        const row1h = sheet.find((r) => r.form === "Form 1040" && r.line === "1h");
        const row1z = sheet.find((r) => r.form === "Form 1040" && r.line === "1z");
        expect(row1a?.amountCents).toBe(expectedLine1a);
        if (expectedLine1h > 0) {
          expect(row1h?.amountCents).toBe(expectedLine1h);
          expect(row1z?.amountCents).toBe(expectedLine1z);
        } else {
          expect(row1h).toBeUndefined();
          expect(row1z).toBeUndefined();
        }

        expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
        expect(() => reconcileOfficialPdfFields(input, result, { transferSheet: sheet, form1040: f1040 })).not.toThrow();
        expect(() => exportTxf(input, result)).not.toThrow();

        const prov = buildReturnProvenance(input, result);
        const line1aProv = prov.federal.find((line) => line.line === "1a");
        const line1zProv = prov.federal.find((line) => line.line === "1z");
        expect(line1aProv?.amountCents).toBe(expectedLine1a);
        expect(line1zProv?.amountCents).toBe(expectedLine1z);
        expect(line1zProv?.steps.find((s) => s.ruleId === "1040.1z.wages")?.amountCents).toBe(expectedLine1a);
        const clergyStep = line1zProv?.steps.find((s) => s.ruleId === "1040.1h.excess-allowance");
        const deferralStep = line1zProv?.steps.find((s) => s.ruleId === "1040.1h.excess-402g");
        if (expectedClergyExcess > 0) {
          expect(clergyStep?.amountCents).toBe(expectedClergyExcess);
          const allowanceFact = line1zProv?.given.find((f) => f.id.endsWith("clergy.allowance"))?.amountCents;
          const expensesFact = line1zProv?.given.find((f) => f.id.endsWith("clergy.expenses"))?.amountCents;
          const frvFact = line1zProv?.given.find((f) => f.id.endsWith("clergy.frv"))?.amountCents;
          expect(allowanceFact).toBe(rHousing);
          expect(expensesFact).toBe(rExpenses);
          expect(frvFact).toBe(rFrv);
          expect(Math.max(0, (allowanceFact ?? 0) - Math.min(allowanceFact ?? 0, expensesFact ?? 0, frvFact ?? 0))).toBe(
            expectedClergyExcess,
          );
        } else expect(clergyStep).toBeUndefined();
        if (expectedDeferralExcess > 0) expect(deferralStep?.amountCents).toBe(expectedDeferralExcess);
        else expect(deferralStep).toBeUndefined();
        if (expectedLine1h > 0) {
          expect(line1zProv?.steps.find((s) => s.ruleId === "1040.1z.total")?.amountCents).toBe(expectedLine1z);
          expect(expectedLine1a + (clergyStep?.amountCents ?? 0) + (deferralStep?.amountCents ?? 0)).toBe(expectedLine1z);
        }

        const receipt1z = buildCalculationReceipts(input, result).receipts.find((r) => r.id === "f1040.1z");
        expect(receipt1z?.amountCents).toBe(expectedLine1z);
        const clergyReceiptFact = receipt1z?.inputs.find((f) => f.factId === "clergy.excess_allowance");
        if (expectedClergyExcess > 0) {
          expect(clergyReceiptFact?.amountCents).toBe(expectedClergyExcess);
        } else {
          expect(clergyReceiptFact).toBeUndefined();
        }
        if (expectedDeferralExcess === 0) {
          expect(receipt1z?.steps[0]?.amountCents).toBe(expectedLine1a);
        }

        if (expectedClergyExcess > 0) {
          const corrupted1040 = {
            ...f1040,
            text: {
              ...f1040.text,
              [F.line1aWages]: String((expectedLine1a + expectedClergyExcess) / 100),
              [F.line1hOtherEarnedIncome]: String(expectedDeferralExcess / 100),
            },
          };
          expect(() => reconcileOfficialPdfFields(input, result, { form1040: corrupted1040 })).toThrow();
          const corruptedSheet = sheet.map((row) =>
            row.form === "Form 1040" && row.line === "1a"
              ? { ...row, amountCents: expectedLine1a + expectedClergyExcess }
              : row.form === "Form 1040" && row.line === "1h"
                ? { ...row, amountCents: expectedDeferralExcess }
                : row,
          );
          expect(() => reconcileTransferSheet(result, corruptedSheet)).toThrow();
        }
      },
    });
  });

  it("keeps spouse clergy excess housing allowance on line 1h for MFJ", () => {
    const baseClergy = {
      owner: "spouse" as const,
      housingAllowanceCents: d(24_000),
      housingExpensesCents: d(18_000),
      fairRentalValueCents: d(22_000),
    };
    const mfj = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "spouse", employer: "Parish", box1WagesCents: d(50_000), box2FedWithheldCents: d(4_000) }],
      clergyTax: baseClergy,
    });
    const mfjResult = calculateReturn(mfj);
    expect(mfjResult.federal.clergyTax?.taxableExcessHousingAllowanceCents).toBe(d(6_000));
    const mfj1040 = mapForm1040Fields(mfj, mfjResult);
    expect(parseDollars(mfj1040.text[FORM_1040_FIELDS.line1aWages])).toBe(d(50_000));
    expect(parseDollars(mfj1040.text[FORM_1040_FIELDS.line1hOtherEarnedIncome])).toBe(d(6_000));
    expect(mfj1040.text[FORM_1040_FIELDS.line1hOtherEarnedIncomeType]).toBe("Excess allowance");
    expect(parseDollars(mfj1040.text[FORM_1040_FIELDS.line1zTotalWages])).toBe(d(56_000));
    expect(() =>
      reconcileOfficialPdfFields(mfj, mfjResult, { transferSheet: buildFilingTransferSheet(mfjResult), form1040: mfj1040 }),
    ).not.toThrow();
    const prov = buildReturnProvenance(mfj, mfjResult);
    expect(prov.federal.find((line) => line.line === "1a")?.amountCents).toBe(d(50_000));
    const line1zProv = prov.federal.find((line) => line.line === "1z");
    expect(line1zProv?.amountCents).toBe(d(56_000));
    expect(line1zProv?.steps.find((s) => s.ruleId === "1040.1z.wages")?.amountCents).toBe(d(50_000));
    expect(line1zProv?.steps.find((s) => s.ruleId === "1040.1h.excess-allowance")?.amountCents).toBe(d(6_000));
    expect(line1zProv?.steps.find((s) => s.ruleId === "1040.1z.total")?.amountCents).toBe(d(56_000));
  });

  it("rounds displayed clergy housing allowance provenance facts consistently in whole-dollar mode", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Parish", box1WagesCents: d(50_000), box2FedWithheldCents: d(4_000) }],
      clergyTax: { owner: "primary", housingAllowanceCents: 24_000_50, housingExpensesCents: 18_000_50, fairRentalValueCents: 22_000_30 },
    });
    const result = calculateReturn(input);
    expect(result.federal.clergyTax?.taxableExcessHousingAllowanceCents).toBe(d(6_000));
    const prov = buildReturnProvenance(input, result);
    const line1zProv = prov.federal.find((line) => line.line === "1z");
    const allowanceFact = line1zProv?.given.find((f) => f.id.endsWith("clergy.allowance"))?.amountCents;
    const expensesFact = line1zProv?.given.find((f) => f.id.endsWith("clergy.expenses"))?.amountCents;
    const frvFact = line1zProv?.given.find((f) => f.id.endsWith("clergy.frv"))?.amountCents;
    expect(allowanceFact).toBe(d(24_001));
    expect(expensesFact).toBe(d(18_001));
    expect(frvFact).toBe(d(22_000));
    expect((allowanceFact ?? 0) - Math.min(allowanceFact ?? 0, expensesFact ?? 0, frvFact ?? 0)).toBe(d(6_000));
    expect(line1zProv?.steps.find((s) => s.ruleId === "1040.1h.excess-allowance")?.amountCents).toBe(d(6_000));
  });
});
