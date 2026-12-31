import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
import { incomeRow, parseMoneyOrNull } from "./excel-cell.js";
import { type IncomeIdentities, incomeIdentity, normalizePayer } from "./income-identity.js";
import type { RowBudget } from "./row-limit.js";
import type { ZipBudget } from "./zip.js";

export {
  type FormContext,
  formContextOf,
  sectionBox,
  unsupportedFormLabel,
} from "./excel-banners.js";

type DivBox =
  | "ordinary"
  | "qualified"
  | "distribution"
  | "unrecap1250"
  | "collectibles"
  | "nondividend"
  | "section199a"
  | "withheld"
  | "foreignTax"
  | "exemptInterest"
  | "privateActivityBond"
  | "stateWithheld";
type IntBox = "interest" | "penalty" | "treasury" | "withheld" | "foreignTax" | "taxExempt" | "privateActivityBond" | "stateWithheld";

export const DIV_LABELS: Array<[RegExp, DivBox | "unsupported"]> = [
  [/^1a\b|(?:total\s+)?ordinary dividends/, "ordinary"],
  [/^1b\b|qualified dividends/, "qualified"],
  [/^2a\b|(?:total\s+)?capital gain distr/, "distribution"],
  [/^2b\b|unrecap/, "unrecap1250"],
  [/^2d\b|collectibles|28% rate/, "collectibles"],
  [/^3\b|nondividend/, "nondividend"],
  [/^5\b|sec(?:tion)?\.?\s*199a\b/, "section199a"],
  [/^4\b|federal(?:\s+income)?\s+tax\s+withheld/, "withheld"],
  [/^7\b|foreign tax paid/, "foreignTax"],
  [/^12\b|exempt[\s-]*interest dividends/, "exemptInterest"],
  [/^13\b|private activity/, "privateActivityBond"],
  [/^16\b|state(?:\s+income)?\s+tax\s+withheld/, "stateWithheld"],
  [/^(?:2[cef]|6|8|9|1[0145])\b|1202|investment expenses|liquidation|section 897/, "unsupported"],
];
export const INT_LABELS: Array<[RegExp, IntBox | "unsupported"]> = [
  [/^1\b|^interest income\b|^taxable interest\b/, "interest"],
  [/^2\b|early withdrawal penalty/, "penalty"],
  [/^3\b|savings bonds|treasury\s+(?:obligations|interest)/, "treasury"],
  [/^4\b|federal(?:\s+income)?\s+tax\s+withheld/, "withheld"],
  [/^6\b|foreign tax paid/, "foreignTax"],
  [/^8\b|tax[\s-]*exempt interest/, "taxExempt"],
  [/^9\b|private activity/, "privateActivityBond"],
  [/^17\b|state(?:\s+income)?\s+tax\s+withheld/, "stateWithheld"],
  [/^(?:5|7|1[0-6])\b|investment expenses|market discount|bond premium/, "unsupported"],
];

const IGNORED_INCOME_LABEL_RE =
  /^(?:(?:tax|calendar|statement)\s+)?year$|^tin(?:\s+(?:number|no\.?|#))?$|^payer(?:['’]s)?(?:\s+(?:name|tin|id|federal\s+id(?:entification)?(?:\s+number)?|phone|telephone))?$|^recipient(?:['’]s)?(?:\s+(?:name|tin|id|account(?:\s+(?:number|no\.?|id|#))?))?$|^(?:account|acct)(?:\s+(?:number|no\.?|id|#))?$|^(?:grand\s+|sub[\s-]*)?totals?(?:\s+(?:1099[\s-]*(?:div|int)|amount|income))?$|^page(?:\s+(?:number|no\.?|#))?$/i;

function isIgnoredIncomeLabel(label: string): boolean {
  return IGNORED_INCOME_LABEL_RE.test(label.replace(/\s+/g, " ").trim().replace(/\s*:$/, "").trim());
}

export function labelBox<T extends string>(label: string, table: Array<[RegExp, T | "unsupported"]>): T | "unsupported" | undefined {
  const normalized = label
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^box\s*/, "")
    .replace(/^(\w{1,3})[.:)-]\s*/, "$1 ");
  return table.find(([re]) => re.test(normalized))?.[1];
}

export interface IncomeBlock {
  context: "div" | "int";
  title: number;
  boxes: Map<string, number>;
  unsupported: number;
  identity: IncomeIdentityCollector;
  preBannerIdentity: IncomeIdentityCollector | undefined;
}

interface IncomeSectionAccumulator {
  block: IncomeBlock | undefined;
  blocks: IncomeBlock[];
  pendingUnsupported: number;
  pendingIdentity: IncomeIdentityCollector;
  preBannerIdentity: IncomeIdentityCollector | undefined;
  incomeRowsSeen: number;
}

export interface PendingWorkbookIdentity {
  record: object;
  payer: string | undefined;
  account: string | undefined;
}

