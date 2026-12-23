import { US_STATE_CODES } from "../tax/core/schemas.js";
import {
  type CarryoverCitation,
  type CarryoverCitationField,
  FiledLineEvidenceSchema,
  type FiledPacketDraft,
  FiledPacketDraftSchema,
} from "../tax/index.js";
import * as prompts from "./filed-return-prompts.js";
import {
  type FiledReturnWire,
  type FiledReturnWireCarryover,
  type FiledReturnWireLine,
  parseFiledReturnJudge,
  parseFiledReturnWire,
} from "./filed-return-schema.js";
import { type ExtractorConfig, rethrowGatewayRedirect } from "./gateway.js";
import { buildNativeExtractorRequestBody, type NativePdfModels } from "./native-pdf/native-pdf.js";
import { parseMoneyToCents } from "./native-pdf/native-pdf-money.js";
import { nativeReturnBudget, transcribe } from "./native-pdf/native-pdf-transport.js";
import type { CallStage, CallTelemetry } from "./telemetry.js";

type Legibility = "clear" | "degraded" | "illegible";
interface Reading {
  key: string;
  page: number;
  label: string;
  printed: string | undefined;
  legibility: Legibility;
  line?: FiledReturnWireLine;
  carry?: FiledReturnWireCarryover;
}
type ReadMap = Map<string, Reading | "ambiguous">;
interface Resolved {
  reading: Reading;
  cents: number;
  legibility: "clear" | "degraded";
}

interface FiledReturnExtractOptions {
  pdfUrl: string;
  pageCount: number;
  models: NativePdfModels;
  extractor: ExtractorConfig;
  maxCostUsd?: number;
}

function requestBody(pdfUrl: string, system: string, prompt: string, model: string): Record<string, unknown> {
  const file = { type: "file", file: { filename: "filed-return.pdf", file_data: pdfUrl } };
  const messages = [
    { role: "system", content: system },
    { role: "user", content: [{ type: "text", text: prompt }, file] },
  ];
  return { ...buildNativeExtractorRequestBody(pdfUrl, prompt, model), max_tokens: 16384, messages };
}

const LINE_NUMBER = /^(?:[A-L]\.[a-h]|\d{1,3}[a-z]{0,2}(?:\.\d{1,2})?)$/i;
const LINE_PREFIX = /^(?:line|ln)\.?\s*/i;
const MIN_ORIGIN_YEAR = 1980;
const MAX_ORIGIN_YEAR = 2100;
const MAX_FTC_VINTAGES = 32;
const MAX_CHARITY_VINTAGES = 64;
const MAX_DRAFT_LINES = 500;
const MAX_DRAFT_WARNINGS = 64;

function normalizeLineNumber(raw: string): string | undefined {
  const normalized = raw.trim().replace(LINE_PREFIX, "").trim();
  return LINE_NUMBER.test(normalized) ? normalized : undefined;
}

function isValidOriginYear(year: number | undefined): year is number {
  return year !== undefined && Number.isInteger(year) && year >= MIN_ORIGIN_YEAR && year <= MAX_ORIGIN_YEAR;
}

function readings(wire: FiledReturnWire | undefined): { map: ReadMap; skippedLines: number } {
  const map: ReadMap = new Map();
  let skippedLines = 0;
  const add = (reading: Reading) => map.set(reading.key, map.has(reading.key) ? "ambiguous" : reading);
  for (const line of wire?.lines ?? []) {
    const normalized = normalizeLineNumber(line.line);
    if (!normalized) {
      skippedLines += 1;
      continue;
    }
    const canonical = normalized === line.line ? line : { ...line, line: normalized };
    const key = JSON.stringify(["line", canonical.form, canonical.state ?? "", canonical.line]);
    add({
      key,
      page: canonical.page,
      label: canonical.printedLabel,
      printed: canonical.printedAmount,
      legibility: canonical.legibility,
      line: canonical,
    });
  }
  for (const carry of wire?.carryovers ?? []) {
    const key = JSON.stringify(["carry", carry.kind, carry.basket ?? "", carry.charityKind ?? "", carry.originYear ?? ""]);
    add({ key, page: carry.page, label: carry.printedLabel, printed: carry.printedAmount, legibility: carry.legibility, carry });
  }
  return { map, skippedLines };
}

const WHOLE_DOLLAR_POINT = /(\d)\.(\)?)$/;

function centsOf(printed: string | undefined, legibility: Legibility): number | undefined {
  if (printed === undefined || legibility === "illegible") return undefined;
  const parsed = parseMoneyToCents(printed.trim().replace(WHOLE_DOLLAR_POINT, "$1$2"));
  return parsed.ok ? parsed.cents : undefined;
}

