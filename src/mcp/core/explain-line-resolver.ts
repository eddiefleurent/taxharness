import { sumSafeCents } from "../../tax/core/money.js";
import type { LineProvenance, ReturnProvenance } from "../../tax/engine.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { createDiagnosticSanitizer } from "./sanitize.js";

type ExplainLineResolution =
  | { ok: true; selected: LineProvenance; note?: string }
  | { ok: false; error: string; available: Array<{ form: string; line: string; label: string; amountCents?: number }> };

const FORM_1040_PREFIX = /^(?:form\s*)?1040(?:\.|[\s-]+(?:line\s*)?)([a-z0-9]+)$/i;

function finalStepId(line: LineProvenance | undefined): string | undefined {
  return line?.steps.at(-1)?.id;
}

function zeroAmtLine(): LineProvenance {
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
        citation: "Form 1040 line 17; Schedule 2 line 2; Form 6251 line 11; IRC §55(a)",
        statement: "Alternative minimum tax is $0 (Form 6251 not required for this return)",
        from: ["f6251.11.none"],
        amountCents: 0,
      },
    ],
  };
}

function zeroLine17(): LineProvenance {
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
        citation: "Form 1040 line 17; Schedule 2 Part I (lines 1a, 2, 3); Form 6251; IRC §55",
        statement: "Schedule 2 Part I total (AMT from Form 6251 plus excess APTC repayment) is $0",
        from: ["1040.17.none"],
        amountCents: 0,
      },
    ],
  };
}

