import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form8915FFieldsForYear } from "../federal/f8915f-fields.js";
import {
  checkEqual,
  type ExportReconciliationIssue,
  readFieldCents,
  reconcile1099RAccountBucket,
  roundCents,
  type SupportingFormValuesMap,
} from "./runtime-reconcile-shared.js";

interface ExpectedOwner8915FBuckets {
  line2ColACents: number;
  line2ColBCents: number;
  line3ColACents: number;
  line3ColBCents: number;
  line4ColACents: number;
  line4ColBCents: number;
}

function expectedOwner8915FBuckets(
  owner: "primary" | "spouse",
  input: TaxReturnInput,
  result: TaxCalculationResult,
): ExpectedOwner8915FBuckets | undefined {
  const partOne = owner === "spouse" ? result.federal.form5329?.spouse?.partOne : result.federal.form5329?.primary.partOne;
  if (!partOne || (partOne.disasterDistributionCents <= 0 && partOne.disasterDeferredIncomeCents <= 0)) return undefined;
  const ownerForms = input.form1099Rs.filter((form) => {
    const formOwner = form.owner === "spouse" ? "spouse" : "primary";
    return formOwner === owner && !form.isRothConversion && form.qualifiedDisasterRecoveryDistribution === true;
  });
  let activeCount = 0;
  let line2ColACents = 0;
  let line2ColBCents = 0;
  let line3ColACents = 0;
  let line3ColBCents = 0;
  let line4ColACents = 0;
  let line4ColBCents = 0;
  for (let index = 0; index < ownerForms.length; index += 1) {
    const form = ownerForms[index];
    const line = partOne.disasterLines[index];
    if (!form || !line || line.paidCents <= 0) continue;
    activeCount += 1;
    const bucket = reconcile1099RAccountBucket(form);
    if (bucket === "non_ira_plan") {
      line2ColACents = sumSafeCents([line2ColACents, line.paidCents]);
      line2ColBCents = sumSafeCents([line2ColBCents, line.qualifiedCents]);
    } else if (bucket === "roth_ira") {
      line4ColACents = sumSafeCents([line4ColACents, line.paidCents]);
      line4ColBCents = sumSafeCents([line4ColBCents, line.qualifiedCents]);
    } else {
      line3ColACents = sumSafeCents([line3ColACents, line.paidCents]);
      line3ColBCents = sumSafeCents([line3ColBCents, line.qualifiedCents]);
    }
  }
  if (activeCount === 0) return undefined;
  return { line2ColACents, line2ColBCents, line3ColACents, line3ColBCents, line4ColACents, line4ColBCents };
}

export function reconcileForm8915F(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
  input?: TaxReturnInput,
): void {
  const f = result.federal;
  const raw8915f = forms.f8915f;
  const f8915fCopies = Array.isArray(raw8915f) ? raw8915f : raw8915f ? [raw8915f] : [];
  if (f8915fCopies.length === 0 || !f.form5329) return;

  const F = form8915FFieldsForYear(f.taxYear);
  const wholeDollar = f.roundingMode === "wholeDollar";
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);

  let totalLine6 = 0n;
  let totalDeferred = 0n;
  for (const copy of f8915fCopies) {
    const line6 = readFieldCents(issues, "supporting", copy.text, F.line6TotalQualified);
    const line10 = readFieldCents(issues, "supporting", copy.text, F.line10PlanTaxable);
    const line11 = readFieldCents(issues, "supporting", copy.text, F.line11PlanCurrentYear);
    const line18 = readFieldCents(issues, "supporting", copy.text, F.line18Form8606Line15b);
    const line19 = readFieldCents(issues, "supporting", copy.text, F.line19Form8606Line25b);
    const line20 = readFieldCents(issues, "supporting", copy.text, F.line20IraNon8606);
    const line21 = readFieldCents(issues, "supporting", copy.text, F.line21IraTaxable);
    const line22 = readFieldCents(issues, "supporting", copy.text, F.line22IraCurrentYear);
    checkEqual(issues, "supporting", "line_mismatch", line18 + line19 + line20, line21, F.line21IraTaxable);
    const partTwoActive = Boolean(copy.checkboxes[F.line8Yes]);
    const partThreeActive = Boolean(copy.checkboxes[F.line16Yes]);
    if (partTwoActive && partThreeActive && Boolean(copy.checkboxes[F.line11ElectOut]) !== Boolean(copy.checkboxes[F.line22ElectOut])) {
      issues.push({ scope: "supporting", code: "line_mismatch", field: F.line22ElectOut });
    }
    totalLine6 += line6;
    totalDeferred += line10 - line11 + (line21 - line22);
  }
  checkEqual(issues, "supporting", "line_mismatch", totalLine6, BigInt(f.form5329.totalDisasterDistributionCents), F.line6TotalQualified);
  checkEqual(
    issues,
    "supporting",
    "line_mismatch",
    totalDeferred,
    BigInt(f.form5329.totalDisasterDeferredIncomeCents),
    F.line11PlanCurrentYear,
  );

  if (!input) return;
  const includeSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const expectedOwners: ExpectedOwner8915FBuckets[] = [];
  const primary = expectedOwner8915FBuckets("primary", input, result);
  if (primary) expectedOwners.push(primary);
  if (includeSpouse) {
    const spouse = expectedOwner8915FBuckets("spouse", input, result);
    if (spouse) expectedOwners.push(spouse);
  }
  if (expectedOwners.length !== f8915fCopies.length) {
    issues.push({ scope: "supporting", code: "missing_copy", field: "f8915f" });
    return;
  }
  for (let index = 0; index < expectedOwners.length; index += 1) {
    const expected = expectedOwners[index];
    const copy = f8915fCopies[index];
    if (!expected || !copy) continue;
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", copy.text, F.line2ColA),
      exact(expected.line2ColACents),
      F.line2ColA,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", copy.text, F.line2ColB),
      exact(expected.line2ColBCents),
      F.line2ColB,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", copy.text, F.line3ColA),
      exact(expected.line3ColACents),
      F.line3ColA,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", copy.text, F.line3ColB),
      exact(expected.line3ColBCents),
      F.line3ColB,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", copy.text, F.line4ColA),
      exact(expected.line4ColACents),
      F.line4ColA,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      readFieldCents(issues, "supporting", copy.text, F.line4ColB),
      exact(expected.line4ColBCents),
      F.line4ColB,
    );
    const expectPartTwo = expected.line2ColBCents > 0;
    const expectPartThree = sumSafeCents([expected.line3ColBCents, expected.line4ColBCents]) > 0;
    if (Boolean(copy.checkboxes[F.line8Yes]) !== expectPartTwo) {
      issues.push({ scope: "supporting", code: "checkbox_mismatch", field: F.line8Yes });
    }
    if (Boolean(copy.checkboxes[F.line8No]) !== !expectPartTwo) {
      issues.push({ scope: "supporting", code: "checkbox_mismatch", field: F.line8No });
    }
    if (Boolean(copy.checkboxes[F.line16Yes]) !== expectPartThree) {
      issues.push({ scope: "supporting", code: "checkbox_mismatch", field: F.line16Yes });
    }
    if (Boolean(copy.checkboxes[F.line16No]) !== !expectPartThree) {
      issues.push({ scope: "supporting", code: "checkbox_mismatch", field: F.line16No });
    }
  }
}
