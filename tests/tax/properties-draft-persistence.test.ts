import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { DEVICE_OWNER, DRAFT_KEY, DRAFT_SCHEMA_VERSION, type DraftStorage, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { clearDraft, hasResumableDraft, readDraftEnvelope, resumableDraftOwner } from "../../src/ui/draft/draft-resume.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { migrateDeviceDrafts } from "../../src/ui/draft/use-draft-persistence.js";
import { makeRandomReturn, runProperty, type SeededRng } from "../helpers/property-harness.js";

const OPTIONS = { taxYear: 2025 as const, filingStatus: "mfj" as const, state: "NC" as const, roundingMode: "cents" as const };

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index) => [...map.keys()][index] ?? null,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function envelope(ownerId: string, schemaVersion: number, isSample: boolean, draft: unknown): string {
  return JSON.stringify({ schemaVersion, ownerId, savedAt: "2026-01-01T00:00:00.000Z", isSample, draft });
}

function randomOwner(rng: SeededRng, prefix = "user"): string {
  return `${prefix}-${rng.digits(rng.int(1, 6))}`;
}

describe("draft envelope privacy laws", () => {
  it("Property: two owners keep independent envelopes and each restores only its own", () => {
    runProperty({
      name: "per-owner envelopes coexist",
      runs: 40,
      baseSeed: 0x9d4a_0001,
      generate: (rng) => ({
        ownerA: randomOwner(rng, "user-a"),
        ownerB: randomOwner(rng, "user-b"),
        inputA: makeRandomReturn(rng),
        inputB: makeRandomReturn(rng),
      }),
      check: ({ ownerA, ownerB, inputA, inputB }) => {
        const storage = memoryStorage();
        saveDraft(
          {
            taxInput: inputA,
            options: OPTIONS,
            confirmations: {},
            importWarnings: [],
            expectedIncomeTypes: ["w2"],
            answers: { jobs: "1" },
            inventory: [{ form: "primaryW2", issuer: "Synthetic employer", status: "waiting" }],
            filingProgress: { federal: "accepted", NC: "rejected" },
          },
          storage,
          { ownerId: ownerA, isSample: false },
        );
        const keyB = draftKeyForOwner(ownerB);
        saveDraft({ taxInput: inputB, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
          ownerId: ownerB,
          isSample: false,
        });
        expect(storage.map.has(keyB)).toBe(true);
        expect(storage.map.has(draftKeyForOwner(ownerA))).toBe(true);

        expect(loadDraft(storage, null, { ownerId: ownerA })).toMatchObject({
          taxInput: inputA,
          expectedIncomeTypes: ["w2"],
          answers: { jobs: "1" },
          inventory: [{ form: "primaryW2", issuer: "Synthetic employer", status: "waiting" }],
          filingProgress: { federal: "accepted", NC: "rejected" },
        });
        expect(loadDraft(storage, null, { ownerId: ownerB })?.inventory).toBeUndefined();
        expect(loadDraft(storage, null, { ownerId: ownerB })?.filingProgress).toBeUndefined();
        expect(loadDraft(storage, null, { ownerId: ownerB })?.taxInput).toEqual(inputB);
        expect(hasResumableDraft(ownerA, storage)).toBe(true);
        expect(hasResumableDraft(ownerB, storage)).toBe(true);
        expect(hasResumableDraft("user-unrelated", storage)).toBe(false);

        const beforeClearB = storage.map.get(keyB);
        clearDraft(ownerA, storage);
        expect(storage.map.has(draftKeyForOwner(ownerA))).toBe(false);
        expect(storage.map.get(keyB)).toBe(beforeClearB);
        expect(loadDraft(storage, null, { ownerId: ownerB })?.taxInput).toEqual(inputB);
      },
    });
  });

  it("Property: a foreign legacy envelope is never adopted or overwritten", () => {
    runProperty({
      name: "foreign legacy envelope fails closed",
      runs: 40,
      baseSeed: 0x9d4a_0002,
      generate: (rng) => ({ envelopeOwner: randomOwner(rng, "user-a"), currentOwner: randomOwner(rng, "user-b"), isSample: rng.bool() }),
      check: ({ envelopeOwner, currentOwner, isSample }) => {
        const storage = memoryStorage();
        const raw = envelope(envelopeOwner, DRAFT_SCHEMA_VERSION, isSample, {
          taxInput: SAMPLE_2025_INPUT,
          options: OPTIONS,
          confirmations: {},
          importWarnings: [],
        });
        storage.map.set(DRAFT_KEY, raw);
        expect(loadDraft(storage, null, { ownerId: currentOwner })).toBeNull();
        expect(storage.map.get(DRAFT_KEY)).toBe(raw);
        expect(storage.map.has(draftKeyForOwner(currentOwner))).toBe(false);
      },
    });
  });

  it("Property: the resumable owner is null exactly when loadDraft rejects the envelope", () => {
    runProperty({
      name: "resumable owner agrees with loadDraft",
      runs: 40,
      baseSeed: 0x9d4a_0004,
      generate: (rng) => ({ owner: randomOwner(rng), state: rng.pick(["valid", "future", "invalid-json"] as const) }),
      check: ({ owner, state }) => {
        const storage = memoryStorage();
        if (state === "valid") {
          saveDraft({ taxInput: SAMPLE_2025_INPUT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
            ownerId: owner,
            isSample: false,
          });
        } else if (state === "future") {
          storage.map.set(DRAFT_KEY, envelope(owner, DRAFT_SCHEMA_VERSION + 1, false, { taxInput: SAMPLE_2025_INPUT, options: OPTIONS }));
        } else {
          storage.map.set(DRAFT_KEY, "{not json");
        }
        const projected = resumableDraftOwner(storage);
        const restored = loadDraft(storage, null, { ownerId: owner });
        expect(projected).toBe(restored === null ? null : owner);
        expect(hasResumableDraft(owner, storage)).toBe(projected !== null);
      },
    });
  });

  it("Property: corrupt, future-schema, and malformed envelopes never partially apply", () => {
    runProperty({
      name: "corrupt envelope fails closed",
      runs: 40,
      baseSeed: 0x9d4a_0002,
      generate: (rng) => {
        const owner = randomOwner(rng);
        const mode = rng.pick(["invalid-json", "not-object", "future", "missing-owner", "bad-savedAt", "bad-draft"] as const);
        const raw =
          mode === "invalid-json"
            ? "{not json"
            : mode === "not-object"
              ? JSON.stringify([1, 2, 3])
              : mode === "future"
                ? envelope(owner, DRAFT_SCHEMA_VERSION + rng.int(1, 20), rng.bool(), { taxInput: SAMPLE_2025_INPUT, options: OPTIONS })
                : mode === "missing-owner"
                  ? JSON.stringify({
                      schemaVersion: DRAFT_SCHEMA_VERSION,
                      savedAt: "2026-01-01T00:00:00.000Z",
                      isSample: false,
                      draft: { taxInput: SAMPLE_2025_INPUT, options: OPTIONS },
                    })
                  : mode === "bad-savedAt"
                    ? JSON.stringify({
                        schemaVersion: DRAFT_SCHEMA_VERSION,
                        ownerId: owner,
                        savedAt: "not-a-date",
                        isSample: false,
                        draft: { taxInput: SAMPLE_2025_INPUT, options: OPTIONS },
                      })
                    : JSON.stringify({
                        schemaVersion: DRAFT_SCHEMA_VERSION,
                        ownerId: owner,
                        savedAt: "2026-01-01T00:00:00.000Z",
                        isSample: false,
                        draft: { taxInput: {}, options: OPTIONS },
                      });
        return { owner, raw };
      },
      check: ({ owner, raw }) => {
        const storage = memoryStorage();
        storage.map.set(DRAFT_KEY, raw);
        expect(loadDraft(storage, null, { ownerId: owner })).toBeNull();
        expect(storage.map.has(draftKeyForOwner(owner))).toBe(false);
      },
    });
  });

  it("Property: a legacy envelope migrates only into its named owner's slot", () => {
    runProperty({
      name: "legacy envelope migrates for its owner",
      runs: 40,
      baseSeed: 0x9d4a_0003,
      generate: (rng) => ({ owner: randomOwner(rng), input: makeRandomReturn(rng), isSample: rng.bool() }),
      check: ({ owner, input, isSample }) => {
        const storage = memoryStorage();
        const raw = envelope(owner, DRAFT_SCHEMA_VERSION, isSample, {
          taxInput: input,
          options: OPTIONS,
          confirmations: {},
          importWarnings: [],
        });
        storage.map.set(DRAFT_KEY, raw);
        const restored = loadDraft(storage, null, { ownerId: owner });
        expect(restored?.taxInput).toEqual(input);
        expect(restored?.ownerId).toBe(owner);
        expect(restored?.isSample).toBe(isSample);
        expect(storage.map.get(draftKeyForOwner(owner))).toBe(raw);
        expect(storage.map.has(DRAFT_KEY)).toBe(false);
        expect(readDraftEnvelope(owner, storage)?.ownerId).toBe(owner);
      },
    });
  });

  it("Property: a corrupt or future-schema legacy envelope is purged only for the owner it names", () => {
    runProperty({
      name: "named corrupt legacy envelope is purged",
      runs: 40,
      baseSeed: 0x9d4a_0004,
      generate: (rng) => {
        const owner = randomOwner(rng);
        const mode = rng.pick(["future", "bad-savedAt", "bad-draft"] as const);
        const raw =
          mode === "future"
            ? envelope(owner, DRAFT_SCHEMA_VERSION + rng.int(1, 20), rng.bool(), { taxInput: SAMPLE_2025_INPUT, options: OPTIONS })
            : mode === "bad-savedAt"
              ? JSON.stringify({
                  schemaVersion: DRAFT_SCHEMA_VERSION,
                  ownerId: owner,
                  savedAt: "not-a-date",
                  isSample: false,
                  draft: { taxInput: SAMPLE_2025_INPUT, options: OPTIONS },
                })
              : JSON.stringify({
                  schemaVersion: DRAFT_SCHEMA_VERSION,
                  ownerId: owner,
                  savedAt: "2026-01-01T00:00:00.000Z",
                  isSample: false,
                  draft: { taxInput: {}, options: OPTIONS },
                });
        return { owner, raw };
      },
      check: ({ owner, raw }) => {
        const storage = memoryStorage();
        storage.map.set(DRAFT_KEY, raw);
        expect(loadDraft(storage, null, { ownerId: owner })).toBeNull();
        expect(storage.map.has(DRAFT_KEY)).toBe(false);
        expect(storage.map.has(draftKeyForOwner(owner))).toBe(false);
      },
    });
  });

  it("Property: an unparseable legacy envelope stays untouched", () => {
    runProperty({
      name: "ownerless legacy envelope is left alone",
      runs: 20,
      baseSeed: 0x9d4a_0005,
      generate: (rng) => ({
        raw: rng.pick([
          "{not json",
          JSON.stringify([1, 2, 3]),
          JSON.stringify({
            schemaVersion: DRAFT_SCHEMA_VERSION,
            savedAt: "2026-01-01T00:00:00.000Z",
            isSample: false,
            draft: { taxInput: SAMPLE_2025_INPUT, options: OPTIONS },
          }),
        ]),
      }),
      check: ({ raw }) => {
        const storage = memoryStorage();
        storage.map.set(DRAFT_KEY, raw);
        expect(loadDraft(storage, null, { ownerId: "user-a" })).toBeNull();
        expect(storage.map.get(DRAFT_KEY)).toBe(raw);
      },
    });
  });

  it("Property: sample envelopes round-trip for their owner but are never advertised as resumable", () => {
    runProperty({
      name: "sample envelopes are not resumable",
      runs: 20,
      baseSeed: 0x9d4a_0006,
      generate: (rng) => ({
        owner: randomOwner(rng),
        input: { ...SAMPLE_2025_INPUT, state: rng.pick(["NC", "none"] as const) } as TaxReturnInputDraft,
      }),
      check: ({ owner, input }) => {
        const storage = memoryStorage();
        saveDraft({ taxInput: input, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
          ownerId: owner,
          isSample: true,
        });
        const restored = loadDraft(storage, null, { ownerId: owner });
        expect(restored?.isSample).toBe(true);
        expect(restored?.taxInput).toEqual(input);
        expect(hasResumableDraft(owner, storage)).toBe(false);
      },
    });
  });
});

it.each([2024, 2025] as const)("preserves both original copies when account year %i conflicts during migration", (year) => {
  const storage = memoryStorage();
  const active = { taxInput: SAMPLE_2025_INPUT, options: OPTIONS, confirmations: {}, importWarnings: [] };
  for (const taxYear of [2024, 2025] as const) {
    const draft = { ...active, taxInput: { ...SAMPLE_2025_INPUT, taxYear }, options: { ...OPTIONS, taxYear } };
    saveDraft(draft, storage, { ownerId: DEVICE_OWNER, isSample: false });
    if (taxYear === year) saveDraft({ ...draft, taxInput: null }, storage, { ownerId: "account", isSample: false });
  }
  const before = new Map(storage.map);
  migrateDeviceDrafts("account", active, storage);
  for (const owner of [DEVICE_OWNER, "account"]) {
    const key = draftKeyForOwner(owner, year);
    expect(storage.getItem(key)).toBe(before.get(key));
  }
  const other = year === 2024 ? 2025 : 2024;
  expect(loadDraft(storage, null, { ownerId: "account", taxYear: other })?.taxInput?.taxYear).toBe(other);
  expect(storage.getItem(draftKeyForOwner(DEVICE_OWNER, other))).toBeNull();
});
