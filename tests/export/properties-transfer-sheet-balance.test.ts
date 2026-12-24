import { describe, expect, it } from "vitest";
import { parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { ExportReconciliationError, reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet, type FilingLine } from "../../src/export/transfer-sheet.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

type BalanceCase = {
  taxYear: 2025 | 2026;
  roundingMode: RoundingMode;
  wagesCents: number;
  withheldCents: number;
  latePaymentCents: number;
  letIrsCalculatePenalty: boolean;
};

type BalanceSnapshot = { line34: number | null; line35a: number | null; line37: number | null; line38: number | null };

const makeReturn = ({
  taxYear,
  roundingMode,
  wagesCents,
  withheldCents,
  latePaymentCents,
  letIrsCalculatePenalty,
}: BalanceCase): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "single",
  roundingMode,
  state: "none",
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
  fedEstimatedPaymentsCents: latePaymentCents,
  form2210: {
    priorYearTaxCents: 40_000_00,
    priorYearAgiCents: 180_000_00,
    letIrsCalculatePenalty: letIrsCalculatePenalty ? true : undefined,
    penaltyTiming: {
      estimatedPayments: latePaymentCents > 0 ? [{ date: `${taxYear + 1}-01-14`, amountCents: latePaymentCents }] : [],
      asOfDate: `${taxYear + 1}-04-15`,
    },
  },
});

const parsedField = (text: Record<string, string>, field: string): number | null => {
  const raw = text[field];
  return raw === undefined ? null : parseFiledDollarCents(raw);
};

const mappedForm1040Snapshot = (input: TaxReturnInputDraft, result: ReturnType<typeof calculateReturn>): BalanceSnapshot => {
  if (input.taxYear === 2026) {
    const { text } = mapForm10402026Fields(input, result);
    return {
      line34: parsedField(text, FORM_1040_2026_FIELDS.line34Overpayment),
      line35a: parsedField(text, FORM_1040_2026_FIELDS.line35aRefunded),
      line37: parsedField(text, FORM_1040_2026_FIELDS.line37AmountOwed),
      line38: parsedField(text, FORM_1040_2026_FIELDS.line38EstimatedTaxPenalty),
    };
  }
  const { text } = mapForm1040Fields(input, result);
  return {
    line34: parsedField(text, FORM_1040_FIELDS.line34Overpayment),
    line35a: parsedField(text, FORM_1040_FIELDS.line35aRefunded),
    line37: parsedField(text, FORM_1040_FIELDS.line37AmountOwed),
    line38: parsedField(text, FORM_1040_FIELDS.line38EstimatedTaxPenalty),
  };
};

const wholeDollars = (cents: number, mode: RoundingMode): number => {
  if (mode === "cents") return cents;
  const magnitude = BigInt(cents < 0 ? -cents : cents);
  const rounded = Number(((magnitude + 50n) / 100n) * 100n);
  return cents < 0 ? -rounded : rounded;
};

const expectedBalanceSnapshot = (result: ReturnType<typeof calculateReturn>): BalanceSnapshot => {
  const f = result.federal;
  const taxCents = wholeDollars(f.totalTaxCents, f.roundingMode);
  const paymentsCents = wholeDollars(f.totalPaymentsCents, f.roundingMode);
  const penaltyCents =
    f.form2210?.letIrsCalculatePenalty === true ? 0 : Math.max(0, wholeDollars(f.form2210?.estimatedPenaltyCents ?? 0, f.roundingMode));
  const differenceCents = paymentsCents - taxCents;
  const owedCents = Math.max(0, penaltyCents - differenceCents);
  return {
    line34: differenceCents >= 0 ? differenceCents : null,
    line35a: owedCents > 0 ? null : differenceCents - penaltyCents,
    line37: owedCents > 0 ? owedCents : null,
    line38: penaltyCents > 0 ? penaltyCents : null,
  };
};

const transferSheetSnapshot = (lines: readonly FilingLine[]): BalanceSnapshot => {
  const find = (line: string) => lines.find((row) => row.form === "Form 1040" && row.line === line)?.amountCents ?? null;
  return { line34: find("34"), line35a: find("35a"), line37: find("37"), line38: find("38") };
};

