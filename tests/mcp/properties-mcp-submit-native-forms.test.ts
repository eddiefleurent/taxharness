import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { type DocState, engineRecord } from "../../src/mcp/submit/records.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

async function submit(args: unknown): Promise<Record<string, unknown>> {
  const result = await dispatchLocalSubmitExtraction(args);
  expect(result.isError).toBeUndefined();
  return payloadOf(result);
}

const W2_CENTS_DOC = {
  w2s: [
    {
      payerOrEmployerName: "Acme Payroll",
      box1WagesCents: 6_000_000,
      box2FedWithheldCents: 500_000,
      box3SsWagesCents: 6_000_000,
      socialSecurityTaxWithheldCents: 372_000,
      box5MedicareWagesCents: 6_000_000,
      box6MedicareWithheldCents: 87_000,
    },
  ],
};

const FORM1098T_CENTS_NO_PAYER = {
  form1098Ts: [{ box1PaymentsReceivedCents: 500_000, box5ScholarshipsGrantsCents: 100_000, box8AtLeastHalfTime: true }],
};

const FORM1095A_ANNUAL_CENTS_ONLY = {
  form1095As: [{ annualEnrollmentPremiumCents: 120_000, annualSlcspCents: 200_000, annualAptcCents: 50_000 }],
};

describe("taxharness_submit_extraction native-only routing and engine fallback guard", () => {
  it("routes standalone integer *Cents Form 1098-T without payerOrEmployerName into Form 8863", async () => {
    const payload = await submit({ documents: [FORM1098T_CENTS_NO_PAYER] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
    expect(payload.documents).toMatchObject([{ status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.form8863?.students).toHaveLength(1);
    expect(draft.form8863?.students[0]?.qualifiedExpensesCents).toBe(400_000);
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("routes paired W-2 and integer *Cents Form 1098-T without payerOrEmployerName without dropping Form 8863", async () => {
    const payload = await submit({ documents: [W2_CENTS_DOC, FORM1098T_CENTS_NO_PAYER] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(2);
    expect(payload.documents).toMatchObject([{ status: "applied" }, { status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.w2s).toHaveLength(1);
    expect(draft.form8863?.students).toHaveLength(1);
    expect(draft.form8863?.students[0]?.qualifiedExpensesCents).toBe(400_000);
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("routes standalone annual-only integer *Cents Form 1095-A without months into Form 8962", async () => {
    const payload = await submit({ documents: [FORM1095A_ANNUAL_CENTS_ONLY] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
    expect(payload.documents).toMatchObject([{ status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.form8962?.annual).toEqual({ enrollmentPremiumsCents: 120_000, slcspCents: 200_000, aptcCents: 50_000 });
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("routes paired W-2 and annual-only integer *Cents Form 1095-A without months without dropping Form 8962", async () => {
    const payload = await submit({ documents: [W2_CENTS_DOC, FORM1095A_ANNUAL_CENTS_ONLY] });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBeGreaterThanOrEqual(2);
    expect(payload.documents).toMatchObject([{ status: "applied" }, { status: "applied" }]);
    const draft = TaxReturnInputSchema.parse(payload.draft);
    expect(draft.w2s).toHaveLength(1);
    expect(draft.form8962?.annual).toEqual({ enrollmentPremiumsCents: 120_000, slcspCents: 200_000, aptcCents: 50_000 });
    expect(calculateReturn(draft).invariants).toEqual([]);
  });

  it("quarantines negative integer *Cents on Form 1098-T and annual-only Form 1095-A instead of silently dropping", async () => {
    const bad1098T = await submit({
      documents: [{ form1098Ts: [{ box1PaymentsReceivedCents: -500_000, box5ScholarshipsGrantsCents: 100_000 }] }],
    });
    expect(bad1098T.needs_review).toContainEqual(
      expect.objectContaining({ code: "money_unexpected_negative", path: "form1098Ts[0].box1PaymentsReceived" }),
    );
    expect(bad1098T.appliedCount).toBe(0);
    expect(bad1098T.documents).toMatchObject([{ status: "needs_review" }]);
    expect(TaxReturnInputSchema.parse(bad1098T.draft).form8863).toBeUndefined();

    const bad1095A = await submit({
      documents: [{ form1095As: [{ annualEnrollmentPremiumCents: -120_000, annualSlcspCents: 200_000, annualAptcCents: 50_000 }] }],
    });
    expect(bad1095A.needs_review).toContainEqual(
      expect.objectContaining({ code: "money_unexpected_negative", path: "form1095As[0].annualEnrollmentPremium" }),
    );
    expect(bad1095A.appliedCount).toBe(0);
    expect(bad1095A.documents).toMatchObject([{ status: "needs_review" }]);
    expect(TaxReturnInputSchema.parse(bad1095A.draft).form8962).toBeUndefined();
  });

  it("rejects unknown fields on integer *Cents Form 1098-T and Form 1095-A with schema_validation", async () => {
    const bad1098T = await submit({ documents: [{ form1098Ts: [{ box1PaymentsReceivedCents: 500_000, unknownTuitionCents: 100 }] }] });
    expect(bad1098T.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation", path: "form1098Ts[0]" }));
    expect(bad1098T.appliedCount).toBe(0);
    expect(TaxReturnInputSchema.parse(bad1098T.draft).form8863).toBeUndefined();

    const bad1095A = await submit({ documents: [{ form1095As: [{ annualEnrollmentPremiumCents: 120_000, unknownPlanCents: 100 }] }] });
    expect(bad1095A.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation", path: "form1095As[0]" }));
    expect(bad1095A.appliedCount).toBe(0);
    expect(TaxReturnInputSchema.parse(bad1095A.draft).form8962).toBeUndefined();
  });

  it.each(["unknownField", "unknownInterestCents"])("rejects engine rows with %s", async (field) => {
    const row = { payer: "Bank", box1InterestCents: 12345, box4FedWithheldCents: 0 };
    const valid = await submit({ documents: [{ form1099Ints: [row] }] });
    expect(TaxReturnInputSchema.parse(valid.draft).form1099Ints[0]?.box1InterestCents).toBe(12345);
    const bad = await submit({ documents: [{ form1099Ints: [{ ...row, [field]: 100 }] }] });
    expect(bad.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation" }));
    expect(bad.appliedCount).toBe(0);
  });

  it("records an unsupported_form finding when engineRecord receives an unrouted key", () => {
    const state: DocState = { pathDigest: "digest-1", extracted: [], counts: {}, findings: [] };
    engineRecord("formUnrouted", { box1Cents: 100 }, 0, 2, state, createNativeRecordSinks(), [], []);
    expect(state.extracted).toEqual([]);
    expect(state.findings).toEqual([
      expect.objectContaining({ code: "unsupported_form", path: "formUnrouted[2]", pathDigest: "digest-1" }),
    ]);
  });
});
