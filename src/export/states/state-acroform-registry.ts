import type { PDFDocument } from "pdf-lib";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { FilingReadinessReason } from "../../tax/index.js";
import type { FilingStateCode } from "../../tax/states/client.js";
import { isPriorityOfficialStateCode, type PriorityOfficialStateCode, type StatePdfExportTier } from "../../tax/states/client.js";
import type { BaseOfficialStateTemplateKey, CreditScheduleStateTemplateKey, OfficialStateTemplateKey } from "../acroform-manifest.js";
import type { FormFieldValues } from "../field-format.js";
import { fillSingleTemplate, fillTemplateDocument, type PdfFillDiagnostic } from "../pdf/pdf-merge.js";
import { mapAlForm40Fields, mapHiN11Fields } from "./al-hi-field-maps.js";
import { mapAz140NrFields, mapAz140PyFields, mapMd505Fields } from "./az-md-pynr-field-maps.js";
import { CA_540_S_RECONCILE_DESCRIPTOR, mapCaScheduleSFields } from "./ca-schedule-s-field-map.js";
import { mapAz140Fields, mapCoDr0104Fields, mapInIt40Fields } from "./co-az-md-in-field-maps.js";
import { mapDePitResFields, mapVtIn111Fields } from "./de-vt-field-maps.js";
import { mapDcD40Fields, mapId40Fields, mapMtForm2Fields } from "./id-dc-mt-field-maps.js";
import { mapGa500Fields, mapIl1040Fields, mapMi1040Fields, mapOhIt1040Fields, mapPa40Fields } from "./il-pa-oh-ga-mi-field-maps.js";
import { mapKy740Fields, mapLaIt540Fields, mapOr40Fields } from "./la-ky-or-field-maps.js";
import { mapMd502Fields } from "./md-502-field-map.js";
import { mapMe1040meFields } from "./me-mo-field-maps.js";
import { mapMoMo1040Fields } from "./mo-field-map.js";
import { mapMs80105Fields } from "./ms-field-map.js";
import { mapNdNd1Fields, mapRiRi1040Fields } from "./nd-ri-field-maps.js";
import { mapInIt40PnrFields, mapKy740NpFields, mapNe1040nFields } from "./ne-ky-in-field-maps.js";
import { splitNj1040SharedWidget } from "./nj-1040-widget-split.js";
import { mapNyIt112rFields, NY_IT112R_RECONCILE_DESCRIPTOR } from "./ny-it112r-field-map.js";
import { mapOk511Fields } from "./ok-sc-wv-field-maps.js";
import { ostcAttachmentWarning, withOstcAttachmentWarning } from "./ostc-schedule-names.js";
import { mapAl40NrFields, mapAlForm40FieldsPy, mapLaIt540BFields, mapOk511NrFields } from "./pynr-al-la-ok-field-maps.js";
import { mapArAr1000nrFields, mapMs80205Fields } from "./pynr-ar-ms-field-maps.js";
import { mapDe20002Fields } from "./pynr-de-field-map.js";
import { mapHiN15Fields, mapId43Fields } from "./pynr-hi-id-field-maps.js";
import {
  mapIa126Fields,
  mapIa1040FieldsPyNr,
  mapKsK40FieldsPyNr,
  mapKsSPartBFields,
  mapMoMo1040FieldsPyNr,
  mapMoNriFields,
} from "./pynr-ia-ks-mo-field-maps.js";
import {
  mapMe1040meFieldsPyNr,
  mapMe1040meNrFields,
  mapNd1NrFields,
  mapNdNd1FieldsPyNr,
  mapVtIn111FieldsPyNr,
  mapVtIn113Fields,
} from "./pynr-me-vt-nd-field-maps.js";
import { mapDcD40bFields, mapDcD40FieldsPyNr, mapMi1040FieldsPyNr, mapMiSchNrFields } from "./pynr-mi-dc-field-maps.js";
import { mapMnM1FieldsPyNr, mapUtTc40FieldsPyNr } from "./pynr-mn-ut-field-maps.js";
import { mapMtForm2FieldsPyNr, mapNe1040nFieldsPyNr, mapNe1040nSch3Fields } from "./pynr-mt-ne-field-maps.js";
import { mapGa500FieldsPyNr, mapOhItNrcFields } from "./pynr-oh-ga-mi-dc-field-maps.js";
import { mapOr40NFields, mapOr40PFields } from "./pynr-or-field-maps.js";
import { mapCoDr0104FieldsPyNr, mapCoDr0104PnFields, mapPa40FieldsPyNr, mapPaNrHFields } from "./pynr-pa-co-or-field-maps.js";
import { mapRi1040nrFields } from "./pynr-ri-field-map.js";
import { mapMnM1NrFields, mapUtTc40BFields, mapWi1NprFields } from "./pynr-wi-mn-ut-field-maps.js";
import { otherStateCreditCentsOf } from "./state-field-map-kit.js";
import {
  mapCa540Fields,
  mapCa540NrFields,
  mapMaForm1Fields,
  mapNcD400Fields,
  mapNcSchedulePnFields,
  mapNj1040Fields,
  mapNyIt201Fields,
  mapNyIt203Fields,
  mapVa760Fields,
} from "./state-field-maps.js";
import {
  NJ_1040_SHARED_FIELD_THRESHOLD_CENTS,
  nj1040AcroformUnsafe,
  type PlannedStatePdfExport,
  planStatePdfExportMetadata,
  type StateAcroformFallbackCode,
  type StateReconciliationDescriptor,
  type StateTemplateSpec,
} from "./state-pdf-plan.js";
import {
  mapIlScheduleNrFields,
  mapMaForm1NrPyFields,
  mapNj1040NrFields,
  mapVa760PyFields,
  mapVa763Fields,
} from "./state-pynr-field-maps.js";
import { reconcileStateReadback } from "./state-reconcile.js";
import { STATE_RECONCILE_DESCRIPTORS } from "./state-reconcile-descriptors.js";
import { mapArAr1000fFields } from "./ut-ar-field-maps.js";
import { mapIa1040Fields, mapKsK40Fields, mapUtTc40Fields } from "./ut-ia-ks-field-maps.js";
import { mapMnM1Fields, mapWiForm1Fields } from "./wi-mn-field-maps.js";

