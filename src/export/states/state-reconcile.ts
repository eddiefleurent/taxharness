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
import type { StateAmountRounding, StateFieldRef, StateTemplateSpec } from "./state-pdf-plan.js";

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
  const descriptor = spec.reconcile;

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
    if (check.equals !== undefined) {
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
