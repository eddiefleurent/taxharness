import { sumSafeCents } from "./core/money.js";
import type { Filed1040LineKey, Filed1040Lines } from "./cross-check-1040.js";
import { isPriorYear1040Text } from "./prior-return-summary.js";

interface LinePattern {
  key: Filed1040LineKey;
  id: string;
  preferId?: string;
  preferLabel?: RegExp;
  label: RegExp;
  requiresLabel?: boolean;
  stopAt?: RegExp;
}

const QBI_LABEL = /\bqualified business income deduction\b/i;
const SCHEDULE_ONE_A_LABEL =
  /\badditional deductions?\b|\bschedule 1-?a deductions?\b|\bobbb deductions?\b|\badditional deductions? from schedule 1-?a\b/i;
const FORM_1040_TITLE = /\bform\s*1040(?:\s*-\s*sr)?\b|\bu\.?s\.?\s+individual income tax return\b/i;

const WRAPPED_QBI = /\bqualified business\b|\bqualified\s*$/i;
const WRAPPED_SCHEDULE_ONE_A = /\badditional deductions?\b|\badditional\s*$|\bschedule\s*1-?a\b/i;
const LABEL_REFERENCES =
  /\bschedule\s*1-?a\b(?:\s*,?\s*line\s*38\b)?|\bform\s*8995(?:-a)?\b|(?:\bform\(s\)\s*)?\bw-?2\b(?:\s*,?\s*box\s*1\b)?|\blines\s+\d+[a-z]?(?:(?:\s*,\s*(?:and\s+)?|\s+(?:and|through|to)\s+)\d+[a-z]?)+|(?<=[a-z0-9,.)]\s+)line\s+\d+[a-z]?\b/gi;
const REFERENCE_TAIL = /\b(?:form|schedule|line|box)\s*$/i;
const LIST_CONTINUATION_TAIL = /,\s*and\s*$/i;
const DOT_LEADER_TAIL = /\.[\s.]*\.\s*$|…\s*|_{2,}\s*$/;
const INLINE_LINE_CONTINUATION_TAIL =
  /(?:\bschedule\s*\d+(?:-[a-z0-9]+)?\s*,?|\bform\s*\d+(?:-[a-z0-9]+)?\s*,?|\b(?:from|than|subtract|if|and|or|to|through|enter|see|on|in|of|with|for))\s*$/i;
