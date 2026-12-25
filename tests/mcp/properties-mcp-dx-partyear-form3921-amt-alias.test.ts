import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { STATE_SUPERSEDED_BY_PART_YEAR_CODE } from "../../src/mcp/core/input-diagnostics.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { EXTRACTION_RECORDS_GUIDE_URI, readMcpResource } from "../../src/mcp/core/resources.js";
import { dispatchToolCall, MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { LOCAL_SUBMIT_EXTRACTION_TOOL } from "../../src/mcp/submit/definition.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { WORKSPACE_TOOLS } from "../../src/mcp/workspace/defs.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { d } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";

const JsonRecord = z.record(z.string(), z.unknown());
const NOW = () => "2026-04-01T12:00:00.000Z";
const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-mcp-dx-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function parsePayload<T>(result: McpToolCallResult): T {
  const text = result.content[0]?.text;
  if (typeof text !== "string") throw new Error("Missing tool response text");
  return JSON.parse(text) as T;
}

function independentIsoBargainElementCents(exerciseMicros: number, fmvMicros: number, shares: number): number {
  const spreadMicros = BigInt(fmvMicros) - BigInt(exerciseMicros);
  if (spreadMicros <= 0n || shares <= 0) return 0;
  const totalMicros = spreadMicros * BigInt(shares);
  return Number((totalMicros + 5_000n) / 10_000n);
}

const CLEAN_STATES = ["NC", "MA", "CO", "UT", "PA", "MI"] as const;

describe("MCP DX: partYearStates vs state clarity and non-blocking guardrail", () => {
  it("documents partYearStates superseding full-year state in JSON schema and MCP tool definitions", () => {
    const schemaRes = readMcpResource("taxharness://schema/tax-return-input", true);
    expect(schemaRes.ok).toBe(true);
    if (!schemaRes.ok) return;
    const schema = JsonRecord.parse(JSON.parse(schemaRes.content.text));
    const props = JsonRecord.parse(schema.properties);
    const stateDesc = z.object({ description: z.string() }).parse(props.state).description;
    const partYearProp = JsonRecord.parse(props.partYearStates);
    const partYearDesc = z.object({ description: z.string() }).parse(partYearProp).description;
    expect(stateDesc).toMatch(/ignored when partYearStates is set/i);
    expect(partYearDesc).toMatch(/replaces full-year state/i);

    const itemProps = JsonRecord.parse(JsonRecord.parse(partYearProp.items).properties);
    expect(z.object({ description: z.string() }).parse(itemProps.residency).description).toContain("full_year");
    expect(z.object({ description: z.string() }).parse(itemProps.apportionmentRatio).description).toContain("full_year");

    for (const toolName of ["taxharness_validate", "taxharness_calculate"]) {
      const tool = MCP_TOOLS.find((entry) => entry.name === toolName);
      expect(tool?.name).toBe(toolName);
      const inputProps = JsonRecord.parse(JsonRecord.parse(JsonRecord.parse(tool?.inputSchema.properties).input).properties);
      expect(z.object({ description: z.string() }).parse(inputProps.state).description).toContain("partYearStates");
      expect(z.object({ description: z.string() }).parse(inputProps.partYearStates).description).toMatch(/replaces state/i);
    }

    const openTool = WORKSPACE_TOOLS.find((entry) => entry.name === "taxharness_workspace_open");
    const openProps = JsonRecord.parse(openTool?.inputSchema.properties);
    expect(z.object({ description: z.string() }).parse(openProps.state).description).toContain("partYearStates");
    expect(z.object({ description: z.string() }).parse(openProps.partYearStates).description).toMatch(/replaces state/i);
    expect(warningReadinessPolicy(STATE_SUPERSEDED_BY_PART_YEAR_CODE)?.disposition).toBe("advisory");
  });

  it("surfaces a non-blocking advisory warning and validation hint when partYearStates omits a non-none state", async () => {
    const distinctPair = fc.tuple(fc.constantFrom(...CLEAN_STATES), fc.constantFrom(...CLEAN_STATES)).filter(([home, py]) => home !== py);

    fc.assert(
      fc.property(distinctPair, fc.integer({ min: 40_000, max: 180_000 }), ([homeState, partYearState], wageDollars) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          state: homeState,
          partYearStates: [{ state: partYearState, residency: "part_year", apportionmentRatio: 0.5 }],
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Remote Corp",
              state: partYearState,
              box1WagesCents: d(wageDollars),
              box2FedWithheldCents: d(Math.floor(wageDollars * 0.15)),
              box16StateWagesCents: d(Math.floor(wageDollars * 0.5)),
              box17StateWithheldCents: d(Math.floor(wageDollars * 0.02)),
            },
          ],
        };

        const validated = parsePayload<{ ok: boolean; hints: string[]; filingReadiness: string; blockingReasons: Array<{ code: string }> }>(
          dispatchToolCall("taxharness_validate", { input }),
        );
        expect(validated.ok).toBe(true);
        expect(validated.hints.some((hint) => hint.includes(homeState) && hint.includes(partYearState) && /replaces/i.test(hint))).toBe(
          true,
        );
        expect(validated.blockingReasons.some((reason) => reason.code === STATE_SUPERSEDED_BY_PART_YEAR_CODE)).toBe(false);

        const calculated = parsePayload<{
          states: Array<{ code: string }>;
          warnings: Array<{ code: string; message: string }>;
          invariants: Array<{ code: string }>;
          filingReadiness: string;
          blockingReasons: Array<{ code: string }>;
        }>(dispatchToolCall("taxharness_calculate", { input }));
        expect(calculated.states.map((s) => s.code)).toEqual([partYearState]);
        expect(calculated.invariants).toEqual([]);
        const advisory = calculated.warnings.find((w) => w.code === STATE_SUPERSEDED_BY_PART_YEAR_CODE);
        expect(advisory?.code).toBe(STATE_SUPERSEDED_BY_PART_YEAR_CODE);
        expect(advisory?.message).toContain(homeState);
        expect(advisory?.message).toContain(partYearState);
        expect(calculated.blockingReasons.some((reason) => reason.code === STATE_SUPERSEDED_BY_PART_YEAR_CODE)).toBe(false);
        const noneStateCalc = parsePayload<{
          warnings: Array<{ code: string }>;
          filingReadiness: string;
          blockingReasons: Array<{ code: string }>;
        }>(dispatchToolCall("taxharness_calculate", { input: { ...input, state: "none" } }));
        expect(noneStateCalc.warnings.map((w) => w.code)).not.toContain(STATE_SUPERSEDED_BY_PART_YEAR_CODE);
        expect(calculated.filingReadiness).toBe(noneStateCalc.filingReadiness);
        expect(calculated.blockingReasons).toEqual(noneStateCalc.blockingReasons);

        const alignedInput: TaxReturnInputDraft = {
          ...input,
          partYearStates: [
            { state: homeState, residency: "part_year", apportionmentRatio: 0.5 },
            { state: partYearState, residency: "part_year", apportionmentRatio: 0.5 },
          ],
        };
        const alignedCalc = parsePayload<{ warnings: Array<{ code: string }>; states: Array<{ code: string }> }>(
          dispatchToolCall("taxharness_calculate", { input: alignedInput }),
        );
        expect(alignedCalc.states.map((s) => s.code).sort()).toEqual([homeState, partYearState].sort());
        expect(alignedCalc.warnings.map((w) => w.code)).not.toContain(STATE_SUPERSEDED_BY_PART_YEAR_CODE);
      }),
      { numRuns: 15 },
    );

    const withHomeW2: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      state: "CA",
      partYearStates: [{ state: "NC", residency: "part_year", apportionmentRatio: 0.5 }],
      w2s: [
        {
          id: "w2-ca",
          owner: "primary",
          employer: "West Corp",
          state: "CA",
          box1WagesCents: d(85_000),
          box2FedWithheldCents: d(10_000),
          box16StateWagesCents: d(85_000),
          box17StateWithheldCents: d(4_000),
        },
      ],
    };
    const homeW2Calc = parsePayload<{ warnings: Array<{ code: string }> }>(dispatchToolCall("taxharness_calculate", { input: withHomeW2 }));
    const codes = homeW2Calc.warnings.map((w) => w.code);
    expect(codes).toContain("STATE_NOT_IN_PART_YEAR_STATES");
    expect(codes).not.toContain(STATE_SUPERSEDED_BY_PART_YEAR_CODE);

    const root = tempRoot();
    const openWithoutState = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "py-only",
        taxYear: 2025,
        filingStatus: "single",
        partYearStates: [
          { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
          { state: "MA", residency: "part_year", apportionmentRatio: 0.5 },
        ],
      },
      { root, now: NOW },
    );
    expect(openWithoutState.isError).toBeUndefined();
    const pyOnlyPayload = parsePayload<{ warnings: Array<{ code: string }> }>(openWithoutState);
    expect(pyOnlyPayload.warnings.map((w) => w.code)).not.toContain(STATE_SUPERSEDED_BY_PART_YEAR_CODE);

    const openWithSupersededState = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      {
        workspace: "py-superseded",
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.5 }],
      },
      { root, now: NOW },
    );
    expect(openWithSupersededState.isError).toBeUndefined();
    const supersededPayload = parsePayload<{ warnings: Array<{ code: string }> }>(openWithSupersededState);
    expect(supersededPayload.warnings.map((w) => w.code)).toContain(STATE_SUPERSEDED_BY_PART_YEAR_CODE);
  });
});

