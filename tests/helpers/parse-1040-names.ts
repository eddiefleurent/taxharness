export interface HouseholdNames {
  primaryNames: string[];
  spouseNames: string[];
}

const LABEL_WORDS = new Set([
  "your",
  "spouse",
  "spouses",
  "first",
  "middle",
  "initial",
  "last",
  "name",
  "if",
  "a",
  "joint",
  "return",
  "social",
  "security",
  "number",
  "address",
  "city",
  "state",
  "zip",
  "dependent",
  "dependents",
  "children",
  "you",
  "and",
]);

function cleanToken(token: string): string {
  return token.replace(/^[.,:;()[\]]+|[.,:;()[\]]+$/g, "");
}

function nameTokens(line: string): string[] {
  return line
    .split(/\s+/)
    .map(cleanToken)
    .filter((token) => /^[A-Za-z][A-Za-z'-]*$/.test(token) && !LABEL_WORDS.has(token.toLowerCase()));
}

function valueNameTokens(line: string): string[] {
  const tokens = line
    .split(/\s+/)
    .map(cleanToken)
    .filter((token) => /^[A-Za-z][A-Za-z'-]*$/.test(token));
  if (tokens.every((token) => LABEL_WORDS.has(token.toLowerCase()))) return [];
  const labelAt = tokens.findIndex((token, index) => index >= 2 && LABEL_WORDS.has(token.toLowerCase()));
  return labelAt >= 0 ? tokens.slice(0, labelAt) : tokens;
}

function titleToken(token: string): string {
  if (token.length === 1) return token.toUpperCase();
  return token.slice(0, 1).toUpperCase() + token.slice(1).toLowerCase();
}

function formatName(tokens: readonly string[]): string | undefined {
  const usable = tokens.filter((token) => token.length > 0).slice(0, 4);
  if (usable.length < 2) return undefined;
  const allCaps = usable.every((token) => token === token.toUpperCase());
  return usable.map((token) => (allCaps ? titleToken(token) : token)).join(" ");
}

function findLabel(lines: readonly string[], spouse: boolean): number {
  return lines.findIndex((line) => {
    const low = line.toLowerCase();
    if (!low.includes("first name")) return false;
    return spouse ? low.includes("spouse") : !low.includes("spouse");
  });
}

function extractName(lines: readonly string[], start: number, stop: number): string | undefined {
  if (start < 0) return undefined;
  const labelLine = lines[start] ?? "";
  const colon = labelLine.indexOf(":");
  if (colon >= 0) {
    const inline = formatName(nameTokens(labelLine.slice(colon + 1)));
    if (inline) return inline;
  }
  const tokens: string[] = [];
  let expectingLast = false;
  const end = Math.min(lines.length, stop, start + 9);
  for (let i = start + 1; i < end; i++) {
    const line = (lines[i] ?? "").trim();
    if (!line) continue;
    const low = line.toLowerCase();
    if (low.includes("your spouse") || (low.includes("first name") && tokens.length > 0)) break;
    if (expectingLast) {
      tokens.push(...valueNameTokens(line).slice(0, 2));
      break;
    }
    if (/^\s*last name\b/.test(low) || low === "last name") {
      expectingLast = true;
      continue;
    }
    const candidate = valueNameTokens(line);
    if (candidate.length === 0) continue;
    tokens.push(...candidate);
    const upcoming = lines
      .slice(i + 1, Math.min(end, i + 4))
      .join(" ")
      .toLowerCase();
    if (!upcoming.includes("last name") && upcoming.trim() !== "") break;
    if (tokens.length >= 3 && !upcoming.includes("last name")) break;
  }
  return formatName(tokens);
}

export function parse1040Names(text: string): HouseholdNames {
  const lines = text.split(/\r?\n/);
  const primaryIndex = findLabel(lines, false);
  const spouseIndex = findLabel(lines, true);
  const primary = primaryIndex >= 0 ? extractName(lines, primaryIndex, spouseIndex > primaryIndex ? spouseIndex : lines.length) : undefined;
  const spouse = spouseIndex >= 0 ? extractName(lines, spouseIndex, lines.length) : undefined;
  return { primaryNames: primary ? [primary] : [], spouseNames: spouse ? [spouse] : [] };
}
