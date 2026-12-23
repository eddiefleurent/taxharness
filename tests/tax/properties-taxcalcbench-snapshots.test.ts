import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeExtractedInput } from "../../scripts/eval/taxcalcbench/mapper.js";
import { captureSynthetic, digestPriorReturn, snapshot } from "../../scripts/eval/taxcalcbench/snapshots.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const id = "ty25-us-001";
const files = [{ filename: "w2.pdf", content: new Uint8Array([1, 2, 3]) }];
const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", w2s: [] });
describe("synthetic TaxCalcBench extraction snapshots", () => {
  it("replays without a second capture, recalculates current answers and rejects stale or corrupt inputs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tcb-test-"));
    try {
      let calls = 0;
      const capture = async () => {
        calls++;
        return {
          taxInput: {
            ...base,
            w2s: [{ id: "w", owner: "primary" as const, employer: "Synthetic", box1WagesCents: 5000000, box2FedWithheldCents: 100000 }],
          },
          models: { extractorA: "test" },
          costUsd: 0.01,
          pagesNeedingReview: 1,
          warnings: 0,
        };
      };
      await expect(snapshot(dir, id, files, base)).rejects.toThrow("Missing snapshot");
      expect((await snapshot(dir, id, files, base, capture)).fresh).toBe(true);
      const replay = await snapshot(dir, id, files, base);
      expect(replay.fresh).toBe(false);
      expect(replay.data.pagesNeedingReview).toBe(1);
      const current = { ...base, fedEstimatedPaymentsCents: 40000 };
      const input = mergeExtractedInput(current, replay.data.taxInput);
      expect(calculateReturn(input).federal.wagesCents).toBe(5000000);
      expect(input.fedEstimatedPaymentsCents).toBe(40000);
      expect((await snapshot(dir, id, files, current, capture)).fresh).toBe(false);
      await expect(snapshot(dir, id, [{ ...files[0]!, content: new Uint8Array([9]) }], base, capture)).rejects.toThrow("mismatch");
      await expect(snapshot(dir, id, files, { ...base, filingStatus: "mfj" }, capture)).rejects.toThrow("mismatch");
      writeFileSync(join(dir, `${id}.json`), "{");
      await expect(snapshot(dir, id, files, base, capture)).rejects.toThrow("Unreadable");
      expect(calls).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("records and verifies priorReturnDigest only when the snapshot contains it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tcb-test-"));
    try {
      const prior = new Uint8Array([4, 5, 6]);
      const digest = digestPriorReturn(prior);
      const capture = async () => ({ taxInput: base, models: {}, costUsd: 0, pagesNeedingReview: 0, warnings: 0 });
      const captured = await snapshot(dir, id, files, base, capture, digest);
      expect(captured.data.priorReturnDigest).toBe(digest);
      expect((await snapshot(dir, id, files, base, undefined, digest)).fresh).toBe(false);
      await expect(snapshot(dir, id, files, base, undefined, digestPriorReturn(new Uint8Array([9])))).rejects.toThrow("mismatch");
      const legacyDir = mkdtempSync(join(tmpdir(), "tcb-test-"));
      try {
        await snapshot(legacyDir, id, files, base, capture);
        expect((await snapshot(legacyDir, id, files, base, undefined, digest)).data.priorReturnDigest).toBeUndefined();
      } finally {
        rmSync(legacyDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("rejects modified synthetic files before reaching the gateway", async () => {
    await expect(captureSynthetic(id, files, base)).rejects.toThrow("Upload refused");
  });
});

it.each([401, 402, 403, 429, 200])("blocks queued and subsequent calls on gateway failure %i", async (status) => {
  const { liveTransport } = await import("../../scripts/eval/taxcalcbench/live-transport.js");
  let calls = 0;
  const transport = liveTransport((async () => {
    calls++;
    return Response.json({ error: { code: 402 } }, { status });
  }) as typeof fetch);
  const results = await Promise.allSettled([1, 2, 3].map(() => transport.fetchImpl("https://example.invalid")));
  expect(results.map((row) => row.status)).toEqual(["rejected", "rejected", "rejected"]);
  expect(transport.check).toThrow("Paid capture stopped");
  expect(calls).toBe(1);
});
