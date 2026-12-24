import {
  FORM_1040X_FIELDS,
  FORM_1040X_LINE_FIELDS,
  FORM_1040X_LINE30_CHECKBOXES,
  FORM_1040X_SETTLEMENT_FIELDS,
  type Form1040XDraftReport,
  formatSignedCount,
  hasPart1DependentChanges,
} from "../federal/f1040x-field-map.js";
import { type FormFieldValues, normalizePdfText } from "../field-format.js";
import {
  checkEqual,
  ExportReconciliationError,
  type ExportReconciliationIssue,
  readFieldCents,
  roundCents,
} from "./runtime-reconcile-shared.js";

const WINANSI_EXTRA_CODEPOINTS = new Set([
  0x0152, 0x0153, 0x0160, 0x0161, 0x0178, 0x017d, 0x017e, 0x0192, 0x02c6, 0x02dc, 0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d,
  0x201e, 0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2039, 0x203a, 0x20ac, 0x2122,
]);

function normalizeExpectedPdfText(text: string): string {
  const normalized = normalizePdfText(text);
  let out = "";
  for (const ch of normalized) {
    if (ch === "\n" || ch === "\r") {
      out += ch;
      continue;
    }
    const cp = ch.codePointAt(0);
    if (cp !== undefined && ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WINANSI_EXTRA_CODEPOINTS.has(cp))) {
      out += ch;
    } else {
      out += "?";
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function checkTextField(
  issues: ExportReconciliationIssue[],
  text: Record<string, string>,
  field: string,
  expected: string,
  normalizeWhitespace = false,
): void {
  const actualRaw = text[field] ?? "";
  const actual = normalizeWhitespace ? actualRaw.replace(/\s+/g, " ").trim() : actualRaw;
  const target = normalizeWhitespace ? normalizeExpectedPdfText(expected) : expected;
  if (actual !== target) {
    issues.push({ scope: "f1040x", code: "line_mismatch", field });
  }
}

function checkCheckboxField(
  issues: ExportReconciliationIssue[],
  checkboxes: FormFieldValues["checkboxes"],
  field: string,
  expected: boolean,
): void {
  if ((checkboxes[field] === true) !== expected) {
    issues.push({ scope: "f1040x", code: "checkbox_mismatch", field });
  }
}

export function reconcileForm1040X(report: Form1040XDraftReport, fields: FormFieldValues, issues: ExportReconciliationIssue[]): void {
  const wholeDollar = (report.roundingMode ?? "wholeDollar") === "wholeDollar";
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);

  checkTextField(issues, fields.text, FORM_1040X_FIELDS.taxYear, String(report.taxYear));

  const qss = report.filingStatus === "mfj" && report.qualifyingSurvivingSpouse === true;
  const statusExpectations: Array<[string, boolean]> = [
    [FORM_1040X_FIELDS.filingStatusSingle, report.filingStatus === "single"],
    [FORM_1040X_FIELDS.filingStatusMfj, report.filingStatus === "mfj" && !qss],
    [FORM_1040X_FIELDS.filingStatusMfs, report.filingStatus === "mfs"],
    [FORM_1040X_FIELDS.filingStatusHoh, report.filingStatus === "hoh"],
    [FORM_1040X_FIELDS.filingStatusQss, qss],
  ];
  for (const [field, expected] of statusExpectations) {
    checkCheckboxField(issues, fields.checkboxes, field, expected);
  }

  const printedCorrected = new Map<string, bigint>();
  for (const row of report.rows) {
    const lineFields = FORM_1040X_LINE_FIELDS[row.line];
    if (!lineFields) {
      issues.push({ scope: "f1040x", code: "line_mismatch", field: row.line });
      continue;
    }
    checkEqual(
      issues,
      "f1040x",
      "line_mismatch",
      readFieldCents(issues, "f1040x", fields.text, lineFields[0]),
      exact(row.originalCents),
      lineFields[0],
    );
    checkEqual(
      issues,
      "f1040x",
      "line_mismatch",
      readFieldCents(issues, "f1040x", fields.text, lineFields[1]),
      exact(row.changeCents),
      lineFields[1],
    );
    const correctedCents = readFieldCents(issues, "f1040x", fields.text, lineFields[2]);
    printedCorrected.set(row.line, correctedCents);
    checkEqual(issues, "f1040x", "line_mismatch", correctedCents, exact(row.correctedCents), lineFields[2]);
  }

  checkTextField(issues, fields.text, FORM_1040X_FIELDS.line6TaxMethod, report.taxMethod ?? "");

  const credits = report.refundableCredits;
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15Schedule8812, credits?.schedule8812 === true);
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15Form2439, credits?.form2439 === true);
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15Form4136, credits?.form4136 === true);
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15Form8863, credits?.form8863 === true);
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15Form8885, credits?.form8885 === true);
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15Form8962, credits?.form8962 === true);
  checkCheckboxField(issues, fields.checkboxes, FORM_1040X_FIELDS.line15OtherCheckbox, Boolean(credits?.other));
  checkTextField(issues, fields.text, FORM_1040X_FIELDS.line15OtherSpecify, credits?.other ?? "");

  const printedSettlement = new Map<string, bigint>();
  for (let n = 16; n <= 23; n++) {
    const key = String(n);
    const field = FORM_1040X_SETTLEMENT_FIELDS[key];
    if (!field) continue;
    const actual = readFieldCents(issues, "f1040x", fields.text, field);
    printedSettlement.set(key, actual);
    const expected = exact(report.settlement[key] ?? 0);
    checkEqual(issues, "f1040x", "line_mismatch", actual, expected, field);
  }
  const l11c = printedCorrected.get("11") ?? 0n;
  const l12c = printedCorrected.get("12") ?? 0n;
  const l13c = printedCorrected.get("13") ?? 0n;
  const l14c = printedCorrected.get("14") ?? 0n;
  const l15c = printedCorrected.get("15") ?? 0n;
  const l16 = printedSettlement.get("16") ?? 0n;
  const l17 = printedSettlement.get("17") ?? 0n;
  const l18 = printedSettlement.get("18") ?? 0n;
  const l19 = printedSettlement.get("19") ?? 0n;
  const l20 = printedSettlement.get("20") ?? 0n;
  const l21 = printedSettlement.get("21") ?? 0n;
  const l22 = printedSettlement.get("22") ?? 0n;
  const l23 = printedSettlement.get("23") ?? 0n;
  checkEqual(issues, "f1040x", "settlement_invariant", l12c + l13c + l14c + l15c + l16, l17, FORM_1040X_SETTLEMENT_FIELDS["17"]);
  checkEqual(issues, "f1040x", "settlement_invariant", l17 - l18, l19, FORM_1040X_SETTLEMENT_FIELDS["19"]);
  checkEqual(issues, "f1040x", "settlement_invariant", l19 - l11c, l21 - l20, FORM_1040X_SETTLEMENT_FIELDS["20"]);
  if (l20 !== 0n && l21 !== 0n) {
    issues.push({ scope: "f1040x", code: "settlement_invariant", field: FORM_1040X_SETTLEMENT_FIELDS["20"] });
  }
  checkEqual(issues, "f1040x", "settlement_invariant", l22 + l23, l21, FORM_1040X_SETTLEMENT_FIELDS["21"]);
  const appliedYear = (report.settlement["23"] ?? 0) > 0 ? String(report.taxYear + 1) : "";
  checkTextField(issues, fields.text, FORM_1040X_FIELDS.line23AppliedTaxYear, appliedYear);

  const dependents = report.dependents;
  const part1Active = Boolean(dependents && hasPart1DependentChanges(dependents));
  const showChildren = Boolean(
    part1Active && dependents && (dependents.children.originalCount > 0 || dependents.children.correctedCount > 0),
  );
  const showOther = Boolean(part1Active && dependents && (dependents.other.originalCount > 0 || dependents.other.correctedCount > 0));
  checkTextField(
    issues,
    fields.text,
    FORM_1040X_FIELDS.line25ChildrenOriginalCount,
    showChildren && dependents ? String(dependents.children.originalCount) : "",
  );
  checkTextField(
    issues,
    fields.text,
    FORM_1040X_FIELDS.line25ChildrenChangeCount,
    showChildren && dependents ? formatSignedCount(dependents.children.changeCount) : "",
  );
  checkTextField(
    issues,
    fields.text,
    FORM_1040X_FIELDS.line25ChildrenCorrectedCount,
    showChildren && dependents ? String(dependents.children.correctedCount) : "",
  );
  checkTextField(
    issues,
    fields.text,
    FORM_1040X_FIELDS.line27OtherOriginalCount,
    showOther && dependents ? String(dependents.other.originalCount) : "",
  );
  checkTextField(
    issues,
    fields.text,
    FORM_1040X_FIELDS.line27OtherChangeCount,
    showOther && dependents ? formatSignedCount(dependents.other.changeCount) : "",
  );
  checkTextField(
    issues,
    fields.text,
    FORM_1040X_FIELDS.line27OtherCorrectedCount,
    showOther && dependents ? String(dependents.other.correctedCount) : "",
  );
  checkCheckboxField(
    issues,
    fields.checkboxes,
    FORM_1040X_FIELDS.part1MoreThanFourDependents,
    Boolean(part1Active && dependents?.moreThanFour),
  );
  FORM_1040X_LINE30_CHECKBOXES.forEach((slot, index) => {
    const flags = part1Active ? dependents?.line30?.[index] : undefined;
    checkCheckboxField(issues, fields.checkboxes, slot.livedWithYouMoreThanHalfYear, flags?.livedWithYouMoreThanHalfYear === true);
    checkCheckboxField(issues, fields.checkboxes, slot.livedInUsMoreThanHalfYear, flags?.livedInUsMoreThanHalfYear === true);
    checkCheckboxField(issues, fields.checkboxes, slot.fullTimeStudent, flags?.fullTimeStudent === true);
    checkCheckboxField(issues, fields.checkboxes, slot.permanentlyDisabled, flags?.permanentlyDisabled === true);
    checkCheckboxField(issues, fields.checkboxes, slot.childTaxCredit, flags?.childTaxCredit === true);
    checkCheckboxField(issues, fields.checkboxes, slot.creditForOtherDependents, flags?.creditForOtherDependents === true);
  });

  checkTextField(issues, fields.text, FORM_1040X_FIELDS.part2Explanation, report.explanation, true);
}

export function reconcileForm1040XFields(report: Form1040XDraftReport, fields: FormFieldValues): void {
  const issues: ExportReconciliationIssue[] = [];
  reconcileForm1040X(report, fields, issues);
  if (issues.length > 0) throw new ExportReconciliationError(issues);
}
