import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { collectCallerLabels, createDiagnosticSanitizer } from "../../src/mcp/core/sanitize.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { US_STATE_CODES } from "../../src/tax/core/schemas-forms.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { CalculationReceiptBundle } from "../../src/tax/receipts.js";
import { runProperty } from "../helpers/property-harness.js";

function parseResult<T>(result: McpToolCallResult): T {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return JSON.parse(text) as T;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function makeBaseInput(state: TaxReturnInputDraft["state"], extra?: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Private Employer LLC",
        state,
        box1WagesCents: d(85_000),
        box2FedWithheldCents: d(12_000),
        box17StateWithheldCents: d(6_000),
      },
    ],
    ...extra,
  };
}

describe("MCP DX: U.S. Treasury redaction, same-form explain_line resolution, and state receipt citations", () => {
  it("never redacts U.S. Treasury or U.S. obligations in explain_line while still redacting real PII", () => {
    const publicLabels = [
      "U.S. Treasury",
      "US Treasury",
      "U.S. obligations",
      "U.S. government obligations",
      "TreasuryDirect",
      "Treasury",
    ] as const;

    runProperty({
      name: "MCP-us-treasury-not-redacted",
      runs: 18,
      baseSeed: 0x74_0001,
      generate: (rng) => ({
        publicPayer: rng.pick(publicLabels),
        treasuryCents: rng.int(10_000, 500_000),
        privateBank: `Confidential Bank ${rng.int(100, 999)}`,
        privateEmployer: `Secret Holdings ${rng.int(100, 999)}`,
      }),
      check: ({ publicPayer, treasuryCents, privateBank, privateEmployer }) => {
        const input = makeBaseInput("DC", {
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: privateEmployer,
              state: "DC",
              box1WagesCents: d(90_000),
              box2FedWithheldCents: d(14_000),
              box17StateWithheldCents: d(5_000),
            },
          ],
          form1099Ints: [
            { id: "int-ust", payer: publicPayer, box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents },
            { id: "int-priv", payer: privateBank, box1InterestCents: d(500), box3UsTreasuryInterestCents: 0 },
          ],
        });

        const dc1t = dispatchReasoningTool("taxharness_explain_line", { input, state: "DC", line: "1t" });
        expect(dc1t.isError).toBeUndefined();
        const payload = parseResult<{
          line: { form: string; line: string; label: string; amountCents: number; steps: Array<{ statement: string }> };
        }>(dc1t);
        expect(payload.line.label).toBe("U.S. Treasury interest subtraction");
        expect(payload.line.amountCents).toBe(treasuryCents);
        expect(payload.line.steps[0]?.statement).toBe("U.S. Treasury interest subtraction");
        expect(JSON.stringify(payload.line)).not.toContain("[redacted]");

        const fed2b = dispatchReasoningTool("taxharness_explain_line", { input, line: "2b" });
        expect(fed2b.isError).toBeUndefined();
        const fedPayload = parseResult<{ line: { given: Array<{ summary?: string }> } }>(fed2b);
        expect(fedPayload.line.given.some((fact) => fact.summary === "box 3 U.S. Treasury interest")).toBe(true);

        const labels = new Set<string>();
        collectCallerLabels(input, labels);
        const sanitize = createDiagnosticSanitizer([...labels, publicPayer, "Jane Doe - U.S. Treasury"]);
        const diagnostic = sanitize(
          `U.S. Treasury interest subtraction for ${privateEmployer}, ${privateBank}, Jane Doe - U.S. Treasury, 123-45-6789, jane@private.test`,
        );
        expect(diagnostic).toContain("U.S. Treasury interest subtraction");
        expect(diagnostic).not.toContain(privateEmployer);
        expect(diagnostic).not.toContain(privateBank);
        expect(diagnostic).not.toContain("Jane Doe");
        expect(diagnostic).not.toContain("123-45-6789");
        expect(diagnostic).not.toContain("jane@private.test");
      },
    });
  });

  it("resolves exact-case same-form collisions in explain_line across MT, HI, NM, OR, WV, and ND and disambiguates non-exact casing", () => {
    const cases: ReadonlyArray<{ state: TaxReturnInputDraft["state"]; form: string; lines: readonly string[] }> = [
      { state: "MT", form: "Form 2", lines: ["refund", "Refund", "payments", "Payments"] },
      { state: "HI", form: "Form N-11", lines: ["refund", "Refund", "payments", "Payments", "agi", "AGI"] },
      { state: "NM", form: "Form PIT-1", lines: ["refund", "Refund", "payments", "Payments", "agi", "AGI"] },
      { state: "OR", form: "Form OR-40", lines: ["refund", "Refund", "payments", "Payments"] },
      { state: "WV", form: "Form IT-140", lines: ["refund", "Refund", "payments", "Payments"] },
      { state: "ND", form: "Form ND-1", lines: ["refund", "Refund", "payments", "Payments"] },
    ];

    for (const entry of cases) {
      const input = makeBaseInput(entry.state, {
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Local Co",
            state: entry.state,
            box1WagesCents: d(60_000),
            box2FedWithheldCents: d(8_000),
            box17StateWithheldCents: d(9_000),
          },
        ],
      });

      const listed = parseResult<{ lines: Array<{ form: string; line: string; amountCents: number }> }>(
        dispatchReasoningTool("taxharness_explain_line", { input, state: entry.state }),
      );
      expect(listed.lines.length).toBeGreaterThan(0);

      for (const item of listed.lines) {
        const res = dispatchReasoningTool("taxharness_explain_line", { input, state: entry.state, form: item.form, line: item.line });
        expect(res.isError, `${entry.state} ${item.form} ${item.line}`).toBeUndefined();
        const explained = parseResult<{ line: { form: string; line: string; amountCents: number } }>(res);
        expect(explained.line.form).toBe(item.form);
        expect(explained.line.line).toBe(item.line);
        expect(explained.line.amountCents).toBe(item.amountCents);
      }

      for (const lineArg of entry.lines) {
        for (const withForm of [false, true]) {
          const res = dispatchReasoningTool("taxharness_explain_line", {
            input,
            state: entry.state,
            ...(withForm ? { form: entry.form } : {}),
            line: lineArg,
          });
          expect(res.isError, `${entry.state} form=${String(withForm)} line=${lineArg}`).toBeUndefined();
          const explained = parseResult<{ line: { form: string; line: string } }>(res);
          expect(explained.line.form).toBe(entry.form);
          const sameCaseVariants = listed.lines.filter((item) => item.line.toLowerCase() === lineArg.toLowerCase());
          if (sameCaseVariants.length > 1) {
            expect(explained.line.line).toBe(lineArg);
          } else {
            expect(explained.line.line.toLowerCase()).toBe(lineArg.toLowerCase());
          }
        }
      }
    }

    const mtWithEstimated = makeBaseInput("MT", {
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Big Sky Co",
          state: "MT",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: d(8_000),
          box17StateWithheldCents: d(4_000),
        },
      ],
      stateEstimatedPaymentsCents: { MT: d(1_500) },
    });
    const totalPayments = parseResult<{ line: { form: string; line: string; amountCents: number } }>(
      dispatchReasoningTool("taxharness_explain_line", { input: mtWithEstimated, state: "MT", form: "Form 2", line: "payments" }),
    );
    const withholdingOnly = parseResult<{ line: { form: string; line: string; amountCents: number } }>(
      dispatchReasoningTool("taxharness_explain_line", { input: mtWithEstimated, state: "MT", form: "Form 2", line: "Payments" }),
    );
    expect(totalPayments.line.line).toBe("payments");
    expect(totalPayments.line.amountCents).toBe(d(5_500));
    expect(withholdingOnly.line.line).toBe("Payments");
    expect(withholdingOnly.line.amountCents).toBe(d(4_000));

    for (const withForm of [false, true]) {
      const nonExact = dispatchReasoningTool("taxharness_explain_line", {
        input: mtWithEstimated,
        state: "MT",
        ...(withForm ? { form: "Form 2" } : {}),
        line: "PAYMENTS",
      });
      expect(nonExact.isError).toBe(true);
      const nonExactPayload = parseResult<{ error: string; available: Array<{ form: string; line: string; label: string }> }>(nonExact);
      expect(nonExactPayload.error).toBe("Several lines match on that form; pass exact line casing.");
      expect(nonExactPayload.available.map((item) => item.line)).toEqual(["payments", "Payments"]);
    }

    const crossFormInput = makeBaseInput("NC", {
      form1099Divs: [{ id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: d(5_000), box1bQualifiedDividendsCents: d(5_000) }],
    });
    const ambiguous = dispatchReasoningTool("taxharness_explain_line", { input: crossFormInput, line: "15" });
    expect(ambiguous.isError).toBe(true);
    const ambiguousPayload = parseResult<{ error: string; available: Array<{ form: string; line: string }> }>(ambiguous);
    expect(ambiguousPayload.error).toContain("pass form");
    for (const { form } of ambiguousPayload.available) expect(ambiguousPayload.error).toContain(form);
    expect(new Set(ambiguousPayload.available.map((item) => item.form)).size).toBeGreaterThan(1);
  });

  it("never emits consecutive duplicate state names in taxharness_receipts citations across all jurisdictions and residencies", () => {
    const spotChecks = new Map<string, string>([
      ["OK", "Oklahoma Form 511 instructions"],
      ["KS", "Kansas K-40 instructions"],
      ["MS", "Mississippi Form 80-105 instructions"],
      ["OH", "Ohio IT 1040 instructions"],
      ["WI", "Wisconsin Form 1 instructions"],
    ]);

    let checkedCalculatedStates = 0;

    for (const code of US_STATE_CODES) {
      for (const mode of ["full_year", "part_year", "nonresident"] as const) {
        const input = makeBaseInput(code, {
          ...(code === "IN" ? { inCounty: "Marion" } : {}),
          ...(mode !== "full_year" ? { partYearStates: [{ state: code, residency: mode, apportionmentRatio: 0.5 }] } : {}),
        });
        const calc = calculateReturn(input);
        const stateResult = calc.stateReturns?.[0] ?? calc.state;
        if (mode === "full_year" && stateResult.status === "calculated") {
          checkedCalculatedStates += 1;
        }
        const toolRes = dispatchToolCall("taxharness_receipts", { input, includeAll: true });
        expect(toolRes.isError, `${code} ${mode}`).toBeUndefined();
        const bundle = parseResult<CalculationReceiptBundle>(toolRes);
        const stateReceipts = bundle.receipts.filter((receipt) => receipt.id.startsWith("state."));
        expect(stateReceipts.length, `${code} ${mode}`).toBeGreaterThan(0);

        const dupPattern = new RegExp(`\\b${escapeRegExp(stateResult.name)}\\s+${escapeRegExp(stateResult.name)}\\b`, "i");
        for (const receipt of stateReceipts) {
          expect(receipt.citation, `${code} ${mode}: ${receipt.citation}`).not.toMatch(dupPattern);
          expect(receipt.citation, `${code} ${mode}: ${receipt.citation}`).toContain(stateResult.name);
          expect(receipt.citation, `${code} ${mode}: ${receipt.citation}`).toContain("instructions;");
          if (mode === "full_year" && spotChecks.has(code)) {
            expect(receipt.citation).toContain(spotChecks.get(code)!);
          }
        }
      }
    }

    expect(checkedCalculatedStates).toBe(42);
  });
});
