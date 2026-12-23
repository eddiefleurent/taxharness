import { isRecord } from "../tax/core/guards.js";

const TOKENIZED = /^<[a-z0-9_]+_[0-9a-f]+>$/i;
const ALREADY_TRUNCATED = /^(?:\*+|•+|…|\.{2,})[\s-]?[\p{L}\p{N}]{0,4}$/u;
const VISIBLE_CHARACTERS = 4;
const ACCOUNT_COLLECTIONS = ["capitalLots", "capitalAcquisitions"] as const;

export function maskAccountId(accountId: string): string {
  const trimmed = accountId.trim();
  if (trimmed === "" || TOKENIZED.test(trimmed) || ALREADY_TRUNCATED.test(trimmed)) return accountId;
  const characters = [...accountId.replace(/[^\p{L}\p{N}]/gu, "")];
  if (characters.length <= VISIBLE_CHARACTERS) return "****";
  return `****${characters.slice(-VISIBLE_CHARACTERS).join("")}`;
}

export function maskedCopyOf<T extends { accountId?: string | undefined }>(record: T): T | undefined {
  if (record.accountId === undefined) return undefined;
  const accountId = maskAccountId(record.accountId);
  return accountId === record.accountId ? undefined : { ...record, accountId };
}

function maskEntry(key: string, value: unknown): unknown {
  if (typeof value === "string") return key === "accountId" ? maskAccountId(value) : value;
  if (Array.isArray(value)) return value.map((item) => maskEntry("", item));
  return isRecord(value) ? maskAccountIds(value) : value;
}

export function maskAccountIds(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, maskEntry(key, entry)]));
}

export function restoreMaskedAccountIds(stored: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const restored = { ...next };
  for (const collection of ACCOUNT_COLLECTIONS) {
    const before = stored[collection];
    const after = next[collection];
    if (!Array.isArray(before) || !Array.isArray(after)) continue;
    const accountById = new Map<unknown, string>();
    for (const row of before) if (isRecord(row) && typeof row.accountId === "string") accountById.set(row.id, row.accountId);
    restored[collection] = after.map((row: unknown) => {
      if (!isRecord(row) || row.id === undefined) return row;
      const account = accountById.get(row.id);
      return account !== undefined && row.accountId === maskAccountId(account) ? { ...row, accountId: account } : row;
    });
  }
  return restored;
}
