import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { attachExtractionReviews, EXTRACTION_REVIEW_CODE } from "../../src/mcp/core/review-queue.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall, MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function responseText(result: ReturnType<typeof dispatchToolCall>): string {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return text;
}

function responseJson<T>(result: ReturnType<typeof dispatchToolCall>): T {
  return JSON.parse(responseText(result)) as T;
}

function assertParity(result: ReturnType<typeof dispatchToolCall>): Record<string, unknown> {
  const parsed = responseJson<Record<string, unknown>>(result);
  const structured = result.structuredContent;
  if (!structured) throw new Error("Missing structuredContent");
  expect(Object.keys(structured)).toEqual(Object.keys(parsed));
  expect(structured).toEqual(parsed);
  return parsed;
}

type SupportedTaxYear = 2022 | 2023 | 2024 | 2025 | 2026;

function realisticInput(taxYear: SupportedTaxYear, variant: number, withholdingCents: number, section199aCents = 0): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-primary",
        owner: "primary",
        employer: "Regional Employer Inc",
        state: "NC",
        box1WagesCents: 9_500_000 + variant * 10_000,
        box2FedWithheldCents: withholdingCents,
        box16StateWagesCents: 9_500_000 + variant * 10_000,
        box17StateWithheldCents: 450_000,
      },
    ],
    form1099Ints: [
      { id: "int-1", payer: "Local Credit Union", box1InterestCents: 250_000 + variant * 100, box3UsTreasuryInterestCents: 100_000 },
    ],
    form1099Divs: [
      {
        id: "div-1",
        payer: "Index Fund Broker",
        box1aOrdinaryDividendsCents: 180_000 + section199aCents,
        box1bQualifiedDividendsCents: 140_000,
        ...(section199aCents > 0 ? { section199aDividendsCents: section199aCents } : {}),
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Index Fund Broker",
        description: "TOTAL MARKET ETF",
        term: "long",
        covered: true,
        dateAcquired: `${taxYear - 2}-04-10`,
        dateSold: `${taxYear}-06-15`,
        proceedsCents: 820_000,
        costBasisCents: 600_000,
      },
    ],
  };
}

