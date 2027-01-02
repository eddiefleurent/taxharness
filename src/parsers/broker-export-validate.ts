import { sumSafeCents } from "../tax/core/money.js";
import type { CapitalLot } from "../tax/core/schemas.js";
import { isCapitalOr1099DaHeaderRow, parseCapitalRows, readCsv } from "./broker-csv.js";
import { type BrokerDialect, columnsFor, DTI_HEADERS, detectBrokerDialect, normalizeHeader } from "./broker-dialects.js";
import { createRowBudget, enforceRowsBounds, type ParserBounds, type RowBudget, resolveParserBounds } from "./row-limit.js";
import { parseTxf } from "./txf.js";

export interface BrokerValidateOptions {
  bounds?: Partial<ParserBounds>;
  rowBudget?: RowBudget;
}

export const VALIDATED_BROKERS = ["fidelity", "robinhood", "schwab", "etrade", "wealthfront", "vanguard"] as const;
export type ValidatedBroker = (typeof VALIDATED_BROKERS)[number];
export type BrokerExportFormat = "csv" | "xlsx" | "txf";
type BrokerExportIssueCode = "parse_failed" | "no_capital_rows" | "missing_column" | "dialect_mismatch";

export interface BrokerExportIssue {
  code: BrokerExportIssueCode;
  detail: string;
}

export interface BrokerExportValidation {
  broker: ValidatedBroker;
  format: BrokerExportFormat;
  detectedDialect?: BrokerDialect;
  ok: boolean;
  lotCount: number;
  proceedsCents: number;
  costBasisCents: number;
  washSaleCents: number;
  missingColumns: string[];
  issues: BrokerExportIssue[];
  warnings: string[];
  lots: CapitalLot[];
}

export const BROKER_DISPLAY_NAMES: Record<ValidatedBroker, string> = {
  fidelity: "Fidelity",
  robinhood: "Robinhood",
  schwab: "Charles Schwab",
  etrade: "E*Trade",
  wealthfront: "Wealthfront",
  vanguard: "Vanguard",
};

const ACCEPTED_DIALECTS: Record<ValidatedBroker, readonly BrokerDialect[]> = {
  fidelity: ["fidelity", "generic"],
  robinhood: ["robinhood", "robinhood_crypto", "generic"],
  schwab: ["schwab", "generic"],
  etrade: ["etrade", "generic"],
  wealthfront: ["generic"],
  vanguard: ["vanguard", "generic"],
};

export function brokerFromName(name: string): ValidatedBroker | undefined {
  const text = name.toLowerCase();
  if (/fidelity/.test(text)) return "fidelity";
  if (/robinhood/.test(text)) return "robinhood";
  if (/schwab/.test(text)) return "schwab";
  if (/(^|[^a-z])e\s*\*?\s*trade(?![a-z])/.test(text)) return "etrade";
  if (/wealthfront/.test(text)) return "wealthfront";
  if (/vanguard/.test(text)) return "vanguard";
  return undefined;
}

function result(
  broker: ValidatedBroker,
  format: BrokerExportFormat,
  lots: CapitalLot[],
  issues: BrokerExportIssue[],
  extra: { detectedDialect?: BrokerDialect; missingColumns?: string[]; warnings?: string[] },
): BrokerExportValidation {
  const allIssues =
    lots.length === 0 && !issues.some((issue) => issue.code === "parse_failed")
      ? [...issues, { code: "no_capital_rows" as const, detail: "The export has no capital-gain rows." }]
      : issues;
  return {
    broker,
    format,
    ...(extra.detectedDialect ? { detectedDialect: extra.detectedDialect } : {}),
    ok: allIssues.length === 0,
    lotCount: lots.length,
    proceedsCents: sumSafeCents(lots.map((lot) => lot.proceedsCents)),
    costBasisCents: sumSafeCents(lots.map((lot) => lot.costBasisCents)),
    washSaleCents: sumSafeCents(lots.map((lot) => lot.washSaleDisallowedCents)),
    missingColumns: extra.missingColumns ?? [],
    issues: allIssues,
    warnings: extra.warnings ?? [],
    lots,
  };
}

