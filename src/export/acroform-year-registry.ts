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
import { FORM_1116_FIELDS } from "./federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "./federal/f1116-fields-2026.js";
import { FORM_5329_FIELDS, type Form5329FieldMap } from "./federal/f5329-fields.js";
import { FORM_5329_2026_FIELDS } from "./federal/f5329-fields-2026.js";
import { FORM_8959_FIELDS } from "./federal/f8959-fields.js";
import { FORM_8959_2026_FIELDS } from "./federal/f8959-fields-2026.js";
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

type Form8959YearFields =
  | { readonly layout: "2025"; readonly fields: typeof FORM_8959_FIELDS }
  | { readonly layout: "2026"; readonly fields: typeof FORM_8959_2026_FIELDS };

type Schedule3ReconcileFields = Readonly<Record<keyof typeof SCHEDULE_3_FIELDS, string>>;
type Form1116ReconcileFields = Readonly<Record<keyof typeof FORM_1116_FIELDS, string>>;

interface SupportingReconcileYearFields {
  readonly f1040s1a: Schedule1AYearFields;
  readonly f1040s2: Schedule2YearFields;
  readonly f1040s3: Schedule3ReconcileFields;
  readonly f1116: Form1116ReconcileFields;
  readonly f5329: Form5329FieldMap;
  readonly f8959: Form8959YearFields;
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
    f1116: FORM_1116_FIELDS,
    f5329: FORM_5329_FIELDS,
    f8959: { layout: "2025", fields: FORM_8959_FIELDS },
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
    f1116: FORM_1116_2026_FIELDS,
    f5329: FORM_5329_2026_FIELDS,
    f8959: { layout: "2026", fields: FORM_8959_2026_FIELDS },
  },
  federalFormSources: FEDERAL_FORM_SOURCES_2026,
};

const ACROFORM_YEAR_PIPELINES: Readonly<Record<number, AcroFormYearPipeline>> = { 2025: PIPELINE_2025, 2026: PIPELINE_2026 };

export function acroFormYearPipeline(taxYear: number): AcroFormYearPipeline {
  return ACROFORM_YEAR_PIPELINES[taxYear] ?? PIPELINE_2025;
}

export function hasAcroFormYearPipeline(taxYear: number): boolean {
  return Object.hasOwn(ACROFORM_YEAR_PIPELINES, taxYear);
}
