import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mcpReturnWarnings } from "../../src/mcp/core/input-diagnostics.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const SUPERSESSION_CODE = "STATE_SUPERSEDED_BY_PART_YEAR_STATES";

const STATES = ["CA", "NY", "IL", "NC", "GA", "PA", "OH", "CO", "WA", "TX", "FL"] as const;
const CODED_RETURN_TOOLS = ["taxharness_calculate", "taxharness_transfer_sheet", "taxharness_txf", "taxharness_filing_plan"] as const;

function payloadOf(result: ReturnType<typeof dispatchToolCall>): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function warningCodesOf(result: ReturnType<typeof dispatchToolCall>): string[] {
  const payload = payloadOf(result);
  const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
  return warnings
    .filter((entry): entry is { code: string } => typeof entry === "object" && entry !== null && typeof entry.code === "string")
    .map((entry) => entry.code);
}

function readyInput(overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
    ...overrides,
  };
}

describe("MCP export state supersession warning", () => {
  it("reproduces STATE_SUPERSEDED_BY_PART_YEAR_STATES on transfer sheet and TXF when state and partYearStates disagree", () => {
    const input = readyInput({ state: "CA", partYearStates: [{ state: "NY", residency: "full_year", stateSourceIncomeCents: 9_000_000 }] });
    for (const toolName of CODED_RETURN_TOOLS) {
      const result = dispatchToolCall(toolName, { input });
      expect(result.isError).not.toBe(true);
      expect(warningCodesOf(result), toolName).toContain(SUPERSESSION_CODE);
    }
  });

  it("emits STATE_SUPERSEDED_BY_PART_YEAR_STATES consistently across calculate, transfer sheet, TXF, and filing plan", () => {
    const distinctStatePairArb = fc
      .tuple(fc.constantFrom(...STATES), fc.constantFrom(...STATES), fc.constantFrom("full_year" as const, "part_year" as const))
      .filter(([fullYearState, partYearState]) => fullYearState !== partYearState);

    fc.assert(
      fc.property(distinctStatePairArb, ([fullYearState, partYearState, residency]) => {
        const input = readyInput({
          state: fullYearState,
          partYearStates: [{ state: partYearState, residency, stateSourceIncomeCents: 9_000_000 }],
        });
        for (const toolName of CODED_RETURN_TOOLS) {
          const result = dispatchToolCall(toolName, { input });
          expect(result.isError).not.toBe(true);
          expect(warningCodesOf(result), `${toolName} (${fullYearState} vs ${partYearState})`).toContain(SUPERSESSION_CODE);
        }
      }),
      { numRuns: 25 },
    );
  });

  it("omits STATE_SUPERSEDED_BY_PART_YEAR_STATES when state is none, partYearStates is omitted or empty, or already contains state", () => {
    const noSupersessionInputArb = fc.oneof(
      fc
        .constantFrom(...STATES)
        .map((partYearState) =>
          readyInput({
            state: "none",
            partYearStates: [{ state: partYearState, residency: "full_year", stateSourceIncomeCents: 9_000_000 }],
          }),
        ),
      fc.constantFrom("none" as const, ...STATES).map((state) => readyInput({ state })),
      fc
        .constantFrom(...STATES)
        .map((state) => readyInput({ state, partYearStates: [{ state, residency: "part_year", stateSourceIncomeCents: 9_000_000 }] })),
    );

    fc.assert(
      fc.property(noSupersessionInputArb, (input) => {
        for (const toolName of CODED_RETURN_TOOLS) {
          const result = dispatchToolCall(toolName, { input });
          expect(result.isError).not.toBe(true);
          expect(warningCodesOf(result), toolName).not.toContain(SUPERSESSION_CODE);
        }
      }),
      { numRuns: 25 },
    );

    fc.assert(
      fc.property(fc.constantFrom("none" as const, ...STATES), (state) => {
        const warnings = mcpReturnWarnings({ state, partYearStates: [] }, []);
        expect(warnings.map((w) => w.code)).not.toContain(SUPERSESSION_CODE);
      }),
      { numRuns: 15 },
    );
  });
});
