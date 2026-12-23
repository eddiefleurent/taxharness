import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  SCHEDULE_B_FIELDS,
  SCHEDULE_B_PART1_MAX_ROWS,
  SCHEDULE_B_PART2_MAX_ROWS,
  scheduleBDividendRowFields,
  scheduleBInterestRowFields,
} from "../federal/f1040sb-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { reconcileFormContinuations } from "./runtime-reconcile-continuations.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents } from "./runtime-reconcile-shared.js";

function reconcileScheduleBPart3(
  scheduleB: FormFieldValues,
  part3: NonNullable<TaxCalculationResult["federal"]["foreignAssets"]>["scheduleB"],
  issues: ExportReconciliationIssue[],
): void {
  const F = SCHEDULE_B_FIELDS;
  const checkboxExpectations: Array<[string, boolean]> = [
    [F.part3Line7aYes, part3.line7aAccount],
    [F.part3Line7aNo, !part3.line7aAccount],
    [F.part3Line7aFbarYes, part3.line7aAccount && part3.line7aFbarRequired],
    [F.part3Line7aFbarNo, part3.line7aAccount && !part3.line7aFbarRequired],
    [F.part3Line8Yes, part3.line8ForeignTrust],
    [F.part3Line8No, !part3.line8ForeignTrust],
  ];
  for (const [field, expected] of checkboxExpectations) {
    if ((scheduleB.checkboxes[field] === true) !== expected) {
      issues.push({ scope: "f1040sb", code: "checkbox_mismatch", field });
    }
  }

  const line1 = scheduleB.text[F.part3Line7bCountries1]?.trim() ?? "";
  const line2 = scheduleB.text[F.part3Line7bCountries2]?.trim() ?? "";
  const expectedCodes = part3.line7aAccount && part3.line7aFbarRequired ? part3.line7bCountryCodes : [];
  if (expectedCodes.length === 0) {
    if (line1 !== "") issues.push({ scope: "f1040sb", code: "line_mismatch", field: F.part3Line7bCountries1 });
    if (line2 !== "") issues.push({ scope: "f1040sb", code: "line_mismatch", field: F.part3Line7bCountries2 });
    return;
  }
  if (line1 === "") {
    issues.push({ scope: "f1040sb", code: "line_mismatch", field: F.part3Line7bCountries1 });
    return;
  }
  const line1Codes = line1.split(",").map((code) => code.trim());
  const line2Codes = line2 === "" ? [] : line2.split(",").map((code) => code.trim());
  const actualCodes = [...line1Codes, ...line2Codes];
  const hasEmptyToken = actualCodes.some((code) => code === "");
  const matches =
    !hasEmptyToken && actualCodes.length === expectedCodes.length && actualCodes.every((code, idx) => code === expectedCodes[idx]);
  if (!matches) {
    const line1MatchesPrefix =
      !line1Codes.some((code) => code === "") &&
      line1Codes.length <= expectedCodes.length &&
      line1Codes.every((code, idx) => code === expectedCodes[idx]);
    issues.push({
      scope: "f1040sb",
      code: "line_mismatch",
      field: line1MatchesPrefix && line2 !== "" ? F.part3Line7bCountries2 : F.part3Line7bCountries1,
    });
  }
}

export function reconcileScheduleB(
  federal: TaxCalculationResult["federal"],
  scheduleB: FormFieldValues,
  issues: ExportReconciliationIssue[],
): void {
  const exact = (cents: number) => roundCents(BigInt(cents), federal.roundingMode === "wholeDollar");
  const sb = scheduleB.text;
  const appliedExclusionCents = federal.form8815?.appliedExclusionCents ?? 0;
  const grossInterestCents = sumSafeCents([federal.taxableInterestCents, appliedExclusionCents]);
  let line1Sum = 0n;
  for (let i = 0; i < SCHEDULE_B_PART1_MAX_ROWS; i++) {
    const { amount } = scheduleBInterestRowFields(i);
    if (sb[amount] !== undefined) {
      line1Sum += readFieldCents(issues, "f1040sb", sb, amount);
    }
  }
  checkEqual(issues, "f1040sb", "line_mismatch", line1Sum, exact(grossInterestCents), "part1Line1InterestSum");
  let line5Sum = 0n;
  for (let i = 0; i < SCHEDULE_B_PART2_MAX_ROWS; i++) {
    const { amount } = scheduleBDividendRowFields(i);
    if (sb[amount] !== undefined) {
      line5Sum += readFieldCents(issues, "f1040sb", sb, amount);
    }
  }
  checkEqual(issues, "f1040sb", "line_mismatch", line5Sum, exact(federal.ordinaryDividendsCents), "part2Line5DividendSum");
  checkEqual(
    issues,
    "f1040sb",
    "line_mismatch",
    readFieldCents(issues, "f1040sb", sb, SCHEDULE_B_FIELDS.part1Line2TotalInterest),
    exact(grossInterestCents),
    SCHEDULE_B_FIELDS.part1Line2TotalInterest,
  );
  checkEqual(
    issues,
    "f1040sb",
    "line_mismatch",
    readFieldCents(issues, "f1040sb", sb, SCHEDULE_B_FIELDS.part1Line3ExcludableInterest),
    exact(appliedExclusionCents),
    SCHEDULE_B_FIELDS.part1Line3ExcludableInterest,
  );
  checkEqual(
    issues,
    "f1040sb",
    "line_mismatch",
    readFieldCents(issues, "f1040sb", sb, SCHEDULE_B_FIELDS.part1Line4TaxableInterest),
    exact(federal.taxableInterestCents),
    SCHEDULE_B_FIELDS.part1Line4TaxableInterest,
  );
  checkEqual(
    issues,
    "f1040sb",
    "line_mismatch",
    readFieldCents(issues, "f1040sb", sb, SCHEDULE_B_FIELDS.part2Line6TotalDividends),
    exact(federal.ordinaryDividendsCents),
    SCHEDULE_B_FIELDS.part2Line6TotalDividends,
  );
  if (federal.foreignAssets) {
    reconcileScheduleBPart3(scheduleB, federal.foreignAssets.scheduleB, issues);
  }
  reconcileFormContinuations("f1040sb", scheduleB, issues);
}
