import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Form1098Record } from "../../src/ai/index.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { mergeForm1098ScheduleA } from "../../src/pipeline/ingest-records.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/index.js";

const NOW = () => "2026-03-20T12:00:00.000Z";

interface SubmitPayload {
  draft: TaxReturnInput;
  revision?: number;
  appliedCount: number;
  deduplicatedCount: number;
  needs_review: Array<{ code: string; message: string; pathDigest?: string | null }>;
  warnings: Array<{ code: string; message: string }>;
  documents: Array<{ pathDigest: string | null; status: string; recordCounts: Record<string, number> }>;
}

const parseSubmit = (result: McpToolCallResult): SubmitPayload => {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as SubmitPayload;
};

const parseTool = (result: McpToolCallResult): Record<string, unknown> => {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
};

const tempRoot = (): string => realpathSync(mkdtempSync(join(tmpdir(), "taxharness-form1098-")));
const centsToDollars = (cents: number): string => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const BASE_W2 = {
  id: "w2-1",
  employer: "Acme Corp",
  owner: "primary",
  box1WagesCents: 15_000_000,
  box2FedWithheldCents: 2_500_000,
  state: "NC",
  box16StateWagesCents: 15_000_000,
  box17StateWithheldCents: 600_000,
};

async function openReturnWorkspace(root: string, workspace: string, extra: Record<string, unknown> = {}) {
  return parseTool(
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace, input: { taxYear: 2025, filingStatus: "single", state: "NC", w2s: [BASE_W2], ...extra } },
      { root, now: NOW },
    ),
  );
}

const patchWs = (root: string, workspace: string, operations: unknown[]) =>
  dispatchWorkspaceTool("taxharness_workspace_patch", { workspace, operations }, { root, now: NOW }).then(parseTool);

const statusInput = async (root: string, workspace: string) => {
  const status = parseTool(
    await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true }, { root, now: NOW }),
  );
  return TaxReturnInputSchema.parse(status.input);
};

const submitDocs = (root: string, workspace: string, documents: unknown[]) =>
  dispatchLocalSubmitExtraction({ workspace, documents }, { root, now: NOW }).then(parseSubmit);

const zeroMortgageScheduleA = (charitableCashCents: number, stateAndLocalTaxesCents: number) => ({
  charitableCashCents,
  stateAndLocalTaxesCents,
  mortgageInterestCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
});

const doc1098 = (
  sourcePath: string,
  lender: string,
  opts: {
    interest: string;
    principal?: string;
    pmi?: string;
    points?: string;
    propertyTax: string;
    accountLast4?: string;
    corrected?: boolean;
  },
) => ({
  sourcePath,
  form1098s: [
    {
      payerOrEmployerName: lender,
      box1MortgageInterest: opts.interest,
      ...(opts.principal !== undefined ? { box2OutstandingPrincipal: opts.principal } : {}),
      ...(opts.pmi !== undefined ? { box5MortgageInsurancePremiums: opts.pmi } : {}),
      ...(opts.points !== undefined ? { box6PointsPaid: opts.points } : {}),
      propertyTax: opts.propertyTax,
      ...(opts.accountLast4 !== undefined ? { accountLast4: opts.accountLast4 } : {}),
      ...(opts.corrected !== undefined ? { corrected: opts.corrected } : {}),
    },
  ],
});

