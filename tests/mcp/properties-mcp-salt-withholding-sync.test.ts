import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { Form1099IntSchema, type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/index.js";

const NOW = () => "2026-03-20T12:00:00.000Z";

interface SubmitPayload {
  draft: TaxReturnInput;
  appliedCount: number;
  deduplicatedCount: number;
  needs_review: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
  documents: Array<{ status: string }>;
}

function parseSubmit(result: McpToolCallResult): SubmitPayload {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as SubmitPayload;
}

function makeTempRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "taxharness-salt-sync-mcp-")));
}

describe("MCP Schedule A SALT withholding sync", () => {
  it("syncs auto-seeded Schedule A SALT, federal tax, and state tax when submitting Form 1098 with a corrected W-2 that lowers state withholding", async () => {
    const root = makeTempRoot();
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
            includeInput: true,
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

      const oracle = calculateReturnWithState(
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
      const actual = calculateReturnWithState(submitted.draft);
      expect(actual.invariants).toEqual([]);
      expect(actual.federal.totalTaxCents).toBe(oracle.federal.totalTaxCents);
      expect(actual.federal.deductionCents).toBe(oracle.federal.deductionCents);
      expect(actual.state?.totalTaxCents).toBe(oracle.state?.totalTaxCents);
      expect(actual.state?.withholdingCents).toBe(oracle.state?.withholdingCents);
      expect(actual.state?.refundCents).toBe(oracle.state?.refundCents);
      expect(actual.state?.amountOwedCents).toBe(oracle.state?.amountOwedCents);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("syncs auto-seeded Schedule A SALT downward on corrected 1099-R and upward on corrected W-2 across sequential MCP submissions", async () => {
    const root = makeTempRoot();
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "salt-seq-ws",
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
                box17StateWithheldCents: 600_000,
                accountLast4: "4321",
              },
            ],
            form1099Rs: [
              {
                id: "r-orig",
                owner: "primary",
                payer: "Summit Retirement",
                box1GrossDistributionCents: 4_000_000,
                box2aTaxableAmountCents: 4_000_000,
                box4FedWithheldCents: 400_000,
                box7DistributionCode: "7",
                state: "NC",
                stateWithheldCents: 300_000,
                accountLast4: "7788",
              },
            ],
            scheduleA: { stateAndLocalTaxesCents: 900_000, mortgageInterestCents: 2_200_000 },
          },
        },
        { root, now: NOW },
      );
      expect(opened.isError).toBeUndefined();

      const afterLower1099R = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "salt-seq-ws",
            includeInput: true,
            documents: [
              {
                sourcePath: "/docs/1099r-corrected.pdf",
                form1099Rs: [
                  {
                    payerOrEmployerName: "Summit Retirement",
                    accountLast4: "7788",
                    corrected: true,
                    box1GrossDistribution: "40,000.00",
                    box2aTaxableAmount: "40,000.00",
                    box4FedWithheld: "4,000.00",
                    box7DistributionCode: "7",
                    states: [{ state: "NC", stateIncome: "40,000.00", stateTaxWithheld: "1,000.00" }],
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(afterLower1099R.draft.form1099Rs).toHaveLength(1);
      expect(afterLower1099R.draft.scheduleA?.stateAndLocalTaxesCents).toBe(700_000);
      const calcAfterLower = calculateReturnWithState(afterLower1099R.draft);
      expect(calcAfterLower.invariants).toEqual([]);

      const afterHigherW2 = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "salt-seq-ws",
            includeInput: true,
            documents: [
              {
                sourcePath: "/docs/w2-corrected-up.pdf",
                w2s: [
                  {
                    payerOrEmployerName: "Acme Corp",
                    accountLast4: "4321",
                    corrected: true,
                    box1Wages: "150,000.00",
                    box2FedWithheld: "25,000.00",
                    states: [{ box15State: "NC", box16StateWages: "150,000.00", box17StateWithheld: "8,500.00" }],
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(afterHigherW2.draft.w2s).toHaveLength(1);
      expect(afterHigherW2.draft.scheduleA?.stateAndLocalTaxesCents).toBe(950_000);
      const calcAfterHigher = calculateReturnWithState(afterHigherW2.draft);
      expect(calcAfterHigher.invariants).toEqual([]);
      expect(calcAfterHigher.federal.deductionCents).toBeGreaterThan(calcAfterLower.federal.deductionCents);
      expect(calcAfterHigher.federal.totalTaxCents).toBeLessThan(calcAfterLower.federal.totalTaxCents);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves manual workspace-patched SALT override when unrelated docs or corrected W-2 arrive", async () => {
    const root = makeTempRoot();
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "salt-manual-ws",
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
                box17StateWithheldCents: 700_000,
                accountLast4: "4321",
              },
            ],
            scheduleA: { stateAndLocalTaxesCents: 700_000, mortgageInterestCents: 2_000_000 },
          },
        },
        { root, now: NOW },
      );
      expect(opened.isError).toBeUndefined();

      const patched = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "salt-manual-ws", operations: [{ op: "merge", field: "scheduleA", value: { stateAndLocalTaxesCents: 1_150_000 } }] },
        { root, now: NOW },
      );
      expect(patched.isError).toBeUndefined();

      const afterUnrelatedInt = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "salt-manual-ws",
            includeInput: true,
            documents: [
              { sourcePath: "/docs/1099int.pdf", form1099Ints: [{ payerOrEmployerName: "Harbor Bank", box1Interest: "1,200.00" }] },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(afterUnrelatedInt.draft.scheduleA?.stateAndLocalTaxesCents).toBe(1_150_000);

      const afterCorrectedW2 = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "salt-manual-ws",
            includeInput: true,
            documents: [
              {
                sourcePath: "/docs/w2-corr.pdf",
                w2s: [
                  {
                    payerOrEmployerName: "Acme Corp",
                    accountLast4: "4321",
                    corrected: true,
                    box1Wages: "150,000.00",
                    box2FedWithheld: "25,000.00",
                    states: [{ box15State: "NC", box16StateWages: "150,000.00", box17StateWithheld: "5,000.00" }],
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(afterCorrectedW2.draft.w2s).toHaveLength(1);
      expect(afterCorrectedW2.draft.scheduleA?.stateAndLocalTaxesCents).toBe(1_150_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("still refreshes auto-seeded SALT when stateless submit blocks an unattributed Form 1098 alongside a corrected W-2", async () => {
    const baseDraft = TaxReturnInputSchema.parse({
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
      scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 1_800_000 },
    });

    const submitted = parseSubmit(
      await dispatchLocalSubmitExtraction({
        draft: baseDraft,
        documents: [
          {
            w2s: [
              {
                payerOrEmployerName: "Acme Corp",
                accountLast4: "4321",
                corrected: true,
                box1Wages: "150,000.00",
                box2FedWithheld: "25,000.00",
                states: [{ box15State: "NC", box16StateWages: "150,000.00", box17StateWithheld: "5,500.00" }],
              },
            ],
          },
          { form1098s: [{ payerOrEmployerName: "Second Mortgage", box1MortgageInterest: "4,000.00", propertyTax: "1,000.00" }] },
        ],
      }),
    );

    expect(submitted.draft.w2s).toHaveLength(1);
    expect(submitted.draft.scheduleA?.stateAndLocalTaxesCents).toBe(550_000);
    expect(submitted.draft.scheduleA?.mortgageInterestCents).toBe(1_800_000);
    expect(submitted.needs_review.some((f) => f.code === "schedule_a_already_populated")).toBe(true);
    expect(submitted.documents.map((d) => d.status)).toEqual(["applied", "needs_review"]);
  });

  it("syncs auto-seeded SALT in mergeStructuredIngest on corrected 1099-INT while preserving manual SALT overrides", () => {
    const autoBase = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      form1099Ints: [
        {
          id: "int-orig",
          owner: "primary",
          payer: "Harbor Bank",
          box1InterestCents: 400_000,
          box17StateWithholdingCents: 100_000,
          state: "NC",
          accountLast4: "1122",
        },
      ],
      scheduleA: { stateAndLocalTaxesCents: 100_000, mortgageInterestCents: 1_900_000 },
    });
    const makeSink = () => {
      const sink = createStructuredIngestSink({
        taxYear: 2025,
        importWarnings: [],
        sources: new WeakMap(),
        pdfSources: new WeakMap(),
        lifecycles: new WeakMap(),
        accountIds: new WeakMap(),
      });
      sink.structured1099Ints.push(
        Form1099IntSchema.parse({
          id: "int-corr",
          owner: "primary",
          payer: "Harbor Bank",
          box1InterestCents: 400_000,
          box17StateWithholdingCents: 35_000,
          state: "NC",
          corrected: true,
          accountLast4: "1122",
        }),
      );
      return sink;
    };

    const autoMerged = mergeStructuredIngest(autoBase, makeSink(), [], { taxYear: 2025, filingStatus: "single", state: "NC" });
    const parsedAuto = TaxReturnInputSchema.parse(autoMerged.merged);
    expect(parsedAuto.form1099Ints).toHaveLength(1);
    expect(parsedAuto.scheduleA?.stateAndLocalTaxesCents).toBe(35_000);
    expect(parsedAuto.scheduleA?.mortgageInterestCents).toBe(1_900_000);

    const manualBase = { ...autoBase, scheduleA: { ...autoBase.scheduleA, stateAndLocalTaxesCents: 250_000 } };
    const manualMerged = mergeStructuredIngest(manualBase, makeSink(), [], { taxYear: 2025, filingStatus: "single", state: "NC" });
    const parsedManual = TaxReturnInputSchema.parse(manualMerged.merged);
    expect(parsedManual.scheduleA?.stateAndLocalTaxesCents).toBe(250_000);
  });
});
