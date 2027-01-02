import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  checkEqual,
  ExportReconciliationError,
  type ExportReconciliationIssue,
  readFieldCents,
  roundCents,
} from "../reconcile/runtime-reconcile-shared.js";
import { MD_505_2026_FIELD_OVERRIDES, MD_505_FIELDS } from "./az-md-pynr-field-maps.js";
import { caScheduleSReconcileForYear } from "./ca-schedule-s-field-map.js";
import { dePitNonFieldForYear, dePitResFieldForYear } from "./de-acroform-fields.js";
import { hiN15Field2026 } from "./hi-n15-fields.js";
import { MD_502_2026_FIELD_OVERRIDES, MD_502_FIELDS } from "./md-502-field-map.js";
import { mi1040FieldForYear, mi1040TotalDueFieldForYear } from "./mi-year-amounts.js";
import { mo1040FieldForYear } from "./mo-field-map.js";
import { mtForm2FieldsForYear } from "./mt-form2-field-map.js";
import { ne1040nFieldForYear } from "./ne-1040n-field-names.js";
import { ohScheduleField2026 } from "./oh-schedule-lines.js";
import { orFilingStatusCheckboxChecks } from "./or-field-layout.js";
import { mtPyNrLines } from "./pynr-mountain-east-lines.js";
import { MT_FORM2_2026_STATUS_RADIOS, MT_FORM2_SCH2_FIELDS, ne1040nSch3FieldsForYear } from "./pynr-mt-ne-field-maps.js";
import { ga500Sch3FieldsForYear } from "./pynr-oh-ga-mi-dc-field-maps.js";
import {
  MD_505_2026_ITEMIZED_CHECKBOX,
  MD_505_2026_STANDARD_CHECKBOX,
  MD_505_ITEMIZED_CHECKBOX,
  MD_505_STANDARD_CHECKBOX,
} from "./state-checkbox-maps.js";
import { muniAddbackCentsOf, stateLineCents } from "./state-field-map-kit.js";
import type { StateAmountRounding, StateFieldRef, StateReconciliationDescriptor, StateTemplateSpec } from "./state-pdf-plan.js";
import { prePtetTaxCents } from "./state-ptet-export.js";
import { ok511ReconcileDescriptor2026 } from "./state-reconcile-ok-2026.js";
import { renameDelawareReconcileFields } from "./state-reconcile-rename.js";

function readRefCents(issues: ExportReconciliationIssue[], text: Record<string, string>, ref: StateFieldRef, label: string): bigint {
  if (typeof ref === "string") return readFieldCents(issues, "state", text, ref);
  if ("digitBoxes" in ref) return reconstructDigitBoxCents(issues, text, ref.digitBoxes, label);
  return reconstructDollarCentPairCents(issues, text, ref.dollarsField, ref.centsField, label);
}

function applyStateRounding(cents: number, rounding: StateAmountRounding, returnMode: RoundingMode): bigint {
  if (rounding === "cents") return BigInt(cents);
  if (rounding === "return") return roundCents(BigInt(cents), returnMode === "wholeDollar");
  return roundCents(BigInt(cents), true);
}

function reconstructDigitBoxCents(
  issues: ExportReconciliationIssue[],
  text: Record<string, string>,
  boxes: readonly string[],
  label: string,
): bigint {
  const digits = boxes.map((box) => (text[box] ?? "").trim());
  const first = digits.findIndex((digit) => digit !== "");
  if (first === -1) return 0n;
  if (digits.slice(first).some((digit) => !/^\d$/.test(digit))) {
    issues.push({ scope: "state", code: "unparseable_amount", field: label });
    return 0n;
  }
  return BigInt(digits.join(""));
}

