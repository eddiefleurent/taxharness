export interface IncomeIdentity {
  account: string;
  payer: string;
  taxYear?: number;
}

export type IncomeIdentities = WeakMap<object, IncomeIdentity>;

export function normalizePayer(payer: string): string {
  return payer
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^.+\bas agent for (.+)$/, "$1");
}

export function incomeIdentity(account: string, payer: string, taxYear?: number): IncomeIdentity | undefined {
  const fullAccount = account.trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(fullAccount) || fullAccount.replace(/\D/g, "").length < 5 || /xx/i.test(fullAccount)) return;
  const party = normalizePayer(payer);
  if (party) return { account: fullAccount, payer: party, taxYear };
  return undefined;
}
