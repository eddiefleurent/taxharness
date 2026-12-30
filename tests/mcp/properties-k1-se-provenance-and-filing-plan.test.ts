import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { factEditTarget, lineEditTargets } from "../../src/ui/shared/provenance-edit-targets.js";
import { JSON_BACKED_REVIEW_ANCHORS, SCHEDULE_C_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";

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

  it("does not cite a limited partner K-1 when capital-only guaranteed payments are excluded from SE income", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000_000, max: 50_000_000 }),
        fc.integer({ min: 1_000_000, max: 20_000_000 }),
        (scheduleCProfitCents, guaranteedPaymentsCents) => {
          const base = {
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            scheduleCNetProfitCents: scheduleCProfitCents,
            scheduleCOwner: "primary",
          } as const;
          for (const reportedSeCents of [0, guaranteedPaymentsCents]) {
            const input = TaxReturnInputSchema.parse({
              ...base,
              scheduleK1s: [
                {
                  id: "lp-k1",
                  entityName: "Capital Partners LP",
                  form: "1065",
                  owner: "primary",
                  limitedPartner: true,
                  guaranteedPaymentsCents,
                  guaranteedPaymentsServicesCents: 0,
                  guaranteedPaymentsCapitalCents: guaranteedPaymentsCents,
                  selfEmploymentEarningsCents: reportedSeCents,
                },
              ],
            });
            const baseline = TaxReturnInputSchema.parse(base);
            const result = calculateReturn(input);
            const baselineResult = calculateReturn(baseline);
            expect(result.federal.seTaxCents).toBeGreaterThan(0);
            expect(result.federal.seTaxCents).toBe(baselineResult.federal.seTaxCents);
            expect(result.federal.deductibleHalfSeTaxCents).toBe(baselineResult.federal.deductibleHalfSeTaxCents);

            const schedule1 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "15" });
            expect(schedule1.isError).toBeUndefined();
            const line15 = parseResult<ExplainPayload>(schedule1).line;
            expect(line15.amountCents).toBe(result.federal.deductibleHalfSeTaxCents);
            expect(line15.given.map((fact) => fact.source)).toEqual(["input.scheduleCNetProfitCents"]);

            const form1040 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 1040", line: "11a" });
            expect(form1040.isError).toBeUndefined();
            const agi = parseResult<ExplainPayload>(form1040).line;
            const seFact = agi.given.find((fact) => fact.label === "Deductible part of self-employment tax");
            if (!seFact) throw new Error("Missing deductible half self-employment tax fact");
            expect(seFact.source).toBe("input.scheduleCNetProfitCents");
            expect(seFact.amountCents).toBe(line15.amountCents);

            const provenance = buildReturnProvenance(input, result);
            const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "15");
            if (!line) throw new Error("Missing Schedule 1 line 15 provenance");
            expect(line.given.map((fact) => fact.source)).toEqual(["input.scheduleCNetProfitCents"]);
            const targets = lineEditTargets(line, provenance.federal);
            expect(targets.map((target) => target.label)).toContain("Edit Schedule C in Review");
            expect(targets.map((target) => target.label)).not.toContain("Edit Schedule K-1 in Review");
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});