function worst(a: Legibility, b: Legibility): "clear" | "degraded" {
  return a === "clear" && b === "clear" ? "clear" : "degraded";
}

function compare(a: ReadMap, b: ReadMap, single: boolean) {
  const agreed = new Map<string, Resolved>();
  const disputed = new Map<string, Reading[]>();
  let ambiguous = 0;
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const left = a.get(key);
    const right = b.get(key);
    const sides = [left, right].filter((r): r is Reading => r !== undefined && r !== "ambiguous");
    const first = sides[0];
    if (!first) {
      ambiguous += 1;
      continue;
    }
    const blank = sides.every((r) => r.printed === undefined && r.legibility !== "illegible");
    if (blank && left !== "ambiguous" && right !== "ambiguous") continue;
    const leftCents = left && left !== "ambiguous" ? centsOf(left.printed, left.legibility) : undefined;
    const rightCents = right && right !== "ambiguous" ? centsOf(right.printed, right.legibility) : undefined;
    if (!single && left && right && left !== "ambiguous" && right !== "ambiguous" && leftCents !== undefined && leftCents === rightCents)
      agreed.set(key, { reading: left, cents: leftCents, legibility: worst(left.legibility, right.legibility) });
    else disputed.set(key, sides);
  }
  return { agreed, disputed, ambiguous };
}

async function judge(
  options: FiledReturnExtractOptions,
  disputed: Map<string, Reading[]>,
  telemetry: CallTelemetry[],
  budget: ReturnType<typeof nativeReturnBudget>,
) {
  const resolved = new Map<string, Resolved>();
  if (!disputed.size || !budget.available()) return resolved;
  const list = [...disputed].flatMap(([key, sides]) => (sides[0] ? [{ key, page: sides[0].page, label: sides[0].label }] : []));
  const model = options.models.escalation;
  const body = requestBody(options.pdfUrl, prompts.FILED_RETURN_JUDGE_SYSTEM_PROMPT, prompts.buildFiledReturnJudgePrompt(list), model);
  const call = await transcribe(body, model, "escalation", options.extractor, parseFiledReturnJudge);
  telemetry.push(call.telemetry);
  budget.charge(call.telemetry);
  options.extractor.signal?.throwIfAborted();
  if (call.telemetry.error === "gateway_redirect") rethrowGatewayRedirect({ code: "UnexpectedRedirect" }, options.extractor.redirectFence);
  for (const reading of call.result?.readings ?? []) {
    const sides = disputed.get(reading.key);
    const cents = centsOf(reading.printedAmount, reading.legibility);
    if (!sides || cents === undefined) continue;
    const match = sides.find((side) => centsOf(side.printed, side.legibility) === cents);
    if (match) resolved.set(reading.key, { reading: match, cents, legibility: "degraded" });
  }
  return resolved;
}

function evidence(reading: Reading, legibility: "clear" | "degraded", fallback: string) {
  const base = { page: reading.page, legibility, sourceKind: "byok_pdf" as const };
  const parsed = FiledLineEvidenceSchema.safeParse({ ...base, printedLabel: reading.label });
  return parsed.success ? parsed.data : { ...base, printedLabel: fallback };
}

const LOSS_KINDS: Partial<Record<FiledReturnWireCarryover["kind"], CarryoverCitationField>> = {
  shortTermLossCarryforward: "shortTermLossCarryforwardCents",
  longTermLossCarryforward: "longTermLossCarryforwardCents",
  passiveLossCarryforward: "passiveLossCarryforwardCents",
  nolPre2018Carryforward: "nolPre2018CarryforwardCents",
  nolPost2017Carryforward: "nolPost2017CarryforwardCents",
  qbiLossCarryforward: "qbiLossCarryforwardCents",
  qbiSstbLossCarryforward: "qbiSstbLossCarryforwardCents",
};
const BALANCE_KINDS: Partial<Record<FiledReturnWireCarryover["kind"], CarryoverCitationField>> = {
  amtCreditCarryforward: "amtCreditCarryforwardCents",
  primaryIraBasis: "primaryIraBasisCents",
  spouseIraBasis: "spouseIraBasisCents",
};

