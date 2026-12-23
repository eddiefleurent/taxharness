import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import type { LineProvenance } from "../../src/tax/provenance/line-provenance-types.js";

const input = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  w2s: [
    { id: "w2-maple", owner: "primary", employer: "Synthetic", box1WagesCents: 5_200_000, box2FedWithheldCents: 0 },
    { id: "w2-bluebird", owner: "primary", employer: "Synthetic", box1WagesCents: 1_900_000, box2FedWithheldCents: 0 },
  ],
  form1099Ints: [{ id: "int-riverbank", payer: "Synthetic", box1InterestCents: 40_000 }],
};
const name = "taxharness_explain_line";
type Explained = Omit<LineProvenance, "given"> & { given: (LineProvenance["given"][number] & { recordId?: string })[] };

async function explain(line: string, overrides: Record<string, unknown> = {}, state?: string): Promise<Explained> {
  const reply = await dispatchLocalReasoningTool(name, { input: { ...input, ...overrides }, line, state });
  expect(reply.isError).not.toBe(true);
  return reply.structuredContent?.line as Explained;
}

describe("Ledger line explanation provenance", () => {
  it("reconciles NC federal AGI and state deductions to the reported taxable amount", async () => {
    const nc = await explain("taxable-income", {}, "NC");
    expect(nc.amountCents).toBe(5_865_000);
    expect(nc.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ statement: "Federal AGI", amountCents: 7_140_000 }),
        expect.objectContaining({ statement: "NC standard deduction (Single)", amountCents: 1_275_000 }),
      ]),
    );
    expect(nc.steps.at(-1)?.from).toEqual(nc.steps.slice(0, -1).map((fact) => fact.id));
    const partial = await explain(
      "taxable-income",
      {
        state: "VA",
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: "NC", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      },
      "NC",
    );
    expect(partial.steps[0]?.statement).not.toContain("Subtract the NC deductions from federal AGI");
  });

  it("uses the actual Tax Table midpoint only on the ordinary table route", async () => {
    const table = await explain("16");
    expect(table.amountCents).toBe(716_300);
    expect(table.steps).toContainEqual(expect.objectContaining({ ruleId: "1040.16.table-midpoint", amountCents: 5_567_500 }));
    for (const overrides of [
      { roundingMode: "cents" },
      { w2s: [{ ...input.w2s[0], box1WagesCents: 20_000_000 }] },
      { form1099Divs: [{ id: "d1", payer: "Synthetic", box1aOrdinaryDividendsCents: 100_000, box1bQualifiedDividendsCents: 100_000 }] },
    ]) {
      expect((await explain("16", overrides)).steps.some((step) => step.ruleId === "1040.16.table-midpoint")).toBe(false);
    }
  });

  it("resolves AGI references locally and exposes record IDs only on local replies", async () => {
    const agi = await explain("11a", { adjustmentsToIncomeCents: 1_000 });
    expect(agi.amountCents).toBe(7_139_000);
    const ids = new Set([...agi.given, ...agi.assumed, ...agi.steps.slice(0, -1)].map((fact) => fact.id));
    expect(agi.steps.at(-1)?.from.every((id) => ids.has(id))).toBe(true);

    const wages = await explain("1z");
    expect(wages.given.map((fact) => [fact.id, fact.source, fact.recordId])).toEqual([
      ["f1040.1z:g:w2.1", "input.w2s[0]", "w2-maple"],
      ["f1040.1z:g:w2.2", "input.w2s[1]", "w2-bluebird"],
    ]);
    const shared = dispatchReasoningTool(name, { input, line: "1z" });
    expect(shared.isError).not.toBe(true);
    expect(JSON.stringify(shared)).not.toContain("w2-maple");
    expect(JSON.stringify(shared)).not.toContain("recordId");
  });
});
