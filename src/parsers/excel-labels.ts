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
  "ordinary" | "qualified" | "distribution" | "section199a" | "withheld" | "foreignTax" | "exemptInterest" | "privateActivityBond";
type IntBox = "interest" | "penalty" | "treasury" | "withheld" | "taxExempt";

export const DIV_LABELS: Array<[RegExp, DivBox | "unsupported"]> = [
  [/^1a\b|total ordinary dividends/, "ordinary"],
  [/^1b\b|qualified dividends/, "qualified"],
  [/^2a\b|total capital gain distr/, "distribution"],
  [/^5\b|section 199a dividends/, "section199a"],
  [/^4\b|federal income tax withheld/, "withheld"],
  [/^7\b|foreign tax paid/, "foreignTax"],
  [/^12\b|exempt[\s-]*interest dividends/, "exemptInterest"],
  [/^13\b|private activity bond/, "privateActivityBond"],
  [
    /^(?:2[b-f]|3|6|8|9|1[014-6])\b|nondividend|unrecap|1202|collectibles|28% rate|investment expenses|liquidation|section 897|state tax withheld/,
    "unsupported",
  ],
];
export const INT_LABELS: Array<[RegExp, IntBox | "unsupported"]> = [
  [/^1\b|^interest income\b/, "interest"],
  [/^2\b|early withdrawal penalty/, "penalty"],
  [/^3\b|savings bonds|treasury obligations/, "treasury"],
  [/^4\b|federal income tax withheld/, "withheld"],
  [/^8\b|tax[\s-]*exempt interest/, "taxExempt"],
  [
    /^(?:5|6|7|9|1[0-7])\b|investment expenses|foreign tax paid|private activity|market discount|bond premium|state tax withheld/,
    "unsupported",
  ],
];

const EXPLICIT_BOX_LABEL_RE = /^box\s*\d{1,2}[a-z]?\b/i;

export function isExplicitBoxLabel(label: string): boolean {
  return EXPLICIT_BOX_LABEL_RE.test(label.trim());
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
    if (this.payers.size <= 1) {
      const match = PAYER_LABEL_RE.exec(first);
      const value = match && (match[1]?.trim() || second);
      if (value) this.payers.add(value);
    }
    if (this.accounts.size <= 1) {
      const match = ACCOUNT_LABEL_RE.exec(first);
      const value = match && (match[1]?.trim() || second);
      if (value) this.accounts.add(value);
    }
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
