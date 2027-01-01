import type { TxfReferenceProfile, ZipBudget } from "../parsers/index.js";
import { documentMimeType } from "../security/document-format.js";
import { form8949AdjustmentCents, form8949GainLossCents } from "../tax/core/capital-adjustments.js";
import { sumSafeCents } from "../tax/core/money.js";
import {
  type CapitalAcquisition,
  CapitalAcquisitionSchema,
  type CapitalLot,
  CapitalLotSchema,
  MAX_CAPITAL_LOTS,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/results.js";
import { CAPITAL_LOT_LIMIT_MESSAGE } from "./capital-lot-limit.js";
import { saleDateKey } from "./dedupe.js";
import { mergeCapitalAcquisitions } from "./dedupe-acquisitions.js";
import { maskedLotMatcher } from "./masked-lot-key.js";
import { RECORD_KEYS } from "./return-merge.js";
import { importStructuredDocument, type StructuredImportSink } from "./structured-import.js";
import type { IngestDocument } from "./types.js";

const BROKER_FILE = /\.(?:csv|txf|xlsx?)$/i;
export const MAX_PREVIEW_ROWS = 10_000;

export interface BrokerImportFile {
  name: string;
  bytes: Uint8Array;
  txfReferenceProfile?: TxfReferenceProfile;
}

interface BrokerImportRow {
  lot: CapitalLot;
  filename: string;
  status: "new" | "on_return";
  gainCents: number;
}

interface ScheduleDNet {
  shortTermCents: number;
  longTermCents: number;
}

interface BrokerImportPreview {
  files: string[];
  rows: BrokerImportRow[];
  lots: CapitalLot[];
  acquisitions: CapitalAcquisition[];
  newCount: number;
  onReturnCount: number;
  otherRecordCount: number;
  warnings: string[];
  proceedsCents: number;
  basisCents: number;
  before?: ScheduleDNet;
  after?: ScheduleDNet;
}

interface MergedLotsResult {
  input: TaxReturnInputDraft;
  undo: { before: TaxReturnInputDraft["capitalLots"]; after: NonNullable<TaxReturnInputDraft["capitalLots"]> };
}

type BrokerPreviewCalculator = (input: TaxReturnInputDraft) => Promise<TaxCalculationResult> | TaxCalculationResult;

function isBrokerImportFileName(name: string): boolean {
  return BROKER_FILE.test(name.trim());
}

function documentFor(file: BrokerImportFile): IngestDocument | undefined {
  const mimeType = documentMimeType(file.name);
  if (!mimeType || mimeType === "application/zip" || !isBrokerImportFileName(file.name)) return undefined;
  if (mimeType === "application/x-txf") {
    return {
      filename: file.name,
      mimeType,
      content: file.bytes,
      ...(file.txfReferenceProfile ? { txfReferenceProfile: file.txfReferenceProfile } : {}),
    };
  }
  return { filename: file.name, mimeType, content: file.bytes };
}

async function scheduleDNet(input: TaxReturnInputDraft, calculate: BrokerPreviewCalculator): Promise<ScheduleDNet | undefined> {
  if (!TaxReturnInputSchema.safeParse(input).success) return undefined;
  try {
    const { scheduleD } = (await calculate(input)).federal;
    return { shortTermCents: scheduleD.netShortTermGainLossCents, longTermCents: scheduleD.netLongTermGainLossCents };
  } catch {
    return undefined;
  }
}

function gainOf(lot: CapitalLot): number {
  return form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot));
}

function importKey(lot: CapitalLot): string {
  const { id: _id, esppOrdinaryIncomeCents: _espp, basisReductionCents: _reduction, adjustmentCents, adjustmentCode, ...rest } = lot;
  const code = (adjustmentCode ?? "").replace(/B/g, "");
  const cents = adjustmentCents === 0 && !code ? undefined : adjustmentCents;
  return RECORD_KEYS.capitalLots({
    ...rest,
    id: "import",
    ...(cents !== undefined ? { adjustmentCents: cents } : {}),
    ...(code ? { adjustmentCode: code } : {}),
  });
}

