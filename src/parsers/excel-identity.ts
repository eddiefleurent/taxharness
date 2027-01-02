import { incomeIdentity } from "./income-identity.js";

const IGNORED_INCOME_LABEL_RE =
  /^(?:(?:tax|calendar|statement)\s+)?year$|^tin(?:\s+(?:number|no\.?|#))?$|^payer(?:['’]s)?(?:\s+(?:name|tin|id|federal\s+id(?:entification)?(?:\s+number)?|phone|telephone))?$|^recipient(?:['’]s)?(?:\s+(?:name|tin|id|account(?:\s+(?:number|no\.?|id|#))?))?$|^(?:account|acct)(?:\s+(?:number|no\.?|id|#))?$|^(?:grand\s+|sub[\s-]*)?totals?(?:\s+(?:1099[\s-]*(?:div|int)|amount|income))?$|^page(?:\s+(?:number|no\.?|#))?$/i;

export function isIgnoredIncomeLabel(label: string): boolean {
  return IGNORED_INCOME_LABEL_RE.test(label.replace(/\s+/g, " ").trim().replace(/\s*:$/, "").trim());
}

export interface PendingWorkbookIdentity {
  record: object;
  payer: string | undefined;
  account: string | undefined;
}

const PAYER_LABEL_RE = /^payer(?:['’]s)?(?: name)?\s*(?::\s*(.*))?$/i;
const ACCOUNT_LABEL_RE = /^(?:account|acct)\s+(?:number|no\.?|id|#)\s*(?::\s*(.*))?$/i;

export class IncomeIdentityCollector {
  private readonly payers = new Set<string>();
  private readonly accounts = new Set<string>();

  observeRow(row: readonly string[]): void {
    let first = "";
    let second = "";
    for (let i = 0; i < row.length; i++) {
      const cell = row[i];
      if (!cell) continue;
      if (!first) first = cell;
      else {
        second = cell;
        break;
      }
    }
    if (!first) return;
    const secondText = second.trim();
    const adjacentValue = isIgnoredIncomeLabel(secondText) ? "" : secondText;
    if (this.payers.size <= 1) {
      const match = PAYER_LABEL_RE.exec(first);
      const value = match && (match[1]?.trim() || adjacentValue);
      if (value) this.payers.add(value);
    }
    if (this.accounts.size <= 1) {
      const match = ACCOUNT_LABEL_RE.exec(first);
      const value = match && (match[1]?.trim() || adjacentValue);
      if (value) this.accounts.add(value);
    }
  }

  resolvePayer(): string | undefined {
    if (this.payers.size !== 1) return undefined;
    const [payer] = this.payers;
    return payer?.trim() || undefined;
  }

  resolveAccount(): string | undefined {
    if (this.accounts.size !== 1) return undefined;
    const [account] = this.accounts;
    return account?.trim() || undefined;
  }

  resolveSharedAccount(): string | undefined {
    return this.hasPayerConflict() ? undefined : this.resolveAccount();
  }

  hasPayerConflict(): boolean {
    return this.payers.size > 1;
  }

  hasAccountConflict(): boolean {
    return this.accounts.size > 1;
  }

  resolve() {
    if (this.payers.size !== 1 || this.accounts.size !== 1) return undefined;
    const [payer] = this.payers;
    const [account] = this.accounts;
    return incomeIdentity(account ?? "", payer ?? "");
  }
}

export function sheetIncomeIdentity(rows: readonly string[][]) {
  const collector = new IncomeIdentityCollector();
  for (const row of rows) collector.observeRow(row);
  return collector.resolve();
}