describe("MCP DX: form3921s schema descriptions, unknown-key hint, and validation errors", () => {
  it("documents form3921s and isoExercises units and ISO AMT semantics across schema, guide, and submit tool", () => {
    const schemaRes = readMcpResource("taxharness://schema/tax-return-input", true);
    expect(schemaRes.ok).toBe(true);
    if (!schemaRes.ok) return;
    const schema = JsonRecord.parse(JSON.parse(schemaRes.content.text));
    const props = JsonRecord.parse(schema.properties);
    const isoBargainDesc = z.object({ description: z.string() }).parse(props.isoBargainElementCents).description;
    expect(isoBargainDesc).toContain("Form 6251");
    expect(isoBargainDesc).toContain("integer cents");

    const isoExercisesProp = JsonRecord.parse(props.isoExercises);
    const isoExercisesDesc = z.object({ description: z.string() }).parse(isoExercisesProp).description;
    expect(isoExercisesDesc).toContain("form3921s");
    expect(isoExercisesDesc).toContain("1000000");
    expect(isoExercisesDesc).toContain("Form 6251");

    const itemProps = JsonRecord.parse(JsonRecord.parse(isoExercisesProp.items).properties);
    expect(z.object({ description: z.string() }).parse(itemProps.exercisePricePerShareMicros).description).toContain("1000000");
    expect(z.object({ description: z.string() }).parse(itemProps.fmvPerShareAtExerciseMicros).description).toContain("1000000");
    expect(z.object({ description: z.string() }).parse(itemProps.sharesTransferred).description).toMatch(/share count/i);
    expect(z.object({ description: z.string() }).parse(itemProps.bargainElementCents).description).toContain("integer cents");

    const guide = readMcpResource(EXTRACTION_RECORDS_GUIDE_URI, true);
    expect(guide.ok).toBe(true);
    if (!guide.ok) return;
    expect(guide.content.text).toContain("### `form3921s`");
    expect(guide.content.text).toContain("exercisePricePerShareMicros");
    expect(guide.content.text).toContain("sharesTransferred");
    expect(guide.content.text).toContain("Form 6251");

    const docItemProps = JsonRecord.parse(
      JsonRecord.parse(JsonRecord.parse(LOCAL_SUBMIT_EXTRACTION_TOOL.inputSchema.properties).documents).items,
    );
    const f3921Schema = JsonRecord.parse(JsonRecord.parse(docItemProps.properties).form3921s);
    const f3921Desc = z.object({ description: z.string() }).parse(f3921Schema).description;
    expect(f3921Desc).toContain("exercisePricePerShareMicros");
    expect(f3921Desc).toContain("1000000");
    expect(f3921Desc).toContain("sharesTransferred");

    const unknownRes = parsePayload<{ ok: boolean; issues: Array<{ path: string; message: string }> }>(
      dispatchToolCall("taxharness_validate", { input: { taxYear: 2025, filingStatus: "single", state: "none", form3921s: [] } }),
    );
    expect(unknownRes.ok).toBe(false);
    const unknownMsg = unknownRes.issues[0]?.message ?? "";
    expect(unknownMsg).toContain('"isoExercises"');
    expect(unknownMsg).toContain("id");
    expect(unknownMsg).toContain("bargainElementCents");
    expect(unknownMsg).toContain("taxharness_submit_extraction");

    const followedIsoHint = parsePayload<{ ok: boolean; issues: unknown[] }>(
      dispatchToolCall("taxharness_validate", {
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          isoExercises: [
            {
              id: "iso-1",
              corporation: "Example Tech",
              exercisePricePerShareMicros: 10_000_000,
              fmvPerShareAtExerciseMicros: 50_000_000,
              sharesTransferred: 100,
              bargainElementCents: 400_000,
            },
          ],
        },
      }),
    );
    expect(followedIsoHint.ok).toBe(true);
    expect(followedIsoHint.issues).toEqual([]);
  });

  it("imports valid form3921s matching an independent BigInt oracle and gives actionable field/unit hints on bad rows", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1_000_000, max: 40_000_000 }),
        fc.integer({ min: 0, max: 60_000_000 }),
        fc.integer({ min: 1, max: 5_000 }),
        async (exerciseMicros, spreadMicros, shares) => {
          const fmvMicros = exerciseMicros + spreadMicros;
          const expectedCents = independentIsoBargainElementCents(exerciseMicros, fmvMicros, shares);
          const res = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            documents: [
              {
                form3921s: [
                  {
                    id: "iso-prop",
                    corporation: "Example Tech",
                    dateGranted: "2021-01-15",
                    dateExercised: "2025-02-15",
                    exercisePricePerShareMicros: exerciseMicros,
                    fmvPerShareAtExerciseMicros: fmvMicros,
                    sharesTransferred: shares,
                  },
                ],
              },
            ],
          });
          expect(res.isError).toBeUndefined();
          const payload = parsePayload<{ appliedCount: number; needs_review: unknown[]; draft: unknown }>(res);
          expect(payload.needs_review).toEqual([]);
          expect(payload.appliedCount).toBe(1);
          const draft = TaxReturnInputSchema.parse(payload.draft);
          expect(draft.isoBargainElementCents).toBe(expectedCents);
          expect(draft.isoExercises?.[0]?.bargainElementCents).toBe(expectedCents);
        },
      ),
      { numRuns: 15 },
    );

    const badEngineRow = parsePayload<{ appliedCount: number; needs_review: Array<{ code: string; message: string; path?: string }> }>(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [
          { form3921s: [{ payer: "Example Tech", exercisePricePerShareCents: 1_000, fmvPerShareAtExerciseCents: 5_000, shares: 100 }] },
        ],
      }),
    );
    expect(badEngineRow.appliedCount).toBe(0);
    const engineFinding = badEngineRow.needs_review.find((item) => item.code === "schema_validation");
    expect(engineFinding?.path).toBe("form3921s[0]");
    expect(engineFinding?.message).toContain("corporation");
    expect(engineFinding?.message).toContain("exercisePricePerShareMicros");
    expect(engineFinding?.message).toContain("1000000");
    expect(engineFinding?.message).toContain("sharesTransferred");
    expect(engineFinding?.message).toContain("Form 6251");
    expect(engineFinding?.message).not.toContain('e.g. "100"');

    const engineHintPayload = parsePayload<{ appliedCount: number; needs_review: unknown[]; draft: unknown }>(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [
          {
            form3921s: [
              {
                corporation: "Example Tech",
                exercisePricePerShareMicros: 10_000_000,
                fmvPerShareAtExerciseMicros: 50_000_000,
                sharesTransferred: 100,
              },
            ],
          },
        ],
      }),
    );
    expect(engineHintPayload.needs_review).toEqual([]);
    expect(engineHintPayload.appliedCount).toBe(1);
    expect(TaxReturnInputSchema.parse(engineHintPayload.draft).isoBargainElementCents).toBe(400_000);

    const badNativeRow = parsePayload<{ appliedCount: number; needs_review: Array<{ code: string; message: string; path?: string }> }>(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [
          {
            form3921s: [
              { corporation: "Example Tech", exercisePricePerShare: "10.00", fmvPerShareAtExercise: "50.00", sharesTransferred: 100 },
            ],
          },
        ],
      }),
    );
    expect(badNativeRow.appliedCount).toBe(0);
    const nativeFinding = badNativeRow.needs_review.find((item) => item.code === "schema_validation");
    expect(nativeFinding?.path).toBe("form3921s[0]");
    expect(nativeFinding?.message).toContain("payerOrEmployerName");
    expect(nativeFinding?.message).toContain("exercisePricePerShare");
    expect(nativeFinding?.message).toContain('e.g. "100"');

    const nativeHintPayload = parsePayload<{ appliedCount: number; needs_review: unknown[]; draft: unknown }>(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [
          {
            form3921s: [
              {
                payerOrEmployerName: "Example Tech",
                exercisePricePerShare: "10.00",
                fmvPerShareAtExercise: "50.00",
                sharesTransferred: "100",
              },
            ],
          },
        ],
      }),
    );
    expect(nativeHintPayload.needs_review).toEqual([]);
    expect(nativeHintPayload.appliedCount).toBe(1);
    expect(TaxReturnInputSchema.parse(nativeHintPayload.draft).isoBargainElementCents).toBe(400_000);
  });
});

