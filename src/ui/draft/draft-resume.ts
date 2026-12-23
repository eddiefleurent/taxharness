import { parseReturnJson } from "../../security/json-guard.js";
import {
  DEFAULT_DRAFT_TAX_YEAR,
  DRAFT_CLEAR_MARKER,
  DRAFT_KEY,
  DRAFT_SCHEMA_VERSION,
  type DraftEnvelope,
  type DraftStorage,
  defaultStorage,
  draftClearKeyForOwner,
  draftKeyForOwner,
  invalidateDraftWrites,
  LEGACY_DRAFT_KEY,
  legacySessionStorage,
} from "./draft-keys.js";
import {
  DRAFT_V2_SCHEMA_VERSION,
  draftClearTargetForKey,
  LEGACY_V2_CLEAR_MARKER,
  LEGACY_V2_DRAFT_KEY,
  LEGACY_V2_DRAFT_KEY_PREFIX,
  legacyV2ClearKeyForOwner,
  legacyV2DraftKeyForOwner,
  parseDraftKey,
} from "./draft-slot-keys.js";
import {
  allStorageKeys,
  asRecord,
  clearTombstoneKeys,
  type DraftCorruptReason,
  hasClearTombstone,
  migrateV2ForOwner,
  ownerYearSlots,
  parseEnvelopeVersioned,
  readStorageKey,
  removeStorageKey,
  removeStorageKeyIfValue,
  upgradeEnvelopeToV3,
  writeStorageKey,
} from "./draft-year-slots.js";

export type { DraftCorruptReason };

const DRAFT_CLEAR_TOMBSTONE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function writeClearTombstone(ownerId: string, storage: DraftStorage | null, taxYear?: number): void {
  writeStorageKey(
    storage,
    draftClearKeyForOwner(ownerId, taxYear),
    JSON.stringify({
      ownerId,
      ...(taxYear !== undefined ? { taxYear } : {}),
      clearedAt: Date.now(),
      nonce: Math.random().toString(36).slice(2),
    }),
  );
}

