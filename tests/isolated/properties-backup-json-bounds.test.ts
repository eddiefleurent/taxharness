import { createHash } from "node:crypto";
import * as fc from "fast-check";
import { expect, it, vi } from "vitest";
import { ReturnJsonError } from "../../src/security/json-guard.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";
import { createArchive, readArchive } from "../../src/ui/amend/filed-archive.js";
import { readSnapshotFile } from "../../src/ui/draft/snapshot-file.js";
import { canonicalJson, parseSnapshot } from "../../src/workspace/return-snapshot.js";

it("accepts signed legacy and portable backups and preserves the filed copy", async () => {
  const options = { taxYear: 2025, state: "NC", filingStatus: "single", roundingMode: "cents" };
  const taxInput = AuditInputSchema.parse(options);
  const archive = await createArchive(taxInput, calculateReturn(taxInput));
  expect(await readArchive(JSON.stringify(archive), 2025)).toEqual(archive);
  for (const version of [1, 2]) {
    const body = {
      options,
      taxInput,
      confirmations: {},
      importWarnings: [],
      ...(version === 2 && {
        answers: { jobs: "1" },
        inventory: [],
        filingProgress: {},
        deferredCategories: [],
        checkedTransferLines: [],
        expectedIncomeTypes: [],
        filedArchives: [archive],
      }),
    };
    const checksum = `sha256:${createHash("sha256").update(canonicalJson(body)).digest("hex")}`;
    const result = await parseSnapshot(
      JSON.stringify({ format: "taxharness-return-snapshot", version, body, checksum, savedAt: "2026-01-01T00:00:00.000Z" }),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { taxInput, ...(version === 2 && { answers: { jobs: "1" }, filedArchives: [archive] }) },
    });
  }
});

async function rejectedBeforeParse(text: string, message: RegExp) {
  const spy = vi.spyOn(JSON, "parse");
  try {
    const result = await parseSnapshot(text);
    const failure: unknown = await readArchive(text, 2025).catch((error: unknown) => error);
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    expect(calls).toBe(0);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(message) });
    expect(failure).toBeInstanceOf(ReturnJsonError);
    expect(String(failure)).toMatch(message);
    expect(JSON.stringify(result) + String(failure)).not.toContain("PRIVATE_MARKER");
  } finally {
    spy.mockRestore();
  }
}

it("refuses oversized plaintext, opaque ciphertext and multibyte data before parsing", async () => {
  for (const key of ["body", "ciphertext"])
    await rejectedBeforeParse(`{"${key}":"PRIVATE_MARKER${"x".repeat(20 * 1024 * 1024)}"}`, /too large/);
  await rejectedBeforeParse(`"PRIVATE_MARKER${"界".repeat(7_000_000)}"`, /too large/);
  const file = new File([new Uint8Array(20 * 1024 * 1024 + 1)], "backup.json");
  const read = vi.spyOn(file, "text");
  expect(await readSnapshotFile(file)).toMatchObject({ ok: false, error: expect.stringMatching(/too large/) });
  expect(read).not.toHaveBeenCalled();
});

it("rejects nested containers before parsing and never reports private tokens", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 65, max: 20000 }), async (depth) => {
      await rejectedBeforeParse(`${"[".repeat(depth)}"PRIVATE_MARKER"${"]".repeat(depth)}`, /complex/);
    }),
    { numRuns: 15 },
  );
  for (const raw of ['{"PRIVATE_MARKER":1}', '{"PRIVATE_MARKER":']) {
    expect(JSON.stringify(await parseSnapshot(raw))).not.toContain("PRIVATE_MARKER");
    await expect(readArchive(raw, 2025)).rejects.toThrow(ReturnJsonError);
  }
});

it("reports unknown snapshot keys without disclosing names or values", async () => {
  expect(await parseSnapshot(JSON.stringify({ PRIVATE_KEY: "PRIVATE_VALUE" }))).toEqual({
    ok: false,
    error: "Invalid return snapshot. Unrecognized key.",
  });
});
