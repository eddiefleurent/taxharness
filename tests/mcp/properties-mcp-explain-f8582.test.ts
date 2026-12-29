import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";

interface Explained {
  line: { amountCents: number; steps: Array<{ statement: string; amountCents: number; from: string[] }> };
}

const usd = (dollars: number) => `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

function explain(input: Record<string, unknown>, line: string): Explained["line"] {
  const result = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 8582", line });
  expect(result.isError).toBeUndefined();
  return (JSON.parse((result.content[0] as { text: string }).text) as Explained).line;
}

describe("explain_line for Form 8582", () => {
  it("shows the same rounded limit as the allowed loss for rental losses above the limit", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100_001, max: 149_999 }), fc.constantFrom("cents", "wholeDollar"), (wages, roundingMode) => {
        const box1WagesCents = roundingMode === "cents" ? wages * 100 + 1 : (wages + (wages % 2 === 0 ? 1 : 0)) * 100;
        const line = explain(
          {
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents, box2FedWithheldCents: 0 }],
            scheduleEProperties: [{ rentsReceivedCents: 0, expensesCents: 3_000_000, activeRentalParticipation: true }],
          },
          "11",
        );
        expect(line.steps.find((step) => step.statement.includes("MAGI over"))?.amountCents).toBe(line.amountCents);
      }),
      { numRuns: 20 },
    );
  });

  it("derives the allowed loss and carryforward through the MAGI phaseout", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100_000, max: 180_000 }), fc.integer({ min: 100, max: 30_000 }), (wages, loss) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
          scheduleEProperties: [{ rentsReceivedCents: 4_000_000, expensesCents: 4_000_000 + loss * 100, activeRentalParticipation: true }],
        };
        const limit = Math.max(0, Math.min(25_000, (150_000 - wages) / 2));
        const allowed = Math.min(loss, limit);
        const line11 = explain(input, "11");
        expect(line11.amountCents).toBe(allowed * 100);
        expect(line11.steps.map((step) => step.amountCents)).toEqual(expect.arrayContaining([-loss * 100, limit * 100]));
        const text = line11.steps.map((step) => step.statement).join("\n");
        expect(text).toContain(`MAGI ${usd(wages)} leaves ${usd(limit)}`);
        expect(text).toContain("eliminated at $150,000.00");
        if (loss === allowed) return;
        const carry = explain(input, "Carryfwd");
        expect(carry.amountCents).toBe((loss - allowed) * 100);
        expect(carry.steps.length).toBeGreaterThan(1);
        expect(carry.steps.at(-1)!.from.some((id) => id.startsWith("f8582.11:"))).toBe(true);
      }),
      { numRuns: 40 },
    );
  });

  it("rounds the phaseout limit up to a whole dollar at $100,001 of MAGI", () => {
    const line = explain(
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 10_000_100, box2FedWithheldCents: 0 }],
        scheduleEProperties: [{ rentsReceivedCents: 0, expensesCents: 3_000_000, activeRentalParticipation: true }],
      },
      "11",
    );
    expect(line.amountCents).toBe(2_500_000);
    expect(line.steps.map((step) => step.statement).join("\n")).toContain(`leaves ${usd(25_000)}`);
  });

  it("separates disposition releases from Form 8582 totals and shows how line 11 is formed", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 20_000 }), fc.integer({ min: 100, max: 20_000 }), (limited, released) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
          scheduleEProperties: [
            { rentsReceivedCents: 0, expensesCents: limited * 100, activeRentalParticipation: true },
            { rentsReceivedCents: 0, expensesCents: released * 100, activeRentalParticipation: true, disposedInFull: true },
          ],
        };
        const line11 = explain(input, "11");
        expect(line11.amountCents).toBe(released * 100);
        expect(line11.steps.map((step) => step.amountCents)).toEqual(expect.arrayContaining([released * 100, -limited * 100, 0]));
        expect(line11.steps.at(-1)!.statement).toContain(`${usd(released)} released outside`);
        const carry = explain(input, "Carryfwd");
        expect(carry.amountCents).toBe(limited * 100);
        expect(carry.steps[0]!.amountCents).toBe(limited * 100);
        expect(carry.steps.at(-1)!.statement).toContain(`Total losses ${usd(limited)} less allowed ${usd(0)}`);
      }),
      { numRuns: 20 },
    );
  });

  it("keeps prior suspended losses of activities that turned nonpassive", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 20_000 }), (prior) => {
        const input = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          realEstateProfessional: true,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 16_000_000, box2FedWithheldCents: 0 }],
          scheduleEProperties: [
            {
              rentsReceivedCents: 0,
              expensesCents: 0,
              priorSuspendedLossCents: prior * 100,
              materialParticipation: true,
              activeRentalParticipation: true,
            },
          ],
        };
        const line11 = explain(input, "11");
        expect(line11.steps.map((step) => step.amountCents)).toContain(-prior * 100);
        const carry = explain(input, "Carryfwd");
        expect(carry.amountCents).toBe(prior * 100);
        expect(carry.steps[0]!.amountCents).toBe(prior * 100);
      }),
      { numRuns: 10 },
    );
  });
});
