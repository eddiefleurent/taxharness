import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { getMcpPrompt } from "../../src/mcp/core/prompts.js";
import { readMcpResource } from "../../src/mcp/core/server.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";

const EXACT_KEYS = [
  "taxYear",
  "filingStatus",
  "readyToFile",
  "readinessStatus",
  "blockingReasons",
  "manualSteps",
  "warnings",
  "expectedTotals",
] as const;

type Option = { id: string; name: string; eligible: boolean; recommended: boolean; estimatedCostUsd: string; disqualifiers?: string[] };
type Plan = Record<string, unknown> & {
  options: Array<Option & { pros?: string[] }>;
  officialChannels: Array<{ id: string; status: string; guidance?: string }>;
  statePortals: Array<{ code: string; agencyName?: string; efileUrl: string; paymentUrl?: string }>;
  paperPacket: Record<string, unknown>;
};

function plan(args: Record<string, unknown>): { plan: Plan; bytes: number } {
  const result = dispatchToolCall("taxharness_filing_plan", args);
  const text = result.content[0]?.text;
  if (result.isError || typeof text !== "string") throw new Error(`filing_plan failed: ${text}`);
  return { plan: JSON.parse(text) as Plan, bytes: Buffer.byteLength(text) };
}

const INTEREST_CENTS = 125_000;

function household(taxYear: number, states: readonly string[], wagesCents: number, withheldCents: number) {
  const [state = "none"] = states;
  return {
    taxYear,
    filingStatus: "single" as const,
    state,
    roundingMode: "wholeDollar" as const,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary" as const,
        employer: "Synthetic Employer",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: withheldCents,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 300_000,
      },
    ],
    form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: INTEREST_CENTS }],
    ...(states.length > 1
      ? {
          partYearStates: states.map((code, index) => ({
            state: code,
            residency: "part_year" as const,
            residentDays: index === 0 ? 182 : 183,
            stateSourceIncomeCents:
              index === 0 ? Math.floor((wagesCents + INTEREST_CENTS) / 2) : Math.ceil((wagesCents + INTEREST_CENTS) / 2),
          })),
        }
      : {}),
  };
}

const amounts = { wagesCents: fc.integer({ min: 3_000_000, max: 18_000_000 }), withheldCents: fc.integer({ min: 0, max: 3_000_000 }) };

const households = fc.record({
  taxYear: fc.constantFrom(2024, 2025, 2026),
  states: fc.constantFrom(["NC"], ["CA"], ["NY"], ["TX"], ["NC", "CA"], ["NY", "OR"]),
  ...amounts,
});

const typicalHouseholds = fc.oneof(
  fc.record({ taxYear: fc.constantFrom(2024, 2025, 2026), states: fc.constantFrom(["NC"], ["CA"], ["NY"], ["TX"]), ...amounts }),
  fc.record({ taxYear: fc.constantFrom(2024, 2025), states: fc.constant(["NC", "CA"]), ...amounts }),
);

describe("taxharness_filing_plan compact default", () => {
  it("returns at most 6,000 bytes by default for single-state and NC/CA part-year returns", () => {
    fc.assert(
      fc.property(typicalHouseholds, ({ taxYear, states, wagesCents, withheldCents }) => {
        expect(plan({ input: household(taxYear, states, wagesCents, withheldCents) }).bytes).toBeLessThanOrEqual(6_000);
      }),
      { numRuns: 40 },
    );
  });

  it("keeps the same decision data by default as the full plan", () => {
    fc.assert(
      fc.property(households, ({ taxYear, states, wagesCents, withheldCents }) => {
        const input = household(taxYear, states, wagesCents, withheldCents);
        const byDefault = plan({ input });
        const full = plan({ input, compact: false });

        expect(byDefault.bytes).toBeLessThan(full.bytes);
        expect(byDefault.plan.compact).toBe(true);
        for (const key of EXACT_KEYS) expect(byDefault.plan[key]).toEqual(full.plan[key]);
        const { supported, irsMailingAddress, requiredAttachments, handFillPiiFields } = full.plan.paperPacket;
        expect(byDefault.plan.paperPacket).toEqual({ supported, irsMailingAddress, requiredAttachments, handFillPiiFields });
        const decisions = (options: Plan["options"]) =>
          options.map(({ id, name, eligible, recommended, estimatedCostUsd, disqualifiers }) => ({
            id,
            name,
            eligible,
            recommended,
            estimatedCostUsd,
            disqualifiers: disqualifiers ?? [],
          }));
        expect(decisions(byDefault.plan.options)).toEqual(decisions(full.plan.options));
        expect(byDefault.plan.statePortals.map((p) => [p.code, p.efileUrl, p.paymentUrl ?? p.efileUrl])).toEqual(
          full.plan.statePortals.map((p) => [p.code, p.efileUrl, p.paymentUrl]),
        );
      }),
      { numRuns: 30 },
    );
  });

  it("keeps verbose provider essays and portal prose behind compact: false", () => {
    const input = household(2025, ["NC"], 9_500_000, 1_100_000);
    const byDefault = plan({ input });
    const full = plan({ input, compact: false });

    expect(Object.hasOwn(full.plan, "compact")).toBe(false);
    expect(full.bytes).toBeGreaterThan(byDefault.bytes + 4_000);
    expect(full.plan.options.every((option) => Array.isArray(option.pros))).toBe(true);
    expect(byDefault.plan.options.some((option) => Object.hasOwn(option, "pros"))).toBe(false);
    expect(full.plan.officialChannels.every((channel) => typeof channel.guidance === "string")).toBe(true);
    expect(byDefault.plan.officialChannels.some((channel) => Object.hasOwn(channel, "guidance"))).toBe(false);
    expect(full.plan.statePortals.map((portal) => portal.agencyName)).toEqual(["North Carolina Department of Revenue"]);
  });

  it("tells agents to pass compact: false for full option pros and keep default compact: true for readiness", () => {
    const guide = readMcpResource("taxharness://guides/filing");
    const prompt = getMcpPrompt("file_return", { taxYear: 2025 });
    expect(guide.ok).toBe(true);
    expect(prompt.ok).toBe(true);
    const promptText = prompt.ok
      ? prompt.prompt.messages.map((message) => (message.content.type === "text" ? message.content.text : "")).join("\n")
      : "";
    for (const text of [guide.ok ? guide.content.text : "", promptText]) {
      expect(text).toMatch(/compact: false[^.]*pros/i);
      expect(text).toMatch(/compact: true[^.]*readiness/i);
    }
  });
});
