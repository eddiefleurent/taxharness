import { containsUnmaskedTin } from "../../redaction/tax-ids.js";
import { form1040LineLabels } from "../../tax/core/index.js";
import { type Filed1040Lines, form1040CrossCheckLineSpecs } from "../../tax/index.js";
import { normalizeFiledLineKey } from "./cross-check-transfer-lines.js";
import { isRecord } from "./result.js";

export const qualified = { key: "line3aQualifiedDividendsCents", line: "3a", label: "Qualified dividends" } as const;
export type McpLines = Filed1040Lines & { line3aQualifiedDividendsCents?: number };

interface AcceptedLine {
  line: string;
  aliases?: readonly string[];
  key: string;
  label?: string;
}

function numericLineAlias(alias: string): boolean {
  return /^\d+[a-z]?$/i.test(alias);
}

export function lineLookupForYear(
  taxYear: number,
  supplementalLines: readonly { line: string; key: string; label?: string; checkboxExpected?: boolean }[],
) {
  const labels = form1040LineLabels(taxYear);
  const specs = [...form1040CrossCheckLineSpecs(taxYear), { ...qualified, aliases: [] }];
  const keyByAlias = new Map<string, keyof McpLines>();
  const supplementalKeyByAlias = new Map<string, string>();
  const acceptedByLine = new Map<string, AcceptedLine>();
  const checkboxSupplementalKeys = new Set(
    supplementalLines.filter((entry) => entry.checkboxExpected !== undefined).map((entry) => entry.key),
  );
  const accept = (line: string, key: string, label: string | undefined, aliases: readonly string[]) => {
    const existing = acceptedByLine.get(line);
    const mergedAliases = [...new Set([...(existing?.aliases ?? []), ...aliases.filter(numericLineAlias)])];
    acceptedByLine.set(line, {
      line,
      ...(mergedAliases.length > 0 ? { aliases: mergedAliases } : {}),
      key,
      label: label ?? existing?.label,
    });
  };
  const registerCore = (alias: string, key: keyof McpLines) => {
    const normalized = normalizeFiledLineKey(alias);
    if (!keyByAlias.has(normalized)) keyByAlias.set(normalized, key);
  };
  const registerSupplemental = (alias: string, key: string) => {
    const normalized = normalizeFiledLineKey(alias);
    if (!supplementalKeyByAlias.has(normalized)) supplementalKeyByAlias.set(normalized, key);
  };
  for (const spec of specs) {
    const aliases = [spec.line, ...(spec.aliases ?? [])];
    registerCore(spec.key, spec.key);
    for (const alias of aliases) {
      registerCore(alias, spec.key);
      if (numericLineAlias(alias)) registerCore(`line${alias}`, spec.key);
    }
    accept(spec.line, spec.key, spec.label, aliases);
  }
  for (const alias of ["line13bObbbDeductionsCents", "line13ObbbDeductionsCents", "line13aScheduleOneADeductionCents"]) {
    registerCore(alias, "line13ScheduleOneADeductionCents");
  }
  registerCore(labels.totalTax, "line24TotalTaxCents");
  if (numericLineAlias(labels.totalTax)) registerCore(`line${labels.totalTax}`, "line24TotalTaxCents");
  for (const entry of supplementalLines) {
    registerSupplemental(entry.key, entry.key);
    registerSupplemental(entry.line, entry.key);
    if (numericLineAlias(entry.line)) registerSupplemental(`line${entry.line}`, entry.key);
    if (/^line\d/i.test(entry.key)) accept(entry.line, entry.key, entry.label, [entry.line]);
  }
  const acceptedLines = [...acceptedByLine.values()].sort((a, b) => a.line.localeCompare(b.line, undefined, { numeric: true }));
  const acceptedSummary =
    'examples: 2a (line2aTaxExemptInterestCents), 20 (line20Schedule3CreditsCents), 25d (line25dWithholdingCents), 26 (line26EstimatedPaymentsCents), 35a (line35aRefundedCents); pass filedLines as {"35a": 188472} or as transfer_sheet rows like [{"form":"Form 1040","line":"35a","amountCents":188472}]';
  return { keyByAlias, supplementalKeyByAlias, checkboxSupplementalKeys, acceptedLines, acceptedSummary };
}

const SAFE_KEY =
  /^(?:[A-Za-z0-9_]{1,40}|(?:Sch\s*[1-3]\s*L)?\d+[a-z]?(?:\s*\/\s*\d+[a-z]?)?(?:\s*\((?:Form|Sch)\s*\d{4}(?:\s*L\s*\d{1,2}[a-z]?)?\))?)$/i;
const FORM_REFERENCE = /\((?:Form|Sch)\s*\d{4}(?:\s*L\s*\d{1,2}[a-z]?)?\)/i;

function keyLabel(key: string): string {
  if (key.length > 60 || !SAFE_KEY.test(key) || containsUnmaskedTin(key)) return "<invalid key>";
  const digitRuns = key.replace(FORM_REFERENCE, "").replace(/[\s()/_-]/g, "");
  return /\d{4,}/.test(digitRuns) ? "<invalid key>" : key;
}

