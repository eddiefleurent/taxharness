import { canonicalMaskedAccount } from "./core/masked-account.js";
import type { CapitalAcquisition, CapitalLot } from "./core/schemas.js";
import { type WalletOf, walletKey } from "./crypto-1099da-lots.js";

const LAST_FOUR_ACCOUNT = /^\*{4}[\p{L}\p{N}]{4}$/u;

interface WalletRecord {
  broker: string;
  accountId?: string | undefined;
}

function lastFourOf(record: WalletRecord): { key: string; masked: boolean } | undefined {
  const canonical = record.accountId === undefined ? undefined : canonicalMaskedAccount(record.accountId);
  if (!canonical || !LAST_FOUR_ACCOUNT.test(canonical.accountId)) return undefined;
  return { masked: canonical.masked, key: walletKey(record.broker, canonical.accountId) };
}

export function walletMatcher(lots: readonly CapitalLot[], acquisitions: readonly CapitalAcquisition[]): WalletOf {
  const wallets = new Map<string, { hasMasked: boolean; fullAccounts: Set<string> }>();
  for (const record of [...lots, ...acquisitions]) {
    const lastFour = lastFourOf(record);
    if (!lastFour) continue;
    const wallet = wallets.get(lastFour.key) ?? { hasMasked: false, fullAccounts: new Set<string>() };
    wallets.set(lastFour.key, wallet);
    if (lastFour.masked) wallet.hasMasked = true;
    else wallet.fullAccounts.add(walletKey(record.broker, record.accountId));
  }
  return (record) => {
    const lastFour = lastFourOf(record);
    const wallet = lastFour && wallets.get(lastFour.key);
    return lastFour && wallet?.hasMasked && wallet.fullAccounts.size <= 1 ? lastFour.key : walletKey(record.broker, record.accountId);
  };
}