function carryovers(resolved: Resolved[], filingStatus: FiledReturnWire["filingStatus"], topWarnings: string[], detailWarnings: string[]) {
  const out: Record<string, unknown> = {};
  const safeHarbor: Record<string, unknown> = {};
  const ftc: unknown[] = [];
  const charity: unknown[] = [];
  const citations: CarryoverCitation[] = [];
  let ftcTruncated = false;
  let charityTruncated = false;
  for (const { reading, cents, legibility } of resolved) {
    const carry = reading.carry;
    if (!carry) continue;
    const loss = LOSS_KINDS[carry.kind];
    const balance = BALANCE_KINDS[carry.kind];
    const originYear = carry.originYear === undefined ? undefined : Number(carry.originYear);
    const cite = (citation: Omit<CarryoverCitation, "evidence">) =>
      citations.push({ ...citation, evidence: evidence(reading, legibility, `Carryover: ${carry.kind}`) });
    if (loss) {
      out[loss] = Math.abs(cents);
      cite({ field: loss });
    } else if (balance && cents >= 0) {
      out[balance] = cents;
      cite({ field: balance });
    } else if (carry.kind === "priorYearAgi") {
      safeHarbor.priorYearAgiCents = cents;
      cite({ field: "priorYearAgiCents" });
    } else if (carry.kind === "priorYearTax" && cents >= 0) {
      safeHarbor.priorYearTaxCents = cents;
      cite({ field: "priorYearTaxCents" });
    } else if (carry.kind === "foreignTaxCreditVintage" && carry.basket && isValidOriginYear(originYear) && cents >= 0) {
      if (ftc.length >= MAX_FTC_VINTAGES) ftcTruncated = true;
      else {
        ftc.push({ basket: carry.basket, originYear, amountCents: cents });
        cite({ field: "foreignTaxCreditVintages", originYear, basket: carry.basket });
      }
    } else if (carry.kind === "charitableVintage" && carry.charityKind && isValidOriginYear(originYear) && cents >= 0) {
      if (charity.length >= MAX_CHARITY_VINTAGES) charityTruncated = true;
      else {
        charity.push({ kind: carry.charityKind, originYear, amountCents: cents });
        cite({ field: "charitableVintages", originYear, charityKind: carry.charityKind });
      }
    } else if (
      (carry.kind === "foreignTaxCreditVintage" || carry.kind === "charitableVintage") &&
      originYear !== undefined &&
      !isValidOriginYear(originYear)
    ) {
      detailWarnings.push(
        `Page ${reading.page}: a carryover origin year (${originYear}) is out of range and was left out. Enter it yourself if it applies.`,
      );
    } else detailWarnings.push(`Page ${reading.page}: a carryover figure could not be classified. Enter it yourself if it applies.`);
  }
  if (ftcTruncated)
    topWarnings.push(
      "More than 32 foreign tax credit carryovers were extracted; extra entries were left out. Enter any missing carryovers yourself.",
    );
  if (charityTruncated)
    topWarnings.push(
      "More than 64 charitable carryovers were extracted; extra entries were left out. Enter any missing carryovers yourself.",
    );
  if (filingStatus && Object.keys(safeHarbor).length) safeHarbor.priorYearFilingStatus = filingStatus;
  if (Object.keys(safeHarbor).length) out.safeHarbor = safeHarbor;
  if (ftc.length) out.foreignTaxCreditVintages = ftc;
  if (charity.length) out.charitableVintages = charity;
  if (citations.length) out.citations = citations.slice(0, 128);
  return Object.keys(out).length ? out : undefined;
}

interface DraftMeta {
  ambiguous: number;
  totalReadFailure: boolean;
  truncated: boolean;
  skippedLines: number;
}

function unreadablePagesWarning(pages: readonly number[]): string {
  const shown = pages.length > 20 ? `${pages.slice(0, 20).join(", ")} and ${pages.length - 20} more` : pages.join(", ");
  return `Pages ${shown} could not be read. Missing pages are not treated as zero.`;
}

