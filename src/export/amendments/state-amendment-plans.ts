import { mapMe1040meFields } from "../states/me-mo-field-maps.js";
import { mapMoMo1040Fields, mo1040FieldsForYear } from "../states/mo-field-map.js";
import { mapMs80105Fields } from "../states/ms-field-map.js";
import { NC_D400_FIELDS } from "../states/nc-field-maps.js";
import { mapOk511Fields } from "../states/ok-sc-wv-field-maps.js";
import { MA_FORM1_FIELDS } from "../states/state-field-maps.js";
import { planLaAlArUtIdHiNeAmendment } from "./state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import {
  MA_FORM1_AMENDED_FIELDS,
  mapMaForm1AmendedFields,
  mapVa760AmendedFields,
  VA_760_AMENDED_FIELDS,
} from "./state-amendment-ma-va-maps.js";
import { md502XLineSumsForYear } from "./state-amendment-md-line-sums.js";
import {
  MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD,
  MD_502X_FIELDS,
  MD_502X_FORM_PAGE_INDICES,
  mapMd502XFields,
  md502XRowsForYear,
} from "./state-amendment-md-map.js";
import { planMtDeDcVtRiNdAmendment } from "./state-amendment-mt-de-dc-vt-ri-nd-maps.js";
import {
  mapNcD400AmendedFields,
  mapNcScheduleAmFields,
  mapPa40AmendedFields,
  mapPa40XFields,
  NC_D400_AMENDED_FIELDS,
  NC_D400_FORM_PAGE_INDICES,
  NC_SCHEDULE_AM_FORM_PAGE_INDICES,
  PA_40_AMENDED_CHECKBOX,
  PA_40X_FIELDS,
  PA_40X_FORM_PAGE_INDICES,
  PA_40X_ROWS,
} from "./state-amendment-pa-nc-maps.js";
import { mandatoryPagesOf, ok511AmendmentPagesForYear, STATE_AMENDMENT_PAGE_MANIFESTS } from "./state-amendment-page-manifests.js";
import { residentAmendment, type StateAmendmentPlanArgs } from "./state-amendment-resident-maps.js";
import { type OfficialAmendedFormEntry, RESIDENT_AMENDMENT_LINE_SUMS, reconcilePairs } from "./state-amendment-verify.js";
import { planWiInIaKsKyOrAmendment } from "./state-amendment-wi-in-ia-ks-ky-or-maps.js";

export const MD_502X_2025_TEMPLATE_SHA256 = "d777856c7ca2ac043f7e923383791a1cb3ebbb9d7041578b28e02a91ce3deb86";
const MD_502X_2026_TEMPLATE_SHA256 = "96e6f089e0eda0a5a42dd8d21445b33f6d50a36aabb81ee2ef88480cd7cb9a5f";
export const PA_40X_2025_TEMPLATE_SHA256 = "bd41d3881cda3d809f81a821250d441e531f62be7ed9bf449fd7c26f056cbf94";
export const NC_D400_AM_TEMPLATE_SHA256 = "9f696ba314ae3ef66d334ab1b48a0c4c3b3a4d64a0c4dfa26e140899920c525c";
export const NC_D400_2025_TEMPLATE_SHA256 = "2bf6e0b44e628a05cc401d22f7cf6f8c7b39db529d345f4bcf7d93ccfe170d63";
const MO_1040_2025_TEMPLATE_SHA256 = "912b43015ea273d93b0c25fe6268d1415496fbadbb048a97783849c5dd2a8c91";
const MO_1040_2026_TEMPLATE_SHA256 = "7b2c4d809c956c9e0355e8d0fad033a5b647356ac72f55ddba9482d5581ec035";
const OK_511_2025_TEMPLATE_SHA256 = "c90cf30381cca6262ec94050acde8db1ee58885360f0af4ec21e045d1cc5a572";
const OK_511_2026_TEMPLATE_SHA256 = "97ac4b9fbcc6834081105c9318f11c49325752b6948f977f2c07a8810a4be1ab";

const correctedColumns = (rows: Record<string, readonly [string, string, string]>): string[] => Object.values(rows).map((row) => row[2]);

