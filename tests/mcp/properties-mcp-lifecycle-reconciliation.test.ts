import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInput } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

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

  it("persists form1095As across MCP submissions, deduplicates copies, supersedes corrected chains, clears stale records on patch, and preserves manual Form 8962 settings", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-1095a-mcp-")));
    try {
      const open = (workspace: string, input: Record<string, unknown>) =>
        dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root, now: NOW });
      const submit = (workspace: string, documents: unknown[]) =>
        dispatchLocalSubmitExtraction({ workspace, documents }, { root, now: NOW }).then(parseSubmit);

      const baseInput = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        state: "none" as const,
        roundingMode: "cents" as const,
        w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Acme", box1WagesCents: 4_500_000, box2FedWithheldCents: 400_000 }],
      };
      expect((await open("ws-1095a", baseInput)).isError).toBeUndefined();

      const monthsFor = (premium: string, slcsp: string, aptc: string) =>
        Array.from({ length: 12 }, (_, i) => ({ month: i + 1, enrollmentPremium: premium, slcsp, aptc }));

      const polAOrig = {
        marketplaceIdentifier: "MKT-FFM",
        policyNumber: "POL-A",
        recipientName: "Alex Rivera",
        months: monthsFor("500.00", "600.00", "350.00"),
      };
      const polB = {
        marketplaceIdentifier: "MKT-CA",
        policyNumber: "POL-B",
        recipientName: "Sam Rivera",
        months: monthsFor("250.00", "600.00", "150.00"),
      };
      const polACorr = {
        marketplaceIdentifier: "MKT-FFM",
        policyNumber: "POL-A",
        recipientName: "Alex Rivera",
        corrected: true,
        months: monthsFor("450.00", "600.00", "200.00"),
      };
      const polACorr2 = {
        marketplaceIdentifier: "MKT-FFM",
        policyNumber: "POL-A",
        recipientName: "Alex Rivera",
        corrected: true,
        months: monthsFor("425.00", "600.00", "175.00"),
      };

      const step1 = await submit("ws-1095a", [{ sourcePath: "/docs/1095a-polA.pdf", form1095As: [polAOrig] }]);
      expect(step1.draft.form1095As).toHaveLength(1);
      expect(step1.documents[0]?.status).toBe("applied");
      expect(step1.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 35_000 });

      const dupStep = await submit("ws-1095a", [{ sourcePath: "/docs/1095a-polA-copy.pdf", form1095As: [polAOrig] }]);
      expect(dupStep.draft.form1095As).toHaveLength(1);
      expect(dupStep.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 35_000 });
      expect(dupStep.appliedCount).toBe(0);
      expect(dupStep.deduplicatedCount).toBe(1);
      expect(dupStep.documents[0]?.status).toBe("duplicate");

      const step2 = await submit("ws-1095a", [{ sourcePath: "/docs/1095a-polB.pdf", form1095As: [polB] }]);
      expect(step2.draft.form1095As).toHaveLength(2);
      expect(step2.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 75_000, slcspCents: 60_000, aptcCents: 50_000 });

      const patched = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-1095a",
          operations: [
            {
              op: "merge",
              field: "form8962",
              value: {
                familySize: 3,
                region: "alaska",
                dependentModifiedAgiCents: 120_000,
                sharedPolicyAllocations: [{ month: 1, taxpayerAllocationBps: 5_000 }],
              },
            },
          ],
        },
        { root, now: NOW },
      );
      expect(patched.isError).toBeUndefined();

      const step3 = await submit("ws-1095a", [{ sourcePath: "/docs/1095a-polA-corrected.pdf", form1095As: [polACorr] }]);
      expect(step3.draft.form1095As).toHaveLength(2);
      expect(step3.draft.form1095As?.find((p) => p.policyNumber === "POL-A")?.corrected).toBe(true);
      expect(step3.draft.form1095As?.find((p) => p.policyNumber === "POL-B")?.corrected).toBeUndefined();
      expect(step3.draft.form8962?.familySize).toBe(3);
      expect(step3.draft.form8962?.region).toBe("alaska");
      expect(step3.draft.form8962?.dependentModifiedAgiCents).toBe(120_000);
      expect(step3.draft.form8962?.sharedPolicyAllocations).toEqual([{ month: 1, taxpayerAllocationBps: 5_000 }]);
      expect(step3.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 70_000, slcspCents: 60_000, aptcCents: 35_000 });
      expect(step3.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);

      const step4 = await submit("ws-1095a", [{ sourcePath: "/docs/1095a-polA-corrected.pdf", form1095As: [polACorr2] }]);
      expect(step4.draft.form1095As).toHaveLength(2);
      expect(step4.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 67_500, slcspCents: 60_000, aptcCents: 32_500 });

      const voidStep = await submit("ws-1095a", [{ sourcePath: "/docs/1095a-void.pdf", form1095As: [{ ...polAOrig, voided: true }] }]);
      expect(voidStep.draft.form1095As).toHaveLength(2);
      expect(voidStep.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 67_500, slcspCents: 60_000, aptcCents: 32_500 });

      const clearedPatch = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "ws-1095a", operations: [{ op: "set", field: "form8962", value: null }] },
        { root, now: NOW },
      );
      expect(clearedPatch.isError).toBeUndefined();
      const freshAfterClear = await submit("ws-1095a", [
        {
          sourcePath: "/docs/1095a-polC.pdf",
          form1095As: [{ marketplaceIdentifier: "MKT-WA", policyNumber: "POL-C", months: monthsFor("300.00", "500.00", "100.00") }],
        },
      ]);
      expect(freshAfterClear.draft.form1095As).toHaveLength(1);
      expect(freshAfterClear.draft.form1095As?.[0]?.policyNumber).toBe("POL-C");
      expect(freshAfterClear.draft.form8962?.months?.[0]).toEqual({
        enrollmentPremiumsCents: 30_000,
        slcspCents: 50_000,
        aptcCents: 10_000,
      });

      expect((await open("ws-annual", baseInput)).isError).toBeUndefined();
      const annOrig = await submit("ws-annual", [
        {
          sourcePath: "/docs/1095a-ann-orig.pdf",
          form1095As: [
            {
              marketplaceIdentifier: "MKT-CA",
              policyNumber: "ANN-1",
              annualEnrollmentPremium: "6,000.00",
              annualSlcsp: "7,200.00",
              annualAptc: "4,800.00",
            },
          ],
        },
      ]);
      expect(annOrig.draft.form8962?.annual).toEqual({ enrollmentPremiumsCents: 600_000, slcspCents: 720_000, aptcCents: 480_000 });

      const annCorr = await submit("ws-annual", [
        {
          sourcePath: "/docs/1095a-ann-corr.pdf",
          form1095As: [
            {
              marketplaceIdentifier: "MKT-CA",
              policyNumber: "ANN-1",
              corrected: true,
              annualEnrollmentPremium: "6,000.00",
              annualSlcsp: "7,200.00",
              annualAptc: "3,600.00",
            },
          ],
        },
      ]);
      expect(annCorr.draft.form1095As).toHaveLength(1);
      expect(annCorr.draft.form8962?.annual).toEqual({ enrollmentPremiumsCents: 600_000, slcspCents: 720_000, aptcCents: 360_000 });
      const expectedSingleAnnual = calculateReturn({
        ...baseInput,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        form8962: {
          familySize: 1,
          region: "contiguous",
          dependentModifiedAgiCents: 0,
          mfsDomesticAbuseOrAbandonmentException: false,
          annual: { enrollmentPremiumsCents: 600_000, slcspCents: 720_000, aptcCents: 360_000 },
        },
      }).federal;
      const actualAnnual = calculateReturn(annCorr.draft).federal;
      expect(actualAnnual.netPremiumTaxCreditCents).toBe(expectedSingleAnnual.netPremiumTaxCreditCents);
      expect(actualAnnual.excessAptcRepaymentCents).toBe(expectedSingleAnnual.excessAptcRepaymentCents);
      expect(actualAnnual.totalTaxCents).toBe(expectedSingleAnnual.totalTaxCents);
      expect(actualAnnual.refundOrOwedCents).toBe(expectedSingleAnnual.refundOrOwedCents);

      expect(
        (
          await open("ws-legacy", {
            ...baseInput,
            form8962: {
              familySize: 1,
              region: "contiguous",
              months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 35_000 })),
            },
          })
        ).isError,
      ).toBeUndefined();
      const legacyCorr = await submit("ws-legacy", [{ sourcePath: "/docs/1095a-legacy-corr.pdf", form1095As: [polACorr] }]);
      expect(legacyCorr.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 35_000 });
      expect(legacyCorr.draft.form1095As).toBeUndefined();
      expect(legacyCorr.needs_review.some((f) => /without stored Form 1095-A policy records/i.test(f.message))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("handles mixed attributed/unattributed Form 1095-A batches, patch policy removal sync, and zeroed cancellation persistence across MCP calls", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-1095a-edge-mcp-")));
    try {
      const open = (workspace: string, input: Record<string, unknown>) =>
        dispatchWorkspaceTool("taxharness_workspace_open", { workspace, input }, { root, now: NOW });
      const submit = (workspace: string, documents: unknown[]) =>
        dispatchLocalSubmitExtraction({ workspace, documents }, { root, now: NOW }).then(parseSubmit);
      const monthsFor = (premium: string, slcsp: string, aptc: string) =>
        Array.from({ length: 12 }, (_, i) => ({ month: i + 1, enrollmentPremium: premium, slcsp, aptc }));
      const baseInput = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        state: "none" as const,
        roundingMode: "cents" as const,
        w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Acme", box1WagesCents: 4_500_000, box2FedWithheldCents: 400_000 }],
      };

      const polA = {
        marketplaceIdentifier: "MKT-FFM",
        policyNumber: "POL-A",
        recipientName: "Alex Rivera",
        months: monthsFor("500.00", "600.00", "350.00"),
      };
      const polB = {
        marketplaceIdentifier: "MKT-CA",
        policyNumber: "POL-B",
        recipientName: "Sam Rivera",
        months: monthsFor("250.00", "600.00", "150.00"),
      };
      const polUnattributedOverlap = {
        marketplaceIdentifier: "MKT-TX",
        policyNumber: "POL-UNATTR",
        recipientName: "Pat Rivera",
        months: monthsFor("400.00", "600.00", "200.00"),
      };
      const polC = {
        marketplaceIdentifier: "MKT-WA",
        policyNumber: "POL-C",
        recipientName: "Jordan Rivera",
        months: monthsFor("100.00", "600.00", "50.00"),
      };

      expect((await open("ws-mixed", baseInput)).isError).toBeUndefined();
      const first = await submit("ws-mixed", [{ sourcePath: "/docs/polA.pdf", form1095As: [polA] }]);
      expect(first.draft.form1095As).toHaveLength(1);

      const mixedDupAndNew = await submit("ws-mixed", [{ form1095As: [polA] }, { sourcePath: "/docs/polB.pdf", form1095As: [polB] }]);
      expect(mixedDupAndNew.draft.form1095As).toHaveLength(2);
      expect(mixedDupAndNew.draft.form8962?.months?.[0]).toEqual({
        enrollmentPremiumsCents: 75_000,
        slcspCents: 60_000,
        aptcCents: 50_000,
      });
      expect(mixedDupAndNew.documents[0]?.status).toBe("duplicate");
      expect(mixedDupAndNew.documents[1]?.status).toBe("applied");
      expect(mixedDupAndNew.deduplicatedCount).toBe(1);
      expect(mixedDupAndNew.needs_review).toEqual([]);

      const mixedUnattrAndNew = await submit("ws-mixed", [
        { form1095As: [polUnattributedOverlap] },
        { sourcePath: "/docs/polC.pdf", form1095As: [polC] },
      ]);
      expect(mixedUnattrAndNew.draft.form1095As).toHaveLength(3);
      expect(mixedUnattrAndNew.draft.form1095As?.some((p) => p.policyNumber === "POL-C")).toBe(true);
      expect(mixedUnattrAndNew.draft.form1095As?.some((p) => p.policyNumber === "POL-UNATTR")).toBe(false);
      expect(mixedUnattrAndNew.draft.form8962?.months?.[0]).toEqual({
        enrollmentPremiumsCents: 85_000,
        slcspCents: 60_000,
        aptcCents: 55_000,
      });
      expect(mixedUnattrAndNew.documents[0]?.status).toBe("needs_review");
      expect(mixedUnattrAndNew.documents[1]?.status).toBe("applied");

      const polAId = mixedUnattrAndNew.draft.form1095As?.find((p) => p.policyNumber === "POL-A")?.id ?? "";
      const removedA = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "ws-mixed", operations: [{ op: "remove", collection: "form1095As", id: polAId }] },
        { root, now: NOW },
      );
      expect(removedA.isError).toBeUndefined();
      const afterUnrelated = await submit("ws-mixed", [
        { sourcePath: "/docs/int.pdf", form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "100.00" }] },
      ]);
      expect(afterUnrelated.draft.form1095As).toHaveLength(2);
      expect(afterUnrelated.draft.form8962?.months?.[0]).toEqual({
        enrollmentPremiumsCents: 35_000,
        slcspCents: 60_000,
        aptcCents: 20_000,
      });

      const remainingIds = (afterUnrelated.draft.form1095As ?? []).map((p) => p.id);
      const removeRest = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "ws-mixed", operations: remainingIds.map((id) => ({ op: "remove", collection: "form1095As", id })) },
        { root, now: NOW },
      );
      expect(removeRest.isError).toBeUndefined();
      const statusCleared = JSON.parse(
        (await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "ws-mixed", includeInput: true }, { root, now: NOW }))
          .content[0]?.text ?? "{}",
      ) as { input: TaxReturnInput };
      expect(statusCleared.input.form8962).toBeUndefined();
      expect(calculateReturn(statusCleared.input).federal.netPremiumTaxCreditCents).toBe(0);
      expect(calculateReturn(statusCleared.input).federal.excessAptcRepaymentCents).toBe(0);

      expect((await open("ws-cancel", baseInput)).isError).toBeUndefined();
      await submit("ws-cancel", [{ sourcePath: "/docs/cancel-orig.pdf", form1095As: [polA] }]);
      const cancelled = await submit("ws-cancel", [
        { sourcePath: "/docs/cancel-corr.pdf", form1095As: [{ ...polA, corrected: true, months: monthsFor("0.00", "0.00", "0.00") }] },
      ]);
      expect(cancelled.draft.form1095As).toHaveLength(1);
      expect(cancelled.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 });

      const addedB = await submit("ws-cancel", [{ sourcePath: "/docs/cancel-polB.pdf", form1095As: [polB] }]);
      expect(addedB.draft.form1095As).toHaveLength(2);
      expect(addedB.draft.form1095As?.find((p) => p.policyNumber === "POL-A")?.corrected).toBe(true);
      expect(addedB.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 25_000, slcspCents: 60_000, aptcCents: 15_000 });

      const staleOrigA = await submit("ws-cancel", [{ sourcePath: "/docs/cancel-orig-late.pdf", form1095As: [polA] }]);
      expect(staleOrigA.draft.form1095As).toHaveLength(2);
      expect(staleOrigA.draft.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 25_000, slcspCents: 60_000, aptcCents: 15_000 });

      expect((await open("ws-patch-corr", baseInput)).isError).toBeUndefined();
      await submit("ws-patch-corr", [
        { sourcePath: "/docs/p-orig-a.pdf", form1095As: [polA] },
        { sourcePath: "/docs/p-orig-b.pdf", form1095As: [polB] },
      ]);
      const patchCorrMonth = (enrollmentPremiumsCents: number, aptcCents: number) =>
        Array.from({ length: 12 }, (_, i) => ({ month: i + 1, enrollmentPremiumsCents, slcspCents: 60_000, aptcCents }));
      const readInput = async (workspace: string) =>
        (
          JSON.parse(
            (await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true }, { root, now: NOW })).content[0]
              ?.text ?? "{}",
          ) as { input: TaxReturnInput }
        ).input;

      const patchAddCorr = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-patch-corr",
          operations: [
            {
              op: "add",
              collection: "form1095As",
              record: {
                id: "1095a-corr-1",
                marketplaceIdentifier: "MKT-FFM",
                policyNumber: "POL-A",
                recipientName: "Alex Rivera",
                corrected: true,
                months: patchCorrMonth(40_000, 20_000),
              },
            },
          ],
        },
        { root, now: NOW },
      );
      expect(patchAddCorr.isError).toBeUndefined();
      const afterCorr1 = await readInput("ws-patch-corr");
      expect(afterCorr1.form1095As).toHaveLength(2);
      expect(afterCorr1.form1095As?.find((p) => p.policyNumber === "POL-A")?.corrected).toBe(true);
      expect(afterCorr1.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 65_000, slcspCents: 60_000, aptcCents: 35_000 });

      const patchAddCorr2 = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "ws-patch-corr",
          operations: [
            {
              op: "add",
              collection: "form1095As",
              record: {
                id: "1095a-corr-2",
                marketplaceIdentifier: "MKT-FFM",
                policyNumber: "POL-A",
                recipientName: "Alex Rivera",
                corrected: true,
                months: patchCorrMonth(30_000, 10_000),
              },
            },
          ],
        },
        { root, now: NOW },
      );
      expect(patchAddCorr2.isError).toBeUndefined();
      const afterCorr2 = await readInput("ws-patch-corr");
      expect(afterCorr2.form1095As).toHaveLength(2);
      expect(afterCorr2.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 55_000, slcspCents: 60_000, aptcCents: 25_000 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