function buildDraft(
  a: FiledReturnWire | undefined,
  b: FiledReturnWire | undefined,
  resolved: Resolved[],
  unresolved: Reading[],
  meta: DraftMeta,
) {
  const topWarnings: string[] = [];
  const detailWarnings: string[] = [];
  if (meta.truncated) topWarnings.push("A filed-return response was truncated. Check for missing amounts.");
  if (a?.needs_escalation || b?.needs_escalation)
    topWarnings.push("A reader flagged poor legibility. Verify the filed return against the original.");
  if (meta.totalReadFailure) topWarnings.push("The filed return could not be read. No amounts were extracted.");
  if (meta.ambiguous > 0)
    topWarnings.push("Some lines appear more than once with different amounts and were left out. Enter them yourself.");
  if (meta.skippedLines > 0)
    topWarnings.push(
      `${meta.skippedLines} extracted line${meta.skippedLines === 1 ? "" : "s"} had an unrecognized line number and ${meta.skippedLines === 1 ? "was" : "were"} left out. Enter them yourself if you need them.`,
    );
  const lines = [];
  let linesTruncated = false;
  for (const { reading, cents, legibility } of resolved) {
    const line = reading.line;
    if (!line) continue;
    const isState = line.form === "State";
    const state = US_STATE_CODES.find((code) => code === line.state);
    if (isState && !state) {
      detailWarnings.push(`Page ${reading.page}: a state line has no readable state code and was left out.`);
      continue;
    }
    if (lines.length >= MAX_DRAFT_LINES) {
      linesTruncated = true;
      continue;
    }
    const name = `${line.form} line ${line.line}`;
    lines.push({
      form: line.form,
      line: line.line,
      ...(isState && { state }),
      amountCents: cents,
      evidence: evidence(reading, legibility, name),
    });
  }
  if (linesTruncated)
    topWarnings.push("More than 500 lines were extracted; extra lines were left out. Review and enter any missing lines yourself.");
  for (const reading of unresolved)
    detailWarnings.push(
      reading.line
        ? `Page ${reading.page}: ${reading.line.form} line ${reading.line.line} could not be read consistently. Enter it yourself if you need it.`
        : `Page ${reading.page}: a carryover figure could not be read consistently. Enter it yourself if you need it.`,
    );
  const rawYear = a?.taxYear !== undefined && a.taxYear === b?.taxYear ? Number(a.taxYear) : undefined;
  const year = rawYear !== undefined && rawYear >= 2000 && rawYear <= 2100 ? rawYear : undefined;
  if (year === undefined) topWarnings.push("The printed tax year could not be confirmed. Enter it before comparing.");
  const status = a?.filingStatus === b?.filingStatus ? a?.filingStatus : undefined;
  if (!status && (a?.filingStatus || b?.filingStatus)) topWarnings.push("The printed filing status could not be confirmed.");
  const pages = [...new Set([...(a?.unreadablePages ?? []), ...(b?.unreadablePages ?? [])])].sort((x, y) => x - y);
  if (pages.length) topWarnings.push(unreadablePagesWarning(pages));
  const carry = carryovers(resolved, status, topWarnings, detailWarnings);
  if (topWarnings.length + detailWarnings.length > MAX_DRAFT_WARNINGS)
    topWarnings.push("Additional review warnings were omitted. Check all entries against the original.");
  return FiledPacketDraftSchema.parse({
    ...(year !== undefined && { taxYear: year }),
    confirmed: false,
    lines,
    ...(carry && { carryovers: carry }),
    ...(pages.length && { omittedPages: pages }),
    warnings: [...topWarnings, ...detailWarnings].slice(0, MAX_DRAFT_WARNINGS),
  });
}

export async function extractFiledReturn(
  options: FiledReturnExtractOptions,
): Promise<{ draft: FiledPacketDraft; telemetry: CallTelemetry[] }> {
  const redirectFence = options.extractor.redirectFence ?? { failed: false };
  const extractor: ExtractorConfig = { ...options.extractor, redirectFence };
  const telemetry: CallTelemetry[] = [];
  const budget = nativeReturnBudget(options.maxCostUsd);
  const prompt = prompts.buildFiledReturnUserPrompt(options.pageCount);
  const read = async (model: string, stage: CallStage) => {
    const call = await transcribe(
      requestBody(options.pdfUrl, prompts.FILED_RETURN_SYSTEM_PROMPT, prompt, model),
      model,
      stage,
      extractor,
      parseFiledReturnWire,
    );
    extractor.signal?.throwIfAborted();
    if (call.telemetry.error === "gateway_redirect") rethrowGatewayRedirect({ code: "UnexpectedRedirect" }, redirectFence);
    return call;
  };
  const [aSettled, bSettled] = await Promise.allSettled([
    read(options.models.extractorA, "extract_a"),
    read(options.models.extractorB, "extract_b"),
  ]);
  if (aSettled.status === "rejected") throw aSettled.reason;
  if (bSettled.status === "rejected") throw bSettled.reason;
  const a = aSettled.value;
  const b = bSettled.value;
  for (const call of [a, b]) {
    telemetry.push(call.telemetry);
    budget.charge(call.telemetry);
  }
  const single = !a.result || !b.result;
  const readA = readings(a.result);
  const readB = readings(b.result);
  const { agreed, disputed, ambiguous } = compare(readA.map, readB.map, single);
  const judged = await judge({ ...options, extractor }, disputed, telemetry, budget);
  const unresolved = [...disputed].flatMap(([key, sides]) => (judged.has(key) || !sides[0] ? [] : [sides[0]]));
  const draft = buildDraft(a.result, b.result, [...agreed.values(), ...judged.values()], unresolved, {
    ambiguous,
    truncated: telemetry.some((call) => call.error === "truncated"),
    totalReadFailure: !a.result && !b.result,
    skippedLines: Math.max(readA.skippedLines, readB.skippedLines),
  });
  return { draft, telemetry };
}
