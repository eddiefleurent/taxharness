import { describe, expect, it } from "vitest";
import { verifyStatementTotals } from "../../src/ai/index.js";
import type { NormalizedPage } from "../../src/ai/native-pdf/native-pdf-money.js";
import { reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { dollars } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

function pageWithSummary(summary: Record<string, unknown>): NormalizedPage {
  return {
    pageKind: "tax_form",
    legibility: "clear",
    taxYear: 2025,
    form1099BSummaries: [summary as NonNullable<NormalizedPage["form1099BSummaries"]>[number]],
  };
}

function runNativeReconcile(page: NormalizedPage): PageStageResult {
  const result: PageStageResult = {
    audit: {
      pageIndex: 0,
      filename: "statement.pdf",
      triage: { formType: "tax_data", formTypeConfidence: 1, route: "extract", model: "test", costUsd: 0 },
      skippedAsNoise: false,
      modelUsed: "test",
      escalated: false,
      recordsExtracted: 0,
      totalCostUsd: 0,
      needsHumanReview: false,
      outcome: "nothing_to_import",
    },
    importWarnings: [],
    unsupportedForms: [],
    records: null,
    nativePage: page,
    pageIdentity: "native-pdf",
    pagesNeedingReview: 0,
  };
  reconcileNativePdfDocuments(
    [{ filename: "statement.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }],
    [result],
    undefined,
    "single",
  );
  return result;
}

describe("standalone broker summary Form 8949 category checks", () => {
  it("resolves standalone summaries with reportedOn1099B: false without flagging an unresolved category", () => {
    runProperty({
      name: "standalone-summary-unreported-1099b-resolves-box",
      runs: 80,
      baseSeed: 0x932_001,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        term: rng.pick(["short", "long"] as const),
        hasBasis: rng.bool(),
        proceedsCents: rng.int(10_000, 2_000_000),
        basisCents: rng.int(1_000, 1_500_000),
      }),
      check: ({ source, term, hasBasis, proceedsCents, basisCents }) => {
        const expectedBox = source === "crypto" ? (term === "short" ? "I" : "L") : term === "short" ? "C" : "F";
        const page = pageWithSummary({
          payerOrEmployerName: "Synthetic Broker",
          source,
          term,
          reportedOn1099B: false,
          proceedsCents,
          ...(hasBasis ? { basisCents } : {}),
        });
        const verified = verifyStatementTotals([{ pageIndex: 0, page }]);
        expect(verified.mismatches.size).toBe(0);
        expect(verified.reasons.size).toBe(0);

        const reconciled = runNativeReconcile(page);
        expect(reconciled.pagesNeedingReview).toBe(hasBasis ? 0 : 1);
        expect(reconciled.importWarnings.some((warning) => /unresolved Form 8949 category/i.test(warning.message))).toBe(false);
        expect(reconciled.importWarnings.some((warning) => /overlapping sale details disagree/i.test(warning.message))).toBe(false);
        expect(reconciled.importWarnings.some((warning) => /missing cost basis/i.test(warning.message))).toBe(!hasBasis);
        const records = reconciled.nativeRecords?.[0]?.records ?? [];
        expect(records).toHaveLength(1);
        const lot = records[0]!;
        expect(lot).toMatchObject({ reportedOn1099B: false, proceedsCents, costBasisCents: hasBasis ? basisCents : 0 });
        if ("proceedsCents" in lot) expect(form8949Box(lot)).toBe(expectedBox);
      },
    });
  });

  it("reports unresolved category and missing-proceeds warnings accurately for standalone summaries without citing overlapping details", () => {
    runProperty({
      name: "standalone-summary-warning-wording",
      runs: 80,
      baseSeed: 0x932_002,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        term: rng.pick(["short", "long"] as const),
        hasProceeds: rng.bool(),
        proceedsCents: rng.int(10_000, 2_000_000),
        basisCents: rng.int(1_000, 1_500_000),
      }),
      check: ({ source, term, hasProceeds, proceedsCents, basisCents }) => {
        const page = pageWithSummary({
          payerOrEmployerName: "Synthetic Broker",
          source,
          term,
          proceeds: hasProceeds ? dollars(proceedsCents) : undefined,
          proceedsCents: hasProceeds ? proceedsCents : undefined,
          basis: dollars(basisCents),
          basisCents,
        });
        const reconciled = runNativeReconcile(page);
        expect(reconciled.pagesNeedingReview).toBe(1);
        expect(reconciled.audit.needsHumanReview).toBe(true);
        const warnings = reconciled.importWarnings.map((warning) => warning.message);
        expect(warnings.some((message) => /overlapping sale details disagree/i.test(message))).toBe(false);
        if (hasProceeds) {
          expect(warnings.some((message) => /unresolved Form 8949 category/i.test(message))).toBe(true);
          expect(warnings.some((message) => /Specify form8949Box/i.test(message))).toBe(true);
        } else {
          expect(warnings.some((message) => /missing sale proceeds/i.test(message))).toBe(true);
          expect(warnings.some((message) => /unresolved Form 8949 category/i.test(message))).toBe(true);
        }
      },
    });
  });
});
