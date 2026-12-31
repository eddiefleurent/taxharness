import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { FamilyFilingItem } from "../../tax/index.js";
import { type ReturnTaxParams, taxParamsFor } from "../../tax/index.js";
import { type ContinuationStatement, type FormFieldValues, formatIrsDollarString } from "../field-format.js";

export const ATTACHED_IDENTITY_CODE = "ATTACHED_FORMS_IDENTITY";
export const PREFILLED_IDENTITY_CODES: ReadonlySet<string> = new Set([
  ATTACHED_IDENTITY_CODE,
  "SCHEDULE_8812_IDENTITY",
  "FORM_2555_SPOUSE_IDENTITY",
  "FORM_5329_SPOUSE_IDENTITY",
  "FORM_8889_SPOUSE_IDENTITY",
  "FORM_8915F_SPOUSE_IDENTITY",
]);

interface SupportingFormCopy {
  suffix: string;
  label: string;
  values: FormFieldValues;
  pageIndices?: readonly number[];
}

export interface SupportingFormFields extends FormFieldValues {
  manualSteps: FamilyFilingItem[];
  divergence?: FamilyFilingItem;
  extraCopies?: SupportingFormCopy[];
}

export type SupportingFormMapper = (input: TaxReturnInput, result: TaxCalculationResult) => SupportingFormFields;

export interface SupportingFieldWriter {
  amount(field: string, cents: number): void;
  nonZero(field: string, cents: number): void;
  note(field: string, value: string): void;
  check(field: string, checked?: boolean): void;
  step(item: FamilyFilingItem): void;
  diverge(item: FamilyFilingItem): void;
  addCopy(copy: SupportingFormCopy): void;
  addContinuation(statement: ContinuationStatement): void;
  done(): SupportingFormFields;
}

export function supportingFieldWriter(mode: RoundingMode): SupportingFieldWriter {
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};
  const manualSteps: FamilyFilingItem[] = [];
  const extraCopies: SupportingFormCopy[] = [];
  const continuations: ContinuationStatement[] = [];
  let divergence: FamilyFilingItem | undefined;
  return {
    amount(field, cents) {
      text[field] = formatIrsDollarString(cents, mode);
    },
    nonZero(field, cents) {
      if (cents !== 0) text[field] = formatIrsDollarString(cents, mode);
    },
    note(field, value) {
      text[field] = value;
    },
    check(field, checked = true) {
      checkboxes[field] = checked;
    },
    step(item) {
      manualSteps.push(item);
    },
    diverge(item) {
      divergence ??= item;
    },
    addCopy(copy) {
      extraCopies.push(copy);
    },
    addContinuation(statement) {
      continuations.push(statement);
    },
    done() {
      return {
        text,
        checkboxes,
        warnings: [],
        manualSteps,
        ...(divergence && { divergence }),
        ...(extraCopies.length > 0 && { extraCopies }),
        ...(continuations.length > 0 && { continuations }),
      };
    },
  };
}

export function returnParams(input: TaxReturnInput): ReturnTaxParams {
  return taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
}

export function includedW2s(input: TaxReturnInput): TaxReturnInput["w2s"] {
  return returnParams(input).includesSpouseWages ? input.w2s : input.w2s.filter((w2) => w2.owner !== "spouse");
}

export function positive(cents: number): number {
  return Math.max(0, cents);
}

export function minus(a: number, b: number): number {
  return sumSafeCents([a, -b]);
}

export function divergence(code: string, form: string, detail: string): FamilyFilingItem {
  return { code, message: `${form} was not attached: ${detail} Review and complete ${form} before filing.` };
}