type LineLookup = ReturnType<typeof lineLookupForYear>;

type ParsedFiledLines =
  | { ok: true; lines: McpLines; supplementalLines: Record<string, number>; ignoredNonForm1040Count: number }
  | { ok: false; error: string; acceptedKeys?: LineLookup["acceptedLines"] };

function resolveFiledLine(
  lookup: LineLookup,
  key: string,
): { kind: "core"; key: keyof McpLines } | { kind: "supplemental"; key: string } | null {
  const normalized = normalizeFiledLineKey(key);
  const core = lookup.keyByAlias.get(normalized);
  if (core !== undefined) return { kind: "core", key: core };
  const supplemental = lookup.supplementalKeyByAlias.get(normalized);
  if (supplemental !== undefined) return { kind: "supplemental", key: supplemental };
  return null;
}

function unknownFiledLine(key: string, lookup: LineLookup) {
  return {
    ok: false as const,
    error: `Unknown filedLines key "${keyLabel(key)}". Accepted keys include ${lookup.acceptedSummary}, or taxYear.`,
    acceptedKeys: lookup.acceptedLines,
  };
}

export function parseFiledLinesMap(raw: unknown, lookup: LineLookup): ParsedFiledLines {
  const lines: McpLines = {};
  const supplementalLines: Record<string, number> = {};
  let ignoredNonForm1040Count = 0;
  const addLine = (rawKey: string, value: number): ParsedFiledLines | null => {
    const resolved = resolveFiledLine(lookup, rawKey);
    if (!resolved) return unknownFiledLine(rawKey, lookup);
    if (resolved.kind === "core") lines[resolved.key] = value;
    else {
      if (lookup.checkboxSupplementalKeys.has(resolved.key) && value !== 0) {
        return { ok: false, error: `filedLines value for "${keyLabel(rawKey)}" must be 0 because line 6d represents a checked checkbox.` };
      }
      supplementalLines[resolved.key] = value;
    }
    return null;
  };
  if (Array.isArray(raw)) {
    for (const [index, entry] of raw.entries()) {
      if (!isRecord(entry)) return { ok: false, error: `filedLines[${index}] must be an object with form, line, and amountCents.` };
      if (typeof entry.form !== "string" || typeof entry.line !== "string") {
        return { ok: false, error: `filedLines[${index}] must include string form and line values.` };
      }
      if (typeof entry.amountCents !== "number" || !Number.isSafeInteger(entry.amountCents)) {
        return { ok: false, error: `filedLines[${index}].amountCents must be a safe integer (cents).` };
      }
      if (entry.form.trim().toLowerCase() !== "form 1040") {
        ignoredNonForm1040Count++;
        continue;
      }
      const failure = addLine(entry.line, entry.amountCents);
      if (failure) return failure;
    }
    return { ok: true, lines, supplementalLines, ignoredNonForm1040Count };
  }
  if (!isRecord(raw)) {
    return {
      ok: false,
      error:
        'filedLines must be an object like {"35a": 188472} or a transfer_sheet array like [{"form":"Form 1040","line":"35a","amountCents":188472}].',
    };
  }
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      return { ok: false, error: `filedLines value for "${keyLabel(key)}" must be a safe integer (cents).` };
    }
    if (key === "taxYear") {
      lines.taxYear = value;
      continue;
    }
    const failure = addLine(key, value);
    if (failure) return failure;
  }
  return { ok: true, lines, supplementalLines, ignoredNonForm1040Count };
}

const SCHEMA_FILED_LINE_NUMBERS = [
  "1a",
  "1c",
  "1e",
  "1g",
  "1h",
  "1z",
  "2a",
  "2b",
  "3a",
  "3b",
  "4b / 5b",
  "6a",
  "6b",
  "6d",
  "7",
  "7a",
  "9",
  "10",
  "11",
  "11a",
  "11b",
  "12",
  "12e",
  "12f",
  "13",
  "13a",
  "13b",
  "15",
  "16",
  "19",
  "20",
  "23",
  "24",
  "24c",
  "25d",
  "26",
  "27a",
  "28",
  "29",
  "30",
  "31",
  "32",
  "32c",
  "33",
  "34",
  "35a",
  "37",
  "38",
];
const SCHEMA_FILED_LINE_CAMEL_KEYS = [
  "line1aWagesCents",
  "line1zWagesCents",
  "line3aQualifiedDividendsCents",
  "line11AgiCents",
  "line13QbiDeductionCents",
  "line13ScheduleOneADeductionCents",
  "line24TotalTaxCents",
  "line38PenaltyCents",
];
export const FILED_LINES_SCHEMA = {
  description: `${SCHEMA_FILED_LINE_NUMBERS.join(" ")} taxYear ${SCHEMA_FILED_LINE_CAMEL_KEYS.join("/")}; object or transfer_sheet rows.`,
  anyOf: [
    { type: "object", additionalProperties: { type: "integer" } },
    {
      type: "array",
      items: {
        type: "object",
        properties: { form: { type: "string" }, line: { type: "string" }, amountCents: { type: "integer" } },
        required: ["form", "line", "amountCents"],
      },
    },
  ],
};