export function createIncomeSectionAccumulator(): IncomeSectionAccumulator {
  return {
    block: undefined,
    blocks: [],
    pendingUnsupported: 0,
    pendingIdentity: new IncomeIdentityCollector(),
    preBannerIdentity: undefined,
    incomeRowsSeen: 0,
  };
}

export function resetIncomeSectionSheet(acc: IncomeSectionAccumulator): void {
  acc.block = undefined;
  acc.blocks = [];
  acc.pendingUnsupported = 0;
  acc.pendingIdentity = new IncomeIdentityCollector();
  acc.preBannerIdentity = undefined;
}

export function observeIncomeBlockIdentity(acc: IncomeSectionAccumulator, row: readonly string[]): void {
  (acc.block?.identity ?? acc.pendingIdentity).observeRow(row);
}

export function resetPendingIncomeIdentity(acc: IncomeSectionAccumulator): void {
  acc.pendingIdentity = new IncomeIdentityCollector();
  acc.preBannerIdentity = undefined;
}

export function closeIncomeBlock(acc: IncomeSectionAccumulator, resetPending: boolean, preservePreBanner = false): void {
  if (preservePreBanner && acc.block === undefined) acc.preBannerIdentity = acc.pendingIdentity;
  else if (!preservePreBanner) acc.preBannerIdentity = undefined;
  const hadBlock = acc.block !== undefined;
  acc.block = undefined;
  acc.pendingUnsupported = 0;
  if (hadBlock || resetPending || preservePreBanner) acc.pendingIdentity = new IncomeIdentityCollector();
}

export function processIncomeBoxRow(
  acc: IncomeSectionAccumulator,
  context: "div" | "int",
  rowIndex: number,
  row: string[],
  hasError: boolean,
  label: string,
  warnings: string[],
): void {
  if (hasError) {
    warnings.push(
      `${label} row ${rowIndex + 1}: spreadsheet formula error cell in 1099-${context.toUpperCase()} row; verify amounts manually`,
    );
  }
  const income = incomeRow(row);
  if (!income) return;
  const target = labelBox(income.label, context === "div" ? DIV_LABELS : INT_LABELS);
  if (!target) {
    if (!isIgnoredIncomeLabel(income.label)) {
      const cents = parseMoneyOrNull(income.amount);
      if (typeof cents === "number" && cents !== 0) {
        if (acc.block?.context === context) acc.block.unsupported++;
        else acc.pendingUnsupported++;
        warnings.push(`${label} row ${rowIndex + 1}: unrecognized 1099-${context.toUpperCase()} box requires review`);
      }
    }
    return;
  }
  acc.incomeRowsSeen++;
  if (!acc.block || acc.block.context !== context) {
    acc.block = {
      context,
      title: rowIndex,
      boxes: new Map(),
      unsupported: acc.pendingUnsupported,
      identity: acc.pendingIdentity,
      preBannerIdentity: acc.preBannerIdentity,
    };
    acc.pendingUnsupported = 0;
    acc.pendingIdentity = new IncomeIdentityCollector();
    acc.preBannerIdentity = undefined;
    acc.blocks.push(acc.block);
  }
  const cents = parseMoneyOrNull(income.amount);
  if (cents === undefined) throw new Error(`${label} row ${rowIndex + 1}: invalid dollar amount`);
  if (cents === null) return;
  if (target === "unsupported") {
    if (cents !== 0) {
      acc.block.unsupported++;
      warnings.push(`${label} row ${rowIndex + 1}: unsupported 1099-${context.toUpperCase()} box requires review`);
    }
    return;
  }
  if (acc.block.boxes.has(target)) {
    if (target === "stateWithheld") {
      if (cents !== 0) {
        acc.block.unsupported++;
        warnings.push(`${label} row ${rowIndex + 1}: unsupported 1099-${context.toUpperCase()} box requires review`);
      }
      return;
    }
    throw new Error(`${label} row ${rowIndex + 1}: duplicate 1099-${context.toUpperCase()} box`);
  }
  acc.block.boxes.set(target, cents);
}

function buildIncomeRecord(b: IncomeBlock, id: string, payer: string, label: string): Form1099Div | Form1099Int {
  const value = (key: string, magnitude = false) => {
    const v = b.boxes.get(key);
    if (v === undefined) return undefined;
    if (!magnitude && v < 0) throw new Error(`${label}: negative 1099-${b.context.toUpperCase()} box`);
    return Math.abs(v);
  };
  if (b.context === "div") {
    return Form1099DivSchema.parse({
      id,
      payer,
      box1aOrdinaryDividendsCents: value("ordinary") ?? 0,
      box1bQualifiedDividendsCents: value("qualified"),
      box2aCapitalGainDistCents: value("distribution"),
      box2bUnrecap1250GainCents: value("unrecap1250"),
      box2dCollectiblesGainCents: value("collectibles"),
      box3NondividendDistributionsCents: value("nondividend"),
      box4FedWithheldCents: value("withheld", true),
      section199aDividendsCents: value("section199a"),
      box7ForeignTaxPaidCents: value("foreignTax", true),
      exemptInterestDividendsCents: value("exemptInterest"),
      box13SpecifiedPrivateActivityBondInterestCents: value("privateActivityBond"),
      box16StateWithholdingCents: value("stateWithheld", true),
    });
  }
  const treasury = value("treasury");
  return Form1099IntSchema.parse({
    id,
    payer,
    box1InterestCents: value("interest") ?? 0,
    box2EarlyWithdrawalPenaltyCents: value("penalty", true),
    box3UsTreasuryInterestCents: treasury ?? 0,
    box4FedWithheldCents: value("withheld", true),
    box6ForeignTaxPaidCents: value("foreignTax", true),
    box8TaxExemptInterestCents: value("taxExempt"),
    box9PrivateActivityBondInterestCents: value("privateActivityBond"),
    box17StateWithholdingCents: value("stateWithheld", true),
  });
}