function combinedLine17(
  amtLine: LineProvenance,
  aptcLine: LineProvenance,
  amtCents: number,
  excessAptcRepaymentCents: number,
): LineProvenance {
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
        citation: "Form 1040 line 17; Schedule 2 Part I (lines 1a, 2, 3); Form 6251; Form 8962",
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
  form: string | null,
  wanted: string,
): { selected: LineProvenance; note: string } | null {
  const isLine17 = wanted === "17" && (form === null || "form 1040".includes(form));
  const isAmt =
    (wanted === "amt" || wanted === "alternative minimum tax") &&
    (form === null || "form 1040".includes(form) || "form 6251".includes(form) || "schedule 2".includes(form));
  if (!isLine17 && !isAmt) return null;
  const form6251Line11 = pool.find((line) => line.form === "Form 6251" && line.line === "11");
  const schedule2Line2 = pool.find((line) => line.form === "Schedule 2" && line.line === "2");
  const schedule2Line1a = pool.find((line) => line.form === "Schedule 2" && line.line === "1a");
  if (isAmt) {
    if (form !== null && "schedule 2".includes(form) && schedule2Line2) {
      return {
        selected: schedule2Line2,
        note: "Alternative Minimum Tax on Schedule 2 line 2 (from Form 6251 line 11) flows to Form 1040 line 17.",
      };
    }
    if (form6251Line11) {
      return {
        selected: form6251Line11,
        note: "Alternative Minimum Tax (Form 6251 line 11) flows to Schedule 2 line 2 and Form 1040 line 17.",
      };
    }
    if (schedule2Line2) {
      return {
        selected: schedule2Line2,
        note: "Alternative Minimum Tax (Schedule 2 line 2) flows from Form 6251 line 11 to Form 1040 line 17.",
      };
    }
    return {
      selected: zeroAmtLine(),
      note: "Alternative Minimum Tax (Form 6251 line 11) flows to Schedule 2 line 2 and Form 1040 line 17.",
    };
  }
  const fed = result.federal;
  const amtSource = form6251Line11 ?? schedule2Line2;
  if (fed.excessAptcRepaymentCents > 0 && schedule2Line1a) {
    if (amtSource) {
      return {
        selected: combinedLine17(amtSource, schedule2Line1a, fed.amtCents, fed.excessAptcRepaymentCents),
        note: "Form 1040 line 17 carries Schedule 2 Part I (line 3), combining Form 6251 AMT (Schedule 2 line 2) and excess APTC repayment (Schedule 2 line 1a).",
      };
    }
    return {
      selected: schedule2Line1a,
      note: "Form 1040 line 17 carries Schedule 2 Part I (line 3), here consisting of excess APTC repayment (Schedule 2 line 1a); AMT (Form 6251 / Schedule 2 line 2) is $0.",
    };
  }
  if (form6251Line11) {
    return {
      selected: form6251Line11,
      note: "Form 1040 line 17 carries Schedule 2 Part I (line 3), here equal to Alternative Minimum Tax from Form 6251 line 11 / Schedule 2 line 2.",
    };
  }
  if (schedule2Line2) {
    return {
      selected: schedule2Line2,
      note: "Form 1040 line 17 carries Schedule 2 Part I (line 3), here equal to Alternative Minimum Tax from Schedule 2 line 2 / Form 6251 line 11.",
    };
  }
  return {
    selected: zeroLine17(),
    note: "Form 1040 line 17 carries Schedule 2 Part I (line 3), including AMT from Form 6251 / Schedule 2 line 2; no Schedule 2 Part I tax applies on this return.",
  };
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
  const explicitForm = typeof rawForm === "string" && rawForm.trim().length > 0 ? rawForm.trim().toLowerCase() : null;
  const form1040Match = !stateCode && (explicitForm === null || "form 1040".includes(explicitForm)) ? FORM_1040_PREFIX.exec(trimmed) : null;
  const rawWanted = form1040Match ? (form1040Match[1] ?? "") : trimmed.replace(/^line\s*/i, "");
  const wanted = rawWanted.toLowerCase();
  const form = explicitForm ?? (form1040Match ? "form 1040" : null);
  const rawMatches = pool.filter((line) => line.line.toLowerCase() === wanted && (form === null || line.form.toLowerCase().includes(form)));
  const exactCase = rawMatches.length > 1 ? rawMatches.filter((line) => line.line === rawWanted) : rawMatches;
  const byCase = exactCase.length > 0 ? exactCase : rawMatches;
  const exactForm = byCase.length > 1 && form !== null ? byCase.filter((line) => line.form.toLowerCase() === form) : byCase;
  const matches = exactForm.length > 0 ? exactForm : byCase;
  const subLines = !stateCode
    ? pool.filter((line) => line.form === "Form 1040" && line.line.toLowerCase().replace(/[a-z]+$/, "") === wanted)
    : [];
  let [selected] = matches;
  let subLineNote: string | undefined;
  if (!selected && (form === null || "form 1040".includes(form))) {
    if (subLines.length === 1) {
      selected = subLines[0];
      subLineNote = `Form 1040 uses line ${selected?.line} for tax year ${provenance.taxYear}.`;
    } else if (subLines.length > 1) {
      return {
        ok: false,
        error: `Form 1040 splits line ${wanted} into ${subLines.map((l) => l.line).join(", ")}; pass the specific line.`,
        available: subLines.map((l) => ({ form: l.form, line: l.line, label: l.label })),
      };
    }
  }
  if (!selected && !stateCode) {
    const alias = resolveLine17OrAmtAlias(pool, result, form, wanted);
    if (alias) return { ok: true, selected: alias.selected, note: alias.note };
  }
  if (!selected) return { ok: false, error: "No explainable line matches.", available };
  if (matches.length > 1) {
    const sanitizeLabel = createDiagnosticSanitizer(labels);
    const sameForm = matches.every((line) => line.form === matches[0]?.form);
    const error = sameForm ? "Several lines match on that form; pass exact line casing." : "Several forms have that line; pass form.";
    return { ok: false, error, available: matches.map((l) => ({ form: l.form, line: l.line, label: sanitizeLabel(l.label) })) };
  }
  const line17CrossFormNote =
    !stateCode && form === null && wanted === "17" && selected.form !== "Form 1040"
      ? `This is ${selected.form}. For Form 1040 line 17 (AMT / Schedule 2 Part I), ask for line "1040.17", line "amt", or pass form: "Form 1040".`
      : undefined;
  const note =
    subLineNote ??
    line17CrossFormNote ??
    (form === null && selected.form !== "Form 1040" && subLines.length > 0
      ? `This is ${selected.form}. For Form 1040, ask for line ${subLines.map((l) => l.line).join(" or ")}.`
      : undefined);
  return { ok: true, selected, ...(note ? { note } : {}) };
}
