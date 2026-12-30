import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-compact-json-"));
  dirs.push(dir);
  return dir;
}

function dollars(cents: number): string {
  const whole = Math.floor(cents / 100);
  const fraction = cents % 100;
  return `${whole}.${String(fraction).padStart(2, "0")}`;
}

function assertCompactParity(result: McpToolCallResult): void {
  expect(result.isError).not.toBe(true);
  const text = result.content[0]?.text;
  expect(typeof text).toBe("string");
  if (typeof text !== "string") throw new Error("Missing response text");
  const structured = result.structuredContent;
  if (structured === undefined) throw new Error("Missing structuredContent");
  expect(text).not.toContain("\n");
  const parsed: unknown = JSON.parse(text);
  expect(parsed).toEqual(structured);
  expect(text).toBe(JSON.stringify(structured));
  expect(Buffer.byteLength(text)).toBeLessThan(Buffer.byteLength(JSON.stringify(structured, null, 2)));
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

describe("compact MCP JSON text payloads", () => {
  it("serializes taxharness_ingest_files text compactly with structuredContent parity", async () => {
    const interestCents = fc.integer({ min: 1, max: 9_999_999 });
    const treasuryCents = fc.integer({ min: 0, max: 9_999_999 });
    await fc.assert(
      fc.property(interestCents, treasuryCents, async (interest, treasury) => {
        const path = join(tempDir(), "broker.txf");
        writeFileSync(
          path,
          txfFile([
            txfRecord(287, ["PLocal Credit Union", `$${dollars(interest)}`]),
            txfRecord(287, ["PTreasury Fund", `$${dollars(treasury)}`]),
          ]),
        );
        const result = await dispatchLocalIngestFiles({ paths: [path], taxYear: 2025, includeInput: true });
        assertCompactParity(result);
        const payload = result.structuredContent as { counts: { form1099Ints: number } };
        expect(payload.counts.form1099Ints).toBe(2);
      }),
      { numRuns: 12 },
    );
  });

  it("serializes extraction submission text compactly with structuredContent parity", async () => {
    const wagesCents = fc.integer({ min: 1, max: 99_999_999 });
    const withheldCents = fc.integer({ min: 0, max: 9_999_999 });
    const interestCents = fc.integer({ min: 0, max: 9_999_999 });
    await fc.assert(
      fc.property(wagesCents, withheldCents, interestCents, async (wages, withheld, interest) => {
        const result = await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          documents: [
            {
              sourcePath: "/tmp/compact-json-w2.pdf",
              w2s: [{ payerOrEmployerName: "Compact Payroll", box1Wages: dollars(wages), box2FedWithheld: dollars(withheld) }],
              form1099Ints: [{ payerOrEmployerName: "Compact Bank", box1Interest: dollars(interest) }],
            },
          ],
        });
        assertCompactParity(result);
        const payload = result.structuredContent as { draft: { w2s: Array<{ box1WagesCents: number }> } };
        expect(payload.draft.w2s[0]?.box1WagesCents).toBe(wages);
      }),
      { numRuns: 12 },
    );
  });
});
