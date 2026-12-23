import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DRAFT_SCHEMA_VERSION, type DraftStorage, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import {
  clearDraft,
  hasResumableDraft,
  listSavedDraftYears,
  readDraftEnvelope,
  readDraftEnvelopeState,
  resumableDraftOwner,
} from "../../src/ui/draft/draft-resume.js";
import { DRAFT_V2_SCHEMA_VERSION, LEGACY_V2_DRAFT_KEY, legacyV2DraftKeyForOwner } from "../../src/ui/draft/draft-slot-keys.js";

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

function envelope(ownerId: string, taxYear: number, savedAt: string): string {
  return JSON.stringify({
    schemaVersion: DRAFT_SCHEMA_VERSION,
    ownerId,
    taxYear,
    savedAt,
    isSample: false,
    draft: { taxInput: { taxYear }, options: { taxYear }, confirmations: {}, importWarnings: [] },
  });
}

function legacyV2Envelope(ownerId: string, taxYear: number, savedAt: string): string {
  return JSON.stringify({
    schemaVersion: DRAFT_V2_SCHEMA_VERSION,
    ownerId,
    taxYear,
    savedAt,
    isSample: false,
    draft: { taxInput: { taxYear }, options: { taxYear }, confirmations: {}, importWarnings: [] },
  });
}

const ownerId = fc.stringMatching(/^[A-Za-z0-9_-]{1,24}$/);
const taxYear = fc.integer({ min: 2020, max: 2035 });
const savedAt = fc.integer({ min: 2024, max: 2030 }).map((year) => `${year}-01-15T12:00:00.000Z`);

describe("cleared draft tombstones suppress slot resurrection", () => {
  it("hides and removes stale v3 slots for both owner-wide and year-scoped clears", () => {
    fc.assert(
      fc.property(ownerId, taxYear, savedAt, fc.boolean(), (owner, year, stamp, yearScoped) => {
        const storage = memoryStorage();
        const raw = envelope(owner, year, stamp);
        storage.map.set(draftKeyForOwner(owner, year), raw);
        clearDraft(owner, storage, null, yearScoped ? year : undefined);
        storage.map.set(draftKeyForOwner(owner, year), raw);

        expect(readDraftEnvelope(owner, storage, null, year)).toBeNull();
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);

        storage.map.set(draftKeyForOwner(owner, year), raw);
        expect(readDraftEnvelope(owner, storage)).toBeNull();
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);

        storage.map.set(draftKeyForOwner(owner, year), raw);
        expect(readDraftEnvelopeState(owner, storage, null, year).envelope).toBeNull();
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);

        storage.map.set(draftKeyForOwner(owner, year), raw);
        expect(readDraftEnvelopeState(owner, storage, null).envelope).toBeNull();
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);

        storage.map.set(draftKeyForOwner(owner, year), raw);
        expect(hasResumableDraft(owner, storage, year)).toBe(false);
        expect(hasResumableDraft(owner, storage)).toBe(false);

        storage.map.set(draftKeyForOwner(owner, year), raw);
        expect(resumableDraftOwner(storage)).toBeNull();
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);

        storage.map.set(draftKeyForOwner(owner, year), raw);
        expect(listSavedDraftYears(owner, storage)).toEqual([]);
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);
      }),
      { numRuns: 30 },
    );
  });

  it("does not migrate or resurrect legacy v2 slots after a clear tombstone", () => {
    fc.assert(
      fc.property(ownerId, taxYear, savedAt, fc.boolean(), (owner, year, stamp, ownerScope) => {
        const storage = memoryStorage();
        const raw = envelope(owner, year, stamp);
        storage.map.set(draftKeyForOwner(owner, year), raw);
        clearDraft(owner, storage, null, ownerScope ? undefined : year);

        const v2Raw = legacyV2Envelope(owner, year, stamp);
        storage.map.set(LEGACY_V2_DRAFT_KEY, v2Raw);
        storage.map.set(legacyV2DraftKeyForOwner(owner), v2Raw);
        expect(readDraftEnvelope(owner, storage, null, year)).toBeNull();
        expect(readDraftEnvelope(owner, storage, null, year + 1)).toBeNull();
        expect(storage.map.has(legacyV2DraftKeyForOwner(owner))).toBe(false);
        expect(storage.map.has(LEGACY_V2_DRAFT_KEY)).toBe(false);
        expect(storage.map.has(draftKeyForOwner(owner, year))).toBe(false);
      }),
      { numRuns: 20 },
    );
  });
});
