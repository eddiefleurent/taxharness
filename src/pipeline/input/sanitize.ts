import { isCallerLabelKey, STATIC_DIAGNOSTIC_MESSAGES } from "../../redaction/diagnostic-catalog.js";
import { redactUnmaskedTins } from "../../redaction/tax-ids.js";
import { W2_STATE_POSTAL_CODES } from "../../tax/core/schemas.js";

const EMAIL_PATTERN = /[\p{L}\p{N}_.%+'-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}[\p{L}\p{N}]{2,24}/gu;

const MAX_COLLECTED_LABELS = 256;
const MAX_COLLECT_NODES = 20_000;
const MAX_SHORT_LABEL_LENGTH = 128;
const MAX_LONG_LABEL_LENGTH = 1_024;
const MAX_CHUNKS_PER_LABEL = 4;
const MAX_TOTAL_LABEL_CHARS = 32_768;
const MAX_SANITIZED_ISSUES = 50;
const MAX_SANITIZED_DIAGNOSTICS = 200;

export interface SanitizedDiagnostic {
  code: string;
  message: string;
  confirmable?: boolean;
  confirmLabel?: string;
}

const NON_PII_STATUTORY_LABELS: ReadonlySet<string> = new Set([
  "u.s. treasury",
  "us treasury",
  "united states treasury",
  "u.s. department of the treasury",
  "us department of the treasury",
  "department of the treasury",
  "treasury",
  "treasury direct",
  "treasurydirect",
  "u.s. treasury direct",
  "us treasury direct",
  "u.s. obligations",
  "us obligations",
  "u.s. obligation",
  "us obligation",
  "u.s. government obligations",
  "us government obligations",
  "u.s. government obligation",
  "us government obligation",
  "u.s. government",
  "us government",
  "united states government",
  "social security",
  "social security administration",
  "ssa",
  "internal revenue service",
  "irs",
]);

const SHORT_ENGLISH_WORDS = "a am an as at be by do go he hi i if in is it me my no of oh ok on or so to up us we".split(" ");

const NON_IDENTIFYING_SHORT_LABELS: ReadonlySet<string> = new Set([
  ...SHORT_ENGLISH_WORDS,
  ...W2_STATE_POSTAL_CODES.map((code) => code.toLowerCase()),
]);

const PERSON_NAME_KEYS: ReadonlySet<string> = new Set(["firstName", "lastName", "name", "recipientName", "debtorName"]);

function isNonIdentifyingShortLabel(label: string): boolean {
  return NON_IDENTIFYING_SHORT_LABELS.has(label.trim().toLowerCase());
}

function isStatutoryPublicLabel(label: string): boolean {
  return NON_PII_STATUTORY_LABELS.has(label.trim().toLowerCase().replace(/\s+/g, " "));
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedLabelParts(label: string): string[] {
  if (label.length <= MAX_LONG_LABEL_LENGTH) return [label];
  const parts: string[] = [];
  const headLimit = (MAX_CHUNKS_PER_LABEL - 1) * MAX_LONG_LABEL_LENGTH;
  for (let offset = 0; offset < Math.min(label.length, headLimit); offset += MAX_LONG_LABEL_LENGTH) {
    parts.push(label.slice(offset, offset + MAX_LONG_LABEL_LENGTH));
  }
  const tail = label.slice(-MAX_LONG_LABEL_LENGTH);
  if (tail.length >= 2) parts.push(tail);
  return parts;
}

type LabelQueueItem = { kind: "record"; value: Record<string, unknown> } | { kind: "array"; items: readonly unknown[]; index: number };

const PRIORITY_LABEL_KEYS: ReadonlySet<string> = new Set([
  "accountId",
  "accountNumber",
  "ssn",
  "ein",
  "qualifyingVehicleVin",
  "broker",
  "employer",
  "payer",
  "institution",
  "firstName",
  "lastName",
  "recipientName",
  "payerName",
  "lenderName",
  "address",
]);

function addLabelBounded(raw: string, out: Set<string>, budget: { chars: number }): void {
  const trimmed = raw.trim();
  if (trimmed.length < 2 || isStatutoryPublicLabel(trimmed)) return;
  for (const part of boundedLabelParts(trimmed)) {
    if (out.size >= MAX_COLLECTED_LABELS) return;
    if (out.has(part)) continue;
    if (budget.chars + part.length > MAX_TOTAL_LABEL_CHARS) continue;
    out.add(part);
    budget.chars += part.length;
  }
}

function visitRecord(
  record: Record<string, unknown>,
  queue: LabelQueueItem[],
  priority: Set<string>,
  priorityBudget: { chars: number },
  secondary: Set<string>,
  secondaryBudget: { chars: number },
  excludeKeys?: ReadonlySet<string>,
): void {
  for (const [key, entry] of Object.entries(record)) {
    if (isCallerLabelKey(key) && typeof entry === "string") {
      if (excludeKeys?.has(key)) continue;
      if (!PERSON_NAME_KEYS.has(key) && isNonIdentifyingShortLabel(entry)) continue;
      if (PRIORITY_LABEL_KEYS.has(key)) addLabelBounded(entry, priority, priorityBudget);
      else addLabelBounded(entry, secondary, secondaryBudget);
    } else if (Array.isArray(entry)) {
      if (entry.length > 0) queue.push({ kind: "array", items: entry, index: 0 });
    } else if (isRecordValue(entry)) {
      queue.push({ kind: "record", value: entry });
    }
  }
}

export function collectCallerLabels(value: unknown, out: Set<string>, excludeKeys?: ReadonlySet<string>): void {
  const queue: LabelQueueItem[] = [];
  if (Array.isArray(value)) {
    if (value.length > 0) queue.push({ kind: "array", items: value, index: 0 });
  } else if (isRecordValue(value)) {
    queue.push({ kind: "record", value });
  }
  const priority = new Set<string>();
  const secondary = new Set<string>();
  const priorityBudget = { chars: 0 };
  const secondaryBudget = { chars: 0 };
  let head = 0;
  let nodes = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current === undefined) break;
    nodes += 1;
    if (nodes > MAX_COLLECT_NODES || priority.size >= MAX_COLLECTED_LABELS) break;
    if (current.kind === "record") {
      visitRecord(current.value, queue, priority, priorityBudget, secondary, secondaryBudget, excludeKeys);
      continue;
    }
    const entry = current.items[current.index];
    if (current.index + 1 < current.items.length) {
      queue.push({ kind: "array", items: current.items, index: current.index + 1 });
    }
    if (Array.isArray(entry)) {
      if (entry.length > 0) queue.push({ kind: "array", items: entry, index: 0 });
    } else if (isRecordValue(entry)) {
      visitRecord(entry, queue, priority, priorityBudget, secondary, secondaryBudget, excludeKeys);
    }
  }
  const budget = { chars: 0 };
  for (const existing of out) budget.chars += existing.length;
  for (const label of priority) addLabelBounded(label, out, budget);
  for (const label of secondary) addLabelBounded(label, out, budget);
}