describe("Form 1098 preservation on extraction submit and Schedule A reset cleanup", () => {
  it("preserves patched Bank A Form 1098 when submitting Bank B without scheduleA and lowers federal tax", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "mixed-lenders");
      await patchWs(root, "mixed-lenders", [
        {
          op: "set",
          field: "form1098s",
          value: [
            {
              id: "f1098-bank-a",
              lender: "Bank A",
              box1MortgageInterestCents: 1_200_000,
              box2OutstandingPrincipalCents: 30_000_000,
              box5MortgageInsurancePremiumsCents: 0,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: 500_000,
            },
          ],
        },
      ]);

      const taxWithBankAOnly = calculateReturnWithState(await statusInput(root, "mixed-lenders")).federal.totalTaxCents;
      const submitted = await submitDocs(root, "mixed-lenders", [
        doc1098("/docs/bank-b-1098.pdf", "Bank B", {
          interest: "8,000.00",
          principal: "200,000.00",
          pmi: "400.00",
          points: "500.00",
          propertyTax: "3,000.00",
        }),
      ]);

      expect(submitted.appliedCount).toBe(1);
      expect(submitted.needs_review).toEqual([]);
      expect(submitted.draft.form1098s?.map((r) => r.lender)).toEqual(["Bank A", "Bank B"]);
      expect(submitted.draft.scheduleA?.mortgageInterestCents).toBe(1_200_000 + 800_000 + 50_000);
      expect(submitted.draft.scheduleA?.realEstateTaxesCents).toBe(500_000 + 300_000);
      expect(submitted.draft.scheduleA?.mortgageAverageBalanceCents).toBe(30_000_000 + 20_000_000);
      expect(submitted.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(40_000);

      const evalBoth = calculateReturnWithState(submitted.draft);
      expect(evalBoth.federal.totalTaxCents).toBeLessThan(taxWithBankAOnly);
      expect(evalBoth.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves non-mortgage Schedule A fields while summing patched and submitted Form 1098s", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "charity-and-1098");
      await patchWs(root, "charity-and-1098", [
        { op: "set", field: "scheduleA", value: zeroMortgageScheduleA(350_000, 750_000) },
        {
          op: "set",
          field: "form1098s",
          value: [
            {
              id: "f1098-a",
              lender: "Bank A",
              box1MortgageInterestCents: 900_000,
              box2OutstandingPrincipalCents: 25_000_000,
              box5MortgageInsurancePremiumsCents: 20_000,
              box6PointsPaidCents: 10_000,
              box10PropertyTaxesCents: 400_000,
            },
          ],
        },
      ]);

      const submitted = await submitDocs(root, "charity-and-1098", [
        doc1098("/docs/bank-b.pdf", "Bank B", {
          interest: "6,000.00",
          principal: "150,000.00",
          pmi: "300.00",
          points: "250.00",
          propertyTax: "2,500.00",
        }),
      ]);

      expect(submitted.draft.form1098s).toHaveLength(2);
      expect(submitted.draft.scheduleA?.charitableCashCents).toBe(350_000);
      expect(submitted.draft.scheduleA?.stateAndLocalTaxesCents).toBe(750_000);
      expect(submitted.draft.scheduleA?.mortgageInterestCents).toBe(900_000 + 10_000 + 600_000 + 25_000);
      expect(submitted.draft.scheduleA?.realEstateTaxesCents).toBe(400_000 + 250_000);
      expect(submitted.draft.scheduleA?.mortgageAverageBalanceCents).toBe(25_000_000 + 15_000_000);
      expect(submitted.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(20_000 + 30_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("clears stale form1098s when resetting Schedule A to null or zeroing mortgage fields while keeping charity", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "clear-no-ghost");
      const baselineTax = calculateReturnWithState(await statusInput(root, "clear-no-ghost")).federal.totalTaxCents;
      const lenderADoc = doc1098("/docs/lender-a.pdf", "Lender A", {
        interest: "18,000.00",
        principal: "400,000.00",
        propertyTax: "4,000.00",
      });

      const submitted = await submitDocs(root, "clear-no-ghost", [lenderADoc]);
      expect(submitted.draft.form1098s).toHaveLength(1);
      expect(calculateReturnWithState(submitted.draft).federal.totalTaxCents).toBeLessThan(baselineTax);

      await patchWs(root, "clear-no-ghost", [{ op: "set", field: "scheduleA", value: zeroMortgageScheduleA(200_000, 600_000) }]);
      const zeroedInput = await statusInput(root, "clear-no-ghost");
      expect(zeroedInput.scheduleA?.charitableCashCents).toBe(200_000);
      expect(zeroedInput.form1098s).toBeUndefined();
      expect(calculateReturnWithState(zeroedInput).federal.totalTaxCents).toBe(baselineTax);

      const reapplied = await submitDocs(root, "clear-no-ghost", [lenderADoc]);
      expect(reapplied.draft.form1098s).toHaveLength(1);

      await patchWs(root, "clear-no-ghost", [{ op: "set", field: "scheduleA", value: null }]);
      const clearedInput = await statusInput(root, "clear-no-ghost");
      expect(clearedInput.scheduleA).toBeUndefined();
      expect(clearedInput.form1098s).toBeUndefined();
      expect(calculateReturnWithState(clearedInput).federal.totalTaxCents).toBe(baselineTax);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves updated form1098s when removing or replacing lenders alongside clearing scheduleA", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "replace-both");
      const first = await submitDocs(root, "replace-both", [
        doc1098("/docs/old.pdf", "Old Bank", { interest: "10,000.00", propertyTax: "2,000.00" }),
      ]);
      const oldId = first.draft.form1098s?.[0]?.id;
      expect(typeof oldId).toBe("string");
      if (!oldId) throw new Error("Expected persisted Form 1098 id");

      await patchWs(root, "replace-both", [
        { op: "set", field: "scheduleA", value: null },
        { op: "remove", collection: "form1098s", id: oldId },
        {
          op: "add",
          collection: "form1098s",
          record: {
            id: "f1098-new",
            lender: "New Bank",
            box1MortgageInterestCents: 1_400_000,
            box2OutstandingPrincipalCents: 32_000_000,
            box5MortgageInsurancePremiumsCents: 0,
            box6PointsPaidCents: 0,
            box10PropertyTaxesCents: 300_000,
          },
        },
      ]);

      const patchedInput = await statusInput(root, "replace-both");
      expect(patchedInput.scheduleA).toBeUndefined();
      expect(patchedInput.form1098s?.map((r) => r.lender)).toEqual(["New Bank"]);

      const reseeded = await submitDocs(root, "replace-both", [
        doc1098("/docs/second.pdf", "Second Bank", { interest: "5,000.00", propertyTax: "1,000.00" }),
      ]);
      expect(reseeded.draft.scheduleA?.mortgageInterestCents).toBe(1_900_000);
      expect(reseeded.draft.form1098s).toHaveLength(2);

      const { scheduleA: _drop, ...withoutScheduleA } = reseeded.draft;
      const edited = parseTool(
        editWorkspace(
          "replace-both",
          {
            baseRevision: reseeded.revision,
            input: {
              ...withoutScheduleA,
              form1098s: [
                {
                  id: "f1098-edit-new",
                  lender: "Edited Bank",
                  box1MortgageInterestCents: 700_000,
                  box6PointsPaidCents: 0,
                  box10PropertyTaxesCents: 150_000,
                },
              ],
            },
          },
          root,
          NOW,
        ),
      );
      const editedInput = TaxReturnInputSchema.parse(edited.input);
      expect(editedInput.scheduleA).toBeUndefined();
      expect(editedInput.form1098s?.map((r) => r.lender)).toEqual(["Edited Bank"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("deduplicates duplicate Form 1098s alongside SALT refresh and supersedes corrected Form 1098s without double-counting", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "dedup-correct");
      await patchWs(root, "dedup-correct", [
        { op: "set", field: "scheduleA", value: zeroMortgageScheduleA(200_000, 600_000) },
        {
          op: "set",
          field: "form1098s",
          value: [
            {
              id: "f1098-a",
              lender: "First Mortgage",
              accountLast4: "4321",
              box1MortgageInterestCents: 1_000_000,
              box2OutstandingPrincipalCents: 30_000_000,
              box5MortgageInsurancePremiumsCents: 0,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: 200_000,
            },
          ],
        },
      ]);

      const dupWithSaltRefresh = await submitDocs(root, "dedup-correct", [
        {
          sourcePath: "/docs/w2-second.pdf",
          w2s: [
            {
              payerOrEmployerName: "Beta LLC",
              box1Wages: "50,000.00",
              box2FedWithheld: "8,000.00",
              states: [{ box15State: "NC", box16StateWages: "50,000.00", box17StateWithheld: "2,000.00" }],
            },
          ],
        },
        doc1098("/docs/first-mortgage-dup.pdf", "First Mortgage", {
          accountLast4: "4321",
          interest: "10,000.00",
          principal: "300,000.00",
          propertyTax: "2,000.00",
        }),
      ]);

      expect(dupWithSaltRefresh.appliedCount).toBe(1);
      expect(dupWithSaltRefresh.deduplicatedCount).toBe(1);
      expect(dupWithSaltRefresh.documents.map((d) => d.status)).toEqual(["applied", "duplicate"]);
      expect(dupWithSaltRefresh.draft.form1098s).toHaveLength(1);
      expect(dupWithSaltRefresh.draft.scheduleA?.stateAndLocalTaxesCents).toBe(800_000);
      expect(dupWithSaltRefresh.draft.scheduleA?.mortgageInterestCents).toBe(0);

      const correctedDoc = doc1098("/docs/first-mortgage-corrected.pdf", "First Mortgage", {
        accountLast4: "4321",
        corrected: true,
        interest: "12,500.00",
        principal: "300,000.00",
        propertyTax: "2,500.00",
      });
      const corrected = await submitDocs(root, "dedup-correct", [correctedDoc]);
      expect(corrected.appliedCount).toBe(1);
      expect(corrected.draft.form1098s).toHaveLength(1);
      expect(corrected.draft.form1098s?.[0]?.corrected).toBe(true);
      expect(corrected.draft.scheduleA?.mortgageInterestCents).toBe(1_250_000);
      expect(corrected.draft.scheduleA?.realEstateTaxesCents).toBe(250_000);
      expect(corrected.draft.scheduleA?.charitableCashCents).toBe(200_000);

      const dupPlusNew = await submitDocs(root, "dedup-correct", [
        { ...correctedDoc, sourcePath: "/docs/first-mortgage-corrected-copy.pdf" },
        doc1098("/docs/second-lender.pdf", "Second Lender", { interest: "4,000.00", propertyTax: "1,000.00" }),
      ]);
      expect(dupPlusNew.appliedCount).toBe(1);
      expect(dupPlusNew.deduplicatedCount).toBe(1);
      expect(dupPlusNew.documents.map((d) => d.status)).toEqual(["duplicate", "applied"]);
      expect(dupPlusNew.draft.form1098s).toHaveLength(2);
      expect(dupPlusNew.draft.scheduleA?.mortgageInterestCents).toBe(1_650_000);
      expect(dupPlusNew.draft.scheduleA?.realEstateTaxesCents).toBe(350_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("conserves Form 1098 totals and federal tax across single-batch, patched-plus-sequential, and mergeDraftBatch paths", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          interestA: fc.integer({ min: 100_000, max: 2_000_000 }),
          pointsA: fc.integer({ min: 0, max: 200_000 }),
          principalA: fc.integer({ min: 5_000_000, max: 35_000_000 }),
          pmiA: fc.integer({ min: 0, max: 100_000 }),
          taxA: fc.integer({ min: 50_000, max: 800_000 }),
          interestB: fc.integer({ min: 100_000, max: 2_000_000 }),
          pointsB: fc.integer({ min: 0, max: 200_000 }),
          principalB: fc.integer({ min: 5_000_000, max: 35_000_000 }),
          pmiB: fc.integer({ min: 0, max: 100_000 }),
          taxB: fc.integer({ min: 50_000, max: 800_000 }),
          interestC: fc.integer({ min: 100_000, max: 1_000_000 }),
          taxC: fc.integer({ min: 50_000, max: 500_000 }),
        }),
        async (c) => {
          const root = tempRoot();
          try {
            const docA = doc1098("/docs/lender-alpha.pdf", "Lender Alpha", {
              interest: centsToDollars(c.interestA),
              principal: centsToDollars(c.principalA),
              pmi: centsToDollars(c.pmiA),
              points: centsToDollars(c.pointsA),
              propertyTax: centsToDollars(c.taxA),
            });
            const docB = doc1098("/docs/lender-beta.pdf", "Lender Beta", {
              interest: centsToDollars(c.interestB),
              principal: centsToDollars(c.principalB),
              pmi: centsToDollars(c.pmiB),
              points: centsToDollars(c.pointsB),
              propertyTax: centsToDollars(c.taxB),
            });
            const docC = doc1098("/docs/lender-gamma.pdf", "Lender Gamma", {
              interest: centsToDollars(c.interestC),
              propertyTax: centsToDollars(c.taxC),
            });

            await openReturnWorkspace(root, "prop-single");
            const singleBatch = await submitDocs(root, "prop-single", [docA, docB, docC]);

            const recordA: Form1098Record = {
              id: "f1098-a",
              lender: "Lender Alpha",
              box1MortgageInterestCents: c.interestA,
              box2OutstandingPrincipalCents: c.principalA,
              box5MortgageInsurancePremiumsCents: c.pmiA,
              box6PointsPaidCents: c.pointsA,
              box10PropertyTaxesCents: c.taxA,
            };
            await openReturnWorkspace(root, "prop-patched-seq");
            await patchWs(root, "prop-patched-seq", [{ op: "set", field: "form1098s", value: [recordA] }]);
            const afterB = await submitDocs(root, "prop-patched-seq", [docB]);
            const afterC = await submitDocs(root, "prop-patched-seq", [docC]);

            const expectedInterest = c.interestA + c.pointsA + c.interestB + c.pointsB + c.interestC;
            const expectedTax = c.taxA + c.taxB + c.taxC;
            const expectedPrincipal = c.principalA + c.principalB;
            const expectedPmi = c.pmiA + c.pmiB;

            expect(afterB.draft.form1098s).toHaveLength(2);
            expect(afterB.draft.scheduleA?.mortgageInterestCents).toBe(c.interestA + c.pointsA + c.interestB + c.pointsB);
            expect(afterC.draft.form1098s).toHaveLength(3);
            expect(afterC.draft.scheduleA?.mortgageInterestCents).toBe(expectedInterest);
            expect(afterC.draft.scheduleA?.realEstateTaxesCents).toBe(expectedTax);
            expect(afterC.draft.scheduleA?.mortgageAverageBalanceCents).toBe(expectedPrincipal);
            if (expectedPmi > 0) expect(afterC.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(expectedPmi);

            const singleEval = calculateReturnWithState(singleBatch.draft);
            const seqEval = calculateReturnWithState(afterC.draft);
            expect(seqEval.federal.totalTaxCents).toBe(singleEval.federal.totalTaxCents);
            expect(seqEval.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(false);

            const recordB: Form1098Record = {
              id: "f1098-b",
              lender: "Lender Beta",
              box1MortgageInterestCents: c.interestB,
              box2OutstandingPrincipalCents: c.principalB,
              box5MortgageInsurancePremiumsCents: c.pmiB,
              box6PointsPaidCents: c.pointsB,
              box10PropertyTaxesCents: c.taxB,
            };
            const recordC: Form1098Record = {
              id: "f1098-c",
              lender: "Lender Gamma",
              box1MortgageInterestCents: c.interestC,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: c.taxC,
            };
            const batchOutcome = mergeDraftBatch(
              {
                taxInput: {
                  taxYear: 2025,
                  filingStatus: "single",
                  state: "NC",
                  roundingMode: "cents",
                  w2s: singleBatch.draft.w2s,
                  form1098s: [recordA],
                },
                audit: [],
                fileKeys: [],
                importWarnings: [],
                totalCostUsd: 0,
              },
              {
                taxInput: {
                  taxYear: 2025,
                  filingStatus: "single",
                  state: "NC",
                  roundingMode: "cents",
                  form1098s: [recordB, recordC],
                  scheduleA: mergeForm1098ScheduleA(undefined, [recordB, recordC], 0),
                },
                fileKeys: ["beta-gamma.pdf"],
              },
            );
            const batchParsed = TaxReturnInputSchema.parse(batchOutcome.taxInput);
            expect(batchParsed.form1098s).toHaveLength(3);
            expect(batchParsed.scheduleA?.mortgageInterestCents).toBe(expectedInterest);
            expect(batchParsed.scheduleA?.realEstateTaxesCents).toBe(expectedTax);
            expect(batchParsed.scheduleA?.mortgageAverageBalanceCents).toBe(expectedPrincipal);
            const batchEval = calculateReturnWithState(batchParsed);
            expect(batchEval.federal.totalTaxCents).toBe(singleEval.federal.totalTaxCents);
            expect(batchEval.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(false);
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 10 },
    );
  });
});