export type OfficialStateTemplates = Partial<Record<OfficialStateTemplateKey, Uint8Array>>;

export type { PlannedStatePdfExport, StateAcroformFallbackCode, StateTemplateSpec } from "./state-pdf-plan.js";

export interface StatePdfExportSummary {
  code: FilingStateCode;
  tier: StatePdfExportTier;
  formName: string;
  templateKeys: OfficialStateTemplateKey[];
  fallback?: boolean;
  fallbackReason?: string;
  fallbackCode?: StateAcroformFallbackCode;
  unmappedFields?: string[];
}

export interface FilledStateSpecResult {
  key: OfficialStateTemplateKey;
  doc: PDFDocument;
  savedBytes?: Uint8Array;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  readback: FormFieldValues;
}

export class StateSharedFieldUnsafeError extends Error {
  readonly code = "STATE_ACROFORM_SHARED_FIELD_UNSAFE" as const;

  constructor(message: string) {
    super(message);
    this.name = "StateSharedFieldUnsafeError";
  }
}

export async function fillStatePlanSpecs(
  statePlan: PlannedStatePdfExport,
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  stateTemplates: OfficialStateTemplates,
  options: { includeForms: boolean; flatten: boolean; strict: boolean },
): Promise<{ entries: FilledStateSpecResult[]; unmappedFields: string[] }> {
  const activeSpecs = statePlan.specs.filter((spec) => !spec.optionalSchedule || Boolean(stateTemplates[spec.key]));
  const entries: FilledStateSpecResult[] = [];
  for (const spec of activeSpecs) {
    const templateBytes = stateTemplates[spec.key];
    if (!templateBytes) throw new Error(`Missing state template for ${spec.key}`);
    const values = spec.mapFields(input, statePlan.stateReturn, result, statePlan.residency);
    const prepareDocument =
      spec.key === "nj_1040"
        ? (doc: PDFDocument): void => {
            const split = splitNj1040SharedWidget(doc);
            if (!split.ok && nj1040AcroformUnsafe(statePlan.stateReturn, result.federal.roundingMode)) {
              throw new StateSharedFieldUnsafeError(split.reason);
            }
          }
        : undefined;
    const filled = options.includeForms
      ? await fillSingleTemplate(templateBytes, spec.label, values, options.flatten, options.strict, prepareDocument, input.taxYear)
      : {
          ...(await fillTemplateDocument(
            templateBytes,
            spec.label,
            values,
            options.flatten,
            options.strict,
            prepareDocument,
            input.taxYear,
          )),
          savedBytes: undefined,
        };
    entries.push({ key: spec.key, ...filled });
  }
  const plannedOstc = statePlan.specs.some((spec) => spec.optionalSchedule === "ostc");
  const attachedOstc = activeSpecs.some((spec) => spec.optionalSchedule === "ostc");
  if (plannedOstc && !attachedOstc && isPriorityOfficialStateCode(statePlan.code) && entries[0]) {
    const fallbackWarning = ostcAttachmentWarning(statePlan.code, statePlan.stateReturn, statePlan.residency, entries[0].warnings);
    if (fallbackWarning) entries[0].warnings.push(fallbackWarning);
  }
  const unmappedFields = findMissingStateAcroFormWarnings(entries.flatMap((entry) => entry.warnings));
  if (options.strict && unmappedFields.length === 0) {
    activeSpecs.forEach((spec, index) => {
      const entry = entries[index];
      if (entry) reconcileStateReadback(spec, entry.readback, input, statePlan.stateReturn, result, statePlan.residency);
    });
  }
  return { entries, unmappedFields };
}
export function buildStateFallbackNotice(
  statePlan: PlannedStatePdfExport,
  hasOfficialSpecs: boolean,
  unmappedFields: readonly string[],
): string | undefined {
  if (statePlan.acroformUnavailableReason) return statePlan.acroformUnavailableReason;
  if (unmappedFields.length > 0) {
    return `Official ${statePlan.formName} PDF template failed AcroForm field binding (${unmappedFields.length} unmapped); included structured ${statePlan.code} filing worksheet instead.`;
  }
  if (hasOfficialSpecs) {
    return `Official ${statePlan.formName} PDF template is unavailable; included structured ${statePlan.code} filing worksheet instead.`;
  }
  if (statePlan.tier === "worksheet") {
    return `NOT A FILEABLE TAX FORM: ${statePlan.formName} does not have an official fillable PDF template in this packet; transfer these ${statePlan.code} figures to the official ${statePlan.code} state form or e-file portal before submitting.`;
  }
  return undefined;
}
export function findMissingStateAcroFormWarnings(warnings: readonly string[]): string[] {
  return warnings.filter((warning) => warning.includes("missing AcroForm"));
}
export function stateExportManualSteps(stateExports?: readonly StatePdfExportSummary[]): FilingReadinessReason[] {
  if (!stateExports || stateExports.length === 0) return [];
  return stateExports.flatMap((item) => {
    if (!item.fallback) {
      if (item.tier === "worksheet") {
        return [
          {
            code: "STATE_WORKSHEET_TRANSFER_REQUIRED",
            message: `${item.formName} (${item.code}) is included as a non-fileable worksheet; transfer the figures to the official ${item.code} state form or e-file portal and attach required documents before submitting.`,
          },
        ];
      }
      return [];
    }
    if (item.fallbackReason) return [{ code: item.fallbackCode ?? "STATE_ACROFORM_SHARED_FIELD_UNSAFE", message: item.fallbackReason }];
    const unmapped = item.unmappedFields?.length ?? 0;
    return [
      unmapped > 0
        ? {
            code: "STATE_ACROFORM_FIELD_UNMAPPED",
            message: `Official ${item.formName} PDF template failed AcroForm field binding (${unmapped} unmapped field(s)); included structured ${item.code} filing worksheet instead.`,
          }
        : {
            code: "STATE_ACROFORM_TEMPLATE_MISSING",
            message: `Official ${item.formName} PDF template is unavailable; included structured ${item.code} filing worksheet instead.`,
          },
    ];
  });
}

