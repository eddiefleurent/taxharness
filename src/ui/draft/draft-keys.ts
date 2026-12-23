export {
  DEVICE_OWNER,
  draftClearToken,
  invalidateDraftWrites,
  isDraftStorageKey,
  subscribeDraftInvalidation,
} from "./draft-bootstrap-keys.js";

export const DRAFT_KEY = "taxharness:draft-return:v3";
export const DRAFT_KEY_PREFIX = `${DRAFT_KEY}:`;
export const LEGACY_DRAFT_KEY = "taxharness:draft-return:v1";
export const DRAFT_SCHEMA_VERSION = 3;
export const DEFAULT_DRAFT_TAX_YEAR = 2025;
export const DRAFT_CLEAR_MARKER = "taxharness:draft-cleared:v3";
export const DRAFT_CLEAR_KEY_PREFIX = `${DRAFT_CLEAR_MARKER}:`;

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem"> & Partial<Pick<Storage, "key" | "length">>;

export interface DraftEnvelope {
  schemaVersion: number;
  ownerId: string;
  taxYear?: number;
  savedAt: string;
  isSample: boolean;
  draft: Record<string, unknown>;
}

export function draftKeyForOwner(ownerId: string, taxYear: number = DEFAULT_DRAFT_TAX_YEAR): string {
  return `${DRAFT_KEY_PREFIX}${ownerId}:${taxYear}`;
}

export function draftClearKeyForOwner(ownerId: string, taxYear?: number): string {
  return taxYear !== undefined ? `${DRAFT_CLEAR_KEY_PREFIX}${ownerId}:${taxYear}` : `${DRAFT_CLEAR_KEY_PREFIX}${ownerId}`;
}

export function defaultStorage(): DraftStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function legacySessionStorage(): DraftStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
