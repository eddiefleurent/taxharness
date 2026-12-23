import { type CapitalLot, type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
import { parseMoneyCents } from "./amount.js";
import {
  type ActiveSection,
  type CapitalCsvResult,
  type CapitalLotRowParser,
  type CapitalRowsOptions,
  createActiveSection,
  createStreamBoxTracker,
  inferDefaultSource,
  parseTrackedCapitalRow,
  type StreamBoxTracker,
} from "./broker-csv-checks.js";
import { columnsFor, isSplitGainsSummary, isTotalOrSummaryRow, normalizeHeader, OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";
import { CentTotal } from "./ibkr-cent-total.js";
import { incomeIdentity } from "./income-identity.js";

const INCOME_SECTION_KEYS = new Set(["dividends", "interest", "withholdingtax"]);
const METADATA_SECTION_KEYS = new Set(["statement", "accountinformation", "notes", "codes", "financialinstrumentinformation"]);

type IbkrSectionKind =
  "capital" | "dividends" | "interest" | "withholdingtax" | "statement" | "accountinformation" | "metadata" | "unsupported";
type ActiveIbkrCapitalBlock = { section: ActiveSection; tracker: StreamBoxTracker };
type SkippedTracker = { label: string; count: number };
type NonUsdTracker = { sectionName: string; currencies: Set<string>; count: number };

interface IbkrCsvAccumulator {
  onRow: (row: string[], i: number) => void;
  retryCryptoHeaders: () => Set<number>;
  finalize: () => CapitalCsvResult;
}

interface ActiveIbkrSection {
  kind: IbkrSectionKind;
  rawName: string;
  headerIndex: number;
  amountCol: number;
  currencyCol: number;
  dateCol: number;
  descriptionCol: number;
  discriminatorCol: number;
}

const isIbkrHeaderRow = (row: readonly string[]): boolean =>
  row.length >= 4 && normalizeHeader(row[1] ?? "") === "header" && normalizeHeader(row[0] ?? "") !== "";

const isIbkrIncomeHeader = (row: readonly string[]): boolean =>
  isIbkrHeaderRow(row) && INCOME_SECTION_KEYS.has(normalizeHeader(row[0] ?? "")) && row.map(normalizeHeader).includes("amount");

function isIbkrCapitalOrSummaryHeader(row: string[]): boolean {
  if (!isIbkrHeaderRow(row)) return false;
  const cols = columnsFor(row);
  return cols.description >= 0 && cols.proceeds >= 0 && cols.basis >= 0;
}

export const isIbkrMultiSectionRow = (row: string[]): boolean =>
  isIbkrHeaderRow(row) && (isIbkrCapitalOrSummaryHeader(row) || isIbkrIncomeHeader(row));

export const isIbkrMultiSectionCsv = (rows: readonly string[][]): boolean => rows.some(isIbkrMultiSectionRow);

function parseOptionalAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return null;
  const parsed = parseMoneyCents(trimmed, true);
  if (parsed === null) throw new Error(`Invalid dollar amount: ${trimmed}`);
  return parsed;
}

function extractTaxYear(text: string): number | undefined {
  const matches = text.match(/\b(19|20)\d{2}\b/g);
  const last = matches?.[matches.length - 1];
  return last ? Number(last) : undefined;
}

const isForeignTaxDescription = (description: string): boolean =>
  /\b(?!US\b)[A-Z]{2}\s+Tax\b/.test(description) || /\bforeign\s+tax\b/i.test(description);
const isInterestWithholdingDescription = (description: string): boolean =>
  /\binterest\b/i.test(description) && !/\bdiv(?:idend)?s?\b/i.test(description);
const isDividendWithholdingDescription = (description: string): boolean => /\bdiv(?:idend)?s?\b/i.test(description);

function isIncomeTotalRow(currency: string, description: string, date: string): boolean {
  const trimmedCurrency = currency.trim();
  if (/^(?:sub[\s-]*)?total\b/i.test(trimmedCurrency)) return true;
  if (!trimmedCurrency && !date.trim() && (!description.trim() || /^(?:sub[\s-]*)?total\b/i.test(description.trim()))) return true;
  return isTotalOrSummaryRow(description || trimmedCurrency, "", "", date);
}

function recordNonUsd(skippedNonUsd: Map<string, NonUsdTracker>, secKey: string, sectionName: string, currencyUpper: string): void {
  const existing = skippedNonUsd.get(secKey);
  if (existing) {
    existing.count += 1;
    existing.currencies.add(currencyUpper);
  } else skippedNonUsd.set(secKey, { sectionName, currencies: new Set([currencyUpper]), count: 1 });
}

export function createIbkrCsvAccumulator(
  broker: string,
  filename: string,
  options: CapitalRowsOptions,
  parseRow: CapitalLotRowParser,
  cryptoHeaderIndices?: ReadonlySet<number>,
): IbkrCsvAccumulator {
  const kind = options.kind ?? "CSV";
  const rowLabel = options.rowLabel ?? ((index: number) => `CSV record ${index + 1}`);
  const incomeIdentities = options.incomeIdentities;

  let sawCapitalHeader = false;
  let sawIncomeHeader = false;
  let sawSplitSummary = false;
  const headers = new Set<number>();
  let firstError: unknown;
  const capitalBlocks = new Map<number, ActiveIbkrCapitalBlock>();
  const capitalLots: CapitalLot[] = [];
  const lotWarnings: string[] = [];
  const sectionWarnings: string[] = [];
  const warnedMissingCoverage = new Set<ActiveSection>();

  const activeBySection = new Map<string, ActiveIbkrSection>();
  const sectionsWithCapital = new Set<string>();
  const skippedUnsupported = new Map<string, SkippedTracker>();
  const skippedNonUsd = new Map<string, NonUsdTracker>();

  let statementBroker = "";
  let accountNumber = "";
  let taxYear: number | undefined;

  const dividendCents = new CentTotal();
  const interestCents = new CentTotal();
  let negativeInterestCount = 0;

  const explicitDivFedWithheld = new CentTotal();
  const explicitDivForeignTax = new CentTotal();
  const explicitIntFedWithheld = new CentTotal();
  const explicitIntForeignTax = new CentTotal();
  const ambiguousFedWithheld = new CentTotal();
  const ambiguousForeignTax = new CentTotal();

  const onRow = (row: string[], i: number): void => {
    if (row.every((field) => !field)) return;
    const rawSection = (row[0] ?? "").trim();
    const secKey = normalizeHeader(rawSection);
    const rowType = normalizeHeader(row[1] ?? "");

    if (rowType === "header") {
      if (!secKey) return;
      const previous = activeBySection.get(secKey);
      if (previous) {
        const prior = capitalBlocks.get(previous.headerIndex);
        if (prior) warnedMissingCoverage.delete(prior.section);
        capitalBlocks.delete(previous.headerIndex);
      }
      const normalizedHeaders = row.map(normalizeHeader);
      const amountCol = normalizedHeaders.indexOf("amount");
      const currencyCol = normalizedHeaders.indexOf("currency");
      const dateCol = normalizedHeaders.indexOf("date");
      const descriptionCol = normalizedHeaders.indexOf("description");
      const discriminatorCol = normalizedHeaders.indexOf("datadiscriminator");

      const cCols = columnsFor(row);
      let sectionKind: IbkrSectionKind = "unsupported";
      if (cCols.description >= 0 && cCols.proceeds >= 0 && cCols.basis >= 0) {
        if (isSplitGainsSummary(cCols)) {
          sawSplitSummary = true;
        } else {
          sawCapitalHeader = true;
          sectionsWithCapital.add(secKey);
          sectionKind = "capital";
          const capitalCols =
            discriminatorCol >= 0 && cCols.codes >= 0 && normalizeHeader(row[cCols.codes] ?? "") === "code"
              ? { ...cCols, codes: -1 }
              : cCols;
          const defaultSource = cryptoHeaderIndices?.has(i)
            ? "crypto"
            : inferDefaultSource(capitalCols, row, [], broker, filename, options.source);
          capitalBlocks.set(i, {
            section: createActiveSection(row, capitalCols, broker, defaultSource),
            tracker: createStreamBoxTracker(),
          });
        }
      } else if (amountCol >= 0 && (secKey === "dividends" || secKey === "interest" || secKey === "withholdingtax")) {
        sawIncomeHeader = true;
        sectionKind = secKey;
      } else if (secKey === "statement" || secKey === "accountinformation") {
        sectionKind = secKey;
      } else if (METADATA_SECTION_KEYS.has(secKey)) {
        sectionKind = "metadata";
      }

      activeBySection.set(secKey, {
        kind: sectionKind,
        rawName: rawSection,
        headerIndex: i,
        amountCol,
        currencyCol,
        dateCol,
        descriptionCol,
        discriminatorCol,
      });
      return;
    }

    const active = activeBySection.get(secKey);
    if (rowType === "total" || rowType === "subtotal") {
      if (active?.kind === "capital") sectionWarnings.push(`${rowLabel(i)}: skipped a total row`);
      return;
    }
    if (rowType !== "data") return;

    if (!active || active.kind === "unsupported") {
      const trackerKey = active ? `${secKey}:${active.headerIndex}` : secKey || "unknown";
      const tracker = skippedUnsupported.get(trackerKey);
      if (tracker) tracker.count += 1;
      else {
        const displayName = active?.rawName || rawSection || "Unknown";
        const suffix = sectionsWithCapital.has(secKey) ? " non-capital sub-section" : " section";
        skippedUnsupported.set(trackerKey, { label: `IBKR "${displayName}"${suffix}`, count: 1 });
      }
      return;
    }

    if (active.kind === "metadata") return;

    if (active.kind === "statement" || active.kind === "accountinformation") {
      const fieldName = normalizeHeader(row[2] ?? "");
      const fieldValue = (row[3] ?? "").trim();
      if (active.kind === "statement") {
        if (fieldName === "brokername" && fieldValue) statementBroker = fieldValue;
        if (fieldName === "period" && fieldValue && taxYear === undefined) taxYear = extractTaxYear(fieldValue);
      } else if (fieldName === "account" && fieldValue) accountNumber = fieldValue;
      return;
    }

    if (active.kind === "capital") {
      const disc = active.discriminatorCol >= 0 ? normalizeHeader(row[active.discriminatorCol] ?? "") : "";
      if (disc === "total" || disc === "subtotal") {
        sectionWarnings.push(`${rowLabel(i)}: skipped a total row`);
        return;
      }
      if (active.currencyCol >= 0) {
        const currencyUpper = (row[active.currencyCol] ?? "").trim().toUpperCase();
        if (currencyUpper !== "" && currencyUpper !== "USD") {
          recordNonUsd(skippedNonUsd, secKey, active.rawName, currencyUpper);
          return;
        }
      }
      const block = capitalBlocks.get(active.headerIndex);
      if (block) {
        parseTrackedCapitalRow(
          row,
          i,
          block.section,
          block.tracker,
          broker,
          options,
          true,
          capitalLots,
          lotWarnings,
          warnedMissingCoverage,
          parseRow,
        );
        if (block.tracker.sawDaBox) headers.add(active.headerIndex);
        firstError ??= block.tracker.deferredError;
      }
      return;
    }

    const rawCurrency = active.currencyCol >= 0 ? (row[active.currencyCol] ?? "").trim() : "USD";
    const rawDate = active.dateCol >= 0 ? (row[active.dateCol] ?? "").trim() : "";
    const rawDescription = active.descriptionCol >= 0 ? (row[active.descriptionCol] ?? "").trim() : "";
    const rawAmount = active.amountCol >= 0 ? (row[active.amountCol] ?? "").trim() : "";

    if (isIncomeTotalRow(rawCurrency, rawDescription, rawDate) || !rawAmount) return;

    const currencyUpper = rawCurrency.toUpperCase();
    if (active.currencyCol >= 0 && currencyUpper !== "" && currencyUpper !== "USD") {
      recordNonUsd(skippedNonUsd, secKey, active.rawName, currencyUpper);
      return;
    }

    if (taxYear === undefined && rawDate) taxYear = extractTaxYear(rawDate);

    let amountCents: number | null;
    try {
      amountCents = parseOptionalAmount(rawAmount);
    } catch (err) {
      throw new Error(`${rowLabel(i)}: ${err instanceof Error ? err.message : "invalid amount"}`, { cause: err });
    }
    if (amountCents === null || amountCents === 0) return;

    if (active.kind === "dividends") dividendCents.push(amountCents);
    else if (active.kind === "interest") {
      if (amountCents < 0) negativeInterestCount += 1;
      else interestCents.push(amountCents);
    } else if (active.kind === "withholdingtax") {
      const withheldCents = -amountCents;
      const isForeign = isForeignTaxDescription(rawDescription);
      if (isInterestWithholdingDescription(rawDescription)) {
        (isForeign ? explicitIntForeignTax : explicitIntFedWithheld).push(withheldCents);
      } else if (isDividendWithholdingDescription(rawDescription)) {
        (isForeign ? explicitDivForeignTax : explicitDivFedWithheld).push(withheldCents);
      } else (isForeign ? ambiguousForeignTax : ambiguousFedWithheld).push(withheldCents);
    }
  };

  const retryCryptoHeaders = () => headers;
  const finalize = (): CapitalCsvResult => {
    if (firstError !== undefined) throw firstError;
    if (!sawCapitalHeader && sawSplitSummary) throw new Error(`${kind} contains position totals. Export the individual tax lots.`);

    for (const tracker of skippedUnsupported.values()) {
      sectionWarnings.push(`${tracker.label}: skipped ${tracker.count} data row(s); review and enter manually if applicable.`);
    }
    for (const tracker of skippedNonUsd.values()) {
      const currencyList = [...tracker.currencies].sort((a, b) => a.localeCompare(b)).join(", ");
      sectionWarnings.push(
        `IBKR "${tracker.sectionName}" section: skipped ${tracker.count} non-USD (${currencyList}) data row(s); convert foreign-currency amounts to USD and enter manually if applicable.`,
      );
    }
    if (negativeInterestCount > 0) {
      sectionWarnings.push(
        `IBKR "Interest" section: skipped ${negativeInterestCount} negative debit interest row(s); review separately as investment interest expense.`,
      );
    }

    const rawDivTotal = dividendCents.value;
    const rawIntTotal = interestCents.value;
    const routeToInt = rawDivTotal <= 0 && explicitDivFedWithheld.length === 0 && explicitDivForeignTax.length === 0 && rawIntTotal > 0;
    const clamp = (value: number, label: string): number => {
      if (value >= 0) return value;
      sectionWarnings.push(
        `IBKR ${label} netted below $0 and was clamped to $0; verify against your official 1099 statement before filing.`,
      );
      return 0;
    };
    const clampSum = (base: CentTotal, extra: CentTotal, useExtra: boolean, label: string): number =>
      clamp(useExtra ? extra.after(base.value) : base.value, label);
    const divOrdinary = clamp(rawDivTotal, '"Dividends" total');
    const divFedWithheld = clampSum(explicitDivFedWithheld, ambiguousFedWithheld, !routeToInt, 'dividend "Withholding Tax"');
    const divForeignTax = clampSum(explicitDivForeignTax, ambiguousForeignTax, !routeToInt, 'foreign dividend "Withholding Tax"');
    const intBox1 = clamp(rawIntTotal, '"Interest" total');
    const intFedWithheld = clampSum(explicitIntFedWithheld, ambiguousFedWithheld, routeToInt, 'interest "Withholding Tax"');
    const intForeignTax = clampSum(explicitIntForeignTax, ambiguousForeignTax, routeToInt, 'foreign interest "Withholding Tax"');

    const payer = statementBroker || broker;
    const attachIdentity = (record: Form1099Int | Form1099Div): void => {
      if (!accountNumber) return;
      const identity = incomeIdentity(accountNumber, payer, taxYear);
      if (identity) incomeIdentities?.set(record, identity);
    };

    const form1099Divs: Form1099Div[] = [];
    if (divOrdinary > 0 || divFedWithheld > 0 || divForeignTax > 0) {
      const record = Form1099DivSchema.parse({
        id: "ibkr-div-1",
        payer,
        box1aOrdinaryDividendsCents: divOrdinary,
        box1bQualifiedDividendsCents: 0,
        box2aCapitalGainDistCents: 0,
        box4FedWithheldCents: divFedWithheld,
        section199aDividendsCents: 0,
        box7ForeignTaxPaidCents: divForeignTax,
        exemptInterestDividendsCents: 0,
        box13SpecifiedPrivateActivityBondInterestCents: 0,
      });
      form1099Divs.push(record);
      attachIdentity(record);
    }

    const form1099Ints: Form1099Int[] = [];
    if (intBox1 > 0 || intFedWithheld > 0 || intForeignTax > 0) {
      const record = Form1099IntSchema.parse({
        id: "ibkr-int-1",
        payer,
        box1InterestCents: intBox1,
        box3UsTreasuryInterestCents: 0,
        box4FedWithheldCents: intFedWithheld,
        ...(intForeignTax > 0 ? { box6ForeignTaxPaidCents: intForeignTax } : {}),
        box8TaxExemptInterestCents: 0,
      });
      form1099Ints.push(record);
      attachIdentity(record);
    }

    if (!sawCapitalHeader) {
      if (sawIncomeHeader || form1099Ints.length > 0 || form1099Divs.length > 0) {
        return { capitalLots: [], form1099Ints, form1099Divs, warnings: sectionWarnings, dialect: "ibkr" };
      }
      throw new Error(`${kind} missing required columns (description, proceeds, cost basis)`);
    }

    return { capitalLots, form1099Ints, form1099Divs, warnings: [...lotWarnings, ...sectionWarnings], dialect: "ibkr" };
  };

  return { onRow, retryCryptoHeaders, finalize };
}