export const stateExportFallbackCodes = (stateExports?: readonly StatePdfExportSummary[]): string[] => [
  ...new Set(
    stateExportManualSteps(stateExports)
      .map((step) => step.code)
      .filter((code) => code.startsWith("STATE_ACROFORM_")),
  ),
];

type StateAdapterResolver = (residency?: StateResidency) => StateTemplateSpec[];

const spec = (key: BaseOfficialStateTemplateKey, label: string, mapFields: StateTemplateSpec["mapFields"]): StateTemplateSpec => ({
  key,
  label,
  mapFields,
  reconcile: STATE_RECONCILE_DESCRIPTORS[key],
});

const byRes =
  (full: readonly StateTemplateSpec[], pyNr: readonly StateTemplateSpec[]): StateAdapterResolver =>
  (residency) =>
    residency !== undefined && residency.residency !== "full_year" ? [...pyNr] : [...full];

export const STATE_ACROFORM_REGISTRY: Record<PriorityOfficialStateCode, StateAdapterResolver> = {
  NC: byRes(
    [spec("nc_d400", "NC D-400", mapNcD400Fields)],
    [spec("nc_d400", "NC D-400", mapNcD400Fields), spec("nc_d400_pn", "NC Schedule PN", mapNcSchedulePnFields)],
  ),
  CA: byRes([spec("ca_540", "CA Form 540", mapCa540Fields)], [spec("ca_540nr", "CA Form 540NR", mapCa540NrFields)]),
  NY: byRes([spec("ny_it201", "NY Form IT-201", mapNyIt201Fields)], [spec("ny_it203", "NY Form IT-203", mapNyIt203Fields)]),
  NJ: (r) =>
    r?.residency === "nonresident" ? [spec("nj_1040nr", "NJ-1040NR", mapNj1040NrFields)] : [spec("nj_1040", "NJ-1040", mapNj1040Fields)],
  VA: (r) =>
    r?.residency === "part_year"
      ? [spec("va_760py", "VA Form 760PY", mapVa760PyFields)]
      : r?.residency === "nonresident"
        ? [spec("va_763", "VA Form 763", mapVa763Fields)]
        : [spec("va_760", "VA Form 760", mapVa760Fields)],
  MA: byRes([spec("ma_form1", "MA Form 1", mapMaForm1Fields)], [spec("ma_form1_nrpy", "MA Form 1-NR/PY", mapMaForm1NrPyFields)]),
  IL: byRes(
    [spec("il_1040", "IL-1040", mapIl1040Fields)],
    [spec("il_1040", "IL-1040", mapIl1040Fields), spec("il_schedule_nr", "IL Schedule NR", mapIlScheduleNrFields)],
  ),
  PA: byRes(
    [spec("pa_40", "PA-40", mapPa40Fields)],
    [spec("pa_40", "PA-40", mapPa40FieldsPyNr), spec("pa_nrh", "PA Schedule NRH", mapPaNrHFields)],
  ),
  OH: byRes(
    [spec("oh_it1040", "OH IT 1040", mapOhIt1040Fields)],
    [spec("oh_it1040", "OH IT 1040", mapOhIt1040Fields), spec("oh_itnrc", "OH Schedule IT NRC", mapOhItNrcFields)],
  ),
  GA: byRes([spec("ga_500", "GA Form 500", mapGa500Fields)], [spec("ga_500", "GA Form 500 (Schedule 3)", mapGa500FieldsPyNr)]),
  MI: byRes(
    [spec("mi_1040", "MI-1040", mapMi1040Fields)],
    [spec("mi_1040", "MI-1040", mapMi1040FieldsPyNr), spec("mi_schnr", "MI Schedule NR", mapMiSchNrFields)],
  ),
  CO: byRes(
    [spec("co_dr0104", "CO DR 0104", mapCoDr0104Fields)],
    [spec("co_dr0104", "CO DR 0104", mapCoDr0104FieldsPyNr), spec("co_dr0104pn", "CO DR 0104PN", mapCoDr0104PnFields)],
  ),
  AZ: (r) =>
    r?.residency === "part_year"
      ? [spec("az_140py", "AZ Form 140PY", mapAz140PyFields)]
      : r?.residency === "nonresident"
        ? [spec("az_140nr", "AZ Form 140NR", mapAz140NrFields)]
        : [spec("az_140", "AZ Form 140", mapAz140Fields)],
  MD: (r) =>
    r?.residency === "nonresident" ? [spec("md_505", "MD Form 505", mapMd505Fields)] : [spec("md_502", "MD Form 502", mapMd502Fields)],
  IN: byRes([spec("in_it40", "IN Form IT-40", mapInIt40Fields)], [spec("in_it40pnr", "IN Form IT-40PNR", mapInIt40PnrFields)]),
  WI: byRes([spec("wi_form1", "WI Form 1", mapWiForm1Fields)], [spec("wi_form1npr", "WI Form 1NPR", mapWi1NprFields)]),
  MN: byRes(
    [spec("mn_m1", "MN Form M1", mapMnM1Fields)],
    [spec("mn_m1", "MN Form M1", mapMnM1FieldsPyNr), spec("mn_m1nr", "MN Schedule M1NR", mapMnM1NrFields)],
  ),
  UT: byRes(
    [spec("ut_tc40", "UT TC-40", mapUtTc40Fields)],
    [spec("ut_tc40", "UT TC-40", mapUtTc40FieldsPyNr), spec("ut_tc40b", "UT Schedule TC-40B", mapUtTc40BFields)],
  ),
  IA: byRes(
    [spec("ia_1040", "IA 1040", mapIa1040Fields)],
    [spec("ia_1040", "IA 1040", mapIa1040FieldsPyNr), spec("ia_126", "IA 126", mapIa126Fields)],
  ),
  KS: byRes(
    [spec("ks_k40", "KS K-40", mapKsK40Fields)],
    [spec("ks_k40", "KS K-40", mapKsK40FieldsPyNr), spec("ks_s_partb", "KS Schedule S Part B", mapKsSPartBFields)],
  ),
  LA: byRes([spec("la_it540", "LA Form IT-540", mapLaIt540Fields)], [spec("la_it540b", "LA Form IT-540B", mapLaIt540BFields)]),
  KY: byRes([spec("ky_740", "KY Form 740", mapKy740Fields)], [spec("ky_740np", "KY Form 740-NP", mapKy740NpFields)]),
  NE: byRes(
    [spec("ne_1040n", "NE Form 1040N", mapNe1040nFields)],
    [spec("ne_1040n", "NE Form 1040N", mapNe1040nFieldsPyNr), spec("ne_1040n_sch3", "NE Schedule III", mapNe1040nSch3Fields)],
  ),
  OR: (r) =>
    r?.residency === "part_year"
      ? [spec("or_40p", "OR Form OR-40-P", mapOr40PFields)]
      : r?.residency === "nonresident"
        ? [spec("or_40n", "OR Form OR-40-N", mapOr40NFields)]
        : [spec("or_40", "OR Form OR-40", mapOr40Fields)],
  AR: byRes([spec("ar_ar1000f", "AR Form AR1000F", mapArAr1000fFields)], [spec("ar_ar1000nr", "AR Form AR1000NR", mapArAr1000nrFields)]),
  ID: byRes([spec("id_40", "ID Form 40", mapId40Fields)], [spec("id_43", "ID Form 43", mapId43Fields)]),
  DC: (r) =>
    r?.residency === "nonresident"
      ? [spec("dc_d40b", "DC Form D-40B", mapDcD40bFields)]
      : r?.residency === "part_year"
        ? [spec("dc_d40", "DC Form D-40", mapDcD40FieldsPyNr)]
        : [spec("dc_d40", "DC Form D-40", mapDcD40Fields)],
  MT: byRes([spec("mt_form2", "MT Form 2", mapMtForm2Fields)], [spec("mt_form2", "MT Form 2 (Schedule II)", mapMtForm2FieldsPyNr)]),
  DE: byRes([spec("de_pit_res", "DE Form PIT-RES", mapDePitResFields)], [spec("de_200_02", "DE Form PIT-NON", mapDe20002Fields)]),
  VT: byRes(
    [spec("vt_in111", "VT Form IN-111", mapVtIn111Fields)],
    [spec("vt_in111", "VT Form IN-111", mapVtIn111FieldsPyNr), spec("vt_in113", "VT Schedule IN-113", mapVtIn113Fields)],
  ),
  MS: byRes([spec("ms_80105", "MS Form 80-105", mapMs80105Fields)], [spec("ms_80205", "MS Form 80-205", mapMs80205Fields)]),
  ND: byRes(
    [spec("nd_nd1", "ND Form ND-1", mapNdNd1Fields)],
    [spec("nd_nd1", "ND Form ND-1", mapNdNd1FieldsPyNr), spec("nd_1nr", "ND Schedule ND-1NR", mapNd1NrFields)],
  ),
  RI: byRes([spec("ri_ri1040", "RI Form RI-1040", mapRiRi1040Fields)], [spec("ri_1040nr", "RI Form RI-1040NR", mapRi1040nrFields)]),
  AL: (r) =>
    r?.residency === "nonresident"
      ? [spec("al_40nr", "AL Form 40NR", mapAl40NrFields)]
      : r?.residency === "part_year"
        ? [spec("al_40", "AL Form 40 (Part-Year)", mapAlForm40FieldsPy)]
        : [spec("al_40", "AL Form 40", mapAlForm40Fields)],
  HI: byRes([spec("hi_n11", "HI Form N-11", mapHiN11Fields)], [spec("hi_n15", "HI Form N-15", mapHiN15Fields)]),
  ME: byRes(
    [spec("me_1040me", "ME Form 1040ME", mapMe1040meFields)],
    [spec("me_1040me", "ME Form 1040ME", mapMe1040meFieldsPyNr), spec("me_1040me_nr", "ME Schedule NR", mapMe1040meNrFields)],
  ),
  MO: byRes(
    [spec("mo_1040", "MO Form MO-1040", mapMoMo1040Fields)],
    [spec("mo_1040", "MO Form MO-1040", mapMoMo1040FieldsPyNr), spec("mo_nri", "MO Form MO-NRI", mapMoNriFields)],
  ),
  OK: byRes([spec("ok_511", "OK Form 511", mapOk511Fields)], [spec("ok_511nr", "OK Form 511-NR", mapOk511NrFields)]),
};

