import { roundToWholeDollarsCents } from "../../tax/core/money.js";
import type { RoundingMode, StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  type FilingStateCode,
  type StatePdfExportTier,
  type StateReturnResult,
  statePdfExportTier,
  statePdfFormLabel,
} from "../../tax/states/client.js";
import type { OfficialStateTemplateKey } from "../acroform-manifest.js";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import { otherStateCreditCentsOf } from "./state-field-map-kit.js";

export type StateAcroformFallbackCode = "STATE_ACROFORM_SHARED_FIELD_UNSAFE" | "STATE_ACROFORM_RESIDENCY_UNSUPPORTED";

export type StateAmountRounding = "wholeDollar" | "return" | "cents";

type StateExpectedCentsFn = (
  input: TaxReturnInputDraft,
  stateReturn: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
) => number | undefined;

type StateExpectedRadioFn = (
  input: TaxReturnInputDraft,
  stateReturn: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
) => RadioFieldValue | null | undefined;

export interface StateRadioReconcileCheck {
  field: string;
  expected: StateExpectedRadioFn;
}

type StateExpectedCheckboxFn = (
  input: TaxReturnInputDraft,
  stateReturn: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
) => boolean | string | undefined;

export interface StateCheckboxReconcileCheck {
  field: string;
  expected: StateExpectedCheckboxFn;
}

type StateExpectedTextFn = (
  input: TaxReturnInputDraft,
  stateReturn: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
) => string | undefined;

export interface StateTextReconcileCheck {
  field: string;
  expected: StateExpectedTextFn;
}

export interface StateFieldReconcileCheck {
  field: string;
  expectedCents: StateExpectedCentsFn;
  rounding?: StateAmountRounding;
  whenPresent?: boolean;
}

interface StateDigitBoxReconcileCheck {
  label: string;
  boxes: readonly string[];
  expectedCents: StateExpectedCentsFn;
  rounding?: StateAmountRounding;
}

export interface StateDollarCentPairCheck {
  label: string;
  dollarsField: string;
  centsField: string;
  expectedCents: StateExpectedCentsFn;
  rounding?: StateAmountRounding;
}

export type StateFieldRef =
  string | { readonly digitBoxes: readonly string[] } | { readonly dollarsField: string; readonly centsField: string };

export interface StateArithmeticReconcileCheck {
  label: string;
  add: readonly StateFieldRef[];
  subtract?: readonly StateFieldRef[];
  equals?: StateFieldRef | readonly StateFieldRef[];
  expectedCents?: StateExpectedCentsFn;
  minCents?: number | StateExpectedCentsFn;
  clampMinZero?: boolean;
  toleranceCents?: number;
  when?: (input: TaxReturnInputDraft, stateReturn: StateReturnResult, result: TaxCalculationResult, residency?: StateResidency) => boolean;
}

export interface StateReconciliationDescriptor {
  fields?: readonly StateFieldReconcileCheck[];
  digitBoxes?: readonly StateDigitBoxReconcileCheck[];
  dollarCentPairs?: readonly StateDollarCentPairCheck[];
  radios?: readonly StateRadioReconcileCheck[];
  checkboxes?: readonly StateCheckboxReconcileCheck[];
  textFields?: readonly StateTextReconcileCheck[];
  arithmetic?: readonly StateArithmeticReconcileCheck[];
}

export interface StateTemplateSpec {
  key: OfficialStateTemplateKey;
  label: string;
  optionalSchedule?: "ostc";
  mapFields: (
    input: TaxReturnInputDraft,
    stateReturn: StateReturnResult,
    result: TaxCalculationResult,
    residency?: StateResidency,
  ) => FormFieldValues;
  reconcile: StateReconciliationDescriptor;
}

export interface PlannedStatePdfMetadata {
  code: FilingStateCode;
  stateReturn: StateReturnResult;
  residency?: StateResidency;
  tier: StatePdfExportTier;
  formName: string;
  acroformUnavailableReason?: string;
  acroformUnavailableCode?: StateAcroformFallbackCode;
}

export interface PlannedStatePdfExport extends PlannedStatePdfMetadata {
  specs: StateTemplateSpec[];
}

export const NJ_1040_SHARED_FIELD_THRESHOLD_CENTS = 100_000_000;

export function nj1040AcroformUnsafe(s: StateReturnResult, roundingMode?: RoundingMode): boolean {
  const effectiveCents = (cents: number): number => (roundingMode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);
  return (
    effectiveCents(s.taxableIncomeCents) >= NJ_1040_SHARED_FIELD_THRESHOLD_CENTS ||
    effectiveCents(s.withholdingCents) >= NJ_1040_SHARED_FIELD_THRESHOLD_CENTS
  );
}

export function planStatePdfExportMetadata(input: TaxReturnInputDraft, result: TaxCalculationResult): PlannedStatePdfMetadata[] {
  const returns: StateReturnResult[] =
    result.stateReturns && result.stateReturns.length > 0
      ? result.stateReturns
      : result.state.status === "calculated"
        ? [result.state]
        : [];
  const residencyByState = new Map<FilingStateCode, StateResidency>((input.partYearStates ?? []).map((entry) => [entry.state, entry]));

  const planned: PlannedStatePdfMetadata[] = [];
  for (const stateReturn of returns) {
    if (stateReturn.status !== "calculated" || stateReturn.code === "none") continue;
    const code = stateReturn.code;
    const residency = residencyByState.get(code);
    const tier = statePdfExportTier(code, residency?.residency, input.taxYear);
    const shortForm = statePdfFormLabel(code, residency?.residency);
    const formName = stateReturn.formName ?? (shortForm ? `${code} ${shortForm}` : `${code} Filing Worksheet`);
    if (code === "IN" && stateReturn.formName === "Form IT-40RNR") {
      planned.push({
        code,
        stateReturn,
        residency,
        tier: "worksheet",
        formName,
        acroformUnavailableCode: "STATE_ACROFORM_RESIDENCY_UNSUPPORTED",
        acroformUnavailableReason:
          "Official IN Form IT-40RNR PDF template is not bundled (Form IT-40PNR does not apply to reciprocal wage-only county tax returns); included structured IN Form IT-40RNR filing worksheet instead.",
      });
      continue;
    }
    if (code === "MS" && residency && residency.residency !== "full_year" && otherStateCreditCentsOf(stateReturn) > 0) {
      planned.push({
        code,
        stateReturn,
        residency,
        tier: "worksheet",
        formName,
        acroformUnavailableCode: "STATE_ACROFORM_RESIDENCY_UNSUPPORTED",
        acroformUnavailableReason:
          "Mississippi Form 80-205 has no line for the credit for income tax paid to another state (Form 80-160 applies to Form 80-105 Line 18, and Form 80-205 Line 21 is limited to Form 80-401 credits); included structured MS Form 80-205 filing worksheet for manual review instead.",
      });
      continue;
    }
    planned.push({ code, stateReturn, residency, tier, formName });
  }
  return planned;
}
