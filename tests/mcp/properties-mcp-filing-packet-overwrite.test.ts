import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalFilingPacket, LOCAL_FILING_PACKET_TOOL } from "../../src/mcp/packet/filing-packet.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../src/workspace/local-limits.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-overwrite-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function packetInput(wagesCents: number) {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.floor(wagesCents * 0.25),
      },
    ],
  };
}

function digest(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((name) => {
        const path = join(dir, name);
        return [name, statSync(path).isDirectory() ? "directory" : digest(path)];
      }),
  );
}

describe("taxharness_filing_packet overwrite option", () => {
  it("declares overwrite as an optional boolean defaulting to false", () => {
    const props = LOCAL_FILING_PACKET_TOOL.inputSchema.properties as Record<string, Record<string, unknown>>;
    expect(props.overwrite).toEqual({ type: "boolean", default: false });
    expect(LOCAL_FILING_PACKET_TOOL.inputSchema.required).not.toContain("overwrite");
  });

  it("rejects non-boolean overwrite before touching outputDir", async () => {
    const dir = tempDir();
    const result = await dispatchLocalFilingPacket({ input: packetInput(6_000_000), outputDir: dir, overwrite: "yes" });
    expect(result.isError).toBe(true);
    expect(String(payloadOf(result).error)).toContain("overwrite");
  });

  it("refuses to replace packet files by default and replaces them atomically when overwrite is true", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 5_000_000, max: 8_000_000 }),
        fc.integer({ min: 100_000, max: 900_000 }),
        async (wagesCents, deltaCents) => {
          const dir = tempDir();
          const first = await dispatchLocalFilingPacket({ input: packetInput(wagesCents), outputDir: dir }, LOCAL_COMPLEXITY_LIMITS);
          expect(first.isError, first.content[0]?.text).not.toBe(true);
          const files = payloadOf(first).files as Array<{ path: string; kind: string }>;
          const federal = files.find((file) => file.kind === "federal_packet");
          if (!federal) throw new Error("missing federal packet");
          const before = digest(federal.path);
          expect(before.length).toBe(64);
          const refused = await dispatchLocalFilingPacket(
            { input: packetInput(wagesCents + deltaCents), outputDir: dir },
            LOCAL_COMPLEXITY_LIMITS,
          );
          expect(refused.isError).toBe(true);
          const refusedError = String(payloadOf(refused).error);
          expect(refusedError).toContain("already exists");
          expect(refusedError).toContain("overwrite: true");
          expect(digest(federal.path)).toBe(before);
          const replaced = await dispatchLocalFilingPacket(
            { input: packetInput(wagesCents + deltaCents), outputDir: dir, overwrite: true },
            LOCAL_COMPLEXITY_LIMITS,
          );
          expect(replaced.isError, replaced.content[0]?.text).not.toBe(true);
          const replacedFiles = payloadOf(replaced).files as Array<{ path: string; kind: string }>;
          expect(replacedFiles.every((file) => existsSync(file.path))).toBe(true);
          expect(digest(federal.path)).not.toBe(before);
          const sameAgain = await dispatchLocalFilingPacket(
            { input: packetInput(wagesCents + deltaCents), outputDir: dir, overwrite: true },
            LOCAL_COMPLEXITY_LIMITS,
          );
          expect(sameAgain.isError, sameAgain.content[0]?.text).not.toBe(true);
        },
      ),
      { numRuns: 2 },
    );
  }, 120_000);

  it("leaves every pre-existing file untouched when an overwrite export fails part way", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 5_000_000, max: 8_000_000 }),
        fc.integer({ min: 100_000, max: 900_000 }),
        fc.nat(),
        async (wagesCents, deltaCents, pick) => {
          const dir = tempDir();
          const args = (cents: number) => ({ input: { ...packetInput(cents), state: "NC" }, outputDir: dir });
          const first = await dispatchLocalFilingPacket(args(wagesCents), LOCAL_COMPLEXITY_LIMITS);
          expect(first.isError, first.content[0]?.text).not.toBe(true);
          const later = (payloadOf(first).files as Array<{ path: string; kind: string }>).filter((file) => file.kind !== "federal_packet");
          const blocked = later[pick % later.length];
          if (!blocked) throw new Error("missing later packet file");
          rmSync(blocked.path);
          mkdirSync(blocked.path);
          const before = snapshot(dir);
          const failed = await dispatchLocalFilingPacket({ ...args(wagesCents + deltaCents), overwrite: true }, LOCAL_COMPLEXITY_LIMITS);
          expect(failed.isError).toBe(true);
          expect(snapshot(dir)).toEqual(before);
        },
      ),
      { numRuns: 4 },
    );
  }, 120_000);
});