describe("clergy housing allowance self-employment provenance", () => {
  it("cites input.clergyTax on Schedule 1 line 15 and Form 1040 line 11a when housing allowance is the only SE income", () => {
    fc.assert(
      fc.property(fc.integer({ min: 50_000, max: 20_000_000 }), (housingAllowanceCents) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w2", owner: "primary", employer: "Parish", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          clergyTax: {
            owner: "primary",
            housingAllowanceCents,
            housingExpensesCents: housingAllowanceCents,
            fairRentalValueCents: housingAllowanceCents,
          },
        });

        const schedule1 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "15" });
        expect(schedule1.isError).toBeUndefined();
        const line15 = parseResult<ExplainPayload>(schedule1).line;
        expect(line15.amountCents).toBeGreaterThan(0);
        expect(line15.given.map((fact) => fact.source)).toEqual(["input.clergyTax"]);

        const form1040 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 1040", line: "11a" });
        expect(form1040.isError).toBeUndefined();
        const agi = parseResult<ExplainPayload>(form1040).line;
        const seFact = agi.given.find((fact) => fact.label === "Deductible part of self-employment tax");
        if (!seFact) throw new Error("Missing deductible half self-employment tax fact");
        expect(seFact.source).toBe("input.clergyTax");
        expect(seFact.amountCents).toBe(line15.amountCents);

        const result = calculateReturn(input);
        const provenance = buildReturnProvenance(input, result);
        const line = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "15");
        if (!line) throw new Error("Missing Schedule 1 line 15 provenance");
        expect(line.given.map((fact) => fact.source)).toEqual(["input.clergyTax"]);
        const targets = lineEditTargets(line, provenance.federal);
        expect(targets).toEqual([{ anchor: "review-section-json-fields", label: "Edit clergy housing allowance in Review" }]);
        expect(JSON_BACKED_REVIEW_ANCHORS).toContain("review-section-json-fields");

        const agiLine = provenance.federal.find((entry) => entry.form === "Form 1040" && entry.line === "11a");
        if (!agiLine) throw new Error("Missing Form 1040 line 11a provenance");
        const agiTargets = lineEditTargets(agiLine, provenance.federal);
        expect(agiTargets).toEqual([{ anchor: "review-section-json-fields", label: "Edit clergy housing allowance in Review" }]);
      }),
      { numRuns: 15 },
    );
  });

  it("links both Schedule C and clergy housing allowance when both contribute to SE tax", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000_000, max: 40_000_000 }),
        fc.integer({ min: 500_000, max: 20_000_000 }),
        (scheduleCProfitCents, housingAllowanceCents) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            scheduleCNetProfitCents: scheduleCProfitCents,
            scheduleCOwner: "primary",
            clergyTax: {
              owner: "primary",
              housingAllowanceCents,
              housingExpensesCents: housingAllowanceCents,
              fairRentalValueCents: housingAllowanceCents,
            },
          });

          const result = calculateReturn(input);
          expect(result.federal.seTaxCents).toBeGreaterThan(0);
          expect(result.federal.clergyTax?.seHousingAllowanceIncludedCents).toBeGreaterThan(0);

          const expectedSources = ["input.scheduleCNetProfitCents", "input.clergyTax"];
          const expectedTargets = [
            { anchor: SCHEDULE_C_ANCHOR, label: "Edit Schedule C in Review" },
            { anchor: "review-section-json-fields", label: "Edit clergy housing allowance in Review" },
          ];
          expect(JSON_BACKED_REVIEW_ANCHORS).toContain("review-section-json-fields");

          const schedule1 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Schedule 1", line: "15" });
          expect(schedule1.isError).toBeUndefined();
          const line15 = parseResult<ExplainPayload>(schedule1).line;
          expect(line15.amountCents).toBe(result.federal.deductibleHalfSeTaxCents);
          expect(line15.given.map((fact) => fact.source)).toEqual(expectedSources);

          const form1040 = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 1040", line: "11a" });
          expect(form1040.isError).toBeUndefined();
          const agi = parseResult<ExplainPayload>(form1040).line;
          expect(agi.given.filter((fact) => fact.label === "Deductible part of self-employment tax").map((fact) => fact.source)).toEqual(
            expectedSources,
          );

          const provenance = buildReturnProvenance(input, result);
          for (const [form, line] of [
            ["Schedule 1", "15"],
            ["Form 1040", "11a"],
          ] as const) {
            const entry = provenance.federal.find((candidate) => candidate.form === form && candidate.line === line);
            if (!entry) throw new Error(`Missing ${form} line ${line} provenance`);
            expect(lineEditTargets(entry, provenance.federal)).toEqual(expectedTargets);
            for (const [index, source] of expectedSources.entries()) {
              const fact = entry.given.find((candidate) => candidate.source === source);
              if (!fact) throw new Error(`Missing ${source} fact on ${form} line ${line}`);
              expect(factEditTarget(fact)).toEqual(expectedTargets[index]);
            }
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});

const PART_YEAR_STATE_CODES = ["CA", "NY", "NC", "VT", "MA", "OR", "WA"] as const;
const RESIDENCIES = ["full_year", "part_year", "nonresident"] as const;

type PartYearStateCode = (typeof PART_YEAR_STATE_CODES)[number];
type Residency = (typeof RESIDENCIES)[number];

function primaryStateValue(entries: ReadonlyArray<{ state: PartYearStateCode; residency: Residency }>, wagesCents: number): string {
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
  return primary.value;
}

describe("part-year primary state in filing plan", () => {
  it("labels the full-year resident state when nonresident states are also present", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...PART_YEAR_STATE_CODES), { minLength: 2, maxLength: 4 }),
        fc.integer({ min: 3_000_000, max: 18_000_000 }),
        (states, wagesCents) => {
          const [fullYearState, ...nonresidentStates] = states;
          if (!fullYearState) throw new Error("Expected a full-year resident state");
          const primary = primaryStateValue(
            [
              { state: fullYearState, residency: "full_year" },
              ...nonresidentStates.map((state) => ({ state, residency: "nonresident" as const })),
            ],
            wagesCents,
          );
          expect(primary).toBe(fullYearState);
          expect(primary).not.toBe("none");
        },
      ),
      { numRuns: 25 },
    );
  });

  it("lists both part-year states for a dual-state move without a full-year resident", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...PART_YEAR_STATE_CODES), { minLength: 2, maxLength: 2 }),
        fc.integer({ min: 3_000_000, max: 18_000_000 }),
        (states, wagesCents) => {
          const [firstState, secondState] = states;
          if (!firstState || !secondState) throw new Error("Expected two part-year states");
          const primary = primaryStateValue(
            [
              { state: firstState, residency: "part_year" },
              { state: secondState, residency: "part_year" },
            ],
            wagesCents,
          );
          expect(primary).toBe(`${firstState}, ${secondState}`);
          expect(primary).not.toBe("none");
        },
      ),
      { numRuns: 25 },
    );
  });

  it("labels the nonresident state when no resident state is present", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PART_YEAR_STATE_CODES),
        fc.integer({ min: 3_000_000, max: 18_000_000 }),
        (nonresidentState, wagesCents) => {
          const primary = primaryStateValue([{ state: nonresidentState, residency: "nonresident" }], wagesCents);
          expect(primary).toBe(nonresidentState);
          expect(primary).not.toBe("none");
        },
      ),
      { numRuns: 25 },
    );
  });
});