function missingColumns(header: string[]): string[] {
  const cols = columnsFor(header);
  const missing: string[] = [];
  if (cols.description < 0 && cols.symbol < 0 && cols.assetName < 0) missing.push("description");
  if (cols.sold < 0) missing.push("date sold");
  if (cols.proceeds < 0) missing.push("proceeds");
  const hasDtiHeader = header.some((cell) => DTI_HEADERS.has(normalizeHeader(cell)));
  if (cols.basis < 0 && !cols.has1099DaFormHeaders && !hasDtiHeader) missing.push("cost basis");
  return missing;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateParsedRows(
  rows: string[][],
  broker: ValidatedBroker,
  format: "csv" | "xlsx",
  filename: string,
  bounds: ParserBounds,
): BrokerExportValidation {
  const issues: BrokerExportIssue[] = [];
  const headerIndex = rows.findIndex(isCapitalOr1099DaHeaderRow);
  const header = headerIndex >= 0 ? (rows[headerIndex] ?? []) : (rows.find((row) => row.some((cell) => cell.trim())) ?? []);
  const missing = missingColumns(header);
  for (const column of missing) issues.push({ code: "missing_column", detail: `Missing the ${column} column.` });
  const columnsDialect = detectBrokerDialect(header, "", "");
  const detectedDialect = broker === "robinhood" && columnsDialect === "coinbase" ? "robinhood_crypto" : columnsDialect;
  if (!ACCEPTED_DIALECTS[broker].includes(detectedDialect)) {
    issues.push({
      code: "dialect_mismatch",
      detail: `The columns look like a ${detectedDialect} export, not ${BROKER_DISPLAY_NAMES[broker]}.`,
    });
  }
  try {
    const parsed = parseCapitalRows(rows, BROKER_DISPLAY_NAMES[broker], filename, { kind: format.toUpperCase(), bounds });
    return result(broker, format, parsed.capitalLots, issues, { detectedDialect, missingColumns: missing, warnings: parsed.warnings });
  } catch (error) {
    issues.push({ code: "parse_failed", detail: errorText(error) });
    return result(broker, format, [], issues, { detectedDialect, missingColumns: missing });
  }
}

export function validateBrokerRows(
  rows: string[][],
  broker: ValidatedBroker,
  format: "csv" | "xlsx",
  filename = "",
  options: BrokerValidateOptions = {},
): BrokerExportValidation {
  const bounds = resolveParserBounds(options.bounds);
  const rowBudget = options.rowBudget ?? createRowBudget(bounds.maxRows);
  try {
    enforceRowsBounds(rows, bounds, rowBudget);
  } catch (error) {
    return result(broker, format, [], [{ code: "parse_failed", detail: errorText(error) }], {});
  }
  return validateParsedRows(rows, broker, format, filename, bounds);
}

export function validateBrokerCsv(
  text: string,
  broker: ValidatedBroker,
  filename = "",
  options: BrokerValidateOptions = {},
): BrokerExportValidation {
  const bounds = resolveParserBounds(options.bounds);
  const rowBudget = options.rowBudget ?? createRowBudget(bounds.maxRows);
  let rows: string[][];
  try {
    rows = readCsv(text, { bounds, rowBudget });
  } catch (error) {
    return result(broker, "csv", [], [{ code: "parse_failed", detail: errorText(error) }], {});
  }
  return validateParsedRows(rows, broker, "csv", filename, bounds);
}

export function validateBrokerTxf(text: string, broker: ValidatedBroker, options: BrokerValidateOptions = {}): BrokerExportValidation {
  const bounds = resolveParserBounds(options.bounds);
  const rowBudget = options.rowBudget ?? createRowBudget(bounds.maxRows);
  try {
    const parsed = parseTxf(text, { broker: BROKER_DISPLAY_NAMES[broker], bounds, rowBudget });
    return result(broker, "txf", parsed.capitalLots, [], { warnings: parsed.warnings });
  } catch (error) {
    return result(broker, "txf", [], [{ code: "parse_failed", detail: errorText(error) }], {});
  }
}