export function planStateAmendmentEntries(args: StateAmendmentPlanArgs): OfficialAmendedFormEntry[] | undefined {
  const { code, input, beforeState, before, afterState, after, stateReport, report, amendInput } = args;
  const resident = residentAmendment(args);
  if (resident) return [resident];
  const expanded = planWiInIaKsKyOrAmendment(args);
  if (expanded) return expanded;
  const expandedBatch = planLaAlArUtIdHiNeAmendment(args);
  if (expandedBatch) return expandedBatch;
  const finalBatch = planMtDeDcVtRiNdAmendment(args);
  if (finalBatch) return finalBatch;
  if (code === "ME") {
    const values = mapMe1040meFields(input, afterState, after, undefined, amendInput);
    return [
      {
        templateKey: "me_1040me",
        label: "ME Form 1040ME (Amended)",
        values,
        pageIndices: [0, 1, 2],
        reconcileFields: [],
        reconcileCheckboxes: ["Form 1040ME Check if Amended"],
      },
    ];
  }
  if (code === "MO") {
    const values = mapMoMo1040Fields(input, afterState, after, undefined, amendInput);
    const baseManifest = STATE_AMENDMENT_PAGE_MANIFESTS.mo_1040;
    const manifest = input.taxYear === 2026 ? { ...baseManifest, conditionalSchedulePages: [] } : baseManifest;
    return [
      {
        templateKey: "mo_1040",
        label: "MO Form MO-1040 (Amended)",
        values,
        pageIndices: mandatoryPagesOf(manifest),
        pageManifest: manifest,
        expectedTemplateSha256: input.taxYear === 2026 ? MO_1040_2026_TEMPLATE_SHA256 : MO_1040_2025_TEMPLATE_SHA256,
        reconcileFields: [],
        reconcileCheckboxes: [mo1040FieldsForYear(input.taxYear).amendedCheckbox],
      },
    ];
  }
  if (code === "OK") {
    const values = mapOk511Fields(input, afterState, after, undefined, amendInput);
    const manifest = ok511AmendmentPagesForYear(input.taxYear);
    return [
      {
        templateKey: "ok_511",
        label: "OK Form 511 (Amended)",
        values,
        pageIndices: mandatoryPagesOf(manifest),
        pageManifest: manifest,
        expectedTemplateSha256: input.taxYear >= 2026 ? OK_511_2026_TEMPLATE_SHA256 : OK_511_2025_TEMPLATE_SHA256,
        reconcileFields: [],
        reconcileCheckboxes: ["Amended"],
      },
    ];
  }
  if (code === "MS") {
    const values = mapMs80105Fields(input, afterState, after, undefined, amendInput);
    return [
      {
        templateKey: "ms_80105",
        label: "MS Form 80-105 (Amended)",
        values,
        pageIndices: [0, 1, 2],
        reconcileFields: [],
        reconcileCheckboxes: ["Amended"],
      },
    ];
  }
  if (code === "MA") {
    const values = mapMaForm1AmendedFields(input, afterState, after, amendInput, report);
    const A = MA_FORM1_AMENDED_FIELDS;
    const F = MA_FORM1_FIELDS;
    return [
      {
        templateKey: "ma_form1",
        label: "MA Form 1 (Amended)",
        values,
        pageIndices: [0, 1, 2, 3],
        reconcileFields: reconcilePairs(values, [A.priorOverpayment, F.totalTaxLine37, A.priorPaid, F.totalPayments, F.refund, F.taxDue]),
        reconcileCheckboxes: [A.amendedCheckbox],
        reconcileLineSums: RESIDENT_AMENDMENT_LINE_SUMS.MA,
      },
    ];
  }
  if (code === "VA") {
    const values = mapVa760AmendedFields(input, afterState, after, report);
    const A = VA_760_AMENDED_FIELDS;
    return [
      {
        templateKey: "va_760",
        label: "VA Form 760 (Amended)",
        values,
        pageIndices: [0, 1],
        reconcileFields: reconcilePairs(values, [A.reasonCode]),
        reconcileCheckboxes: [A.amendedCheckbox],
      },
    ];
  }
  if (code === "MD") {
    const is2026 = input.taxYear >= 2026;
    const rows = md502XRowsForYear(input.taxYear);
    const values = mapMd502XFields(input, beforeState, before, afterState, after, stateReport, report);
    const F = MD_502X_FIELDS;
    return [
      {
        templateKey: "md_502x",
        label: "MD Form 502X",
        values,
        pageIndices: MD_502X_FORM_PAGE_INDICES,
        expectedTemplateSha256: is2026 ? MD_502X_2026_TEMPLATE_SHA256 : MD_502X_2025_TEMPLATE_SHA256,
        reconcileFields: reconcilePairs(values, [
          ...correctedColumns(rows),
          ...(is2026 ? [MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD] : []),
          F.priorPaid,
          F.priorOverpayment,
          F.refund,
          F.additionalDue,
          F.totalAmountDue,
        ]),
        reconcileCheckboxes: [F.amendedFederal],
        reconcileLineSums: md502XLineSumsForYear(input.taxYear),
      },
    ];
  }
  if (code === "PA") {
    const schedule = mapPa40XFields(beforeState, afterState, stateReport, report);
    const pa40 = mapPa40AmendedFields(input, afterState, after);
    const F = PA_40X_FIELDS;
    return [
      {
        templateKey: "pa_40x",
        label: "PA Schedule PA-40 X",
        values: schedule,
        pageIndices: PA_40X_FORM_PAGE_INDICES,
        expectedTemplateSha256: PA_40X_2025_TEMPLATE_SHA256,
        reconcileFields: reconcilePairs(schedule, [
          ...correctedColumns(PA_40X_ROWS),
          F.amendedTax,
          F.amendedPayments,
          F.priorOverpayment,
          F.priorPaid,
          F.balance,
        ]),
      },
      {
        templateKey: "pa_40",
        label: "PA Form PA-40 (Amended)",
        values: pa40,
        pageIndices: [0, 1],
        reconcileFields: [],
        reconcileCheckboxes: [PA_40_AMENDED_CHECKBOX],
      },
    ];
  }
  if (code === "NC") {
    const schedule = mapNcScheduleAmFields(input, report);
    const d400 = mapNcD400AmendedFields(input, afterState, after, stateReport);
    const A = NC_D400_AMENDED_FIELDS;
    const F = NC_D400_FIELDS;
    return [
      {
        templateKey: "nc_d400_am",
        label: "NC Form D-400 Schedule AM",
        values: schedule,
        pageIndices: NC_SCHEDULE_AM_FORM_PAGE_INDICES,
        expectedTemplateSha256: NC_D400_AM_TEMPLATE_SHA256,
        reconcileFields: [],
      },
      {
        templateKey: "nc_d400",
        label: "NC Form D-400 (Amended)",
        values: d400,
        pageIndices: NC_D400_FORM_PAGE_INDICES,
        expectedTemplateSha256: NC_D400_2025_TEMPLATE_SHA256,
        reconcileFields: reconcilePairs(d400, [A.additionalPayments, F.totalPayments, A.previousRefunds, F.amountDue, F.refund]),
        reconcileCheckboxes: [A.amendedCheckbox],
      },
    ];
  }
  return undefined;
}
