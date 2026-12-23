import { DRAFT_CLEAR_KEY_PREFIX, DRAFT_KEY_PREFIX } from "./draft-keys.js";

export const LEGACY_V2_DRAFT_KEY = "taxharness:draft-return:v2";
export const LEGACY_V2_DRAFT_KEY_PREFIX = `${LEGACY_V2_DRAFT_KEY}:`;
export const DRAFT_V2_SCHEMA_VERSION = 2;
export const LEGACY_V2_CLEAR_MARKER = "taxharness:draft-cleared:v2";
export const LEGACY_V2_CLEAR_KEY_PREFIX = `${LEGACY_V2_CLEAR_MARKER}:`;

export function legacyV2DraftKeyForOwner(ownerId: string): string {
  return `${LEGACY_V2_DRAFT_KEY_PREFIX}${ownerId}`;
}

export function legacyV2ClearKeyForOwner(ownerId: string): string {
  return `${LEGACY_V2_CLEAR_KEY_PREFIX}${ownerId}`;
}

export function parseDraftKey(key: string): { ownerId: string; taxYear: number } | null {
  if (!key.startsWith(DRAFT_KEY_PREFIX)) return null;
  const rest = key.slice(DRAFT_KEY_PREFIX.length);
  const sep = rest.lastIndexOf(":");
  if (sep <= 0) return null;
  const ownerId = rest.slice(0, sep);
  const yearPart = rest.slice(sep + 1);
  if (!/^\d{4}$/.test(yearPart)) return null;
  const taxYear = Number(yearPart);
  return Number.isInteger(taxYear) ? { ownerId, taxYear } : null;
}

export function draftClearTargetForKey(key: string): { ownerId: string; taxYear: number | null } | null {
  const prefix = key.startsWith(DRAFT_CLEAR_KEY_PREFIX)
    ? DRAFT_CLEAR_KEY_PREFIX
    : key.startsWith(LEGACY_V2_CLEAR_KEY_PREFIX)
      ? LEGACY_V2_CLEAR_KEY_PREFIX
      : null;
  if (prefix === null) return null;
  const rest = key.slice(prefix.length);
  if (rest.length === 0) return null;
  const sep = rest.lastIndexOf(":");
  if (sep > 0) {
    const yearPart = rest.slice(sep + 1);
    if (/^\d{4}$/.test(yearPart)) {
      return { ownerId: rest.slice(0, sep), taxYear: Number(yearPart) };
    }
  }
  return { ownerId: rest, taxYear: null };
}
