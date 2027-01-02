import { isIsoCalendarDate } from "../../tax/core/guards.js";
import {
  type OtherStateCreditInput,
  RATIO_ABOVE_ONE_STATES,
  type StateResidency,
  type TaxReturnInputDraft,
  US_STATE_CODES,
} from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

export type ResidencyKind = StateResidency["residency"];
export type ResidencyStateCode = StateResidency["state"];
type ResidencyMoneyField =
  "stateSourceIncomeCents" | "coSourceModifiedAmtiCents" | "doubleTaxedIncomeCents" | "actualOtherStateTaxPaidCents";
export type OstcMoneyField = "doubleTaxedIncomeCents" | "actualOtherStateTaxPaidCents";

export const RESIDENCY_OPTIONS: readonly { value: ResidencyKind; label: string }[] = [
  { value: "full_year", label: "Full-year resident" },
  { value: "part_year", label: "Part-year resident" },
  { value: "nonresident", label: "Nonresident" },
];

export interface MultiStateIssue {
  index: number;
  field: "state" | "startDate" | "endDate" | "apportionmentRatio" | ResidencyMoneyField | "otherStateCredits";
  message: string;
}

export interface MultiStateSummaryRow {
  code: string;
  residency: ResidencyKind;
  apportionmentRatio: number;
  taxBeforeCreditsCents: number;
  otherStateCreditCents: number;
  netTaxCents: number;
}

export function residencyEntries(input: TaxReturnInputDraft): readonly StateResidency[] {
  return input.partYearStates ?? [];
}

export function isResidencyStateCode(value: string): value is ResidencyStateCode {
  return US_STATE_CODES.some((code) => code === value);
}

export function isResidencyKind(value: string): value is ResidencyKind {
  return RESIDENCY_OPTIONS.some((option) => option.value === value);
}

export function residencyLabel(kind: ResidencyKind): string {
  return RESIDENCY_OPTIONS.find((option) => option.value === kind)?.label ?? kind;
}

export function dateIssue(text: string, taxYear: number): string | null {
  if (!isIsoCalendarDate(text)) return "Enter a real date as YYYY-MM-DD.";
  if (!text.startsWith(`${taxYear}-`)) return `Use a date in tax year ${taxYear}.`;
  return null;
}

export function ratioIssue(text: string, state: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(trimmed)) return "Enter a decimal share such as 0.25.";
  if (Number(trimmed) > 1 && !RATIO_ABOVE_ONE_STATES.has(state)) return "Income share cannot be more than 1.";
  return null;
}

export function unusedStateCodes(input: TaxReturnInputDraft): ResidencyStateCode[] {
  const used = new Set(residencyEntries(input).map((entry) => entry.state));
  return US_STATE_CODES.filter((code) => !used.has(code));
}

function withEntries(input: TaxReturnInputDraft, entries: readonly StateResidency[]): TaxReturnInputDraft {
  const { partYearStates: _previous, ...rest } = input;
  return entries.length > 0 ? { ...rest, partYearStates: [...entries] } : rest;
}

function homeStateCode(input: TaxReturnInputDraft): ResidencyStateCode | null {
  const home = input.state ?? "none";
  return isResidencyStateCode(home) ? home : null;
}

export function addResidencyEntry(input: TaxReturnInputDraft, state: ResidencyStateCode, residency: ResidencyKind): TaxReturnInputDraft {
  const current = residencyEntries(input);
  if (current.some((entry) => entry.state === state)) return input;
  const home = homeStateCode(input);
  const seeded: StateResidency[] =
    current.length === 0 && home !== null && home !== state ? [{ state: home, residency: "full_year" }] : [...current];
  return withEntries(input, [...seeded, { state, residency }]);
}

export function removeResidencyEntry(input: TaxReturnInputDraft, index: number): TaxReturnInputDraft {
  const current = residencyEntries(input);
  const removed = current[index];
  if (!removed) return input;
  const remaining = current
    .filter((_, position) => position !== index)
    .map((entry) => {
      const credits = entry.otherStateCredits?.filter((credit) => credit.otherState !== removed.state);
      if (credits === undefined) return entry;
      const { otherStateCredits: _credits, ...rest } = entry;
      return credits.length > 0 ? { ...rest, otherStateCredits: credits } : rest;
    });
  return withEntries(input, remaining);
}

function replaceEntry(input: TaxReturnInputDraft, index: number, next: StateResidency): TaxReturnInputDraft {
  const current = residencyEntries(input);
  if (!current[index]) return input;
  return withEntries(
    input,
    current.map((entry, position) => (position === index ? next : entry)),
  );
}

