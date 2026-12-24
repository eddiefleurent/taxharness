import type { IncomeIdentities, PriorYearCarryforward } from "../parsers/index.js";
import {
  carryforwardConflictFields,
  detectBrokerDialect,
  IngestRowLimitError,
  isCapitalHeaderRow,
  mergeCarryforwardIntoTaxInput,
  type RowBudget,
  readCsv,
} from "../parsers/index.js";
import type { CapitalLot, Form1099Div, Form1099Int, TaxReturnInputDraft, TaxYear } from "../tax/core/schemas.js";
import { form1099DivDedupKey, form1099IntDedupKey, type SourceFormat, structuredLotKey } from "./dedupe.js";
import {
  AccountIndex,
  accountsConflict,
  canonicalBrokerKey,
  createMatchContext,
  getOrInit,
  knownBrokerIdentity,
  minPos,
  normalizeAccount,
  PayerAccountIndex,
  payersCompatible,
  resetMatchContext,
} from "./dedupe-payer-index.js";
import { pushImportWarning } from "./import-warnings.js";

export { accountsConflict, payersCompatible };

interface StructuredDigestSink {
  structuredDigests?: Map<string, number>;
  structuredDigestIdentities?: Map<string, string>;
}

function brokerDialectIdentity(content: string, rowBudget?: RowBudget): string {
  let headers: string[] | undefined;
  try {
    const budget = rowBudget ? { max: rowBudget.max, used: rowBudget.used } : undefined;
    let end = 0;
    for (let lines = 0; end < content.length && lines < 64; end++) if (content.charCodeAt(end) === 10) lines++;
    const sample = end < content.length ? readCsv(content.slice(0, end), budget ? { rowBudget: { ...budget } } : {}) : null;
    headers = sample?.find(isCapitalHeaderRow) ?? readCsv(content, budget ? { rowBudget: budget } : {}).find(isCapitalHeaderRow);
  } catch (error) {
    if (error instanceof IngestRowLimitError) throw error;
    return "";
  }
  if (!headers) return "";
  const dialect = detectBrokerDialect(headers, "", "");
  return dialect === "generic" ? "" : dialect === "robinhood_crypto" ? "robinhood" : dialect;
}

