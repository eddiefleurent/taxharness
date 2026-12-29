import { type EngineWarning, isW2Jurisdiction, type WarningReadinessPolicy, warningReadinessPolicy } from "./core/index.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import type { TaxCalculationResult } from "./engine.js";
import { type AttachedIrsForms, familyFilingReadiness } from "./family-filing-readiness.js";
import { scopeFences } from "./scope-fences.js";
import { provisionalWarningPolicyOverrides } from "./state-scope-fences.js";
import type { ProvisionalParamEntry } from "./states/provisional-params.js";
import type { SupportingFormDefinition } from "./supporting-forms.js";

export { isW2Jurisdiction };

export interface FilingReadinessReason {
  code: string;
  message: string;
  confirmable?: boolean;
  confirmLabel?: string;
}

export interface FilingReadiness {
  status: "draft" | "ready";
  reasons: FilingReadinessReason[];
  manualSteps: FilingReadinessReason[];
}

const STATE_ACROFORM_FALLBACK_CODES = new Set([
  "STATE_ACROFORM_SHARED_FIELD_UNSAFE",
  "STATE_ACROFORM_RESIDENCY_UNSUPPORTED",
  "STATE_ACROFORM_TEMPLATE_MISSING",
  "STATE_ACROFORM_FIELD_UNMAPPED",
]);

export function isTemplateOutageReason(code: string): boolean {
  return code.includes("TEMPLATE_MISSING") || code.includes("TEMPLATE_LOAD_ERROR") || STATE_ACROFORM_FALLBACK_CODES.has(code);
}

export function isTemplateOutageOnlyReadiness(readiness: FilingReadiness | null | undefined): boolean {
  return !!readiness && readiness.reasons.length > 0 && readiness.reasons.every((reason) => isTemplateOutageReason(reason.code));
}

const unresolvedW2Owners = new WeakSet<object>();

export function markUnresolvedW2Owners<T extends object>(input: T): T {
  unresolvedW2Owners.add(input);
  return input;
}

export function hasUnresolvedW2Owners(input: unknown): boolean {
  return typeof input === "object" && input !== null && unresolvedW2Owners.has(input);
}

export interface FilingReadinessOptions {
  readonly supportingForms?: readonly SupportingFormDefinition[];
  readonly provisionalParams?: Readonly<Record<string, ProvisionalParamEntry>>;
  readonly attachedForms?: AttachedIrsForms;
  readonly manualSteps?: readonly FilingReadinessReason[];
}

