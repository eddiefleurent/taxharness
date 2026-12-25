export function parseMoneyCents(raw: string, roundFractionalCents = false): number | null {
  let value = raw.trim();
  if (value === "" || value === "$") return null;

  const parentheses = value.startsWith("(") && value.endsWith(")");
  if (parentheses) value = value.slice(1, -1).trim();
  const match = /^(?:([+-])\$?|\$([+-]?))?((?:\d{1,3}(?:,\d{3})+|\d+)?)(?:\.(\d+))?$/.exec(value);
  if (!match || (!match[3] && !match[4]) || (parentheses && (match[1] || match[2]))) {
    throw new Error("Invalid dollar amount");
  }
  const [, leadingSign, currencySign, whole, fraction = ""] = match;
  const trimmedFraction = fraction.replace(/0+$/, "");
  if (trimmedFraction.length > 2 && !roundFractionalCents) throw new Error("Expected whole cents");
  const cents = Number((whole ?? "").replace(/,/g, "") + trimmedFraction.slice(0, 2).padEnd(2, "0"));
  const rounded = cents + (roundFractionalCents && Number(trimmedFraction[2] ?? 0) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(rounded)) throw new Error("Dollar amount exceeds the safe cent range");
  if (rounded === 0) return 0;
  return parentheses || leadingSign === "-" || currencySign === "-" ? -rounded : rounded;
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
