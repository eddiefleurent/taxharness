import { createHash } from "node:crypto";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildWorkpaperBundle, derivedArtifacts, snapshotDocument } from "../../src/export/workpaper/workpaper-bundle.js";
import { verifyWorkpaperBundle } from "../../src/export/workpaper/workpaper-verify.js";
import { readCanonicalZip, type WorkpaperZipEntry, writeCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { containsUnmaskedTin } from "../../src/redaction/tax-ids.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { partYear, wage as stateWage } from "../helpers/properties-multistate-apportionment-helpers.js";

const PII = ["Jordan Example", "123-45-6789", "Northwind Holdings LLC", "742 Evergreen Terrace", "98-7654321"];
const wageReturn = (wagesCents: number, withheldCents = 0): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  w2s: [
    { id: "w1", owner: "primary", employer: "Northwind Holdings LLC", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents },
  ],
});
const FIXTURES: Record<string, TaxReturnInputDraft> = {
  wages: wageReturn(8_500_000, 900_000),
  k1: {
    taxYear: 2025,
    filingStatus: "single",
    w2s: [{ id: "w", employer: "Employer", owner: "primary", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
    sCorpBases: [{ id: "b", entityName: "Northwind Holdings LLC", k1Id: "b", beginningStockBasisCents: 3_000_000 }],
    scheduleK1s: [
      {
        id: "a",
        entityName: "Private Entity a",
        form: "1120S",
        materialParticipation: true,
        ordinaryBusinessCents: 10_000_000,
        qbiIncomeCents: 10_000_000,
      },
      {
        id: "b",
        entityName: "Northwind Holdings LLC",
        form: "1120S",
        materialParticipation: true,
        ordinaryBusinessCents: -8_000_000,
        qbiIncomeCents: -8_000_000,
      },
    ],
  },
  international: {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w", employer: "Jordan Example", owner: "primary", box1WagesCents: 18_000_000, box2FedWithheldCents: 0 }],
    foreignEarnedIncome: [
      {
        owner: "primary",
        qualifyingTest: "physical_presence",
        qualifyingDays: 365,
        physicalPresenceFullDays: 340,
        foreignEarnedWagesCents: 18_000_000,
        housingExpensesCents: 4_000_000,
      },
    ],
  },
  multistate: {
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    w2s: [stateWage("a", "NC", 4_000_000, 100_000), stateWage("b", "CA", 6_000_000, 200_000)],
    partYearStates: [partYear("NC", 0.4), partYear("CA", 0.6)],
  },
};

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function build(input: unknown, mode: "full" | "redacted" = "full", filingPacketPdf?: Uint8Array) {
  const built = buildWorkpaperBundle(input, { mode, ...(filingPacketPdf && { filingPacketPdf }) });
  if (!built.ok) throw new Error(`build failed: ${built.error}`);
  return built.zip;
}
function entriesOf(zip: Uint8Array): WorkpaperZipEntry[] {
  const read = readCanonicalZip(zip);
  if (!read.ok) throw new Error(read.error);
  return read.entries;
}
function resealManifest(entries: WorkpaperZipEntry[]): Uint8Array {
  const manifestEntry = entries.find((entry) => entry.path === "manifest.json")!;
  const manifest = JSON.parse(text(manifestEntry.bytes));
  manifest.entries = entries
    .filter((entry) => entry.path !== "manifest.json")
    .map((entry) => ({ path: entry.path, sha256: sha(entry.bytes), bytes: entry.bytes.length }));
  manifestEntry.bytes = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
  return writeCanonicalZip(entries);
}
interface RawZipEntrySpec {
  name: string;
  payload: Uint8Array;
  localOffsetOverride?: number;
  compressedSizeOverride?: number;
  gapBefore?: number;
}
function rawZipWithLayout(specs: RawZipEntrySpec[], trailingGap = 0): Uint8Array {
  const pack = (...pairs: number[]) => {
    const out: number[] = [];
    for (let i = 0; i < pairs.length; i += 2) {
      for (let j = 0; j < pairs[i + 1]!; j++) out.push((pairs[i]! >>> (8 * j)) & 0xff);
    }
    return Uint8Array.from(out);
  };
  const enc = new TextEncoder();
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];
  let localLen = 0;
  let centralLen = 0;
  for (const spec of specs) {
    if (spec.gapBefore) {
      localChunks.push(new Uint8Array(spec.gapBefore));
      localLen += spec.gapBefore;
    }
    const nameBytes = enc.encode(spec.name);
    const offset = spec.localOffsetOverride ?? localLen;
    const len = spec.payload.length;
    if (spec.localOffsetOverride === undefined) {
      const hdr = pack(0x04034b50, 4, 20, 2, 0x800, 2, 0, 2, 0, 4, 0, 4, len, 4, len, 4, nameBytes.length, 2, 0, 2);
      localChunks.push(hdr, nameBytes, spec.payload);
      localLen += hdr.length + nameBytes.length + len;
    }
    const csize = spec.compressedSizeOverride ?? len;
    const chdr = pack(0x02014b50, 4, 20, 2, 20, 2, 0x800, 2, 0, 2, 0, 4, 0, 4, csize, 4, len, 4, nameBytes.length, 2, 0, 12, offset, 4);
    centralChunks.push(chdr, nameBytes);
    centralLen += chdr.length + nameBytes.length;
  }
  if (trailingGap > 0) {
    localChunks.push(new Uint8Array(trailingGap));
    localLen += trailingGap;
  }
  const end = pack(0x06054b50, 4, 0, 4, specs.length, 2, specs.length, 2, centralLen, 4, localLen, 4, 0, 2);
  const out = new Uint8Array(localLen + centralLen + end.length);
  let pos = 0;
  for (const chunk of [...localChunks, ...centralChunks, end]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}
function rawZip(names: string[]): Uint8Array {
  return rawZipWithLayout(names.map((name) => ({ name, payload: new Uint8Array() })));
}

describe("workpaper bundles: deterministic packaging", () => {
  it("produces identical bytes for the same return regardless of key order or object identity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 40_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.constantFrom("full", "redacted"),
        (wages, withheld, mode) => {
          const input = wageReturn(wages, Math.min(wages, withheld));
          const reordered = Object.fromEntries(Object.entries(structuredClone(input)).reverse());
          expect(sha(build(input, mode))).toBe(sha(build(reordered, mode)));
        },
      ),
      { numRuns: 20 },
    );
  });

  it("lists every archive entry except the manifest in the manifest with its SHA-256 and byte length", () => {
    for (const input of Object.values(FIXTURES)) {
      const entries = entriesOf(build(input));
      const manifest = JSON.parse(text(entries.find((entry) => entry.path === "manifest.json")!.bytes));
      const listed = manifest.entries.map((entry: { path: string }) => entry.path);
      expect(listed).toEqual(entries.map((entry) => entry.path).filter((path) => path !== "manifest.json"));
      for (const entry of manifest.entries) {
        const file = entries.find((candidate) => candidate.path === entry.path)!;
        expect(entry).toEqual({ path: file.path, sha256: sha(file.bytes), bytes: file.bytes.length });
      }
      expect(listed).toEqual(
        expect.arrayContaining([
          "return-snapshot.taxharness.json",
          "receipts.json",
          "line-provenance.json",
          "readiness.json",
          "transfer-sheet.txt",
          "calculation-result.json",
        ]),
      );
    }
  });
});

