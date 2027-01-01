import { resolveForm1040LineAlias } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { LineProvenance, ReturnProvenance } from "../../tax/engine.js";
import type { TaxCalculationResult } from "../../tax/results.js";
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

function finalStepId(line: LineProvenance | undefined): string | undefined {
  return line?.steps.at(-1)?.id;
}

function schedule2PartOneLines(taxYear: number): { amt: string; aptc: string; summary: string } {
  return taxYear <= 2023 ? { amt: "1", aptc: "2", summary: "lines 1, 2, 3" } : { amt: "2", aptc: "1a", summary: "lines 1a, 2, 3" };
}

function isSchedule2Form(form: string | null): boolean {
  if (form === null || form.length === 0) return false;
  const compact = form.replace(/\s+/g, " ");
  return "schedule 2".includes(compact) || /^sch(?:ed(?:ule)?)?\.?\s*2$/.test(compact);
}

function zeroForm6251AmtLine(taxYear: number): LineProvenance {
  const { amt } = schedule2PartOneLines(taxYear);
  return {
    form: "Form 6251",
    line: "11",
    label: "Alternative minimum tax (AMT)",
    amountCents: 0,
    given: [],
    assumed: [
      {
        id: "f6251.11.none",
        statement: "No Alternative Minimum Tax triggers or AMT liability -> $0",
        reason: "Form 6251 not triggered; regular tax applies",
        amountCents: 0,
      },
    ],
    steps: [
      {
        id: "f6251.11.amt",
        ruleId: "6251.11.amt",
        citation: `Form 1040 line 17; Schedule 2 line ${amt}; Form 6251 line 11; IRC §55(a)`,
        statement: "Alternative minimum tax is $0 (Form 6251 not required for this return)",
        from: ["f6251.11.none"],
        amountCents: 0,
      },
    ],
  };
}

function zeroSchedule2AmtLine(taxYear: number, form6251Line11: LineProvenance | undefined): LineProvenance {
  const { amt } = schedule2PartOneLines(taxYear);
  const f6251Id = finalStepId(form6251Line11);
  const assumed = f6251Id
    ? []
    : [
        {
          id: `sched2.${amt}.none`,
          statement: "Form 6251 line 11 Alternative Minimum Tax is $0 -> $0",
          reason: "Form 6251 not triggered; regular tax applies",
          amountCents: 0,
        },
      ];
  return {
    form: "Schedule 2",
    line: amt,
    label: "Alternative minimum tax",
    amountCents: 0,
    given: [],
    assumed,
    steps: [
      {
        id: `sched2.${amt}.amt`,
        ruleId: `schedule-2.${amt}`,
        citation: `Schedule 2 line ${amt}; Form 6251 line 11; Form 1040 line 17; IRC §55(a)`,
        statement: "Alternative minimum tax from Form 6251 line 11 is $0",
        from: f6251Id ? [f6251Id] : [`sched2.${amt}.none`],
        amountCents: 0,
      },
    ],
  };
}

function zeroLine17(taxYear: number): LineProvenance {
  const { summary } = schedule2PartOneLines(taxYear);
  return {
    form: "Form 1040",
    line: "17",
    label: "Amount from Schedule 2, line 3 (AMT and excess APTC repayment)",
    amountCents: 0,
    given: [],
    assumed: [
      {
        id: "1040.17.none",
        statement: "No Schedule 2 Part I taxes (AMT or excess APTC repayment) -> $0",
        reason: "Form 6251 AMT and Form 8962 excess APTC repayment are $0",
        amountCents: 0,
      },
    ],
    steps: [
      {
        id: "1040.17.total",
        ruleId: "1040.17.schedule2",
        citation: `Form 1040 line 17; Schedule 2 Part I (${summary}); Form 6251; IRC §55`,
        statement: "Schedule 2 Part I total (AMT from Form 6251 plus excess APTC repayment) is $0",
        from: ["1040.17.none"],
        amountCents: 0,
      },
    ],
  };
}

function combinedLine17(
  taxYear: number,
  amtLine: LineProvenance,
  aptcLine: LineProvenance,
  amtCents: number,
  excessAptcRepaymentCents: number,
): LineProvenance {
  const { summary } = schedule2PartOneLines(taxYear);
  const totalCents = sumSafeCents([amtCents, excessAptcRepaymentCents]);
  const from = [finalStepId(amtLine), finalStepId(aptcLine)].filter((id): id is string => id !== undefined);
  return {
    form: "Form 1040",
    line: "17",
    label: "Amount from Schedule 2, line 3 (AMT and excess APTC repayment)",
    amountCents: totalCents,
    given: [],
    assumed: [],
    steps: [
      {
        id: "1040.17.total",
        ruleId: "1040.17.schedule2",
        citation: `Form 1040 line 17; Schedule 2 Part I (${summary}); Form 6251; Form 8962`,
        statement: "Sum of Schedule 2 Part I taxes (Form 6251 AMT plus Form 8962 excess APTC repayment)",
        from,
        amountCents: totalCents,
      },
    ],
  };
}