export interface ExcelImportOptions {
  incomeIdentities?: IncomeIdentities;
  broker?: string;
  filename?: string;
  rowBudget?: RowBudget;
  zipBudget?: ZipBudget;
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

export function finalizeSheetIncomeBlocks(
  blocks: readonly IncomeBlock[],
  sheetIndex: number,
  label: string,
  explicitBroker: string | undefined,
  defaultBroker: string,
  sheetIdentityCollector: IncomeIdentityCollector,
  incomeIdentities: IncomeIdentities | undefined,
  form1099Divs: Form1099Div[],
  form1099Ints: Form1099Int[],
  pendingWorkbookPayerRecords: Array<Form1099Div | Form1099Int>,
  pendingWorkbookIdentityRecords: PendingWorkbookIdentity[],
): void {
  const sheetPayer = sheetIdentityCollector.resolvePayer();
  const sheetAccount = sheetIdentityCollector.resolveSharedAccount();
  for (const b of blocks) {
    const id = `xls-${b.context}-${sheetIndex + 1}-${b.title + 1}`;
    const payerConflict = b.identity.hasPayerConflict();
    const accountConflict = b.identity.hasAccountConflict();
    const fallback = b.preBannerIdentity;
    const blockPayer = payerConflict ? undefined : b.identity.resolvePayer();
    const blockAccount = accountConflict ? undefined : b.identity.resolveAccount();
    const fallbackPayer = fallback?.resolvePayer();
    const payerCompatible = (candidate: string | undefined) =>
      blockPayer === undefined || candidate === undefined || normalizePayer(blockPayer) === normalizePayer(candidate);
    const resolvedPayer = payerConflict ? undefined : (blockPayer ?? fallbackPayer ?? sheetPayer);
    const resolvedAccount = accountConflict
      ? undefined
      : (blockAccount ??
        (payerCompatible(fallbackPayer) ? fallback?.resolveAccount() : undefined) ??
        (payerCompatible(sheetPayer) ? sheetAccount : undefined));
    const formPayer = explicitBroker ?? resolvedPayer ?? defaultBroker;
    const record = buildIncomeRecord(b, id, formPayer, label);
    if (b.context === "div" && "box1aOrdinaryDividendsCents" in record) {
      form1099Divs.push(record);
    } else if (b.context === "int" && "box1InterestCents" in record) {
      form1099Ints.push(record);
    }
    if (!explicitBroker && !payerConflict && !resolvedPayer) {
      pendingWorkbookPayerRecords.push(record);
    }
    if (b.unsupported === 0 && incomeIdentities && !payerConflict && !accountConflict) {
      if (resolvedPayer && resolvedAccount) {
        const identity = incomeIdentity(resolvedAccount, resolvedPayer);
        if (identity) incomeIdentities.set(record, identity);
      } else {
        pendingWorkbookIdentityRecords.push({ record, payer: resolvedPayer, account: resolvedAccount });
      }
    }
  }
}

export function finalizeWorkbookIncomeIdentities(
  explicitBroker: string | undefined,
  workbookIdentityCollector: IncomeIdentityCollector,
  incomeIdentities: IncomeIdentities | undefined,
  pendingWorkbookPayerRecords: readonly (Form1099Div | Form1099Int)[],
  pendingWorkbookIdentityRecords: readonly PendingWorkbookIdentity[],
): void {
  const workbookPayer = workbookIdentityCollector.resolvePayer();
  if (!explicitBroker && workbookPayer) {
    for (const record of pendingWorkbookPayerRecords) record.payer = workbookPayer;
  }
  if (incomeIdentities && pendingWorkbookIdentityRecords.length > 0) {
    const workbookAccount = workbookIdentityCollector.resolveSharedAccount();
    for (const pending of pendingWorkbookIdentityRecords) {
      const payer = pending.payer ?? workbookPayer;
      const account = pending.account ?? workbookAccount;
      if (!payer || !account) continue;
      const identity = incomeIdentity(account, payer);
      if (identity) incomeIdentities.set(pending.record, identity);
    }
  }
}

export function sheetIncomeIdentity(rows: readonly string[][]) {
  const collector = new IncomeIdentityCollector();
  for (const row of rows) collector.observeRow(row);
  return collector.resolve();
}
