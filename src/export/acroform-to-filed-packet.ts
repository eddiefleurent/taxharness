import { INGEST_MAX_PAGES, INGEST_MAX_PDF_IMAGE_PIXELS, PdfPageCountError, preflightPdfBytes } from "../security/pdf-preflight.js";
import { sumSafeCents } from "../tax/core/money.js";
import { TaxYearSchema } from "../tax/core/schemas.js";
import { type FiledPacket, FiledPacketSchema } from "../tax/index.js";
import { OFFICIAL_IRS_FORM_TEMPLATE_KEYS, OFFICIAL_STATE_FORM_TEMPLATE_KEYS } from "./acroform-manifest.js";
import { FEDERAL_FORM_SOURCES } from "./acroform-packet-federal-sources.js";
import type { Copies, FormSource, LineSource, PacketForm } from "./acroform-packet-source-kit.js";
import { acroFormYearPipeline } from "./acroform-year-registry.js";
import { SUPPORTED_ACROFORM_YEARS } from "./acroform-years.js";
import { FORM_8949_PART1_BOX_FIELDS, FORM_8949_PART2_BOX_FIELDS, FORM_8949_TOTAL_FIELDS } from "./federal/f8949-fields.js";
import {
  type BoundedAcroFormIndex,
  extractPdfJsTitle,
  indexPdfJsFieldObjects,
  inspectRawPdfStructure,
  loadDefaultPdfJs,
  MAX_ACROFORM_DEPTH,
  MAX_ACROFORM_FIELDS,
  MAX_ACROFORM_NAME_LENGTH,
  MAX_ACROFORM_TOTAL_TEXT_CHARS,
  MAX_ACROFORM_VALUE_LENGTH,
  type PdfJsLoadingTaskLike,
  type PdfJsModuleLike,
} from "./pdf/pdf-acroform-structure.js";
import { loadAllLazyStateSources, loadLazySourcesForKeys } from "./states/acroform-packet-lazy-sources.js";

export { MAX_ACROFORM_DEPTH, MAX_ACROFORM_FIELDS, MAX_ACROFORM_NAME_LENGTH, MAX_ACROFORM_TOTAL_TEXT_CHARS, MAX_ACROFORM_VALUE_LENGTH };
export const MAX_SECOND_OPINION_PDF_BYTES = 25_000_000;

export type AcroFormPacketError =
  "flat_or_non_acroform" | "no_recognized_fields" | "invalid_or_encrypted_pdf" | "too_large" | "too_complex";

type AcroFormPacketResult =
  { ok: true; packet: FiledPacket; extractedFormCount: number; skippedFieldCount: number } | { ok: false; error: AcroFormPacketError };

interface AcroFormReadOptions {
  loadPdfJs?: () => Promise<PdfJsModuleLike>;
  signal?: AbortSignal;
  taxYear?: number;
}

type ExtractedLine = { form: PacketForm; line: string; state?: string; amountCents: number };

const FORM_8949_PARTS = [
  {
    boxes: FORM_8949_PART1_BOX_FIELDS,
    totals: [
      FORM_8949_TOTAL_FIELDS.part1Proceeds,
      FORM_8949_TOTAL_FIELDS.part1Basis,
      FORM_8949_TOTAL_FIELDS.part1Adjustments,
      FORM_8949_TOTAL_FIELDS.part1GainLoss,
    ],
  },
  {
    boxes: FORM_8949_PART2_BOX_FIELDS,
    totals: [
      FORM_8949_TOTAL_FIELDS.part2Proceeds,
      FORM_8949_TOTAL_FIELDS.part2Basis,
      FORM_8949_TOTAL_FIELDS.part2Adjustments,
      FORM_8949_TOTAL_FIELDS.part2GainLoss,
    ],
  },
] as const;

const FORM_8949_COLUMNS = ["d", "e", "g", "h"] as const;
const MAX_AMOUNT_DIGITS = 17;
const FEDERAL_KEYS = new Set<string>([...FEDERAL_FORM_SOURCES.map((entry) => entry.key), "f8949"]);

function allDigits(value: string): boolean {
  if (value.length === 0) return false;
  for (const char of value) {
    if (char < "0" || char > "9") return false;
  }
  return true;
}

