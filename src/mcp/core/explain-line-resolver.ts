import { resolveForm1040LineAlias } from "../../tax/core/index.js";
import type { LineProvenance, ReturnProvenance } from "../../tax/engine.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { resolveLine17OrAmtAlias } from "./explain-line-amt.js";
import {
  parseTransferSheetSelector,
  resolveFoldedForm1040Line,
  resolveFoldedScheduleLine,
  splitParentheticalLine,
} from "./explain-line-transfer.js";
import { createDiagnosticSanitizer } from "./sanitize.js";

type ExplainLineResolution =
  | { ok: true; selected: LineProvenance; note?: string }
  | { ok: false; error: string; available: Array<{ form: string; line: string; label: string; amountCents?: number }> };

const FORM_1040_PREFIX = /^(?:(?:form\s*|f)?1040)(?:\.(?:line\s*)?|[\s-]+(?:line\s*)?)([a-z0-9]+)$/i;

const lineKey = (line: string): string => line.toLowerCase().replaceAll("_", "-");

function normalizeFormName(raw: string | undefined): string {
  return (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function formMatches(form: string, wanted: string | null): boolean {
  return wanted === null || (wanted.length > 0 && normalizeFormName(form).includes(wanted));
}

function filterByForm<T extends { form: string }>(lines: T[], rawForm: string | undefined): T[] {
  const wanted = normalizeFormName(rawForm);
  if (wanted.length === 0) return rawForm?.trim() ? [] : lines;
  return lines.filter((line) => normalizeFormName(line.form).includes(wanted));
}

export function explainLineListing(
  available: Array<{ form: string; line: string; label: string; amountCents: number }>,
  rawForm: string | undefined,
  provenance: { taxYear: number; filingStatus: string },
  scope: string,
  warnings: readonly unknown[] = [],
): Record<string, unknown> {
  const { taxYear, filingStatus } = provenance;
  const lines = filterByForm(available, rawForm);
  const hasFilter = typeof rawForm === "string" && rawForm.trim().length > 0;
  if (!hasFilter || lines.length > 0) return { taxYear, filingStatus, scope, lines, warnings };
  const availableForms = [...new Set(available.map((line) => line.form))].sort();
  return {
    taxYear,
    filingStatus,
    scope,
    lines,
    form: rawForm,
    availableForms,
    hint: `No ${scope} lines match form "${rawForm}". Available forms: ${availableForms.join(", ") || "none"}.`,
    warnings,
  };
}

function ambiguityError(matches: readonly LineProvenance[]) {
  const forms = new Set(matches.map((line) => line.form));
  return forms.size === 1
    ? "Several lines match on that form; pass exact line casing."
    : `Several forms have that line; pass form (matches: ${[...forms].join(", ")}).`;
}

function resolveExplainLineCore(args: {
  pool: readonly LineProvenance[];
  available: Array<{ form: string; line: string; label: string; amountCents: number }>;
  result: TaxCalculationResult;
  provenance: ReturnProvenance;
  stateCode: string | null;
  rawLine: string;
  rawForm: unknown;
  labels: readonly string[];
}): ExplainLineResolution {
  const { pool, available, result, provenance, stateCode, rawLine, rawForm, labels } = args;
  const trimmed = rawLine.trim();
  const explicitForm = typeof rawForm === "string" && normalizeFormName(rawForm).length > 0 ? normalizeFormName(rawForm) : null;
  const form1040Match = !stateCode && formMatches("Form 1040", explicitForm) ? FORM_1040_PREFIX.exec(trimmed) : null;
  const rawWanted = form1040Match ? (form1040Match[1] ?? "") : trimmed.replace(/^line\s*/i, "");
  const wanted = lineKey(rawWanted);
  const form = explicitForm ?? (form1040Match ? "form 1040" : null);
  const rawMatches = pool.filter((line) => lineKey(line.line) === wanted && formMatches(line.form, form));
  const exactCase =
    rawMatches.length > 1 ? rawMatches.filter((line) => line.line.replaceAll("_", "-") === rawWanted.replaceAll("_", "-")) : rawMatches;
  const byCase = exactCase.length > 0 ? exactCase : rawMatches;
  const exactForm = byCase.length > 1 && form !== null ? byCase.filter((line) => normalizeFormName(line.form) === form) : byCase;
  const matches = exactForm.length > 0 ? exactForm : byCase;
  const f1040Alias = !stateCode ? resolveForm1040LineAlias(provenance.taxYear, wanted) : undefined;
  const aliasLines = f1040Alias
    ? pool.filter((line) => line.form === "Form 1040" && lineKey(line.line) === lineKey(f1040Alias.target))
    : [];
  const subLines = !stateCode
    ? pool.filter((line) => line.form === "Form 1040" && line.line.toLowerCase().replace(/[a-z]+$/, "") === wanted)
    : [];
  const f1040Matches = aliasLines.length > 0 ? aliasLines : subLines;
  const extraForm1040 = form === null ? f1040Matches.filter((line) => !matches.includes(line)) : [];
  if (extraForm1040.length > 0 && matches.some((line) => line.form !== "Form 1040")) {
    const combined = [...extraForm1040, ...matches];
    const sanitizeLabel = createDiagnosticSanitizer(labels);
    return {
      ok: false,
      error: ambiguityError(combined),
      available: combined.map((l) => ({ form: l.form, line: l.line, label: sanitizeLabel(l.label) })),
    };
  }
  let [selected] = matches;
  let subLineNote: string | undefined;
  if (!selected && formMatches("Form 1040", form)) {
    if (f1040Matches.length === 1) {
      selected = f1040Matches[0];
      subLineNote = f1040Alias?.note ?? `Form 1040 uses line ${selected?.line} for tax year ${provenance.taxYear}.`;
    } else if (f1040Matches.length > 1) {
      return {
        ok: false,
        error: `Form 1040 splits line ${wanted} into ${f1040Matches.map((l) => l.line).join(", ")}; pass the specific line.`,
        available: f1040Matches.map((l) => ({ form: l.form, line: l.line, label: l.label })),
      };
    }
  }
  if (!selected && !stateCode) {
    const alias = resolveLine17OrAmtAlias(pool, result, provenance.taxYear, form, wanted, formMatches);
    if (alias) return { ok: true, selected: alias.selected, note: alias.note };
  }
  if (!selected) {
    const rawLabelMatches = pool.filter((line) => line.label.toLowerCase() === wanted && formMatches(line.form, form));
    const exactLabelForm =
      rawLabelMatches.length > 1 && form !== null
        ? rawLabelMatches.filter((line) => normalizeFormName(line.form) === form)
        : rawLabelMatches;
    const labelMatches = exactLabelForm.length > 0 ? exactLabelForm : rawLabelMatches;
    const [labelMatch] = labelMatches;
    if (labelMatches.length === 1 && labelMatch) return { ok: true, selected: labelMatch };
    if (labelMatches.length > 1) {
      const sanitizeLabel = createDiagnosticSanitizer(labels);
      const error = ambiguityError(labelMatches);
      return { ok: false, error, available: labelMatches.map((l) => ({ form: l.form, line: l.line, label: sanitizeLabel(l.label) })) };
    }
    if (stateCode && wanted === "tax summary") {
      const summaryMatches = pool.filter((line) => lineKey(line.line) === "total-tax" && formMatches(line.form, form));
      const [summaryMatch] = summaryMatches;
      if (summaryMatches.length === 1 && summaryMatch) {
        return { ok: true, selected: summaryMatch, note: 'Receipt line "Tax summary" maps to state line "total-tax".' };
      }
    }
  }
  if (!selected) return { ok: false, error: "No explainable line matches.", available };
  if (matches.length > 1) {
    const sanitizeLabel = createDiagnosticSanitizer(labels);
    const error = ambiguityError(matches);
    return { ok: false, error, available: matches.map((l) => ({ form: l.form, line: l.line, label: sanitizeLabel(l.label) })) };
  }
  const line17CrossFormNote =
    !stateCode && form === null && wanted === "17" && selected.form !== "Form 1040"
      ? `This is ${selected.form}. For Form 1040 line 17 (AMT / Schedule 2 Part I), ask for line "1040.17", line "amt", or pass form: "Form 1040".`
      : undefined;
  const note = subLineNote ?? line17CrossFormNote;
  return { ok: true, selected, ...(note ? { note } : {}) };
}

export function resolveExplainLine(args: {
  pool: readonly LineProvenance[];
  available: Array<{ form: string; line: string; label: string; amountCents: number }>;
  result: TaxCalculationResult;
  provenance: ReturnProvenance;
  stateCode: string | null;
  rawLine: string;
  rawForm: unknown;
  labels: readonly string[];
}): ExplainLineResolution {
  const direct = resolveExplainLineCore(args);
  if (direct.ok || direct.error !== "No explainable line matches." || args.stateCode) return direct;

  const { pool, result, rawLine, rawForm } = args;
  const trimmed = rawLine.trim();
  const explicitForm = typeof rawForm === "string" && normalizeFormName(rawForm).length > 0 ? normalizeFormName(rawForm) : null;

  const resolveSelector = (selector: ReturnType<typeof parseTransferSheetSelector>): ExplainLineResolution | null => {
    if (!selector) return null;
    const matched = resolveExplainLineCore({ ...args, rawLine: selector.line, rawForm: selector.form });
    if (matched.ok || matched.error !== "No explainable line matches.") return matched;
    const folded =
      selector.schedule !== undefined
        ? resolveFoldedScheduleLine(pool, result.federal, selector)
        : resolveFoldedForm1040Line(pool, result.federal, selector.form, lineKey(selector.line));
    return folded ? { ok: true, selected: folded.selected, ...(folded.note ? { note: folded.note } : {}) } : null;
  };

  const directSelector = resolveSelector(parseTransferSheetSelector(trimmed, explicitForm));
  if (directSelector) return directSelector;

  const paren = splitParentheticalLine(trimmed);
  if (paren) {
    if (paren.base.length > 0) {
      const stripped = resolveExplainLineCore({ ...args, rawLine: paren.base });
      if (stripped.ok || stripped.error !== "No explainable line matches.") return stripped;
      const baseFolded = resolveFoldedForm1040Line(pool, result.federal, explicitForm, lineKey(paren.base.replace(/^line\s*/i, "")));
      if (baseFolded) return { ok: true, selected: baseFolded.selected, ...(baseFolded.note ? { note: baseFolded.note } : {}) };
    }
    const explicitExistsInPool = explicitForm !== null && pool.some((line) => formMatches(line.form, explicitForm));
    if (!explicitExistsInPool) {
      const targetMatch = resolveSelector(parseTransferSheetSelector(paren.target, null));
      if (targetMatch?.ok) {
        const prefix = typeof rawForm === "string" && rawForm.trim().length > 0 ? `${rawForm.trim()} ` : "";
        const linePart = paren.base.length > 0 ? `line ${paren.base} ` : "";
        const flowNote = `${prefix}${linePart}flows to ${targetMatch.selected.form} line ${targetMatch.selected.line}.`;
        return { ok: true, selected: targetMatch.selected, note: targetMatch.note ?? flowNote };
      }
    }
  }

  const form1040Match = formMatches("Form 1040", explicitForm) ? FORM_1040_PREFIX.exec(trimmed) : null;
  const rawWanted = form1040Match ? (form1040Match[1] ?? "") : trimmed.replace(/^line\s*/i, "");
  const form = explicitForm ?? (form1040Match ? "form 1040" : null);
  const folded1040 = resolveFoldedForm1040Line(pool, result.federal, form, lineKey(rawWanted));
  if (folded1040) return { ok: true, selected: folded1040.selected, ...(folded1040.note ? { note: folded1040.note } : {}) };

  return direct;
}
