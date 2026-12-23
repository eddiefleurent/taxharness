import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import {
  DEVICE_OWNER,
  DRAFT_CLEAR_MARKER,
  DRAFT_KEY,
  DRAFT_SCHEMA_VERSION,
  type DraftStorage,
  draftClearKeyForOwner,
  draftKeyForOwner,
  LEGACY_DRAFT_KEY,
} from "../../src/ui/draft/draft-keys.js";
import { clearDraft, hasResumableDraft, parseDraftOwner, readDraftEnvelope, resumableDraftOwner } from "../../src/ui/draft/draft-resume.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";

const OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" };

const CUSTOM_DRAFT: TaxReturnInputDraft = {
  ...SAMPLE_2025_INPUT,
  w2s: [
    {
      id: "custom-w2",
      owner: "primary",
      employer: "Custom Corp",
      box1WagesCents: 111_000_00,
      box2FedWithheldCents: 20_000_00,
      state: "NC",
      box17StateWithheldCents: 4_500_00,
    },
  ],
  capitalLots: SAMPLE_2025_INPUT.capitalLots?.slice(0, 2) ?? [],
};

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

function envelope(ownerId: string, savedAt: string, isSample = false): string {
  return JSON.stringify({
    schemaVersion: DRAFT_SCHEMA_VERSION,
    ownerId,
    savedAt,
    isSample,
    draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] },
  });
}