const creditSpec = (
  key: CreditScheduleStateTemplateKey,
  label: string,
  mapFields: StateTemplateSpec["mapFields"],
  reconcile: StateReconciliationDescriptor,
): StateTemplateSpec => ({ key, label, optionalSchedule: "ostc", mapFields, reconcile });

export const STATE_CREDIT_SCHEDULE_REGISTRY: Partial<Record<PriorityOfficialStateCode, StateAdapterResolver>> = {
  CA: () => [creditSpec("ca_540_s", "CA Schedule S", mapCaScheduleSFields, CA_540_S_RECONCILE_DESCRIPTOR)],
  NY: () => [creditSpec("ny_it112r", "NY Form IT-112-R", mapNyIt112rFields, NY_IT112R_RECONCILE_DESCRIPTOR)],
};

export { NJ_1040_SHARED_FIELD_THRESHOLD_CENTS, nj1040AcroformUnsafe };

export function planStatePdfExports(input: TaxReturnInputDraft, result: TaxCalculationResult): PlannedStatePdfExport[] {
  return planStatePdfExportMetadata(input, result).map((plan) => {
    if (plan.acroformUnavailableReason || !isPriorityOfficialStateCode(plan.code)) return { ...plan, specs: [] };
    const baseSpecs = STATE_ACROFORM_REGISTRY[plan.code](plan.residency);
    const creditSpecs =
      otherStateCreditCentsOf(plan.stateReturn) > 0 ? (STATE_CREDIT_SCHEDULE_REGISTRY[plan.code]?.(plan.residency) ?? []) : [];
    return { ...plan, specs: withOstcAttachmentWarning(plan.code, [...baseSpecs, ...creditSpecs]) };
  });
}

export async function loadStateTemplatesForReturn(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  loader: (key: OfficialStateTemplateKey) => Promise<Uint8Array | undefined>,
): Promise<OfficialStateTemplates> {
  const plans = planStatePdfExports(input, result);
  const keys = [...new Set(plans.flatMap((plan) => plan.specs.map((spec) => spec.key)))];
  if (keys.length === 0) return {};
  const loaded = await Promise.all(keys.map(async (key) => [key, await loader(key)] as const));
  const templates: OfficialStateTemplates = {};
  for (const [key, bytes] of loaded) if (bytes) templates[key] = bytes;
  return templates;
}
export { reconcileStateReadback } from "./state-reconcile.js";
export { STATE_RECONCILE_DESCRIPTORS } from "./state-reconcile-descriptors.js";
export { appendStateWorksheetPages } from "./state-worksheet-pdf.js";
