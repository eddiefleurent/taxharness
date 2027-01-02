import { incomeRow, normalizeBoxPrefix, parseIncomeStateCell, parseMoneyOrNull } from "./excel-cell.js";
import { IncomeIdentityCollector, isIgnoredIncomeLabel, type PendingWorkbookIdentity, sheetIncomeIdentity } from "./excel-identity.js";
import { extractStateSlot, type IncomeStateEntry, type IncomeWithheldEntry, isMalformedMoneyText } from "./excel-state.js";
import type { IncomeIdentities } from "./income-identity.js";
import type { RowBudget } from "./row-limit.js";
import type { ZipBudget } from "./zip.js";

export {
  type FormContext,
  formContextOf,
  sectionBox,
  unsupportedFormLabel,
} from "./excel-banners.js";
export { IncomeIdentityCollector, type PendingWorkbookIdentity, sheetIncomeIdentity };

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
  | "state"
  | "stateId"
  | "stateWithheld";
type IntBox =
  | "interest"
  | "penalty"
  | "treasury"
  | "withheld"
  | "foreignTax"
  | "taxExempt"
  | "privateActivityBond"
  | "state"
  | "stateId"
  | "stateWithheld";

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
  [/^15\b|\bstate\s+(?:id(?:entification)?|tax\s+id|no|number)\b|\bpayer['’]?s\s+state\s+(?:id|no|number)\b/, "stateId"],
  [/^14\b|^state(?:\s+code)?(?:\s*[12])?\s*:?$/, "state"],
  [/^(?:2[cef]|6|8|9|1[01])\b|1202|investment expenses|liquidation|section 897/, "unsupported"],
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
  [/^16\b|\bstate\s+(?:id(?:entification)?|tax\s+id|no|number)\b|\bpayer['’]?s\s+state\s+(?:id|no|number)\b/, "stateId"],
  [/^15\b|^state(?:\s+code)?(?:\s*[12])?\s*:?$/, "state"],
  [/^(?:5|7|1[0-4])\b|investment expenses|market discount|bond premium/, "unsupported"],
];

export function labelBox<T extends string>(label: string, table: Array<[RegExp, T | "unsupported"]>): T | "unsupported" | undefined {
  const normalized = normalizeBoxPrefix(label);
  return table.find(([re]) => re.test(normalized))?.[1];
}

export interface IncomeBlock {
  context: "div" | "int";
  title: number;
  boxes: Map<string, number>;
  stateEntries: IncomeStateEntry[];
  withheldEntries: IncomeWithheldEntry[];
  unsupported: number;
  identity: IncomeIdentityCollector;
  preBannerIdentity: IncomeIdentityCollector | undefined;
}

interface IncomeSectionAccumulator {
  block: IncomeBlock | undefined;
  blocks: IncomeBlock[];
  pendingUnsupported: number;
  pendingStateContext: "div" | "int" | undefined;
  pendingStates: IncomeStateEntry[];
  pendingWithheld: IncomeWithheldEntry[];
  pendingIdentity: IncomeIdentityCollector;
  preBannerIdentity: IncomeIdentityCollector | undefined;
  incomeRowsSeen: number;
  stateSeq: number;
  malformedWarnings: string[];
}

export function createIncomeSectionAccumulator(): IncomeSectionAccumulator {
  return {
    block: undefined,
    blocks: [],
    pendingUnsupported: 0,
    pendingStateContext: undefined,
    pendingStates: [],
    pendingWithheld: [],
    pendingIdentity: new IncomeIdentityCollector(),
    preBannerIdentity: undefined,
    incomeRowsSeen: 0,
    stateSeq: 0,
    malformedWarnings: [],
  };
}

export function resetIncomeSectionSheet(acc: IncomeSectionAccumulator): void {
  acc.block = undefined;
  acc.blocks = [];
  acc.pendingUnsupported = 0;
  acc.pendingStateContext = undefined;
  acc.pendingStates = [];
  acc.pendingWithheld = [];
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
  acc.pendingStateContext = undefined;
  acc.pendingStates = [];
  acc.pendingWithheld = [];
  if (hadBlock || resetPending || preservePreBanner) acc.pendingIdentity = new IncomeIdentityCollector();
}

function stagePendingContext(acc: IncomeSectionAccumulator, context: "div" | "int"): void {
  if (acc.pendingStateContext !== undefined && acc.pendingStateContext !== context) {
    acc.pendingStates = [];
    acc.pendingWithheld = [];
  }
  acc.pendingStateContext = context;
}

function ensureIncomeBlock(acc: IncomeSectionAccumulator, context: "div" | "int", rowIndex: number): IncomeBlock {
  if (!acc.block || acc.block.context !== context) {
    const drainPending = acc.pendingStateContext === context;
    acc.block = {
      context,
      title: rowIndex,
      boxes: new Map(),
      stateEntries: drainPending ? acc.pendingStates : [],
      withheldEntries: drainPending ? acc.pendingWithheld : [],
      unsupported: acc.pendingUnsupported,
      identity: acc.pendingIdentity,
      preBannerIdentity: acc.preBannerIdentity,
    };
    acc.pendingUnsupported = 0;
    acc.pendingStateContext = undefined;
    acc.pendingStates = [];
    acc.pendingWithheld = [];
    acc.pendingIdentity = new IncomeIdentityCollector();
    acc.preBannerIdentity = undefined;
    acc.blocks.push(acc.block);
  }
  return acc.block;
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
  if (target === "stateId") return;
  if (target === "state") {
    const parsed = parseIncomeStateCell(income.label, income.amount);
    if (parsed.kind === "empty") return;
    if (parsed.kind === "invalid") {
      if (acc.block?.context === context) acc.block.unsupported++;
      else acc.pendingUnsupported++;
      warnings.push(`${label} row ${rowIndex + 1}: invalid 1099-${context.toUpperCase()} state code requires review`);
      return;
    }
    const entry: IncomeStateEntry = { code: parsed.code, slot: extractStateSlot(income.label), seq: acc.stateSeq++, rowIndex };
    if (acc.block?.context === context) {
      acc.block.stateEntries.push(entry);
    } else {
      stagePendingContext(acc, context);
      acc.pendingStates.push(entry);
    }
    return;
  }
  const cents = parseMoneyOrNull(income.amount);
  if (cents === undefined) {
    if (isMalformedMoneyText(income.amount)) {
      if (acc.block?.context === context) acc.block.unsupported++;
      else acc.pendingUnsupported++;
      const msg = `${label} row ${rowIndex + 1}: invalid 1099-${context.toUpperCase()} amount requires review`;
      warnings.push(msg);
      acc.malformedWarnings.push(msg);
    }
    return;
  }
  if (target === "stateWithheld") {
    const entry: IncomeWithheldEntry = { cents, slot: extractStateSlot(income.label), seq: acc.stateSeq++, rowIndex };
    if (cents === null) {
      if (acc.block?.context === context) acc.block.withheldEntries.push(entry);
      else {
        stagePendingContext(acc, context);
        acc.pendingWithheld.push(entry);
      }
      return;
    }
    acc.incomeRowsSeen++;
    const block = ensureIncomeBlock(acc, context, rowIndex);
    block.withheldEntries.push(entry);
    return;
  }
  if (cents === null) return;
  acc.incomeRowsSeen++;
  const block = ensureIncomeBlock(acc, context, rowIndex);
  if (target === "unsupported") {
    if (cents !== 0) {
      block.unsupported++;
      warnings.push(`${label} row ${rowIndex + 1}: unsupported 1099-${context.toUpperCase()} box requires review`);
    }
    return;
  }
  if (block.boxes.has(target)) {
    throw new Error(`${label} row ${rowIndex + 1}: duplicate 1099-${context.toUpperCase()} box`);
  }
  block.boxes.set(target, cents);
}

export interface ExcelImportOptions {
  incomeIdentities?: IncomeIdentities;
  broker?: string;
  filename?: string;
  rowBudget?: RowBudget;
  zipBudget?: ZipBudget;
}
