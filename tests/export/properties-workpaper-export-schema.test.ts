import { describe, expect, it } from "vitest";
import {
  buildWorkpaperBundle,
  derivedArtifacts,
  MANIFEST_PATH,
  SNAPSHOT_PATH,
  sha256Hex,
  snapshotDocument,
  WORKPAPER_SCHEMA_VERSION,
} from "../../src/export/workpaper/workpaper-bundle.js";
import { verifyWorkpaperBundle } from "../../src/export/workpaper/workpaper-verify.js";
import { readCanonicalZip, type WorkpaperZipEntry, writeCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [{ id: "w1", owner: "primary", employer: "Northwind Holdings LLC", box1WagesCents: 8_500_000, box2FedWithheldCents: 900_000 }],
} as const;

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const entriesOf = (zip: Uint8Array) => {
  const read = readCanonicalZip(zip);
  if (!read.ok) throw new Error(read.error);
  return read.entries;
};
const artifactText = (entries: WorkpaperZipEntry[], path: string) => text(entries.find((entry) => entry.path === path)!.bytes);
const rowIndex = (transferSheet: string, line: string) =>
  transferSheet.split("\n").findIndex((row) => row.startsWith(`Form 1040 | ${line} |`));

function buildCurrentZip(input: TaxReturnInput) {
  const built = buildWorkpaperBundle(input, { mode: "full" });
  if (!built.ok) throw new Error(built.error);
  return built.zip;
}

function asLegacyV2Zip(currentZip: Uint8Array, input: TaxReturnInput): Uint8Array {
  const legacyDerived = new Map(derivedArtifacts(input, calculateReturn(input), 2).entries.map((entry) => [entry.path, entry.bytes]));
  const encoder = new TextEncoder();
  const entries = entriesOf(currentZip).map((entry) => {
    if (entry.path === MANIFEST_PATH) return entry;
    if (entry.path === SNAPSHOT_PATH) return { ...entry, bytes: encoder.encode(snapshotDocument(input, "full", 2)) };
    const legacyBytes = legacyDerived.get(entry.path);
    return legacyBytes ? { ...entry, bytes: legacyBytes } : entry;
  });
  const manifestEntry = entries.find((entry) => entry.path === MANIFEST_PATH)!;
  const manifest = JSON.parse(text(manifestEntry.bytes));
  manifest.schemaVersion = 2;
  manifest.snapshotFormat = "taxharness-workpaper-return/2";
  manifest.entries = entries
    .filter((entry) => entry.path !== MANIFEST_PATH)
    .map((entry) => ({ path: entry.path, sha256: sha256Hex(entry.bytes), bytes: entry.bytes.length }));
  manifestEntry.bytes = encoder.encode(`${JSON.stringify(manifest)}\n`);
  return writeCanonicalZip(entries);
}

describe("workpaper export schema compatibility", () => {
  it("keeps pre-upgrade v2 export bytes verifiable while current bundles use form-order exports", () => {
    const input = TaxReturnInputSchema.parse(INPUT);
    const currentZip = buildCurrentZip(input);
    const currentEntries = entriesOf(currentZip);
    const manifest = JSON.parse(text(currentEntries.find((entry) => entry.path === MANIFEST_PATH)!.bytes));
    expect(manifest.schemaVersion).toBe(WORKPAPER_SCHEMA_VERSION);
    expect(WORKPAPER_SCHEMA_VERSION).toBe(3);

    const currentTransfer = artifactText(currentEntries, "transfer-sheet.txt");
    expect(rowIndex(currentTransfer, "24")).toBeGreaterThanOrEqual(0);
    expect(rowIndex(currentTransfer, "24")).toBeLessThan(rowIndex(currentTransfer, "25d"));
    expect(artifactText(currentEntries, "export.txf")).toContain("PNorthwind Holdings LLC");
    expect(verifyWorkpaperBundle(currentZip).ok).toBe(true);

    const legacyDerived = derivedArtifacts(input, calculateReturn(input), 2).entries;
    const legacyTransfer = artifactText(legacyDerived, "transfer-sheet.txt");
    expect(rowIndex(legacyTransfer, "25d")).toBeGreaterThanOrEqual(0);
    expect(rowIndex(legacyTransfer, "25d")).toBeLessThan(rowIndex(legacyTransfer, "24"));
    const legacyTxf = artifactText(legacyDerived, "export.txf");
    expect(legacyTxf).toContain("PW-2 wages");
    expect(legacyTxf).not.toContain("PNorthwind Holdings LLC");

    expect(verifyWorkpaperBundle(asLegacyV2Zip(currentZip, input))).toMatchObject({
      ok: true,
      recomputation: { status: "match", driftCents: 0 },
    });
  });
});
