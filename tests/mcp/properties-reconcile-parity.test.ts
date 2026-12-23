import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  buildFilingPlan,
  compareExternalAmount,
  DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  reconcileExternalTotals,
} from "../../src/export/index.js";
import { dispatchFilingToolCall, FILING_TOOLS } from "../../src/mcp/core/filing-tools.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040NetBalanceCents } from "../../src/tax/index.js";
import {
  compareCheckpoint,
  directionId,
  EXACT_SUMMARY_TOLERANCE_CENTS,
  ROUNDING_SUMMARY_TOLERANCE_CENTS,
  type SummaryCheckpoint,
  summaryCheckpoints,
} from "../../src/ui/review/external-summary.js";

const ReconcilePayloadSchema = z.object({
  matched: z.boolean(),
  exactMatched: z.boolean(),
  readyToSubmit: z.boolean(),
  toleranceCents: z.number().int(),
  federalDiffs: z.array(
    z.object({
      scope: z.string(),
      field: z.string(),
      taxHarnessCents: z.number().int(),
      externalCents: z.number().int(),
      diffCents: z.number().int(),
      exactMatch: z.boolean(),
      withinTolerance: z.boolean(),
    }),
  ),
  stateDiffs: z.array(
    z.object({
      scope: z.string(),
      field: z.string(),
      taxHarnessCents: z.number().int(),
      externalCents: z.number().int(),
      diffCents: z.number().int(),
      exactMatch: z.boolean(),
      withinTolerance: z.boolean(),
    }),
  ),
  likelyCauses: z.array(z.string()),
});

