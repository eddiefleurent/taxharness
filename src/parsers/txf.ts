import {
  type CapitalLot,
  CapitalLotSchema,
  type Form1099Div,
  Form1099DivSchema,
  type Form1099Int,
  Form1099IntSchema,
  MAX_TAX_FORM_RECORDS,
} from "../tax/core/schemas.js";
import { MAX_TEXT_FIELD_LENGTH } from "../tax/core/schemas-forms.js";
import { type HoldingPeriod, inferHoldingPeriod } from "../tax/index.js";
import { parseMoneyCents, requiredMoneyCents } from "./amount.js";
import {
  DEFAULT_PARSER_BOUNDS,
  exceedsUtf8Bytes,
  type ParserBounds,
  ParserLimitError,
  type RowBudget,
  resolveParserBounds,
  spendRows,
} from "./row-limit.js";

export type TxfReferenceProfile = "v042" | "alternate-brokerage";

export interface ParseTxfOptions {
  broker?: string;
  referenceProfile?: TxfReferenceProfile;
  exportVerification?: boolean;
  accountKeys?: Map<string, string>;
  bounds?: Partial<ParserBounds>;
  rowBudget?: RowBudget;
}

interface TxfResult {
  capitalLots: CapitalLot[];
  form1099Ints: Form1099Int[];
  form1099Divs: Form1099Div[];
  warnings: string[];
}

const INT_BOXES = ["interest", "treasury", "penalty", "intWithheld", "intForeignTax", "taxExempt", "intPab"] as const;
const DIV_BOXES = [
  "ordinary",
  "qualified",
  "distribution",
  "unrecap1250",
  "collectibles28",
  "nondividend",
  "divWithheld",
  "foreignTax",
  "exemptDiv",
  "sec199a",
] as const;
type IncomeBox = (typeof INT_BOXES)[number] | (typeof DIV_BOXES)[number];

const STANDARD_BOXES: ReadonlyMap<number, IncomeBox> = new Map([
  [265, "penalty"],
  [286, "ordinary"],
  [287, "interest"],
  [288, "treasury"],
  [289, "taxExempt"],
  [290, "intPab"],
  [488, "distribution"],
  [489, "taxExempt"],
  [490, "interest"],
  [491, "taxExempt"],
  [492, "interest"],
  [615, "divWithheld"],
  [616, "intWithheld"],
  [641, "intForeignTax"],
  [644, "collectibles28"],
  [645, "unrecap1250"],
  [647, "nondividend"],
  [649, "foreignTax"],
  [683, "qualified"],
  [487, "exemptDiv"],
]);

const EXPORT_ONLY_CODES = new Set([
  260, 266, 273, 275, 276, 280, 283, 293, 295, 296, 302, 303, 325, 326, 327, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339,
  340, 341, 448, 453, 454, 460, 461, 462, 463, 464, 475, 476, 477, 478, 479, 480, 483, 485, 502, 506, 507, 508, 509, 510, 511, 529, 530,
  532, 533, 535, 555, 556, 557, 558, 559, 560, 561, 563, 606, 611, 612, 623, 624, 625, 626, 636, 674,
]);

const ALTERNATE_BOXES: ReadonlyMap<number, IncomeBox> = new Map([
  [287, "interest"],
  [288, "penalty"],
  [289, "treasury"],
  [290, "intWithheld"],
  [286, "ordinary"],
  [488, "qualified"],
  [285, "distribution"],
  [490, "distribution"],
  [491, "foreignTax"],
  [492, "divWithheld"],
]);

type Coverage = "covered" | "noncovered" | "unreported";
const CAPITAL_CODES: ReadonlyMap<number, { coverage: Coverage; term?: HoldingPeriod }> = new Map([
  [321, { coverage: "covered", term: "short" }],
  [323, { coverage: "covered", term: "long" }],
  [711, { coverage: "noncovered", term: "short" }],
  [713, { coverage: "noncovered", term: "long" }],
  [712, { coverage: "unreported", term: "short" }],
  [714, { coverage: "unreported", term: "long" }],
  [673, { coverage: "covered" }],
  [682, { coverage: "covered" }],
  [715, { coverage: "noncovered" }],
  [716, { coverage: "unreported" }],
]);

