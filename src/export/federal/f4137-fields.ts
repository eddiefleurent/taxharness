import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";

type Form4137Employer = NonNullable<NonNullable<TaxReturnInput["form4137"]>["employers"]>[number];
type Form4137OwnerResult = NonNullable<TaxCalculationResult["federal"]["form4137"]>["owners"][number];

import { allocateWholeDollarsCents, type ContinuationStatement, formatIrsDollarString } from "../field-format.js";
import { divergence, minus, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const row = (rowIndex: number, offset: number) =>
  `topmostSubform[0].Page1[0].Table_Line1[0].BodyRow${rowIndex + 1}[0].f1_${3 + rowIndex * 4 + offset}[0]`;

export const FORM_4137_MAX_EMPLOYER_ROWS = 5;

export const FORM_4137_FIELDS = {
  line2CashTipsReceived: p1(23),
  line3CashTipsReported: p1(24),
  line4TotalTips: p1(25),
  line5TipsUnder20Monthly: p1(26),
  line6MedicareTaxableTips: p1(27),
  line8SsWagesAndTips: p1(29),
  line9RemainingWageBase: p1(30),
  line10SsTaxableTips: p1(31),
  line11SsTax: p1(32),
  line12MedicareTax: p1(33),
  line13TotalTax: p1(34),
} as const;

export function form4137EmployerRowFields(rowIndex: number): { employerName: string; cashReceived: string; cashReported: string } {
  return { employerName: row(rowIndex, 0), cashReceived: row(rowIndex, 2), cashReported: row(rowIndex, 3) };
}

export function form4137Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.form4137 !== undefined;
}

function employersForOwner(input: TaxReturnInput, owner: "primary" | "spouse"): Form4137Employer[] {
  const form = input.form4137;
  if (!form) return [];
  const fromArray = (form.employers ?? []).filter((employer) => employer.owner === owner);
  const singletonTotal = sumSafeCents([
    form.cashTipsReceivedCents,
    form.tipsReportedToEmployerCents,
    form.tipsUnder20MonthlyCents,
    form.allocatedTipsCents,
  ]);
  const singleton: Form4137Employer | undefined =
    singletonTotal > 0 && (form.owner ?? "primary") === owner
      ? {
          employerName: form.employerName,
          owner,
          cashTipsReceivedCents: form.cashTipsReceivedCents,
          tipsReportedToEmployerCents: form.tipsReportedToEmployerCents,
          tipsUnder20MonthlyCents: form.tipsUnder20MonthlyCents,
          allocatedTipsCents: form.allocatedTipsCents,
        }
      : undefined;
  return singleton ? [...fromArray, singleton] : fromArray;
}

function isActiveOwner(input: TaxReturnInput, ownerResult: Form4137OwnerResult): boolean {
  return (
    employersForOwner(input, ownerResult.owner).length > 0 ||
    ownerResult.line1CashTipsReceivedCents > 0 ||
    ownerResult.line4TotalTipsCents > 0 ||
    ownerResult.line13TotalTaxCents > 0
  );
}