function balanceInput(taxYear: SupportedTaxYear, mode: "refund" | "owed" | "zero"): TaxReturnInputDraft {
  if (mode === "zero") {
    return { taxYear, filingStatus: "single", state: "none", roundingMode: "cents" };
  }
  const wagesCents = 8_000_000;
  const base: TaxReturnInputDraft = {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
  const taxCents = calculateReturn(base).federal.totalTaxCents;
  const withholdingCents = mode === "refund" ? taxCents + 25_000 : Math.max(0, taxCents - 25_000);
  return {
    ...base,
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Co", box1WagesCents: wagesCents, box2FedWithheldCents: withholdingCents }],
  };
}

type PlanSection = { id: string; title: string; present: boolean; notes?: string[] };
type PlanOption = { id: string; name: string; eligible: boolean; recommended: boolean; disqualifiers?: string[]; cons?: string[] };
type PlanChannel = { id: string; name: string; status: string; guidance?: string };
type ReceiptItem = { id: string; line: string; amountCents: number; citation: string; steps: unknown[] };
type ReceiptBundlePayload = {
  schemaVersion: string;
  taxYear: number;
  receipts: ReceiptItem[];
  unmatchedLines?: string[];
  available?: Array<{ id: string; line: string }>;
};

describe("MCP compact payloads and line-filtered receipts", () => {
  it("keeps full tools/list <= 30,000 bytes and discovery compact list <= 2,200 bytes", () => {
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThanOrEqual(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });

  it("minifies JSON text responses without changing parsed content or structured content", () => {
    const result = dispatchToolCall("taxharness_template", { state: "NC", includeExamples: false });
    const text = responseText(result);
    const parsed = assertParity(result);
    const pretty = JSON.stringify(parsed, null, 2);
    expect(Buffer.byteLength(text)).toBeLessThan(Buffer.byteLength(pretty));
    expect(text).not.toContain('\n  "');
  });

  it("preserves caveats, disqualifiers, TXF notices, review blockers and totals across years 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2022, 2023, 2024, 2025, 2026) as fc.Arbitrary<SupportedTaxYear>,
        fc.constantFrom("refund", "owed", "zero") as fc.Arbitrary<"refund" | "owed" | "zero">,
        fc.boolean(),
        fc.integer({ min: 0, max: 5 }),
        (taxYear, balanceMode, hasPendingReview, variant) => {
          const base = balanceInput(taxYear, balanceMode);
          const input: Record<string, unknown> = {
            ...base,
            ...realisticInput(taxYear, variant, balanceMode === "refund" ? 3_500_000 : balanceMode === "owed" ? 500_000 : 0, 50_000),
          };
          if (balanceMode === "zero") {
            input.w2s = [];
            input.form1099Ints = [];
            input.form1099Divs = [];
            input.capitalLots = [];
            input.state = "none";
          }
          if (hasPendingReview) {
            attachExtractionReviews(input, [{ code: "legibility", message: "Box 1 wages were blurry; verify amount.", pathDigest: null }]);
          }
          const fullResult = dispatchToolCall("taxharness_filing_plan", { input, compact: false });
          const full = assertParity(fullResult);
          const compactResult = dispatchToolCall("taxharness_filing_plan", { input, compact: true });
          const compactText = responseText(compactResult);
          const compact = assertParity(compactResult);

          expect(Buffer.byteLength(compactText)).toBeLessThan(Buffer.byteLength(responseText(fullResult)));
          if (taxYear !== 2026) {
            expect(Object.hasOwn(compact, "exportReadiness2026")).toBe(false);
          } else {
            expect(compact.exportReadiness2026).toEqual(full.exportReadiness2026);
          }
          expect(compact.readinessStatus).toBe(full.readinessStatus);
          expect(compact.readyToFile).toBe(full.readyToFile);
          expect(compact.blockingReasons).toEqual(full.blockingReasons);
          expect(compact.manualSteps).toEqual(full.manualSteps);
          expect(compact.warnings).toEqual(full.warnings);
          expect(compact.expectedTotals).toEqual(full.expectedTotals);
          expect(compact.compact).toBe(true);

          if (hasPendingReview) {
            expect(compact.readyToFile).toBe(false);
            expect(compact.readinessStatus).toBe("draft");
            expect(compact.needs_review).toEqual(full.needs_review);
            expect(JSON.stringify(compact.blockingReasons)).toContain(EXTRACTION_REVIEW_CODE);
          } else {
            expect(Object.hasOwn(compact, "needs_review")).toBe(false);
          }

          const fullSections = (full.sections as PlanSection[]).filter((s) => s.present);
          const compactSections = compact.sections as PlanSection[];
          expect(compactSections.length).toBe(fullSections.length);
          for (const section of fullSections) {
            const match = compactSections.find((candidate) => candidate.id === section.id);
            if (!match) throw new Error(`Missing compact section ${section.id}`);
            if (section.notes && section.notes.length > 0) {
              expect(match.notes).toEqual(section.notes);
            } else {
              expect(Object.hasOwn(match, "notes")).toBe(false);
            }
          }

          const fullOptions = full.options as PlanOption[];
          const compactOptions = compact.options as PlanOption[];
          expect(compactOptions.length).toBe(fullOptions.length);
          for (const option of fullOptions) {
            const match = compactOptions.find((candidate) => candidate.id === option.id);
            if (!match) throw new Error(`Missing compact option ${option.id}`);
            if (option.disqualifiers && option.disqualifiers.length > 0) {
              expect(match.disqualifiers).toEqual(option.disqualifiers);
            }
            if (option.id === "txf" && option.cons && option.cons.length > 0) {
              expect(match.cons).toHaveLength(option.cons.length);
              expect(match.cons?.slice(1)).toEqual(option.cons.slice(1));
              expect((match.cons ?? []).join(" ")).not.toContain("listed above");
              if (balanceMode !== "zero") {
                expect(JSON.stringify(match.cons)).toContain("199A");
              }
            } else if (option.eligible && option.cons && option.cons.length > 0) {
              expect(match.cons).toEqual(option.cons);
            }
          }

          const fullChannels = full.officialChannels as PlanChannel[];
          const compactChannels = compact.officialChannels as PlanChannel[];
          expect(compactChannels.map(({ id, status }) => ({ id, status }))).toEqual(fullChannels.map(({ id, status }) => ({ id, status })));
          expect(compactChannels.find((channel) => channel.id === "irs_direct_file")?.status).toBe("availability_unverified");

          const fullPaper = full.paperPacket as Record<string, unknown>;
          const compactPaper = compact.paperPacket as Record<string, unknown>;
          expect(compactPaper.supported).toBe(fullPaper.supported);
          expect(compactPaper.irsMailingAddress).toEqual(fullPaper.irsMailingAddress);
          expect(compactPaper.requiredAttachments).toEqual(fullPaper.requiredAttachments);
          expect(compactPaper.handFillPiiFields).toEqual(fullPaper.handFillPiiFields);
        },
      ),
      { numRuns: 18 },
    );
  });

  it("keeps standard W-2 compact filing plans within 6,000 bytes", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme Corp",
          state: "NC",
          box1WagesCents: 7_500_000,
          box2FedWithheldCents: 900_000,
          box16StateWagesCents: 7_500_000,
          box17StateWithheldCents: 300_000,
        },
      ],
    };
    const result = dispatchToolCall("taxharness_filing_plan", { input, compact: true });
    assertParity(result);
    expect(Buffer.byteLength(responseText(result))).toBeLessThanOrEqual(6_000);
    const realistic = dispatchToolCall("taxharness_filing_plan", { input: realisticInput(2025, 0, 1_800_000), compact: true });
    assertParity(realistic);
    expect(Buffer.byteLength(responseText(realistic))).toBeLessThanOrEqual(6_000);
  });

  it("rejects non-boolean compact flags and treats an omitted compact flag as compact: true", () => {
    const input = realisticInput(2025, 0, 1_800_000);
    for (const badCompact of ["true", "false", 1, 0, null, {}, []]) {
      const result = dispatchToolCall("taxharness_filing_plan", { input, compact: badCompact });
      expect(result.isError).toBe(true);
      expect(responseJson<{ error: string }>(result).error).toBe("Invalid params: compact must be a boolean.");
    }
    const omitted = assertParity(dispatchToolCall("taxharness_filing_plan", { input }));
    const explicitTrue = assertParity(dispatchToolCall("taxharness_filing_plan", { input, compact: true }));
    expect(explicitTrue).toEqual(omitted);
  });

  it("preserves 2026 provisional rules, non-state notes, and filing order", () => {
    const input = {
      taxYear: 2026,
      filingStatus: "single",
      partYearStates: ["NC", "CA"].map((state) => ({ state, residency: "part_year", residentDays: 180, stateSourceIncomeCents: 100_000 })),
    };
    const fullResult = dispatchToolCall("taxharness_filing_plan", { input, compact: false });
    const full = assertParity(fullResult);
    const result = dispatchToolCall("taxharness_filing_plan", { input, compact: true });
    const compact = assertParity(result);
    expect(Buffer.byteLength(responseText(result))).toBeLessThan(Buffer.byteLength(responseText(fullResult)));
    expect(compact.exportReadiness2026).toEqual(full.exportReadiness2026);
    expect(compact.sections).toContainEqual(
      expect.objectContaining({ id: "states", notes: [expect.stringContaining("before your resident")] }),
    );
    expect(compact.sections).toContainEqual(
      expect.objectContaining({ id: "personal", notes: [expect.stringContaining("never pass PII")] }),
    );
  });

  it("rejects non-string, empty, and blank lines arguments", () => {
    const input = realisticInput(2025, 0, 1_800_000);
    expect(MCP_TOOLS.find((tool) => tool.name === "taxharness_receipts")?.inputSchema).toMatchObject({
      properties: { lines: { type: "array", items: { type: "string" } } },
    });
    expect(MCP_TOOLS.find((tool) => tool.name === "taxharness_reconcile_external")?.description).toContain("0 for exact");
    for (const badLines of [[], [""], ["   "], ["1z", "  "], [11, 15]]) {
      const result = dispatchToolCall("taxharness_receipts", { input, lines: badLines });
      expect(result.isError).toBe(true);
      expect(responseJson<{ error: string }>(result).error).toBe("Invalid params: lines must be a non-empty array of non-empty strings.");
    }
  });

  it("matches balance lines across refund, owed, and zero returns and 2025+ suffixed lines", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2022, 2023, 2024, 2025, 2026) as fc.Arbitrary<SupportedTaxYear>,
        fc.constantFrom("refund", "owed", "zero") as fc.Arbitrary<"refund" | "owed" | "zero">,
        (taxYear, mode) => {
          const input = balanceInput(taxYear, mode);
          const selectors =
            mode === "refund"
              ? ["34", "f1040.34", "f1040.34_or_37"]
              : mode === "owed"
                ? ["37", "f1040.37", "f1040.34_or_37"]
                : ["34", "37", "34 / 37", "f1040.34", "f1040.37", "f1040.34_or_37"];
          for (const selector of selectors) {
            const result = dispatchToolCall("taxharness_receipts", { input, lines: [selector] });
            expect(result.isError).not.toBe(true);
            const payload = assertParity(result) as ReceiptBundlePayload;
            expect(payload.receipts).toHaveLength(1);
            expect(payload.receipts[0]?.id).toBe("f1040.34_or_37");
            expect(Object.hasOwn(payload, "unmatchedLines")).toBe(false);
          }

          if (taxYear >= 2025) {
            for (const [id, group] of [
              ["f1040.7", ["7", "7a", "f1040.7", "f1040.7a"]],
              ["f1040.11", ["11", "11a", "f1040.11", "f1040.11a"]],
              ["f1040.12", ["12", "12e", "f1040.12", "f1040.12e"]],
            ] as const) {
              for (const selector of group) {
                const res = dispatchToolCall("taxharness_receipts", { input, lines: [selector] });
                const payload = assertParity(res) as ReceiptBundlePayload;
                expect(payload.receipts).toHaveLength(1);
                expect(payload.receipts[0]?.id).toBe(id);
              }
            }
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  it("prevents substring collisions and returns unmatchedLines with available receipts", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5 }), (variant) => {
        const input = realisticInput(2025, variant, 1_800_000);
        const full = assertParity(dispatchToolCall("taxharness_receipts", { input, includeAll: true })) as ReceiptBundlePayload;
        const expectedAvailable = full.receipts.map((r) => ({ id: r.id, line: r.line }));

        const collision = assertParity(dispatchToolCall("taxharness_receipts", { input, lines: ["1"] })) as ReceiptBundlePayload;
        expect(collision.receipts).toEqual([]);
        expect(collision.unmatchedLines).toEqual(["1"]);
        expect(collision.available).toEqual(expectedAvailable);

        const partial = assertParity(dispatchToolCall("taxharness_receipts", { input, lines: ["1z", "99z"] })) as ReceiptBundlePayload;
        expect(partial.receipts.map((r) => r.id)).toEqual(["f1040.1z"]);
        expect(partial.unmatchedLines).toEqual(["99z"]);
        expect(partial.available).toEqual(expectedAvailable);

        const multi = assertParity(
          dispatchToolCall("taxharness_receipts", { input: { ...input, roundingMode: "cents" }, lines: ["1z", "11a", "15"] }),
        ) as ReceiptBundlePayload;
        expect(multi.receipts.length).toBeGreaterThanOrEqual(2);
        expect(multi.receipts.map((r) => r.id)).toEqual(["f1040.1z", "f1040.11", "f1040.15"]);
        expect(Object.hasOwn(multi, "unmatchedLines")).toBe(false);
      }),
      { numRuns: 6 },
    );
  });

  it("nets the estimated tax penalty in compact totals and keeps line 34 addressable beside 35a", () => {
    const late = (paymentCents: number): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-late", owner: "primary", employer: "Synthetic Co", box1WagesCents: 14_000_000, box2FedWithheldCents: 0 }],
      fedEstimatedPaymentsCents: paymentCents,
      form2210: {
        priorYearTaxCents: 4_000_000,
        priorYearAgiCents: 18_000_000,
        penaltyTiming: { estimatedPayments: [{ date: "2026-04-10", amountCents: paymentCents }], asOfDate: "2026-04-15" },
      },
    });
    const taxCents = calculateReturn(late(0)).federal.totalTaxCents;
    for (const { overCents, line, selectors } of [
      { overCents: 500_000, line: "35a", selectors: ["34", "f1040.34", "35a", "f1040.35a"] },
      { overCents: 10_100, line: "37", selectors: ["37", "f1040.37"] },
    ]) {
      const input = late(taxCents + overCents);
      const calculated = responseJson<{
        federal: { totalPaymentsCents: number; totalTaxCents: number; estimatedTaxPenaltyCents: number; refundOrOwedCents: number };
      }>(dispatchToolCall("taxharness_calculate", { input }));
      const netCents = overCents - calculated.federal.estimatedTaxPenaltyCents;
      expect(Math.sign(netCents)).toBe(line === "35a" ? 1 : -1);
      expect(calculated.federal.refundOrOwedCents).toBe(netCents);

      const compact = assertParity(dispatchToolCall("taxharness_receipts", { input })) as ReceiptBundlePayload & {
        totals: { totalPaymentsCents: number; totalTaxCents: number; estimatedTaxPenaltyCents?: number; refundOrOwedCents: number };
      };
      expect(compact.totals.estimatedTaxPenaltyCents).toBe(calculated.federal.estimatedTaxPenaltyCents);
      expect(compact.totals.refundOrOwedCents).toBe(calculated.federal.refundOrOwedCents);
      expect(compact.totals.refundOrOwedCents).toBe(netCents);
      expect(compact.totals.totalPaymentsCents - compact.totals.totalTaxCents - (compact.totals.estimatedTaxPenaltyCents ?? 0)).toBe(
        compact.totals.refundOrOwedCents,
      );

      for (const selector of selectors) {
        const payload = assertParity(dispatchToolCall("taxharness_receipts", { input, lines: [selector] })) as ReceiptBundlePayload;
        expect(payload.receipts).toMatchObject([{ id: "f1040.34_or_37", line, amountCents: netCents }]);
        expect(Object.hasOwn(payload, "unmatchedLines")).toBe(false);
      }
    }
  });
});
