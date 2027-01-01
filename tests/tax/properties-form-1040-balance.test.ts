import { describe, expect, it } from "vitest";
import { parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { form1040VBalanceDueCents, mapForm1040VFields } from "../../src/export/federal/f1040v-fields.js";
import { buildFilingTransferSheet } from "../../src/export/filing-pack.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { compareAgainstFiled1040 } from "../../src/tax/cross-check-1040.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040BalanceLines, form1040NetBalanceCents } from "../../src/tax/form-1040-balance.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { buildTaxWaterfall } from "../../src/ui/review/tax-waterfall.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

type Case = {
  roundingMode: (typeof ROUNDING_MODES)[number];
  withheldCents: number;
  latePaymentCents: number;
  letIrsCalculatePenalty: boolean;
};

const household = ({ roundingMode, withheldCents, latePaymentCents, letIrsCalculatePenalty }: Case): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  roundingMode,
  state: "none",
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 140_000_37, box2FedWithheldCents: withheldCents }],
  fedEstimatedPaymentsCents: latePaymentCents,
  form2210: {
    priorYearTaxCents: 40_000_00,
    priorYearAgiCents: 180_000_00,
    letIrsCalculatePenalty: letIrsCalculatePenalty ? true : undefined,
    penaltyTiming: {
      estimatedPayments: latePaymentCents > 0 ? [{ date: "2026-01-14", amountCents: latePaymentCents }] : [],
      asOfDate: "2026-04-15",
    },
  },
});

const cents = (text: Record<string, string>, field: string): number | null => {
  const raw = text[field];
  return raw === undefined ? null : parseFiledDollarCents(raw);
};

