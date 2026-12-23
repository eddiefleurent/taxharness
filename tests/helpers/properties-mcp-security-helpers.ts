import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall as dispatchMcpTool } from "../../src/mcp/core/tools.js";

export const READINESS_MCP_TOOLS = [
  "taxharness_validate",
  "taxharness_calculate",
  "taxharness_filing_plan",
  "taxharness_check_gaps",
] as const;
export type ReadinessMcpTool = (typeof READINESS_MCP_TOOLS)[number];

export function callReadinessTool(tool: ReadinessMcpTool, input: Record<string, unknown>) {
  return tool === "taxharness_check_gaps" ? dispatchReasoningTool(tool, { input }) : dispatchMcpTool(tool, { input });
}

export function validInput() {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Example Employer", box1WagesCents: 9500000, box2FedWithheldCents: 1500000 }],
  };
}

export function longW2IdFixture() {
  const base = "Jane Q. Taxpayer 123 45 6789 987654321 acct-88442211 ";
  const id = `${base}${"z".repeat(142 - base.length)}`;
  return {
    id,
    secrets: ["Jane Q. Taxpayer", "123 45 6789", "987654321", "acct-88442211"] as const,
    input: {
      ...validInput(),
      state: "none",
      w2s: [{ id, owner: "primary", employer: "Example", box1WagesCents: 100000, box2FedWithheldCents: 200000 }],
    },
  };
}

export function hundredLotEvictionFixture() {
  const id = "Alice-Brokerage-Acct-99887766554433";
  return {
    id,
    input: {
      ...validInput(),
      state: "none",
      w2s: [{ id, owner: "primary", employer: "Example", box1WagesCents: 100000, box2FedWithheldCents: 200000 }],
      capitalLots: Array.from({ length: 100 }, (_, i) => capitalLotFixture(i)),
    },
  };
}

export function badOrderLotInput() {
  return {
    ...validInput(),
    state: "none",
    capitalLots: [capitalLotFixture(0, { id: "Jane Doe Acct-776655 123 45 6789", dateAcquired: "2025-09-01", dateSold: "2025-02-01" })],
  };
}

export function fastestRunMs(run: () => void, attempts = 3): number {
  const elapsed = (): number => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };
  return Math.min(...Array.from({ length: attempts }, elapsed));
}

export function textOf(result: { content: Array<{ text: string }> }): string {
  return result.content.map((part) => part.text).join("\n");
}

export function codedItemsOf(value: unknown, field: string): Array<{ code: string; message: string }> {
  if (typeof value !== "object" || value === null || !(field in value)) return [];
  const raw = Reflect.get(value, field);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is { code: string; message: string } =>
      typeof item === "object" &&
      item !== null &&
      "code" in item &&
      typeof item.code === "string" &&
      "message" in item &&
      typeof item.message === "string",
  );
}

export function messageForCode(value: unknown, field: string, code: string): string | undefined {
  return codedItemsOf(value, field).find((item) => item.code === code)?.message;
}

export function warningsOf(value: unknown): Array<{ code: string; message: string }> {
  return codedItemsOf(value, "warnings");
}

export function capitalLotFixture(index: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `lot-${index}`,
    broker: `Broker-${index}`,
    accountId: `acct-${index}`,
    description: `Security-${index}`,
    source: "1099-b" as const,
    term: "short" as const,
    covered: true,
    dateAcquired: "2025-01-15",
    dateSold: "2025-06-15",
    proceedsCents: 10000,
    costBasisCents: 9000,
    ...overrides,
  };
}
