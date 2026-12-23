import { parseReturnJson } from "../../security/json-guard.js";
import { isRecord } from "../../tax/core/guards.js";
import {
  DRAFT_CLEAR_KEY_PREFIX,
  DRAFT_CLEAR_MARKER,
  DRAFT_SCHEMA_VERSION,
  type DraftEnvelope,
  type DraftStorage,
  draftClearKeyForOwner,
  draftKeyForOwner,
} from "./draft-keys.js";
import {
  DRAFT_V2_SCHEMA_VERSION,
  LEGACY_V2_CLEAR_KEY_PREFIX,
  LEGACY_V2_CLEAR_MARKER,
  LEGACY_V2_DRAFT_KEY,
  legacyV2ClearKeyForOwner,
  legacyV2DraftKeyForOwner,
  parseDraftKey,
} from "./draft-slot-keys.js";

export type DraftCorruptReason = "malformed" | "unsupported_version" | "invalid_draft";

interface ParsedEnvelopeResult {
  envelope: DraftEnvelope | null;
  corrupt: boolean;
  reason?: DraftCorruptReason;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function readStorageKey(storage: DraftStorage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageKey(storage: DraftStorage | null, key: string, value: string): boolean {
  if (!storage) return false;
  try {
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStorageKey(storage: DraftStorage | null, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    void 0;
  }
}

export function removeStorageKeyIfValue(storage: DraftStorage | null, key: string, value: string): void {
  if (readStorageKey(storage, key) === value) removeStorageKey(storage, key);
}

export function allStorageKeys(storage: DraftStorage | null): string[] {
  if (!storage || typeof storage.key !== "function" || typeof storage.length !== "number") return [];
  const keys: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys;
}

function extractTaxYearFromDraft(draft: Record<string, unknown>): number | null {
  const options = asRecord(draft.options);
  if (options && typeof options.taxYear === "number" && Number.isInteger(options.taxYear)) return options.taxYear;
  const taxInput = asRecord(draft.taxInput);
  if (taxInput && typeof taxInput.taxYear === "number" && Number.isInteger(taxInput.taxYear)) return taxInput.taxYear;
  return null;
}

function isClearMarker(raw: string): boolean {
  return raw === DRAFT_CLEAR_MARKER || raw === LEGACY_V2_CLEAR_MARKER;
}

export function parseEnvelopeVersioned(raw: string | null, allowedVersion: number): ParsedEnvelopeResult {
  if (raw === null || raw.length === 0 || isClearMarker(raw)) return { envelope: null, corrupt: false };
  try {
    const root = asRecord(parseReturnJson(raw));
    if (!root) return { envelope: null, corrupt: true, reason: "malformed" };
    if (typeof root.schemaVersion !== "number" || !Number.isInteger(root.schemaVersion)) {
      return { envelope: null, corrupt: true, reason: "malformed" };
    }
    if (root.schemaVersion !== allowedVersion) {
      return { envelope: null, corrupt: true, reason: "unsupported_version" };
    }
    if (typeof root.ownerId !== "string" || root.ownerId.length === 0) {
      return { envelope: null, corrupt: true, reason: "malformed" };
    }
    if (typeof root.savedAt !== "string" || Number.isNaN(Date.parse(root.savedAt))) {
      return { envelope: null, corrupt: true, reason: "malformed" };
    }
    if (typeof root.isSample !== "boolean") {
      return { envelope: null, corrupt: true, reason: "malformed" };
    }
    const draft = asRecord(root.draft);
    if (!draft) return { envelope: null, corrupt: true, reason: "malformed" };
    const taxYear = typeof root.taxYear === "number" && Number.isInteger(root.taxYear) ? root.taxYear : extractTaxYearFromDraft(draft);
    if (taxYear === null) return { envelope: null, corrupt: true, reason: "malformed" };
    return {
      envelope: { schemaVersion: allowedVersion, ownerId: root.ownerId, taxYear, savedAt: root.savedAt, isSample: root.isSample, draft },
      corrupt: false,
    };
  } catch {
    return { envelope: null, corrupt: true, reason: "malformed" };
  }
}

export function hasClearTombstone(storage: DraftStorage | null, ownerId: string, taxYear?: number): boolean {
  if (readStorageKey(storage, draftClearKeyForOwner(ownerId)) !== null) return true;
  if (readStorageKey(storage, legacyV2ClearKeyForOwner(ownerId)) !== null) return true;
  if (taxYear !== undefined && readStorageKey(storage, draftClearKeyForOwner(ownerId, taxYear)) !== null) return true;
  return false;
}

export function clearTombstoneKeys(storage: DraftStorage | null): string[] {
  return allStorageKeys(storage).filter((key) => key.startsWith(DRAFT_CLEAR_KEY_PREFIX) || key.startsWith(LEGACY_V2_CLEAR_KEY_PREFIX));
}

export function ownerYearSlots(storage: DraftStorage | null, ownerId: string): Array<{ key: string; taxYear: number }> {
  if (!storage) return [];
  const slots: Array<{ key: string; taxYear: number }> = [];
  if (typeof storage.key === "function" && typeof storage.length === "number") {
    for (const key of allStorageKeys(storage)) {
      const parsed = parseDraftKey(key);
      if (parsed && parsed.ownerId === ownerId) slots.push({ key, taxYear: parsed.taxYear });
    }
    return slots;
  }
  for (let taxYear = 2020; taxYear <= 2030; taxYear += 1) {
    const key = draftKeyForOwner(ownerId, taxYear);
    if (readStorageKey(storage, key) !== null) slots.push({ key, taxYear });
  }
  return slots;
}

export function upgradeEnvelopeToV3(envelope: DraftEnvelope): DraftEnvelope {
  const taxYear = envelope.taxYear ?? extractTaxYearFromDraft(envelope.draft) ?? 2025;
  return {
    schemaVersion: DRAFT_SCHEMA_VERSION,
    ownerId: envelope.ownerId,
    taxYear,
    savedAt: envelope.savedAt,
    isSample: envelope.isSample,
    draft: envelope.draft,
  };
}

function migrateV2KeyForOwner(
  ownerId: string,
  storage: DraftStorage | null,
  sourceKey: string,
): { envelope: DraftEnvelope | null; migrated: boolean; corrupt: boolean; reason?: DraftCorruptReason } {
  const raw = readStorageKey(storage, sourceKey);
  if (raw === null || raw.length === 0 || isClearMarker(raw)) return { envelope: null, migrated: false, corrupt: false };
  const parsed = parseEnvelopeVersioned(raw, DRAFT_V2_SCHEMA_VERSION);
  if (!parsed.envelope) {
    return { envelope: null, migrated: false, corrupt: parsed.corrupt, reason: parsed.reason };
  }
  if (parsed.envelope.ownerId !== ownerId) return { envelope: null, migrated: false, corrupt: false };
  const upgraded = upgradeEnvelopeToV3(parsed.envelope);
  const taxYear = upgraded.taxYear ?? 2025;
  if (hasClearTombstone(storage, ownerId, taxYear)) {
    removeStorageKeyIfValue(storage, sourceKey, raw);
    return { envelope: null, migrated: false, corrupt: false };
  }
  const targetKey = draftKeyForOwner(ownerId, taxYear);
  const existingTarget = readStorageKey(storage, targetKey);
  if (existingTarget !== null) {
    const parsedTarget = parseEnvelopeVersioned(existingTarget, DRAFT_SCHEMA_VERSION);
    if (parsedTarget.envelope && parsedTarget.envelope.ownerId === ownerId) {
      removeStorageKeyIfValue(storage, sourceKey, raw);
      return { envelope: parsedTarget.envelope, migrated: false, corrupt: false };
    }
    return { envelope: upgraded, migrated: false, corrupt: false };
  }
  const serialized = JSON.stringify(upgraded);
  if (writeStorageKey(storage, targetKey, serialized)) {
    removeStorageKeyIfValue(storage, sourceKey, raw);
    if (
      hasClearTombstone(storage, ownerId, taxYear) ||
      readStorageKey(storage, LEGACY_V2_DRAFT_KEY) === DRAFT_CLEAR_MARKER ||
      readStorageKey(storage, LEGACY_V2_DRAFT_KEY) === LEGACY_V2_CLEAR_MARKER
    ) {
      removeStorageKey(storage, targetKey);
      return { envelope: null, migrated: false, corrupt: false };
    }
    return { envelope: upgraded, migrated: true, corrupt: false };
  }
  return { envelope: upgraded, migrated: false, corrupt: false };
}

export function migrateV2ForOwner(
  ownerId: string,
  storage: DraftStorage | null,
): { envelope: DraftEnvelope | null; migrated: boolean; corrupt: boolean; reason?: DraftCorruptReason } {
  const perOwner = migrateV2KeyForOwner(ownerId, storage, legacyV2DraftKeyForOwner(ownerId));
  if (perOwner.envelope || perOwner.corrupt) return perOwner;
  return migrateV2KeyForOwner(ownerId, storage, LEGACY_V2_DRAFT_KEY);
}
