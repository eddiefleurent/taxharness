import type { FilingPlan, FilingPlanSection } from "../../export/filing-plan/filing-plan.js";
import type { FilingLine } from "../../export/transfer-sheet.js";
import { formatUsd } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { groupByForm, plainAmount } from "./transfer-lines.js";
import { toWizardVisibleSections } from "./WizardSectionsTable.js";

export const RUNNER_PROVIDERS = [
  {
    id: "freetaxusa",
    label: "FreeTaxUSA",
    hint: "Income screens are in FreeTaxUSA’s order, then deductions, credits, payments and state.",
  },
  { id: "cashapp", label: "Cash App Taxes", hint: "Work from top to bottom. Cash App Taxes may group some screens differently." },
  { id: "olt", label: "OLT", hint: "Work from top to bottom. OLT may group some screens differently." },
  {
    id: "ffff",
    label: "IRS Fillable Forms",
    hint: "Fill in W-2s and supporting forms first. Form 1040 pulls in some of their totals, and you type the rest.",
  },
  { id: "paper", label: "Paper", hint: "Check each amount on your printed forms, then attach and hand-fill what is listed at the end." },
] as const;

export type RunnerProviderId = (typeof RUNNER_PROVIDERS)[number]["id"];

export interface RunnerRow {
  id: string;
  fingerprint: string;
  step: string;
  label: string;
  display: string;
  copyValue: string | null;
  isZero: boolean;
}

interface RunnerSection {
  id: string;
  title: string;
  notes: readonly string[];
  rows: readonly RunnerRow[];
}

const FREETAXUSA_ORDER: readonly string[] = [
  "personal",
  "wages",
  "interest",
  "dividends",
  "form_1099_g",
  "retirement",
  "capital_gains",
  "self_employment",
  "schedule_e",
  "form_1099_misc",
  "form_w2g",
  "form_8958",
  "schedule_a",
  "contributions",
  "deductions",
  "education",
  "health_aca",
  "credits",
  "form_5695",
  "schedule_r_credits",
  "estimated_payments",
];

const FORM_1040 = "Form 1040";

export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export const ZERO_AMOUNT_FINGERPRINT = shortHash(formatUsd(0));

type RowDraft = Omit<RunnerRow, "id" | "fingerprint">;

function toSection(id: string, title: string, notes: readonly string[], drafts: readonly RowDraft[]): RunnerSection {
  const seen = new Map<string, number>();
  const rows = drafts.map((draft) => {
    const identity = `${id}|${draft.step}|${draft.label}`;
    const occurrence = seen.get(identity) ?? 0;
    seen.set(identity, occurrence + 1);
    return { ...draft, id: shortHash(`${identity}|${occurrence}`), fingerprint: shortHash(draft.display) };
  });
  return { id, title, notes, rows };
}

function fromPlanSections(sections: readonly FilingPlanSection[]): RunnerSection[] {
  return toWizardVisibleSections(sections, false, "All").map(({ section, items }) =>
    toSection(
      section.id,
      section.title,
      section.notes,
      items.map(({ item, display, copyValue }) => ({ step: "", label: item.label, display, copyValue, isZero: item.amountCents === 0 })),
    ),
  );
}

function fromForms(lines: readonly FilingLine[]): RunnerSection[] {
  return groupByForm(lines).map(([form, rows]) =>
    toSection(
      `form:${form}`,
      form,
      [],
      rows.map((row) => ({
        step: row.line,
        label: row.label,
        display: formatUsd(row.amountCents),
        copyValue: plainAmount(row.amountCents),
        isZero: row.amountCents === 0,
      })),
    ),
  );
}

function toDoSection(id: string, title: string, items: readonly string[]): RunnerSection {
  return toSection(
    id,
    title,
    [],
    items.map((label) => ({ step: "", label, display: "", copyValue: null, isZero: false })),
  );
}

function orderedPlanSections(provider: RunnerProviderId, sections: readonly FilingPlanSection[]): FilingPlanSection[] {
  const order = provider === "freetaxusa" ? FREETAXUSA_ORDER : [];
  const rank = (id: string) => {
    if (id === "states") return order.length + 1;
    const index = order.indexOf(id);
    return index === -1 ? order.length : index;
  };
  return [...sections].sort((left, right) => rank(left.id) - rank(right.id));
}

function federalLines(lines: readonly FilingLine[], result: TaxCalculationResult): FilingLine[] {
  const stateForms = new Set<string | null>([
    "Multi-State Summary",
    result.state.formName,
    ...(result.stateReturns ?? []).map((row) => row.formName),
  ]);
  return lines.filter((line) => !stateForms.has(line.form));
}

function sectionsFor(
  provider: RunnerProviderId,
  plan: FilingPlan,
  lines: readonly FilingLine[],
  result: TaxCalculationResult,
): RunnerSection[] {
  if (provider === "ffff") {
    const forms = federalLines(lines, result);
    return [
      ...fromPlanSections(plan.sections.filter((section) => section.id === "wages")),
      ...fromForms(forms.filter((line) => line.form !== FORM_1040)),
      ...fromForms(forms.filter((line) => line.form === FORM_1040)),
    ];
  }
  if (provider === "paper") {
    return [
      ...fromForms(lines),
      toDoSection("paper-attachments", "Attach to your return", plan.paperPacket.requiredAttachments),
      toDoSection("paper-hand-fill", "Fill in by hand after printing", plan.paperPacket.handFillPiiFields),
    ];
  }
  return fromPlanSections(orderedPlanSections(provider, plan.sections));
}

export function buildRunnerSections(
  provider: RunnerProviderId,
  plan: FilingPlan,
  lines: readonly FilingLine[],
  result: TaxCalculationResult,
): RunnerSection[] {
  return sectionsFor(provider, plan, lines, result).filter((section) => section.rows.length > 0 || section.notes.length > 0);
}

export function recommendedProvider(plan: FilingPlan | null): RunnerProviderId {
  return RUNNER_PROVIDERS.find(({ id }) => plan?.options.some((option) => option.id === id && option.recommended))?.id ?? "freetaxusa";
}

export function providerLabel(provider: RunnerProviderId): string {
  return RUNNER_PROVIDERS.find(({ id }) => id === provider)?.label ?? provider;
}
