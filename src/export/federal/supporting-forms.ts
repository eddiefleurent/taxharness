import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AttachedIrsForm, FamilyFilingItem } from "../../tax/index.js";
import { acroFormTemplatesForYear, hasFormTemplateForYear } from "../acroform-manifest.js";
import { hasOfficialAcroFormTemplates } from "../acroform-years.js";
import { expandExportInput, parseExportInput } from "../parse-export-input.js";
import { form461Triggered, mapForm461Fields } from "./f461-fields.js";
import { form982Triggered, mapForm982Fields } from "./f982-fields.js";
import { mapSchedule1Fields, scheduleOneTriggered } from "./f1040s1-fields.js";
import { mapSchedule12026Fields } from "./f1040s1-fields-2026.js";
import { mapSchedule1AFields, scheduleOneATriggered } from "./f1040s1a-fields.js";
import { mapSchedule1A2026Fields } from "./f1040s1a-fields-2026.js";
import { mapSchedule2Fields, scheduleTwoTriggered } from "./f1040s2-fields.js";
import { mapSchedule22026Fields } from "./f1040s2-fields-2026.js";
import { mapSchedule3Fields, scheduleThreeTriggered } from "./f1040s3-fields.js";
import { mapSchedule32026Fields } from "./f1040s3-fields-2026.js";
import { mapScheduleAFields, scheduleATriggered } from "./f1040sa-fields.js";
import { mapScheduleCFields, scheduleCTriggered } from "./f1040sc-fields.js";
import { mapScheduleEFields, scheduleETriggered } from "./f1040se-fields.js";
import { mapScheduleEicFields, scheduleEicTriggered } from "./f1040sei-fields.js";
import { mapScheduleFFields, scheduleFTriggered } from "./f1040sf-fields.js";
import { mapScheduleHFields, scheduleHTriggered } from "./f1040sh-fields.js";
import { mapScheduleJFields, scheduleJTriggered } from "./f1040sj-fields.js";
import { mapScheduleRFields, scheduleRTriggered } from "./f1040sr-fields.js";
import { mapScheduleSeFields, scheduleSeTriggered } from "./f1040sse-fields.js";
import { form1116Triggered, mapForm1116Fields } from "./f1116-fields.js";
import { form2106Triggered, mapForm2106Fields } from "./f2106-fields.js";
import { form2210Triggered, mapForm2210Fields } from "./f2210-fields.js";
import { form2441Triggered, mapForm2441Fields } from "./f2441-fields.js";
import { mapForm24412026Fields } from "./f2441-fields-2026.js";
import { form2555Triggered, mapForm2555Fields } from "./f2555-fields.js";
import { form3903Triggered, mapForm3903Fields } from "./f3903-fields.js";
import { form4137Triggered, mapForm4137Fields } from "./f4137-fields.js";
import { form4562Triggered, mapForm4562Fields } from "./f4562-fields.js";
import { form4684Triggered, mapForm4684Fields } from "./f4684-fields.js";
import { form4797Triggered, mapForm4797Fields } from "./f4797-fields.js";
import { form4952Triggered, mapForm4952Fields } from "./f4952-fields.js";
import { form5329Triggered, mapForm5329Fields } from "./f5329-fields.js";
import { mapForm53292026Fields } from "./f5329-fields-2026.js";
import { form5695Triggered, mapForm5695Fields } from "./f5695-fields.js";
import { form6251Triggered, mapForm6251Fields } from "./f6251-fields.js";
import { form6252Triggered, mapForm6252Fields } from "./f6252-fields.js";
import { form6781Triggered, mapForm6781Fields } from "./f6781-fields.js";
import { form7206Triggered, mapForm7206Fields } from "./f7206-fields.js";
import { form8283Triggered, mapForm8283Fields } from "./f8283-fields.js";
import { form8396Triggered, mapForm8396Fields } from "./f8396-fields.js";
import { form8582Triggered, mapForm8582Fields } from "./f8582-fields.js";
import { form8606Triggered, mapForm8606Fields, mapSpouseForm8606Fields, spouseForm8606Triggered } from "./f8606-fields.js";
import { form8615Triggered, mapForm8615Fields } from "./f8615-fields.js";
import { form8801Triggered, mapForm8801Fields } from "./f8801-fields.js";
import { form8815Triggered, mapForm8815Fields } from "./f8815-fields.js";
import { form8824Triggered, mapForm8824Fields } from "./f8824-fields.js";
import { form8829Triggered, mapForm8829Fields } from "./f8829-fields.js";
import { form8839Triggered, mapForm8839Fields } from "./f8839-fields.js";
import { mapForm88392026Fields } from "./f8839-fields-2026.js";
import { form8853Triggered, mapForm8853Fields } from "./f8853-fields.js";
import { form8863Triggered, mapForm8863Fields } from "./f8863-fields.js";
import { form8880Triggered, mapForm8880Fields } from "./f8880-fields.js";
import { form8889Triggered, mapForm8889Fields } from "./f8889-fields.js";
import { form8915fTriggered, mapForm8915FFields } from "./f8915f-fields.js";
import { form8919Triggered, mapForm8919Fields } from "./f8919-fields.js";
import { form8958Triggered, mapForm8958Fields } from "./f8958-fields.js";
import { form8959Triggered, mapForm8959Fields } from "./f8959-fields.js";
import { mapForm89592026Fields } from "./f8959-fields-2026.js";
import { form8960Triggered, mapForm8960Fields } from "./f8960-fields.js";
import { form8962Triggered, mapForm8962Fields } from "./f8962-fields.js";
import { form8995Triggered, mapForm8995Fields } from "./f8995-fields.js";
import { mapForm89952026Fields } from "./f8995-fields-2026.js";
import { form8995aTriggered, mapForm8995AFields } from "./f8995a-fields.js";
import { mapForm8995A2026Fields } from "./f8995a-fields-2026.js";
import { form8997Triggered, mapForm8997Fields } from "./f8997-fields.js";
import {
  type CoreAttachedFormKey,
  compareIrsAttachmentKeys,
  deriveSupportingFormKeys,
  type SupportingIrsFormKey,
} from "./irs-attachment-order.js";
import {
  ATTACHED_IDENTITY_CODE,
  PREFILLED_IDENTITY_CODES,
  type SupportingFormFields,
  type SupportingFormMapper,
} from "./supporting-kit.js";