function reconstructDollarCentPairCents(
  issues: ExportReconciliationIssue[],
  text: Record<string, string>,
  dollarsField: string,
  centsField: string,
  label: string,
): bigint {
  const rawDollars = (text[dollarsField] ?? "").trim().replace(/[$,\s]/g, "");
  const rawCents = (text[centsField] ?? "").trim().replace(/\s/g, "");
  if (rawDollars === "" && rawCents === "") return 0n;
  if (rawDollars !== "" && !/^-?\d+$/.test(rawDollars)) {
    issues.push({ scope: "state", code: "unparseable_amount", field: label });
    return 0n;
  }
  if (rawCents !== "" && !/^\d{1,2}$/.test(rawCents)) {
    issues.push({ scope: "state", code: "unparseable_amount", field: label });
    return 0n;
  }
  const negative = rawDollars.startsWith("-");
  const dollarsMag = BigInt(rawDollars === "" ? "0" : negative ? rawDollars.slice(1) : rawDollars);
  const centsMag = BigInt(rawCents === "" ? "0" : rawCents.padEnd(2, "0"));
  const total = dollarsMag * 100n + centsMag;
  return negative ? -total : total;
}

const isFullYearResidency = (res?: StateResidency): boolean => !res || res.residency === "full_year";
const isPyOrNrResidency = (res?: StateResidency): boolean => res !== undefined && res.residency !== "full_year";

const MT_2026_RECONCILE_FIELDS = mtForm2FieldsForYear(2026);

const MT_FORM2_2026_RECONCILE_DESCRIPTOR: StateReconciliationDescriptor = {
  fields: [
    { field: MT_2026_RECONCILE_FIELDS.federalAgi, expectedCents: (_i, _s, r) => r.federal.agiCents },
    {
      field: MT_2026_RECONCILE_FIELDS.withholdingW2,
      expectedCents: (_i, s) => sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
    },
    { field: MT_2026_RECONCILE_FIELDS.estimatedPayments, expectedCents: (_i, s) => s.estimatedPaymentsCents },
    { field: MT_2026_RECONCILE_FIELDS.refund, expectedCents: (_i, s) => s.refundCents },
    { field: MT_2026_RECONCILE_FIELDS.taxDue, expectedCents: (_i, s) => s.amountOwedCents },
    {
      field: MT_2026_RECONCILE_FIELDS.startingBase,
      expectedCents: (i, s, r, res) => (isPyOrNrResidency(res) ? mtPyNrLines(i, s, r).startingBase : undefined),
    },
    {
      field: MT_2026_RECONCILE_FIELDS.p2LtcgLowerTax,
      expectedCents: (i, s, r, res) => (isPyOrNrResidency(res) ? mtPyNrLines(i, s, r).lowerTax : undefined),
    },
    {
      field: MT_2026_RECONCILE_FIELDS.p2LtcgUpperTax,
      expectedCents: (i, s, r, res) => (isPyOrNrResidency(res) ? mtPyNrLines(i, s, r).upperTax : undefined),
    },
    {
      field: MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25,
      expectedCents: (_i, s, _r, res) => (isPyOrNrResidency(res) ? prePtetTaxCents(s) : undefined),
    },
    {
      field: MT_2026_RECONCILE_FIELDS.taxAfterCredits,
      expectedCents: (_i, s, _r, res) => (isPyOrNrResidency(res) ? prePtetTaxCents(s) : undefined),
    },
  ],
  radios: [
    {
      field: MT_FORM2_2026_STATUS_RADIOS.partYear.field,
      expected: (_i, _s, _r, res) => (res?.residency === "part_year" ? MT_FORM2_2026_STATUS_RADIOS.partYear.value : undefined),
    },
    {
      field: MT_FORM2_2026_STATUS_RADIOS.nonresident.field,
      expected: (_i, _s, _r, res) => (res?.residency === "nonresident" ? MT_FORM2_2026_STATUS_RADIOS.nonresident.value : undefined),
    },
  ],
  arithmetic: [
    {
      label: "balance",
      add: [MT_2026_RECONCILE_FIELDS.totalPayments, MT_2026_RECONCILE_FIELDS.taxDue],
      subtract: [MT_2026_RECONCILE_FIELDS.taxAfterCredits, MT_2026_RECONCILE_FIELDS.refund],
      equals: [],
      toleranceCents: 100,
    },
    {
      label: "mt_taxable",
      add: [MT_2026_RECONCILE_FIELDS.startingBase, MT_2026_RECONCILE_FIELDS.additions],
      subtract: [MT_2026_RECONCILE_FIELDS.subtractions, MT_2026_RECONCILE_FIELDS.seniorExemption],
      equals: MT_2026_RECONCILE_FIELDS.taxableIncome,
      clampMinZero: true,
      toleranceCents: 100,
      when: (_i, _s, _r, res) => isFullYearResidency(res),
    },
    { label: "mt_subtractions", add: [MT_2026_RECONCILE_FIELDS.subtractions], minCents: 0 },
    {
      label: "mt_muni_add",
      add: [MT_2026_RECONCILE_FIELDS.additions],
      minCents: (_i, s) => muniAddbackCentsOf(s),
      toleranceCents: 100,
      when: (_i, s, _r, res) => isFullYearResidency(res) && muniAddbackCentsOf(s) > 0,
    },
  ],
};

