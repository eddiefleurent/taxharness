import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { DEFAULT_ZIP_LIMITS, DOCUMENT_ZIP_LIMITS } from "../../src/parsers/zip.js";
import { LOCAL_INGEST_MAX_UNPACKED_ZIP_BYTES, LOCAL_INGEST_MAX_UNPACKED_ZIP_FILES } from "../../src/security/limits.js";
import { makeZip } from "../helpers/import-fixtures.js";

const dirs: string[] = [];

const SAMPLE_CSV = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis", "Trade,01/15/2024,06/15/2025,200.00,150.00"].join("\n");

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-shared-zip-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

const payloadSchema = z.object({ error: z.string().optional() });

function payloadOf(result: McpToolCallResult) {
  return payloadSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function pseudoRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  let state = 0x9e3779b9;
  for (let index = 0; index < length; index += 1) {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0;
    bytes[index] = state & 0xff;
  }
  return bytes;
}

describe("taxharness_ingest_files shared ZIP limits", () => {
  it("Property: taxharness_ingest_files shares one ZIP entry budget across normal and dry-run batches", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 6, max: 8 }), async (entriesPerZip) => {
        const dir = tempDir();
        const cap = LOCAL_INGEST_MAX_UNPACKED_ZIP_FILES;
        const fullZips = Math.floor(cap / entriesPerZip);
        const zipCount = fullZips + 1;
        expect(zipCount).toBeLessThanOrEqual(100);
        const paths: string[] = [];
        for (let zipIndex = 0; zipIndex < zipCount; zipIndex += 1) {
          const entries = Array.from({ length: entriesPerZip }, (_, entryIndex) => ({
            name: `entry-${zipIndex}-${entryIndex}.bin`,
            content: `payload-${zipIndex}-${entryIndex}`,
            method: 0,
          }));
          const path = join(dir, `batch-${zipIndex}.zip`);
          writeFileSync(path, makeZip(entries));
          paths.push(path);
        }
        const normal = await dispatchLocalIngestFiles({ paths, taxYear: 2025, includeInput: false });
        expect(normal.isError).toBe(true);
        expect(payloadOf(normal).error).toContain("entry count limit");
        const dryRun = await dispatchLocalIngestFiles({ paths, dryRun: true });
        expect(dryRun.isError).toBe(true);
        expect(payloadOf(dryRun).error).toContain("entry count limit");
      }),
      { numRuns: 3 },
    );
  });

  it("Property: taxharness_ingest_files shares one ZIP byte budget across normal and dry-run batches", async () => {
    const fillerBody = pseudoRandomBytes(400 * 1024);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 17, max: 19 }), async (fillerMiB) => {
        const dir = tempDir();
        const fillerSize = fillerMiB * 1024 * 1024;
        const cap = LOCAL_INGEST_MAX_UNPACKED_ZIP_BYTES;
        const fullZips = Math.floor(cap / fillerSize);
        const zipCount = fullZips + 1;
        expect(zipCount).toBeLessThanOrEqual(100);
        const paths: string[] = [];
        for (let zipIndex = 0; zipIndex < zipCount; zipIndex += 1) {
          const archive = makeZip([{ name: `filler-${zipIndex}.bin`, content: fillerBody, method: 8, declaredSize: fillerSize }]);
          const path = join(dir, `bytes-${zipIndex}.zip`);
          writeFileSync(path, archive);
          paths.push(path);
        }
        const normal = await dispatchLocalIngestFiles({ paths, taxYear: 2025, includeInput: false });
        expect(normal.isError).toBe(true);
        expect(payloadOf(normal).error).toContain("total size limit");
        const dryRun = await dispatchLocalIngestFiles({ paths, dryRun: true });
        expect(dryRun.isError).toBe(true);
        expect(payloadOf(dryRun).error).toContain("total size limit");
      }),
      { numRuns: 3 },
    );
  });

  it("Property: a single oversized-entry archive rejects normal and dry-run batches without partial success", async () => {
    const maxEntries = DOCUMENT_ZIP_LIMITS.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries;
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: maxEntries + 1, max: maxEntries + 10 }), async (entryCount) => {
        const dir = tempDir();
        const csvPath = join(dir, "valid.csv");
        const badZipPath = join(dir, "oversized.zip");
        writeFileSync(csvPath, SAMPLE_CSV);
        const entries = Array.from({ length: entryCount }, (_, entryIndex) => ({
          name: `entry-${entryIndex}.bin`,
          content: `payload-${entryIndex}`,
          method: 0,
        }));
        writeFileSync(badZipPath, makeZip(entries));
        const paths = [csvPath, badZipPath];
        const normal = await dispatchLocalIngestFiles({ paths, taxYear: 2025, includeInput: false });
        expect(normal.isError).toBe(true);
        expect(normal.structuredContent).toBeUndefined();
        expect(payloadOf(normal).error).toContain("entry count limit");
        const dryRun = await dispatchLocalIngestFiles({ paths, dryRun: true });
        expect(dryRun.isError).toBe(true);
        expect(dryRun.structuredContent).toBeUndefined();
        expect(payloadOf(dryRun).error).toContain("entry count limit");
      }),
      { numRuns: 3 },
    );
  });

  it("Property: a single oversized-byte archive rejects normal and dry-run batches without partial success", async () => {
    const fillerBody = pseudoRandomBytes(400 * 1024);
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 17, max: 19 }), async (fillerMiB) => {
        const dir = tempDir();
        const csvPath = join(dir, "valid.csv");
        const badZipPath = join(dir, "oversized-bytes.zip");
        writeFileSync(csvPath, SAMPLE_CSV);
        const fillerSize = fillerMiB * 1024 * 1024;
        const entries = Array.from({ length: 8 }, (_, entryIndex) => ({
          name: `filler-${entryIndex}.bin`,
          content: fillerBody,
          method: 8,
          declaredSize: fillerSize,
        }));
        writeFileSync(badZipPath, makeZip(entries));
        const paths = [csvPath, badZipPath];
        const normal = await dispatchLocalIngestFiles({ paths, taxYear: 2025, includeInput: false });
        expect(normal.isError).toBe(true);
        expect(normal.structuredContent).toBeUndefined();
        expect(payloadOf(normal).error).toContain("total size limit");
        const dryRun = await dispatchLocalIngestFiles({ paths, dryRun: true });
        expect(dryRun.isError).toBe(true);
        expect(dryRun.structuredContent).toBeUndefined();
        expect(payloadOf(dryRun).error).toContain("total size limit");
      }),
      { numRuns: 3 },
    );
  });
});
