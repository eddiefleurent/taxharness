import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { FEDERAL_FORM_SOURCES, FEDERAL_FORM_SOURCES_2026 } from "./acroform-packet-federal-sources.js";
import type { FormSource } from "./acroform-packet-source-kit.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "./federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "./federal/f1040-fields-2026.js";
import { SCHEDULE_1A_FIELDS } from "./federal/f1040s1a-fields.js";
import { SCHEDULE_1A_2026_FIELDS } from "./federal/f1040s1a-fields-2026.js";
import { SCHEDULE_2_FIELDS } from "./federal/f1040s2-fields.js";
import { SCHEDULE_2_2026_FIELDS } from "./federal/f1040s2-fields-2026.js";
import { SCHEDULE_3_FIELDS } from "./federal/f1040s3-fields.js";
import { SCHEDULE_3_2026_FIELDS } from "./federal/f1040s3-fields-2026.js";
import { type SCHEDULE_E_FIELDS, scheduleEFieldsForYear } from "./federal/f1040se-field-defs.js";
import { type SCHEDULE_F_FIELDS, scheduleFFieldsForYear } from "./federal/f1040sf-fields.js";
import { type SCHEDULE_SE_FIELDS, scheduleSeFieldsForYear } from "./federal/f1040sse-fields.js";
import { FORM_1116_FIELDS } from "./federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "./federal/f1116-fields-2026.js";
import { type FORM_4952_FIELDS, form4952FieldsForYear } from "./federal/f4952-fields.js";
import { FORM_5329_FIELDS, type Form5329FieldMap } from "./federal/f5329-fields.js";
import { FORM_5329_2026_FIELDS } from "./federal/f5329-fields-2026.js";
import { FORM_5695_FIELDS, form5695Fields2026 } from "./federal/f5695-fields.js";
import { type FORM_8582_FIELDS, form8582FieldsForYear, form8582PartFiveRow, form8582PartFourRow } from "./federal/f8582-fields.js";
import { type FORM_8606_FIELDS, form8606FieldsForYear } from "./federal/f8606-fields.js";
import { type FORM_8815_FIELDS, form8815FieldsForYear } from "./federal/f8815-fields.js";
import { type FORM_8824_FIELDS, form8824FieldsForYear } from "./federal/f8824-fields.js";
import { FORM_8959_FIELDS } from "./federal/f8959-fields.js";
import { FORM_8959_2026_FIELDS } from "./federal/f8959-fields-2026.js";
import { type FORM_8962_FIELDS, form8962FieldsForYear } from "./federal/f8962-fields.js";
import type { FormFieldValues } from "./field-format.js";

type Form1040FieldMapper = (rawInput: TaxReturnInputDraft, result: TaxCalculationResult, attached?: ReadonlySet<string>) => FormFieldValues;

type Form1040YearFields =
  | { readonly layout: "2025"; readonly fields: typeof FORM_1040_FIELDS }
  | { readonly layout: "2026"; readonly fields: typeof FORM_1040_2026_FIELDS };

type Schedule1AYearFields =
  | { readonly layout: "2025"; readonly fields: typeof SCHEDULE_1A_FIELDS }
  | { readonly layout: "2026"; readonly fields: typeof SCHEDULE_1A_2026_FIELDS };

type Schedule2YearFields =
  | { readonly layout: "2025"; readonly fields: typeof SCHEDULE_2_FIELDS }
  | { readonly layout: "2026"; readonly fields: typeof SCHEDULE_2_2026_FIELDS };

type Form5695YearFields =
  | { readonly layout: "2025"; readonly fields: typeof FORM_5695_FIELDS }
  | { readonly layout: "2026"; readonly fields: ReturnType<typeof form5695Fields2026> };

type Form8959YearFields =
  | { readonly layout: "2025"; readonly fields: typeof FORM_8959_FIELDS }
  | { readonly layout: "2026"; readonly fields: typeof FORM_8959_2026_FIELDS };

type Form8962ReconcileFields = Readonly<Record<keyof typeof FORM_8962_FIELDS, string>>;
type Form8962YearFields =
  | { readonly layout: "2025"; readonly fields: Form8962ReconcileFields }
  | { readonly layout: "2026"; readonly fields: Form8962ReconcileFields };

type Schedule3ReconcileFields = Readonly<Record<keyof typeof SCHEDULE_3_FIELDS, string>>;
type ScheduleEReconcileFields = Readonly<Record<keyof typeof SCHEDULE_E_FIELDS, string>>;
type ScheduleFReconcileFields = Readonly<Record<keyof typeof SCHEDULE_F_FIELDS, string>>;
type ScheduleSeReconcileFields = Readonly<Record<keyof typeof SCHEDULE_SE_FIELDS, string>>;
type Form1116ReconcileFields = Readonly<Record<keyof typeof FORM_1116_FIELDS, string>>;
type Form4952ReconcileFields = Readonly<Record<keyof typeof FORM_4952_FIELDS, string>>;
type Form8582ReconcileFields = Readonly<Record<keyof typeof FORM_8582_FIELDS, string>>;
type Form8606ReconcileFields = Readonly<Record<keyof typeof FORM_8606_FIELDS, string>>;
type Form8815ReconcileFields = Readonly<Record<keyof typeof FORM_8815_FIELDS, string>>;
type Form8824ReconcileFields = Readonly<Record<keyof typeof FORM_8824_FIELDS, string>>;