export type { CoreAttachedFormKey, SupportingIrsFormKey };

interface SupportingFormDefinition {
  label: string;
  templateKey?: SupportingIrsFormKey;
  triggered: (input: TaxReturnInput, result: TaxCalculationResult) => boolean;
  map: SupportingFormMapper;
  mapByYear?: Readonly<Partial<Record<number, SupportingFormMapper>>>;
  unattachedStep?: FamilyFilingItem;
}

function resolveSupportingFormMapper(definition: SupportingFormDefinition, taxYear: number): SupportingFormMapper {
  return definition.mapByYear?.[taxYear] ?? definition.map;
}

const unattached = (code: string, form: string, line: string): FamilyFilingItem => ({
  code,
  message: `Complete and attach ${form} for the amounts already included on Form 1040, ${line}.`,
});

export const SUPPORTING_FORMS: Record<SupportingIrsFormKey, SupportingFormDefinition> = {
  f1040sei: {
    label: "Schedule EIC",
    triggered: scheduleEicTriggered,
    map: mapScheduleEicFields,
    unattachedStep: unattached("SCHEDULE_EIC_REQUIRED", "Schedule EIC", "line 27a"),
  },
  f1040s1: {
    label: "Schedule 1",
    triggered: scheduleOneTriggered,
    map: mapSchedule1Fields,
    mapByYear: { 2026: mapSchedule12026Fields },
    unattachedStep: unattached("SCHEDULE_1_LINES_8_10", "Schedule 1", "lines 8 and 10"),
  },
  f1040s1a: {
    label: "Schedule 1-A",
    triggered: scheduleOneATriggered,
    map: mapSchedule1AFields,
    mapByYear: { 2026: mapSchedule1A2026Fields },
  },
  f1040s2: { label: "Schedule 2", triggered: scheduleTwoTriggered, map: mapSchedule2Fields, mapByYear: { 2026: mapSchedule22026Fields } },
  f1040s3: { label: "Schedule 3", triggered: scheduleThreeTriggered, map: mapSchedule3Fields, mapByYear: { 2026: mapSchedule32026Fields } },
  f1040sa: {
    label: "Schedule A",
    triggered: scheduleATriggered,
    map: mapScheduleAFields,
    unattachedStep: unattached("SCHEDULE_A_LINE_12E", "Schedule A", "line 12e"),
  },
  f1040sc: { label: "Schedule C", triggered: scheduleCTriggered, map: mapScheduleCFields },
  f1040se: { label: "Schedule E", triggered: scheduleETriggered, map: mapScheduleEFields },
  f1040sf: { label: "Schedule F", triggered: scheduleFTriggered, map: mapScheduleFFields },
  f1040sh: {
    label: "Schedule H",
    triggered: scheduleHTriggered,
    map: mapScheduleHFields,
    unattachedStep: unattached("SCHEDULE_H_REQUIRED", "Schedule H", "Schedule 2, line 9"),
  },
  f1040sj: { label: "Schedule J", triggered: scheduleJTriggered, map: mapScheduleJFields },
  f1040sr: { label: "Schedule R", triggered: scheduleRTriggered, map: mapScheduleRFields },
  f1040sse: { label: "Schedule SE", triggered: scheduleSeTriggered, map: mapScheduleSeFields },
  f1116: { label: "Form 1116", triggered: form1116Triggered, map: mapForm1116Fields },
  f2106: { label: "Form 2106", triggered: form2106Triggered, map: mapForm2106Fields },
  f2210: {
    label: "Form 2210",
    triggered: form2210Triggered,
    map: mapForm2210Fields,
    unattachedStep: {
      code: "FORM_2210_REQUIRED",
      message:
        "Complete and attach Form 2210 (including Schedule AI or Part II, box C, D, or E, if applicable) to figure or reduce the estimated tax penalty.",
    },
  },
  f2441: { label: "Form 2441", triggered: form2441Triggered, map: mapForm2441Fields, mapByYear: { 2026: mapForm24412026Fields } },
  f2555: { label: "Form 2555", triggered: form2555Triggered, map: mapForm2555Fields },
  f3903: { label: "Form 3903", triggered: form3903Triggered, map: mapForm3903Fields },
  f4137: {
    label: "Form 4137",
    triggered: form4137Triggered,
    map: mapForm4137Fields,
    unattachedStep: unattached("FORM_4137_REQUIRED", "Form 4137", "Schedule 2, line 5"),
  },
  f4562: { label: "Form 4562", triggered: form4562Triggered, map: mapForm4562Fields },
  f461: { label: "Form 461", triggered: form461Triggered, map: mapForm461Fields },
  f4684: { label: "Form 4684", triggered: form4684Triggered, map: mapForm4684Fields },
  f4797: {
    label: "Form 4797",
    triggered: form4797Triggered,
    map: mapForm4797Fields,
    unattachedStep: unattached("FORM_4797_REQUIRED", "Form 4797", "Schedule 1, line 4"),
  },
  f4952: { label: "Form 4952", triggered: form4952Triggered, map: mapForm4952Fields },
  f5329: { label: "Form 5329", triggered: form5329Triggered, map: mapForm5329Fields, mapByYear: { 2026: mapForm53292026Fields } },
  f5695: { label: "Form 5695", triggered: form5695Triggered, map: mapForm5695Fields },
  f6251: { label: "Form 6251", triggered: form6251Triggered, map: mapForm6251Fields },
  f6252: { label: "Form 6252", triggered: form6252Triggered, map: mapForm6252Fields },
  f6781: { label: "Form 6781", triggered: form6781Triggered, map: mapForm6781Fields },
  f7206: { label: "Form 7206", triggered: form7206Triggered, map: mapForm7206Fields },
  f8283: { label: "Form 8283", triggered: form8283Triggered, map: mapForm8283Fields },
  f8396: { label: "Form 8396", triggered: form8396Triggered, map: mapForm8396Fields },
  f8582: { label: "Form 8582", triggered: form8582Triggered, map: mapForm8582Fields },
  f8606: {
    label: "Form 8606",
    triggered: form8606Triggered,
    map: mapForm8606Fields,
    unattachedStep: unattached("FORM_8606_LINE_4B", "Form 8606", "line 4b"),
  },
  f8606_spouse: {
    label: "Form 8606 (Spouse)",
    templateKey: "f8606",
    triggered: spouseForm8606Triggered,
    map: mapSpouseForm8606Fields,
    unattachedStep: unattached("FORM_8606_SPOUSE_LINE_4B", "Form 8606 (Spouse)", "line 4b"),
  },
  f8615: {
    label: "Form 8615",
    triggered: form8615Triggered,
    map: mapForm8615Fields,
    unattachedStep: unattached("FORM_8615_REQUIRED", "Form 8615", "line 16"),
  },
  f8801: { label: "Form 8801", triggered: form8801Triggered, map: mapForm8801Fields },
  f8815: { label: "Form 8815", triggered: form8815Triggered, map: mapForm8815Fields },
  f8824: { label: "Form 8824", triggered: form8824Triggered, map: mapForm8824Fields },
  f8829: { label: "Form 8829", triggered: form8829Triggered, map: mapForm8829Fields },
  f8839: { label: "Form 8839", triggered: form8839Triggered, map: mapForm8839Fields, mapByYear: { 2026: mapForm88392026Fields } },
  f8853: { label: "Form 8853", triggered: form8853Triggered, map: mapForm8853Fields },
  f8863: {
    label: "Form 8863",
    triggered: form8863Triggered,
    map: mapForm8863Fields,
    unattachedStep: unattached("FORM_8863_REQUIRED", "Form 8863", "lines 20 or 29"),
  },
  f8880: { label: "Form 8880", triggered: form8880Triggered, map: mapForm8880Fields },
  f8889: { label: "Form 8889", triggered: form8889Triggered, map: mapForm8889Fields },
  f8915f: { label: "Form 8915-F", triggered: form8915fTriggered, map: mapForm8915FFields },
  f8919: {
    label: "Form 8919",
    triggered: form8919Triggered,
    map: mapForm8919Fields,
    unattachedStep: unattached("FORM_8919_REQUIRED", "Form 8919", "Schedule 2, line 6"),
  },
  f8958: { label: "Form 8958", triggered: form8958Triggered, map: mapForm8958Fields },
  f8959: { label: "Form 8959", triggered: form8959Triggered, map: mapForm8959Fields, mapByYear: { 2026: mapForm89592026Fields } },
  f8960: { label: "Form 8960", triggered: form8960Triggered, map: mapForm8960Fields },
  f8962: {
    label: "Form 8962",
    triggered: form8962Triggered,
    map: mapForm8962Fields,
    unattachedStep: unattached("FORM_8962_REQUIRED", "Form 8962", "lines 17 or 31"),
  },
  f8995: { label: "Form 8995", triggered: form8995Triggered, map: mapForm8995Fields, mapByYear: { 2026: mapForm89952026Fields } },
  f8995a: { label: "Form 8995-A", triggered: form8995aTriggered, map: mapForm8995AFields, mapByYear: { 2026: mapForm8995A2026Fields } },
  f8997: { label: "Form 8997", triggered: form8997Triggered, map: mapForm8997Fields },
  f982: { label: "Form 982", triggered: form982Triggered, map: mapForm982Fields },
};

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
