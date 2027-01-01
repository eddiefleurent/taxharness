import { canonicalMaskedAccount } from "./core/index.js";
import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { type WalletBasisResult, walletKey } from "./crypto-1099da-lots.js";

const LAST_FOUR_ACCOUNT = /^\*{4}[\p{L}\p{N}]{4}$/u;

interface WalletRecord {
  broker: string;
  accountId?: string | undefined;
}

interface AlignedWallets {
  lots: readonly CapitalLot[];
  acquisitions: readonly CapitalAcquisition[];
}

function lastFourOf(record: WalletRecord): { key: string; accountId: string; masked: boolean } | undefined {
  const canonical = record.accountId === undefined ? undefined : canonicalMaskedAccount(record.accountId);
  if (!canonical || !LAST_FOUR_ACCOUNT.test(canonical.accountId)) return undefined;
  return { ...canonical, key: walletKey(record.broker, canonical.accountId) };
}

export function alignWalletAccounts(lots: readonly CapitalLot[], acquisitions: readonly CapitalAcquisition[]): AlignedWallets {
  const wallets = new Map<string, { hasMasked: boolean; fullAccounts: Set<string> }>();
  for (const record of [...lots, ...acquisitions]) {
    const lastFour = lastFourOf(record);
    if (!lastFour) continue;
    const wallet = wallets.get(lastFour.key) ?? { hasMasked: false, fullAccounts: new Set<string>() };
    wallets.set(lastFour.key, wallet);
    if (lastFour.masked) wallet.hasMasked = true;
    else wallet.fullAccounts.add(walletKey(record.broker, record.accountId));
  }
  const align = <T extends WalletRecord>(record: T): T => {
    const lastFour = lastFourOf(record);
    const wallet = lastFour && wallets.get(lastFour.key);
    return lastFour && wallet?.hasMasked && wallet.fullAccounts.size <= 1 ? { ...record, accountId: lastFour.accountId } : record;
  };
  return { lots: lots.map(align), acquisitions: acquisitions.map(align) };
}

export function restoreWalletAccounts(
  result: WalletBasisResult,
  original: readonly CapitalLot[],
  aligned: readonly CapitalLot[],
): WalletBasisResult {
  const originalById = new Map(original.map((lot) => [lot.id, lot]));
  const disposalOf = new Map([...result.assignments, ...result.shortfalls].map((row) => [row.rowId, row.disposalId]));
  const lots = result.lots.map((lot, index) => {
    const source = original[index] ?? originalById.get(disposalOf.get(lot.id) ?? lot.id);
    if (!source) return lot;
    if (lot === aligned[index]) return source;
    return source.accountId === undefined || source.accountId === lot.accountId ? lot : { ...lot, accountId: source.accountId };
  });
  const withWallet = <T extends { disposalId: string; wallet: string }>(row: T): T => {
    const source = originalById.get(row.disposalId);
    return source ? { ...row, wallet: walletKey(source.broker, source.accountId) } : row;
  };
  return { ...result, lots, assignments: result.assignments.map(withWallet), shortfalls: result.shortfalls.map(withWallet) };
}
