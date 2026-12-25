import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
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

function parseSubmit(result: McpToolCallResult): SubmitPayload {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as SubmitPayload;
}

function parseTool(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function tempRoot(): string {
  return realpathSync(mkdtempSync(join(tmpdir(), "taxharness-form1098-")));
}

function centsToDollars(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

async function openReturnWorkspace(root: string, workspace: string, extra: Record<string, unknown> = {}) {
  return parseTool(
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace,
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          w2s: [
            {
              id: "w2-1",
              employer: "Acme Corp",
              owner: "primary",
              box1WagesCents: 15_000_000,
              box2FedWithheldCents: 2_500_000,
              state: "NC",
              box16StateWagesCents: 15_000_000,
              box17StateWithheldCents: 600_000,
            },
          ],
          ...extra,
        },
      },
      { root, now: NOW },
    ),
  );
}

describe("Form 1098 unconditional merge and Schedule A reset clearing", () => {
  it("preserves patched Bank A Form 1098 when submitting Bank B without scheduleA and lowers federal tax", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "mixed-lenders");

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "mixed-lenders",
            operations: [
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
            ],
          },
          { root, now: NOW },
        ),
      );

      const beforeStatus = parseTool(
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "mixed-lenders", includeInput: true }, { root, now: NOW }),
      );
      const taxWithBankAOnly = calculateReturnWithState(TaxReturnInputSchema.parse(beforeStatus.input)).federal.totalTaxCents;

      const submitted = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "mixed-lenders",
            documents: [
              {
                sourcePath: "/docs/bank-b-1098.pdf",
                form1098s: [
                  {
                    payerOrEmployerName: "Bank B",
                    box1MortgageInterest: "8,000.00",
                    box2OutstandingPrincipal: "200,000.00",
                    box5MortgageInsurancePremiums: "400.00",
                    box6PointsPaid: "500.00",
                    propertyTax: "3,000.00",
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );

      expect(submitted.appliedCount).toBe(1);
      expect(submitted.needs_review).toEqual([]);
      expect(submitted.draft.form1098s).toHaveLength(2);
      expect(submitted.draft.form1098s?.map((r) => r.lender)).toEqual(["Bank A", "Bank B"]);
      expect(submitted.draft.scheduleA?.mortgageInterestCents).toBe(1_200_000 + 800_000 + 50_000);
      expect(submitted.draft.scheduleA?.realEstateTaxesCents).toBe(500_000 + 300_000);
      expect(submitted.draft.scheduleA?.mortgageAverageBalanceCents).toBe(30_000_000 + 20_000_000);
      expect(submitted.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(40_000);

      const taxWithBoth = calculateReturnWithState(submitted.draft).federal.totalTaxCents;
      expect(taxWithBoth).toBeLessThan(taxWithBankAOnly);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves non-mortgage Schedule A fields (charity and explicit SALT) while summing patched and submitted Form 1098s", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "charity-and-1098");

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "charity-and-1098",
            operations: [
              {
                op: "set",
                field: "scheduleA",
                value: {
                  charitableCashCents: 350_000,
                  stateAndLocalTaxesCents: 750_000,
                  mortgageInterestCents: 0,
                  charitableNonCashCents: 0,
                  medicalExpensesCents: 0,
                  otherItemizedCents: 0,
                },
              },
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
            ],
          },
          { root, now: NOW },
        ),
      );

      const submitted = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "charity-and-1098",
            documents: [
              {
                sourcePath: "/docs/bank-b.pdf",
                form1098s: [
                  {
                    payerOrEmployerName: "Bank B",
                    box1MortgageInterest: "6,000.00",
                    box2OutstandingPrincipal: "150,000.00",
                    box5MortgageInsurancePremiums: "300.00",
                    box6PointsPaid: "250.00",
                    propertyTax: "2,500.00",
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );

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

  it("removes untouched stale form1098s when clearing a populated scheduleA so evaluation does not ghost-fold them back", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "clear-no-ghost");
      const baselineStatus = parseTool(
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "clear-no-ghost", includeInput: true }, { root, now: NOW }),
      );
      const baselineTax = calculateReturnWithState(TaxReturnInputSchema.parse(baselineStatus.input)).federal.totalTaxCents;

      const submitted = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "clear-no-ghost",
            documents: [
              {
                sourcePath: "/docs/lender-a.pdf",
                form1098s: [
                  {
                    payerOrEmployerName: "Lender A",
                    box1MortgageInterest: "18,000.00",
                    box2OutstandingPrincipal: "400,000.00",
                    propertyTax: "4,000.00",
                  },
                ],
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(submitted.draft.form1098s).toHaveLength(1);
      expect(calculateReturnWithState(submitted.draft).federal.totalTaxCents).toBeLessThan(baselineTax);

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "clear-no-ghost", operations: [{ op: "set", field: "scheduleA", value: null }] },
          { root, now: NOW },
        ),
      );

      const afterClear = parseTool(
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "clear-no-ghost", includeInput: true }, { root, now: NOW }),
      );
      const clearedInput = TaxReturnInputSchema.parse(afterClear.input);
      expect(clearedInput.scheduleA).toBeUndefined();
      expect(clearedInput.form1098s).toBeUndefined();
      expect(calculateReturnWithState(clearedInput).federal.totalTaxCents).toBe(baselineTax);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("preserves newly supplied form1098s when clearing a populated scheduleA in the same patch or editWorkspace", async () => {
    const root = tempRoot();
    try {
      await openReturnWorkspace(root, "replace-both");
      const first = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "replace-both",
            documents: [
              {
                sourcePath: "/docs/old.pdf",
                form1098s: [{ payerOrEmployerName: "Old Bank", box1MortgageInterest: "10,000.00", propertyTax: "2,000.00" }],
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(first.draft.form1098s).toHaveLength(1);

      const oldId = first.draft.form1098s?.[0]?.id ?? "";
      expect(oldId.length).toBeGreaterThan(0);

      const replacement = {
        id: "f1098-new",
        lender: "New Bank",
        box1MortgageInterestCents: 1_400_000,
        box2OutstandingPrincipalCents: 32_000_000,
        box5MortgageInsurancePremiumsCents: 0,
        box6PointsPaidCents: 0,
        box10PropertyTaxesCents: 300_000,
      };

      parseTool(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "replace-both",
            operations: [
              { op: "set", field: "scheduleA", value: null },
              { op: "remove", collection: "form1098s", id: oldId },
              { op: "add", collection: "form1098s", record: replacement },
            ],
          },
          { root, now: NOW },
        ),
      );

      const afterPatch = parseTool(
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "replace-both", includeInput: true }, { root, now: NOW }),
      );
      const patchedInput = TaxReturnInputSchema.parse(afterPatch.input);
      expect(patchedInput.scheduleA).toBeUndefined();
      expect(patchedInput.form1098s).toHaveLength(1);
      expect(patchedInput.form1098s?.[0]?.lender).toBe("New Bank");

      const reseeded = parseSubmit(
        await dispatchLocalSubmitExtraction(
          {
            workspace: "replace-both",
            documents: [
              {
                sourcePath: "/docs/second.pdf",
                form1098s: [{ payerOrEmployerName: "Second Bank", box1MortgageInterest: "5,000.00", propertyTax: "1,000.00" }],
              },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(reseeded.draft.scheduleA?.mortgageInterestCents).toBe(1_900_000);
      expect(reseeded.draft.form1098s).toHaveLength(2);

      const { scheduleA: _drop, ...withoutScheduleA } = reseeded.draft;
      const editReplacement = [
        {
          id: "f1098-edit-new",
          lender: "Edited Bank",
          box1MortgageInterestCents: 700_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 150_000,
        },
      ];
      const edited = parseTool(
        editWorkspace(
          "replace-both",
          { baseRevision: reseeded.revision, input: { ...withoutScheduleA, form1098s: editReplacement } },
          root,
          NOW,
        ),
      );
      const editedInput = TaxReturnInputSchema.parse(edited.input);
      expect(editedInput.scheduleA).toBeUndefined();
      expect(editedInput.form1098s).toHaveLength(1);
      expect(editedInput.form1098s?.[0]?.lender).toBe("Edited Bank");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("sums arbitrary patched and extracted Form 1098 amounts without loss or double-counting across populated and unpopulated scheduleA", async () => {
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
            await openReturnWorkspace(root, "prop-1098");
            parseTool(
              await dispatchWorkspaceTool(
                "taxharness_workspace_patch",
                {
                  workspace: "prop-1098",
                  operations: [
                    {
                      op: "set",
                      field: "form1098s",
                      value: [
                        {
                          id: "f1098-a",
                          lender: "Lender Alpha",
                          box1MortgageInterestCents: c.interestA,
                          box2OutstandingPrincipalCents: c.principalA,
                          box5MortgageInsurancePremiumsCents: c.pmiA,
                          box6PointsPaidCents: c.pointsA,
                          box10PropertyTaxesCents: c.taxA,
                        },
                      ],
                    },
                  ],
                },
                { root, now: NOW },
              ),
            );

            const afterB = parseSubmit(
              await dispatchLocalSubmitExtraction(
                {
                  workspace: "prop-1098",
                  documents: [
                    {
                      sourcePath: "/docs/lender-beta.pdf",
                      form1098s: [
                        {
                          payerOrEmployerName: "Lender Beta",
                          box1MortgageInterest: centsToDollars(c.interestB),
                          box2OutstandingPrincipal: centsToDollars(c.principalB),
                          box5MortgageInsurancePremiums: centsToDollars(c.pmiB),
                          box6PointsPaid: centsToDollars(c.pointsB),
                          propertyTax: centsToDollars(c.taxB),
                        },
                      ],
                    },
                  ],
                },
                { root, now: NOW },
              ),
            );

            expect(afterB.draft.form1098s).toHaveLength(2);
            expect(afterB.draft.scheduleA?.mortgageInterestCents).toBe(c.interestA + c.pointsA + c.interestB + c.pointsB);
            expect(afterB.draft.scheduleA?.realEstateTaxesCents).toBe(c.taxA + c.taxB);
            expect(afterB.draft.scheduleA?.mortgageAverageBalanceCents).toBe(c.principalA + c.principalB);
            if (c.pmiA + c.pmiB > 0) {
              expect(afterB.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(c.pmiA + c.pmiB);
            }

            const afterC = parseSubmit(
              await dispatchLocalSubmitExtraction(
                {
                  workspace: "prop-1098",
                  documents: [
                    {
                      sourcePath: "/docs/lender-gamma.pdf",
                      form1098s: [
                        {
                          payerOrEmployerName: "Lender Gamma",
                          box1MortgageInterest: centsToDollars(c.interestC),
                          propertyTax: centsToDollars(c.taxC),
                        },
                      ],
                    },
                  ],
                },
                { root, now: NOW },
              ),
            );

            expect(afterC.draft.form1098s).toHaveLength(3);
            expect(afterC.draft.scheduleA?.mortgageInterestCents).toBe(c.interestA + c.pointsA + c.interestB + c.pointsB + c.interestC);
            expect(afterC.draft.scheduleA?.realEstateTaxesCents).toBe(c.taxA + c.taxB + c.taxC);
          } finally {
            rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 10 },
    );
  });
});