function mapOwnerForm4137(
  input: TaxReturnInput,
  ownerResult: Form4137OwnerResult,
  label: string,
  taxYear: number,
  roundingMode: TaxCalculationResult["federal"]["roundingMode"],
): SupportingFormFields {
  const out = supportingFieldWriter(roundingMode);
  const F = FORM_4137_FIELDS;
  const employers = employersForOwner(input, ownerResult.owner);
  const overflow = employers.length > FORM_4137_MAX_EMPLOYER_ROWS;
  const directEmployers = overflow ? employers.slice(0, FORM_4137_MAX_EMPLOYER_ROWS - 1) : employers;
  const overflowEmployers = overflow ? employers.slice(FORM_4137_MAX_EMPLOYER_ROWS - 1) : [];

  const visibleReceivedRaw = [
    ...directEmployers.map((e) => e.cashTipsReceivedCents),
    ...(overflow ? [sumSafeCents(overflowEmployers.map((e) => e.cashTipsReceivedCents))] : []),
  ];
  const visibleReportedRaw = [
    ...directEmployers.map((e) => e.tipsReportedToEmployerCents),
    ...(overflow ? [sumSafeCents(overflowEmployers.map((e) => e.tipsReportedToEmployerCents))] : []),
  ];
  const visibleReceived =
    roundingMode === "wholeDollar" && visibleReceivedRaw.length > 0
      ? allocateWholeDollarsCents(visibleReceivedRaw, ownerResult.line1CashTipsReceivedCents)
      : visibleReceivedRaw;
  const visibleReported =
    roundingMode === "wholeDollar" && visibleReportedRaw.length > 0
      ? allocateWholeDollarsCents(visibleReportedRaw, ownerResult.line2TipsReportedToEmployerCents)
      : visibleReportedRaw;

  directEmployers.forEach((employer, index) => {
    const fields = form4137EmployerRowFields(index);
    if (employer.employerName) out.note(fields.employerName, employer.employerName);
    out.amount(fields.cashReceived, visibleReceived[index] ?? employer.cashTipsReceivedCents);
    out.amount(fields.cashReported, visibleReported[index] ?? employer.tipsReportedToEmployerCents);
  });

  if (overflow) {
    const summaryIndex = FORM_4137_MAX_EMPLOYER_ROWS - 1;
    const summaryFields = form4137EmployerRowFields(summaryIndex);
    const recvRaw = overflowEmployers.map((e) => e.cashTipsReceivedCents);
    const repRaw = overflowEmployers.map((e) => e.tipsReportedToEmployerCents);
    const recvTotal = visibleReceived[summaryIndex] ?? sumSafeCents(recvRaw);
    const repTotal = visibleReported[summaryIndex] ?? sumSafeCents(repRaw);
    const recvAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(recvRaw, recvTotal) : recvRaw;
    const repAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(repRaw, repTotal) : repRaw;
    const fmt = (cents: number) => formatIrsDollarString(cents, roundingMode);

    out.note(summaryFields.employerName, `Additional employers (${overflowEmployers.length}) (see attached statement)`);
    out.amount(summaryFields.cashReceived, recvTotal);
    out.amount(summaryFields.cashReported, repTotal);

    const statement: ContinuationStatement = {
      formTitle: label,
      taxYear,
      partLabel: "Line 1 - Employers",
      subtitle: "Overflow tip employers summarized on Line 1, row 5",
      roundingMode,
      columns: [
        { header: "Name of employer", width: 284 },
        { header: "Cash and charge tips", width: 120, align: "right" },
        { header: "Tips reported", width: 120, align: "right" },
      ],
      rows: overflowEmployers.map((employer, idx) => [
        employer.employerName ?? `Employer ${idx + FORM_4137_MAX_EMPLOYER_ROWS}`,
        fmt(recvAlloc[idx] ?? employer.cashTipsReceivedCents),
        fmt(repAlloc[idx] ?? employer.tipsReportedToEmployerCents),
      ]),
      totalsRow: ["Total (Form 4137, Line 1, row 5)", fmt(recvTotal), fmt(repTotal)],
      totalChecks: [
        { parentField: summaryFields.cashReceived, columnIndex: 1 },
        { parentField: summaryFields.cashReported, columnIndex: 2 },
      ],
    };
    out.addContinuation(statement);
  }
  out.amount(F.line2CashTipsReceived, ownerResult.line1CashTipsReceivedCents);
  out.amount(F.line3CashTipsReported, ownerResult.line2TipsReportedToEmployerCents);
  out.amount(F.line4TotalTips, ownerResult.line4TotalTipsCents);
  out.amount(F.line5TipsUnder20Monthly, ownerResult.line5TipsUnder20MonthlyCents);
  out.amount(F.line6MedicareTaxableTips, ownerResult.line6MedicareTaxableTipsCents);
  out.amount(F.line8SsWagesAndTips, ownerResult.line8SsWagesAndTipsBeforeCents);
  out.amount(F.line9RemainingWageBase, ownerResult.line9RemainingSocialSecurityWageBaseCents);
  out.amount(F.line10SsTaxableTips, ownerResult.line10SsTaxableTipsCents);
  out.amount(F.line11SsTax, ownerResult.line11SsTaxCents);
  out.amount(F.line12MedicareTax, ownerResult.line12MedicareTaxCents);
  out.amount(F.line13TotalTax, ownerResult.line13TotalTaxCents);
  const consistent =
    minus(ownerResult.line1CashTipsReceivedCents, ownerResult.line2TipsReportedToEmployerCents) ===
      Math.max(0, ownerResult.line3UnreportedTipsCents) &&
    sumSafeCents([ownerResult.line11SsTaxCents, ownerResult.line12MedicareTaxCents]) === ownerResult.line13TotalTaxCents &&
    minus(ownerResult.line4TotalTipsCents, ownerResult.line5TipsUnder20MonthlyCents) <= ownerResult.line6MedicareTaxableTipsCents;
  if (!consistent) {
    out.diverge(divergence("FORM_4137_MISMATCH", label, "its lines do not reconcile."));
  }
  return out.done();
}

export function mapForm4137Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const form = result.federal.form4137;
  const out = supportingFieldWriter(result.federal.roundingMode);
  if (!form || form.owners.length === 0) return out.done();
  const activeOwners = form.owners.filter((ownerResult) => isActiveOwner(input, ownerResult));
  const owners = activeOwners.length > 0 ? activeOwners : form.owners;
  const [firstOwner, ...spouseOwners] = owners;
  if (!firstOwner) return out.done();
  const primary = mapOwnerForm4137(input, firstOwner, "Form 4137", result.federal.taxYear, result.federal.roundingMode);
  const done: SupportingFormFields = { ...primary, manualSteps: [...primary.manualSteps] };
  if (primary.divergence) done.divergence = primary.divergence;
  for (const ownerResult of spouseOwners) {
    const label = ownerResult.owner === "spouse" ? "Form 4137 (Spouse)" : "Form 4137";
    const copy = mapOwnerForm4137(input, ownerResult, label, result.federal.taxYear, result.federal.roundingMode);
    if (copy.divergence && !done.divergence) done.divergence = copy.divergence;
    done.manualSteps.push(...copy.manualSteps);
    done.extraCopies = [...(done.extraCopies ?? []), { suffix: ownerResult.owner, label, values: copy }];
  }
  return done;
}