export function parseFiledDollarCents(raw: string): number | null {
  let text = raw.trim();
  let negative = false;
  if (text.startsWith("(") && text.endsWith(")")) {
    negative = true;
    text = text.slice(1, -1).trim();
  } else if (text.startsWith("-")) {
    negative = true;
    text = text.slice(1);
  }
  const parts = text.split(".");
  if (parts.length > 2) return null;
  const whole = parts[0] ?? "";
  const fraction = parts[1] ?? "00";
  if (fraction.length !== 2 || !allDigits(fraction)) return null;
  const groups = whole.split(",");
  const head = groups[0] ?? "";
  const rest = groups.slice(1);
  if (!allDigits(head) || (rest.length > 0 && head.length > 3)) return null;
  if (rest.some((group) => group.length !== 3 || !allDigits(group))) return null;
  const digits = `${groups.join("")}${fraction}`;
  if (digits.length > MAX_AMOUNT_DIGITS) return null;
  const magnitude = BigInt(digits);
  const cents = Number(negative ? -magnitude : magnitude);
  return Number.isSafeInteger(cents) ? cents : null;
}

type FieldIndex = BoundedAcroFormIndex & { used: Set<string> };

function copyPrefixes(index: FieldIndex, key: string, copies: Copies): string[] {
  return [...index.prefixes]
    .filter((prefix) => prefix === key || (copies === "sum" && prefix.startsWith(`${key}_`)))
    .sort((a, b) => a.localeCompare(b));
}

const qualify = (prefix: string, name: string): string => (prefix ? `${prefix}.${name}` : name);

function recognizes(index: FieldIndex, prefix: string, names: readonly string[], kind: "text" | "checkbox" = "text"): boolean {
  const known = kind === "text" ? index.textFields : index.checkboxFields;
  return names.every((name) => known.has(qualify(prefix, name)));
}

function filedAmount(index: FieldIndex, name: string): number | null | undefined {
  const raw = index.text.get(name);
  if (raw === undefined) return undefined;
  const cents = parseFiledDollarCents(raw);
  if (cents !== null) index.used.add(name);
  return cents;
}

function digitAmount(index: FieldIndex, names: readonly string[]): number | null | undefined {
  let digits = "";
  for (const name of names) {
    const raw = index.text.get(name)?.trim();
    if (raw === undefined) {
      if (digits !== "") return null;
      continue;
    }
    if (raw.length !== 1 || !allDigits(raw)) return null;
    digits += raw;
  }
  if (digits === "") return undefined;
  const cents = digits.length > MAX_AMOUNT_DIGITS ? Number.NaN : Number(BigInt(digits));
  if (!Number.isSafeInteger(cents)) return null;
  names.forEach((name) => {
    if (index.text.has(name)) index.used.add(name);
  });
  return cents;
}

function centsAmount(index: FieldIndex, dollarsName: string, centsName: string): number | null | undefined {
  const dollars = index.text.get(dollarsName)?.trim();
  const fraction = index.text.get(centsName)?.trim();
  if (dollars === undefined) return fraction === undefined ? undefined : null;
  if (dollars.includes(".") || (fraction !== undefined && (fraction.length !== 2 || !allDigits(fraction)))) return null;
  const whole = parseFiledDollarCents(dollars);
  if (whole === null) return null;
  const extra = Number(fraction ?? "0");
  const negative = dollars.startsWith("-") || dollars.startsWith("(");
  index.used.add(dollarsName);
  if (fraction !== undefined) index.used.add(centsName);
  return sumSafeCents([whole, negative ? -extra : extra]);
}

function lineAmounts(index: FieldIndex, prefix: string, source: LineSource): Array<number | null | undefined> {
  const names = [source.field, ...source.addends].map((name) => qualify(prefix, name));
  if (source.read === "digits") return [digitAmount(index, names)];
  const [dollars = "", fraction = ""] = names;
  if (source.read === "cents") return [centsAmount(index, dollars, fraction)];
  return names.map((name) => filedAmount(index, name));
}

function applies(index: FieldIndex, source: FormSource, prefix: string): boolean {
  if (!source.residency) return true;
  const { marker, partial } = source.residency;
  const marked =
    "companion" in marker
      ? index.prefixes.has(marker.companion)
      : "checkbox" in marker
        ? index.checked.has(qualify(prefix, marker.checkbox))
        : index.text.has(qualify(prefix, marker.field));
  return marked === partial;
}

function extractFormSource(index: FieldIndex, source: FormSource, candidates: readonly string[]): ExtractedLine[] {
  const prefixes = candidates.filter(
    (prefix) =>
      applies(index, source, prefix) &&
      recognizes(
        index,
        prefix,
        source.lines.flatMap((line) => [line.field, ...line.addends]),
      ),
  );
  const rows: ExtractedLine[] = [];
  for (const lineSource of source.lines) {
    const amounts = prefixes.flatMap((prefix) => lineAmounts(index, prefix, lineSource));
    if (amounts.some((amount) => amount === null)) continue;
    const present = amounts.filter((amount) => typeof amount === "number");
    if (present.length === 0) continue;
    rows.push({
      form: source.form,
      line: lineSource.line,
      ...(source.state && { state: source.state }),
      amountCents: sumSafeCents(present),
    });
  }
  return rows;
}

