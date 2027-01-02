import type { Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import type { CapitalRowsOptions } from "./broker-csv-checks.js";
import {
  CONSOLIDATED_DIV_TAG,
  CONSOLIDATED_INT_TAG,
  type ConsolidatedDivColumns,
  type ConsolidatedIdentityColumns,
  type ConsolidatedIntColumns,
  resolveConsolidatedDivColumns,
  resolveConsolidatedIntColumns,
  resolvePayerAt,
  sameNormalizedHeaders,
} from "./broker-csv-consolidated-cells.js";
import { createConsolidatedWarningTracker } from "./broker-csv-consolidated-warnings.js";
import { parseTabularDivRow, parseTabularIntRow } from "./broker-csv-income-rows.js";
import { isSummaryLabel, normalizeHeader } from "./broker-dialects.js";
import { isBannerFootnoteRow } from "./excel-banners.js";
import { parseMoneyOrNull } from "./excel-cell.js";
import { buildIncomeRecord } from "./excel-income-finalize.js";
import {
  closeIncomeBlock,
  createIncomeSectionAccumulator,
  observeIncomeBlockIdentity,
  processIncomeBoxRow,
  resetIncomeSectionSheet,
} from "./excel-labels.js";
import { incomeIdentity } from "./income-identity.js";

type IncomeKind = "div" | "int";

interface ActiveIncomeSection {
  kind: IncomeKind;
  bannerLabel: string;
  mode: "pending" | "table" | "box";
  tagged: boolean;
  rawHeaders: string[];
  headers: string[];
  divCols: ConsolidatedDivColumns | undefined;
  intCols: ConsolidatedIntColumns | undefined;
  recognizedRows: number;
}

interface CsvIncomeSectionResult {
  form1099Ints: Form1099Int[];
  form1099Divs: Form1099Div[];
  warnings: string[];
}

function hasMappedDivCols(cols: ConsolidatedDivColumns): boolean {
  return (
    cols.box1a >= 0 ||
    cols.box1b >= 0 ||
    cols.box2a >= 0 ||
    cols.box2b >= 0 ||
    cols.box2d >= 0 ||
    cols.box3 >= 0 ||
    cols.box4 >= 0 ||
    cols.sec199a >= 0 ||
    cols.box7 >= 0 ||
    cols.exempt >= 0 ||
    cols.box13 >= 0 ||
    cols.box16 >= 0
  );
}

function hasMappedIntCols(cols: ConsolidatedIntColumns): boolean {
  return (
    cols.box1 >= 0 ||
    cols.box2 >= 0 ||
    cols.box3 >= 0 ||
    cols.box4 >= 0 ||
    cols.box6 >= 0 ||
    cols.box8 >= 0 ||
    cols.box9 >= 0 ||
    cols.box17 >= 0
  );
}

function hasUnambiguousDivCols(cols: ConsolidatedDivColumns): boolean {
  return cols.box1a >= 0 || cols.box1b >= 0 || cols.box2a >= 0 || cols.sec199a >= 0 || cols.exempt >= 0 || cols.box13 >= 0;
}

function hasUnambiguousIntCols(cols: ConsolidatedIntColumns, headers: readonly string[]): boolean {
  const hasSpecificBox3 = cols.box3 >= 0 && headers[cols.box3] !== "box3";
  return cols.box1 >= 0 || cols.box2 >= 0 || hasSpecificBox3 || cols.box8 >= 0 || cols.box9 >= 0;
}

function isHeaderCandidate(row: readonly string[]): boolean {
  return row.every((cell) => parseMoneyOrNull(cell) === undefined);
}

function isSummaryIncomeRow(row: readonly string[], cols: ConsolidatedIdentityColumns, startCol: number): boolean {
  const payer = resolvePayerAt(row, cols, "");
  if (payer) return isSummaryLabel(payer);
  return row.slice(startCol).some((cell) => cell !== "" && parseMoneyOrNull(cell) === undefined && isSummaryLabel(cell));
}

function hasMappedNonEmptyCell(row: readonly string[], cols: ConsolidatedIdentityColumns, startCol: number): boolean {
  for (const idx of cols.mappedIndices) {
    if (idx < startCol) continue;
    if ((row[idx] ?? "").trim() !== "") return true;
  }
  return false;
}

export function createCsvIncomeSectionProcessor(broker: string, options: CapitalRowsOptions) {
  const rowLabel = options.rowLabel ?? ((index: number) => `CSV record ${index + 1}`);
  const incomeIdentities = options.incomeIdentities;
  const form1099Ints: Form1099Int[] = [];
  const form1099Divs: Form1099Div[] = [];
  const warnings: string[] = [];
  const warningTracker = createConsolidatedWarningTracker();
  const warnedUnsupported = new Set<string>();
  const boxAcc = createIncomeSectionAccumulator();
  let active: ActiveIncomeSection | undefined;
  let totalRecognizedRows = 0;

  const tryOpenBannerlessTableHeader = (row: string[], rowIndex: number): boolean => {
    if (!isHeaderCandidate(row)) return false;
    const normalized = row.map(normalizeHeader);
    const divCols = resolveConsolidatedDivColumns(normalized, false);
    const intCols = resolveConsolidatedIntColumns(normalized, false);
    const isDiv = hasUnambiguousDivCols(divCols);
    const isInt = hasUnambiguousIntCols(intCols, normalized);
    if (isDiv === isInt) return false;
    active = {
      kind: isDiv ? "div" : "int",
      bannerLabel: rowLabel(rowIndex),
      mode: "table",
      tagged: false,
      rawHeaders: row,
      headers: normalized,
      divCols: isDiv ? divCols : undefined,
      intCols: isInt ? intCols : undefined,
      recognizedRows: 0,
    };
    warningTracker.resetSection();
    return true;
  };

  const tryOpenTableHeader = (section: ActiveIncomeSection, row: string[], tagged: boolean): boolean => {
    if (!isHeaderCandidate(row)) return false;
    const normalized = row.map(normalizeHeader);
    if (section.kind === "div") {
      const cols = resolveConsolidatedDivColumns(normalized, tagged);
      if (!hasMappedDivCols(cols)) return false;
      section.mode = "table";
      section.tagged = tagged;
      section.rawHeaders = row;
      section.headers = normalized;
      section.divCols = cols;
      section.intCols = undefined;
      warningTracker.resetSection();
      return true;
    }
    const cols = resolveConsolidatedIntColumns(normalized, tagged);
    if (!hasMappedIntCols(cols)) return false;
    section.mode = "table";
    section.tagged = tagged;
    section.rawHeaders = row;
    section.headers = normalized;
    section.intCols = cols;
    section.divCols = undefined;
    warningTracker.resetSection();
    return true;
  };

  const closeSection = (): void => {
    if (!active) return;
    const section = active;
    active = undefined;
    totalRecognizedRows += section.recognizedRows;
    const formLabel = section.kind === "div" ? "1099-DIV" : "1099-INT";
    if (section.mode === "box") {
      closeIncomeBlock(boxAcc, true);
      for (const block of boxAcc.blocks) {
        const payerConflict = block.identity.hasPayerConflict();
        const accountConflict = block.identity.hasAccountConflict();
        const resolvedPayer = payerConflict ? undefined : block.identity.resolvePayer();
        const resolvedAccount = accountConflict ? undefined : block.identity.resolveAccount();
        const id = `csv-${block.context}-${block.title + 1}`;
        const record = buildIncomeRecord(block, id, resolvedPayer ?? broker, section.bannerLabel, warnings);
        if (block.context === "div" && "box1aOrdinaryDividendsCents" in record) form1099Divs.push(record);
        else if (block.context === "int" && "box1InterestCents" in record) form1099Ints.push(record);
        if (block.unsupported === 0 && incomeIdentities && !payerConflict && !accountConflict && resolvedPayer && resolvedAccount) {
          const identity = incomeIdentity(resolvedAccount, resolvedPayer);
          if (identity) incomeIdentities.set(record, identity);
        }
      }
      const produced = boxAcc.blocks.length > 0;
      resetIncomeSectionSheet(boxAcc);
      if (produced) return;
    }
    if (section.recognizedRows === 0) {
      resetIncomeSectionSheet(boxAcc);
      if (!warnedUnsupported.has(formLabel)) {
        warnedUnsupported.add(formLabel);
        warnings.push(`${section.bannerLabel}: unsupported untagged ${formLabel} section ignored; enter manually if applicable`);
      }
    }
  };

  const openSection = (kind: IncomeKind, bannerRow: string[], bannerLabel: string): void => {
    const tag = normalizeHeader(bannerRow[0] ?? "");
    const expectedTag = kind === "div" ? CONSOLIDATED_DIV_TAG : CONSOLIDATED_INT_TAG;
    const nonEmptyCount = bannerRow.filter((cell) => cell !== "").length;
    const isTaggedRow = tag === expectedTag && nonEmptyCount >= 2;
    if (active && active.kind === kind && active.mode === "pending" && !isTaggedRow) {
      return;
    }
    closeSection();
    resetIncomeSectionSheet(boxAcc);
    active = {
      kind,
      bannerLabel,
      mode: "pending",
      tagged: false,
      rawHeaders: [],
      headers: [],
      divCols: undefined,
      intCols: undefined,
      recognizedRows: 0,
    };
    if (isTaggedRow) tryOpenTableHeader(active, bannerRow, true);
  };

  const parseTableRow = (section: ActiveIncomeSection, row: string[], rowIndex: number): void => {
    const label = rowLabel(rowIndex);
    const normalized = row.map(normalizeHeader);
    if (sameNormalizedHeaders(normalized, section.headers)) return;
    const filled = row.filter((cell) => cell !== "");
    if (filled.length === 0 || isBannerFootnoteRow(filled)) return;
    const startCol = section.tagged ? 1 : 0;
    const expectedTag = section.kind === "div" ? CONSOLIDATED_DIV_TAG : CONSOLIDATED_INT_TAG;
    const formTag = section.kind === "div" ? "DIV" : "INT";
    if (section.tagged && normalized[0] !== expectedTag) {
      warningTracker.push(`${label}: skipped unrecognized row in 1099-${formTag} section`);
      return;
    }
    if (section.kind === "div" && section.divCols) {
      const cols = section.divCols;
      if (isSummaryIncomeRow(row, cols, startCol)) {
        warningTracker.push(`${label}: skipped a total row in 1099-DIV section`);
        return;
      }
      const hasMapped = parseTabularDivRow(
        row,
        rowIndex,
        cols,
        broker,
        label,
        section.headers,
        section.rawHeaders,
        form1099Divs,
        warningTracker,
        incomeIdentities,
        startCol,
      );
      if (hasMapped || hasMappedNonEmptyCell(row, cols, startCol)) section.recognizedRows++;
      return;
    }
    if (section.kind === "int" && section.intCols) {
      const cols = section.intCols;
      if (isSummaryIncomeRow(row, cols, startCol)) {
        warningTracker.push(`${label}: skipped a total row in 1099-INT section`);
        return;
      }
      const hasMapped = parseTabularIntRow(
        row,
        rowIndex,
        cols,
        broker,
        label,
        section.headers,
        section.rawHeaders,
        form1099Ints,
        warningTracker,
        incomeIdentities,
        startCol,
      );
      if (hasMapped || hasMappedNonEmptyCell(row, cols, startCol)) section.recognizedRows++;
    }
  };

  const onRow = (row: string[], rowIndex: number): void => {
    if (!active) {
      tryOpenBannerlessTableHeader(row, rowIndex);
      return;
    }
    if (active.mode === "table") {
      parseTableRow(active, row, rowIndex);
      return;
    }
    if (active.mode === "pending" && tryOpenTableHeader(active, row, false)) {
      return;
    }
    observeIncomeBlockIdentity(boxAcc, row);
    const beforeSeen = boxAcc.incomeRowsSeen;
    const beforeBlocks = boxAcc.blocks.length;
    processIncomeBoxRow(boxAcc, active.kind, rowIndex, row, false, "CSV", warnings);
    if (boxAcc.incomeRowsSeen > beforeSeen || boxAcc.blocks.length > beforeBlocks) {
      active.mode = "box";
      active.recognizedRows++;
    }
  };

  const finalize = (): CsvIncomeSectionResult => {
    closeSection();
    return { form1099Ints, form1099Divs, warnings: warningTracker.finalize(warnings) };
  };

  return { openSection, closeSection, onRow, finalize, hasRecognizedIncome: () => totalRecognizedRows > 0 };
}