function resolveStateReconcileDescriptor(spec: StateTemplateSpec, taxYear?: number): StateReconciliationDescriptor {
  const is2026OrLater = (taxYear ?? 2025) >= 2026;
  if (spec.key === "ca_540_s" && is2026OrLater) return caScheduleSReconcileForYear(taxYear ?? 2025);
  if (spec.key === "hi_n15" && is2026OrLater) {
    const rename = (ref: StateFieldRef): StateFieldRef => (typeof ref === "string" ? hiN15Field2026(ref) : ref);
    return {
      ...spec.reconcile,
      fields: spec.reconcile.fields?.map((check) => ({ ...check, field: hiN15Field2026(check.field) })),
      arithmetic: [
        ...(spec.reconcile.arithmetic?.map((check) => ({
          ...check,
          add: check.add.map(rename),
          subtract: check.subtract?.map(rename),
          equals: typeof check.equals === "string" ? hiN15Field2026(check.equals) : check.equals,
        })) ?? []),
        { label: "hi_n15_line44", add: ["42b", "43"], equals: "44", toleranceCents: 100 },
        { label: "hi_n15_taxable", add: ["41"], subtract: ["44"], equals: "45", clampMinZero: true, toleranceCents: 100 },
      ],
    };
  }
  if (is2026OrLater && (spec.key === "de_pit_res" || spec.key === "de_200_02")) {
    const rename = spec.key === "de_pit_res" ? dePitResFieldForYear : dePitNonFieldForYear;
    return renameDelawareReconcileFields(spec.reconcile, (field) => rename(field, taxYear));
  }
  if (spec.key === "mo_1040" && taxYear === 2026) {
    const rename = (field: string) => mo1040FieldForYear(field, taxYear);
    const ref = (value: StateFieldRef) => (typeof value === "string" ? rename(value) : value);
    return {
      ...spec.reconcile,
      fields: spec.reconcile.fields?.map((check) => ({ ...check, field: rename(check.field) })),
      arithmetic: spec.reconcile.arithmetic?.map((check) => ({
        ...check,
        add: check.add.map(ref),
        subtract: check.subtract?.map(ref),
        equals: check.equals && (typeof check.equals !== "string" && "length" in check.equals ? check.equals.map(ref) : ref(check.equals)),
      })),
    };
  }
  if (spec.key === "ne_1040n" && taxYear === 2026) {
    const rename = (field: string) => ne1040nFieldForYear(field, taxYear);
    const ref = (value: StateFieldRef) => (typeof value === "string" ? rename(value) : value);
    return {
      ...spec.reconcile,
      fields: spec.reconcile.fields?.map((check) => ({ ...check, field: rename(check.field) })),
      arithmetic: spec.reconcile.arithmetic?.map((check) => ({
        ...check,
        add: check.add.map(ref),
        subtract: check.subtract?.map(ref),
        equals: check.equals && (typeof check.equals !== "string" && "length" in check.equals ? check.equals.map(ref) : ref(check.equals)),
      })),
    };
  }
  if (spec.key === "ne_1040n_sch3" && taxYear === 2026) {
    const F = ne1040nSch3FieldsForYear(taxYear);
    return {
      ...spec.reconcile,
      arithmetic: [...(spec.reconcile.arithmetic ?? []), { label: "ne_ratio_numerator", add: [F.ratioNumeratorA], equals: F.neAgi3 }],
    };
  }
  if (spec.key === "oh_it1040" && is2026OrLater) {
    return { ...spec.reconcile, fields: spec.reconcile.fields?.map((check) => ({ ...check, field: ohScheduleField2026(check.field) })) };
  }
  if (spec.key === "ok_511" && is2026OrLater) return ok511ReconcileDescriptor2026(spec.reconcile);
  if (is2026OrLater && (spec.key === "or_40" || spec.key === "or_40p" || spec.key === "or_40n")) {
    return { ...spec.reconcile, radios: [], checkboxes: [...(spec.reconcile.checkboxes ?? []), ...orFilingStatusCheckboxChecks(spec.key)] };
  }
  if (spec.key === "mi_1040" && taxYear === 2026) {
    const rename = (field: string) => mi1040FieldForYear(field, taxYear);
    const ref = (value: StateFieldRef) => (typeof value === "string" ? rename(value) : value);
    return {
      ...spec.reconcile,
      fields: [
        ...(spec.reconcile.fields ?? []).map((check) => ({ ...check, field: rename(check.field) })),
        { field: mi1040TotalDueFieldForYear(taxYear), expectedCents: (_i, s) => s.amountOwedCents },
      ],
      arithmetic: spec.reconcile.arithmetic?.map((check) => ({
        ...check,
        add: check.add.map(ref),
        subtract: check.subtract?.map(ref),
        equals:
          check.equals &&
          (typeof check.equals === "string" ? ref(check.equals) : "length" in check.equals ? check.equals.map(ref) : ref(check.equals)),
      })),
    };
  }
  if (spec.key === "mt_form2" && is2026OrLater) return MT_FORM2_2026_RECONCILE_DESCRIPTOR;
  if (spec.key === "md_502" && is2026OrLater) {
    return {
      ...spec.reconcile,
      textFields: spec.reconcile.textFields?.map((check) =>
        check.field === MD_502_FIELDS.partYearIndicator ? { ...check, field: MD_502_2026_FIELD_OVERRIDES.partYearIndicator } : check,
      ),
    };
  }
  if (spec.key === "md_505" && is2026OrLater) {
    return {
      ...spec.reconcile,
      fields: spec.reconcile.fields?.map((check) =>
        check.field === MD_505_FIELDS.taxableIncome31 ? { ...check, field: MD_505_2026_FIELD_OVERRIDES.taxableIncome31 } : check,
      ),
      checkboxes: spec.reconcile.checkboxes?.map((check) =>
        check.field === MD_505_STANDARD_CHECKBOX
          ? { ...check, field: MD_505_2026_STANDARD_CHECKBOX }
          : check.field === MD_505_ITEMIZED_CHECKBOX
            ? { ...check, field: MD_505_2026_ITEMIZED_CHECKBOX }
            : check,
      ),
    };
  }
  if (spec.key === "ga_500") {
    const sch3Fields = ga500Sch3FieldsForYear(is2026OrLater ? 2026 : 2025);
    return {
      ...spec.reconcile,
      fields: [
        ...(spec.reconcile.fields ?? []),
        {
          field: sch3Fields.incomeBeforeNol,
          expectedCents: (_i, s, _r, res) => (isPyOrNrResidency(res) ? (stateLineCents(s, "Sch 3 13") ?? s.taxableIncomeCents) : undefined),
        },
      ],
    };
  }
  return spec.reconcile;
}

