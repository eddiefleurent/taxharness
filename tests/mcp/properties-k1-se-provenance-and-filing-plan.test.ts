import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { lineEditTargets } from "../../src/ui/shared/provenance-edit-targets.js";
import { JSON_BACKED_REVIEW_ANCHORS } from "../../src/ui/shared/review-anchor-registry.js";

function parseResult<T>(result: McpToolCallResult): T {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return JSON.parse(text) as T;
}

interface ExplainPayload {
  line: {
    form: string;
    line: string;
    amountCents: number;
    given: Array<{ label: string; source: string; amountCents?: number }>;
    steps: Array<{ statement: string; amountCents: number }>;
  };
}

interface FilingPlanPayload {
  sections: Array<{ id: string; items: Array<{ label: string; value?: string; amountCents?: number }> }>;
}

describe("K-1 self-employment income provenance", () => {
  it("cites input.scheduleK1s on Schedule 1 line 15 and Form 1040 line 11a without Schedule C", () => {
    fc.assert(
      fc.property(fc.integer({ min: 50_000, max: 50_000_000 }), (amountCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          scheduleK1s: [
            {
              id: "k1-se",
              entityName: "Maple Partners LP",
              form: "1065",
              owner: "primary",
              materialParticipation: true,
              ordinaryBusinessCents: amountCents,
              selfEmploymentEarningsCents: amountCents,
            },
          ],
        });

        const schedule1 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "15" });
        expect(schedule1.isError).toBeUndefined();
        const line15 = parseResult<ExplainPayload>(schedule1).line;
        expect(line15.form).toBe("Schedule 1");
        expect(line15.line).toBe("15");
        expect(line15.amountCents).toBeGreaterThan(0);
        expect(line15.given.map((fact) => fact.source)).toContain("input.scheduleK1s");
        expect(line15.given.map((fact) => fact.source).join(" ")).not.toContain("scheduleC");
        expect(JSON.stringify(line15)).not.toContain("input.scheduleCNetProfitCents");

        const form1040 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 1040", line: "11a" });
        expect(form1040.isError).toBeUndefined();
        const agi = parseResult<ExplainPayload>(form1040).line;
        const seFact = agi.given.find((fact) => fact.label === "Deductible part of self-employment tax");
        if (!seFact) throw new Error("Missing deductible half self-employment tax fact");
        expect(seFact.source).toBe("input.scheduleK1s");
        expect(seFact.amountCents).toBe(line15.amountCents);
        expect(agi.given.map((fact) => fact.source).join(" ")).not.toContain("scheduleC");

        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "15");
        if (!line) throw new Error("Missing Schedule 1 line 15 provenance");
        const targets = lineEditTargets(line, provenance.federal);
        expect(targets).toContainEqual({ anchor: "review-section-json-fields", label: "Edit Schedule K-1 in Review" });
        expect(JSON_BACKED_REVIEW_ANCHORS).toContain("review-section-json-fields");
      }),
      { numRuns: 15 },
    );
  });
});

const PART_YEAR_STATE_CODES = ["CA", "NY", "NC", "VT", "MA", "OR", "WA"] as const;
const RESIDENCIES = ["full_year", "part_year", "nonresident"] as const;

const residencyEntries = fc.uniqueArray(
  fc.record({ state: fc.constantFrom(...PART_YEAR_STATE_CODES), residency: fc.constantFrom(...RESIDENCIES) }),
  { selector: (entry) => entry.state, minLength: 1, maxLength: 4 },
);

describe("part-year primary state in filing plan", () => {
  it("never reports Primary state none when partYearStates is set without a top-level state", () => {
    fc.assert(
      fc.property(residencyEntries, fc.integer({ min: 3_000_000, max: 18_000_000 }), (entries, wagesCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          w2s: [
            {
              id: "w2",
              owner: "primary",
              employer: "Employer",
              state: entries[0]?.state ?? "CA",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box16StateWagesCents: wagesCents,
              box17StateWithheldCents: 0,
            },
          ],
          partYearStates: entries.map((entry) => {
            const ratio = entry.residency === "full_year" ? 1 : entry.residency === "part_year" ? 0.5 : 0.1;
            return {
              state: entry.state,
              residency: entry.residency,
              apportionmentRatio: ratio,
              stateSourceIncomeCents: Math.floor(wagesCents * ratio),
            };
          }),
        });

        const response = dispatchToolCall("taxharness_filing_plan", { input, compact: false });
        if (response.isError) throw new Error(parseResult<{ error?: string }>(response).error ?? "filing plan failed");
        const plan = parseResult<FilingPlanPayload>(response);
        const personal = plan.sections.find((section) => section.id === "personal");
        if (!personal) throw new Error("Missing personal section");
        const primary = personal.items.find((item) => item.label === "Primary state");
        if (!primary || typeof primary.value !== "string") throw new Error("Missing Primary state item");

        const fullYear = entries.filter((entry) => entry.residency === "full_year").map((entry) => entry.state);
        const partYear = entries.filter((entry) => entry.residency === "part_year").map((entry) => entry.state);
        const all = entries.map((entry) => entry.state);
        const selected = fullYear.length > 0 ? fullYear : partYear.length > 0 ? partYear : all;
        const expected = [...new Set(selected)].join(", ");
        expect(primary.value).toBe(expected);
        expect(primary.value).not.toBe("none");
        for (const code of primary.value.split(", ")) expect(all).toContain(code);
      }),
      { numRuns: 25 },
    );
  });
});
