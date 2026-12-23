import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";
import { handleMcpRequest, type McpToolCallResult } from "../../src/mcp/core/server.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}
async function submit(args: unknown): Promise<Record<string, unknown>> {
  const result = await dispatchLocalSubmitExtraction(args);
  expect(result.isError).toBeUndefined();
  return payloadOf(result);
}
const W2_DOC = {
  sourcePath: "/home/alice/tax-2025/w2-secret.pdf",
  w2s: [
    {
      payerOrEmployerName: "Acme Payroll",
      box1Wages: "60,000.00",
      box2FedWithheld: "5,000.00",
      box3SsWages: "60,000.00",
      box4SsWithheld: "3,720.00",
      box12: [{ code: "dd", amount: "1,200.50" }],
    },
  ],
};
const INT_DOC = { formType: "1099-INT", record: { payer: "Secret Bank", box1InterestCents: 12_345, box4FedWithheldCents: 100 } };
const FORM1098_DOC = { form1098s: [{ payerOrEmployerName: "Lender", box1MortgageInterest: "10,000.00", propertyTax: "2,000.00" }] };
const FORM1098T_DOC = {
  form1098Ts: [{ payerOrEmployerName: "Uni", box1PaymentsReceived: "5,000.00", box5ScholarshipsGrants: "1,000.00" }],
};

const FORM1095A_DOC = { form1095As: [{ annualEnrollmentPremium: "1,200.00", annualSlcsp: "2,000.00", annualAptc: "500.00" }] };