export function changeResidencyState(input: TaxReturnInputDraft, index: number, state: ResidencyStateCode): TaxReturnInputDraft {
  const current = residencyEntries(input);
  const entry = current[index];
  if (!entry || entry.state === state) return input;
  if (current.some((other, position) => position !== index && other.state === state)) return input;
  const previous = entry.state;
  return withEntries(
    input,
    current.map((other, position) => {
      if (position === index) return { ...other, state };
      if (!other.otherStateCredits) return other;
      return {
        ...other,
        otherStateCredits: other.otherStateCredits.map((credit) =>
          credit.otherState === previous ? { ...credit, otherState: state } : credit,
        ),
      };
    }),
  );
}

export function changeResidencyKind(input: TaxReturnInputDraft, index: number, residency: ResidencyKind): TaxReturnInputDraft {
  const entry = residencyEntries(input)[index];
  if (!entry || entry.residency === residency) return input;
  if (residency === "full_year") {
    const { apportionmentRatio: _ratio, startDate: _start, endDate: _end, ...rest } = entry;
    return replaceEntry(input, index, { ...rest, residency });
  }
  if (residency === "nonresident") {
    const { startDate: _start, endDate: _end, ...rest } = entry;
    return replaceEntry(input, index, { ...rest, residency });
  }
  return replaceEntry(input, index, { ...entry, residency });
}

export function setResidencyDate(
  input: TaxReturnInputDraft,
  index: number,
  field: "startDate" | "endDate",
  value: string | undefined,
): TaxReturnInputDraft {
  const entry = residencyEntries(input)[index];
  if (!entry) return input;
  const { [field]: _previous, ...rest } = entry;
  return replaceEntry(input, index, value === undefined ? rest : { ...rest, [field]: value });
}

export function setResidencyRatio(input: TaxReturnInputDraft, index: number, ratio: number | undefined): TaxReturnInputDraft {
  const entry = residencyEntries(input)[index];
  if (!entry) return input;
  const { apportionmentRatio: _previous, ...rest } = entry;
  return replaceEntry(input, index, ratio === undefined ? rest : { ...rest, apportionmentRatio: ratio });
}

export function setResidencyMoney(
  input: TaxReturnInputDraft,
  index: number,
  field: ResidencyMoneyField,
  cents: number | undefined,
): TaxReturnInputDraft {
  const entry = residencyEntries(input)[index];
  if (!entry) return input;
  const { [field]: _previous, ...rest } = entry;
  return replaceEntry(input, index, cents === undefined ? rest : { ...rest, [field]: cents });
}

export function otherStatesFor(input: TaxReturnInputDraft, index: number): ResidencyStateCode[] {
  return residencyEntries(input)
    .filter((_, position) => position !== index)
    .map((entry) => entry.state);
}

export function otherStateCreditValue(
  input: TaxReturnInputDraft,
  index: number,
  otherState: ResidencyStateCode,
  field: OstcMoneyField,
): number | undefined {
  const entry = residencyEntries(input)[index];
  if (!entry) return undefined;
  const listed = entry.otherStateCredits?.find((credit) => credit.otherState === otherState)?.[field];
  if (listed !== undefined) return listed;
  return otherStatesFor(input, index).length === 1 ? entry[field] : undefined;
}

function creditWithField(credit: OtherStateCreditInput, field: OstcMoneyField, cents: number | undefined): OtherStateCreditInput {
  const { [field]: _previous, ...rest } = credit;
  return cents === undefined ? rest : { ...rest, [field]: cents };
}

function creditIsEmpty(credit: OtherStateCreditInput): boolean {
  return (
    credit.doubleTaxedIncomeCents === undefined &&
    credit.actualOtherStateTaxPaidCents === undefined &&
    credit.entityLevelPtetPaidCents === undefined
  );
}

function seedLegacyCredit(credit: OtherStateCreditInput, entry: StateResidency): OtherStateCreditInput {
  let seeded = credit;
  if (seeded.doubleTaxedIncomeCents === undefined && entry.doubleTaxedIncomeCents !== undefined) {
    seeded = { ...seeded, doubleTaxedIncomeCents: entry.doubleTaxedIncomeCents };
  }
  if (seeded.actualOtherStateTaxPaidCents === undefined && entry.actualOtherStateTaxPaidCents !== undefined) {
    seeded = { ...seeded, actualOtherStateTaxPaidCents: entry.actualOtherStateTaxPaidCents };
  }
  return seeded;
}