export function reconcileStateReadback(
  spec: StateTemplateSpec,
  readback: FormFieldValues,
  input: TaxReturnInputDraft,
  stateReturn: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
): void {
  const issues: ExportReconciliationIssue[] = [];
  const returnMode = result.federal.roundingMode;
  const descriptor = resolveStateReconcileDescriptor(spec, input.taxYear);

  for (const check of descriptor.fields ?? []) {
    if (check.whenPresent && readback.text[check.field] === undefined) continue;
    const expectedRaw = check.expectedCents(input, stateReturn, result, residency);
    if (expectedRaw === undefined) continue;
    const expected = applyStateRounding(expectedRaw, check.rounding ?? "wholeDollar", returnMode);
    const actual = readFieldCents(issues, "state", readback.text, check.field);
    checkEqual(issues, "state", "line_mismatch", actual, expected, `${spec.key}:${check.field}`);
  }

  for (const check of descriptor.digitBoxes ?? []) {
    const expectedRaw = check.expectedCents(input, stateReturn, result, residency);
    if (expectedRaw === undefined) continue;
    const expected = applyStateRounding(Math.max(0, expectedRaw), check.rounding ?? "return", returnMode);
    const actual = reconstructDigitBoxCents(issues, readback.text, check.boxes, `${spec.key}:${check.label}`);
    checkEqual(issues, "state", "line_mismatch", actual, expected, `${spec.key}:${check.label}`);
  }

  for (const check of descriptor.dollarCentPairs ?? []) {
    const expectedRaw = check.expectedCents(input, stateReturn, result, residency);
    if (expectedRaw === undefined) continue;
    const expected = applyStateRounding(expectedRaw, check.rounding ?? "return", returnMode);
    const actual = reconstructDollarCentPairCents(
      issues,
      readback.text,
      check.dollarsField,
      check.centsField,
      `${spec.key}:${check.label}`,
    );
    checkEqual(issues, "state", "line_mismatch", actual, expected, `${spec.key}:${check.label}`);
  }

  for (const check of descriptor.radios ?? []) {
    const expected = check.expected(input, stateReturn, result, residency);
    if (expected === undefined) continue;
    const actual = readback.radios?.[check.field];
    if (expected === null ? actual !== undefined : actual !== expected) {
      issues.push({ scope: "state", code: "radio_mismatch", field: `${spec.key}:${check.field}` });
    }
  }

  for (const check of descriptor.checkboxes ?? []) {
    const expected = check.expected(input, stateReturn, result, residency);
    if (expected === undefined) continue;
    const actual = readback.checkboxes[check.field];
    const matched =
      typeof expected === "string" ? actual === expected : expected ? actual === true : actual === false || actual === undefined;
    if (!matched) {
      issues.push({ scope: "state", code: "checkbox_mismatch", field: `${spec.key}:${check.field}` });
    }
  }

  for (const check of descriptor.textFields ?? []) {
    const expected = check.expected(input, stateReturn, result, residency);
    if (expected === undefined) continue;
    const actual = (readback.text[check.field] ?? "").trim();
    if (actual !== expected) {
      issues.push({ scope: "state", code: "text_mismatch", field: `${spec.key}:${check.field}` });
    }
  }

  for (const check of descriptor.arithmetic ?? []) {
    if (check.when && !check.when(input, stateReturn, result, residency)) continue;
    const fieldLabel = `${spec.key}:${check.label}`;
    let lhs = 0n;
    for (const ref of check.add) lhs += readRefCents(issues, readback.text, ref, fieldLabel);
    for (const ref of check.subtract ?? []) lhs -= readRefCents(issues, readback.text, ref, fieldLabel);
    if (check.clampMinZero && lhs < 0n) lhs = 0n;
    const tol = BigInt(check.toleranceCents ?? 0);
    if (check.minCents !== undefined) {
      const rawMin = typeof check.minCents === "function" ? check.minCents(input, stateReturn, result, residency) : check.minCents;
      if (rawMin !== undefined) {
        const expectedMin = applyStateRounding(rawMin, "wholeDollar", returnMode);
        if (lhs + tol < expectedMin) {
          issues.push({ scope: "state", code: "arithmetic_mismatch", field: fieldLabel });
        }
      }
      if (check.equals === undefined) continue;
    }
    let rhs = 0n;
    if (check.expectedCents !== undefined) {
      const rawExpected = check.expectedCents(input, stateReturn, result, residency);
      if (rawExpected === undefined) continue;
      rhs = applyStateRounding(rawExpected, "wholeDollar", returnMode);
    } else if (check.equals !== undefined) {
      const rhsRefs = Array.isArray(check.equals) ? check.equals : [check.equals];
      for (const ref of rhsRefs) rhs += readRefCents(issues, readback.text, ref, fieldLabel);
    }
    const diff = lhs >= rhs ? lhs - rhs : rhs - lhs;
    if (diff > tol) {
      issues.push({ scope: "state", code: "arithmetic_mismatch", field: fieldLabel });
    }
  }

  if (issues.length > 0) throw new ExportReconciliationError(issues);
}
