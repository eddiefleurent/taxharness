import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AttachedIrsForm, FamilyFilingItem } from "../../tax/index.js";
import { acroFormTemplatesForYear, hasFormTemplateForYear } from "../acroform-manifest.js";
import { hasOfficialAcroFormTemplates } from "../acroform-years.js";
import { expandExportInput, parseExportInput } from "../parse-export-input.js";
import {
  type CoreAttachedFormKey,
  compareIrsAttachmentKeys,
  deriveSupportingFormKeys,
  type SupportingIrsFormKey,
} from "./irs-attachment-order.js";
import { SUPPORTING_FORMS, type SupportingFormDefinition } from "./supporting-forms-registry.js";
import {
  ATTACHED_IDENTITY_CODE,
  PREFILLED_IDENTITY_CODES,
  type SupportingFormFields,
  type SupportingFormMapper,
} from "./supporting-kit.js";

export type { CoreAttachedFormKey, SupportingIrsFormKey };
export { SUPPORTING_FORMS };

function resolveSupportingFormMapper(definition: SupportingFormDefinition, taxYear: number): SupportingFormMapper {
  return definition.mapByYear?.[taxYear] ?? definition.map;
}

export const SUPPORTING_FORM_KEYS: readonly SupportingIrsFormKey[] = deriveSupportingFormKeys();

export type SupportingTemplates = Partial<Record<SupportingIrsFormKey, Uint8Array>>;

export interface SupportingTemplateLoadFailure {
  key: SupportingIrsFormKey;
  reason: "missing" | "load_error";
}

interface SupportingTemplateLoadResult {
  templates: SupportingTemplates;
  failures: SupportingTemplateLoadFailure[];
}

export interface SupportingFormPlan {
  attach: Array<{ key: SupportingIrsFormKey; label: string; values: SupportingFormFields }>;
  attached: ReadonlySet<SupportingIrsFormKey>;
  manualSteps: FamilyFilingItem[];
  reasons: FamilyFilingItem[];
}

export const CORE_FORM_LABELS: Record<CoreAttachedFormKey, string> = {
  f1040sb: "Schedule B",
  f1040sd: "Schedule D",
  f1040s8: "Schedule 8812",
  f8949: "Form 8949",
};

interface TriggeredSupportingFormsOptions {
  parsedInput?: TaxReturnInput;
  includeUnsupportedYears?: boolean;
}

export function withCoreIdentityForms(
  steps: readonly FamilyFilingItem[],
  coreAttached: readonly CoreAttachedFormKey[],
  identityPrefilled: boolean,
): FamilyFilingItem[] {
  if (identityPrefilled) return steps.filter((step) => !PREFILLED_IDENTITY_CODES.has(step.code));
  if (coreAttached.length === 0) return [...steps];
  const extra = [...coreAttached]
    .sort(compareIrsAttachmentKeys)
    .map((key) => CORE_FORM_LABELS[key])
    .join(", ");
  return steps.map((step) =>
    step.code === ATTACHED_IDENTITY_CODE ? { ...step, message: `${step.message.replace(/\.$/, "")}, ${extra}.` } : step,
  );
}

export function supportingTemplateKey(key: SupportingIrsFormKey): SupportingIrsFormKey {
  return SUPPORTING_FORMS[key].templateKey ?? key;
}

export function attachedIrsFormSet(keys: Iterable<string>): Set<AttachedIrsForm> {
  return new Set(
    [...keys].filter((key): key is AttachedIrsForm => key !== "f1040sh" && key !== "f8615" && key !== "f4137" && key !== "f8919"),
  );
}

export function triggeredSupportingForms(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
  options?: TriggeredSupportingFormsOptions,
): SupportingIrsFormKey[] {
  if (!options?.includeUnsupportedYears && !hasOfficialAcroFormTemplates(result.federal.taxYear)) return [];
  const input = options?.parsedInput ? expandExportInput(options.parsedInput) : parseExportInput(rawInput);
  return SUPPORTING_FORM_KEYS.filter((key) => SUPPORTING_FORMS[key].triggered(input, result));
}