function txfExporterIdentity(content: string): string {
  const len = content.length;
  let pos = content.startsWith("\uFEFF") ? 1 : 0;
  let hasV042 = false;
  let sawSeparator = false;
  let exporter = "";
  let sawExporter = false;
  for (let lines = 0; pos <= len && lines < 128; lines++) {
    const nl = content.indexOf("\n", pos);
    const rawEnd = nl === -1 ? len : nl;
    const lineEnd = rawEnd > pos && content.charCodeAt(rawEnd - 1) === 0x0d ? rawEnd - 1 : rawEnd;
    const rawLine = content.slice(pos, lineEnd);
    if (rawLine.charCodeAt(0) === 0x5e && rawLine.slice(1).trim().length === 0) {
      sawSeparator = true;
      break;
    }
    if (rawLine.startsWith("V042") && rawLine.slice(4).trim().length === 0) hasV042 = true;
    if (!sawExporter && rawLine.charCodeAt(0) === 0x41) {
      exporter = rawLine.slice(1).trim();
      sawExporter = true;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  return sawSeparator && hasV042 && exporter !== "" ? canonicalBrokerKey(exporter) : "";
}

export function establishedBrokerIdentity(
  doc: { filename: string; brokerHint?: string; mimeType?: string },
  content?: string,
  rowBudget?: RowBudget,
): string {
  const hint = doc.brokerHint?.trim().toLowerCase() ?? "";
  if (hint) return hint;
  const name = doc.filename.toLowerCase().replace(/[_-]+/g, " ");
  if (/\be\*?\s*trade\b/.test(name) || /\betrade\b/.test(name)) return "etrade";
  const byFilename = knownBrokerIdentity(name);
  if (byFilename) return byFilename;
  if (!content) return "";
  return doc.mimeType === "application/x-txf" ? txfExporterIdentity(content) : brokerDialectIdentity(content, rowBudget);
}

export function structuredDigestDrop(
  sink: StructuredDigestSink,
  rawDigest: string,
  identity: string,
): { droppedCount: number } | { distinctBroker: true } | { unverifiedBroker: true } | undefined {
  const byKey = identity !== "" ? sink.structuredDigests?.get(`${identity}:${rawDigest}`) : undefined;
  const encoded = sink.structuredDigestIdentities?.get(rawDigest);
  if (encoded === undefined && byKey === undefined) return undefined;
  if (identity !== "" && byKey !== undefined) return { droppedCount: byKey };
  if (identity === "") return { unverifiedBroker: true };
  const [priorIdentity = "", priorCount = "0"] = (encoded ?? "").split("\u0000");
  if (priorIdentity === "") return { unverifiedBroker: true };
  if (priorIdentity !== identity) return { distinctBroker: true };
  return { droppedCount: byKey ?? Number(priorCount) };
}

export function rememberStructuredDigest(sink: StructuredDigestSink, rawDigest: string, identity: string, count: number): void {
  sink.structuredDigests ??= new Map<string, number>();
  sink.structuredDigests.set(`${identity}:${rawDigest}`, count);
  sink.structuredDigestIdentities ??= new Map<string, string>();
  const existing = sink.structuredDigestIdentities.get(rawDigest);
  if (existing === undefined || (existing.startsWith("\u0000") && identity !== "")) {
    sink.structuredDigestIdentities.set(rawDigest, `${identity}\u0000${count}`);
  }
}

export function distinctDigestWarning(filename: string, records = "lots"): string {
  return `A file with identical content was uploaded under a different broker name. TaxHarness kept the ${records} in ${filename} instead of dropping them. Compare the files before filing.`;
}

export function unverifiedDigestWarning(filename: string, records = "lots"): string {
  return `A file with identical content was uploaded without a matching established broker identity. TaxHarness kept the ${records} in ${filename} instead of dropping them. Compare the files before filing.`;
}

function countKindMatches<T>(
  records: readonly T[],
  prefix: string,
  keyOf: (record: T) => string,
  priorCounts: Map<string, number>,
): number {
  const current = new Map<string, number>();
  let matched = 0;
  for (const record of records) {
    const key = `${prefix}:${keyOf(record)}`;
    const occurrence = current.get(key) ?? 0;
    current.set(key, occurrence + 1);
    if (occurrence < (priorCounts.get(key) ?? 0)) matched++;
  }
  for (const [key, count] of current) priorCounts.set(key, Math.max(priorCounts.get(key) ?? 0, count));
  return matched;
}

export function trackTxfCrossFileMatches(
  lots: readonly CapitalLot[],
  ints: readonly Form1099Int[],
  divs: readonly Form1099Div[],
  priorCounts: Map<string, number>,
  filename: string,
): string | undefined {
  const matchedLots = countKindMatches(lots, "lot", structuredLotKey, priorCounts);
  const matchedInts = countKindMatches(ints, "int", form1099IntDedupKey, priorCounts);
  const matchedDivs = countKindMatches(divs, "div", form1099DivDedupKey, priorCounts);
  const total = matchedLots + matchedInts + matchedDivs;
  if (total === 0) return undefined;
  const parts: string[] = [];
  if (matchedLots > 0) parts.push(`${matchedLots} capital lot(s)`);
  if (matchedInts > 0) parts.push(`${matchedInts} 1099-INT record(s)`);
  if (matchedDivs > 0) parts.push(`${matchedDivs} 1099-DIV record(s)`);
  return (
    `${total} record(s) in ${filename} (${parts.join(", ")}) match earlier TXF records, ` +
    "but TXF files lack verified account identifiers. TaxHarness kept them in case the files represent separate accounts. " +
    "Compare the source files before filing."
  );
}

function partitionMatched<T>(
  incoming: readonly T[],
  poolSize: number,
  match: (record: T, claimed: Uint8Array) => number,
): { kept: T[]; dropped: T[]; matches: Map<T, number> } {
  const claimed = new Uint8Array(poolSize);
  const kept: T[] = [];
  const dropped: T[] = [];
  const matches = new Map<T, number>();
  for (const record of incoming) {
    const index = match(record, claimed);
    if (index < 0) kept.push(record);
    else {
      claimed[index] = 1;
      dropped.push(record);
      matches.set(record, index);
    }
  }
  return { kept, dropped, matches };
}

export type IncomeEntry = { key: string; payer: string; account: string; format?: SourceFormat };

export type IncomeMatchOptions = { sameFormatOnly?: boolean };

export function dropMatchedIncome<T>(
  incoming: readonly T[],
  pool: readonly IncomeEntry[],
  entryOf: (record: T) => IncomeEntry,
  options: IncomeMatchOptions = {},
): { kept: T[]; dropped: T[] } {
  if (incoming.length === 0) return { kept: [], dropped: [] };
  if (pool.length === 0) return { kept: [...incoming], dropped: [] };
  const sameFormatOnly = Boolean(options.sameFormatOnly);
  const byKey = new Map<string, PayerAccountIndex>();
  const byFormat = new Map<SourceFormat | undefined, Map<string, PayerAccountIndex>>();
  for (let position = 0; position < pool.length; position++) {
    const candidate = pool[position];
    if (!candidate) continue;
    const keyMap = sameFormatOnly ? getOrInit(byFormat, candidate.format, () => new Map<string, PayerAccountIndex>()) : byKey;
    getOrInit(keyMap, candidate.key, () => new PayerAccountIndex()).add(candidate.payer, normalizeAccount(candidate.account), position);
  }
  const ctx = createMatchContext(pool.length, incoming.length);
  try {
    return partitionMatched(incoming, pool.length, (record, claimed) => {
      const entry = entryOf(record);
      const bucket = sameFormatOnly ? byFormat.get(entry.format)?.get(entry.key) : byKey.get(entry.key);
      return bucket ? bucket.firstUnclaimed(entry.payer, normalizeAccount(entry.account), claimed, ctx) : -1;
    });
  } finally {
    resetMatchContext(ctx);
  }
}

type KeyedMatchEntry = { key: string; account: string; owner?: CapitalLot["owner"]; broker?: string };
type OwnerAccountIndex = Map<CapitalLot["owner"], AccountIndex>;
type SaleKeyPool = { all: OwnerAccountIndex; byBroker: Map<string, OwnerAccountIndex> };

export function dropMatchedByKey<T>(
  incoming: readonly T[],
  pool: readonly KeyedMatchEntry[],
  entryOf: (record: T) => KeyedMatchEntry,
): { kept: T[]; dropped: T[]; matches: Map<T, number> } {
  if (incoming.length === 0) return { kept: [], dropped: [], matches: new Map() };
  if (pool.length === 0) return { kept: [...incoming], dropped: [], matches: new Map() };
  const byKey = new Map<string, SaleKeyPool>();
  for (let position = 0; position < pool.length; position++) {
    const candidate = pool[position];
    if (!candidate) continue;
    const bucket = getOrInit(byKey, candidate.key, () => ({ all: new Map(), byBroker: new Map() }));
    const account = normalizeAccount(candidate.account);
    getOrInit(bucket.all, candidate.owner, () => new AccountIndex()).add(account, position);
    const brokerOwners = getOrInit(bucket.byBroker, canonicalBrokerKey(candidate.broker), () => new Map());
    getOrInit(brokerOwners, candidate.owner, () => new AccountIndex()).add(account, position);
  }
  return partitionMatched(incoming, pool.length, (record, claimed) => {
    const entry = entryOf(record);
    const bucket = byKey.get(entry.key);
    if (!bucket) return -1;
    const account = normalizeAccount(entry.account);
    const ownerBest = (owners: OwnerAccountIndex | undefined): number => {
      if (!owners) return -1;
      if (entry.owner === undefined) {
        let best = -1;
        for (const index of owners.values()) best = minPos(best, index.firstUnclaimed(account, claimed));
        return best;
      }
      return minPos(
        owners.get(undefined)?.firstUnclaimed(account, claimed) ?? -1,
        owners.get(entry.owner)?.firstUnclaimed(account, claimed) ?? -1,
      );
    };
    const brokerKey = canonicalBrokerKey(entry.broker);
    if (brokerKey === "") return ownerBest(bucket.all);
    return minPos(ownerBest(bucket.byBroker.get(brokerKey)), ownerBest(bucket.byBroker.get("")));
  });
}

type IncomeFormatPool = { byFormat: Map<SourceFormat | undefined, Map<string, PayerAccountIndex>>; size: number };

function addToFormatPool(pool: IncomeFormatPool, entry: IncomeEntry): void {
  const keyMap = getOrInit(pool.byFormat, entry.format, () => new Map<string, PayerAccountIndex>());
  getOrInit(keyMap, entry.key, () => new PayerAccountIndex()).add(entry.payer, normalizeAccount(entry.account), pool.size++);
}

function syncFormatPool(entries: readonly IncomeEntry[], existing: IncomeFormatPool | undefined): IncomeFormatPool {
  const pool = existing ?? { byFormat: new Map<SourceFormat | undefined, Map<string, PayerAccountIndex>>(), size: 0 };
  while (pool.size < entries.length) {
    const candidate = entries[pool.size];
    if (candidate) addToFormatPool(pool, candidate);
    else pool.size++;
  }
  return pool;
}

function dropMatchedFromPool<T>(
  incoming: readonly T[],
  pool: IncomeFormatPool,
  entryOf: (record: T) => IncomeEntry,
): { kept: T[]; dropped: T[] } {
  if (incoming.length === 0) return { kept: [], dropped: [] };
  if (pool.size === 0) return { kept: [...incoming], dropped: [] };
  const ctx = createMatchContext(pool.size, incoming.length);
  try {
    return partitionMatched(incoming, pool.size, (record, claimed) => {
      const entry = entryOf(record);
      const bucket = pool.byFormat.get(entry.format)?.get(entry.key);
      return bucket ? bucket.firstUnclaimed(entry.payer, normalizeAccount(entry.account), claimed, ctx) : -1;
    });
  } finally {
    resetMatchContext(ctx);
  }
}

type PriorIncomeState = { ints: IncomeEntry[]; divs: IncomeEntry[]; intPool?: IncomeFormatPool; divPool?: IncomeFormatPool };

export interface StructuredIncomeSink {
  priorIncome?: PriorIncomeState;
  tabularIncomeIdentities?: IncomeIdentities;
  brokerIdentities?: WeakMap<object, string>;
  duplicatesDropped: number;
  importWarnings: { filename: string; message: string }[];
}

export const payerlessIntKey = (record: Form1099Int): string => form1099IntDedupKey({ ...record, payer: "" });
export const payerlessDivKey = (record: Form1099Div): string => form1099DivDedupKey({ ...record, payer: "" });

export function reconcileStructuredIncome(
  ints: readonly Form1099Int[],
  divs: readonly Form1099Div[],
  format: SourceFormat,
  sink: StructuredIncomeSink,
  filename: string,
): { ints: Form1099Int[]; divs: Form1099Div[] } {
  sink.priorIncome ??= { ints: [], divs: [] };
  const prior = sink.priorIncome;
  prior.intPool = syncFormatPool(prior.ints, prior.intPool);
  prior.divPool = syncFormatPool(prior.divs, prior.divPool);
  const entry =
    <T extends { payer: string }>(keyOf: (record: T) => string) =>
    (record: T): IncomeEntry => ({
      key: keyOf(record),
      payer: record.payer,
      account: sink.tabularIncomeIdentities?.get(record)?.account ?? "",
      format,
    });
  const intEntry = entry(payerlessIntKey);
  const divEntry = entry(payerlessDivKey);
  const intResult = dropMatchedFromPool(ints, prior.intPool, intEntry);
  const divResult = dropMatchedFromPool(divs, prior.divPool, divEntry);
  for (const record of intResult.kept) {
    const keptEntry = intEntry(record);
    prior.ints.push(keptEntry);
    addToFormatPool(prior.intPool, keptEntry);
  }
  for (const record of divResult.kept) {
    const keptEntry = divEntry(record);
    prior.divs.push(keptEntry);
    addToFormatPool(prior.divPool, keptEntry);
  }
  const dropped = intResult.dropped.length + divResult.dropped.length;
  sink.duplicatesDropped += dropped;
  if (dropped > 0)
    pushImportWarning(
      sink.importWarnings,
      filename,
      `${dropped} 1099-INT or 1099-DIV record(s) in ${filename} repeat records from an earlier CSV or spreadsheet with identical ` +
        "payer and box amounts and were dropped. Check that the uploaded files do not overlap. If they are separate accounts, " +
        "add an account identifier to each file.",
    );
  return { ints: intResult.kept, divs: divResult.kept };
}

export function carryforwardWarnings(
  cf: PriorYearCarryforward,
  first: PriorYearCarryforward | undefined,
  taxYear: TaxYear | undefined,
): string[] {
  const warnings: string[] = [];
  if (taxYear !== undefined && cf.priorTaxYear !== undefined && cf.priorTaxYear !== taxYear - 1) {
    warnings.push(
      `Carryforward file is for tax year ${cf.priorTaxYear}, but a ${taxYear} return needs the ${taxYear - 1} carryforward. Verify the file before relying on these amounts.`,
    );
  }
  const conflicts = first ? carryforwardConflictFields(first, cf) : [];
  if (conflicts.length > 0) {
    warnings.push(
      `A second carryforward file conflicts with the first (${conflicts.join(", ")}). Amounts from the first file were kept. Verify which prior-year return is correct.`,
    );
  }
  return warnings;
}

export function mergeCarryforwardExtras(existing: Partial<TaxReturnInputDraft>, cf: PriorYearCarryforward): Partial<TaxReturnInputDraft> {
  const next = mergeCarryforwardIntoTaxInput(existing, cf);
  if (cf.amtCreditCarryforwardCents > 0 && !existing.priorYearAmtCreditCents) next.priorYearAmtCreditCents = cf.amtCreditCarryforwardCents;
  if ((cf.priorYearFederalTaxCents > 0 || cf.priorYearAgiCents > 0) && existing.form2210 === undefined) {
    next.form2210 = { priorYearTaxCents: cf.priorYearFederalTaxCents, priorYearAgiCents: cf.priorYearAgiCents };
  }
  return next;
}
