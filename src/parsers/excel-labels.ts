import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
import { parseMoneyOrNull } from "./excel-cell.js";
import { type IncomeIdentities, incomeIdentity } from "./income-identity.js";
import type { RowBudget } from "./row-limit.js";
import type { ZipBudget } from "./zip.js";

export type FormContext = "b" | "da" | "div" | "int" | "other";

const UNSUPPORTED_1099_RE = /1099[\s-]*(MISC|OID|R|K|NEC|Q|SA|G)\b/;

export function formContextOf(text: string): FormContext | undefined {
  const t = text.toUpperCase().replace(/\s+/g, " ");
  if (/1099[\s-]*DIV\b|\bDIVIDENDS AND DISTRIBUTIONS\b/.test(t)) return "div";
  if (/1099[\s-]*INT\b/.test(t)) return "int";
  if (/1099[\s-]*DA\b|\bDIGITAL ASSET PROCEEDS\b/.test(t)) return "da";
  if (/1099[\s-]*B\b|\bPROCEEDS FROM BROKER\b|\bFORM 8949\b|\bREALIZED GAIN/.test(t)) return "b";
  if (UNSUPPORTED_1099_RE.test(t)) return "other";
  return undefined;
}

export function unsupportedFormLabel(text: string): string | undefined {
  if (formContextOf(text) !== "other") return undefined;
  const match = UNSUPPORTED_1099_RE.exec(text.toUpperCase().replace(/\s+/g, " "));
  return match?.[1] ? `1099-${match[1]}` : undefined;
}

export function sectionBox(text: string, digitalContext = false): string | undefined {
  const explicit = /\bbox\s+([A-L])\b/i.exec(text)?.[1];
  if (explicit) return explicit.toUpperCase();
  const term = /\bshort[\s-]*term\b/i.test(text) ? "short" : /\blong[\s-]*term\b/i.test(text) ? "long" : undefined;
  if (!term) return undefined;
  const digital = digitalContext || /\b1099[\s-]*da\b|\bdigital\s+assets?\b|\bcrypto(?:currency)?\b/i.test(text);
  const notReported =
    /\bnot\s+reported\s+(?:to\s+(?:the\s+)?irs|on\s+form\s+1099-?(?:b|da))\b|\b1099-?(?:b|da)\s+not\s+(?:received|issued)\b/i.test(text);
  const noncovered = /\bnon[\s-]*covered\b|\buncovered\b|\bbasis\s+(?:is\s+)?not\s+reported\b/i.test(text);
  const covered = !noncovered && /\bcovered\b|\bbasis\s+(?:is\s+)?reported\b/i.test(text);
  if (notReported && !/basis\s+(?:is\s+)?not\s+reported/i.test(text)) {
    return digital ? (term === "short" ? "I" : "L") : term === "short" ? "C" : "F";
  }
  if (noncovered) return digital ? (term === "short" ? "H" : "K") : term === "short" ? "B" : "E";
  if (covered) return digital ? (term === "short" ? "G" : "J") : term === "short" ? "A" : "D";
  return undefined;
}

interface RowBanner {
  context?: FormContext;
  otherForm?: string;
  box?: string;
}

const YEAR_CELL_RE = /^(?:19|20)\d{2}$/;

export function detectBannerRow(cells: readonly string[], digitalContext: boolean, singleTextRow: boolean): RowBanner | undefined {
  if (cells.length === 0) return undefined;
  const text = cells.join(" ");
  const titleContext = formContextOf(text);
  const digital = titleContext === undefined ? digitalContext : titleContext === "da";
  const titleBox = sectionBox(text, digital);
  if (!singleTextRow) {
    if (titleContext === undefined && titleBox === undefined) return undefined;
    const hasDataCell = cells.some((cell) => {
      if (parseMoneyOrNull(cell) === undefined) return false;
      if (titleContext !== undefined && YEAR_CELL_RE.test(cell.trim())) return false;
      return true;
    });
    if (hasDataCell) return undefined;
  }
  const otherForm = titleContext === "other" ? unsupportedFormLabel(text) : undefined;
  return {
    ...(titleContext !== undefined ? { context: titleContext } : {}),
    ...(otherForm !== undefined ? { otherForm } : {}),
    ...(titleBox !== undefined ? { box: titleBox } : {}),
  };
}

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

export function isIgnoredIncomeLabel(label: string): boolean {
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
}

export function buildIncomeRecord(b: IncomeBlock, id: string, payer: string, label: string): Form1099Div | Form1099Int {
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