describe("MCP DX: taxharness_explain_line Form 1040 line 17 AMT alias", () => {
  type ExplainPayload = {
    line: { form: string; line: string; label: string; amountCents: number; steps: Array<{ citation: string }> };
    note?: string;
    graph?: { upstream: Array<{ form: string; line: string }>; transitiveFacts: Array<{ source: string }> };
  };

  function explain(args: Record<string, unknown>): ExplainPayload {
    const res = dispatchReasoningTool("taxharness_explain_line", args);
    expect(res.isError).toBeUndefined();
    return parsePayload<ExplainPayload>(res);
  }

  function singleReturn(
    wageDollars: number,
    extra: Partial<TaxReturnInputDraft> = {},
    taxYear: TaxReturnInputDraft["taxYear"] = 2025,
  ): TaxReturnInputDraft {
    return {
      taxYear,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: d(wageDollars),
          box2FedWithheldCents: d(Math.floor(wageDollars * 0.15)),
        },
      ],
      ...extra,
    };
  }

  it("resolves 17, 1040.17, line17, Form 1040 line 17, and amt to AMT / Form 6251 / Schedule 2 Part I across positive and zero AMT returns", () => {
    const aliases = ["17", "1040.17", "line17", "line 17", "Form 1040 line 17", "amt", "AMT"] as const;

    fc.assert(
      fc.property(fc.integer({ min: 150_000, max: 350_000 }), fc.integer({ min: 150_000, max: 400_000 }), (wageDollars, isoDollars) => {
        const input = singleReturn(wageDollars, { isoBargainElementCents: d(isoDollars) });
        const expectedAmt = calculateReturn(TaxReturnInputSchema.parse(input)).federal.amtCents;
        expect(expectedAmt).toBeGreaterThan(0);

        for (const alias of aliases) {
          const out = explain({ input, line: alias });
          expect(out.line.amountCents, alias).toBe(expectedAmt);
          expect(out.line.form, alias).toBe("Form 6251");
          expect(out.line.line, alias).toBe("11");
          expect(out.note, alias).toMatch(/Form 1040 line 17/);
          expect(out.graph?.upstream.some((u) => u.form === "Form 6251" && u.line === "9")).toBe(true);
          expect(out.graph?.transitiveFacts.some((f) => f.source === "input.isoBargainElementCents")).toBe(true);
        }

        const sched2Amt = explain({ input, line: "amt", form: "Schedule 2" });
        expect(sched2Amt.line.form).toBe("Schedule 2");
        expect(sched2Amt.line.line).toBe("2");
        expect(sched2Amt.line.amountCents).toBe(expectedAmt);
      }),
      { numRuns: 10 },
    );

    const zeroAmtNoForm6251 = singleReturn(85_000);
    for (const alias of ["17", "1040.17", "line17", "amt"] as const) {
      const out = explain({ input: zeroAmtNoForm6251, line: alias });
      expect(out.line.amountCents, alias).toBe(0);
      expect(out.line.steps[0]?.citation, alias).toContain("Form 6251");
      expect(out.note, alias).toContain("Form 1040 line 17");
    }

    const zeroAmtWithForm6251 = singleReturn(85_000, { isoBargainElementCents: d(5_000) });
    const zero6251Calc = calculateReturn(TaxReturnInputSchema.parse(zeroAmtWithForm6251));
    expect(zero6251Calc.federal.amtCents).toBe(0);
    for (const alias of ["17", "1040.17", "line17", "amt"] as const) {
      const out = explain({ input: zeroAmtWithForm6251, line: alias });
      expect(out.line.amountCents, alias).toBe(0);
      expect(out.line.form, alias).toBe("Form 6251");
      expect(out.line.line, alias).toBe("11");
    }
  });

  it("disambiguates itemized Schedule A line 17 from Form 1040 line 17 and sums AMT + excess APTC repayment on line 17", () => {
    const itemizedWithAmt = singleReturn(220_000, {
      scheduleA: { mortgageInterestCents: d(25_000), stateAndLocalTaxesCents: d(15_000), charitableCashCents: d(10_000) },
      isoBargainElementCents: d(250_000),
    });
    const calcItemized = calculateReturn(TaxReturnInputSchema.parse(itemizedWithAmt));
    expect(calcItemized.federal.deductionUsed).toBe("itemized");
    expect(calcItemized.federal.amtCents).toBeGreaterThan(0);

    for (const args of [
      { input: itemizedWithAmt, line: "1040.17" },
      { input: itemizedWithAmt, line: "17", form: "Form 1040" },
      { input: itemizedWithAmt, line: "17", form: "1040" },
      { input: itemizedWithAmt, line: "amt" },
    ]) {
      const out = explain(args);
      expect(out.line.form).toBe("Form 6251");
      expect(out.line.amountCents).toBe(calcItemized.federal.amtCents);
    }

    const schedA = explain({ input: itemizedWithAmt, line: "17", form: "Schedule A" });
    expect(schedA.line.form).toBe("Schedule A");
    expect(schedA.line.line).toBe("17");
    expect(schedA.line.amountCents).toBe(calcItemized.federal.deductionCents);
    expect(schedA.note).toBeUndefined();

    const bare17 = explain({ input: itemizedWithAmt, line: "17" });
    expect(bare17.line.form).toBe("Schedule A");
    expect(bare17.note).toContain("1040.17");
    expect(bare17.note).toContain("amt");

    const amtAndAptc = singleReturn(200_000, {
      isoBargainElementCents: d(250_000),
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: d(6_000), slcspCents: d(6_000), aptcCents: d(4_000) } },
    });
    const calcCombined = calculateReturn(TaxReturnInputSchema.parse(amtAndAptc));
    expect(calcCombined.federal.amtCents).toBeGreaterThan(0);
    expect(calcCombined.federal.excessAptcRepaymentCents).toBeGreaterThan(0);

    const combined17 = explain({ input: amtAndAptc, line: "1040.17" });
    expect(combined17.line.form).toBe("Form 1040");
    expect(combined17.line.line).toBe("17");
    expect(combined17.line.amountCents).toBe(calcCombined.federal.amtCents + calcCombined.federal.excessAptcRepaymentCents);
    expect(combined17.graph?.upstream.some((u) => u.form === "Form 6251" && u.line === "11")).toBe(true);
    expect(combined17.graph?.upstream.some((u) => u.form === "Schedule 2" && u.line === "1a")).toBe(true);

    const amtOnly = explain({ input: amtAndAptc, line: "amt" });
    expect(amtOnly.line.form).toBe("Form 6251");
    expect(amtOnly.line.amountCents).toBe(calcCombined.federal.amtCents);
  });

  it("uses tax-year-aware Schedule 2 Part I lines for 2022-2023 vs 2024+ and honors explicit form: Schedule 2 on $0 AMT", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      const expectedAmtLine = taxYear <= 2023 ? "1" : "2";
      const expectedAptcLine = taxYear <= 2023 ? "2" : "1a";
      const amtInput = singleReturn(200_000, { isoBargainElementCents: d(250_000) }, taxYear);
      const expectedAmt = calculateReturn(TaxReturnInputSchema.parse(amtInput)).federal.amtCents;
      expect(expectedAmt, String(taxYear)).toBeGreaterThan(0);

      const sched2Pos = explain({ input: amtInput, line: "amt", form: "Schedule 2" });
      expect(sched2Pos.line.form, String(taxYear)).toBe("Schedule 2");
      expect(sched2Pos.line.line, String(taxYear)).toBe(expectedAmtLine);
      expect(sched2Pos.line.amountCents, String(taxYear)).toBe(expectedAmt);
      expect(sched2Pos.note, String(taxYear)).toContain(`Schedule 2 line ${expectedAmtLine}`);

      const bareAmt = explain({ input: amtInput, line: "amt" });
      expect(bareAmt.line.steps[0]?.citation, String(taxYear)).toContain(`Schedule 2 line ${expectedAmtLine}`);
      expect(bareAmt.note, String(taxYear)).toContain(`Schedule 2 line ${expectedAmtLine}`);

      const zeroWages = singleReturn(85_000, {}, taxYear);
      for (const formAlias of ["Schedule 2", "Sch 2"] as const) {
        const sched2Zero = explain({ input: zeroWages, line: "amt", form: formAlias });
        expect(sched2Zero.line.form, `${taxYear} ${formAlias}`).toBe("Schedule 2");
        expect(sched2Zero.line.line, `${taxYear} ${formAlias}`).toBe(expectedAmtLine);
        expect(sched2Zero.line.amountCents, `${taxYear} ${formAlias}`).toBe(0);
        expect(sched2Zero.line.steps[0]?.citation, `${taxYear} ${formAlias}`).toContain("Form 6251 line 11");
        expect(sched2Zero.line.steps[0]?.citation, `${taxYear} ${formAlias}`).toContain(`Schedule 2 line ${expectedAmtLine}`);
      }

      const zeroWith6251 = explain({ input: { ...zeroWages, isoBargainElementCents: d(5_000) }, line: "amt", form: "Schedule 2" });
      expect(zeroWith6251.line.form, String(taxYear)).toBe("Schedule 2");
      expect(zeroWith6251.line.line, String(taxYear)).toBe(expectedAmtLine);
      expect(zeroWith6251.line.amountCents, String(taxYear)).toBe(0);
      expect(zeroWith6251.graph?.upstream.some((u) => u.form === "Form 6251" && u.line === "11")).toBe(true);

      const combinedInput = singleReturn(
        200_000,
        {
          isoBargainElementCents: d(250_000),
          form8962: { familySize: 1, annual: { enrollmentPremiumsCents: d(6_000), slcspCents: d(6_000), aptcCents: d(4_000) } },
        },
        taxYear,
      );
      const combinedCalc = calculateReturn(TaxReturnInputSchema.parse(combinedInput)).federal;
      const combined17 = explain({ input: combinedInput, line: "1040.17" });
      expect(combined17.line.amountCents, String(taxYear)).toBe(combinedCalc.amtCents + combinedCalc.excessAptcRepaymentCents);
      expect(combined17.graph?.upstream.some((u) => u.form === "Schedule 2" && u.line === expectedAptcLine)).toBe(true);
      expect(combined17.note, String(taxYear)).toContain(`Schedule 2 line ${expectedAmtLine}`);
      expect(combined17.note, String(taxYear)).toContain(`Schedule 2 line ${expectedAptcLine}`);
    }
  });
});
