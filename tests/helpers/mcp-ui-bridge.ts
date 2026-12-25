import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import { stopActiveUiBridge } from "../../src/mcp/bridge/tools.js";
import { configuredUiOrigins, startUiBridge, type UiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type BridgeClient, createBridgeClient, createBridgeSync } from "../../src/ui/workbench/local-bridge.js";
import { applyOperations, type WorkspaceOperation } from "../../src/workspace/patch.js";

export const NOW = () => "2026-01-01T00:00:00.000Z";
export const ORIGIN = "http://127.0.0.1:5173";
const roots: string[] = [];
const bridges: UiBridge[] = [];
const bridgeErrors: Error[] = [];

export async function cleanupBridges(): Promise<void> {
  await stopActiveUiBridge();
  for (const bridge of bridges) await bridge.close();
  bridges.length = 0;
  bridgeErrors.length = 0;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
}

export const BASE = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  w2s: [
    { id: "w2-a", owner: "primary", employer: "Alpha", box1WagesCents: 5_000_000, box2FedWithheldCents: 400_000 },
    { id: "w2-b", owner: "primary", employer: "Beta", box1WagesCents: 3_000_000, box2FedWithheldCents: 300_000 },
  ],
};

export async function workspace(): Promise<{ root: string; id: string }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-bridge-")));
  roots.push(root);
  const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "live", input: BASE }, { root, now: NOW });
  expect(opened.isError).toBeUndefined();
  return { root, id: "live" };
}

export async function bridgeFor(
  ws: { root: string; id: string },
  onError: (error: Error) => void = (error) => {
    bridgeErrors.push(error);
  },
): Promise<UiBridge> {
  const started = await startUiBridge({ workspace: ws.id, root: ws.root, origins: configuredUiOrigins(""), now: NOW, onError });
  if (!started.ok) throw new Error(started.error);
  bridges.push(started.bridge);
  return started.bridge;
}

export interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

export function raw(
  bridge: UiBridge,
  options: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<RawResponse> {
  return new Promise((resolveRaw, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port: bridge.port,
        method: options.method ?? "GET",
        path: options.path ?? "/v1/workspace",
        headers: { Host: `127.0.0.1:${bridge.port}`, ...options.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolveRaw({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: text ? (JSON.parse(text) as Record<string, unknown>) : {},
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

export const auth = (bridge: UiBridge) => ({ Authorization: `Bearer ${bridge.token}` });

export async function headInput(ws: { root: string; id: string }): Promise<Record<string, unknown>> {
  const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws.id, includeInput: true }, { root: ws.root });
  return JSON.parse(status.content[0]?.text ?? "{}").input as Record<string, unknown>;
}

export function canonicalSorted(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(canonicalSorted);
    return items.every((item) => typeof (item as { id?: unknown })?.id === "string")
      ? [...items].sort((a, b) => String((a as { id: string }).id).localeCompare(String((b as { id: string }).id)))
      : items;
  }
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonicalSorted(v)]),
    );
  return value;
}

export function refund(input: unknown): number {
  return calculateReturn(TaxReturnInputSchema.parse(input)).federal.refundOrOwedCents;
}

export function wages(input: unknown): number[] {
  if (typeof input !== "object" || input === null || !("w2s" in input)) throw new Error("missing w2s");
  const records = input.w2s;
  if (!Array.isArray(records)) throw new Error("invalid w2s");
  return records.map((record) => {
    if (typeof record !== "object" || record === null || !("box1WagesCents" in record) || typeof record.box1WagesCents !== "number")
      throw new Error("invalid w2");
    return record.box1WagesCents;
  });
}

export function applied(base: Record<string, unknown>, ops: readonly WorkspaceOperation[]): Record<string, unknown> {
  const outcome = applyOperations(base, ops);
  if (!outcome.ok) throw new Error("oracle patch failed");
  return outcome.input;
}

export function syncFor(
  bridge: UiBridge,
  seen: TaxReturnInputDraft[],
  errors: string[],
  wrap: (client: BridgeClient) => BridgeClient = (c) => c,
  notices: Array<string | null> = [],
  onLost?: () => void,
) {
  return createBridgeSync(wrap(createBridgeClient({ url: bridge.url, token: bridge.token, workspace: bridge.workspace })), {
    onRemote: (input) => seen.push(input),
    onError: (message) => errors.push(message),
    onNotice: (message) => notices.push(message),
    ...(onLost ? { onLost } : {}),
  });
}

export function countEdits(editFn?: BridgeClient["edit"]) {
  let count = 0;
  const wrap = (client: BridgeClient): BridgeClient => ({
    ...client,
    edit: (base, input) => {
      count += 1;
      return (editFn ?? client.edit)(base, input);
    },
  });
  return { wrap, count: () => count };
}