describe("Transfer Sheet balance lines match Form 1040 lines 34, 35a, 37, and 38", () => {
  it("matches mapForm1040Fields and mapForm10402026Fields across rounding modes, penalties, and tax years", () => {
    const seen = new Set<string>();
    runProperty({
      name: "transfer-sheet-balance-parity",
      runs: 120,
      baseSeed: 34_35_37_38,
      generate: (rng): BalanceCase => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(80_000, 160_000) * 100 + rng.int(0, 99),
        withheldCents: rng.int(0, 15_000) * 100 + rng.int(0, 99),
        latePaymentCents: rng.int(0, 35_000) * 100 + rng.int(0, 99),
        letIrsCalculatePenalty: rng.int(0, 3) === 0,
      }),
      check: (testCase) => {
        const input = makeReturn(testCase);
        const result = calculateReturn(input);
        const expected = expectedBalanceSnapshot(result);
        const sheet = buildFilingTransferSheet(result);
        const actual = transferSheetSnapshot(sheet);
        expect(actual).toEqual(expected);
        expect(mappedForm1040Snapshot(input, result)).toEqual(expected);
        expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
        const provenance = buildReturnProvenance(TaxReturnInputSchema.parse(input), result);
        const line35aTrace = provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === "35a");
        if (actual.line35a === null) {
          expect(line35aTrace).toBeUndefined();
        } else {
          expect(line35aTrace?.form).toBe("Form 1040");
          expect(line35aTrace?.line).toBe("35a");
          expect(line35aTrace?.amountCents).toBe(expected.line35a);
          expect(line35aTrace?.steps.length ?? 0).toBeGreaterThan(0);
        }

        seen.add(`year-${testCase.taxYear}`);
        seen.add(`mode-${testCase.roundingMode}`);
        if (testCase.letIrsCalculatePenalty) {
          expect(actual.line38).toBeNull();
          seen.add("let-irs-calculate");
        }
        if (actual.line34 !== null && actual.line37 !== null) {
          expect(actual.line35a).toBeNull();
          seen.add("overpayment-under-penalty");
        } else if (actual.line35a !== null && actual.line38 !== null) {
          expect(actual.line37).toBeNull();
          seen.add("refund-reduced-by-penalty");
        } else if (actual.line37 !== null && actual.line34 === null) {
          expect(actual.line35a).toBeNull();
          seen.add("balance-due");
        } else if (actual.line35a !== null && actual.line38 === null) {
          seen.add("refund-no-penalty");
        }
      },
    });
    expect([...seen].sort()).toEqual([
      "balance-due",
      "let-irs-calculate",
      "mode-cents",
      "mode-wholeDollar",
      "overpayment-under-penalty",
      "refund-no-penalty",
      "refund-reduced-by-penalty",
      "year-2025",
      "year-2026",
    ]);
  });

  it("emits Line 34 and Line 35a as $0.00 when a small negative balance rounds to zero in wholeDollar mode", () => {
    for (const taxYear of [2025, 2026] as const) {
      const input: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 95_000_00, box2FedWithheldCents: 0 }],
      };
      const base = calculateReturn(input);
      const wholeTax = Math.round(base.federal.totalTaxCents / 100) * 100;
      for (const deficitCents of [1, 17, 49]) {
        const paymentsCents = sumSafeCents([wholeTax, -deficitCents]);
        const result = {
          ...base,
          federal: {
            ...base.federal,
            roundingMode: "wholeDollar" as const,
            totalTaxCents: wholeTax,
            totalPaymentsCents: paymentsCents,
            refundOrOwedCents: -deficitCents,
          },
        };
        expect(result.federal.refundOrOwedCents).toBeLessThan(0);
        const expected = expectedBalanceSnapshot(result);
        const sheet = buildFilingTransferSheet(result);
        const actual = transferSheetSnapshot(sheet);
        expect(actual).toEqual(expected);
        expect(mappedForm1040Snapshot(input, result)).toEqual(expected);
        expect(actual).toEqual({ line34: 0, line35a: 0, line37: null, line38: null });
        expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
      }
    }
  });

  it("emits Line 34 and Line 37 without Line 35a when overpayment is smaller than the penalty", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const roundingMode of ROUNDING_MODES) {
        const probe = makeReturn({
          taxYear,
          roundingMode,
          wagesCents: 140_000_37,
          withheldCents: 0,
          latePaymentCents: 25_000_00,
          letIrsCalculatePenalty: false,
        });
        const probeResult = calculateReturn(probe);
        const targetPayments = sumSafeCents([probeResult.federal.totalTaxCents, 100_37]);
        const input = makeReturn({
          taxYear,
          roundingMode,
          wagesCents: 140_000_37,
          withheldCents: 0,
          latePaymentCents: targetPayments,
          letIrsCalculatePenalty: false,
        });
        const result = calculateReturn(input);
        const expected = expectedBalanceSnapshot(result);
        const sheet = buildFilingTransferSheet(result);
        const actual = transferSheetSnapshot(sheet);
        expect(actual).toEqual(expected);
        expect(mappedForm1040Snapshot(input, result)).toEqual(expected);
        expect(actual.line34).not.toBeNull();
        expect(actual.line34).toBeGreaterThanOrEqual(0);
        expect(actual.line35a).toBeNull();
        expect(actual.line37).not.toBeNull();
        expect(actual.line37).toBeGreaterThan(0);
        expect(actual.line38).not.toBeNull();
        expect(actual.line38).toBeGreaterThan(actual.line34 ?? 0);
        expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
      }
    }
  });

  it("rejects unexpected inactive balance lines and unrounded amounts in reconcileTransferSheet", () => {
    const refundInput = makeReturn({
      taxYear: 2025,
      roundingMode: "wholeDollar",
      wagesCents: 90_000_00,
      withheldCents: 20_000_43,
      latePaymentCents: 0,
      letIrsCalculatePenalty: true,
    });
    const refundResult = calculateReturn(refundInput);
    const refundSheet = buildFilingTransferSheet(refundResult);
    expect(() => reconcileTransferSheet(refundResult, refundSheet)).not.toThrow();

    const withUnexpected37: FilingLine[] = [
      ...refundSheet,
      { form: "Form 1040", line: "37", label: "Federal amount owed", amountCents: 0 },
    ];
    expect(() => reconcileTransferSheet(refundResult, withUnexpected37)).toThrow(ExportReconciliationError);

    const withUnexpected38: FilingLine[] = [
      ...refundSheet,
      { form: "Form 1040", line: "38", label: "Estimated tax penalty", amountCents: 0 },
    ];
    expect(() => reconcileTransferSheet(refundResult, withUnexpected38)).toThrow(ExportReconciliationError);

    const missing35a = refundSheet.filter((row) => !(row.form === "Form 1040" && row.line === "35a"));
    expect(() => reconcileTransferSheet(refundResult, missing35a)).toThrow(ExportReconciliationError);

    const unroundedRefundResult = {
      ...refundResult,
      federal: {
        ...refundResult.federal,
        totalPaymentsCents: sumSafeCents([refundResult.federal.totalPaymentsCents, 43]),
        refundOrOwedCents: sumSafeCents([refundResult.federal.refundOrOwedCents, 43]),
      },
    };
    const unroundedRefundSheet = buildFilingTransferSheet(unroundedRefundResult);
    expect(() => reconcileTransferSheet(unroundedRefundResult, unroundedRefundSheet)).not.toThrow();
    const rawLine34 = unroundedRefundSheet.map((row) =>
      row.form === "Form 1040" && row.line === "34" ? { ...row, amountCents: unroundedRefundResult.federal.refundOrOwedCents } : row,
    );
    expect(unroundedRefundResult.federal.refundOrOwedCents % 100).not.toBe(0);
    expect(() => reconcileTransferSheet(unroundedRefundResult, rawLine34)).toThrow(ExportReconciliationError);

    const dueInput = makeReturn({
      taxYear: 2025,
      roundingMode: "wholeDollar",
      wagesCents: 140_000_37,
      withheldCents: 5_000_00,
      latePaymentCents: 0,
      letIrsCalculatePenalty: false,
    });
    const dueBase = calculateReturn(dueInput);
    const dueResult = {
      ...dueBase,
      federal: {
        ...dueBase.federal,
        form2210: dueBase.federal.form2210 ? { ...dueBase.federal.form2210, estimatedPenaltyCents: 450_43 } : undefined,
      },
    };
    const dueSheet = buildFilingTransferSheet(dueResult);
    expect(() => reconcileTransferSheet(dueResult, dueSheet)).not.toThrow();

    const rawLine38 = dueSheet.map((row) => (row.form === "Form 1040" && row.line === "38" ? { ...row, amountCents: 450_43 } : row));
    expect(() => reconcileTransferSheet(dueResult, rawLine38)).toThrow(ExportReconciliationError);

    const withUnexpected34: FilingLine[] = [...dueSheet, { form: "Form 1040", line: "34", label: "Federal overpayment", amountCents: 0 }];
    expect(() => reconcileTransferSheet(dueResult, withUnexpected34)).toThrow(ExportReconciliationError);

    const withUnexpected35a: FilingLine[] = [...dueSheet, { form: "Form 1040", line: "35a", label: "Federal refund", amountCents: 0 }];
    expect(() => reconcileTransferSheet(dueResult, withUnexpected35a)).toThrow(ExportReconciliationError);
  });
});
