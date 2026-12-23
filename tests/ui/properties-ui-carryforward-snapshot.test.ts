import { describe, expect, it } from "vitest";
import {
  buildCarryforwardFromReturn,
  CarryforwardImportError,
  mergeCarryforwardIntoTaxInput,
  parsePriorYearCarryforward,
} from "../../src/parsers/carryforward.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { partitionUploadFiles } from "../../src/ui/upload/carryforward-files.js";
import { priorSummaryFromCarryforward } from "../../src/ui/upload/prior-return-ui.js";
import {
  applyCarryforwardFileTexts,
  buildCarryforwardExport,
  carryforwardFromResult,
  importCarryforwardJson,
  parseCarryforwardPayload,
} from "../../src/workspace/carryforward.js";
import { canonicalJson, parseSnapshot, SNAPSHOT_FORMAT, serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { makeRandomReturn, runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

function priorYearReturn(rng: SeededRng): TaxReturnInputDraft {
  const base = makeRandomReturn(rng);
  const conversion = rng.bool(0.6) ? rng.cents(1, 30_000) : 0;
  return {
    ...base,
    taxYear: 2025,
    filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"]),
    form1099Rs:
      conversion > 0
        ? [
            {
              id: "r-1",
              payer: "Custodian",
              box1GrossDistributionCents: conversion,
              box2bTaxableAmountNotDetermined: true,
              box7DistributionCode: "2",
              iraSepSimple: true,
              isRothConversion: true,
            },
          ]
        : [],
    form8606: rng.bool(0.8)
      ? {
          nondeductibleBasisCents: rng.cents(0, 7_000),
          priorBasisCents: rng.cents(0, 40_000),
          yearEndTraditionalIraValueCents: rng.cents(0, 200_000),
          rothConversionCents: conversion,
        }
      : undefined,
    isoBargainElementCents: rng.bool(0.4) ? rng.cents(1, 300_000) : 0,
    priorYearAmtCreditCents: rng.bool(0.7) ? rng.cents(1, 80_000) : 0,
  };
}

function nextYearBase(rng: SeededRng): TaxReturnInputDraft {
  return {
    ...makeRandomReturn(rng),
    taxYear: 2026,
    roundingMode: "cents",
    priorShortTermLossCarryforwardCents: 0,
    priorLongTermLossCarryforwardCents: 0,
    priorQbiLossCarryforwardCents: 0,
    priorYearAmtCreditCents: 0,
    form8606: undefined,
  };
}

const LEGACY_KEYS = [
  "amtCreditCarryforwardCents",
  "charitableContributionCarryoverCents",
  "filingStatus",
  "longTermLossCarryforwardCents",
  "passiveActivityLossCarryforwardCents",
  "priorTaxYear",
  "priorYearAgiCents",
  "priorYearFederalTaxCents",
  "qbiLossCarryforwardCents",
  "schemaVersion",
  "shortTermLossCarryforwardCents",
];

describe("next-year carryforward export", () => {
  it("Property CF-1: calculateReturn -> export -> parse -> next-year input carries capital losses, Form 8606 basis, and Form 8801 credit", () => {
    const seen = { iraBasis: 0, amtCredit: 0, capitalLoss: 0 };
    runProperty({
      name: "carryforward export round-trip",
      runs: 80,
      baseSeed: 0xcf00_8606,
      generate: (rng) => ({ prior: priorYearReturn(rng), next: nextYearBase(rng) }),
      check: ({ prior, next }) => {
        const result = calculateReturn(prior);
        const f = result.federal;
        const exported = buildCarryforwardExport(result);
        expect(exported.filename).toBe("taxharness-carryforward-2025-to-2026.json");
        const parsed = parsePriorYearCarryforward(exported.json).carryforward;
        expect(parsed).toEqual(buildCarryforwardFromReturn(result));

        const iraBasis = Math.max(0, f.form8606?.remainingBasisCarryforwardCents ?? 0);
        const amtCredit = Math.max(0, f.amtCreditCarryforwardOutCents);
        if (iraBasis > 0) seen.iraBasis += 1;
        if (amtCredit > 0) seen.amtCredit += 1;
        if (parsed.shortTermLossCarryforwardCents + parsed.longTermLossCarryforwardCents > 0) seen.capitalLoss += 1;
        expect(parsed.shortTermLossCarryforwardCents).toBe(Math.max(0, f.scheduleD.shortTermCapitalLossCarryforwardCents));
        expect(parsed.longTermLossCarryforwardCents).toBe(Math.max(0, f.scheduleD.longTermCapitalLossCarryforwardCents));
        expect(parsed.amtCreditCarryforwardCents).toBe(amtCredit);
        expect(parsed.traditionalIraBasisCarryforwardCents ?? 0).toBe(iraBasis);
        expect(Object.keys(parsed).sort()).toEqual(
          iraBasis > 0 ? [...LEGACY_KEYS, "traditionalIraBasisCarryforwardCents"].sort() : LEGACY_KEYS,
        );

        const imported = importCarryforwardJson(next, exported.json);
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        const nextInput = imported.nextInput;
        expect(nextInput.priorShortTermLossCarryforwardCents).toBe(parsed.shortTermLossCarryforwardCents);
        expect(nextInput.priorLongTermLossCarryforwardCents).toBe(parsed.longTermLossCarryforwardCents);
        expect(nextInput.priorYearAmtCreditCents ?? 0).toBe(amtCredit);
        expect(nextInput.form8606?.priorBasisCents ?? 0).toBe(iraBasis);
        expect(imported.warnings.some((w) => w.includes("Form 8606"))).toBe(iraBasis > 0);
        expect(imported.warnings.some((w) => w.includes("Form 8801"))).toBe(amtCredit > 0);
        expect(TaxReturnInputSchema.safeParse(nextInput).success).toBe(true);

        const serverMerged = mergeCarryforwardIntoTaxInput(next, parsed);
        expect(serverMerged.form8606?.priorBasisCents ?? 0).toBe(iraBasis);
        expect(calculateReturn(nextInput).federal.form6251?.priorYearAmtCreditAvailableCents ?? 0).toBe(amtCredit);
      },
    });
    expect(seen.iraBasis).toBeGreaterThan(5);
    expect(seen.amtCredit).toBeGreaterThan(5);
    expect(seen.capitalLoss).toBeGreaterThan(5);
  });

  it("Property CF-2: legacy v1 files stay valid and new fields reject malformed cents", () => {
    runProperty({
      name: "carryforward backwards compatibility",
      runs: 60,
      baseSeed: 0xcf00_0b0c,
      generate: (rng) => ({
        st: rng.cents(0, 9_000),
        lt: rng.cents(0, 9_000),
        bad: rng.pick([-1, 1.5, "100", Number.MAX_SAFE_INTEGER + 1]),
      }),
      check: ({ st, lt, bad }) => {
        const legacy = parsePriorYearCarryforward({
          schemaVersion: 1,
          shortTermLossCarryforwardCents: st,
          longTermLossCarryforwardCents: lt,
        });
        expect("traditionalIraBasisCarryforwardCents" in legacy.carryforward).toBe(false);
        expect(legacy.taxInputUpdate.form8606).toBeUndefined();
        expect(() => parsePriorYearCarryforward({ schemaVersion: 1, traditionalIraBasisCarryforwardCents: bad })).toThrow(
          CarryforwardImportError,
        );
        expect(
          importCarryforwardJson({ taxYear: 2026 }, JSON.stringify({ schemaVersion: 1, traditionalIraBasisCarryforwardCents: bad })).ok,
        ).toBe(false);
      },
    });
  });

  it("Property CF-3: the browser-side builder and parser stay in lockstep with src/parsers/carryforward.ts", () => {
    runProperty({
      name: "ui/server carryforward parity",
      runs: 60,
      baseSeed: 0xcf00_9a71,
      generate: (rng) => ({
        prior: priorYearReturn(rng),
        amt: rng.bool(0.5) ? rng.cents(0, 9_000) : undefined,
        ira: rng.bool(0.5) ? rng.cents(0, 9_000) : undefined,
      }),
      check: ({ prior, amt, ira }) => {
        const result = calculateReturn(prior);
        expect(carryforwardFromResult(result)).toEqual(buildCarryforwardFromReturn(result));
        const payloads: unknown[] = [
          {
            schemaVersion: 1,
            result,
            ...(amt !== undefined ? { amtCreditCarryforwardCents: amt } : {}),
            ...(ira !== undefined ? { traditionalIraBasisCarryforwardCents: ira } : {}),
          },
          { schemaVersion: 1, federal: result.federal },
          JSON.parse(JSON.stringify(buildCarryforwardFromReturn(result))),
        ];
        for (const payload of JSON.parse(JSON.stringify(payloads)) as unknown[]) {
          const server = settle(() => parsePriorYearCarryforward(payload));
          const browser = settle(() => parseCarryforwardPayload(payload));
          expect(browser.ok).toBe(server.ok);
          if (!browser.ok || !server.ok) continue;
          expect(browser.value.carryforward).toEqual(server.value.carryforward);
          expect(browser.value.warnings).toEqual(server.value.warnings);
        }
      },
    });
  });

  it("Property CF-4: any valid result's whole federal summary is accepted as a v1 carryforward on purpose", () => {
    runProperty({
      name: "whole-federal carryforward payload accepted",
      runs: 80,
      baseSeed: 0xcf00_7a11,
      generate: (rng) => priorYearReturn(rng),
      check: (prior) => {
        const result = calculateReturn(prior);
        const parsed = parsePriorYearCarryforward({ schemaVersion: 1, federal: result.federal });
        expect(parsed.carryforward.shortTermLossCarryforwardCents).toBe(result.federal.scheduleD.shortTermCapitalLossCarryforwardCents);
        expect(parsed.carryforward.longTermLossCarryforwardCents).toBe(result.federal.scheduleD.longTermCapitalLossCarryforwardCents);
        expect(parsed.carryforward.priorYearFederalTaxCents).toBe(result.federal.totalTaxCents);
        expect(parsed.carryforward.priorYearAgiCents).toBe(result.federal.agiCents);
        const withUnknownKeys = parsePriorYearCarryforward({
          schemaVersion: 1,
          federal: {
            ...result.federal,
            unknownFederalKey: "ignored",
            scheduleD: { ...result.federal.scheduleD, unknownScheduleDKey: "ignored" },
          },
        });
        expect(withUnknownKeys.carryforward).toEqual(parsed.carryforward);
      },
    });
  });

  it("rejects raw string inputs in parseCarryforwardPayload", () => {
    expect(() => parseCarryforwardPayload('{"schemaVersion":1}')).toThrow("Prior-year carryforward payload must be a JSON object");
    expect(() => parseCarryforwardPayload("not-an-object")).toThrow("Prior-year carryforward payload must be a JSON object");
  });

  it("rejects hostile carryforward payloads with the parser's exact error and never partially applies a batch", () => {
    const federal = {
      agiCents: 100_000,
      totalTaxCents: 50_000,
      scheduleD: { shortTermCapitalLossCarryforwardCents: 0, longTermCapitalLossCarryforwardCents: 0 },
    };
    const valid: Record<string, unknown> = { schemaVersion: 1, shortTermLossCarryforwardCents: 1_00 };
    const unknownTopLevel = { ...valid, extraCarryforward: 1 };
    const hostile: Array<[string, unknown]> = [
      ["missing schemaVersion", { shortTermLossCarryforwardCents: 1_00 }],
      ["unsupported schemaVersion", { ...valid, schemaVersion: 2 }],
      ["non-integer schemaVersion", { ...valid, schemaVersion: 1.5 }],
      ["unknown top-level field", unknownTopLevel],
      ["both federal and result", { schemaVersion: 1, federal, result: { federal } }],
      ["conflicting aliases", { ...valid, priorShortTermLossCarryforwardCents: 2_00 }],
      ["fractional cents", { ...valid, longTermLossCarryforwardCents: 1.5 }],
      ["negative non-negative cents", { ...valid, shortTermLossCarryforwardCents: -1 }],
      ["string cents", { ...valid, priorYearFederalTaxCents: "500" }],
      ["unsafe cents", { ...valid, qbiLossCarryforwardCents: Number.MAX_SAFE_INTEGER + 1 }],
      ["safe-harbor overflow", { schemaVersion: 1, priorYearAgiCents: 20_000_000, priorYearFederalTaxCents: Number.MAX_SAFE_INTEGER }],
      ["array payload", [valid]],
      ["null payload", null],
    ];
    const errorOf = (run: () => unknown): string | null => {
      try {
        run();
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };
    for (const [label, payload] of hostile) {
      const parserError = errorOf(() => parsePriorYearCarryforward(payload));
      expect(parserError, label).not.toBeNull();
      const uiError = errorOf(() => parseCarryforwardPayload(payload));
      expect(uiError, label).toBe(parserError);
      const imported = importCarryforwardJson({ taxYear: 2026 }, JSON.stringify(payload));
      expect(imported.ok, label).toBe(false);
      if (!imported.ok) expect(imported.error, label).toBe(uiError);
    }
    const batched = applyCarryforwardFileTexts(
      {
        taxYear: 2026,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        w2s: [],
        form1099Ints: [],
        form1099Divs: [],
        capitalLots: [],
      },
      { taxYear: 2026, filingStatus: "single", state: "none", roundingMode: "cents" },
      [
        { name: "good.json", text: JSON.stringify(valid) },
        { name: "bad.json", text: JSON.stringify(unknownTopLevel) },
      ],
    );
    expect(batched.ok).toBe(false);
    if (!batched.ok) expect(batched.message).toContain("bad.json");
  });

  it("keeps an existing Form 8606 basis unless overwrite is requested", () => {
    const existing: Partial<TaxReturnInputDraft> = { form8606: { priorBasisCents: 5_00, nondeductibleBasisCents: 7_00 } };
    const carryforward = parsePriorYearCarryforward({ schemaVersion: 1, traditionalIraBasisCarryforwardCents: 9_00 }).carryforward;
    expect(mergeCarryforwardIntoTaxInput(existing, carryforward).form8606).toEqual(existing.form8606);
    expect(mergeCarryforwardIntoTaxInput(existing, carryforward, { overwriteNonZero: true }).form8606).toEqual({
      priorBasisCents: 9_00,
      nondeductibleBasisCents: 7_00,
    });
  });
});

function settle<T>(run: () => T): { ok: true; value: T } | { ok: false } {
  try {
    return { ok: true, value: run() };
  } catch {
    return { ok: false };
  }
}

function snapshotOf(rng: SeededRng): {
  options: ReturnOptions;
  taxInput: TaxReturnInputDraft;
  confirmations: Record<string, string>;
  importWarnings: { filename: string; message: string }[];
} {
  const taxInput = {
    ...makeRandomReturn(rng),
    filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
    state: rng.pick(["NC", "CA", "none"] as const),
  };
  const options: ReturnOptions = {
    taxYear: taxInput.taxYear,
    filingStatus: taxInput.filingStatus,
    state: taxInput.state,
    roundingMode: taxInput.roundingMode ?? "cents",
  };
  return {
    options,
    taxInput,
    confirmations: rng.bool() ? { [`finding-${rng.digits(3)}`]: "ctx" } : {},
    importWarnings: rng.bool() ? [{ filename: "w2.pdf", message: "check box 12" }] : [],
  };
}

async function rechecksum(envelope: { body: unknown; checksum: string }): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(envelope.body)));
  envelope.checksum = `sha256:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  return JSON.stringify(envelope);
}

describe(".taxharness.json return snapshots", () => {
  it("Property SN-1: serialize -> validate -> restore is lossless and a fixed point", async () => {
    await runAsyncProperty({
      name: "snapshot round-trip",
      runs: 40,
      baseSeed: 0x5a9_0001,
      generate: snapshotOf,
      check: async (snapshot) => {
        const text = await serializeSnapshot(snapshot, new Date("2026-02-01T00:00:00.000Z"));
        expect(text.ok).toBe(true);
        if (!text.ok) return;
        const restored = await parseSnapshot(text.value);
        expect(restored.ok).toBe(true);
        if (!restored.ok) return;
        expect(restored.value.savedAt).toBe("2026-02-01T00:00:00.000Z");
        expect(restored.value.options).toEqual(snapshot.options);
        expect(restored.value.confirmations).toEqual(snapshot.confirmations);
        expect(restored.value.importWarnings).toEqual(snapshot.importWarnings);
        expect(restored.value.taxInput).toEqual(TaxReturnInputSchema.parse(snapshot.taxInput));
        expect(calculateReturn(restored.value.taxInput).federal.refundOrOwedCents).toBe(
          calculateReturn(snapshot.taxInput).federal.refundOrOwedCents,
        );
        const again = await serializeSnapshot(restored.value, new Date("2026-02-01T00:00:00.000Z"));
        const reparsed = again.ok ? await parseSnapshot(again.value) : again;
        expect(reparsed).toEqual(restored);
      },
    });
  });

  it("Property SN-2: tampered, corrupt, or inconsistent snapshots are rejected with a clear error", async () => {
    await runAsyncProperty({
      name: "snapshot tamper rejection",
      runs: 30,
      baseSeed: 0x5a9_0002,
      generate: (rng) => ({ snapshot: snapshotOf(rng), bump: rng.int(1, 500), cut: rng.int(2, 40) }),
      check: async ({ snapshot, bump, cut }) => {
        const text = await serializeSnapshot({ ...snapshot, taxInput: { ...snapshot.taxInput, fedEstimatedPaymentsCents: 1_000 } });
        if (!text.ok) throw new Error(text.error);
        const envelope = JSON.parse(text.value) as {
          format: string;
          version: number;
          body: { taxInput: Record<string, unknown>; options: Record<string, unknown> };
          checksum: string;
        };

        const edited = structuredClone(envelope);
        edited.body.taxInput.fedEstimatedPaymentsCents = 1_000 + bump;
        const tampered = await parseSnapshot(JSON.stringify(edited));
        expect(tampered).toEqual({ ok: false, error: expect.stringContaining("checksum") });

        const negative = structuredClone(envelope);
        negative.body.taxInput.fedEstimatedPaymentsCents = -bump;
        expect(await parseSnapshot(await rechecksum(negative))).toEqual({
          ok: false,
          error: expect.stringContaining("Invalid return snapshot"),
        });

        const fractional = structuredClone(envelope);
        fractional.body.taxInput.fedEstimatedPaymentsCents = bump + 0.5;
        expect((await parseSnapshot(await rechecksum(fractional))).ok).toBe(false);

        const mismatched = structuredClone(envelope);
        mismatched.body.options.taxYear = snapshot.options.taxYear === 2025 ? 2024 : 2025;
        expect(await parseSnapshot(await rechecksum(mismatched))).toEqual({ ok: false, error: expect.stringContaining("must match") });

        const smuggled = structuredClone(envelope) as typeof envelope & { body: { extra?: string } };
        smuggled.body.extra = "x";
        expect((await parseSnapshot(await rechecksum(smuggled))).ok).toBe(false);

        expect((await parseSnapshot(JSON.stringify({ ...envelope, format: "other" }))).ok).toBe(false);
        expect((await parseSnapshot(JSON.stringify({ ...envelope, version: 99 }))).ok).toBe(false);
        expect(await parseSnapshot(text.value.slice(0, text.value.length - cut))).toEqual({
          ok: false,
          error: expect.stringContaining("not valid JSON"),
        });
        expect(envelope.format).toBe(SNAPSHOT_FORMAT);
      },
    });
  });

  it("refuses to save a draft that would not load back", async () => {
    const result = await serializeSnapshot({
      options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
      taxInput: { taxYear: 2025, fedEstimatedPaymentsCents: -5 },
      confirmations: {},
      importWarnings: [],
    });
    expect(result.ok).toBe(false);
  });

  it("routes .taxharness.json uploads to the snapshot loader instead of carryforward import", () => {
    const parts = partitionUploadFiles([{ name: "return.TAXHARNESS.json" }, { name: "carryforward-2025.json" }, { name: "w2.pdf" }]);
    expect(parts.snapshotFiles.map((f) => f.name)).toEqual(["return.TAXHARNESS.json"]);
    expect(parts.jsonFiles.map((f) => f.name)).toEqual(["carryforward-2025.json"]);
    expect(parts.ingestFiles.map((f) => f.name)).toEqual(["w2.pdf"]);
  });

  it("preserves open-position wash-sale deferred basis across carryforward export and prior-year summary import", () => {
    const priorInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
      capitalLots: [
        {
          id: "loss-1",
          source: "1099-b",
          broker: "Broker A",
          description: "ACME",
          symbol: "ACME",
          accountId: "broker-a",
          quantity: 10,
          dateAcquired: "2025-01-10",
          dateSold: "2025-12-10",
          proceedsCents: 80_000,
          costBasisCents: 120_000,
          term: "short",
        },
      ],
      capitalAcquisitions: [
        {
          id: "open-1",
          broker: "Broker B",
          description: "ACME",
          symbol: "ACME",
          accountId: "broker-b",
          quantity: 10,
          dateAcquired: "2025-12-20",
          costBasisCents: 82_000,
        },
      ],
    };
    const priorResult = calculateReturn(priorInput);
    const deferredCents = priorResult.federal.scheduleD.washSaleChains?.deferredBasisCarryforwardCents ?? 0;
    expect(deferredCents).toBe(40_000);

    const exported = buildCarryforwardExport(priorResult);
    const parsed = parsePriorYearCarryforward(exported.json);
    expect(parsed.carryforward.schemaVersion).toBe(1);
    expect(parsed.carryforward.deferredWashSaleBasisCents).toBe(40_000);
    expect(parsed.carryforward.deferredWashSaleLots).toHaveLength(1);
    expect(parsed.carryforward.deferredWashSaleLots?.[0]?.acquisitionId).toBe("open-1");
    expect(parsed.warnings.some((w) => w.includes("deferred wash-sale basis"))).toBe(true);

    const nextBase: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "single", roundingMode: "cents" };
    const imported = importCarryforwardJson(nextBase, exported.json);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.summary).toContain("deferred wash-sale basis $400.00");

    const priorSummary = priorSummaryFromCarryforward(imported.carryforward);
    expect(priorSummary.deferredWashSaleBasisCents).toBe(40_000);
    expect(priorSummary.deferredWashSaleLots).toHaveLength(1);
    expect(priorSummary.hadBrokerage).toBe(true);
  });
});