interface RecordFields {
  row: number;
  type: string;
  code: number;
  copy: string;
  line: string;
  descriptions: string[];
  dates: string[];
  amounts: string[];
}

const MAX_TXF_TOTALS = 2 * MAX_TAX_FORM_RECORDS;
const MAX_TXF_WARNINGS = MAX_TAX_FORM_RECORDS;

function createRecordFields(row: number): RecordFields {
  return { row, type: "", code: 0, copy: "1", line: "1", descriptions: [], dates: [], amounts: [] };
}

function readRecords(input: string, bounds: ParserBounds, rowBudget?: RowBudget): { exporter: string; records: RecordFields[] } {
  if (exceedsUtf8Bytes(input, bounds.maxInputBytes)) {
    throw new ParserLimitError("TXF exceeds the input size limit");
  }
  const len = input.length;
  let pos = input.startsWith("\uFEFF") ? 1 : 0;
  let inHeader = true;
  let hasV042 = false;
  let sawSeparator = false;
  let exporter = "";
  let sawExporter = false;
  let segmentIndex = 0;
  let emptySegments = 0;
  let headerLines = 0;
  let hasNonEmpty = false;
  let fieldCount = 0;
  let fields = createRecordFields(1);
  const records: RecordFields[] = [];
  const maxRecords = Math.min(bounds.maxRows, bounds.maxTxfRecords);

  while (pos <= len) {
    const nl = input.indexOf("\n", pos);
    const rawEnd = nl === -1 ? len : nl;
    const lineEnd = rawEnd > pos && input.charCodeAt(rawEnd - 1) === 0x0d ? rawEnd - 1 : rawEnd;
    if (lineEnd - pos > bounds.maxFieldChars) throw new ParserLimitError("TXF field exceeds the character limit");
    const rawLine = input.slice(pos, lineEnd);
    const isSeparator = rawLine.charCodeAt(0) === 0x5e && rawLine.slice(1).trim().length === 0;

    if (inHeader) {
      if (isSeparator) {
        sawSeparator = true;
        inHeader = false;
        if (!hasV042) throw new Error("Expected a TXF V042 header and record separator");
      } else {
        if (++headerLines > DEFAULT_PARSER_BOUNDS.maxRows) throw new ParserLimitError("TXF header exceeds the line limit");
        if (rawLine.startsWith("V042") && rawLine.slice(4).trim().length === 0) hasV042 = true;
        if (!sawExporter && rawLine.charCodeAt(0) === 0x41) {
          exporter = rawLine.slice(1).trim();
          if (exporter.length > MAX_TEXT_FIELD_LENGTH) throw new ParserLimitError("TXF exporter exceeds the character limit");
          sawExporter = true;
        }
      }
    } else if (isSeparator) {
      if (hasNonEmpty) {
        if (records.length >= maxRecords) throw new ParserLimitError("TXF exceeds the record limit");
        if (rowBudget) spendRows(rowBudget, 1);
        if (!fields.code || !["D", "S"].includes(fields.type)) {
          throw new Error(`TXF record ${fields.row}: expected a reference code and a detail or summary type`);
        }
        records.push(fields);
      } else if (++emptySegments > bounds.maxRows) {
        throw new ParserLimitError("TXF exceeds the record limit");
      }
      segmentIndex++;
      hasNonEmpty = false;
      fieldCount = 0;
      fields = createRecordFields(segmentIndex + 1);
    } else {
      const line = rawLine.trim();
      if (line.length > 0) {
        if (!hasNonEmpty && records.length >= maxRecords) {
          throw new ParserLimitError("TXF exceeds the record limit");
        }
        hasNonEmpty = true;
        if (++fieldCount > bounds.maxTxfFieldsPerRecord) {
          throw new ParserLimitError("TXF record exceeds the field limit");
        }
        const value = line.slice(1).trim();
        switch (line[0]) {
          case "T":
            fields.type = value;
            break;
          case "N":
            fields.code = /^\d{1,6}$/.test(value) ? Number(value) : 0;
            break;
          case "C":
            if (value.length > MAX_TEXT_FIELD_LENGTH) throw new ParserLimitError("TXF field exceeds the character limit");
            fields.copy = value;
            break;
          case "L":
            if (value.length > MAX_TEXT_FIELD_LENGTH) throw new ParserLimitError("TXF field exceeds the character limit");
            fields.line = value;
            break;
          case "P":
            fields.descriptions.push(value);
            break;
          case "D":
            fields.dates.push(value);
            break;
          case "$":
            fields.amounts.push(value);
            break;
          default:
            if (line.startsWith("-$") || line.startsWith("+$") || line.startsWith("($")) fields.amounts.push(line);
        }
      }
    }

    if (nl === -1) break;
    pos = nl + 1;
  }

  if (!sawSeparator || !hasV042) {
    throw new Error("Expected a TXF V042 header and record separator");
  }
  if (hasNonEmpty) throw new Error("Missing final TXF record separator");
  return { exporter, records };
}

