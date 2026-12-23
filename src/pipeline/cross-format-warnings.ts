import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { canonicalAdjustmentKey, type SourceFormat, saleDateKey } from "./dedupe.js";
import { brokersConflict } from "./dedupe-payer-index.js";
import { normalizeParty } from "./multi-account-summary.js";
import { payerlessDivKey, payerlessIntKey, payersCompatible } from "./structured-digest.js";
import type { IngestPipelineResult } from "./types.js";
export const MAX_CROSS_FORMAT_WARNINGS = 10;

const FORMAT_ORDER: readonly SourceFormat[] = ["ai-pdf", "csv", "spreadsheet", "txf"];

interface FormatBucket {
  count: number;
  labels: Set<string>;
  payers: Set<string>;
}

interface MatchGroup {
  form: "1099-INT" | "1099-DIV" | "1099-B";
  amountCents: number;
  byFormat: Map<SourceFormat, FormatBucket>;
}

interface FormatPairMatch {
  form: MatchGroup["form"];
  amountCents: number;
  leftFormat: SourceFormat;
  rightFormat: SourceFormat;
  left: FormatBucket;
  right: FormatBucket;
}

interface MatchInput<T> {
  records: readonly T[];
  keyOf: (record: T) => string;
  payerOf: (record: T) => string;
  amountOf: (record: T) => number;
  labelOf: (record: T) => string;
  formatOf: (record: object) => SourceFormat;
}

function collect<T extends object>(groups: Map<string, MatchGroup>, form: MatchGroup["form"], input: MatchInput<T>): void {
  for (const record of input.records) {
    const key = JSON.stringify([form, input.keyOf(record)]);
    const group = groups.get(key) ?? { form, amountCents: input.amountOf(record), byFormat: new Map<SourceFormat, FormatBucket>() };
    const format = input.formatOf(record);
    const bucket = group.byFormat.get(format) ?? { count: 0, labels: new Set<string>(), payers: new Set<string>() };
    bucket.count += 1;
    bucket.labels.add(input.labelOf(record));
    bucket.payers.add(input.payerOf(record));
    group.byFormat.set(format, bucket);
    groups.set(key, group);
  }
}

function money(cents: number): string {
  const whole = Math.trunc(Math.abs(cents) / 100).toLocaleString("en-US");
  const fraction = String(Math.abs(cents) % 100).padStart(2, "0");
  return `${cents < 0 ? "-" : ""}$${whole}.${fraction}`;
}

function formatCountLabel(format: SourceFormat): string {
  if (format === "ai-pdf") return "PDF";
  if (format === "txf") return "TXF";
  if (format === "spreadsheet") return "spreadsheet";
  return "CSV";
}

function warningFor(match: FormatPairMatch, incremental: boolean): IngestPipelineResult["importWarnings"][number] {
  const leftSource = [...match.left.labels].join(", ") || "the PDF import";
  const rightSource = [...match.right.labels].join(", ") || "the structured import";
  const leftCount =
    match.left.count === 1 ? "" : ` (${match.left.count} ${incremental ? "imported" : formatCountLabel(match.leftFormat)} records)`;
  const rightCount =
    match.right.count === 1 ? "" : ` (${match.right.count} ${incremental ? "imported" : formatCountLabel(match.rightFormat)} records)`;
  const filename = [...match.right.labels][0] ?? [...match.left.labels][0] ?? "Import";
  const details = match.form === "1099-B" ? "sale details" : "boxes";
  return {
    filename,
    message:
      `Possible duplicate ${match.form} record for ${money(match.amountCents)}: a record with the same reported ` +
      `${details} appears in both ${leftSource}${leftCount} and ${rightSource}${rightCount}. TaxHarness kept both ` +
      "because the imports share no reliable account identifier. Compare the source files before filing. " +
      "If one file is redundant, remove it from the upload list and process the remaining files again.",
  };
}

export function saleMatchKey(lot: CapitalLot): string {
  return JSON.stringify([
    lot.description.trim().replace(/\s+/g, " ").toLowerCase(),
    saleDateKey(lot.dateAcquired),
    saleDateKey(lot.dateSold),
    lot.term,
    lot.covered,
    lot.proceedsCents,
    lot.costBasisCents,
    canonicalAdjustmentKey(lot),
  ]);
}

