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
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/index.js";
import { createInitialReturnDocument, reduceReturnDocument } from "../../src/ui/draft/return-state.js";
import { setMortgageGrandfathered, setScheduleAMoney } from "../../src/ui/review/deduction-edits.js";
import { inputAfterEdit } from "../../src/workspace/return-edits.js";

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
  owner: "primary" as const,
  box1WagesCents: 15_000_000,
  box2FedWithheldCents: 2_500_000,
  state: "NC" as const,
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
  dispatchLocalSubmitExtraction({ workspace, includeInput: true, documents }, { root, now: NOW }).then(parseSubmit);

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

const w2Doc = (sourcePath: string, employer: string, stateWithheld: string) => ({
  sourcePath,
  w2s: [
    {
      payerOrEmployerName: employer,
      box1Wages: "50,000.00",
      box2FedWithheld: "8,000.00",
      states: [{ box15State: "NC", box16StateWages: "50,000.00", box17StateWithheld: stateWithheld }],
    },
  ],
});

describe("Form 1098 preservation on extraction submit and Schedule A reset cleanup", () => {
  it("preserves patched Bank A Form 1098 when submitting Bank B with blank or non-mortgage scheduleA and lowers federal tax", async () => {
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
      const withCharity = await submitDocs(root, "charity-and-1098", [
        doc1098("/docs/bank-b.pdf", "Bank B", {
          interest: "6,000.00",
          principal: "150,000.00",
          pmi: "300.00",
          points: "250.00",
          propertyTax: "2,500.00",
        }),
      ]);
      expect(withCharity.draft.form1098s).toHaveLength(2);
      expect(withCharity.draft.scheduleA?.charitableCashCents).toBe(350_000);
      expect(withCharity.draft.scheduleA?.stateAndLocalTaxesCents).toBe(750_000);
      expect(withCharity.draft.scheduleA?.mortgageInterestCents).toBe(900_000 + 10_000 + 600_000 + 25_000);
      expect(withCharity.draft.scheduleA?.realEstateTaxesCents).toBe(400_000 + 250_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("clears stale form1098s on explicit scheduleA reset while preserving updated form1098s on replace or edit", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "clear-and-replace");
      const baselineTax = calculateReturnWithState(await statusInput(root, "clear-and-replace")).federal.totalTaxCents;
      const first = await submitDocs(root, "clear-and-replace", [
        doc1098("/docs/lender-a.pdf", "Lender A", { interest: "18,000.00", principal: "400,000.00", propertyTax: "4,000.00" }),
      ]);
      expect(first.draft.form1098s).toHaveLength(1);
      expect(calculateReturnWithState(first.draft).federal.totalTaxCents).toBeLessThan(baselineTax);

      await patchWs(root, "clear-and-replace", [{ op: "set", field: "scheduleA", value: zeroMortgageScheduleA(200_000, 600_000) }]);
      const zeroed = await statusInput(root, "clear-and-replace");
      expect(zeroed.scheduleA?.charitableCashCents).toBe(200_000);
      expect(zeroed.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
      expect(zeroed.form1098s).toBeUndefined();
      expect(calculateReturnWithState(zeroed).federal.totalTaxCents).toBe(baselineTax);

      await submitDocs(root, "clear-and-replace", [
        doc1098("/docs/lender-a.pdf", "Lender A", { interest: "18,000.00", principal: "400,000.00", propertyTax: "4,000.00" }),
      ]);
      await patchWs(root, "clear-and-replace", [{ op: "set", field: "scheduleA", value: null }]);
      const cleared = await statusInput(root, "clear-and-replace");
      expect(cleared.scheduleA).toBeUndefined();
      expect(cleared.form1098s).toBeUndefined();
      expect(calculateReturnWithState(cleared).federal.totalTaxCents).toBe(baselineTax);

      const reapplied = await submitDocs(root, "clear-and-replace", [
        doc1098("/docs/old.pdf", "Old Bank", { interest: "10,000.00", propertyTax: "2,000.00" }),
      ]);
      const oldId = reapplied.draft.form1098s?.[0]?.id;
      expect(typeof oldId).toBe("string");
      if (!oldId) throw new Error("Expected persisted Form 1098 id");

      await patchWs(root, "clear-and-replace", [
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
      const patched = await statusInput(root, "clear-and-replace");
      expect(patched.scheduleA).toBeUndefined();
      expect(patched.form1098s?.map((r) => r.lender)).toEqual(["New Bank"]);

      const reseeded = await submitDocs(root, "clear-and-replace", [
        doc1098("/docs/second.pdf", "Second Bank", { interest: "5,000.00", propertyTax: "1,000.00" }),
      ]);
      expect(reseeded.draft.scheduleA?.mortgageInterestCents).toBe(1_900_000);
      expect(reseeded.draft.form1098s).toHaveLength(2);

      const { scheduleA: _drop, ...withoutScheduleA } = reseeded.draft;
      const edited = parseTool(
        editWorkspace(
          "clear-and-replace",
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

  it("seeds unpopulated Schedule A when uploading a Form 1098 matching a patched record, avoids W-2 over-seeding, and dedupes replays", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "seed-matching");
      await patchWs(root, "seed-matching", [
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

      const w2Only = await submitDocs(root, "seed-matching", [w2Doc("/docs/w2-only.pdf", "Beta LLC", "2,000.00")]);
      expect(w2Only.appliedCount).toBe(1);
      expect(w2Only.draft.scheduleA?.stateAndLocalTaxesCents).toBe(800_000);
      expect(w2Only.draft.scheduleA?.mortgageInterestCents).toBe(0);
      expect(w2Only.draft.form1098s).toHaveLength(1);

      const matchingDoc = doc1098("/docs/first-mortgage.pdf", "First Mortgage", {
        accountLast4: "4321",
        interest: "10,000.00",
        principal: "300,000.00",
        propertyTax: "2,000.00",
      });
      const seeded = await submitDocs(root, "seed-matching", [matchingDoc]);
      expect(seeded.appliedCount).toBe(1);
      expect(seeded.documents.map((d) => d.status)).toEqual(["applied"]);
      expect(seeded.draft.form1098s).toHaveLength(1);
      expect(seeded.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
      expect(seeded.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);
      expect(seeded.draft.scheduleA?.mortgageAverageBalanceCents).toBe(30_000_000);
      expect(seeded.draft.scheduleA?.charitableCashCents).toBe(200_000);
      expect(seeded.draft.scheduleA?.stateAndLocalTaxesCents).toBe(800_000);

      const dupWithSalt = await submitDocs(root, "seed-matching", [
        w2Doc("/docs/w2-third.pdf", "Gamma LLC", "1,500.00"),
        { ...matchingDoc, sourcePath: "/docs/first-mortgage-copy.pdf" },
      ]);
      expect(dupWithSalt.appliedCount).toBe(1);
      expect(dupWithSalt.deduplicatedCount).toBe(1);
      expect(dupWithSalt.documents.map((d) => d.status)).toEqual(["applied", "duplicate"]);
      expect(dupWithSalt.draft.form1098s).toHaveLength(1);
      expect(dupWithSalt.draft.scheduleA?.stateAndLocalTaxesCents).toBe(950_000);
      expect(dupWithSalt.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);

      const correctedDoc = doc1098("/docs/first-mortgage-corrected.pdf", "First Mortgage", {
        accountLast4: "4321",
        corrected: true,
        interest: "12,500.00",
        principal: "300,000.00",
        propertyTax: "2,500.00",
      });
      const corrected = await submitDocs(root, "seed-matching", [correctedDoc]);
      expect(corrected.appliedCount).toBe(1);
      expect(corrected.draft.form1098s).toHaveLength(1);
      expect(corrected.draft.form1098s?.[0]?.corrected).toBe(true);
      expect(corrected.draft.scheduleA?.mortgageInterestCents).toBe(1_250_000);
      expect(corrected.draft.scheduleA?.realEstateTaxesCents).toBe(250_000);

      const dupPlusNew = await submitDocs(root, "seed-matching", [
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

  it("preserves form1098s during UI deduction editing and restores lump-sum itemized deductions when toggling checkboxes", () => {
    fc.assert(
      fc.property(
        fc.record({
          initialInterest: fc.integer({ min: 100_000, max: 3_000_000 }),
          replacementInterest: fc.integer({ min: 100_000, max: 3_000_000 }),
          charityCents: fc.integer({ min: 0, max: 500_000 }),
          lumpSumCents: fc.integer({ min: 2_000_000, max: 4_000_000 }),
        }),
        ({ initialInterest, replacementInterest, charityCents, lumpSumCents }) => {
          const importedRecord: Form1098Record = {
            id: "f1098-only-interest",
            lender: "Home Lender",
            box1MortgageInterestCents: initialInterest,
            box6PointsPaidCents: 0,
            box10PropertyTaxesCents: 0,
          };
          const base = {
            taxYear: 2025 as const,
            filingStatus: "single" as const,
            state: "NC" as const,
            w2s: [BASE_W2],
            form1098s: [importedRecord],
          };
          const variants: TaxReturnInputDraft[] = [
            { ...base, scheduleA: { mortgageInterestCents: initialInterest } },
            {
              ...base,
              scheduleA: { mortgageInterestCents: initialInterest, charitableCashCents: charityCents, stateAndLocalTaxesCents: 0 },
            },
          ];

          for (const initial of variants) {
            const doc0 = createInitialReturnDocument({ taxInput: initial, result: null });
            const blankDraft = setScheduleAMoney(initial, "mortgageInterestCents", undefined);
            const docBlank = reduceReturnDocument(doc0, { type: "apply_calculation", taxInput: blankDraft, result: null });
            expect(docBlank.kind).toBe("loaded");
            if (docBlank.kind !== "loaded") return;
            expect(docBlank.taxInput.form1098s).toBeUndefined();
            expect(docBlank.taxInput.scheduleA?.mortgageInterestCents).toBeUndefined();
            const blankCalc = calculateReturnWithState(TaxReturnInputSchema.parse(docBlank.taxInput));
            expect(blankCalc.federal.scheduleA?.mortgageInterestCents ?? 0).toBe(0);

            const retypeDraft = setScheduleAMoney(docBlank.taxInput, "mortgageInterestCents", replacementInterest);
            const docRetyped = reduceReturnDocument(docBlank, { type: "apply_calculation", taxInput: retypeDraft, result: null });
            expect(docRetyped.kind).toBe("loaded");
            if (docRetyped.kind !== "loaded") return;
            expect(docRetyped.taxInput.form1098s).toEqual([importedRecord]);
            expect(docRetyped.taxInput.scheduleA?.mortgageInterestCents).toBe(replacementInterest);

            const afterZeroedPatch = inputAfterEdit(initial, {
              ...initial,
              scheduleA: { mortgageInterestCents: 0, charitableCashCents: charityCents, stateAndLocalTaxesCents: 0 },
            });
            expect(afterZeroedPatch.form1098s).toBeUndefined();
          }

          const lumpSumDraft: TaxReturnInputDraft = { ...base, itemizedDeductionsCents: lumpSumCents };
          const lumpSumBefore = calculateReturnWithState(TaxReturnInputSchema.parse(lumpSumDraft));
          const checked = setMortgageGrandfathered(lumpSumDraft, true);
          const unchecked = setMortgageGrandfathered(checked, false);
          expect(unchecked.scheduleA).toBeUndefined();
          expect(unchecked.form1098s).toEqual([importedRecord]);
          const lumpSumAfter = calculateReturnWithState(TaxReturnInputSchema.parse(unchecked));
          expect(lumpSumAfter.federal.deductionCents).toBe(lumpSumBefore.federal.deductionCents);
          expect(lumpSumAfter.federal.totalTaxCents).toBe(lumpSumBefore.federal.totalTaxCents);
        },
      ),
      { numRuns: 25 },
    );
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
            const afterA = await submitDocs(root, "prop-patched-seq", [docA]);
            expect(afterA.draft.form1098s).toHaveLength(1);
            expect(afterA.draft.scheduleA?.mortgageInterestCents).toBe(c.interestA + c.pointsA);
            expect(afterA.draft.scheduleA?.realEstateTaxesCents).toBe(c.taxA);
            const afterB = await submitDocs(root, "prop-patched-seq", [docB]);
            const afterC = await submitDocs(root, "prop-patched-seq", [docC]);

            const expectedInterest = c.interestA + c.pointsA + c.interestB + c.pointsB + c.interestC;
            const expectedTax = c.taxA + c.taxB + c.taxC;
            const expectedPrincipal = c.principalA + c.principalB;
            const expectedPmi = c.pmiA + c.pmiB;

            expect(afterB.draft.form1098s).toHaveLength(2);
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
