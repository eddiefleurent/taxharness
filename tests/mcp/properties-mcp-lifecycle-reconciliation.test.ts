import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInput } from "../../src/tax/core/schemas.js";

const NOW = () => "2026-03-20T12:00:00.000Z";

interface SubmitPayload {
  draft: TaxReturnInput;
  warnings: Array<{ code: string; message: string }>;
}

function parseSubmit(result: McpToolCallResult): SubmitPayload {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as SubmitPayload;
}

describe("MCP sequential workspace lifecycle reconciliation", () => {
  it("persists form1098s, deduplicates renamed copies, supersedes corrected 1098s and K-1s without doubling", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-lifecycle-mcp-")));
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "lifecycle-ws",
          input: {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "NC",
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: 0,
              charitableCashCents: 250_000,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
            },
          },
        },
        { root, now: NOW },
      );
      expect(opened.isError).toBeUndefined();

      const submit = (documents: unknown[]) =>
        dispatchLocalSubmitExtraction({ workspace: "lifecycle-ws", documents }, { root, now: NOW }).then(parseSubmit);

      const first1098 = await submit([
        {
          sourcePath: "/docs/1098-original.pdf",
          form1098s: [
            {
              payerOrEmployerName: "First Mortgage",
              accountLast4: "4321",
              box1MortgageInterest: "10,000.00",
              box2OutstandingPrincipal: "400,000.00",
              propertyTax: "2,000.00",
            },
          ],
        },
      ]);
      expect(first1098.draft.form1098s).toHaveLength(1);
      expect(first1098.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
      expect(first1098.draft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
      expect(first1098.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);
      expect(first1098.draft.scheduleA?.charitableCashCents).toBe(250_000);

      const renamedDup = await submit([
        {
          sourcePath: "/docs/1098-renamed-copy.pdf",
          form1098s: [
            {
              payerOrEmployerName: "First Mortgage",
              accountLast4: "4321",
              box1MortgageInterest: "10,000.00",
              box2OutstandingPrincipal: "400,000.00",
              propertyTax: "2,000.00",
            },
          ],
        },
      ]);
      expect(renamedDup.draft.form1098s).toHaveLength(1);
      expect(renamedDup.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
      expect(renamedDup.draft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
      expect(renamedDup.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);

      const corrected1098 = await submit([
        {
          sourcePath: "/docs/1098-corrected.pdf",
          form1098s: [
            {
              payerOrEmployerName: "First Mortgage",
              accountLast4: "4321",
              corrected: true,
              box1MortgageInterest: "12,000.00",
              box2OutstandingPrincipal: "400,000.00",
              propertyTax: "2,400.00",
            },
          ],
        },
      ]);
      expect(corrected1098.draft.form1098s).toHaveLength(1);
      expect(corrected1098.draft.form1098s?.[0]?.corrected).toBe(true);
      expect(corrected1098.draft.scheduleA?.mortgageInterestCents).toBe(1_200_000);
      expect(corrected1098.draft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
      expect(corrected1098.draft.scheduleA?.realEstateTaxesCents).toBe(240_000);
      expect(corrected1098.draft.scheduleA?.charitableCashCents).toBe(250_000);
      expect(corrected1098.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);

      const firstK1 = await submit([
        {
          sourcePath: "/docs/k1-original.pdf",
          scheduleK1s: [{ k1Form: "1065", payerOrEmployerName: "Oak Partners LP", ein: "12-3456789", k1OrdinaryBusiness: "45,000.00" }],
        },
      ]);
      expect(firstK1.draft.scheduleK1s).toHaveLength(1);
      expect(firstK1.draft.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(4_500_000);

      const correctedK1 = await submit([
        {
          sourcePath: "/docs/k1-corrected.pdf",
          scheduleK1s: [
            {
              k1Form: "1065",
              payerOrEmployerName: "Oak Partners LP",
              ein: "12-3456789",
              corrected: true,
              k1FinalK1: true,
              k1OrdinaryBusiness: "50,000.00",
            },
          ],
        },
      ]);
      expect(correctedK1.draft.scheduleK1s).toHaveLength(1);
      expect(correctedK1.draft.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(5_000_000);
      expect(correctedK1.draft.scheduleK1s?.[0]?.corrected).toBe(true);
      expect(correctedK1.draft.scheduleK1s?.[0]?.finalK1).toBe(true);
      expect(correctedK1.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);

      const first3921 = await submit([
        {
          sourcePath: "/docs/3921-original.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "7788",
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "110.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(first3921.draft.isoExercises).toHaveLength(1);
      expect(first3921.draft.isoBargainElementCents).toBe(10_000_000);

      const corrected3921 = await submit([
        {
          sourcePath: "/docs/3921-corrected.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "7788",
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "90.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(corrected3921.draft.isoExercises).toHaveLength(1);
      expect(corrected3921.draft.isoExercises?.[0]?.corrected).toBe(true);
      expect(corrected3921.draft.isoBargainElementCents).toBe(8_000_000);
      expect(corrected3921.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);
      expect(corrected3921.warnings.some((w) => w.code === "iso_bargain_element_conflict")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