export function supportingFormDivergences(raw: TaxReturnInputDraft, result: TaxCalculationResult, parsed?: TaxReturnInput) {
  if (!hasOfficialAcroFormTemplates(result.federal.taxYear)) return [];
  const input = parsed ? expandExportInput(parsed) : parseExportInput(raw);
  return SUPPORTING_FORM_KEYS.flatMap((key) => {
    if (!SUPPORTING_FORMS[key].triggered(input, result)) return [];
    const { divergence } = resolveSupportingFormMapper(SUPPORTING_FORMS[key], result.federal.taxYear)(input, result);
    return divergence ? [{ key, reason: divergence }] : [];
  });
}

export function supportingFormDivergenceReasons(raw: TaxReturnInputDraft, result: TaxCalculationResult, parsed?: TaxReturnInput) {
  return supportingFormDivergences(raw, result, parsed).map(({ reason }) => reason);
}

export function planSupportingForms(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
  templates: SupportingTemplates,
  loadFailures: readonly SupportingTemplateLoadFailure[] = [],
): SupportingFormPlan {
  const input = parseExportInput(rawInput);
  const attach: SupportingFormPlan["attach"] = [];
  const manualSteps: FamilyFilingItem[] = [];
  const reasons: FamilyFilingItem[] = [];
  const failureByKey = new Map(loadFailures.map((failure) => [failure.key, failure.reason]));
  for (const key of triggeredSupportingForms(input, result, {
    parsedInput: input,
    includeUnsupportedYears: acroFormTemplatesForYear(result.federal.taxYear) !== undefined,
  })) {
    const definition = SUPPORTING_FORMS[key];
    const values = resolveSupportingFormMapper(definition, result.federal.taxYear)(input, result);
    if (values.divergence) {
      manualSteps.push(values.divergence);
      reasons.push(values.divergence);
      continue;
    }
    const templateKey = supportingTemplateKey(key);
    const hasTemplateBytes = Boolean(templates[key] ?? templates[templateKey]);
    if (!hasTemplateBytes || !hasFormTemplateForYear(result.federal.taxYear, templateKey)) {
      if (definition.unattachedStep) manualSteps.push(definition.unattachedStep);
      const failureReason = failureByKey.get(templateKey) ?? failureByKey.get(key) ?? "missing";
      const code =
        failureReason === "load_error"
          ? `SUPPORTING_TEMPLATE_LOAD_ERROR_${key.toUpperCase()}`
          : `SUPPORTING_TEMPLATE_MISSING_${key.toUpperCase()}`;
      reasons.push({
        code,
        message: `${definition.label} PDF template could not be ${failureReason === "load_error" ? "loaded" : "found"}; complete and attach ${definition.label} before filing.`,
      });
      continue;
    }
    attach.push({ key, label: definition.label, values });
    manualSteps.push(...values.manualSteps);
  }
  if (attach.length > 0) {
    manualSteps.unshift({
      code: ATTACHED_IDENTITY_CODE,
      message: `Enter the name(s) and social security number shown on Form 1040 on each attached form: ${attach.map((form) => form.label).join(", ")}.`,
    });
  }
  return { attach, attached: new Set(attach.map((form) => form.key)), manualSteps, reasons };
}

export async function loadSupportingTemplates(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
  load: (key: SupportingIrsFormKey) => Promise<Uint8Array | undefined>,
): Promise<SupportingTemplateLoadResult> {
  const keys = triggeredSupportingForms(rawInput, result, {
    includeUnsupportedYears: acroFormTemplatesForYear(result.federal.taxYear) !== undefined,
  });
  const templateKeys = [...new Set(keys.map(supportingTemplateKey))];
  const templates: SupportingTemplates = {};
  const failures: SupportingTemplateLoadFailure[] = [];
  await Promise.all(
    templateKeys.map(async (key) => {
      if (!hasFormTemplateForYear(result.federal.taxYear, key)) {
        failures.push({ key, reason: "missing" });
        return;
      }
      try {
        const bytes = await load(key);
        if (bytes) templates[key] = bytes;
        else failures.push({ key, reason: "missing" });
      } catch {
        failures.push({ key, reason: "load_error" });
      }
    }),
  );
  return { templates, failures };
}