describe("Form 1040 lines 34, 35a and 37 carry the line 38 penalty", () => {
  it("matches the IRS balance rule across refunds, penalties larger than the refund and balances due", () => {
    const seen = new Set<string>();
    runProperty({
      name: "Form 1040 balance with estimated tax penalty",
      runs: 60,
      baseSeed: 37_038,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        withheldCents: rng.int(0, 12_000) * 100 + rng.int(0, 99),
        latePaymentCents: rng.int(0, 30_000) * 100 + rng.int(0, 99),
        letIrsCalculatePenalty: rng.int(0, 3) === 0,
      }),
      check: (testCase) => {
        const input = household(testCase);
        const result = calculateReturn(input);
        const mapped = mapForm1040Fields(input, result);
        const text = mapped.text;
        const tax = cents(text, FORM_1040_FIELDS.line24TotalTax) ?? 0;
        const payments = cents(text, FORM_1040_FIELDS.line33TotalPayments) ?? 0;
        const penalty = cents(text, FORM_1040_FIELDS.line38EstimatedTaxPenalty) ?? 0;
        if (testCase.letIrsCalculatePenalty) expect(penalty).toBe(0);
        const balance = payments - tax;
        const owed = Math.max(0, penalty - balance);
        expect(cents(text, FORM_1040_FIELDS.line34Overpayment)).toBe(balance >= 0 ? balance : null);
        expect(cents(text, FORM_1040_FIELDS.line37AmountOwed)).toBe(owed > 0 ? owed : null);
        expect(cents(text, FORM_1040_FIELDS.line35aRefunded)).toBe(owed > 0 ? null : balance - penalty);
        expect(form1040VBalanceDueCents(result, testCase.letIrsCalculatePenalty)).toBe(owed);
        expect(form1040VBalanceDueCents(result)).toBe(owed);
        if (testCase.roundingMode === "cents") expect(form1040NetBalanceCents(result.federal)).toBe(owed > 0 ? -owed : balance - penalty);
        const provenance = buildReturnProvenance(TaxReturnInputSchema.parse(input), result);
        const explained = (line: string) =>
          provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === line)?.amountCents ?? 0;
        expect([explained("34"), explained("37"), explained("38")]).toEqual([Math.max(0, balance), owed, penalty]);
        const line35aTrace = provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === "35a");
        if (owed > 0) {
          expect(line35aTrace).toBeUndefined();
        } else {
          expect(line35aTrace?.amountCents).toBe(balance - penalty);
          expect(line35aTrace?.steps.length ?? 0).toBeGreaterThan(0);
        }
        const settlement = buildTaxWaterfall(result.federal).at(-1)?.steps.at(-1);
        expect(settlement?.end).toBe(form1040NetBalanceCents(result.federal));
        if (testCase.roundingMode === "cents") expect(settlement?.line).toBe(owed > 0 ? "37" : "34");
        expect(mapForm1040VFields(result, undefined, testCase.letIrsCalculatePenalty) === null).toBe(owed === 0);
        const transferSheet = buildFilingTransferSheet(result);
        reconcileOfficialPdfFields(input, result, { form1040: mapped, transferSheet });
        expect(transferSheet.some((row) => row.form === "Form 1040" && row.line === "38")).toBe(penalty > 0);
        const refund = Math.max(0, balance - penalty);
        const crossCheck = compareAgainstFiled1040(result, {
          ...(refund > 0 && { line34RefundCents: refund }),
          ...(owed > 0 && { line37AmountOwedCents: owed }),
        });
        expect(crossCheck.summary.mismatchCount).toBe(0);
        const cc34 = crossCheck.rows.find((row) => row.line === "34")?.taxHarnessCents ?? 0;
        const cc37 = crossCheck.rows.find((row) => row.line === "37")?.taxHarnessCents ?? 0;
        expect(cc34 > 0 && cc37 > 0).toBe(false);
        if (penalty > 0) seen.add(balance <= 0 ? "due" : penalty < balance ? "refund-reduced" : "penalty-exceeds-refund");
      },
    });
    expect([...seen].sort()).toEqual(["due", "penalty-exceeds-refund", "refund-reduced"]);
  });

  it("reduces the refund by the penalty and owes only the excess", () => {
    const input = household({ roundingMode: "cents", withheldCents: 0, latePaymentCents: 0, letIrsCalculatePenalty: false });
    const federal = calculateReturn(input).federal;
    const lines = (paymentsCents: number, penaltyCents: number) =>
      form1040BalanceLines({
        ...federal,
        roundingMode: "cents",
        totalTaxCents: 10_000_00,
        totalPaymentsCents: paymentsCents,
        form2210: federal.form2210 ? { ...federal.form2210, estimatedPenaltyCents: penaltyCents } : undefined,
      });
    expect(lines(12_000_00, 300_00)).toMatchObject({ overpaymentCents: 2_000_00, refundCents: 1_700_00, owedCents: 0 });
    expect(lines(10_100_00, 300_00)).toMatchObject({ overpaymentCents: 100_00, refundCents: 0, owedCents: 200_00 });
    expect(lines(9_000_00, 300_00)).toMatchObject({ overpaymentCents: 0, refundCents: 0, owedCents: 1_300_00 });
    expect(lines(10_000_00, 0)).toMatchObject({ overpaymentCents: 0, refundCents: 0, owedCents: 0 });
  });

  it("omits line 35a provenance on a balance-due return with an estimated tax penalty", () => {
    const input = household({ roundingMode: "cents", withheldCents: 0, latePaymentCents: 0, letIrsCalculatePenalty: false });
    const base = calculateReturn(input);
    const result = {
      ...base,
      federal: {
        ...base.federal,
        roundingMode: "cents" as const,
        totalTaxCents: 12_000_00,
        totalPaymentsCents: 10_800_00,
        refundOrOwedCents: -1_200_00,
        form2210: base.federal.form2210 ? { ...base.federal.form2210, estimatedPenaltyCents: 300_00 } : undefined,
      },
    };
    expect(result.federal.form2210?.estimatedPenaltyCents).toBe(300_00);
    const provenance = buildReturnProvenance(TaxReturnInputSchema.parse(input), result);
    const byLine = (line: string) => provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === line);
    expect(byLine("34")?.amountCents).toBe(0);
    expect(byLine("37")?.amountCents).toBe(1_500_00);
    expect(byLine("38")?.amountCents).toBe(300_00);
    expect(byLine("35a")).toBeUndefined();
    expect(provenance.federal.some((entry) => entry.line === "35a")).toBe(false);
  });
});