function formatDraftDollars(cents: number): string {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}${whole}.${rem}`;
}

function checkpointEntry(checkpoint: SummaryCheckpoint, externalCents: number): Record<string, string> {
  if (!checkpoint.isBalance) {
    return { [checkpoint.id]: formatDraftDollars(externalCents) };
  }
  return {
    [checkpoint.id]: formatDraftDollars(Math.abs(externalCents)),
    [directionId(checkpoint.id)]: externalCents < 0 ? "owed" : "refund",
  };
}

function callMcpReconcile(
  input: TaxReturnInputDraft,
  external: Record<string, unknown>,
  toleranceCents?: number,
): z.infer<typeof ReconcilePayloadSchema> {
  const args = toleranceCents === undefined ? { input, external } : { input, external, toleranceCents };
  const result = dispatchFilingToolCall("taxharness_reconcile_external", args);
  if (!result || result.isError) {
    throw new Error(`Unexpected MCP reconcile error: ${result?.content[0]?.text ?? "null"}`);
  }
  return ReconcilePayloadSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function independentOracle(taxHarnessCents: number, externalCents: number, toleranceCents: number, isBalance: boolean) {
  const diffCents = externalCents - taxHarnessCents;
  const signReversed = isBalance && ((taxHarnessCents > 0 && externalCents < 0) || (taxHarnessCents < 0 && externalCents > 0));
  const exactMatch = !signReversed && diffCents === 0;
  const withinTolerance = !signReversed && Math.abs(diffCents) <= toleranceCents;
  return { diffCents, signReversed, exactMatch, withinTolerance };
}

describe("external reconciliation parity between Workbench and MCP", () => {
  it("exports shared tolerance constants aligned with Workbench summary and MCP tool schema", () => {
    expect(EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS).toBe(0);
    expect(DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS).toBe(100);
    expect(MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS).toBe(100);
    expect(EXACT_SUMMARY_TOLERANCE_CENTS).toBe(EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS);
    expect(ROUNDING_SUMMARY_TOLERANCE_CENTS).toBe(DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS);

    const reconcileTool = FILING_TOOLS.find((tool) => tool.name === "taxharness_reconcile_external");
    if (!reconcileTool) throw new Error("Missing taxharness_reconcile_external tool definition");
    expect(reconcileTool.description).toContain("default 100");
    expect(reconcileTool.description).toContain("0 for exact");
  });

  it("matches independent arithmetic and sign-reversal oracle across compareExternalAmount and compareCheckpoint", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -500_000_00, max: 500_000_00 }),
        fc.integer({ min: -500, max: 500 }),
        fc.integer({ min: 0, max: MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS }),
        fc.boolean(),
        (taxHarnessCents, deltaCents, toleranceCents, isBalance) => {
          const externalCents = taxHarnessCents + deltaCents;
          const oracle = independentOracle(taxHarnessCents, externalCents, toleranceCents, isBalance);

          const shared = compareExternalAmount(taxHarnessCents, externalCents, toleranceCents, isBalance);
          expect(shared).toEqual(oracle);

          const checkpoint: SummaryCheckpoint = {
            id: isBalance ? "federal:balance" : "federal:tax",
            label: isBalance ? "Federal refund or amount owed" : "Federal total tax",
            taxHarnessCents,
            isBalance,
          };
          const ui = compareCheckpoint(checkpoint, checkpointEntry(checkpoint, externalCents), toleranceCents);
          expect(ui.status === "match" || ui.status === "within-tolerance" || ui.status === "differs").toBe(true);
          if (ui.status === "match" || ui.status === "within-tolerance" || ui.status === "differs") {
            expect(ui.diffCents).toBe(oracle.diffCents);
            expect(ui.exactMatch).toBe(oracle.exactMatch);
            expect(ui.withinTolerance).toBe(oracle.withinTolerance);
            const expectedStatus = oracle.exactMatch ? "match" : oracle.withinTolerance ? "within-tolerance" : "differs";
            expect(ui.status).toBe(expectedStatus);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("rejects small refund-vs-owed sign reversals even under $1 tolerance on both Workbench and MCP", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "FL",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 0 }],
    };
    const baseCalc = calculateReturn(input);
    const withheldForSmallRefund = sumSafeCents([baseCalc.federal.totalTaxCents, 40]);
    const smallRefundInput: TaxReturnInputDraft = {
      ...input,
      w2s: [
        { id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 50_000_00, box2FedWithheldCents: withheldForSmallRefund },
      ],
    };
    const calc = calculateReturn(smallRefundInput);
    const plan = buildFilingPlan(smallRefundInput, calc);
    const netBalance = form1040NetBalanceCents(calc.federal);
    expect(netBalance).toBe(40);

    const reversedExternalCents = -40;
    const balanceCheckpoint = summaryCheckpoints(plan).find((cp) => cp.id === "federal:balance");
    if (!balanceCheckpoint) throw new Error("Missing federal:balance checkpoint");

    const uiComparison = compareCheckpoint(
      balanceCheckpoint,
      checkpointEntry(balanceCheckpoint, reversedExternalCents),
      DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
    );
    expect(uiComparison).toMatchObject({ status: "differs", diffCents: -80, exactMatch: false, withinTolerance: false });

    const mcp = callMcpReconcile(
      smallRefundInput,
      {
        federal: {
          agiCents: calc.federal.agiCents,
          taxableIncomeCents: calc.federal.taxableIncomeCents,
          totalTaxCents: calc.federal.totalTaxCents,
          totalPaymentsCents: calc.federal.totalPaymentsCents,
          refundOrOwedCents: reversedExternalCents,
        },
      },
      DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
    );
    expect(mcp.matched).toBe(false);
    expect(mcp.exactMatched).toBe(false);
    expect(mcp.readyToSubmit).toBe(false);
    const balDiff = mcp.federalDiffs.find((d) => d.field === "refundOrOwedCents");
    expect(balDiff).toMatchObject({ diffCents: -80, exactMatch: false, withinTolerance: false });
  });

  it("compares the hand-worked line 37 amount, including the line 38 penalty, on both Workbench and MCP", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 150_000_00, box2FedWithheldCents: 5_000_00 }],
      form2210: {
        priorYearTaxCents: 20_000_00,
        priorYearAgiCents: 120_000_00,
        penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
      },
    };
    const line24Cents = 25_067_00;
    const line38Cents = 698_00;
    const line37Cents = line24Cents - 5_000_00 + line38Cents;
    const balance = summaryCheckpoints(buildFilingPlan(input, calculateReturn(input))).find((cp) => cp.id === "federal:balance");
    if (!balance) throw new Error("Missing federal:balance checkpoint");

    for (const [owedCents, matches] of [
      [line37Cents, true],
      [line37Cents - line38Cents, false],
    ] as const) {
      expect(compareCheckpoint(balance, checkpointEntry(balance, -owedCents)).status).toBe(matches ? "match" : "differs");
      const federal = { agiCents: 150_000_00, taxableIncomeCents: 134_250_00, totalTaxCents: line24Cents, refundOrOwedCents: -owedCents };
      expect(callMcpReconcile(input, { federal }, 0)).toMatchObject({ matched: matches, exactMatched: matches });
    }
  });

  it("agrees on federal + state totals, Form 1040 Line 38 penalty, tolerance modes, and blocking verdicts across randomized returns", () => {
    const scenarioArb = fc.record({
      wagesCents: fc.integer({ min: 25_000_00, max: 180_000_00 }).map((n) => Math.trunc(n / 100) * 100),
      withheldRatio: fc.double({ min: 0.04, max: 0.25, noNaN: true }),
      stateMode: fc.constantFrom<"FL" | "NC" | "CA" | "NY+NC">("FL", "NC", "CA", "NY+NC"),
      withPenalty: fc.boolean(),
      blockedDraft: fc.boolean(),
      taxPerturbCents: fc.constantFrom(0, 1, -75, 100, 101, -250),
    });

    fc.assert(
      fc.property(scenarioArb, ({ wagesCents, withheldRatio, stateMode, withPenalty, blockedDraft, taxPerturbCents }) => {
        const fedWithheldCents = Math.trunc((wagesCents * withheldRatio) / 100) * 100;
        const primaryState: StateCode = stateMode === "NY+NC" ? "NC" : stateMode;
        const stateWithheld = Math.trunc((wagesCents * 0.04) / 100) * 100;
        const w2State = blockedDraft ? "" : stateMode === "NY+NC" ? "NY" : stateMode;
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: primaryState,
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Parity Corp",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: withPenalty ? 200_000 : fedWithheldCents,
              ...(stateMode !== "FL"
                ? { state: w2State, box16StateWagesCents: wagesCents, box17StateWithheldCents: stateWithheld }
                : blockedDraft
                  ? { ownerUncertain: true }
                  : {}),
            },
          ],
          ...(stateMode === "NY+NC"
            ? {
                partYearStates: [
                  { state: "NY", residency: "part_year", residentDays: 180, apportionmentRatio: 0.5 },
                  { state: "NC", residency: "part_year", residentDays: 185, apportionmentRatio: 0.5 },
                ],
              }
            : {}),
          ...(withPenalty
            ? {
                form2210: {
                  priorYearTaxCents: 20_000_00,
                  priorYearAgiCents: 120_000_00,
                  penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
                },
              }
            : {}),
        };

        const calc = calculateReturn(input);
        const plan = buildFilingPlan(input, calc);
        const checkpoints = summaryCheckpoints(plan);

        const expectedFedBalance = form1040NetBalanceCents(calc.federal);
        expect(checkpoints.find((cp) => cp.id === "federal:balance")?.taxHarnessCents).toBe(expectedFedBalance);
        expect(checkpoints.find((cp) => cp.id === "federal:tax")?.taxHarnessCents).toBe(calc.federal.totalTaxCents);
        expect(checkpoints.find((cp) => cp.id === "federal:agi")?.taxHarnessCents).toBe(calc.federal.agiCents);
        expect(checkpoints.find((cp) => cp.id === "federal:payments")?.taxHarnessCents).toBe(calc.federal.totalPaymentsCents);

        const calculatedStates = plan.expectedTotals.states.filter((s) => s.status === "calculated");
        const externalStates = calculatedStates.map((s) => ({
          code: s.code,
          totalTaxCents: s.totalTaxCents,
          refundOrOwedCents: s.refundOrOwedCents,
        }));
        const external = {
          federal: {
            agiCents: calc.federal.agiCents,
            taxableIncomeCents: calc.federal.taxableIncomeCents,
            totalTaxCents: sumSafeCents([calc.federal.totalTaxCents, taxPerturbCents]),
            totalPaymentsCents: calc.federal.totalPaymentsCents,
            refundOrOwedCents: expectedFedBalance,
          },
          ...(externalStates.length > 0 ? { states: externalStates } : {}),
        };

        const uiValues: Record<string, string> = {};
        for (const cp of checkpoints) {
          const extVal = cp.id === "federal:tax" ? sumSafeCents([cp.taxHarnessCents, taxPerturbCents]) : cp.taxHarnessCents;
          Object.assign(uiValues, checkpointEntry(cp, extVal));
        }

        for (const toleranceCents of [EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS, DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS]) {
          const uiCompared = checkpoints.map((cp) => compareCheckpoint(cp, uiValues, toleranceCents));
          const uiAllMatched = uiCompared.every((c) => c.status === "match" || c.status === "within-tolerance");
          const uiAllExact = uiCompared.every((c) => c.status === "match");
          const uiReadyToSubmit = uiAllMatched && plan.readyToFile;

          const mcp = callMcpReconcile(input, external, toleranceCents);
          const direct = reconcileExternalTotals(input, calc, external, toleranceCents);

          expect(mcp.toleranceCents).toBe(toleranceCents);
          expect(mcp.matched).toBe(uiAllMatched);
          expect(mcp.exactMatched).toBe(uiAllExact);
          expect(mcp.readyToSubmit).toBe(uiReadyToSubmit);
          expect(direct.matched).toBe(mcp.matched);
          expect(direct.exactMatched).toBe(mcp.exactMatched);
          expect(direct.readyToSubmit).toBe(mcp.readyToSubmit);

          if (blockedDraft) {
            expect(plan.readyToFile).toBe(false);
            expect(mcp.readyToSubmit).toBe(false);
          }
        }

        const mcpDefault = callMcpReconcile(input, external);
        expect(mcpDefault.toleranceCents).toBe(DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS);
        expect(mcpDefault.matched).toBe(Math.abs(taxPerturbCents) <= DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS);
        expect(mcpDefault.exactMatched).toBe(taxPerturbCents === 0);
      }),
      { numRuns: 35 },
    );
  });
});