const INLINE_LINE_REF_START = /^[\s|*#>_-]*line\s+(\d{1,2}[a-z]?)(?!\s*:)(?=[\s.,)|]|$)/;
const PROSE_ANCHOR_PREFIX = /\b(?:line|lines|form|schedule|box)\s+$/i;
const NUMBERED_LINE_START = /^[\s|*#>_-]*(?:line\s*)?(\d{1,2}[a-z]?)(?=[\s|:.)]|$)(?![.,]\d)(?:\s*[a-z|:.)\d$-])/i;

const LINE_24_ADD_LABEL = /\badd\s+lines?\s+24a\s+and\s+24b\b/i;

const LINE_PATTERNS: readonly LinePattern[] = [
  { key: "line1aWagesCents", id: "1a", label: /\btotal amount from form\(s\) w-?2\b|\bw-?2 box 1 wages\b/i },
  { key: "line1zWagesCents", id: "1z", label: /add lines 1a through 1h|\btotal (?:amount of )?wages\b/i },
  { key: "line2bTaxableInterestCents", id: "2b", label: /\btaxable interest\b/i },
  { key: "line3bOrdinaryDividendsCents", id: "3b", label: /\bordinary dividends\b/i },
  { key: "line7CapitalGainLossCents", id: "7a?", label: /capital gain or \(?loss\)?/i },
  { key: "line9TotalIncomeCents", id: "9", label: /\bthis is your total income\b|\btotal income\b/i },
  { key: "line10AdjustmentsCents", id: "10", label: /\badjustments to income\b/i },
  { key: "line11AgiCents", id: "11[ab]?", label: /\badjusted gross income\b/i },
  { key: "line12DeductionCents", id: "12[a-e]?", label: /\bstandard (?:deduction|or itemized)\b/i },
  {
    key: "line12fNonItemizerCharitableCents",
    id: "12f",
    label: /\bcharitable contributions?(?:\s+deduction)?(?:\s+for\s+non-?itemizers?)?\b|\bnon-?itemizer charitable\b/i,
  },
  { key: "line13QbiDeductionCents", id: "13[ab]?", label: QBI_LABEL, requiresLabel: true, stopAt: WRAPPED_SCHEDULE_ONE_A },
  { key: "line13ScheduleOneADeductionCents", id: "13[ab]", label: SCHEDULE_ONE_A_LABEL, requiresLabel: true, stopAt: WRAPPED_QBI },
  { key: "line15TaxableIncomeCents", id: "15", label: /\btaxable income\b/i },
  { key: "line16TaxCents", id: "16", label: /\btax \(see instructions\)|^\W*(?:line\s*)?16\W+tax\b/i },
  {
    key: "line23OtherTaxesCents",
    id: "23",
    label: /\bother taxes, including self-employment\b|\b23\b\W{0,5}other taxes\b|^\W*other taxes\s*[:|]/i,
  },
  {
    key: "line24TotalTaxCents",
    id: "24c?",
    preferId: "24c",
    preferLabel: LINE_24_ADD_LABEL,
    label: /\bthis is your total tax\b|\btotal tax\b|\badd\s+lines?\s+24a\s+and\s+24b\b/i,
  },
  { key: "line25dWithholdingCents", id: "25d", label: /add lines 25a through 25c|\bfederal (?:income )?tax withheld\b/i },
  { key: "line33TotalPaymentsCents", id: "33", label: /\bthis is your total payments\b|\btotal payments\b/i },
  {
    key: "line34RefundCents",
    id: "34",
    label:
      /\bamount you overpaid\b|\boverpaid\b|\boverpayment\b|\bif\s+line\s+33\s+is\s+more\s+than\s+line\s+24[a-z]?\b|\bsubtract\s+line\s+24[a-z]?\s+from\s+line\s+33\b/i,
  },
  { key: "line37AmountOwedCents", id: "37", label: /\bamount you owe\b/i },
  { key: "line38PenaltyCents", id: "38", label: /\bestimated tax penalty\b/i },
];

const MAX_LINE_CHARS = 400;
const MAX_WINDOW_LINES = 3;
const MIN_LINES_WITHOUT_TITLE = 3;
const MAX_PARSED_LINES = 2_000;
const AMOUNT_SOURCE = String.raw`(?:\(\s*(?:\$\s*)?\d[\d,]*(?:\.\d{1,2})?\s*\)|(?:-\s*)?(?:\$\s*)?\d[\d,]*(?:\.\d{1,2})?|-0-)`;
const ANCHORED_AMOUNT = new RegExp(`^${AMOUNT_SOURCE}$`);
const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);

export function parseFiled1040Amount(raw: string): number | undefined {
  const token = raw.replace(/[\s$,*]/g, "");
  if (token === "-0-") return 0;
  const match = /^(\()?(-?)(\d+)(?:\.(\d{1,2}))?(\))?$/.exec(token);
  if (!match || Boolean(match[1]) !== Boolean(match[5]) || (match[1] && match[2])) return undefined;
  const magnitude = BigInt(match[3] ?? "0") * 100n + BigInt((match[4] ?? "").padEnd(2, "0") || "0");
  if (magnitude > MAX_SAFE_CENTS) return undefined;
  const cents = Number(magnitude) * (match[1] || match[2] ? -1 : 1);
  return sumSafeCents([cents]) === 0 ? 0 : cents;
}

interface TrailingAmount {
  token: string;
  start: number;
}

function trailingAmount(text: string): TrailingAmount | undefined {
  let end = text.length;
  while (end > 0) {
    const char = text[end - 1];
    if (char === undefined || !/[\s|*]/.test(char)) break;
    end -= 1;
  }
  if (end === 0) return undefined;
  let start = end;
  if (text.slice(Math.max(0, end - 3), end) === "-0-" && !/\d/.test(text[end - 1] ?? "")) {
    start = end - 3;
  } else if (text[end - 1] === ")") {
    start = end - 1;
    while (start > 0 && /[\d,.$\s]/.test(text[start - 1] ?? "")) start -= 1;
    if (start === 0 || text[start - 1] !== "(") return undefined;
    start -= 1;
  } else {
    if (!/\d/.test(text[end - 1] ?? "")) return undefined;
    let fracStart = end;
    while (fracStart > 0 && /\d/.test(text[fracStart - 1] ?? "")) fracStart -= 1;
    const centsDigit = text[fracStart - 2];
    if (fracStart > 1 && end - fracStart <= 2 && text[fracStart - 1] === "." && centsDigit !== undefined && /\d/.test(centsDigit)) {
      start = fracStart - 1;
    } else {
      start = end;
    }
    while (start > 0) {
      const digit = text[start - 1];
      if (digit === undefined || !/[\d,]/.test(digit)) break;
      start -= 1;
    }
    let cursor = start - 1;
    while (cursor >= 0) {
      const gap = text[cursor];
      if (gap === undefined || !/\s/.test(gap)) break;
      cursor -= 1;
    }
    if (cursor >= 0 && text[cursor] === "$") {
      start = cursor;
      cursor -= 1;
      while (cursor >= 0) {
        const gap = text[cursor];
        if (gap === undefined || !/\s/.test(gap)) break;
        cursor -= 1;
      }
      if (cursor >= 0 && text[cursor] === "-") start = cursor;
    } else if (cursor >= 0 && text[cursor] === "-") {
      start = cursor;
    }
  }
  if (start < 0 || start >= end) return undefined;
  const token = text.slice(start, end);
  if (!ANCHORED_AMOUNT.test(token)) return undefined;
  const boundary = text[start - 1];
  if (start > 0 && (boundary === undefined || !/[\s:|.$(]/.test(boundary))) return undefined;
  return { token, start };
}

interface CompiledPattern extends LinePattern {
  anchored: RegExp;
  matchesId: RegExp;
  matchesBoxToken: RegExp;
  startsWithWord: RegExp;
  startsWithId: RegExp;
  preferred?: CompiledPattern;
}

function compile(pattern: LinePattern): CompiledPattern {
  const lead = String.raw`^[\s|*#>_-]*`;
  const { preferId, ...rest } = pattern;
  const boxDigits = pattern.id.replace(/\D.*$/, "");
  return {
    ...pattern,
    anchored: new RegExp(String.raw`(?<=^|[^\w.])${pattern.id}[\s.|:*$]*$`, "i"),
    matchesId: new RegExp(`^(?:${pattern.id})$`, "i"),
    matchesBoxToken: new RegExp(`^(?:${pattern.id}|${boxDigits})$`, "i"),
    startsWithWord: new RegExp(String.raw`${lead}line\s*${pattern.id}\b[^\d]*$`, "i"),
    startsWithId: new RegExp(String.raw`${lead}${pattern.id}\b[^\d]*$`, "i"),
    ...(preferId !== undefined && { preferred: compile({ ...rest, id: preferId }) }),
  };
}

const COMPILED_PATTERNS: readonly CompiledPattern[] = LINE_PATTERNS.map(compile);

function amountFromLine(text: string, anchored: RegExp): number | undefined {
  const tail = trailingAmount(text);
  if (!tail) return undefined;
  const before = text.slice(0, tail.start);
  const match = anchored.exec(before);
  if (!match) return undefined;
  if (PROSE_ANCHOR_PREFIX.test(before.slice(0, match.index))) return undefined;
  return parseFiled1040Amount(tail.token);
}

function isCued(text: string, tail: TrailingAmount): boolean {
  return /[$.,()-]/.test(tail.token) || /[:|]/.test(text.slice(0, tail.start + 1)) || tail.token.replace(/\D/g, "").length >= 3;
}

function isTerminalBoxMarker(before: string, tail: TrailingAmount, compiled: CompiledPattern): boolean {
  if (!/^\d+$/.test(tail.token)) return false;
  return DOT_LEADER_TAIL.test(before) && compiled.matchesBoxToken.test(tail.token);
}

function startsAsLine(text: string, tail: TrailingAmount, prefix: RegExp, compiled: CompiledPattern): boolean {
  const before = text.slice(0, tail.start);
  if (REFERENCE_TAIL.test(before) || LIST_CONTINUATION_TAIL.test(before)) return false;
  if (isTerminalBoxMarker(before, tail, compiled)) return false;
  if (prefix.test(before)) return true;
  return prefix.test(before.replace(LABEL_REFERENCES, ""));
}

function explicitLineAmount(text: string, compiled: CompiledPattern): number | undefined {
  const tail = trailingAmount(text);
  if (!tail) return undefined;
  if (startsAsLine(text, tail, compiled.startsWithWord, compiled) && (!compiled.requiresLabel || compiled.label.test(text)))
    return parseFiled1040Amount(tail.token);
  if (compiled.label.test(text) && startsAsLine(text, tail, compiled.startsWithId, compiled)) return parseFiled1040Amount(tail.token);
  return undefined;
}

function labelOnlyAmount(line: string, compiled: CompiledPattern): number | undefined {
  const tail = trailingAmount(line);
  if (!tail) return undefined;
  const before = line.slice(0, tail.start);
  if (REFERENCE_TAIL.test(before) || LIST_CONTINUATION_TAIL.test(before)) return undefined;
  if (isTerminalBoxMarker(before, tail, compiled)) return undefined;
  return isCued(line, tail) ? parseFiled1040Amount(tail.token) : undefined;
}

function startsOtherLine(prevLine: string, nextLine: string, compiled: CompiledPattern): boolean {
  if (REFERENCE_TAIL.test(prevLine)) return false;
  if (INLINE_LINE_CONTINUATION_TAIL.test(prevLine) && INLINE_LINE_REF_START.test(nextLine)) return false;
  const match = NUMBERED_LINE_START.exec(nextLine);
  const id = match?.[1];
  return id !== undefined && !compiled.matchesId.test(id);
}

function findMatchedLine(lines: readonly string[], compiled: CompiledPattern): number | undefined {
  for (let index = 0; index < lines.length; index++) {
    const lineText = lines[index];
    if (lineText === undefined) throw new Error("Filed 1040 line is missing");
    const explicit = explicitLineAmount(lineText, compiled);
    if (explicit !== undefined) return explicit;
    if (!compiled.label.test(lineText)) continue;
    for (let width = 1; width <= MAX_WINDOW_LINES && index + width <= lines.length; width++) {
      if (width > 1) {
        const prevLine = lines[index + width - 2] ?? "";
        const nextLine = lines[index + width - 1] ?? "";
        if (startsOtherLine(prevLine, nextLine, compiled)) break;
        if (compiled.stopAt?.test(lines.slice(index + 1, index + width).join(" "))) break;
      }
      const window = lines
        .slice(index, index + width)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      const value = amountFromLine(window, compiled.anchored);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function findLabelOnly(lines: readonly string[], test: RegExp, compiled: CompiledPattern): number | undefined {
  for (const line of lines) {
    if (!test.test(line)) continue;
    const value = labelOnlyAmount(line, compiled);
    if (value !== undefined) return value;
  }
  return undefined;
}

function findLine(lines: readonly string[], compiled: CompiledPattern): number | undefined {
  const matched = (compiled.preferred && findMatchedLine(lines, compiled.preferred)) ?? findMatchedLine(lines, compiled);
  if (matched !== undefined) return matched;
  return (
    (compiled.preferLabel && findLabelOnly(lines, compiled.preferLabel, compiled.preferred ?? compiled)) ??
    findLabelOnly(lines, compiled.label, compiled)
  );
}

function detectTaxYear(text: string): number | undefined {
  const patterns = [
    /\bjan(?:uary|\.)?\s*1\s*[-–—]\s*dec(?:ember|\.)?\s*31,?\s*(20[12]\d)\b/i,
    /\bform\s*1040(?:\s*-\s*sr)?\b[^\n]{0,80}?\b(20[12]\d)\b/i,
    /\b(20[12]\d)\b[^\n]{0,40}\bform\s*1040\b/i,
  ];
  for (const pattern of patterns) {
    const year = pattern.exec(text)?.[1];
    if (year) return Number(year);
  }
  return undefined;
}

function isExplicitLineSnippet(lines: readonly string[]): boolean {
  const filled = lines.filter((line) => line.trim() !== "");
  return filled.every((line) => {
    const tail = trailingAmount(line);
    if (!tail) return false;
    const before = line.slice(0, tail.start);
    return COMPILED_PATTERNS.some((pattern) => startsAsLine(line, tail, pattern.startsWithWord, pattern) && pattern.label.test(before));
  });
}

export function parseFiled1040LinesFromText(text: string): Filed1040Lines {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\*\*/g, "").replace(/\u00A0/g, " "))
    .filter((line) => line.length <= MAX_LINE_CHARS)
    .slice(0, MAX_PARSED_LINES);
  const found: Filed1040Lines = {};
  let count = 0;
  for (const pattern of COMPILED_PATTERNS) {
    const value = findLine(lines, pattern);
    if (value === undefined) continue;
    found[pattern.key] = value;
    count++;
  }
  if (
    count < MIN_LINES_WITHOUT_TITLE &&
    !isPriorYear1040Text(text) &&
    !isExplicitLineSnippet(lines) &&
    !(FORM_1040_TITLE.test(text) && count > 0)
  )
    return {};
  const taxYear = detectTaxYear(text);
  return taxYear === undefined ? found : { taxYear, ...found };
}