const WALLET_PIECE = /(#lot-\d+)+$/;

function pieceBases(lots: readonly CapitalLot[]): Set<string> {
  return new Set(lots.filter((lot) => WALLET_PIECE.test(lot.id)).map((lot) => lot.id.replace(WALLET_PIECE, "")));
}

function walletFilled(lot: CapitalLot, bases: ReadonlySet<string>): boolean {
  return lot.source === "crypto" && (lot.basisAcquisitionId !== undefined || WALLET_PIECE.test(lot.id) || bases.has(lot.id));
}

function disposalKey(lot: CapitalLot, proceedsCents: number): string {
  const {
    id: _id,
    quantity: _quantity,
    proceedsCents: _proceeds,
    costBasisCents: _basis,
    dateAcquired: _acquired,
    term: _term,
    basisAcquisitionId: _acquisition,
    adjustmentCents: _adjustment,
    washSaleDisallowedCents: _wash,
    esppOrdinaryIncomeCents: _espp,
    washBasisAdjustmentCents: _washBasis,
    basisReductionCents: _reduction,
    reportedOn1099B: _reported,
    box4FedWithheldCents: _fedWithheld,
    state: _state,
    box16StateWithholdingCents: _stateWithheld,
    additionalStates: _additionalStates,
    ...rest
  } = lot;
  return JSON.stringify({ ...rest, proceedsCents });
}

function filledDisposals(lots: readonly CapitalLot[], bases: ReadonlySet<string>): CapitalLot[] {
  const groups = new Map<string, CapitalLot[]>();
  for (const lot of lots.filter((entry) => walletFilled(entry, bases))) {
    const base = lot.id.replace(WALLET_PIECE, "");
    groups.set(base, [...(groups.get(base) ?? []), lot]);
  }
  const disposals: CapitalLot[] = [];
  for (const pieces of groups.values()) {
    const first = pieces[0];
    if (first === undefined) continue;
    disposals.push({ ...first, proceedsCents: sumSafeCents(pieces.map((piece) => piece.proceedsCents)) });
  }
  return disposals;
}

function countKeys(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

function saleKey(lot: CapitalLot): string {
  return JSON.stringify([
    lot.description.trim().replace(/\s+/g, " ").toLowerCase(),
    saleDateKey(lot.dateSold),
    lot.proceedsCents,
    lot.quantity ?? null,
  ]);
}

function nearDuplicateWarning(rows: readonly BrokerImportRow[], existing: readonly CapitalLot[]): string[] {
  const sales = countKeys(existing.map(saleKey));
  for (const row of rows) if (row.status === "on_return") claim(sales, saleKey(row.lot));
  const matched = rows.filter((row) => row.status === "new" && claim(sales, saleKey(row.lot))).length;
  if (matched === 0) return [];
  return [
    `${matched} new row(s) match a sale already on your return (same description, sale date, shares and proceeds) but differ in ` +
      "basis, account or other details. Check that they are not the same sale before you add them.",
  ];
}

function claim(counts: Map<string, number>, key: string): boolean {
  const remaining = counts.get(key) ?? 0;
  if (remaining > 0) counts.set(key, remaining - 1);
  return remaining > 0;
}

function mergeImportedLots(input: TaxReturnInputDraft, lots: readonly CapitalLot[]): MergedLotsResult | undefined {
  if (lots.length === 0) return undefined;
  const existing = input.capitalLots ?? [];
  const taken = new Set(existing.flatMap((lot) => (lot.id ? [lot.id] : [])));
  const added = lots.map((lot) => {
    let id = lot.id;
    for (let n = 2; taken.has(id); n += 1) id = `${lot.id}-${n}`;
    taken.add(id);
    return id === lot.id ? lot : { ...lot, id };
  });
  const capitalLots = [...existing, ...added];
  return { input: { ...input, capitalLots }, undo: { before: input.capitalLots, after: capitalLots } };
}

export async function previewBrokerImport(
  files: Iterable<BrokerImportFile> | AsyncIterable<BrokerImportFile>,
  input: TaxReturnInputDraft,
  calculate: BrokerPreviewCalculator,
  zipBudget?: ZipBudget,
  sanitizeMessage?: (message: string, file?: BrokerImportFile) => string,
): Promise<BrokerImportPreview> {
  const sanitize: NonNullable<typeof sanitizeMessage> = sanitizeMessage ?? ((message) => message);
  const sink: StructuredImportSink = {
    capitalLots: [],
    capitalAcquisitions: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map<string, number>(),
    duplicatesDropped: 0,
    importWarnings: [],
    sources: new WeakMap(),
    ...(input.taxYear !== undefined ? { taxYear: input.taxYear } : {}),
  };
  const rowBudget: NonNullable<Parameters<typeof importStructuredDocument>[3]> = { max: MAX_PREVIEW_ROWS, used: 0 };
  const warnings: string[] = [];
  const names: string[] = [];
  let documentIndex = 0;
  for await (const file of files) {
    const doc = documentFor(file);
    if (!doc) {
      warnings.push(sanitize(`${file.name} is not a CSV, XLS, XLSX or TXF broker export.`, file));
      continue;
    }
    documentIndex += 1;
    names.push(file.name);
    try {
      if (!(await importStructuredDocument(doc, documentIndex, sink, rowBudget, zipBudget)))
        warnings.push(sanitize(`${file.name} could not be read here.`, file));
    } catch (error) {
      if (
        zipBudget &&
        (zipBudget.exceeded || zipBudget.usedEntries > zipBudget.maxEntries || zipBudget.usedBytes > zipBudget.maxTotalBytes)
      )
        throw error;
      warnings.push(sanitize(`${file.name}: ${error instanceof Error ? error.message : String(error)}`, file));
    }
  }
  warnings.push(...sink.importWarnings.map((warning) => sanitize(warning.message)));
  const existing = (input.capitalLots ?? []).flatMap((lot) => {
    const parsed = CapitalLotSchema.safeParse(lot);
    return parsed.success ? [parsed.data] : [];
  });
  const bases = pieceBases(existing);
  const matchable = existing.filter((entry) => !walletFilled(entry, bases));
  const matcher = maskedLotMatcher(matchable, sink.capitalLots, importKey, RECORD_KEYS.capitalLots);
  const available = countKeys(matchable.map(matcher.keyOf));
  const filledLots = filledDisposals(existing, bases);
  const disposalKeyOf = (lot: CapitalLot): string => disposalKey(lot, lot.proceedsCents);
  const disposalMatcher =
    filledLots.length > 0 ? maskedLotMatcher(filledLots, matcher.incoming, disposalKeyOf, RECORD_KEYS.capitalLots) : undefined;
  const filled = disposalMatcher ? countKeys(filledLots.map(disposalMatcher.keyOf)) : new Map<string, number>();
  const rows: BrokerImportRow[] = matcher.incoming.slice(0, MAX_PREVIEW_ROWS).map((lot) => {
    const onReturn = claim(available, matcher.keyOf(lot)) || (disposalMatcher !== undefined && claim(filled, disposalMatcher.keyOf(lot)));
    return { lot, filename: sink.sources?.get(lot)?.filename ?? "", status: onReturn ? "on_return" : "new", gainCents: gainOf(lot) };
  });
  warnings.push(...nearDuplicateWarning(rows, existing));
  const fresh = rows.filter((row) => row.status === "new");
  const freshLots = fresh.map((row) => row.lot);
  const existingAcquisitions = (input.capitalAcquisitions ?? []).flatMap((entry) => {
    const parsed = CapitalAcquisitionSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
  const mergedAcquisitions = mergeCapitalAcquisitions(existingAcquisitions, sink.capitalAcquisitions ?? [], sink.sources);
  warnings.push(...mergedAcquisitions.warnings.map((warning) => sanitize(warning.message)));
  const acquisitions = mergedAcquisitions.added;
  const withLots = mergeImportedLots(input, freshLots)?.input;
  const after =
    acquisitions.length > 0
      ? { ...(withLots ?? input), capitalAcquisitions: [...(input.capitalAcquisitions ?? []), ...acquisitions] }
      : withLots;
  const exceedsLotLimit = (after?.capitalLots?.length ?? 0) > MAX_CAPITAL_LOTS;
  if (exceedsLotLimit) warnings.push(sanitize(CAPITAL_LOT_LIMIT_MESSAGE));
  const before = await scheduleDNet(input, calculate);
  const afterNet = after ? (exceedsLotLimit ? undefined : await scheduleDNet(after, calculate)) : before;
  return {
    files: names,
    rows,
    lots: freshLots,
    acquisitions,
    newCount: fresh.length,
    onReturnCount: rows.length - fresh.length,
    otherRecordCount: sink.structured1099Ints.length + sink.structured1099Divs.length + acquisitions.length,
    warnings,
    proceedsCents: sumSafeCents(fresh.map((row) => row.lot.proceedsCents)),
    basisCents: sumSafeCents(fresh.map((row) => row.lot.costBasisCents)),
    ...(before ? { before } : {}),
    ...(afterNet ? { after: afterNet } : {}),
  };
}