describe("taxharness_submit_extraction guards", () => {
  it("normalizes W-2 Box 12 codes deterministically and parses printed money to cents", async () => {
    const payload = await submit({ documents: [W2_DOC] });
    const draft = payload.draft as { w2s: Array<Record<string, unknown>> };
    expect(draft.w2s).toHaveLength(1);
    expect(draft.w2s[0]?.box1WagesCents).toBe(6_000_000);
    expect(draft.w2s[0]?.box2FedWithheldCents).toBe(500_000);
    expect(draft.w2s[0]?.box12).toEqual([{ code: "DD", amountCents: 120_050 }]);
    expect(payload.appliedCount).toBe(1);
    expect(payload.needs_review).toEqual([]);
  });

  it("is idempotent: resubmitting the same documents onto the returned draft changes nothing", async () => {
    const first = await submit({ documents: [W2_DOC, INT_DOC] });
    const second = await submit({ draft: first.draft, documents: [W2_DOC, INT_DOC] });
    expect(JSON.stringify(second.draft)).toBe(JSON.stringify(first.draft));
    expect(second.appliedCount).toBe(0);
    expect(Number(second.deduplicatedCount)).toBeGreaterThanOrEqual(2);
    const docs = second.documents as Array<{ status: string }>;
    expect(docs.every((doc) => doc.status === "duplicate")).toBe(true);
  });

  it("quarantines unparseable money in needs_review instead of inventing 0", async () => {
    const payload = await submit({
      documents: [{ w2s: [{ payerOrEmployerName: "Acme", box1Wages: "not-money", box2FedWithheld: "5,000.00" }] }],
    });
    const findings = payload.needs_review as Array<{ code: string; path?: string }>;
    expect(findings.some((f) => f.code === "money_unparseable" && f.path === "w2s[0].box1Wages")).toBe(true);
    const draft = payload.draft as { w2s: Array<{ box1WagesCents: number }> };
    expect(draft.w2s).toHaveLength(0);
    expect(payload.appliedCount).toBe(0);
    const docs = payload.documents as Array<{ status: string }>;
    expect(docs[0]?.status).toBe("needs_review");
  });

  it("quarantines only the broken row when a sibling row parses cleanly", async () => {
    const payload = await submit({
      documents: [
        {
          w2s: [
            { payerOrEmployerName: "Bad", box1Wages: "not-money" },
            { payerOrEmployerName: "Good", box1Wages: "1,000.00", box2FedWithheld: "10.00" },
          ],
        },
      ],
    });
    const draft = payload.draft as { w2s: Array<{ employer: string; box1WagesCents: number }> };
    expect(draft.w2s).toHaveLength(1);
    expect(draft.w2s[0]).toEqual(expect.objectContaining({ employer: "Good", box1WagesCents: 100_000 }));
  });

  it("turns a native negative amount into a needs_review finding without throwing", async () => {
    const payload = await submit({
      documents: [{ w2s: [{ payerOrEmployerName: "Acme", box1Wages: "-100.00", box2FedWithheld: "5.00" }] }],
    });
    const findings = payload.needs_review as Array<{ code: string; path?: string }>;
    expect(findings.some((f) => f.code === "money_unexpected_negative" && f.path === "w2s[0].box1Wages")).toBe(true);
    expect((payload.draft as { w2s: unknown[] }).w2s).toHaveLength(0);
    expect(payload.appliedCount).toBe(0);
  });

  it("turns an engine negative amount into a needs_review finding without throwing", async () => {
    const payload = await submit({
      documents: [
        {
          formType: "w-2",
          record: {
            employer: "Acme",
            box1WagesCents: -100,
            box2FedWithheldCents: 500,
            box3SsWagesCents: 0,
            socialSecurityTaxWithheldCents: 0,
            box5MedicareWagesCents: 0,
            box6MedicareWithheldCents: 0,
          },
        },
      ],
    });
    const findings = payload.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "money_unexpected_negative")).toBe(true);
    expect((payload.draft as { w2s: unknown[] }).w2s).toHaveLength(0);
  });

  it("flags box-total mismatches and keeps submitted amounts unchanged", async () => {
    const payload = await submit({
      documents: [
        {
          capitalLots: [
            {
              payerOrEmployerName: "Broker",
              description: "AAA 10 sh",
              dateAcquired: "2024-01-10",
              dateSold: "2025-02-01",
              term: "long",
              covered: true,
              source: "1099-b",
              proceeds: "100.00",
              basis: "40.00",
              gainLoss: "999.00",
            },
          ],
        },
      ],
    });
    const findings = payload.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "box_total_mismatch")).toBe(true);
    const draft = payload.draft as { capitalLots: Array<{ proceedsCents: number; costBasisCents: number }> };
    expect(draft.capitalLots).toHaveLength(1);
    expect(draft.capitalLots[0]?.proceedsCents).toBe(10_000);
    expect(draft.capitalLots[0]?.costBasisCents).toBe(4_000);
  });

  it("flags W-2 withholding identity mismatches without changing printed withholding", async () => {
    const payload = await submit({
      documents: [{ w2s: [{ payerOrEmployerName: "Acme", box1Wages: "60,000.00", box3SsWages: "60,000.00", box4SsWithheld: "100.00" }] }],
    });
    const findings = payload.needs_review as Array<{ code: string; path?: string }>;
    expect(findings.some((f) => f.code === "w2_identity" && f.path === "w2s[0]")).toBe(true);
    const draft = payload.draft as { w2s: Array<{ socialSecurityTaxWithheldCents: number }> };
    expect(draft.w2s[0]?.socialSecurityTaxWithheldCents).toBe(10_000);
  });

  it("digests sourcePath with keyed HMAC and never echoes the raw path", async () => {
    const payload = await submit({ documents: [W2_DOC] });
    const docs = payload.documents as Array<{ pathDigest: string | null }>;
    const unsalted = createHash("sha256").update("taxharness-path\0/home/alice/tax-2025/w2-secret.pdf").digest("hex");
    expect(docs[0]?.pathDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(docs[0]?.pathDigest).not.toBe(unsalted);
    expect(JSON.stringify(payload.documents)).not.toContain("/home/alice");
    expect(JSON.stringify(payload)).not.toContain("w2-secret.pdf");
  });

  it("accepts engine cents records by formType and dedupes them across submissions", async () => {
    const first = await submit({ documents: [INT_DOC] });
    const draft = first.draft as { form1099Ints: Array<{ box1InterestCents: number }> };
    expect(draft.form1099Ints).toEqual([expect.objectContaining({ box1InterestCents: 12_345 })]);
    const second = await submit({ draft: first.draft, documents: [INT_DOC] });
    expect((second.draft as { form1099Ints: unknown[] }).form1099Ints).toHaveLength(1);
  });

  it("flags unsupported form types instead of dropping them silently", async () => {
    const payload = await submit({ documents: [{ formType: "5498", record: { box1: "100.00" } }] });
    const findings = payload.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "unsupported_form")).toBe(true);
    expect(payload.appliedCount).toBe(0);
  });

  it("applying Form 1098 to a clean Schedule A reports applied, and resubmission does not double-count", async () => {
    const first = await submit({ documents: [FORM1098_DOC] });
    const firstDraft = first.draft as { scheduleA?: { mortgageInterestCents: number; realEstateTaxesCents: number } };
    expect(firstDraft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
    expect(firstDraft.scheduleA?.realEstateTaxesCents).toBe(200_000);
    expect(first.appliedCount).toBeGreaterThanOrEqual(1);
    expect((first.documents as Array<{ status: string }>)[0]?.status).toBe("applied");
    const second = await submit({ draft: first.draft, documents: [FORM1098_DOC] });
    expect(JSON.stringify(second.draft)).toBe(JSON.stringify(first.draft));
    const findings = second.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "schedule_a_already_populated")).toBe(true);
    expect((second.documents as Array<{ status: string }>)[0]?.status).toBe("needs_review");
  });

  it("does not add Form 1098 amounts on top of an already populated Schedule A", async () => {
    const payload = await submit({
      draft: { scheduleA: { mortgageInterestCents: 500_000, realEstateTaxesCents: 100_000 } },
      documents: [FORM1098_DOC],
    });
    const draft = payload.draft as { scheduleA?: { mortgageInterestCents: number; realEstateTaxesCents: number } };
    expect(draft.scheduleA?.mortgageInterestCents).toBe(500_000);
    expect(draft.scheduleA?.realEstateTaxesCents).toBe(100_000);
    const findings = payload.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "schedule_a_already_populated")).toBe(true);
  });

  it("counts an education-only submission as applied with no empty_read finding", async () => {
    const payload = await submit({ documents: [FORM1098T_DOC] });
    expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
    expect(payload.needs_review).toEqual([]);
    expect((payload.documents as Array<{ status: string }>)[0]?.status).toBe("applied");
    const draft = payload.draft as { form8863?: { students: Array<{ qualifiedExpensesCents: number }> } };
    expect(draft.form8863?.students[0]?.qualifiedExpensesCents).toBe(400_000);
  });

  it("counts a health-only submission as applied with no empty_read finding", async () => {
    const payload = await submit({ documents: [FORM1095A_DOC] });
    expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
    expect(payload.needs_review).toEqual([]);
    expect((payload.documents as Array<{ status: string }>)[0]?.status).toBe("applied");
    const draft = payload.draft as { form8962?: { annual: { enrollmentPremiumsCents: number } } };
    expect(draft.form8962?.annual.enrollmentPremiumsCents).toBe(120_000);
  });

  it("merges additional Form 1098-T students into an existing Form 8863 and skips duplicate students", async () => {
    const first = await submit({ documents: [FORM1098T_DOC] });
    const second = await submit({
      draft: first.draft,
      documents: [{ form1098Ts: [{ payerOrEmployerName: "Uni2", box1PaymentsReceived: "9,000.00" }] }],
    });
    const mergedDraft = TaxReturnInputSchema.parse(second.draft);
    expect(mergedDraft.form8863?.students).toHaveLength(2);
    expect(mergedDraft.form8863?.students.map((s) => s.qualifiedExpensesCents)).toEqual([400_000, 900_000]);
    expect(second.needs_review).toEqual([]);
    expect(second.documents).toMatchObject([{ status: "applied" }]);
    expect(second.appliedCount).toBe(1);
    const duplicate = await submit({ draft: first.draft, documents: [FORM1098T_DOC] });
    expect(JSON.stringify(duplicate.draft)).toBe(JSON.stringify(first.draft));
    expect(duplicate.appliedCount).toBe(0);
  });

  it("does not overwrite an existing Form 8962 on a later Form 1095-A submission", async () => {
    const first = await submit({ documents: [FORM1095A_DOC] });
    const second = await submit({
      draft: first.draft,
      documents: [{ form1095As: [{ annualEnrollmentPremium: "9,999.00", annualSlcsp: "2,000.00", annualAptc: "500.00" }] }],
    });
    expect(JSON.stringify(second.draft)).toBe(JSON.stringify(first.draft));
    const findings = second.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "education_health_already_populated")).toBe(true);
    expect(second.appliedCount).toBe(0);
  });

  it("flags Form 3922 as unsupported instead of counting it as applied", async () => {
    const payload = await submit({
      documents: [
        {
          form3922s: [
            {
              payerOrEmployerName: "Corp",
              fmvAtGrant: "10.00",
              fmvAtPurchase: "12.00",
              purchasePricePerShare: "10.00",
              sharesTransferred: "10",
            },
          ],
        },
      ],
    });
    const findings = payload.needs_review as Array<{ code: string }>;
    expect(findings.some((f) => f.code === "unsupported_form")).toBe(true);
    expect(payload.appliedCount).toBe(0);
    expect((payload.documents as Array<{ status: string }>)[0]?.status).toBe("needs_review");
  });

  it("does not warn about cross-format duplicates for a deduplicated resubmission", async () => {
    const intDoc = { form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "123.45", box4FedWithheld: "0.00" }] };
    const first = await submit({ documents: [intDoc] });
    const second = await submit({ draft: first.draft, documents: [intDoc] });
    const warnings = second.warnings as Array<{ code: string }>;
    expect(warnings.some((w) => w.code === "cross_format_duplicate")).toBe(false);
    expect((second.documents as Array<{ status: string }>)[0]?.status).toBe("duplicate");
  });

  it("rejects missing documents and invalid drafts", async () => {
    const missing = await dispatchLocalSubmitExtraction({});
    expect(missing.isError).toBe(true);
    const badDraft = await dispatchLocalSubmitExtraction({ draft: { taxYear: 1999 }, documents: [] });
    expect(badDraft.isError).toBe(true);
  });

  it("produces a draft that passes TaxReturnInputSchema and calculateReturn", async () => {
    const payload = await submit({ documents: [W2_DOC, INT_DOC] });
    const input = TaxReturnInputSchema.parse(payload.draft);
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.agiCents).toBe(6_000_000 + 12_345);
  });

  it("maps printed dollars and cents to integer cents for generated amounts", async () => {
    for (const [dollars, cents] of [
      [0, 1],
      [7, 5],
      [1234, 56],
      [99999, 99],
    ] as const) {
      const printed = `${dollars}.${String(cents).padStart(2, "0")}`;
      const payload = await submit({
        documents: [
          {
            form1099Ints: [
              {
                payerOrEmployerName: "Bank",
                box1Interest: printed,
                box4FedWithheld: "0.00",
                box8TaxExemptInterest: "0.00",
                box3UsTreasuryInterest: "0.00",
              },
            ],
          },
        ],
      });
      const draft = payload.draft as { form1099Ints: Array<{ box1InterestCents: number }> };
      expect(draft.form1099Ints[0]?.box1InterestCents).toBe(dollars * 100 + cents);
    }
  });

  it("imports monthly-only Form 1095-A rows into Form 8962 and extracts prior-year Form 1040 summaries", async () => {
    const monthly = await submit({
      documents: [
        {
          form1095As: [
            {
              months: [
                { month: 1, enrollmentPremium: "500.00", slcsp: "600.00", aptc: "200.00" },
                { month: 2, enrollmentPremium: "500.00", slcsp: "600.00", aptc: "200.00" },
              ],
            },
          ],
        },
      ],
    });
    const monthlyDraft = monthly.draft as { form8962?: { months?: Array<{ enrollmentPremiumsCents: number }> } };
    expect(monthlyDraft.form8962?.months).toHaveLength(12);
    expect(monthlyDraft.form8962?.months?.[0]?.enrollmentPremiumsCents).toBe(50_000);
    expect(monthlyDraft.form8962?.months?.[1]?.enrollmentPremiumsCents).toBe(50_000);
    expect(monthlyDraft.form8962?.months?.[2]?.enrollmentPremiumsCents).toBe(0);
    expect(monthly.appliedCount).toBeGreaterThan(0);

    const prior = await submit({
      taxYear: 2025,
      documents: [
        {
          taxYear: 2024,
          priorYearForm1040: { adjustedGrossIncome: "100000.00", totalTax: "15000.00", shortTermLossCarryforward: "3000.00" },
        },
      ],
    });
    const priorDraft = prior.draft as {
      form2210?: { priorYearTaxCents?: number; priorYearAgiCents?: number };
      priorShortTermLossCarryforwardCents?: number;
    };
    expect(priorDraft.form2210?.priorYearTaxCents).toBe(1_500_000);
    expect(priorDraft.form2210?.priorYearAgiCents).toBe(10_000_000);
    expect(priorDraft.priorShortTermLossCarryforwardCents).toBe(300_000);
  });

  it("converts nested W-2 cents, engine aliases, and strips evidence under strict validation", async () => {
    const payload = await submit({
      documents: [
        {
          w2s: [
            {
              payerOrEmployerName: "Acme Payroll",
              box1WagesCents: 6_000_000,
              box2FedWithheldCents: 500_000,
              box3SsWagesCents: 6_000_000,
              socialSecurityTaxWithheldCents: 372_000,
              box5MedicareWagesCents: 6_000_000,
              box6MedicareWithheldCents: 87_000,
              box10DependentCareBenefitsCents: 250_000,
              box12: [{ code: "dd", amountCents: 120_050 }],
              box14Items: [{ code: "414H", amountCents: 45_000 }],
              states: [{ box15State: "ny", box16StateWagesCents: 6_000_000, box17StateWithheldCents: 310_000 }],
              locals: [{ box18LocalWagesCents: 6_000_000, box19LocalWithheldCents: 185_000, box20LocalityName: "NYC" }],
              evidence: { page: 1 },
            },
          ],
        },
      ],
    });
    expect(payload.needs_review).toEqual([]);
    expect(payload.appliedCount).toBe(1);
    expect((payload.documents as Array<{ status: string }>)[0]?.status).toBe("applied");
    const draft = payload.draft as { w2s: Array<Record<string, unknown>> };
    expect(draft.w2s).toEqual([
      expect.objectContaining({
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 500_000,
        socialSecurityTaxWithheldCents: 372_000,
        box10DependentCareBenefitsCents: 250_000,
        state: "NY",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 310_000,
        box19NycWithheldCents: 185_000,
        box14NyPretaxCents: 45_000,
        box14Items: [{ code: "414H", amountCents: 45_000 }],
        box12: [{ code: "DD", amountCents: 120_050 }],
      }),
    ]);
  });

  it("maps 1099-B engine cent aliases and preserves explicit native keys when both are supplied", async () => {
    const baseLot = {
      payerOrEmployerName: "Broker",
      description: "AAA 10 sh",
      dateAcquired: "2024-01-10",
      dateSold: "2025-02-01",
      term: "long",
      covered: true,
      source: "1099-b",
    };
    const aliased = await submit({
      documents: [
        {
          capitalLots: [
            { ...baseLot, proceedsCents: 100_000, costBasisCents: 40_000, washSaleDisallowedCents: 5_000, gainLossCents: 65_000 },
          ],
        },
      ],
    });
    expect(aliased.needs_review).toEqual([]);
    expect((aliased.draft as { capitalLots: Array<Record<string, unknown>> }).capitalLots[0]).toEqual(
      expect.objectContaining({ proceedsCents: 100_000, costBasisCents: 40_000, washSaleDisallowedCents: 5_000 }),
    );
    const explicit = await submit({
      documents: [
        {
          capitalLots: [
            {
              ...baseLot,
              proceeds: "1000.00",
              costBasisCents: 999_999,
              basis: "400.00",
              washSale: "50.00",
              washSaleDisallowedCents: 888_888,
              gainLoss: "650.00",
            },
          ],
        },
      ],
    });
    expect(explicit.needs_review).toEqual([]);
    expect((explicit.draft as { capitalLots: Array<Record<string, unknown>> }).capitalLots[0]).toEqual(
      expect.objectContaining({ proceedsCents: 100_000, costBasisCents: 40_000, washSaleDisallowedCents: 5_000 }),
    );
  });

  it("converts nested 1099 states and cent-shaped 1095-A months rows", async () => {
    const intPayload = await submit({
      documents: [
        {
          form1099Ints: [
            {
              payerOrEmployerName: "Bank",
              box1InterestCents: 50_000,
              states: [{ state: "CA", stateIncomeCents: 50_000, stateTaxWithheldCents: 2_500 }],
            },
          ],
        },
      ],
    });
    expect(intPayload.needs_review).toEqual([]);
    expect((intPayload.draft as { form1099Ints: Array<Record<string, unknown>> }).form1099Ints[0]).toEqual(
      expect.objectContaining({ box1InterestCents: 50_000, state: "CA", box17StateWithholdingCents: 2_500 }),
    );
    const healthPayload = await submit({
      documents: [{ form1095As: [{ months: [{ month: 1, enrollmentPremiumCents: 50_000, slcspCents: 60_000, aptcCents: 20_000 }] }] }],
    });
    expect(healthPayload.needs_review).toEqual([]);
    expect(healthPayload.appliedCount).toBeGreaterThan(0);
    const healthDraft = healthPayload.draft as {
      form8962?: { months?: Array<{ enrollmentPremiumsCents: number; slcspCents: number; aptcCents: number }> };
    };
    expect(healthDraft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 20_000 });
  });

  it("quarantines negative nested cents with money_unexpected_negative", async () => {
    const w2Neg = await submit({
      documents: [
        {
          w2s: [
            {
              payerOrEmployerName: "Acme",
              box1WagesCents: 6_000_000,
              states: [{ box15State: "NY", box16StateWagesCents: 6_000_000, box17StateWithheldCents: -500 }],
            },
          ],
        },
      ],
    });
    expect(w2Neg.needs_review).toContainEqual(
      expect.objectContaining({ code: "money_unexpected_negative", path: "w2s[0].states[0].box17StateWithheld" }),
    );
    expect((w2Neg.draft as { w2s: unknown[] }).w2s).toHaveLength(0);
    const monthNeg = await submit({
      documents: [{ form1095As: [{ months: [{ month: 1, enrollmentPremiumCents: -100, slcspCents: 60_000, aptcCents: 20_000 }] }] }],
    });
    expect(monthNeg.needs_review).toContainEqual(
      expect.objectContaining({ code: "money_unexpected_negative", path: "form1095As[0].months[0].enrollmentPremium" }),
    );
    expect((monthNeg.draft as { form8962?: unknown }).form8962).toBeUndefined();
  });

  it("rejects unknown top-level/nested cent keys and non-integer cents with schema_validation", async () => {
    for (const doc of [
      { w2s: [{ payerOrEmployerName: "Acme", box1WagesCents: 100_000, mysteryBonusCents: 500 }] },
      { w2s: [{ payerOrEmployerName: "Acme", box1WagesCents: 100_000, states: [{ box15State: "NY", unknownStateCents: 500 }] }] },
      { w2s: [{ payerOrEmployerName: "Acme", box1WagesCents: 123.45 }] },
    ]) {
      const payload = await submit({ documents: [doc] });
      expect(payload.needs_review).toContainEqual(expect.objectContaining({ code: "schema_validation", path: "w2s[0]" }));
      expect((payload.draft as { w2s: unknown[] }).w2s).toHaveLength(0);
      expect((payload.documents as Array<{ status: string }>)[0]?.status).toBe("needs_review");
    }
  });

  it("ignores prototype keys injected into a native row", async () => {
    const row = JSON.parse('{"payerOrEmployerName":"Acme","box1WagesCents":100000,"__proto__":{"box2FedWithheld":"9.00"}}');
    const payload = await submit({ documents: [{ w2s: [row] }] });
    const w2 = (payload.draft as { w2s: Array<{ box2FedWithheldCents: number }> }).w2s[0];
    expect(w2?.box2FedWithheldCents).toBe(0);
  });
});

