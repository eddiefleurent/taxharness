import { createServer } from "node:net";

const SECRET = "123-45-6789";
export const LABELS = [
  "Acme Secret Payroll",
  "Secret Bank",
  "SecretStock XYZ",
  "Secret Broker",
  SECRET,
  "12-3456789",
  "taxpayer@example.com",
  "555-867-5309",
];

export const EXPECTED_HTTP_TOOL_COUNT = 11;
export const EXPECTED_STDIO_TOOL_COUNT = 38;
export const EXPECTED_STDIO_RESOURCE_COUNT = 6;
export const HTTP_TOOLS_LIST_MAX_BYTES = 15_000;
export const STDIO_TOOLS_LIST_MAX_BYTES = 30_000;
export const COMPACT_TOOLS_LIST_MAX_BYTES = 4_500;

export const EXPORT_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [
    {
      id: "w2-live-secret",
      owner: "primary",
      employer: "Acme Secret Payroll 123-45-6789",
      box1WagesCents: 9500000,
      box2FedWithheldCents: 1500000,
      state: "NC",
      box16StateWagesCents: 9500000,
      box17StateWithheldCents: 350000,
    },
  ],
  form1099Ints: [{ id: "int-live", owner: "primary", payer: "Secret Bank 123-45-6789", box1InterestCents: 10000, box4FedWithheldCents: 0 }],
  capitalLots: [
    {
      id: "lot-live",
      source: "1099-b",
      broker: "Secret Broker 123-45-6789",
      description: "SecretStock XYZ 123-45-6789",
      dateAcquired: "2024-01-15",
      dateSold: "2025-02-01",
      proceedsCents: 200000,
      costBasisCents: 100000,
      term: "long",
      covered: true,
      reportedOn1099B: true,
    },
  ],
};

export type Rpc = { id?: number | string | null; result?: Record<string, unknown>; error?: { code?: number } };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseRpc(value: unknown): Rpc {
  if (!isRecord(value)) return {};
  const id = typeof value.id === "number" || typeof value.id === "string" || value.id === null ? value.id : undefined;
  const result = isRecord(value.result) ? value.result : undefined;
  const rawError = isRecord(value.error) ? value.error : undefined;
  const error = rawError ? { code: typeof rawError.code === "number" ? rawError.code : undefined } : undefined;
  return { id, result, error };
}

export function parseJsonRpc(text: string): Rpc {
  return parseRpc(JSON.parse(text));
}

export function readRecord(obj: Record<string, unknown> | undefined, key: string): Record<string, unknown> | undefined {
  const value = obj?.[key];
  return isRecord(value) ? value : undefined;
}

export function readArray(obj: Record<string, unknown> | undefined, key: string): unknown[] {
  const value = obj?.[key];
  return Array.isArray(value) ? value : [];
}

export function readFirstContentText(result: Record<string, unknown> | undefined): string {
  const first = readArray(result, "content")[0];
  return isRecord(first) && typeof first.text === "string" ? first.text : "{}";
}

export function readToolNames(tools: unknown[]): string[] {
  const names: string[] = [];
  for (const tool of tools) {
    if (isRecord(tool) && typeof tool.name === "string") names.push(tool.name);
  }
  return names;
}

export interface LiveCheckContext {
  check(name: string, condition: boolean, detail?: string): void;
  noPii(name: string, text: string): void;
  summary(): { passed: number; failed: number };
}

export function createLiveChecks(): LiveCheckContext {
  let passed = 0;
  let failed = 0;
  const check = (name: string, condition: boolean, detail = ""): void => {
    if (condition) {
      passed += 1;
      console.log(`PASS ${name}`);
    } else {
      failed += 1;
      console.log(`FAIL ${name}${detail ? ` :: ${detail}` : ""}`);
    }
  };
  const noPii = (name: string, text: string): void => {
    check(
      `${name} has zero PII echo`,
      LABELS.every((label) => !text.includes(label)),
    );
  };
  return { check, noPii, summary: () => ({ passed, failed }) };
}

export function rpc(method: string, id?: number, params?: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", ...(id !== undefined ? { id } : {}), method, ...(params ? { params } : {}) });
}

export function call(name: string, args: Record<string, unknown>, id: number): string {
  return rpc("tools/call", id, { name, arguments: args });
}

export function freePort(): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer();
    server.on("error", rejectPromise);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolvePromise(port));
    });
  });
}

export async function postJson(base: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
    body: JSON.stringify(body),
  });
}