export function filingReadiness(
  input: TaxReturnInputDraft | undefined,
  result: TaxCalculationResult,
  additionalReasons: readonly FilingReadinessReason[] = [],
  options?: FilingReadinessOptions,
): FilingReadiness {
  const family = familyFilingReadiness(input, result, options?.attachedForms);
  const fences = scopeFences(input, result, options?.supportingForms);
  const reasons: FilingReadinessReason[] = [...additionalReasons, ...family.reasons, ...fences.reasons];
  const manualSteps: FilingReadinessReason[] = [...family.manualSteps, ...fences.manualSteps];
  const reasonCodes = new Set(reasons.map((item) => item.code));
  const manualStepCodes = new Set(manualSteps.map((item) => item.code));
  const addReason = (code: string, message: string, manualStep?: string, confirmable?: boolean, confirmLabel?: string): void => {
    const meta = confirmable ? { confirmable: true, ...(confirmLabel ? { confirmLabel } : {}) } : {};
    if (!reasonCodes.has(code)) {
      reasonCodes.add(code);
      reasons.push({ code, message, ...meta });
    }
    if (manualStep && !manualStepCodes.has(code)) {
      manualStepCodes.add(code);
      manualSteps.push({ code, message: manualStep, ...meta });
    }
  };

  const reviewedWarnings = new Set(input?.reviewedWarnings ?? []);
  const provisionalOverrides = provisionalWarningPolicyOverrides(options?.provisionalParams);
  const resolvePolicy = (code: string): WarningReadinessPolicy | undefined =>
    provisionalOverrides.get(code) ?? warningReadinessPolicy(code);
  const evaluateWarningArrays = (
    sources: ReadonlyArray<{
      readonly warnings: readonly EngineWarning[];
      readonly taxableIncomeCents?: number;
      readonly isFederal: boolean;
    }>,
  ): void => {
    const blockingWarningsByCode = new Map<string, string[]>();
    for (const source of sources) {
      for (const warning of source.warnings) {
        if (source.isFederal && (warning.code === "W2_OWNER_UNCONFIRMED" || warning.code === "W2_STATE_MISSING")) continue;
        const policy = resolvePolicy(warning.code);
        if (policy?.requiresTaxableIncome && (source.taxableIncomeCents === undefined || source.taxableIncomeCents <= 0)) continue;
        if (policy?.disposition === "advisory") continue;
        if (policy?.disposition === "confirmable" && reviewedWarnings.has(warning.code)) continue;
        const existing = blockingWarningsByCode.get(warning.code);
        if (existing) existing.push(warning.message);
        else blockingWarningsByCode.set(warning.code, [warning.message]);
      }
    }
    const nyIsIt203 =
      (result.stateReturns?.find((entry) => entry.code === "NY")?.formName ??
        (result.state.code === "NY" ? result.state.formName : undefined)) === "Form IT-203";
    const ordered = [...blockingWarningsByCode.entries()].sort(([a], [b]) => a.localeCompare(b));
    for (const [code, messages] of ordered) {
      const policy = resolvePolicy(code);
      const isConfirmable = policy?.disposition === "confirmable";
      const nyIt203Mctmt = code === "NY_MCTMT_ZONE_REVIEW" && nyIsIt203;
      const reason = nyIt203Mctmt
        ? "New York MCTMT may apply to self-employment earnings over the threshold in the MCTD on Form IT-203 (lines 52b-52f), but the MCTMT zone (nyLocalResidency.mctmtZone) has not been selected, so MCTMT is not calculated."
        : (policy?.reason ??
          ([...new Set(messages)].filter(Boolean).join(" ") || `Unclassified warning (${code}) requires manual review.`));
      const manualStep = nyIt203Mctmt
        ? "Complete Form MTA-305 and enter MCTMT on Form IT-203 lines 52b-52f before filing."
        : policy?.manualStep;
      addReason(code, reason, manualStep, isConfirmable, isConfirmable ? (policy.confirmLabel ?? "Confirm as accurate") : undefined);
    }
  };

  evaluateWarningArrays([
    { warnings: result.state.warnings, taxableIncomeCents: result.state.taxableIncomeCents, isFederal: false },
    ...(result.stateReturns ?? []).map((entry) => ({
      warnings: entry.warnings,
      taxableIncomeCents: entry.taxableIncomeCents,
      isFederal: false,
    })),
  ]);

  if (input?.carryoverLedger && !input.carryoverLedger.reviewed) {
    const policy = warningReadinessPolicy("CARRYOVER_REVIEW");
    addReason(
      "CARRYOVER_REVIEW",
      policy?.reason ??
        "Verify opening balances, prior activity, filing status and expected issuers, then mark carryoverLedger.reviewed true.",
      policy?.manualStep,
    );
  }

  const invariantsByCode = new Map<string, string[]>();
  for (const item of result.invariants) {
    const existing = invariantsByCode.get(item.code);
    if (existing) existing.push(item.message);
    else invariantsByCode.set(item.code, [item.message]);
  }
  for (const [code, messages] of invariantsByCode) {
    addReason(
      code,
      code === "FTC_FORM_1116_REQUIRED"
        ? "Reported foreign tax exceeds the supported direct-credit handling; review Form 1116 requirements."
        : messages.join(" "),
    );
  }

  evaluateWarningArrays([{ warnings: result.warnings, isFederal: true }]);

  if (
    hasUnresolvedW2Owners(input) ||
    (input?.w2s ?? []).some((w2) => w2.ownerUncertain) ||
    result.warnings.some((item) => item.code === "W2_OWNER_UNCONFIRMED")
  ) {
    const policy = warningReadinessPolicy("W2_OWNER_UNCONFIRMED");
    addReason(
      "W2_OWNER_UNCONFIRMED",
      policy?.reason ?? "Confirm w2s[i].owner and set w2s[i].ownerUncertain to false on each W-2.",
      policy?.manualStep,
    );
  }
  if (
    (input?.w2s ?? []).some((w2) => (w2.box17StateWithheldCents ?? 0) > 0 && !isW2Jurisdiction(w2.state)) ||
    result.warnings.some((item) => item.code === "W2_STATE_MISSING")
  ) {
    const policy = warningReadinessPolicy("W2_STATE_MISSING");
    addReason(
      "W2_STATE_MISSING",
      policy?.reason ?? "Set w2s[i].state to a 2-letter state code for each W-2 with state withholding.",
      policy?.manualStep,
    );
  }

  if (options?.manualSteps && options.manualSteps.length > 0) {
    const seenManualSteps = new Set(manualSteps.map((item) => `${item.code}\0${item.message}`));
    for (const step of options.manualSteps) {
      const key = `${step.code}\0${step.message}`;
      if (!seenManualSteps.has(key)) {
        seenManualSteps.add(key);
        manualSteps.push(step);
      }
    }
  }

  return { status: reasons.length ? "draft" : "ready", reasons, manualSteps };
}
