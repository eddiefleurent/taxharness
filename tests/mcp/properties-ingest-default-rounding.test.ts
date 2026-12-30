import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ingest-rounding-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const payloadSchema = z.object({
  input: z.object({ roundingMode: z.string(), taxYear: z.number(), filingStatus: z.string(), state: z.string() }).optional(),
  error: z.string().optional(),
});

const validateSchema = z.object({ ok: z.boolean(), blockingReasons: z.array(z.object({ code: z.string() })) });

function payloadOf(result: Awaited<ReturnType<typeof dispatchLocalIngestFiles>>) {
  return payloadSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function salesCsv(proceedsCents: number, basisCents: number): string {
  const dollars = (cents: number) => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
  return [
    "Description,Date Acquired,Date Sold,Proceeds,Cost Basis",
    `Fund Alpha,2024-01-10,2025-02-01,${dollars(proceedsCents)},${dollars(basisCents)}`,
  ].join("\n");
}

describe("ingest_files default rounding mode", () => {
  it("defaults standalone CSV ingests to wholeDollar without CENTS_ESTIMATE", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.integer({ min: 50_000, max: 8_000_000 }),
        fc.boolean(),
        async (proceedsCents, basisCents, dryRun) => {
          const csvPath = join(tempDir(), "sales.csv");
          writeFileSync(csvPath, salesCsv(proceedsCents, basisCents));
          const result = await dispatchLocalIngestFiles({
            paths: [csvPath],
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            includeInput: true,
            dryRun,
          });
          expect(result.isError).toBeUndefined();
          const payload = payloadOf(result);
          expect(payload.error).toBeUndefined();
          expect(payload.input).toMatchObject({ roundingMode: "wholeDollar", taxYear: 2025, filingStatus: "single", state: "none" });
          const validated = dispatchToolCall("taxharness_validate", { input: payload.input });
          expect(validated.isError).toBeUndefined();
          const { ok, blockingReasons } = validateSchema.parse(validated.structuredContent);
          expect(ok).toBe(true);
          expect(blockingReasons.map((reason) => reason.code)).not.toContain("CENTS_ESTIMATE");
        },
      ),
      { numRuns: 12 },
    );
  });

  it("preserves an explicit cents roundingMode from baseInputPath", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100_000, max: 9_000_000 }), async (proceedsCents) => {
        const dir = tempDir();
        const csvPath = join(dir, "sales.csv");
        const basePath = join(dir, "base.json");
        writeFileSync(csvPath, salesCsv(proceedsCents, 250_000));
        writeFileSync(basePath, JSON.stringify({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" }));
        const result = await dispatchLocalIngestFiles({ paths: [csvPath], baseInputPath: basePath, includeInput: true });
        expect(result.isError).toBeUndefined();
        const payload = payloadOf(result);
        expect(payload.input?.roundingMode).toBe("cents");
        const validated = dispatchToolCall("taxharness_validate", { input: payload.input });
        const { blockingReasons } = validateSchema.parse(validated.structuredContent);
        expect(blockingReasons.map((reason) => reason.code)).toContain("CENTS_ESTIMATE");
      }),
      { numRuns: 8 },
    );
  });

  it("preserves an explicit cents roundingMode from an existing workspace", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100_000, max: 9_000_000 }), async (proceedsCents) => {
        const root = tempDir();
        const csvPath = join(tempDir(), "sales.csv");
        writeFileSync(csvPath, salesCsv(proceedsCents, 250_000));
        const opened = await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "cents-ws", create: true, taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" },
          { root },
        );
        expect(opened.isError).toBeUndefined();
        const result = await dispatchLocalIngestFiles(
          { workspace: "cents-ws", expectedRevision: 1, paths: [csvPath], includeInput: true },
          { root },
        );
        expect(result.isError).toBeUndefined();
        const payload = payloadOf(result);
        expect(payload.input?.roundingMode).toBe("cents");
      }),
      { numRuns: 8 },
    );
  });
});
