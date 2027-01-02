const MAX_SAFE_CENTS = BigInt(Number.MAX_SAFE_INTEGER);
const UNSIGNED_AMOUNT_RE = /^((?:\d{1,3}(?:,\d{3})+|\d+)?)(?:\.(\d+))?$/;

export function parseMoneyCents(raw: string, roundFractionalCents = false): number | null {
  let value = raw.trim().replace(/\u2212/g, "-");
  if (value === "" || value === "$") return null;

  let negative = false;
  let parentheses = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    parentheses = true;
    negative = true;
    value = value.slice(1, -1).trim();
    if (value.startsWith("$")) value = value.slice(1).trim();
  } else if (value.startsWith("$")) {
    const rest = value.slice(1).trim();
    if (rest.startsWith("(") && rest.endsWith(")")) {
      parentheses = true;
      negative = true;
      value = rest.slice(1, -1).trim();
    } else if (rest.startsWith("-") || rest.startsWith("+")) {
      negative = rest.charCodeAt(0) === 45;
      value = rest.slice(1).trim();
    } else {
      value = rest;
    }
  } else if (value.startsWith("-") || value.startsWith("+")) {
    negative = value.charCodeAt(0) === 45;
    value = value.slice(1).trim();
    if (value.startsWith("$")) value = value.slice(1).trim();
  }

  if (parentheses && (value.startsWith("-") || value.startsWith("+") || value.startsWith("$"))) {
    throw new Error("Invalid dollar amount");
  }
  const match = UNSIGNED_AMOUNT_RE.exec(value);
  if (!match || (!match[1] && !match[2])) {
    throw new Error("Invalid dollar amount");
  }
  const [, whole = "", fraction = ""] = match;
  let end = fraction.length;
  while (end > 0 && fraction.charCodeAt(end - 1) === 48) end--;
  const trimmedFraction = fraction.slice(0, end);
  if (trimmedFraction.length > 2 && !roundFractionalCents) throw new Error("Expected whole cents");
  const wholeDigits = whole.replace(/,/g, "");
  const fracCents = trimmedFraction.slice(0, 2).padEnd(2, "0");
  const roundUp = roundFractionalCents && trimmedFraction.charCodeAt(2) >= 53 ? 1n : 0n;
  const roundedBig = BigInt((wholeDigits || "0") + fracCents) + roundUp;
  if (roundedBig > MAX_SAFE_CENTS) throw new Error("Dollar amount exceeds the safe cent range");
  const rounded = Number(roundedBig);
  if (rounded === 0) return 0;
  return negative ? -rounded : rounded;
}

export function requiredMoneyCents(raw: string, roundFractionalCents = false): number {
  const cents = parseMoneyCents(raw, roundFractionalCents);
  if (cents === null) throw new Error("Missing dollar amount");
  return cents;
}

export function parseQuantity(raw: string | undefined): number | undefined {
  const text = raw?.trim().replace(/,/g, "");
  if (!text || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return undefined;
  const value = Math.abs(Number(text));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
