import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  checkRatchet,
  countByPair,
  findCrossFileDuplicates,
  normalizeLines,
  runDuplicateLint,
  updateRatchet,
} from "../../scripts/lint/lint-duplicates.js";
import { PROCEEDS_ALIASES } from "../../src/parsers/broker-dialect-aliases.js";
import { NET_PROCEEDS_HEADERS } from "../../src/parsers/broker-dialect-headers.js";

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(root, relPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

const SAMPLE_BLOCK = [
  "const subtotalOne = computeBaseAmount(record.grossReceiptsCents, record.adjustmentsCents);",
  "const subtotalTwo = computeAdjustedTotal(subtotalOne, record.deductionsCents);",
  "const creditLimit = Math.max(0, subtotalTwo - record.phaseoutThresholdCents);",
  "const netCreditAmount = Math.min(record.claimedCreditCents, creditLimit);",
  "const carryingBalance = subtotalTwo - netCreditAmount;",
  "const withholdingDelta = record.withholdingCents - carryingBalance;",
  "const refundDueCents = Math.max(0, withholdingDelta);",
  "const taxOwedCents = Math.max(0, -withholdingDelta);",
  "const summaryPayload = { subtotalOne, subtotalTwo, netCreditAmount, refundDueCents, taxOwedCents };",
  "return finalizeCalculationResult(summaryPayload, record.taxYear);",
].join("\n");

describe("duplicate-block ratchet", () => {
  it("normalizes source by skipping imports, empty lines, and brace-only lines", () => {
    const source = [
      'import { foo } from "./foo.js";',
      "import {",
      "  bar,",
      "  baz,",
      '} from "./bar.js";',
      "",
      "export function example(x: number) {",
      "  const   y =   x + 1;",
      "  return y;",
      "}",
      "});",
    ].join("\n");

    expect(normalizeLines(source)).toEqual([
      { line: 7, text: "export function example(x: number) {" },
      { line: 8, text: "const y = x + 1;" },
      { line: 9, text: "return y;" },
    ]);
  });

  it("ignores blocks shorter than 10 lines or 200 characters", () => {
    const shortLines = Array.from({ length: 10 }, (_, i) => `const x${i} = ${i};`).join("\n");
    const blocks = findCrossFileDuplicates([
      { file: "src/a.ts", lines: normalizeLines(shortLines) },
      { file: "src/b.ts", lines: normalizeLines(shortLines) },
    ]);
    expect(blocks).toEqual([]);
  });

  it("exits 0 on a clean repo fixture and non-zero when a new 10-line cross-file duplicate is introduced", () => {
    const errorSpy = vi.spyOn(console, "error").mockReturnValue(undefined);
    onTestFinished(() => errorSpy.mockRestore());
    const root = mkdtempSync(join(tmpdir(), "taxharness-duplicates-"));
    try {
      writeFiles(root, {
        "config/.duplicates-ratchet.json": JSON.stringify({ pairs: {} }, null, 2),
        "src/alpha.ts": `export function computeAlpha(record: Record<string, number>) {\n${SAMPLE_BLOCK}\n}\n`,
        "src/beta.ts": "export function computeBeta(value: number) {\n  return value * 2;\n}\n",
      });
      expect(runDuplicateLint(root)).toBe(0);
      expect(errorSpy).not.toHaveBeenCalled();

      writeFiles(root, { "src/beta.ts": `export function computeBeta(record: Record<string, number>) {\n${SAMPLE_BLOCK}\n}\n` });
      expect(runDuplicateLint(root)).toBe(1);
      expect(errorSpy.mock.calls[0]?.[0]).toBe("lint:duplicates src/alpha.ts <-> src/beta.ts: 1 duplicate block(s) exceeds ceiling of 0");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lowers ceilings on update without permitting increases unless explicitly allowed", () => {
    const blocks = findCrossFileDuplicates([
      { file: "src/a.ts", lines: normalizeLines(SAMPLE_BLOCK) },
      { file: "src/b.ts", lines: normalizeLines(SAMPLE_BLOCK) },
    ]);
    expect(blocks).toHaveLength(1);
    const counts = countByPair(blocks);
    const pair = "src/a.ts <-> src/b.ts";

    expect(checkRatchet(blocks, { pairs: {} })).toHaveLength(1);
    expect(checkRatchet(blocks, { pairs: { [pair]: 1 } })).toEqual([]);
    expect(updateRatchet(counts, { pairs: { [pair]: 3, "src/old.ts <-> src/gone.ts": 1 } })).toEqual({ pairs: { [pair]: 1 } });
    expect(updateRatchet(counts, { pairs: {} }, true)).toEqual({ pairs: { [pair]: 1 } });
  });

  it("derives PROCEEDS_ALIASES net-proceeds headers from NET_PROCEEDS_HEADERS", () => {
    const proceedsSet = new Set(PROCEEDS_ALIASES);
    for (const header of NET_PROCEEDS_HEADERS) {
      expect(proceedsSet.has(header)).toBe(true);
    }
  });
});