describe("workpaper bundles: offline verification", () => {
  it("verifies K-1, international, multistate and wage fixtures in both modes with zero-cent recomputation drift", () => {
    for (const [name, input] of Object.entries(FIXTURES)) {
      for (const mode of ["full", "redacted"] as const) {
        const report = verifyWorkpaperBundle(build(input, mode));
        expect({ name, mode, ok: report.ok, error: report.error }).toEqual({ name, mode, ok: true, error: undefined });
        expect(report.recomputation).toEqual({ status: "match", driftCents: 0, mismatches: [] });
        expect(report.artifacts.every((artifact) => artifact.status === "ok")).toBe(true);
      }
    }
  });

  it("rejects a bundle whose entry bytes change without a matching manifest", () => {
    const entriesBase = entriesOf(build(FIXTURES.k1));
    fc.assert(
      fc.property(fc.nat(entriesBase.length - 1), fc.nat(), fc.integer({ min: 1, max: 255 }), (pick, at, xor) => {
        const entries = entriesOf(build(FIXTURES.k1));
        const targets = entries.filter((entry) => entry.path !== "manifest.json" && entry.bytes.length > 0);
        const target = targets[pick % targets.length]!;
        const bytes = target.bytes.slice();
        bytes[at % bytes.length]! ^= xor;
        target.bytes = bytes;
        const report = verifyWorkpaperBundle(writeCanonicalZip(entries));
        expect(report.ok).toBe(false);
        expect(report.error).toBe("artifact_hash_mismatch");
        expect(report.artifacts.find((artifact) => artifact.path === target.path)?.status).toBe("hash_mismatch");
      }),
      { numRuns: 25 },
    );
  });

  it("rejects a resealed bundle whose recorded result drifts by any number of cents and reports the exact drift", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), fc.boolean(), (cents, negative) => {
        const entries = entriesOf(build(FIXTURES.wages));
        const resultEntry = entries.find((entry) => entry.path === "calculation-result.json")!;
        const result = JSON.parse(text(resultEntry.bytes));
        result.federal.totalTaxCents += negative ? -cents : cents;
        resultEntry.bytes = new TextEncoder().encode(JSON.stringify(result));
        const report = verifyWorkpaperBundle(resealManifest(entries));
        expect(report.ok).toBe(false);
        expect(report.error).toBe("calculation_drift");
        expect(report.recomputation.driftCents).toBe(cents);
        expect(report.recomputation.mismatches).toEqual([
          { path: "federal.totalTaxCents", recorded: expect.any(Number), recomputed: expect.any(Number) },
        ]);
      }),
      { numRuns: 15 },
    );
  });

  it("rejects a resealed bundle whose return snapshot was edited, even with consistent hashes", () => {
    const entries = entriesOf(build(FIXTURES.wages));
    const snapshot = entries.find((entry) => entry.path === "return-snapshot.taxharness.json")!;
    snapshot.bytes = new TextEncoder().encode(text(snapshot.bytes).replace('"box1WagesCents": 8500000', '"box1WagesCents": 8500001'));
    const report = verifyWorkpaperBundle(resealManifest(entries));
    expect(report.ok).toBe(false);
    expect(["calculation_drift", "non_canonical_snapshot"]).toContain(report.error);
  });

  it("fails closed on path traversal, absolute, nested or duplicate entry names", () => {
    for (const names of [
      ["../evil.json"],
      ["/etc/passwd"],
      ["a/b.json"],
      ["a\\b.json"],
      ["manifest.json", "manifest.json"],
      ["Manifest.JSON"],
    ]) {
      const report = verifyWorkpaperBundle(rawZip(names));
      expect(report.ok).toBe(false);
      expect(["unsafe_entry_path", "duplicate_entry_path", "non_canonical_archive"]).toContain(report.error);
    }
    expect(() => writeCanonicalZip([{ path: "../x", bytes: new Uint8Array() }])).toThrow(RangeError);
  });

  it("never accepts arbitrary bytes or a truncated bundle", () => {
    const zip = build(FIXTURES.wages);
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 512 }), fc.nat(zip.length - 1), (noise, cut) => {
        expect(verifyWorkpaperBundle(noise).ok).toBe(false);
        expect(verifyWorkpaperBundle(zip.slice(0, cut)).ok).toBe(false);
      }),
      { numRuns: 40 },
    );
  });

  it("rejects overlapping central directory entries, local gaps, and compressed-size mismatches", () => {
    const sharedPayload = new Uint8Array(256 * 1024);
    const overlapping = rawZipWithLayout([
      { name: "e00.bin", payload: sharedPayload },
      ...Array.from({ length: 63 }, (_, i) => ({
        name: `e${String(i + 1).padStart(2, "0")}.bin`,
        payload: sharedPayload,
        localOffsetOverride: 0,
      })),
    ]);
    expect(readCanonicalZip(overlapping)).toEqual({ ok: false, error: "non_canonical_archive" });
    expect(verifyWorkpaperBundle(overlapping).error).toBe("non_canonical_archive");

    fc.assert(
      fc.property(fc.integer({ min: 1, max: 64 }), fc.boolean(), (gap, trailing) => {
        const payload = new Uint8Array([1, 2, 3, 4]);
        const gapped = trailing
          ? rawZipWithLayout([{ name: "a.bin", payload }], gap)
          : rawZipWithLayout([
              { name: "a.bin", payload },
              { name: "b.bin", payload, gapBefore: gap },
            ]);
        expect(readCanonicalZip(gapped)).toEqual({ ok: false, error: "non_canonical_archive" });
      }),
      { numRuns: 20 },
    );

    const mismatchedCompressed = rawZipWithLayout([{ name: "a.bin", payload: new Uint8Array([1, 2, 3]), compressedSizeOverride: 2 }]);
    expect(readCanonicalZip(mismatchedCompressed)).toEqual({ ok: false, error: "non_canonical_archive" });
  });

  it("accepts empty canonical archives and zero-byte entries cleanly", () => {
    const empty = writeCanonicalZip([]);
    expect(empty.length).toBe(22);
    expect(readCanonicalZip(empty)).toEqual({ ok: true, entries: [] });

    const withZeroByte = writeCanonicalZip([
      { path: "a.txt", bytes: new Uint8Array() },
      { path: "b.txt", bytes: new Uint8Array([7, 8]) },
      { path: "c.txt", bytes: new Uint8Array() },
    ]);
    expect(readCanonicalZip(withZeroByte)).toEqual({
      ok: true,
      entries: [
        { path: "a.txt", bytes: new Uint8Array() },
        { path: "b.txt", bytes: new Uint8Array([7, 8]) },
        { path: "c.txt", bytes: new Uint8Array() },
      ],
    });
  });

  it("rejects oversized writeCanonicalZip inputs before hashing entry buffers", () => {
    const chunk = new Uint8Array(8 * 1024 * 1024);
    let payloadReads = 0;
    const guarded = new Proxy(chunk, {
      get(target, prop) {
        if (prop !== "length" && prop !== "byteLength") payloadReads += 1;
        return Reflect.get(target, prop, target);
      },
    });
    const oversized = Array.from({ length: 33 }, (_, i) => ({ path: `e${String(i).padStart(2, "0")}.bin`, bytes: guarded }));
    expect(() => writeCanonicalZip(oversized)).toThrow(RangeError);
    expect(payloadReads).toBe(0);
  });
});