function addSafeCents(left: number, right: number): number {
  const sum = left + right;
  if (!Number.isSafeInteger(sum)) throw new Error("TXF total exceeds the safe cent range");
  return sum;
}

export function parseTxf(input: string, options: ParseTxfOptions = {}): TxfResult {
  const bounds = resolveParserBounds(options.bounds);
  const { exporter, records } = readRecords(input, bounds, options.rowBudget);
  const broker = options.broker?.trim() || exporter || "Brokerage";
  if (broker.length > MAX_TEXT_FIELD_LENGTH) throw new ParserLimitError("TXF broker exceeds the character limit");
  const alternate = options.referenceProfile === "alternate-brokerage";
  const incomeBoxes = alternate ? ALTERNATE_BOXES : STANDARD_BOXES;
  const capitalLots: CapitalLot[] = [];
  const warnings: string[] = [];
  const reviewWarnings: string[] = [];
  let suppressedWarnings = 0;
  const pushWarning = (message: string, review = false) => {
    const target = review ? reviewWarnings : warnings;
    if (target.length < MAX_TXF_WARNINGS) target.push(message);
    else suppressedWarnings++;
  };
  const totals = new Map<string, { firstRow: number; account: string; payer: string; boxes: Partial<Record<IncomeBox, number>> }>();
  const accountReference = (r: RecordFields) => JSON.stringify([r.code, r.copy, r.line]);
  const summaryPayers = new Map<string, Set<string>>();
  const capitalDetailReferences = new Set<string>();
  for (const record of records) {
    if (record.type === "S") {
      const reference = accountReference(record);
      const payers = summaryPayers.get(reference) ?? new Set<string>();
      payers.add(record.descriptions[0]?.toLowerCase() ?? "");
      summaryPayers.set(reference, payers);
    } else if (CAPITAL_CODES.has(record.code)) {
      capitalDetailReferences.add(accountReference(record));
    }
  }

  for (const record of records) {
    const { code, row, type, copy, line, dates, descriptions, amounts } = record;
    const capital = CAPITAL_CODES.get(code);
    const box = incomeBoxes.get(code);
    const label = `TXF record ${row} (N${code})`;
    try {
      if (options.exportVerification && !alternate && EXPORT_ONLY_CODES.has(code)) {
        continue;
      }
      if (capital) {
        if (type === "S" && capitalDetailReferences.has(accountReference(record))) continue;
        if (amounts.length < 2 || amounts.length > 3 || dates.length > 2) {
          throw new Error("Expected TXF capital gain format 4 or 5");
        }
        const [acquired = "", sold = ""] = dates;
        const term = capital.term ?? inferHoldingPeriod(acquired, sold);
        if (!term) pushWarning(`${label}: unknown holding period, uses short term`);
        const basis = parseMoneyCents(amounts[0] ?? "");
        if (basis === null) pushWarning(`${label}: missing cost basis`);
        const proceeds = requiredMoneyCents(amounts[1] ?? "");
        const wash = parseMoneyCents(amounts[2] ?? "");
        const legacyWash = code === 682 && basis !== null ? Math.max(0, basis - proceeds) : 0;
        const id = `txf-lot-${row}`;
        if (options.accountKeys) options.accountKeys.set(id, JSON.stringify([broker, copy, line]));
        capitalLots.push(
          CapitalLotSchema.parse({
            id,
            source: "1099-b",
            broker,
            description: descriptions[0] || "Unknown security",
            term: term ?? "short",
            covered: capital.coverage === "covered" && basis !== null,
            ...(capital.coverage === "unreported" ? { reportedOn1099B: false } : {}),
            dateAcquired: acquired || undefined,
            dateSold: sold || undefined,
            proceedsCents: proceeds,
            costBasisCents: basis ?? 0,
            washSaleDisallowedCents: wash === null ? legacyWash : Math.abs(wash),
          }),
        );
      } else if (box) {
        const summary = summaryPayers.get(accountReference(record));
        if (type === "D" && summary && (!descriptions[0] || summary.has("") || summary.has(descriptions[0].toLowerCase()))) {
          continue;
        }
        if (amounts.length !== 1) throw new Error("Expected one TXF amount");
        if (!alternate && code === 490) pushWarning(`${label}: federal taxable interest with a state exemption requires review`, true);
        if (!alternate && code === 491) pushWarning(`${label}: federally tax-exempt interest with state taxability requires review`, true);
        const payer = descriptions[0] || broker;
        if (payer.length > MAX_TEXT_FIELD_LENGTH) throw new ParserLimitError("TXF payer exceeds the character limit");
        const key = JSON.stringify([copy, line, payer.toLowerCase()]);
        let total = totals.get(key);
        if (!total) {
          if (totals.size >= MAX_TXF_TOTALS) throw new ParserLimitError("TXF exceeds the income form limit");
          const account = options.accountKeys ? JSON.stringify([broker, copy, line]) : "";
          total = { firstRow: row, account, payer, boxes: {} };
        }
        const value = requiredMoneyCents(amounts[0] ?? "");
        const magnitude =
          box === "penalty" || box === "intWithheld" || box === "intForeignTax" || box === "divWithheld" || box === "foreignTax";
        total.boxes[box] = addSafeCents(total.boxes[box] ?? 0, magnitude ? Math.abs(value) : value);
        totals.set(key, total);
      } else {
        pushWarning(`${label}: unsupported reference code`);
      }
    } catch (err) {
      if (err instanceof ParserLimitError) throw err;
      throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid record"}`, { cause: err });
    }
  }
  const mergedWarnings = [...reviewWarnings, ...warnings].slice(0, MAX_TXF_WARNINGS);
  suppressedWarnings += reviewWarnings.length + warnings.length - mergedWarnings.length;
  warnings.splice(0, warnings.length, ...mergedWarnings);
  if (suppressedWarnings > 0) warnings.push(`TXF warning limit reached (${suppressedWarnings} additional warnings omitted)`);

  const form1099Ints: Form1099Int[] = [];
  const form1099Divs: Form1099Div[] = [];
  for (const { firstRow, account, payer, boxes } of totals.values()) {
    if (INT_BOXES.some((b) => boxes[b] !== undefined)) {
      const id = `txf-int-${firstRow}`;
      options.accountKeys?.set(id, account);
      form1099Ints.push(
        Form1099IntSchema.parse({
          id,
          payer,
          box1InterestCents: boxes.interest ?? 0,
          box2EarlyWithdrawalPenaltyCents: boxes.penalty,
          box3UsTreasuryInterestCents: boxes.treasury,
          box4FedWithheldCents: boxes.intWithheld,
          box6ForeignTaxPaidCents: boxes.intForeignTax,
          box8TaxExemptInterestCents: boxes.taxExempt,
          box9PrivateActivityBondInterestCents: boxes.intPab,
        }),
      );
    }
    if (DIV_BOXES.some((b) => boxes[b] !== undefined)) {
      const id = `txf-div-${firstRow}`;
      options.accountKeys?.set(id, account);
      form1099Divs.push(
        Form1099DivSchema.parse({
          id,
          payer,
          box1aOrdinaryDividendsCents: boxes.ordinary ?? 0,
          box1bQualifiedDividendsCents: boxes.qualified,
          box2aCapitalGainDistCents: boxes.distribution,
          box2bUnrecap1250GainCents: boxes.unrecap1250,
          box2dCollectiblesGainCents: boxes.collectibles28,
          box3NondividendDistributionsCents: boxes.nondividend,
          box4FedWithheldCents: boxes.divWithheld,
          box7ForeignTaxPaidCents: boxes.foreignTax,
          section199aDividendsCents: boxes.sec199a,
          exemptInterestDividendsCents: boxes.exemptDiv,
        }),
      );
    }
  }
  return { capitalLots, form1099Ints, form1099Divs, warnings };
}