export interface ComplexityLimits {
  maxDepth?: number;
  maxNodes?: number;
  maxArrayLength?: number;
}

export function exceedsComplexityLimits(value: unknown, limits?: ComplexityLimits): boolean {
  const maxDepth = limits?.maxDepth ?? 24;
  const maxNodes = limits?.maxNodes ?? 20_000;
  const maxArrayLength = limits?.maxArrayLength ?? 2_500;
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    nodes += 1;
    if (nodes > maxNodes || current.depth > maxDepth) return true;
    if (Array.isArray(current.value)) {
      if (current.value.length > maxArrayLength) return true;
      for (const item of current.value) stack.push({ value: item, depth: current.depth + 1 });
      continue;
    }
    if (!isRecordValue(current.value)) continue;
    for (const entry of Object.values(current.value)) stack.push({ value: entry, depth: current.depth + 1 });
  }
  return false;
}

export function hasOversizedArray(value: unknown, maxLength: number, maxNodes: number = MAX_COLLECT_NODES): boolean {
  const stack: unknown[] = [value];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    nodes += 1;
    if (nodes > maxNodes) return true;
    if (Array.isArray(current)) {
      if (current.length > maxLength) return true;
      for (const item of current) {
        if (typeof item === "object" && item !== null) stack.push(item);
      }
      continue;
    }
    if (!isRecordValue(current)) continue;
    for (const entry of Object.values(current)) {
      if (typeof entry === "object" && entry !== null) stack.push(entry);
    }
  }
  return false;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function wholeWordPattern(labels: readonly string[], flags: "giu" | "gu"): RegExp | null {
  if (labels.length === 0) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${labels.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`, flags);
}

export function createDiagnosticSanitizer(labels: readonly string[]): (message: string) => string {
  const expanded = new Set<string>();
  for (const label of labels) {
    if (label.length === 0 || isStatutoryPublicLabel(label)) continue;
    for (const part of boundedLabelParts(label)) {
      expanded.add(isNonIdentifyingShortLabel(part) ? part.trim() : part);
    }
  }
  const unique: string[] = [];
  let totalChars = 0;
  for (const label of [...expanded].sort((a, b) => b.length - a.length)) {
    if (unique.length >= MAX_COLLECTED_LABELS) break;
    if (totalChars + label.length > MAX_TOTAL_LABEL_CHARS) continue;
    unique.push(label);
    totalChars += label.length;
  }
  const longLabels = unique.filter((label) => label.length > MAX_SHORT_LABEL_LENGTH);
  const shortLabels = unique.filter((label) => label.length <= MAX_SHORT_LABEL_LENGTH);
  const longPattern = longLabels.length > 0 ? new RegExp(longLabels.map(escapeRegExp).join("|"), "giu") : null;
  const patterns = [
    longPattern,
    wholeWordPattern(
      shortLabels.filter((label) => !isNonIdentifyingShortLabel(label)),
      "giu",
    ),
    wholeWordPattern(shortLabels.filter(isNonIdentifyingShortLabel), "gu"),
  ];
  return (message: string): string => {
    let stripped = message;
    for (const pattern of patterns) {
      if (pattern) stripped = stripped.replace(pattern, "[redacted]");
    }
    return redactUnmaskedTins(stripped.replace(EMAIL_PATTERN, "[redacted]"));
  };
}

export function sanitizeDiagnosticMessage(message: string, labels: readonly string[]): string {
  return createDiagnosticSanitizer(labels)(message);
}

const SAFE_PATH_SEGMENT = /^(?:(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{1,64}|\d{1,5})$/;

function sanitizeIssuePath(path: string): string {
  if (!path) return "root";
  return path
    .split(".")
    .map((segment) => (SAFE_PATH_SEGMENT.test(segment) ? segment : "[invalid_key]"))
    .join(".");
}

export function sanitizeIssues<T extends { path: string; message: string }>(issues: readonly T[], labels: readonly string[]): T[] {
  const sanitize = createDiagnosticSanitizer(labels);
  return issues
    .slice(0, MAX_SANITIZED_ISSUES)
    .map((issue) => ({ ...issue, path: sanitizeIssuePath(issue.path), message: sanitize(issue.message) }));
}

export function sanitizeDiagnostics(
  items: readonly { code: string; message: string; confirmable?: boolean; confirmLabel?: string }[],
  sanitize: (message: string) => string,
  catalog: Readonly<Record<string, string>> = STATIC_DIAGNOSTIC_MESSAGES,
): SanitizedDiagnostic[] {
  return items.slice(0, MAX_SANITIZED_DIAGNOSTICS).map(({ code, message, confirmable, confirmLabel }) => {
    const staticMessage = Object.hasOwn(catalog, code) ? catalog[code] : undefined;
    return {
      code,
      message: staticMessage ?? sanitize(message),
      ...(confirmable !== undefined ? { confirmable } : {}),
      ...(confirmLabel !== undefined ? { confirmLabel: sanitize(confirmLabel) } : {}),
    };
  });
}