function resolveLine17OrAmtAlias(
  pool: readonly LineProvenance[],
  result: TaxCalculationResult,
  taxYear: number,
  form: string | null,
  wanted: string,
): { selected: LineProvenance; note: string } | null {
  const sched2 = schedule2PartOneLines(taxYear);
  const isLine17 = wanted === "17" && formMatches("Form 1040", form);
  const isAmt =
    (wanted === "amt" || wanted === "alternative minimum tax") &&
    (formMatches("Form 1040", form) || formMatches("Form 6251", form) || isSchedule2Form(form));
  if (!isLine17 && !isAmt) return null;
  const form6251Line11 = pool.find((line) => line.form === "Form 6251" && line.line === "11");
  const schedule2Amt = pool.find((line) => line.form === "Schedule 2" && line.line === sched2.amt);
  const schedule2Aptc = pool.find((line) => line.form === "Schedule 2" && line.line === sched2.aptc);
  if (isAmt) {
    if (isSchedule2Form(form)) {
      if (schedule2Amt) {
        return {
          selected: schedule2Amt,
          note: `Alternative Minimum Tax on Schedule 2 line ${sched2.amt} (from Form 6251 line 11) flows to Form 1040 line 17.`,
        };
      }
      return {
        selected: zeroSchedule2AmtLine(taxYear, form6251Line11),
        note: `Schedule 2 line ${sched2.amt} carries Alternative Minimum Tax from Form 6251 line 11 ($0 on this return) to Form 1040 line 17.`,
      };
    }
    if (form6251Line11) {
      return {
        selected: form6251Line11,
        note: `Alternative Minimum Tax (Form 6251 line 11) flows to Schedule 2 line ${sched2.amt} and Form 1040 line 17.`,
      };
    }
    if (schedule2Amt) {
      return {
        selected: schedule2Amt,
        note: `Alternative Minimum Tax (Schedule 2 line ${sched2.amt}) flows from Form 6251 line 11 to Form 1040 line 17.`,
      };
    }
    return {
      selected: zeroForm6251AmtLine(taxYear),
      note: `Alternative Minimum Tax (Form 6251 line 11) flows to Schedule 2 line ${sched2.amt} and Form 1040 line 17.`,
    };
  }
  const fed = result.federal;
  const amtSource = form6251Line11 ?? schedule2Amt;
  if (fed.excessAptcRepaymentCents > 0 && schedule2Aptc) {
    if (amtSource) {
      return {
        selected: combinedLine17(taxYear, amtSource, schedule2Aptc, fed.amtCents, fed.excessAptcRepaymentCents),
        note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), combining Form 6251 AMT (Schedule 2 line ${sched2.amt}) and excess APTC repayment (Schedule 2 line ${sched2.aptc}).`,
      };
    }
    return {
      selected: schedule2Aptc,
      note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), here consisting of excess APTC repayment (Schedule 2 line ${sched2.aptc}); AMT (Form 6251 / Schedule 2 line ${sched2.amt}) is $0.`,
    };
  }
  if (form6251Line11) {
    return {
      selected: form6251Line11,
      note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), here equal to Alternative Minimum Tax from Form 6251 line 11 / Schedule 2 line ${sched2.amt}.`,
    };
  }
  if (schedule2Amt) {
    return {
      selected: schedule2Amt,
      note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), here equal to Alternative Minimum Tax from Schedule 2 line ${sched2.amt} / Form 6251 line 11.`,
    };
  }
  return {
    selected: zeroLine17(taxYear),
    note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), including AMT from Form 6251 / Schedule 2 line ${sched2.amt}; no Schedule 2 Part I tax applies on this return.`,
  };
}

function ambiguityError(matches: readonly LineProvenance[]) {
  const forms = new Set(matches.map((line) => line.form));
  return forms.size === 1
    ? "Several lines match on that form; pass exact line casing."
    : `Several forms have that line; pass form (matches: ${[...forms].join(", ")}).`;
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
    const alias = resolveLine17OrAmtAlias(pool, result, provenance.taxYear, form, wanted);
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