export function crossFormatDuplicateWarnings(input: {
  incremental?: boolean;
  pdfInts: readonly Form1099Int[];
  pdfDivs: readonly Form1099Div[];
  pdfLots: readonly CapitalLot[];
  structuredInts: readonly Form1099Int[];
  structuredDivs: readonly Form1099Div[];
  structuredLots: readonly CapitalLot[];
  brokerIdentities?: WeakMap<object, string>;
  pdfLabel: (record: object) => string;
  structuredLabel: (record: object) => string;
  structuredFormat?: (record: object) => SourceFormat | undefined;
}): IngestPipelineResult["importWarnings"] {
  const pdfFormat = (): SourceFormat => "ai-pdf";
  const structuredFormat = (record: object): SourceFormat => input.structuredFormat?.(record) ?? "csv";
  const groups = new Map<string, MatchGroup>();
  collect(groups, "1099-INT", {
    records: input.pdfInts,
    keyOf: payerlessIntKey,
    payerOf: (record) => normalizeParty(record.payer),
    amountOf: (record) => record.box1InterestCents,
    labelOf: input.pdfLabel,
    formatOf: pdfFormat,
  });
  collect(groups, "1099-INT", {
    records: input.structuredInts,
    keyOf: payerlessIntKey,
    payerOf: (record) => normalizeParty(record.payer),
    amountOf: (record) => record.box1InterestCents,
    labelOf: input.structuredLabel,
    formatOf: structuredFormat,
  });
  collect(groups, "1099-DIV", {
    records: input.pdfDivs,
    keyOf: payerlessDivKey,
    payerOf: (record) => normalizeParty(record.payer),
    amountOf: (record) => record.box1aOrdinaryDividendsCents,
    labelOf: input.pdfLabel,
    formatOf: pdfFormat,
  });
  collect(groups, "1099-DIV", {
    records: input.structuredDivs,
    keyOf: payerlessDivKey,
    payerOf: (record) => normalizeParty(record.payer),
    amountOf: (record) => record.box1aOrdinaryDividendsCents,
    labelOf: input.structuredLabel,
    formatOf: structuredFormat,
  });
  for (const [lots, labelOf, formatOf] of [
    [input.pdfLots, input.pdfLabel, pdfFormat],
    [input.structuredLots, input.structuredLabel, structuredFormat],
  ] as const) {
    collect(groups, "1099-B", {
      records: lots,
      keyOf: saleMatchKey,
      payerOf: (lot) => brokerFor(lot, input.brokerIdentities),
      amountOf: (lot) => lot.proceedsCents,
      labelOf,
      formatOf,
    });
  }
  const matches: FormatPairMatch[] = [];
  for (const group of groups.values()) {
    const present = FORMAT_ORDER.filter((format) => group.byFormat.has(format));
    for (const [i, leftFormat] of present.entries()) {
      const left = group.byFormat.get(leftFormat);
      if (!left) continue;
      for (const rightFormat of present.slice(i + 1)) {
        const right = group.byFormat.get(rightFormat);
        if (!right) continue;
        if (!pairMatches(group.form, leftFormat, rightFormat, left, right)) continue;
        matches.push({ form: group.form, amountCents: group.amountCents, leftFormat, rightFormat, left, right });
      }
    }
  }
  const warnings = matches.slice(0, MAX_CROSS_FORMAT_WARNINGS).map((match) => warningFor(match, input.incremental === true));
  if (matches.length > MAX_CROSS_FORMAT_WARNINGS) {
    const hasPdfStructured = matches.some((match) => match.leftFormat === "ai-pdf");
    const scope = input.incremental
      ? "both the new import and the existing draft"
      : hasPdfStructured
        ? "both a PDF and a structured import"
        : "multiple import formats";
    warnings.push({
      filename: "Import",
      message:
        `${matches.length - MAX_CROSS_FORMAT_WARNINGS} more records appear in ${scope}. ` +
        "TaxHarness kept every record. Compare the source files before filing.",
    });
  }
  return warnings;
}

function pairMatches(
  form: MatchGroup["form"],
  leftFormat: SourceFormat,
  rightFormat: SourceFormat,
  left: FormatBucket,
  right: FormatBucket,
): boolean {
  if ((leftFormat === "csv" || leftFormat === "spreadsheet") && rightFormat === "txf") return true;
  if (form === "1099-B") return brokersOverlap(left.payers, right.payers);
  return payersOverlap(left.payers, right.payers);
}

function payersOverlap(leftPayers: ReadonlySet<string>, rightPayers: ReadonlySet<string>): boolean {
  for (const left of leftPayers) for (const right of rightPayers) if (left === right || payersCompatible(left, right)) return true;
  return false;
}

function brokersOverlap(leftBrokers: ReadonlySet<string>, rightBrokers: ReadonlySet<string>): boolean {
  for (const left of leftBrokers) for (const right of rightBrokers) if (!brokersConflict(left, right)) return true;
  return false;
}

function brokerFor(lot: CapitalLot, brokerIdentities: WeakMap<object, string> | undefined): string {
  const trackedBroker = brokerIdentities?.has(lot) ? brokerIdentities.get(lot) : undefined;
  return trackedBroker !== undefined ? trackedBroker : lot.broker;
}