export function setOtherStateCredit(
  input: TaxReturnInputDraft,
  index: number,
  otherState: ResidencyStateCode,
  field: OstcMoneyField,
  cents: number | undefined,
): TaxReturnInputDraft {
  const entry = residencyEntries(input)[index];
  if (!entry) return input;
  const migrateLegacy = otherStatesFor(input, index).length === 1;
  const applyField = (credit: OtherStateCreditInput) =>
    creditWithField(migrateLegacy ? seedLegacyCredit(credit, entry) : credit, field, cents);
  const existing = entry.otherStateCredits ?? [];
  const found = existing.some((credit) => credit.otherState === otherState);
  const updated = found
    ? existing.map((credit) => (credit.otherState === otherState ? applyField(credit) : credit))
    : [...existing, applyField({ otherState })];
  const credits = updated.filter((credit) => !creditIsEmpty(credit));
  const { otherStateCredits: _previous, ...entryWithoutCredits } = entry;
  const { doubleTaxedIncomeCents: _doubleTaxed, actualOtherStateTaxPaidCents: _taxPaid, ...entryWithoutLegacy } = entryWithoutCredits;
  const rest = migrateLegacy ? entryWithoutLegacy : entryWithoutCredits;
  return replaceEntry(input, index, credits.length > 0 ? { ...rest, otherStateCredits: credits } : rest);
}

function moneyIssues(entry: StateResidency, index: number): MultiStateIssue[] {
  const fields: readonly ResidencyMoneyField[] = ["stateSourceIncomeCents", "doubleTaxedIncomeCents", "actualOtherStateTaxPaidCents"];
  const issues: MultiStateIssue[] = fields.flatMap((field) => {
    const value = entry[field];
    return value !== undefined && value < 0 ? [{ index, field, message: `${entry.state}: amounts cannot be negative.` }] : [];
  });
  const negativeCredit = entry.otherStateCredits?.some(
    (credit) => (credit.doubleTaxedIncomeCents ?? 0) < 0 || (credit.actualOtherStateTaxPaidCents ?? 0) < 0,
  );
  if (negativeCredit) issues.push({ index, field: "otherStateCredits", message: `${entry.state}: credit amounts cannot be negative.` });
  return issues;
}

function dateIssues(entry: StateResidency, index: number, taxYear: number): MultiStateIssue[] {
  const issues: MultiStateIssue[] = [];
  for (const field of ["startDate", "endDate"] as const) {
    const value = entry[field];
    const problem = value === undefined ? null : dateIssue(value, taxYear);
    if (problem) issues.push({ index, field, message: `${entry.state} ${field === "startDate" ? "start" : "end"} date: ${problem}` });
  }
  const { startDate, endDate } = entry;
  if (issues.length === 0 && startDate !== undefined && endDate !== undefined && startDate > endDate) {
    issues.push({ index, field: "endDate", message: `${entry.state}: residency ends before it starts.` });
  }
  return issues;
}

function ratioIssues(entry: StateResidency, index: number): MultiStateIssue[] {
  const ratio = entry.apportionmentRatio;
  if (ratio === undefined) return [];
  if (ratio < 0) return [{ index, field: "apportionmentRatio", message: `${entry.state}: income share cannot be negative.` }];
  if (entry.residency === "full_year" && ratio !== 1) {
    return [{ index, field: "apportionmentRatio", message: `${entry.state}: a full-year resident uses an income share of 1.` }];
  }
  const problem = ratioIssue(String(ratio), entry.state);
  return problem ? [{ index, field: "apportionmentRatio", message: `${entry.state}: ${problem}` }] : [];
}

export function validateResidencies(input: TaxReturnInputDraft): MultiStateIssue[] {
  const entries = residencyEntries(input);
  const seen = new Map<string, number>();
  const issues: MultiStateIssue[] = [];
  entries.forEach((entry, index) => {
    const first = seen.get(entry.state);
    if (first !== undefined) {
      issues.push({ index, field: "state", message: `${entry.state} is listed more than once. Keep one entry per state.` });
    } else {
      seen.set(entry.state, index);
    }
    issues.push(...dateIssues(entry, index, input.taxYear), ...ratioIssues(entry, index), ...moneyIssues(entry, index));
  });
  return issues;
}

export function homeStateMissing(input: TaxReturnInputDraft): ResidencyStateCode | null {
  const entries = residencyEntries(input);
  const home = homeStateCode(input);
  if (entries.length === 0 || home === null) return null;
  return entries.some((entry) => entry.state === home) ? null : home;
}

export function multiStateSummaryRows(result: TaxCalculationResult | null | undefined): MultiStateSummaryRow[] {
  return (result?.stateReturns ?? []).map((row) => ({
    code: row.code,
    residency: row.residency,
    apportionmentRatio: row.apportionmentRatio,
    taxBeforeCreditsCents: row.apportionedTaxBeforeCreditsCents,
    otherStateCreditCents: row.otherStateTaxCreditCents,
    netTaxCents: row.totalTaxCents,
  }));
}
