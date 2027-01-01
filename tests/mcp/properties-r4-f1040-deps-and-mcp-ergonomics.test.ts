import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportReadiness } from "../../src/export/export-readiness.js";
import { mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchTemplateCall } from "../../src/mcp/core/template-tool.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { DISCOVERY_TOOLS } from "../../src/mcp/tool-discovery.js";
import { findUnknownKeys, unknownKeyIssues } from "../../src/pipeline/input/unknown-keys.js";
import type { FederalDependent, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";

function parseJson(result: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const TABLE = "topmostSubform[0].Page1[0].Table_Dependents[0]";

const depArb = fc.record({
  firstName: fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
  lastName: fc.stringMatching(/^[A-Z][a-z]{2,8}$/),
  ssn: fc
    .tuple(fc.integer({ min: 100, max: 899 }), fc.integer({ min: 10, max: 99 }), fc.integer({ min: 1000, max: 9999 }))
    .map(([a, b, c]) => `${a}-${b}-${c}`),
  relationship: fc.constantFrom("son", "daughter", "stepchild", "parent"),
  monthsInUs: fc.integer({ min: 0, max: 12 }),
  studentUnder24: fc.boolean(),
  disabled: fc.boolean(),
});

describe("Round 4 Fix C: Form 1040 dependents, stale steps, PA-40 provenance, and schema discovery", () => {
  it("prefills Form 1040 dependent table rows for 2025 and 2026 and suppresses FORM_1040_DEPENDENT_DETAILS only when all claimed rows are complete", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025 as const, 2026 as const),
        fc.array(depArb, { minLength: 1, maxLength: 5 }),
        fc.boolean(),
        (taxYear, rawDeps, dropOneField) => {
          const dependents: FederalDependent[] = rawDeps.map((d, i) => ({
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            isDisabled: d.disabled,
            eicDetails: {
              firstName: dropOneField && i === 0 ? "" : d.firstName,
              lastName: d.lastName,
              ssn: d.ssn,
              relationship: d.relationship,
              monthsInUs: d.monthsInUs,
              studentUnder24: d.studentUnder24,
              disabled: d.disabled,
            },
          }));
          const input: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 500_000 }],
            federalDependentCredits: { dependents, primaryTin: "work_ssn", specialSituations: false },
          };
          const result = calculateReturn(input);
          const mapped = taxYear === 2026 ? mapForm10402026Fields(input, result) : mapForm1040Fields(input, result);
          const row5Base = taxYear === 2026 ? 14 : 12;
          const row6Base = taxYear === 2026 ? 22 : 20;

          dependents.slice(0, 4).forEach((dep, i) => {
            const e = dep.eicDetails!;
            expect(mapped.text[`${TABLE}.Row1[0].f1_${31 + i}[0]`]).toBe(e.firstName || undefined);
            expect(mapped.text[`${TABLE}.Row2[0].f1_${35 + i}[0]`]).toBe(e.lastName);
            expect(mapped.text[`${TABLE}.Row3[0].f1_${39 + i}[0]`]).toBe(e.ssn?.replace(/-/g, ""));
            expect(mapped.text[`${TABLE}.Row4[0].f1_${43 + i}[0]`]).toBe(e.relationship);
            expect(mapped.checkboxes[`${TABLE}.Row5[0].Dependent${i + 1}[0].c1_${row5Base + i * 2}[0]`]).toBe(
              e.monthsInUs! >= 7 ? true : undefined,
            );
            expect(mapped.checkboxes[`${TABLE}.Row5[0].Dependent${i + 1}[0].c1_${row5Base + i * 2 + 1}[0]`]).toBe(
              e.monthsInUs! >= 7 ? true : undefined,
            );
            expect(mapped.checkboxes[`${TABLE}.Row6[0].Dependent${i + 1}[0].c1_${row6Base + i * 2}[0]`]).toBe(
              e.studentUnder24 ? true : undefined,
            );
            expect(mapped.checkboxes[`${TABLE}.Row6[0].Dependent${i + 1}[0].c1_${row6Base + i * 2 + 1}[0]`]).toBe(
              dep.isDisabled ? true : undefined,
            );
          });

          const transferCodes = familyFilingReadiness(input, result).manualSteps.map((s) => s.code);
          expect(transferCodes).toContain("FORM_1040_DEPENDENT_DETAILS");
          expect(transferCodes.includes("FORM_1040_DEPENDENT_CONTINUATION")).toBe(dependents.length > 4);

          const officialCodes = familyFilingReadiness(input, result, new Set(["f1040"])).manualSteps.map((s) => s.code);
          const allPrefilled = !dropOneField && dependents.length <= 4;
          expect(officialCodes.includes("FORM_1040_DEPENDENT_DETAILS")).toBe(!allPrefilled);
          expect(officialCodes.includes("FORM_1040_DEPENDENT_CONTINUATION")).toBe(dependents.length > 4);

          if (taxYear === 2025) {
            const tsExport = evaluateExportReadiness(input, result, { mode: "transfer-sheet" }).readiness.manualSteps.map((s) => s.code);
            expect(tsExport).toContain("FORM_1040_DEPENDENT_DETAILS");
            const offExport = evaluateExportReadiness(input, result, { mode: "official" }).readiness.manualSteps.map((s) => s.code);
            expect(offExport.includes("FORM_1040_DEPENDENT_DETAILS")).toBe(!allPrefilled);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it("suppresses stale Schedule 1-A, Schedule 3/8880, and Schedule 1 line 21 steps while preserving Schedule 1-A VIN guidance", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 300_000 }),
        fc.oneof(fc.constant(0), fc.integer({ min: 100, max: 200_000 })),
        fc.boolean(),
        (tipsCents, autoLoanCents, includeSavers) => {
          const input = {
            taxYear: 2025 as const,
            filingStatus: "single" as const,
            state: "none" as const,
            roundingMode: "wholeDollar" as const,
            w2s: [{ id: "w1", owner: "primary" as const, employer: "E", box1WagesCents: 2_800_000, box2FedWithheldCents: 200_000 }],
            obbbDeductions: {
              qualifiedTipsCents: tipsCents,
              ...(autoLoanCents > 0 ? { qualifiedAutoLoanInterestCents: autoLoanCents } : {}),
            },
            studentLoanInterest: { interestPaidCents: 100_000 },
            ...(includeSavers ? { saversCredit: { primary: { contributionsCents: 100_000, distributionsCents: 0 } } } : {}),
          };
          const response = dispatchToolCall("taxharness_calculate", { input });
          expect(response.isError).not.toBe(true);
          const payload = parseJson(response);
          const codes = (payload.manualSteps as Array<{ code: string }>).map((s) => s.code);
          expect(codes).not.toContain("SCHEDULE_1A_LINE_13B");
          expect(codes).not.toContain("SCHEDULE_3_LINE_20");
          expect(codes).not.toContain("SCHEDULE_1_LINE_21");
          expect(codes.filter((c) => c === "SCHEDULE_1A_VEHICLE_VIN")).toHaveLength(autoLoanCents > 0 ? 1 : 0);
          const webCodes = evaluateExportReadiness(input, calculateReturn(input), { mode: "official" }).readiness.manualSteps.map(
            (s) => s.code,
          );
          expect(webCodes).not.toContain("SCHEDULE_1A_LINE_13B");
          expect(webCodes.filter((c) => c === "SCHEDULE_1A_VEHICLE_VIN")).toHaveLength(autoLoanCents > 0 ? 1 : 0);
        },
      ),
      { numRuns: 24 },
    );

    for (const taxYear of [2025, 2026] as const) {
      const studentInput: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
        studentLoanInterest: { interestPaidCents: 150_000 },
      };
      const studentRes = calculateReturn(studentInput);
      expect(familyFilingReadiness(studentInput, studentRes).manualSteps.map((s) => s.code)).toContain("SCHEDULE_1_LINE_21");
      expect(familyFilingReadiness(studentInput, studentRes, new Set(["f1040s1"])).manualSteps.map((s) => s.code)).not.toContain(
        "SCHEDULE_1_LINE_21",
      );
    }
  });

  it("replaces Review & Fix with exact fieldPath on missing state blockers across W-2 and 1099 forms", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("w2", "1099-R", "1099-INT", "1099-NEC"),
        fc.integer({ min: 0, max: 2 }),
        fc.integer({ min: 100, max: 50_000 }),
        (kind, targetIndex, withheldCents) => {
          const w2s = Array.from({ length: targetIndex + 1 }, (_, i) => ({
            id: `w${i}`,
            owner: "primary",
            employer: "E",
            box1WagesCents: 4_000_000,
            box2FedWithheldCents: 200_000,
            ...(kind === "w2" && i === targetIndex
              ? { box17StateWithheldCents: withheldCents }
              : { state: "NC", box17StateWithheldCents: 0 }),
          }));
          const form1099Rs =
            kind === "1099-R"
              ? Array.from({ length: targetIndex + 1 }, (_, i) => ({
                  id: `r${i}`,
                  owner: "primary",
                  payer: "P",
                  box1GrossDistributionCents: 500_000,
                  box2aTaxableAmountCents: 500_000,
                  box7DistributionCode: "7",
                  ...(i === targetIndex ? { stateWithheldCents: withheldCents } : { state: "NC", stateWithheldCents: 0 }),
                }))
              : [];
          const form1099Ints =
            kind === "1099-INT"
              ? Array.from({ length: targetIndex + 1 }, (_, i) => ({
                  id: `i${i}`,
                  owner: "primary",
                  payer: "P",
                  box1InterestCents: 200_000,
                  ...(i === targetIndex ? { box17StateWithholdingCents: withheldCents } : { state: "NC", box17StateWithholdingCents: 0 }),
                }))
              : [];
          const form1099Necs =
            kind === "1099-NEC"
              ? Array.from({ length: targetIndex + 1 }, (_, i) => ({
                  id: `n${i}`,
                  owner: "primary",
                  payer: "P",
                  box1NonemployeeCompensationCents: 200_000,
                  ...(i === targetIndex ? { stateWithheldCents: withheldCents } : { state: "NC", stateWithheldCents: 0 }),
                }))
              : [];
          const response = dispatchToolCall("taxharness_calculate", {
            input: { taxYear: 2025, filingStatus: "single", state: "NC", w2s, form1099Rs, form1099Ints, form1099Necs },
          });
          expect(response.isError).not.toBe(true);
          const payload = parseJson(response);
          const blockers = payload.blockingReasons as Array<{ code: string; message: string; fieldPath?: string }>;
          const expectedCode = kind === "w2" ? "W2_STATE_MISSING" : "FORM_1099_STATE_MISSING";
          const expectedGroup =
            kind === "w2" ? "w2s" : kind === "1099-R" ? "form1099Rs" : kind === "1099-INT" ? "form1099Ints" : "form1099Necs";
          const blocker = blockers.find((b) => b.code === expectedCode);
          expect(blocker).toMatchObject({ code: expectedCode, fieldPath: `${expectedGroup}[${targetIndex}].state` });
          expect(blocker?.message).not.toContain("Review & Fix");
        },
      ),
      { numRuns: 24 },
    );
  });

  it("keeps PA-40 line 6 and 6-E upstream free of taxable-income and sanitizes Form 8582 fact labels consistently", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 3_000_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.constantFrom("6", "6-E"),
        (rentsCents, expensesCents, line) => {
          fc.pre(rentsCents !== expensesCents);
          const input = {
            taxYear: 2025,
            filingStatus: "single",
            state: "PA",
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
            scheduleEProperties: [
              { name: "SecretMapleDuplex", rentsReceivedCents: rentsCents, expensesCents, activeRentalParticipation: true },
            ],
          };
          const paRes = dispatchReasoningTool("taxharness_explain_line", { input, state: "PA", line });
          expect(paRes.isError).toBeUndefined();
          const pa = parseJson(paRes);
          const upstream = (pa.graph as { upstream: Array<{ line: string }> }).upstream;
          expect(upstream.some((u) => u.line === "taxable-income" || u.line === "11")).toBe(false);
          const paGiven = (pa.line as { given: Array<{ source: string }> }).given;
          expect(paGiven.some((g) => g.source.startsWith("input.scheduleEProperties"))).toBe(true);
        },
      ),
      { numRuns: 20 },
    );

    fc.assert(
      fc.property(fc.stringMatching(/^[A-Z][a-z]{4,10}House$/), (secretName) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 18_000_000, box2FedWithheldCents: 0 }],
          scheduleEProperties: [
            { name: secretName, rentsReceivedCents: 1_000_000, expensesCents: 3_500_000, activeRentalParticipation: true },
          ],
        };
        const res = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 8582", line: "11" });
        expect(res.isError).toBeUndefined();
        const payload = parseJson(res);
        const line = payload.line as { given: Array<{ label: string }>; steps: Array<{ statement: string }> };
        const facts = (payload.graph as { transitiveFacts: Array<{ label: string }> }).transitiveFacts;
        expect(JSON.stringify(line)).not.toContain(secretName);
        expect(JSON.stringify(facts)).not.toContain(secretName);
        expect(line.given.some((g) => g.label.includes("[redacted]"))).toBe(true);
        expect(line.steps.some((s) => s.statement.includes("[redacted]"))).toBe(true);
      }),
      { numRuns: 10 },
    );
  });

  it("adds a wildcard hint without growing tools/list budget and ranks specific W-2 suggestions above state", () => {
    const listedBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(resolveStdioTools(false)) }));
    expect(listedBytes).toBeLessThan(30_000);
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(compactBytes).toBeLessThanOrEqual(2_200);

    const wildcard = parseJson(dispatchTemplateCall({ fields: ["*"] }));
    expect(wildcard.fieldSchemas).toEqual({});
    expect(Array.isArray(wildcard.availableFields)).toBe(true);
    expect(String(wildcard.hint)).toContain("taxharness_template");
    expect(String(wildcard.hint)).toContain("w2s");

    fc.assert(
      fc.property(
        fc.constantFrom(["stateWagesCents", "box16StateWagesCents"], ["stateWithheldCents", "box17StateWithheldCents"]),
        ([badKey, expected]) => {
          const unknown = findUnknownKeys({
            taxYear: 2025,
            filingStatus: "single",
            state: "NC",
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 100_000, box2FedWithheldCents: 0, [badKey]: 100_000 }],
          });
          expect(unknown).toHaveLength(1);
          expect(unknown[0]?.suggestion).toBe(expected);
          expect(unknownKeyIssues(unknown)[0]?.message).toContain(`Did you mean "${expected}"?`);
        },
      ),
    );
  });

  it("excludes subjectToSeTax 1099-MISC rents from PA-40 line 6 and 6-E provenance", () => {
    fc.assert(
      fc.property(fc.constantFrom("6", "6-E"), fc.integer({ min: 100_000, max: 1_000_000 }), (line, cents) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "PA",
          form1099Miscs: [
            { id: "m0", owner: "primary", payer: "Biz", box1RentsCents: cents, subjectToSeTax: true },
            { id: "m1", owner: "primary", payer: "Rental", box1RentsCents: cents, subjectToSeTax: false },
          ],
        };
        const res = dispatchReasoningTool("taxharness_explain_line", { input, state: "PA", line });
        expect(res.isError).toBeUndefined();
        const given = (parseJson(res).line as { given: Array<{ source: string }> }).given.map((g) => g.source);
        expect(given).not.toContain("input.form1099Miscs[0]");
        expect(given).toContain("input.form1099Miscs[1]");
      }),
      { numRuns: 10 },
    );
  });

  it("keeps FORM_1040_LINE_5_PSO on 2026 MCP returns and empty attached sets", () => {
    const input = {
      taxYear: 2026 as const,
      filingStatus: "single" as const,
      state: "none" as const,
      roundingMode: "wholeDollar" as const,
      form1099Rs: [
        {
          id: "r1",
          owner: "primary" as const,
          payer: "Pension",
          box1GrossDistributionCents: 2_000_000,
          box2aTaxableAmountCents: 2_000_000,
          box7DistributionCode: "7",
          retiredPublicSafetyOfficer: true,
          publicSafetyHealthInsurancePremiumsCents: 200_000,
        },
      ],
    };
    const response = dispatchToolCall("taxharness_calculate", { input });
    expect(response.isError).not.toBe(true);
    const mcpCodes = (parseJson(response).manualSteps as Array<{ code: string }>).map((s) => s.code);
    expect(mcpCodes).toContain("FORM_1040_LINE_5_PSO");

    const result = calculateReturn(input);
    expect(familyFilingReadiness(input, result, new Set()).manualSteps.map((s) => s.code)).toContain("FORM_1040_LINE_5_PSO");
    expect(familyFilingReadiness(input, result, new Set(["f1040"])).manualSteps.map((s) => s.code)).not.toContain("FORM_1040_LINE_5_PSO");
  });
});