interface Form8582YearFields {
  readonly fields: Form8582ReconcileFields;
  readonly partFourRow: (index: number) => ReturnType<typeof form8582PartFourRow>;
  readonly partFiveRow: (index: number) => ReturnType<typeof form8582PartFiveRow>;
}

interface SupportingReconcileYearFields {
  readonly f1040s1a: Schedule1AYearFields;
  readonly f1040s2: Schedule2YearFields;
  readonly f1040s3: Schedule3ReconcileFields;
  readonly f1040se: ScheduleEReconcileFields;
  readonly f1040sf: ScheduleFReconcileFields;
  readonly f1040sse: ScheduleSeReconcileFields;
  readonly f1116: Form1116ReconcileFields;
  readonly f4952: Form4952ReconcileFields;
  readonly f5329: Form5329FieldMap;
  readonly f5695: Form5695YearFields;
  readonly f8582: Form8582YearFields;
  readonly f8606: Form8606ReconcileFields;
  readonly f8815: Form8815ReconcileFields;
  readonly f8824: Form8824ReconcileFields;
  readonly f8959: Form8959YearFields;
  readonly f8962: Form8962YearFields;
}

interface AcroFormYearPipeline {
  readonly taxYear: number;
  readonly mapForm1040Fields: Form1040FieldMapper;
  readonly form1040: Form1040YearFields;
  readonly supportingReconcile: SupportingReconcileYearFields;
  readonly federalFormSources: readonly FormSource[];
}

const PIPELINE_2025: AcroFormYearPipeline = {
  taxYear: 2025,
  mapForm1040Fields,
  form1040: { layout: "2025", fields: FORM_1040_FIELDS },
  supportingReconcile: {
    f1040s1a: { layout: "2025", fields: SCHEDULE_1A_FIELDS },
    f1040s2: { layout: "2025", fields: SCHEDULE_2_FIELDS },
    f1040s3: SCHEDULE_3_FIELDS,
    f1040se: scheduleEFieldsForYear(2025),
    f1040sf: scheduleFFieldsForYear(2025),
    f1040sse: scheduleSeFieldsForYear(2025),
    f1116: FORM_1116_FIELDS,
    f4952: form4952FieldsForYear(2025),
    f5329: FORM_5329_FIELDS,
    f5695: { layout: "2025", fields: FORM_5695_FIELDS },
    f8582: {
      fields: form8582FieldsForYear(2025),
      partFourRow: (index) => form8582PartFourRow(index, 2025),
      partFiveRow: (index) => form8582PartFiveRow(index, 2025),
    },
    f8606: form8606FieldsForYear(2025),
    f8815: form8815FieldsForYear(2025),
    f8824: form8824FieldsForYear(2025),
    f8959: { layout: "2025", fields: FORM_8959_FIELDS },
    f8962: { layout: "2025", fields: form8962FieldsForYear(2025) },
  },
  federalFormSources: FEDERAL_FORM_SOURCES,
};

const PIPELINE_2026: AcroFormYearPipeline = {
  taxYear: 2026,
  mapForm1040Fields: mapForm10402026Fields,
  form1040: { layout: "2026", fields: FORM_1040_2026_FIELDS },
  supportingReconcile: {
    f1040s1a: { layout: "2026", fields: SCHEDULE_1A_2026_FIELDS },
    f1040s2: { layout: "2026", fields: SCHEDULE_2_2026_FIELDS },
    f1040s3: { ...SCHEDULE_3_FIELDS, ...SCHEDULE_3_2026_FIELDS },
    f1040se: scheduleEFieldsForYear(2026),
    f1040sf: scheduleFFieldsForYear(2026),
    f1040sse: scheduleSeFieldsForYear(2026),
    f1116: FORM_1116_2026_FIELDS,
    f4952: form4952FieldsForYear(2026),
    f5329: FORM_5329_2026_FIELDS,
    f5695: { layout: "2026", fields: form5695Fields2026() },
    f8582: {
      fields: form8582FieldsForYear(2026),
      partFourRow: (index) => form8582PartFourRow(index, 2026),
      partFiveRow: (index) => form8582PartFiveRow(index, 2026),
    },
    f8606: form8606FieldsForYear(2026),
    f8815: form8815FieldsForYear(2026),
    f8824: form8824FieldsForYear(2026),
    f8959: { layout: "2026", fields: FORM_8959_2026_FIELDS },
    f8962: { layout: "2026", fields: form8962FieldsForYear(2026) },
  },
  federalFormSources: FEDERAL_FORM_SOURCES_2026,
};

const ACROFORM_YEAR_PIPELINES: Readonly<Record<number, AcroFormYearPipeline>> = { 2025: PIPELINE_2025, 2026: PIPELINE_2026 };

export const REGISTERED_ACROFORM_YEARS: readonly number[] = Object.keys(ACROFORM_YEAR_PIPELINES)
  .map(Number)
  .sort((a, b) => a - b);

export function acroFormYearPipeline(taxYear: number): AcroFormYearPipeline {
  return ACROFORM_YEAR_PIPELINES[taxYear] ?? PIPELINE_2025;
}

export function hasAcroFormYearPipeline(taxYear: number): boolean {
  return Object.hasOwn(ACROFORM_YEAR_PIPELINES, taxYear);
}
