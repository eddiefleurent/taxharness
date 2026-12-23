interface JsonLimits {
  maxChars: number;
  maxDepth: number;
  maxNodes: number;
  maxEntries: number;
  maxStringChars: number;
}

type BoundedJsonFailure = "payload_too_large" | "json_too_complex" | "invalid_json";

type BoundedJsonResult = { ok: true; value: unknown } | { ok: false; reason: BoundedJsonFailure };

export const HTTP_JSON_LIMITS: JsonLimits = {
  maxChars: 1024 * 1024,
  maxDepth: 64,
  maxNodes: 300_000,
  maxEntries: 20_000,
  maxStringChars: 65_536,
};

export const CARRYFORWARD_JSON_LIMITS: JsonLimits = {
  maxChars: 1024 * 1024,
  maxDepth: 32,
  maxNodes: 100_000,
  maxEntries: 10_000,
  maxStringChars: 8_192,
};

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

function skipString(text: string, from: number): number {
  let i = from + 1;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === BACKSLASH) {
      i += 2;
      continue;
    }
    if (code === QUOTE) return i + 1;
    i += 1;
  }
  return i;
}

function textExceedsLimits(text: string, limits: JsonLimits): boolean {
  const entries: number[] = [];
  let nodes = 1;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === QUOTE) {
      const end = skipString(text, i);
      if (end - i > limits.maxStringChars + 2) return true;
      i = end;
      continue;
    }
    if (code === OPEN_BRACE || code === OPEN_BRACKET) {
      nodes += 1;
      entries.push(1);
      if (entries.length > limits.maxDepth || nodes > limits.maxNodes) return true;
    } else if (code === CLOSE_BRACE || code === CLOSE_BRACKET) {
      entries.pop();
    } else if (code === COMMA) {
      nodes += 1;
      const top = entries.length - 1;
      if (top >= 0) {
        const count = (entries[top] ?? 0) + 1;
        entries[top] = count;
        if (count > limits.maxEntries) return true;
      }
      if (nodes > limits.maxNodes) return true;
    }
    i += 1;
  }
  return false;
}

export function valueExceedsLimits(value: unknown, limits: JsonLimits): boolean {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    nodes += 1;
    if (nodes > limits.maxNodes || current.depth > limits.maxDepth) return true;
    const node = current.value;
    if (typeof node === "string") {
      if (node.length > limits.maxStringChars) return true;
      continue;
    }
    if (typeof node !== "object" || node === null) continue;
    const children = Array.isArray(node) ? node : Object.values(node);
    if (children.length > limits.maxEntries) return true;
    for (const child of children) stack.push({ value: child, depth: current.depth + 1 });
  }
  return false;
}

export function parseBoundedJson(text: string, limits: JsonLimits = HTTP_JSON_LIMITS): BoundedJsonResult {
  if (text.length > limits.maxChars) return { ok: false, reason: "payload_too_large" };
  if (textExceedsLimits(text, limits)) return { ok: false, reason: "json_too_complex" };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}

export const MAX_RETURN_BYTES = 20 * 1024 * 1024;
export const JSON_BODY_MAX_BYTES = 32 * 1024 * 1024;
export const MAX_ARCHIVE_BYTES = 16_000_000;

const messages = {
  payload_too_large: "Return JSON is too large.",
  json_too_complex: "Return JSON is too deeply nested or complex.",
  invalid_json: "Return data is not valid JSON.",
};

export class ReturnJsonError extends SyntaxError {
  constructor(readonly reason: BoundedJsonFailure) {
    super(messages[reason]);
  }
}

export function parseReturnJson(text: string, maxBytes = MAX_RETURN_BYTES): unknown {
  if (text.length > maxBytes || (text.length > maxBytes / 3 && new TextEncoder().encode(text).length > maxBytes)) {
    throw new ReturnJsonError("payload_too_large");
  }
  const result = parseBoundedJson(text, { ...HTTP_JSON_LIMITS, maxChars: maxBytes, maxEntries: 50_000, maxStringChars: 1024 * 1024 });
  if (!result.ok) throw new ReturnJsonError(result.reason);
  return result.value;
}