describe("Owner-scoped local drafts and legacy plaintext purge", () => {
  it("round-trips an owner-scoped envelope and reports resumable existence without content", () => {
    const storage = memoryStorage();
    const savedAt = saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: { a: "1" }, importWarnings: [] }, storage, {
      ownerId: "user-a",
      isSample: false,
    });
    expect(savedAt).not.toBeNull();
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(true);
    expect(hasResumableDraft("user-a", storage)).toBe(true);
    const envelope = readDraftEnvelope("user-a", storage);
    expect(envelope?.ownerId).toBe("user-a");
    expect(envelope?.schemaVersion).toBe(DRAFT_SCHEMA_VERSION);
    expect(envelope?.isSample).toBe(false);

    const restored = loadDraft(storage, null, { ownerId: "user-a" });
    expect(restored?.taxInput).toEqual(CUSTOM_DRAFT);
    expect(restored?.summary.savedAt).toBe(savedAt);
    expect(restored?.ownerId).toBe("user-a");
    expect(restored?.isSample).toBe(false);
  });

  it("reports the newest non-sample owner and ignores sample, corrupt, or tombstoned legacy values", () => {
    const storage = memoryStorage();
    expect(resumableDraftOwner(storage)).toBeNull();

    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-a",
      isSample: false,
    });
    expect(resumableDraftOwner(storage)).toBe("user-a");

    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: DEVICE_OWNER,
      isSample: true,
    });
    expect(resumableDraftOwner(storage)).toBe("user-a");

    storage.map.set(DRAFT_KEY, "{not json");
    expect(resumableDraftOwner(storage)).toBe("user-a");

    storage.map.set(DRAFT_KEY, DRAFT_CLEAR_MARKER);
    expect(resumableDraftOwner(storage)).toBe("user-a");
  });

  it("reports no resumable owner when only sample envelopes exist", () => {
    const storage = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: DEVICE_OWNER,
      isSample: true,
    });
    expect(resumableDraftOwner(storage)).toBeNull();

    const legacyOnly = memoryStorage();
    legacyOnly.map.set(DRAFT_KEY, envelope(DEVICE_OWNER, "2026-01-01T00:00:00.000Z", true));
    expect(resumableDraftOwner(legacyOnly)).toBeNull();
  });

  it("keeps a future-schema own slot byte-identical and suppresses it for its owner only", () => {
    const storage = memoryStorage();
    const futureRaw = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION + 1,
      ownerId: "user-a",
      savedAt: "2026-03-01T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS },
    });
    storage.map.set(draftKeyForOwner("user-a"), futureRaw);
    storage.map.set(draftKeyForOwner("user-b"), envelope("user-b", "2026-01-01T00:00:00.000Z"));

    expect(loadDraft(storage, null, { ownerId: "user-a" })).toBeNull();
    expect(storage.map.get(draftKeyForOwner("user-a"))).toBe(futureRaw);

    expect(readDraftEnvelope("user-a", storage)).toBeNull();
    expect(hasResumableDraft("user-a", storage)).toBe(false);
    expect(storage.map.get(draftKeyForOwner("user-a"))).toBe(futureRaw);

    expect(resumableDraftOwner(storage)).toBe("user-b");
    expect(loadDraft(storage, null, { ownerId: "user-b" })?.ownerId).toBe("user-b");
  });

  it("falls through a corrupt own slot to a valid same-owner legacy copy on the first load", () => {
    const storage = memoryStorage();
    const legacyRaw = envelope("user-a", "2026-02-01T00:00:00.000Z");
    storage.map.set(draftKeyForOwner("user-a"), "{not json");
    storage.map.set(DRAFT_KEY, legacyRaw);

    const restored = loadDraft(storage, null, { ownerId: "user-a" });
    expect(restored?.taxInput).toEqual(CUSTOM_DRAFT);
    expect(restored?.ownerId).toBe("user-a");
    expect(storage.map.get(draftKeyForOwner("user-a"))).toBe("{not json");
    expect(storage.map.get(DRAFT_KEY)).toBe(legacyRaw);
  });

  it("prefers a newer per-owner slot over an older legacy envelope", () => {
    const storage = memoryStorage();
    storage.map.set(DRAFT_KEY, envelope("user-old", "2026-01-01T00:00:00.000Z"));
    storage.map.set(draftKeyForOwner("user-new"), envelope("user-new", "2026-02-01T00:00:00.000Z"));

    expect(resumableDraftOwner(storage)).toBe("user-new");
  });

  it("prefers a newer legacy envelope over an older per-owner slot", () => {
    const storage = memoryStorage();
    storage.map.set(DRAFT_KEY, envelope("user-legacy", "2026-03-01T00:00:00.000Z"));
    storage.map.set(draftKeyForOwner("user-slot"), envelope("user-slot", "2026-02-01T00:00:00.000Z"));

    expect(resumableDraftOwner(storage)).toBe("user-legacy");
  });

  it("breaks equal savedAt ties by owner id instead of key insertion order", () => {
    const savedAt = "2026-02-01T00:00:00.000Z";
    const forward = memoryStorage();
    forward.map.set(draftKeyForOwner("user-a"), envelope("user-a", savedAt));
    forward.map.set(draftKeyForOwner("user-b"), envelope("user-b", savedAt));

    const reverse = memoryStorage();
    reverse.map.set(draftKeyForOwner("user-b"), envelope("user-b", savedAt));
    reverse.map.set(draftKeyForOwner("user-a"), envelope("user-a", savedAt));

    expect(resumableDraftOwner(forward)).toBe("user-b");
    expect(resumableDraftOwner(reverse)).toBe("user-b");
  });

  it("drops a migration whose legacy read races a clear before the copy", () => {
    const base = memoryStorage();
    const legacyRaw = envelope("user-a", "2026-02-01T00:00:00.000Z");
    let armed = true;
    const storage: DraftStorage & { map: Map<string, string> } = {
      map: base.map,
      get length() {
        return base.length;
      },
      key: (index) => base.key?.(index) ?? null,
      getItem: (key) => {
        const value = base.getItem(key);
        if (key === DRAFT_KEY && armed && value === legacyRaw) {
          armed = false;
          clearDraft("user-a", storage);
        }
        return value;
      },
      setItem: (key, value) => base.setItem(key, value),
      removeItem: (key) => base.removeItem(key),
    };
    base.map.set(DRAFT_KEY, legacyRaw);

    expect(loadDraft(storage, null, { ownerId: "user-a" })).toBeNull();
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(false);
    expect(storage.map.has(DRAFT_KEY)).toBe(false);
    expect(storage.map.has(draftClearKeyForOwner("user-a"))).toBe(true);
  });

  it("drops a stale migration when a clear lands after the legacy key was already migrated away", () => {
    const base = memoryStorage();
    const legacyRaw = envelope("user-a", "2026-02-01T00:00:00.000Z");
    let armed = true;
    const storage: DraftStorage & { map: Map<string, string> } = {
      map: base.map,
      get length() {
        return base.length;
      },
      key: (index) => base.key?.(index) ?? null,
      getItem: (key) => base.getItem(key),
      setItem: (key, value) => {
        if (key === draftKeyForOwner("user-a") && armed) {
          armed = false;
          base.removeItem(DRAFT_KEY);
          clearDraft("user-a", storage);
        }
        base.setItem(key, value);
      },
      removeItem: (key) => base.removeItem(key),
    };
    base.map.set(DRAFT_KEY, legacyRaw);

    expect(loadDraft(storage, null, { ownerId: "user-a" })).toBeNull();
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(false);
    expect(storage.map.has(draftClearKeyForOwner("user-a"))).toBe(true);
  });

  it("drops a migration when a clear lands during the final legacy removal", () => {
    const base = memoryStorage();
    const legacyRaw = envelope("user-a", "2026-02-01T00:00:00.000Z");
    let draftReads = 0;
    let armed = true;
    const storage: DraftStorage & { map: Map<string, string> } = {
      map: base.map,
      get length() {
        return base.length;
      },
      key: (index) => base.key?.(index) ?? null,
      getItem: (key) => {
        const value = base.getItem(key);
        if (key === DRAFT_KEY && armed) {
          draftReads += 1;
          if (draftReads === 2) {
            armed = false;
            clearDraft("user-a", storage);
          }
        }
        return value;
      },
      setItem: (key, value) => base.setItem(key, value),
      removeItem: (key) => base.removeItem(key),
    };
    base.map.set(DRAFT_KEY, legacyRaw);

    expect(loadDraft(storage, null, { ownerId: "user-a" })).toBeNull();
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(false);
    expect(storage.map.has(DRAFT_KEY)).toBe(false);
    expect(storage.map.has(draftClearKeyForOwner("user-a"))).toBe(true);
  });

  it("rejects an envelope copied into another owner's slot and purges only that slot", () => {
    const storage = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-a",
      isSample: false,
    });
    const beforeA = storage.map.get(draftKeyForOwner("user-a"));
    const foreignRaw = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION,
      ownerId: "user-a",
      savedAt: "2026-02-01T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] },
    });

    storage.map.set(draftKeyForOwner("user-b"), foreignRaw);
    expect(loadDraft(storage, null, { ownerId: "user-b" })).toBeNull();
    expect(storage.map.has(draftKeyForOwner("user-b"))).toBe(false);
    expect(storage.map.get(draftKeyForOwner("user-a"))).toBe(beforeA);

    storage.map.set(draftKeyForOwner("user-b"), foreignRaw);
    expect(hasResumableDraft("user-b", storage)).toBe(false);
    expect(storage.map.has(draftKeyForOwner("user-b"))).toBe(false);
    expect(storage.map.get(draftKeyForOwner("user-a"))).toBe(beforeA);
  });

  it("leaves another owner's legacy copy intact when clearing or saving one owner", () => {
    const legacyRaw = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION,
      ownerId: "user-a",
      savedAt: "2026-02-01T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] },
    });

    const cleared = memoryStorage();
    cleared.map.set(DRAFT_KEY, legacyRaw);
    clearDraft("user-b", cleared);
    expect(cleared.map.get(DRAFT_KEY)).toBe(legacyRaw);

    const saved = memoryStorage();
    saved.map.set(DRAFT_KEY, legacyRaw);
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, saved, {
      ownerId: "user-b",
      isSample: false,
    });
    expect(saved.map.get(DRAFT_KEY)).toBe(legacyRaw);
  });

  it("removes a same-owner legacy key after reading the per-owner slot", () => {
    const storage = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-a",
      isSample: false,
    });
    storage.map.set(
      DRAFT_KEY,
      JSON.stringify({
        schemaVersion: DRAFT_SCHEMA_VERSION,
        ownerId: "user-a",
        savedAt: "2026-02-01T00:00:00.000Z",
        isSample: false,
        draft: { taxInput: { ...CUSTOM_DRAFT, state: "none" }, options: OPTIONS, confirmations: {}, importWarnings: [] },
      }),
    );

    expect(readDraftEnvelope("user-a", storage)?.draft.taxInput).toEqual(CUSTOM_DRAFT);
    expect(storage.map.has(DRAFT_KEY)).toBe(false);
  });

  it("tombstones the cleared owner so a stale tab cannot migrate its legacy copy back", () => {
    const storage = memoryStorage();
    storage.map.set(
      DRAFT_KEY,
      JSON.stringify({
        schemaVersion: DRAFT_SCHEMA_VERSION,
        ownerId: "user-a",
        savedAt: "2026-02-01T00:00:00.000Z",
        isSample: false,
        draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] },
      }),
    );
    clearDraft("user-a", storage);
    expect(storage.map.has(DRAFT_KEY)).toBe(false);
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(false);
    expect(storage.map.has(draftClearKeyForOwner("user-a"))).toBe(true);
    expect(readDraftEnvelope("user-a", storage)).toBeNull();
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(false);
  });

  it("purges the legacy v1 cleartext key without migrating or restoring it", () => {
    const local = memoryStorage();
    const legacy = memoryStorage();
    const plaintext = JSON.stringify({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] });
    local.map.set(LEGACY_DRAFT_KEY, plaintext);
    legacy.map.set(LEGACY_DRAFT_KEY, plaintext);

    expect(loadDraft(local, legacy, { ownerId: "user-a" })).toBeNull();
    expect(local.map.has(LEGACY_DRAFT_KEY)).toBe(false);
    expect(legacy.map.has(LEGACY_DRAFT_KEY)).toBe(false);
    expect(hasResumableDraft("user-a", local)).toBe(false);
  });

  it("keeps two owners' envelopes side by side and restores only the matching owner", () => {
    const storage = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-a",
      isSample: false,
    });
    saveDraft({ taxInput: { ...CUSTOM_DRAFT, state: "none" }, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-b",
      isSample: false,
    });
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(true);
    expect(storage.map.has(draftKeyForOwner("user-b"))).toBe(true);
    expect(loadDraft(storage, null, { ownerId: "user-a" })?.taxInput).toEqual(CUSTOM_DRAFT);
    expect(loadDraft(storage, null, { ownerId: "user-b" })?.taxInput?.state).toBe("none");
    expect(loadDraft(storage, null, { ownerId: "user-c" })).toBeNull();
  });

  it("clearing owner A leaves owner B's envelope byte-identical", () => {
    const storage = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-a",
      isSample: false,
    });
    saveDraft({ taxInput: { ...CUSTOM_DRAFT, state: "none" }, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: "user-b",
      isSample: false,
    });
    const beforeB = storage.map.get(draftKeyForOwner("user-b"));
    clearDraft("user-a", storage);
    expect(storage.map.has(draftKeyForOwner("user-a"))).toBe(false);
    expect(storage.map.get(draftKeyForOwner("user-b"))).toBe(beforeB);
    expect(loadDraft(storage, null, { ownerId: "user-b" })?.ownerId).toBe("user-b");
    expect(loadDraft(storage, null, { ownerId: "user-a" })).toBeNull();
  });

  it("migrates a legacy owner-less envelope for its own owner only", () => {
    const storage = memoryStorage();
    const raw = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION,
      ownerId: "user-a",
      savedAt: "2026-01-01T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] },
    });
    storage.map.set(DRAFT_KEY, raw);
    expect(loadDraft(storage, null, { ownerId: "user-b" })).toBeNull();
    expect(storage.map.get(DRAFT_KEY)).toBe(raw);
    expect(storage.map.has(draftKeyForOwner("user-b"))).toBe(false);

    expect(loadDraft(storage, null, { ownerId: "user-a" })?.taxInput).toEqual(CUSTOM_DRAFT);
    expect(storage.map.get(draftKeyForOwner("user-a"))).toBe(raw);
    expect(storage.map.has(DRAFT_KEY)).toBe(false);
  });

  it("purges a corrupt legacy envelope for the owner it names but leaves an ownerless one untouched", () => {
    const named = memoryStorage();
    named.map.set(
      DRAFT_KEY,
      JSON.stringify({ schemaVersion: 99, ownerId: "user-a", savedAt: "2026-01-01T00:00:00.000Z", isSample: false, draft: {} }),
    );
    expect(loadDraft(named, null, { ownerId: "user-a" })).toBeNull();
    expect(named.map.has(DRAFT_KEY)).toBe(false);

    const ownerless = memoryStorage();
    ownerless.map.set(DRAFT_KEY, "{not json");
    expect(loadDraft(ownerless, null, { ownerId: "user-a" })).toBeNull();
    expect(ownerless.map.get(DRAFT_KEY)).toBe("{not json");
    expect(parseDraftOwner(ownerless.map.get(DRAFT_KEY) ?? null)).toBeNull();
  });

  it("clears both storages for the current owner and reports no remaining envelope", () => {
    const local = memoryStorage();
    const legacy = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, local, {
      ownerId: DEVICE_OWNER,
      isSample: false,
    });
    legacy.map.set(LEGACY_DRAFT_KEY, "legacy");

    clearDraft(DEVICE_OWNER, local, legacy);
    expect([...local.map.keys()]).toEqual([draftClearKeyForOwner(DEVICE_OWNER)]);
    expect(legacy.map.size).toBe(0);
    expect(hasResumableDraft(DEVICE_OWNER, local)).toBe(false);
  });

  it("never advertises a sample envelope as resumable", () => {
    const storage = memoryStorage();
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, storage, {
      ownerId: DEVICE_OWNER,
      isSample: true,
    });
    expect(readDraftEnvelope(DEVICE_OWNER, storage)?.isSample).toBe(true);
    expect(hasResumableDraft(DEVICE_OWNER, storage)).toBe(false);
  });
});