function runStdio(lines: readonly string[]): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", () => {
      resolvePromise(
        stdout
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      );
    });
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}

describe("taxharness_submit_extraction stdio MCP round-trip", () => {
  it("lists the tool only locally and returns a valid merged draft over stdio", async () => {
    const directList = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as { result: { tools: Array<{ name: string }> } };
    expect(directList.result.tools.map((tool) => tool.name)).not.toContain("taxharness_submit_extraction");

    const responses = await runStdio([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "taxharness_submit_extraction", arguments: { documents: [W2_DOC, INT_DOC] } },
      }),
    ]);
    const tools = (responses[0]!.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((tool) => tool.name)).toContain("taxharness_submit_extraction");
    const callResult = toolPayloadOf(responses[1]!);
    expect(callResult.isError).toBeUndefined();
    const payload = callResult.structuredContent as Record<string, unknown>;
    const input = TaxReturnInputSchema.parse(payload.draft);
    expect(input.w2s).toHaveLength(1);
    expect(input.form1099Ints).toHaveLength(1);
    expect(JSON.stringify(payload)).not.toContain("/home/alice");
    const calculated = calculateReturn(input);
    expect(calculated.invariants).toEqual([]);
  });
});

function toolPayloadOf(response: Record<string, unknown>): McpToolCallResult {
  return response.result as McpToolCallResult;
}
