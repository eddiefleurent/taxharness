import { expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, filingReadiness } from "../../src/tax/index.js";

const base = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" };
function read(result: McpToolCallResult) {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}
it.each([
  [10000000, 1000000],
  [20000000, 1100000],
])("shows Form 2210 for prior AGI %i", (priorYearAgiCents, requiredAnnualPaymentCents) => {
  const input = {
    ...base,
    scheduleCNetProfitCents: 12000000,
    form2210: { priorYearTaxCents: 1000000, priorYearAgiCents, penaltyTiming: { asOfDate: "2026-04-15", estimatedPayments: [] } },
  };
  const expected = {
    requiredAnnualPaymentCents,
    priorYearSafeHarborCents: requiredAnnualPaymentCents,
    totalPaymentsCents: 0,
    penaltyCents: expect.any(Number),
    installments: expect.arrayContaining([expect.objectContaining({ underpaymentCents: requiredAnnualPaymentCents / 4 })]),
  };
  const explained = read(dispatchReasoningTool("taxharness_explain_line", { input, line: "38" }));
  expect(explained.form2210).toMatchObject(expected);
  expect(read(dispatchToolCall("taxharness_calculate", { input })).federal.form2210).toMatchObject(expected);
  for (const args of [{}, { lines: ["38"] }, { detail: "full" }]) {
    expect(read(dispatchToolCall("taxharness_receipts", { input, ...args })).receipts).toContainEqual(
      expect.objectContaining({ id: "f2210.penalty", form2210: expect.objectContaining(expected) }),
    );
  }
});
it.each([10000, 20000])("includes compact income and adjustments for %i cents", (amount) => {
  const input = {
    ...base,
    scheduleCNetProfitCents: 10000000,
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: amount }],
    seRetirement: { planType: "solo_401k", employeeDeferralCents: amount },
    seHealthInsurance: { premiumsPaidCents: amount },
    hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: amount },
  };
  const { receipts } = read(dispatchToolCall("taxharness_receipts", { input }));
  expect(read(dispatchToolCall("taxharness_receipts", { input, lines: ["schedule_c.net_profit"] })).receipts).toMatchObject([
    { id: "schedule_c.31", amountCents: 10000000 },
  ]);
  for (const [id, amountCents] of Object.entries({
    "f1040.2b": amount,
    "schedule_c.31": 10000000,
    "schedule_1.13": amount,
    "schedule_1.15": 706500,
    "schedule_1.16": amount,
    "schedule_1.17": amount,
  }))
    expect(receipts).toContainEqual(expect.objectContaining({ id, amountCents }));
});
it("lists typed amendment fields within the wire budget", () => {
  const tools = compactToolDefinitions(resolveStdioTools(false));
  expect(Buffer.byteLength(JSON.stringify({ tools, ttlMs: 3600000 }))).toBeLessThanOrEqual(30000);
  expect(tools.find((t) => t.name === "taxharness_amend_return")?.inputSchema.properties).toMatchObject({
    filer: { properties: { firstName: { type: "string" } } },
    amendment: {
      properties: {
        original: { properties: { taxYear: { type: "integer" } } },
        statePayments: { additionalProperties: { properties: { paidCents: { type: "integer" }, overpaymentCents: { type: "integer" } } } },
      },
    },
  });
});
it("keeps advisory-only amendments as manual drafts", async () => {
  const input = AuditInputSchema.parse({
    ...base,
    state: "PA",
    federalDependentCredits: { dependents: [] },
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 50000 }],
  });
  const result = calculateReturn(input);
  expect(result.warnings.some((w) => w.code === "PA_LOCAL_EIT_NOT_INCLUDED")).toBe(true);
  expect(filingReadiness(input, result).status).toBe("ready");
  const { report } = read(
    await amendReturn({
      input,
      amendment: {
        original: input,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "income",
        confirmed: true,
        statePayments: { PA: { paidCents: 0, overpaymentCents: 0 } },
      },
    }),
  );
  expect(report.draft).toBe(true);
  expect(report.warnings.join(" ")).not.toMatch(/unresolved warnings/i);
});
it.each(["full_year", "part_year", "nonresident"])("names the NY form for %s", (residency) => {
  const input = AuditInputSchema.parse({
    ...base,
    state: residency === "nonresident" ? "TX" : "NY",
    scheduleCNetProfitCents: 10000000,
    ...(residency === "full_year"
      ? {}
      : {
          partYearStates: [
            { state: "TX", residency: residency === "nonresident" ? "full_year" : "part_year", stateSourceIncomeCents: 5000000 },
            { state: "NY", residency, stateSourceIncomeCents: 5000000 },
          ],
        }),
  });
  expect(calculateReturn(input).warnings.find((w) => w.code === "NY_LOCAL_INCOME_TAX_NOT_INCLUDED")?.message).toContain(
    residency === "full_year" ? "Form IT-201" : "Form IT-203",
  );
});
