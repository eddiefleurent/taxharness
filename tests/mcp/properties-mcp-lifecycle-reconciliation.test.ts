import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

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
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("syncs auto-seeded Schedule A SALT and federal tax when submitting Form 1098 with a corrected W-2 that lowers state withholding", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-salt-sync-mcp-")));
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "salt-sync-ws",
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "NC",
            w2s: [
              {
                id: "w2-orig",
                owner: "primary",
                employer: "Acme Corp",
                box1WagesCents: 15_000_000,
                box2FedWithheldCents: 2_500_000,
                state: "NC",
                box16StateWagesCents: 15_000_000,
                box17StateWithheldCents: 1_000_000,
                accountLast4: "4321",
              },
            ],
            scheduleA: {
              stateAndLocalTaxesCents: 1_000_000,
              mortgageInterestCents: 0,
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
            },
          },
        },
        { root, now: NOW },
      );
      expect(opened.isError).toBeUndefined();

      const submitted = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "salt-sync-ws",
            documents: [
              {
                sourcePath: "/docs/w2-corrected.pdf",
                w2s: [
                  {
                    payerOrEmployerName: "Acme Corp",
                    accountLast4: "4321",
                    corrected: true,
                    box1Wages: "150,000.00",
                    box2FedWithheld: "25,000.00",
                    states: [{ box15State: "NC", box16StateWages: "150,000.00", box17StateWithheld: "6,000.00" }],
                  },
                ],
              },
              {
                sourcePath: "/docs/1098-new.pdf",
                form1098s: [
                  {
                    payerOrEmployerName: "First Mortgage",
                    accountLast4: "9876",
                    box1MortgageInterest: "18,000.00",
                    box2OutstandingPrincipal: "400,000.00",
                    propertyTax: "2,000.00",
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );

      expect(submitted.draft.w2s).toHaveLength(1);
      expect(submitted.draft.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
      expect(submitted.draft.scheduleA?.mortgageInterestCents).toBe(1_800_000);
      expect(submitted.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);

      const oracle = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          w2s: [
            {
              id: "w2-oracle",
              owner: "primary",
              employer: "Acme Corp",
              box1WagesCents: 15_000_000,
              box2FedWithheldCents: 2_500_000,
              state: "NC",
              box16StateWagesCents: 15_000_000,
              box17StateWithheldCents: 600_000,
              corrected: true,
              accountLast4: "4321",
            },
          ],
          scheduleA: {
            stateAndLocalTaxesCents: 600_000,
            mortgageInterestCents: 1_800_000,
            realEstateTaxesCents: 200_000,
            mortgageAverageBalanceCents: 40_000_000,
          },
        }),
      );
      const actual = calculateReturn(submitted.draft);
      expect(actual.invariants).toEqual([]);
      expect(actual.federal.totalTaxCents).toBe(oracle.federal.totalTaxCents);
      expect(actual.federal.deductionCents).toBe(oracle.federal.deductionCents);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