function parseClearedAt(raw: string | null): number | null {
  if (raw === null) return null;
  try {
    const root = asRecord(parseReturnJson(raw));
    const clearedAt = root?.clearedAt;
    if (typeof clearedAt === "number" && Number.isFinite(clearedAt)) return clearedAt;
    if (typeof clearedAt === "string" && clearedAt.length > 0) {
      const numeric = Number(clearedAt);
      if (Number.isFinite(numeric)) return numeric;
      const parsed = Date.parse(clearedAt);
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function sweepClearTombstones(
  storage: DraftStorage | null = defaultStorage(),
  nowMs: number = Date.now(),
  maxAgeMs: number = DRAFT_CLEAR_TOMBSTONE_MAX_AGE_MS,
): void {
  if (!storage) return;
  const legacyOwner = parseDraftOwner(readStorageKey(storage, DRAFT_KEY)) ?? parseDraftOwner(readStorageKey(storage, LEGACY_V2_DRAFT_KEY));
  for (const key of clearTombstoneKeys(storage)) {
    const target = draftClearTargetForKey(key);
    if (!target || target.ownerId.length === 0 || legacyOwner === target.ownerId) continue;
    const clearedAt = parseClearedAt(readStorageKey(storage, key));
    if (clearedAt !== null && nowMs - clearedAt >= maxAgeMs) removeStorageKey(storage, key);
  }
}

export function parseDraftOwner(raw: string | null): string | null {
  if (raw === null || raw.length === 0 || raw === DRAFT_CLEAR_MARKER || raw === LEGACY_V2_CLEAR_MARKER) return null;
  try {
    const root = asRecord(parseReturnJson(raw));
    if (!root) return null;
    if (typeof root.ownerId !== "string" || root.ownerId.length === 0) return null;
    return root.ownerId;
  } catch {
    return null;
  }
}

export function parseDraftEnvelope(raw: string | null): DraftEnvelope | null {
  return parseEnvelopeVersioned(raw, DRAFT_SCHEMA_VERSION).envelope;
}

export function removeDraftKey(ownerId: string, storage: DraftStorage | null = defaultStorage(), taxYear?: number): void {
  if (taxYear !== undefined) {
    removeStorageKey(storage, draftKeyForOwner(ownerId, taxYear));
    const v2Key = legacyV2DraftKeyForOwner(ownerId);
    const v2Parsed = parseEnvelopeVersioned(readStorageKey(storage, v2Key), DRAFT_V2_SCHEMA_VERSION).envelope;
    if (v2Parsed && v2Parsed.ownerId === ownerId && v2Parsed.taxYear === taxYear) removeStorageKey(storage, v2Key);
    return;
  }
  for (const slot of ownerYearSlots(storage, ownerId)) removeStorageKey(storage, slot.key);
  removeStorageKey(storage, draftKeyForOwner(ownerId, DEFAULT_DRAFT_TAX_YEAR));
  removeStorageKey(storage, legacyV2DraftKeyForOwner(ownerId));
  const legacyRaw = readStorageKey(storage, DRAFT_KEY);
  if (legacyRaw !== null && parseDraftOwner(legacyRaw) === ownerId) removeStorageKey(storage, DRAFT_KEY);
  const legacyV2Raw = readStorageKey(storage, LEGACY_V2_DRAFT_KEY);
  if (legacyV2Raw !== null && parseDraftOwner(legacyV2Raw) === ownerId) removeStorageKey(storage, LEGACY_V2_DRAFT_KEY);
}

export function purgeLegacyDraft(
  storage: DraftStorage | null = defaultStorage(),
  legacyStorage: DraftStorage | null = storage === defaultStorage() ? legacySessionStorage() : null,
): void {
  removeStorageKey(storage, LEGACY_DRAFT_KEY);
  if (legacyStorage && legacyStorage !== storage) removeStorageKey(legacyStorage, LEGACY_DRAFT_KEY);
}

interface DraftEnvelopeRead {
  envelope: DraftEnvelope | null;
  source: "own" | "migrated" | "legacy" | null;
  corrupt: boolean;
  reason?: DraftCorruptReason;
}

function isNewerEnvelope(candidate: DraftEnvelope, current: DraftEnvelope): boolean {
  const candidateSavedAt = Date.parse(candidate.savedAt);
  const currentSavedAt = Date.parse(current.savedAt);
  if (candidateSavedAt !== currentSavedAt) return candidateSavedAt > currentSavedAt;
  if (candidate.ownerId !== current.ownerId) return candidate.ownerId > current.ownerId;
  return (candidate.taxYear ?? 0) > (current.taxYear ?? 0);
}

function readLegacySingleSlot(ownerId: string, storage: DraftStorage, taxYear?: number): DraftEnvelopeRead {
  const legacyRaw = readStorageKey(storage, DRAFT_KEY);
  if (legacyRaw === null || parseDraftOwner(legacyRaw) !== ownerId) return { envelope: null, source: null, corrupt: false };
  const parsed = parseEnvelopeVersioned(legacyRaw, DRAFT_SCHEMA_VERSION);
  if (!parsed.envelope) {
    removeStorageKey(storage, DRAFT_KEY);
    return { envelope: null, source: null, corrupt: parsed.corrupt, reason: parsed.reason };
  }
  const slotYear = parsed.envelope.taxYear ?? DEFAULT_DRAFT_TAX_YEAR;
  if (taxYear !== undefined && slotYear !== taxYear) return { envelope: null, source: null, corrupt: false };
  if (hasClearTombstone(storage, ownerId, slotYear)) {
    removeStorageKeyIfValue(storage, DRAFT_KEY, legacyRaw);
    return { envelope: null, source: null, corrupt: false };
  }
  const key = draftKeyForOwner(ownerId, slotYear);
  if (readStorageKey(storage, key) !== null) return { envelope: parsed.envelope, source: "legacy", corrupt: false };
  if (writeStorageKey(storage, key, legacyRaw)) {
    removeStorageKeyIfValue(storage, DRAFT_KEY, legacyRaw);
    if (hasClearTombstone(storage, ownerId, slotYear) || readStorageKey(storage, DRAFT_KEY) === DRAFT_CLEAR_MARKER) {
      removeStorageKey(storage, key);
      return { envelope: null, source: null, corrupt: false };
    }
    return { envelope: parsed.envelope, source: "migrated", corrupt: false };
  }
  return { envelope: parsed.envelope, source: "legacy", corrupt: false };
}

export function readDraftEnvelopeState(
  ownerId: string,
  storage: DraftStorage | null = defaultStorage(),
  legacyStorage: DraftStorage | null = storage === defaultStorage() ? legacySessionStorage() : null,
  taxYear?: number,
): DraftEnvelopeRead {
  purgeLegacyDraft(storage, legacyStorage);
  if (!storage) return { envelope: null, source: null, corrupt: false };
  const migratedV2 = migrateV2ForOwner(ownerId, storage);
  if (taxYear !== undefined) {
    const key = draftKeyForOwner(ownerId, taxYear);
    const ownRaw = readStorageKey(storage, key);
    if (ownRaw !== null) {
      const parsed = parseEnvelopeVersioned(ownRaw, DRAFT_SCHEMA_VERSION);
      if (parsed.envelope !== null) {
        if (parsed.envelope.ownerId !== ownerId) {
          removeStorageKey(storage, key);
          return { envelope: null, source: null, corrupt: false };
        }
        if (hasClearTombstone(storage, ownerId, taxYear)) {
          removeStorageKey(storage, key);
          return { envelope: null, source: null, corrupt: false };
        }
        if (parseDraftOwner(readStorageKey(storage, DRAFT_KEY)) === ownerId) removeStorageKey(storage, DRAFT_KEY);
        return {
          envelope: parsed.envelope,
          source: migratedV2.migrated && migratedV2.envelope?.taxYear === taxYear ? "migrated" : "own",
          corrupt: false,
        };
      }
      if (hasClearTombstone(storage, ownerId, taxYear)) {
        removeStorageKey(storage, key);
        return { envelope: null, source: null, corrupt: false };
      }
      const legacy = readLegacySingleSlot(ownerId, storage, taxYear);
      if (legacy.envelope) return legacy;
      if (migratedV2.envelope && migratedV2.envelope.taxYear === taxYear) {
        if (hasClearTombstone(storage, ownerId, taxYear)) {
          removeStorageKey(storage, key);
          return { envelope: null, source: null, corrupt: false };
        }
        return { envelope: migratedV2.envelope, source: migratedV2.migrated ? "migrated" : "legacy", corrupt: false };
      }
      return { envelope: null, source: null, corrupt: parsed.corrupt, reason: parsed.reason };
    }
    if (migratedV2.envelope && migratedV2.envelope.taxYear === taxYear) {
      if (hasClearTombstone(storage, ownerId, taxYear)) {
        removeStorageKey(storage, key);
        return { envelope: null, source: null, corrupt: false };
      }
      return { envelope: migratedV2.envelope, source: migratedV2.migrated ? "migrated" : "legacy", corrupt: false };
    }
    const legacy = readLegacySingleSlot(ownerId, storage, taxYear);
    if (legacy.envelope || legacy.corrupt) return legacy;
    return { envelope: null, source: null, corrupt: migratedV2.corrupt, reason: migratedV2.reason };
  }

  let newest: DraftEnvelopeRead = { envelope: null, source: null, corrupt: false };
  let firstCorrupt: DraftCorruptReason | undefined;
  let hasValidOwn = false;
  const slots = ownerYearSlots(storage, ownerId);
  for (const slot of slots) {
    const raw = readStorageKey(storage, slot.key);
    const parsed = parseEnvelopeVersioned(raw, DRAFT_SCHEMA_VERSION);
    if (!parsed.envelope) {
      if (parsed.corrupt && firstCorrupt === undefined) firstCorrupt = parsed.reason;
      continue;
    }
    if (parsed.envelope.ownerId !== ownerId) {
      removeStorageKey(storage, slot.key);
      continue;
    }
    if (hasClearTombstone(storage, ownerId, slot.taxYear)) {
      removeStorageKey(storage, slot.key);
      continue;
    }
    hasValidOwn = true;
    const source = migratedV2.migrated && migratedV2.envelope?.taxYear === slot.taxYear ? "migrated" : "own";
    if (!newest.envelope || isNewerEnvelope(parsed.envelope, newest.envelope)) {
      newest = { envelope: parsed.envelope, source, corrupt: false };
    }
  }
  const legacy = readLegacySingleSlot(ownerId, storage);
  if (legacy.envelope && (!newest.envelope || isNewerEnvelope(legacy.envelope, newest.envelope))) {
    newest = legacy;
  } else if (legacy.corrupt && firstCorrupt === undefined) {
    firstCorrupt = legacy.reason;
  } else if (hasValidOwn && parseDraftOwner(readStorageKey(storage, DRAFT_KEY)) === ownerId) {
    removeStorageKey(storage, DRAFT_KEY);
  }
  if (
    migratedV2.envelope &&
    migratedV2.envelope.taxYear !== undefined &&
    hasClearTombstone(storage, ownerId, migratedV2.envelope.taxYear)
  ) {
    removeStorageKey(storage, draftKeyForOwner(ownerId, migratedV2.envelope.taxYear));
  } else if (migratedV2.envelope && (!newest.envelope || isNewerEnvelope(migratedV2.envelope, newest.envelope))) {
    newest = { envelope: migratedV2.envelope, source: migratedV2.migrated ? "migrated" : "legacy", corrupt: false };
  } else if (migratedV2.corrupt && firstCorrupt === undefined) {
    firstCorrupt = migratedV2.reason;
  }
  if (newest.envelope) return newest;
  return { envelope: null, source: null, corrupt: firstCorrupt !== undefined, reason: firstCorrupt };
}

export function readDraftEnvelope(
  ownerId: string,
  storage: DraftStorage | null = defaultStorage(),
  legacyStorage: DraftStorage | null = storage === defaultStorage() ? legacySessionStorage() : null,
  taxYear?: number,
): DraftEnvelope | null {
  return readDraftEnvelopeState(ownerId, storage, legacyStorage, taxYear).envelope;
}

export function hasDraftEnvelope(ownerId: string, storage: DraftStorage | null = defaultStorage(), taxYear?: number): boolean {
  return readDraftEnvelope(ownerId, storage, undefined, taxYear) !== null;
}

export function listSavedDraftYears(ownerId: string, storage: DraftStorage | null = defaultStorage()): number[] {
  if (!storage || ownerId.length === 0) return [];
  purgeLegacyDraft(storage);
  const migrated = migrateV2ForOwner(ownerId, storage);
  const years = new Set<number>();
  for (const slot of ownerYearSlots(storage, ownerId)) {
    const parsed = parseEnvelopeVersioned(readStorageKey(storage, slot.key), DRAFT_SCHEMA_VERSION).envelope;
    if (parsed && parsed.ownerId === ownerId && !parsed.isSample) {
      if (hasClearTombstone(storage, ownerId, slot.taxYear)) removeStorageKey(storage, slot.key);
      else years.add(slot.taxYear);
    }
  }
  if (migrated.envelope && !migrated.envelope.isSample && migrated.envelope.taxYear !== undefined) {
    if (hasClearTombstone(storage, ownerId, migrated.envelope.taxYear))
      removeStorageKey(storage, draftKeyForOwner(ownerId, migrated.envelope.taxYear));
    else years.add(migrated.envelope.taxYear);
  }
  const legacySingle = parseEnvelopeVersioned(readStorageKey(storage, DRAFT_KEY), DRAFT_SCHEMA_VERSION).envelope;
  if (legacySingle && legacySingle.ownerId === ownerId && !legacySingle.isSample && legacySingle.taxYear !== undefined) {
    if (hasClearTombstone(storage, ownerId, legacySingle.taxYear)) removeStorageKey(storage, DRAFT_KEY);
    else years.add(legacySingle.taxYear);
  }
  return [...years].sort((left, right) => left - right);
}

export function resumableDraftOwner(storage: DraftStorage | null = defaultStorage()): string | null {
  purgeLegacyDraft(storage);
  sweepClearTombstones(storage);
  let newest: DraftEnvelope | null = null;
  const legacyRaw = readStorageKey(storage, DRAFT_KEY);
  const legacyV3 = parseDraftEnvelope(legacyRaw);
  if (legacyV3 !== null && !legacyV3.isSample) {
    if (hasClearTombstone(storage, legacyV3.ownerId, legacyV3.taxYear)) removeStorageKeyIfValue(storage, DRAFT_KEY, legacyRaw ?? "");
    else newest = legacyV3;
  }
  const legacyV2Raw = readStorageKey(storage, LEGACY_V2_DRAFT_KEY);
  const legacyV2 = parseEnvelopeVersioned(legacyV2Raw, DRAFT_V2_SCHEMA_VERSION).envelope;
  if (legacyV2 !== null && !legacyV2.isSample) {
    const upgraded = upgradeEnvelopeToV3(legacyV2);
    if (hasClearTombstone(storage, upgraded.ownerId, upgraded.taxYear))
      removeStorageKeyIfValue(storage, LEGACY_V2_DRAFT_KEY, legacyV2Raw ?? "");
    else if (newest === null || isNewerEnvelope(upgraded, newest)) newest = upgraded;
  }
  for (const key of allStorageKeys(storage)) {
    const parsedKey = parseDraftKey(key);
    if (parsedKey) {
      const envelope = parseDraftEnvelope(readStorageKey(storage, key));
      if (envelope === null || envelope.ownerId !== parsedKey.ownerId || envelope.isSample) continue;
      if (hasClearTombstone(storage, parsedKey.ownerId, parsedKey.taxYear)) {
        removeStorageKey(storage, key);
        continue;
      }
      if (newest === null || isNewerEnvelope(envelope, newest)) newest = envelope;
      continue;
    }
    if (key.startsWith(LEGACY_V2_DRAFT_KEY_PREFIX)) {
      const ownerId = key.slice(LEGACY_V2_DRAFT_KEY_PREFIX.length);
      const envelope = parseEnvelopeVersioned(readStorageKey(storage, key), DRAFT_V2_SCHEMA_VERSION).envelope;
      if (envelope === null || envelope.ownerId !== ownerId || envelope.isSample) continue;
      const upgraded = upgradeEnvelopeToV3(envelope);
      if (hasClearTombstone(storage, ownerId, upgraded.taxYear)) {
        removeStorageKey(storage, key);
        continue;
      }
      if (newest === null || isNewerEnvelope(upgraded, newest)) newest = upgraded;
    }
  }
  return newest?.ownerId ?? null;
}

export function hasResumableDraft(ownerId: string, storage: DraftStorage | null = defaultStorage(), taxYear?: number): boolean {
  const envelope = readDraftEnvelope(ownerId, storage, undefined, taxYear);
  return envelope !== null && !envelope.isSample;
}

export function clearDraft(
  ownerId: string,
  storage: DraftStorage | null = defaultStorage(),
  legacyStorage: DraftStorage | null = storage === defaultStorage() ? legacySessionStorage() : null,
  taxYear?: number,
): void {
  invalidateDraftWrites();
  writeClearTombstone(ownerId, storage, taxYear);
  removeDraftKey(ownerId, storage, taxYear);
  if (taxYear === undefined) removeStorageKey(storage, legacyV2ClearKeyForOwner(ownerId));
  purgeLegacyDraft(storage, legacyStorage);
}