describe("workpaper bundles: redacted mode", () => {
  it("strips names, employers, addresses and TINs from every artifact while keeping the calculation identical", () => {
    const input: TaxReturnInputDraft = {
      ...wageReturn(7_200_000, 500_000),
      scheduleCBusinesses: [
        {
          id: "c1",
          owner: "primary",
          businessName: "Jordan Example",
          businessAddress: "742 Evergreen Terrace",
          ein: "98-7654321",
          grossReceiptsCents: 2_000_000,
        },
      ],
      federalDependentCredits: {
        dependents: [
          {
            eicDetails: { firstName: "Jordan", lastName: "Example", ssn: "123-45-6789", birthYear: 2015 },
            qualifyingChildUnder17: true,
            age: 10,
            tin: "work_ssn",
          },
        ],
      },
    };
    const full = entriesOf(build(input, "full"));
    const redacted = entriesOf(build(input, "redacted"));
    for (const entry of redacted) for (const value of PII) expect(text(entry.bytes), `${entry.path} leaks`).not.toContain(value);
    const resultOf = (entries: WorkpaperZipEntry[]) =>
      JSON.parse(text(entries.find((entry) => entry.path === "calculation-result.json")!.bytes)).federal;
    expect(resultOf(redacted).totalTaxCents).toBe(resultOf(full).totalTaxCents);
    expect(resultOf(redacted).refundOrOwedCents).toBe(resultOf(full).refundOrOwedCents);
    expect(JSON.parse(text(redacted.find((entry) => entry.path === "manifest.json")!.bytes)).mode).toBe("redacted");
    expect(verifyWorkpaperBundle(build(input, "redacted")).ok).toBe(true);
  });

  it("refuses a filing packet PDF in redacted mode, and keeps one byte-for-byte in full mode", () => {
    const pdf = new TextEncoder().encode("%PDF-1.7 placeholder");
    expect(buildWorkpaperBundle(FIXTURES.wages, { mode: "redacted", filingPacketPdf: pdf })).toEqual({
      ok: false,
      error: "pdf_not_allowed_in_redacted_mode",
    });
    const entries = entriesOf(build(FIXTURES.wages, "full", pdf));
    expect(entries.find((entry) => entry.path === "filing-packet.pdf")?.bytes).toEqual(pdf);
    expect(verifyWorkpaperBundle(build(FIXTURES.wages, "full", pdf)).ok).toBe(true);
  });

  it("flags a bundle that claims redacted mode but still carries a TIN", () => {
    const entries = entriesOf(build(FIXTURES.wages, "redacted"));
    const snapshot = entries.find((entry) => entry.path === "return-snapshot.taxharness.json")!;
    snapshot.bytes = new TextEncoder().encode(text(snapshot.bytes).replace('"[organization 1]"', '"123-45-6789"'));
    const report = verifyWorkpaperBundle(resealManifest(entries));
    expect(report.ok).toBe(false);
    expect(report.error).toBe("redaction_incomplete");
  });

  it("redacts all eight structured organization and identifier keys across all ten schema paths with zero calculation drift", () => {
    const secrets = [
      "State Tech University",
      "Harbor Credit Bank",
      "4321",
      "Acme Robotics Corp",
      "DEP-INS-7741",
      "8899",
      "6543",
      "Helios Bio Inc",
      "Nova Labs Inc",
      "Summit Brokerage LLC",
    ];
    const input: TaxReturnInputDraft = {
      ...wageReturn(12_000_000, 1_500_000),
      form8863: {
        students: [
          {
            id: "s1",
            creditType: "aotc",
            qualifiedExpensesCents: 400_000,
            details: { institution: "State Tech University", name: "Jordan Example" },
          },
        ],
      },
      form1099Cs: [{ creditor: "Harbor Credit Bank", accountLast4: "4321", box2AmountOfDebtDischargedCents: 150_000 }],
      isoExercises: [
        {
          id: "iso1",
          corporation: "Acme Robotics Corp",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 25_000_000,
          sharesTransferred: 100,
          bargainElementCents: 150_000,
        },
      ],
      scheduleA: {
        longTermCarePremiums: [
          { owner: "dependent", insuredAge: 55, insuredId: "DEP-INS-7741", premiumsPaidCents: 150_000 },
          { owner: "dependent", insuredAge: 55, insuredId: "DEP-INS-7741", premiumsPaidCents: 150_000 },
        ],
      },
      form1099Ltcs: [{ payer: "Harbor Care Insurance", accountLast4: "8899", box1GrossLtcBenefitsCents: 200_000 }],
      scheduleK1s: [
        { id: "k1-1", entityName: "Northwind Holdings LLC", form: "1065", accountLast4: "6543", ordinaryBusinessCents: 300_000 },
      ],
      capitalLots: [
        {
          id: "lot1",
          source: "1099-b",
          broker: "Summit Brokerage LLC",
          description: "QSBS Lot 1",
          term: "long",
          dateAcquired: "2018-01-15",
          dateSold: "2025-06-15",
          proceedsCents: 800_000_000,
          costBasisCents: 100_000_000,
          isQsbs: true,
          qsbsIssuer: "Helios Bio Inc",
          qsbsAcquiredDate: "2018-01-15",
        },
        {
          id: "lot2",
          source: "1099-b",
          broker: "Summit Brokerage LLC",
          description: "QSBS Lot 2",
          term: "long",
          dateAcquired: "2018-02-15",
          dateSold: "2025-07-15",
          proceedsCents: 700_000_000,
          costBasisCents: 100_000_000,
          isQsbs: true,
          qsbsIssuer: "Helios Bio Inc",
          qsbsAcquiredDate: "2018-02-15",
          section1045RolloverCostCents: 50_000_000,
          section1045ReplacementDate: "2025-08-15",
          section1045ReplacementIssuer: "Nova Labs Inc",
        },
      ],
      carryoverLedger: {
        version: 1,
        sourceYear: 2024,
        provenance: "calculated",
        entries: [],
        expectedDocuments: [{ form: "brokerage", issuer: "Summit Brokerage LLC" }],
        warnings: [],
      },
    };
    const full = entriesOf(build(input, "full"));
    const redactedZip = build(input, "redacted");
    const redacted = entriesOf(redactedZip);
    for (const entry of redacted) {
      const content = text(entry.bytes);
      for (const secret of secrets) expect(content, `${entry.path} leaks ${secret}`).not.toContain(secret);
    }
    const snapshot = JSON.parse(text(redacted.find((entry) => entry.path === "return-snapshot.taxharness.json")!.bytes)).taxInput;
    expect(snapshot.scheduleA.longTermCarePremiums[0].insuredId).toBe(snapshot.scheduleA.longTermCarePremiums[1].insuredId);
    expect(snapshot.capitalLots[0].qsbsIssuer).toBe(snapshot.capitalLots[1].qsbsIssuer);
    const resultOf = (entries: WorkpaperZipEntry[]) =>
      JSON.parse(text(entries.find((entry) => entry.path === "calculation-result.json")!.bytes)).federal;
    expect(resultOf(redacted).totalTaxCents).toBe(resultOf(full).totalTaxCents);
    expect(resultOf(redacted).refundOrOwedCents).toBe(resultOf(full).refundOrOwedCents);
    const report = verifyWorkpaperBundle(redactedZip);
    expect(report.ok).toBe(true);
    expect(report.recomputation).toEqual({ status: "match", driftCents: 0, mismatches: [] });
  });

  it("rejects redacted bundles with unredacted structured fields or TINs in other entries, while allowing empty strings", () => {
    const withEmpty: TaxReturnInputDraft = {
      ...wageReturn(8_500_000, 900_000),
      form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, details: { institution: "   " } }] },
    };
    expect(verifyWorkpaperBundle(build(withEmpty, "redacted")).ok).toBe(true);

    const unredactedEntries = entriesOf(build(FIXTURES.wages, "redacted"));
    const snapshot = unredactedEntries.find((entry) => entry.path === "return-snapshot.taxharness.json")!;
    snapshot.bytes = new TextEncoder().encode(text(snapshot.bytes).replace('"[organization 1]"', '"Unredacted Corp"'));
    const unredactedReport = verifyWorkpaperBundle(resealManifest(unredactedEntries));
    expect(unredactedReport.ok).toBe(false);
    expect(unredactedReport.error).toBe("redaction_incomplete");

    const smuggledTinEntries = entriesOf(build(FIXTURES.wages, "redacted"));
    smuggledTinEntries.push({ path: "extra-unredacted.txt", bytes: new TextEncoder().encode("SSN 123-45-6789\n") });
    const smuggledTinReport = verifyWorkpaperBundle(resealManifest(smuggledTinEntries));
    expect(smuggledTinReport.ok).toBe(false);
    expect(smuggledTinReport.error).toBe("redaction_incomplete");
  });

  it("rejects extra manifest entries in both full and redacted modes with unexpected artifact status", () => {
    for (const mode of ["full", "redacted"] as const) {
      const entries = entriesOf(build(FIXTURES.wages, mode));
      entries.push({ path: "extra-unredacted.txt", bytes: new TextEncoder().encode("smuggled payload\n") });
      const report = verifyWorkpaperBundle(resealManifest(entries));
      expect(report.ok).toBe(false);
      expect(report.error).toBe("derived_artifact_drift");
      expect(report.artifacts.find((artifact) => artifact.path === "extra-unredacted.txt")?.status).toBe("unexpected");
    }
  });

  it("ignores validated manifest sha256 digests during TIN scanning while still rejecting TINs in manifest text fields", () => {
    let matchedCount = 0;
    for (let wagesCents = 1; wagesCents <= 250 && matchedCount < 2; wagesCents += 1) {
      const input: TaxReturnInputDraft = { ...wageReturn(wagesCents), priorShortTermLossCarryforwardCents: 0 };
      const zip = build(input, "redacted");
      const manifestEntry = entriesOf(zip).find((entry) => entry.path === "manifest.json");
      if (!manifestEntry) throw new Error("missing manifest.json");
      const manifest = JSON.parse(text(manifestEntry.bytes));
      if (!manifest.entries.some((entry: { sha256: string }) => containsUnmaskedTin(entry.sha256))) continue;
      matchedCount += 1;
      const report = verifyWorkpaperBundle(zip);
      expect(report.ok).toBe(true);
      expect(report.recomputation).toEqual({ status: "match", driftCents: 0, mismatches: [] });
    }
    expect(matchedCount).toBe(2);

    const tamperedEntries = entriesOf(build(FIXTURES.wages, "redacted"));
    const manifestEntry = tamperedEntries.find((entry) => entry.path === "manifest.json");
    if (!manifestEntry) throw new Error("missing manifest.json");
    const manifest = JSON.parse(text(manifestEntry.bytes));
    manifest.omitted = [{ path: "filing-packet.pdf", reason: "SSN 123-45-6789" }];
    manifestEntry.bytes = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
    const report = verifyWorkpaperBundle(writeCanonicalZip(tamperedEntries));
    expect(report.ok).toBe(false);
    expect(report.error).toBe("redaction_incomplete");
  });

  it("verifies both current export-readiness bundles and legacy v1 filing-readiness bundles on diverging itemized returns", () => {
    const diverging: TaxReturnInputDraft = {
      ...wageReturn(8_500_000, 1_400_000),
      roundingMode: "wholeDollar",
      itemizedDeductionsCents: 2_500_000,
    };
    const parsed = TaxReturnInputSchema.parse(diverging);
    const v2Entries = entriesOf(build(diverging, "full"));
    const v2Manifest = JSON.parse(text(v2Entries.find((e) => e.path === "manifest.json")!.bytes));
    expect(v2Manifest.schemaVersion).toBe(3);
    expect(
      JSON.parse(text(v2Entries.find((e) => e.path === "readiness.json")!.bytes)).reasons.map((r: { code: string }) => r.code),
    ).toContain("SCHEDULE_A_DETAIL_MISSING");
    expect(verifyWorkpaperBundle(build(diverging, "full")).ok).toBe(true);
    const legacyArtifacts = derivedArtifacts(parsed, calculateReturn(parsed), 1).entries;
    const legacyReadiness = legacyArtifacts.find((e) => e.path === "readiness.json")!.bytes;
    const v2WithV1Readiness = v2Entries.map((e) => (e.path === "readiness.json" ? { ...e, bytes: legacyReadiness } : { ...e }));
    expect(verifyWorkpaperBundle(resealManifest(v2WithV1Readiness)).error).toBe("derived_artifact_drift");
    const enc = new TextEncoder();
    const v1ManifestBytes = enc.encode(
      `${JSON.stringify({ ...v2Manifest, schemaVersion: 1, snapshotFormat: "taxharness-workpaper-return/1" })}\n`,
    );
    const v1ManifestWithV2Snapshot = v2WithV1Readiness.map((e) =>
      e.path === "manifest.json" ? { ...e, bytes: v1ManifestBytes } : { ...e },
    );
    expect(verifyWorkpaperBundle(resealManifest(v1ManifestWithV2Snapshot)).error).toBe("invalid_snapshot");
    for (const entry of v1ManifestWithV2Snapshot) {
      const legacy = legacyArtifacts.find((artifact) => artifact.path === entry.path);
      if (legacy) entry.bytes = legacy.bytes;
    }
    const v1Entries = v1ManifestWithV2Snapshot.map((e) =>
      e.path === "return-snapshot.taxharness.json" ? { ...e, bytes: enc.encode(snapshotDocument(parsed, "full", 1)) } : { ...e },
    );
    expect(verifyWorkpaperBundle(resealManifest(v1Entries))).toMatchObject({ ok: true, recomputation: { status: "match", driftCents: 0 } });
  });
});
