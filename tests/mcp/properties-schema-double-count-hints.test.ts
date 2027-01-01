import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";

type Json = Record<string, unknown>;

const record = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function templateFields(fields: string[], raw = false): Json {
  const result = dispatchToolCall("taxharness_template", { fields, ...(raw ? { raw: true } : { detail: "full" }) });
  expect(result.isError).not.toBe(true);
  const [block] = result.content;
  if (block?.type !== "text") throw new Error("expected a text block");
  return record(record(JSON.parse(block.text)).fieldSchemas);
}

function description(node: unknown): string {
  const text = record(node).description;
  expect(typeof text).toBe("string");
  return String(text);
}

function expectDoubleCountWarning(node: unknown): void {
  const text = description(node);
  expect(text.trim().length).toBeGreaterThan(0);
  expect(text).toMatch(/never both|not both/i);
  expect(text).toMatch(/summed/i);
}

function expectMixedMortgageWarning(node: unknown): void {
  const text = description(node);
  expect(text.trim().length).toBeGreaterThan(0);
  expect(text).toMatch(/never both|not both/i);
  expect(text).toMatch(/omit|double-count/i);
  expect(text).not.toMatch(/summed/i);
}

describe("schema double-count field descriptions", () => {
  it("warns on scheduleA mortgage balance combined and split fields", () => {
    const scheduleA = templateFields(["scheduleA"]);
    const props = record(record(scheduleA.scheduleA).properties);
    for (const field of [
      "mortgageAverageBalanceCents",
      "mortgagePreDec2017AverageBalanceCents",
      "mortgagePostDec2017AverageBalanceCents",
    ]) {
      expectMixedMortgageWarning(props[field]);
    }
  });

  it("warns on Form 1116 foreign passive income and qualified dividends fields in both locations", () => {
    const fields = templateFields(["form1099Divs", "foreignPassiveIncomeCents", "foreignQualifiedDividendsAndLtcgCents"]);
    const divProps = record(record(record(fields.form1099Divs).items).properties);
    expectDoubleCountWarning(divProps.foreignPassiveIncomeCents);
    expectDoubleCountWarning(divProps.foreignQualifiedDividendsAndLtcgCents);
    expectDoubleCountWarning(fields.foreignPassiveIncomeCents);
    expectDoubleCountWarning(fields.foreignQualifiedDividendsAndLtcgCents);
  });

  it("keeps the descriptions in raw schema responses too", () => {
    const raw = templateFields(["scheduleA", "form1099Divs", "foreignPassiveIncomeCents"], true);
    const scheduleProps = record(record(raw.scheduleA).properties);
    const divProps = record(record(record(raw.form1099Divs).items).properties);
    expectMixedMortgageWarning(scheduleProps.mortgageAverageBalanceCents);
    expectDoubleCountWarning(divProps.foreignPassiveIncomeCents);
    expectDoubleCountWarning(raw.foreignPassiveIncomeCents);
  });
});
