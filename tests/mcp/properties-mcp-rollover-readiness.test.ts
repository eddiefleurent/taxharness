import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readinessFromFormFields } from "../../src/mcp/core/amend-readiness.js";
import { auditPacket } from "../../src/mcp/core/second-opinion-tool.js";

const INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  roundingMode: "cents",
  w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Payroll", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_100_000 }],
};
const LINES = ["9", "11", "15"] as const;

const report = z.object({
  rows: z.array(
    z.object({ index: z.number(), status: z.string(), deltaCents: z.number().nullable(), workspaceCents: z.number().nullable() }),
  ),
  amendReadiness: z.object({
    candidate: z.boolean(),
    ready: z.boolean(),
    actionableIndexes: z.array(z.number()),
    degradedIndexes: z.array(z.number()),
    unsourcedIndexes: z.array(z.number()),
    baselineConfirmed: z.boolean(),
    hints: z.array(z.string()),
  }),
});

function audit(packet: unknown) {
  const result = auditPacket({ input: INPUT, packet });
  expect(result.isError ?? false).toBe(false);
  return report.parse(result.structuredContent);
}

const baseline = audit({ taxYear: 2025, lines: LINES.map((line) => ({ form: "Form 1040", line, amountCents: 0 })) });
const workspace = new Map(LINES.map((line, index) => [line, baseline.rows[index]?.workspaceCents ?? 0]));

const lineCase = fc.record({
  delta: fc.oneof(fc.constant(0), fc.integer({ min: -500_000, max: 500_000 })),
  evidence: fc.option(fc.record({ page: fc.integer({ min: 1, max: 500 }), legibility: fc.constantFrom("clear", "degraded") }), {
    nil: undefined,
  }),
});

describe("taxharness_second_opinion 1040-X readiness hints", () => {
  it("flags a 1040-X candidate only from differing lines and is ready only when each is clearly sourced", () => {
    fc.assert(
      fc.property(fc.tuple(lineCase, lineCase, lineCase), fc.boolean(), (cases, sameYear) => {
        const lines = LINES.map((line, index) => {
          const { delta, evidence } = cases[index] ?? { delta: 0, evidence: undefined };
          const filed = (workspace.get(line) ?? 0) + delta;
          return {
            form: "Form 1040",
            line,
            amountCents: filed,
            ...(evidence && { evidence: { ...evidence, printedLabel: `Form 1040 line ${line}` } }),
          };
        });
        const result = audit({ taxYear: sameYear ? 2025 : 2024, lines });
        const differing = sameYear ? cases.flatMap((entry, index) => (entry.delta !== 0 ? [index] : [])) : [];
        const degraded = cases.flatMap((entry, index) => (entry.evidence?.legibility === "degraded" ? [index] : []));
        const unsourced = differing.filter((index) => cases[index]?.evidence === undefined);
        const readiness = result.amendReadiness;
        expect(readiness.actionableIndexes).toEqual(differing);
        expect(readiness.degradedIndexes).toEqual(degraded);
        expect(readiness.unsourcedIndexes).toEqual(unsourced);
        expect(readiness.candidate).toBe(differing.length > 0 && sameYear);
        expect(readiness.ready).toBe(differing.length > 0 && sameYear && degraded.length === 0 && unsourced.length === 0);
        expect(readiness.baselineConfirmed).toBe(false);
        if (!differing.length && sameYear) expect(readiness.hints.join(" ")).toContain("suggest no Form 1040-X");
        if (!sameYear) expect(readiness.hints.join(" ")).toContain("Set packet.taxYear");
        expect(readiness.hints.join(" ")).not.toMatch(/error by|preparer made|you owe|wrong/i);
        const fromFields = readinessFromFormFields(readiness);
        expect(fromFields.unsourcedIndexes).toEqual([]);
        expect(fromFields.ready).toBe(differing.length > 0 && sameYear && degraded.length === 0);
        expect(fromFields.hints.join(" ")).not.toContain("printedLabel evidence");
      }),
      { numRuns: 60 },
    );
  });
});