function checkedBox(index: FieldIndex, prefix: string, boxes: Readonly<Record<string, string>>): string | null {
  const ticked = Object.entries(boxes).filter(([, field]) => index.checked.has(qualify(prefix, field)));
  const only = ticked[0];
  return ticked.length === 1 && only ? only[0] : null;
}

function extractForm8949(index: FieldIndex, prefixes: readonly string[]): ExtractedLine[] {
  const totals = new Map<string, number[][]>();
  for (const prefix of prefixes) {
    for (const part of FORM_8949_PARTS) {
      if (!recognizes(index, prefix, part.totals) || !recognizes(index, prefix, Object.values(part.boxes), "checkbox")) continue;
      const box = checkedBox(index, prefix, part.boxes);
      if (!box) continue;
      const [proceeds, basis, adjustment, gain] = part.totals.map((field) => filedAmount(index, qualify(prefix, field)));
      if (typeof proceeds !== "number" || typeof basis !== "number" || typeof gain !== "number" || adjustment === null) continue;
      const columns = totals.get(box) ?? [[], [], [], []];
      [proceeds, basis, adjustment ?? 0, gain].forEach((amount, column) => {
        columns[column]?.push(amount);
      });
      totals.set(box, columns);
    }
  }
  const rows: ExtractedLine[] = [];
  for (const [box, columns] of [...totals.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    FORM_8949_COLUMNS.forEach((column, position) => {
      rows.push({ form: "Form 8949", line: `${box}.${column}`, amountCents: sumSafeCents(columns[position] ?? []) });
    });
  }
  return rows;
}

function hasAll(index: FieldIndex, names: readonly string[]): boolean {
  return names.length > 0 && names.every((name) => index.textFields.has(name) || index.checkboxFields.has(name));
}

function form8949Score(index: FieldIndex): number {
  const parts = FORM_8949_PARTS.map((part) => [...part.totals, ...Object.values(part.boxes)]);
  return parts.filter((names) => hasAll(index, names)).flat().length;
}

function formCode(text: string): string {
  let code = "";
  for (const char of text.toLowerCase()) {
    if ((char >= "a" && char <= "z") || (char >= "0" && char <= "9")) code += char;
  }
  return code;
}

const TEMPLATES_BY_CODE = new Map<string, Set<string>>();
for (const key of [...OFFICIAL_IRS_FORM_TEMPLATE_KEYS, ...OFFICIAL_STATE_FORM_TEMPLATE_KEYS]) {
  const code = formCode(key.slice(key.indexOf("_") + 1));
  TEMPLATES_BY_CODE.set(code, (TEMPLATES_BY_CODE.get(code) ?? new Set()).add(key));
}

function titledAsAnotherForm(title: string, key: string): boolean {
  const named = TEMPLATES_BY_CODE.get(formCode(title));
  return named !== undefined && !named.has(key);
}

function selectStandalone(index: FieldIndex, sources: readonly FormSource[], title: string): ExtractedLine[] {
  const candidates = [
    ...sources.map((source) => ({
      key: source.key,
      score: applies(index, source, "") && hasAll(index, source.signature) ? source.signature.length : 0,
      extract: () => extractFormSource(index, source, [""]),
    })),
    { key: "f8949", score: form8949Score(index), extract: () => extractForm8949(index, [""]) },
  ].sort((a, b) => b.score - a.score);
  const named = TEMPLATES_BY_CODE.get(formCode(title));
  const titled = candidates.filter((candidate) => candidate.score > 0 && named?.has(candidate.key));
  if (titled.length === 1) return titled[0]?.extract() ?? [];
  const [best, runnerUp] = candidates;
  if (!best || best.score === 0 || runnerUp?.score === best.score || titledAsAnotherForm(title, best.key)) return [];
  return best.extract();
}

async function extractStandaloneAsync(index: FieldIndex, title: string, federalSources: readonly FormSource[]): Promise<ExtractedLine[]> {
  const named = TEMPLATES_BY_CODE.get(formCode(title));
  const titleHasState = named !== undefined && [...named].some((key) => !FEDERAL_KEYS.has(key));
  if (!titleHasState) {
    const federalLines = selectStandalone(index, federalSources, title);
    if (federalLines.length > 0) return federalLines;
    if (named !== undefined && named.size > 0) return [];
  }
  const extraSources = titleHasState && named ? await loadLazySourcesForKeys(named) : await loadAllLazyStateSources();
  return selectStandalone(index, [...federalSources, ...extraSources], title);
}

const REVISION_DATE = /\brev(?:ised|ision)?\b[\s.:]*(?:[a-z]+\.?\s+|\d{1,2}[-/])(?:19|20)\d{2}\b/gi;
const TITLE_YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;

function resolvePacketTaxYear(title: string, explicitTaxYear?: number): number | undefined {
  if (explicitTaxYear !== undefined) return explicitTaxYear;
  const declaredYears = [...title.replace(REVISION_DATE, " ").matchAll(TITLE_YEAR)].map((match) => Number(match[0]));
  if (declaredYears.length > 0) return declaredYears.find((year) => TaxYearSchema.safeParse(year).success);
  const [layoutYear, ...otherLayoutYears] = SUPPORTED_ACROFORM_YEARS;
  return otherLayoutYears.length === 0 ? layoutYear : undefined;
}

function mapPreflightError(error: unknown): AcroFormPacketError {
  if (error instanceof PdfPageCountError) {
    if (error.reason === "too_large") return "too_large";
    if (error.reason === "too_complex") return "too_complex";
  }
  return "invalid_or_encrypted_pdf";
}

export async function acroformToFiledPacket(bytes: Uint8Array, options?: AcroFormReadOptions): Promise<AcroFormPacketResult> {
  const signal = options?.signal;
  if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };
  let preflight: { compressed: boolean };
  try {
    preflight = await preflightPdfBytes(bytes, MAX_SECOND_OPINION_PDF_BYTES);
  } catch (error) {
    return { ok: false, error: mapPreflightError(error) };
  }
  if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };

  const structural = await inspectRawPdfStructure(bytes, preflight.compressed);
  if (!structural.ok) return structural;

  let task: PdfJsLoadingTaskLike | undefined;
  const onAbort = () => {
    void task?.destroy().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let rawFields: unknown = null;
  let title = "";
  try {
    const pdfjs = await (options?.loadPdfJs ?? loadDefaultPdfJs)();
    if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };
    task = pdfjs.getDocument({
      data: bytes.slice(),
      verbosity: 0,
      isEvalSupported: false,
      maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
      useWorkerFetch: false,
      disableFontFace: true,
      useSystemFonts: true,
      useWasm: false,
    });
    const pdf = await task.promise;
    if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };
    if (!Number.isSafeInteger(pdf.numPages) || pdf.numPages < 1) {
      return { ok: false, error: "invalid_or_encrypted_pdf" };
    }
    if (pdf.numPages > INGEST_MAX_PAGES) {
      return { ok: false, error: "too_large" };
    }
    const [fieldsResult, metadataResult] = await Promise.all([pdf.getFieldObjects(), pdf.getMetadata().catch(() => ({ info: undefined }))]);
    if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };
    rawFields = fieldsResult;
    title = extractPdfJsTitle(metadataResult);
  } catch {
    return { ok: false, error: "invalid_or_encrypted_pdf" };
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await task?.destroy().catch(() => undefined);
  }

  const indexed = indexPdfJsFieldObjects(rawFields, structural.fallback);
  if (!indexed.ok) return indexed;
  const found: FieldIndex = { ...indexed.index, used: new Set() };
  if (found.text.size === 0) return { ok: false, error: "flat_or_non_acroform" };

  const taxYear = resolvePacketTaxYear(title, options?.taxYear);
  if (taxYear === undefined) return { ok: false, error: "no_recognized_fields" };
  const federalSources = acroFormYearPipeline(taxYear).federalFormSources;
  const lazyStateSources = await loadLazySourcesForKeys(found.prefixes);
  if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };
  const packed = [
    ...federalSources.flatMap((source) => extractFormSource(found, source, copyPrefixes(found, source.key, source.copies))),
    ...lazyStateSources.flatMap((source) => extractFormSource(found, source, copyPrefixes(found, source.key, source.copies))),
    ...extractForm8949(found, copyPrefixes(found, "f8949", "sum")),
  ];
  const lines = packed.length > 0 ? packed : await extractStandaloneAsync(found, title, federalSources);
  if (signal?.aborted) return { ok: false, error: "invalid_or_encrypted_pdf" };
  if (lines.length === 0) return { ok: false, error: "no_recognized_fields" };
  const parsed = FiledPacketSchema.safeParse({ taxYear, lines });
  if (!parsed.success) return { ok: false, error: "no_recognized_fields" };
  const forms = new Set(lines.map((line) => line.state ?? line.form));
  const skippedFieldCount = [...found.text.keys()].filter((name) => !found.used.has(name)).length;
  return { ok: true, packet: parsed.data, extractedFormCount: forms.size, skippedFieldCount };
}
