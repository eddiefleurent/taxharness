import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { allocateWholeDollarsCents, type ContinuationStatement, formatIrsDollarString } from "../field-format.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

type Form8919OwnerResult = NonNullable<TaxCalculationResult["federal"]["form8919"]>["owners"][number];
type Form8919EntryResult = NonNullable<TaxCalculationResult["federal"]["form8919"]>["entries"][number];

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const rowField = (rowIndex: number, offset: number) =>
  `topmostSubform[0].Page1[0].Pg1Table[0].Row${rowIndex + 1}[0].f1_${3 + rowIndex * 5 + offset}[0]`;
const rowCheckbox = (rowIndex: number) => `topmostSubform[0].Page1[0].Pg1Table[0].Row${rowIndex + 1}[0].c1_${rowIndex + 1}[0]`;

export const FORM_8919_MAX_FIRM_ROWS = 5;

export const FORM_8919_FIELDS = {
  line6TotalWages: p1(28),
  line8SsWagesAndTips: p1(30),
  line9RemainingWageBase: p1(31),
  line10SsTaxableWages: p1(32),
  line11SsTax: p1(33),
  line12MedicareTax: p1(34),
  line13TotalTax: p1(35),
} as const;

export function form8919FirmRowFields(rowIndex: number): {
  firmName: string;
  reasonCode: string;
  form1099Received: string;
  totalWages: string;
} {
  return {
    firmName: rowField(rowIndex, 0),
    reasonCode: rowField(rowIndex, 2),
    form1099Received: rowCheckbox(rowIndex),
    totalWages: rowField(rowIndex, 4),
  };
}

export function form8919Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.form8919 !== undefined;
}

function isActiveOwner(ownerResult: Form8919OwnerResult, entries: readonly Form8919EntryResult[]): boolean {
  return (
    entries.some((entry) => entry.owner === ownerResult.owner) ||
    ownerResult.line6TotalWagesCents > 0 ||
    ownerResult.line13TotalTaxCents > 0
  );
}

function mapOwnerForm8919(
  ownerResult: Form8919OwnerResult,
  entries: readonly Form8919EntryResult[],
  label: string,
  taxYear: number,
  roundingMode: TaxCalculationResult["federal"]["roundingMode"],
): SupportingFormFields {
  const out = supportingFieldWriter(roundingMode);
  const F = FORM_8919_FIELDS;
  const ownerEntries = entries.filter((entry) => entry.owner === ownerResult.owner);
  const overflow = ownerEntries.length > FORM_8919_MAX_FIRM_ROWS;
  const directEntries = overflow ? ownerEntries.slice(0, FORM_8919_MAX_FIRM_ROWS - 1) : ownerEntries;
  const overflowEntries = overflow ? ownerEntries.slice(FORM_8919_MAX_FIRM_ROWS - 1) : [];

  const visibleWagesRaw = [
    ...directEntries.map((entry) => entry.totalWagesCents),
    ...(overflow ? [sumSafeCents(overflowEntries.map((entry) => entry.totalWagesCents))] : []),
  ];
  const visibleWages =
    roundingMode === "wholeDollar" && visibleWagesRaw.length > 0
      ? allocateWholeDollarsCents(visibleWagesRaw, ownerResult.line6TotalWagesCents)
      : visibleWagesRaw;

  directEntries.forEach((entry, index) => {
    const fields = form8919FirmRowFields(index);
    if (entry.employerName) out.note(fields.firmName, entry.employerName);
    out.note(fields.reasonCode, entry.reasonCode);
    if (entry.reasonCode === "H") out.check(fields.form1099Received);
    out.amount(fields.totalWages, visibleWages[index] ?? entry.totalWagesCents);
  });

  if (overflow) {
    const summaryIndex = FORM_8919_MAX_FIRM_ROWS - 1;
    const summaryFields = form8919FirmRowFields(summaryIndex);
    const wagesRaw = overflowEntries.map((entry) => entry.totalWagesCents);
    const wagesTotal = visibleWages[summaryIndex] ?? sumSafeCents(wagesRaw);
    const wagesAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(wagesRaw, wagesTotal) : wagesRaw;
    const distinctCodes = [...new Set(overflowEntries.map((entry) => entry.reasonCode))];
    const fmt = (cents: number) => formatIrsDollarString(cents, roundingMode);

    out.note(summaryFields.firmName, `Additional firms (${overflowEntries.length}) (see attached statement)`);
    out.note(summaryFields.reasonCode, distinctCodes.length === 1 ? (distinctCodes[0] ?? "VAR") : "VAR");
    if (distinctCodes.length === 1 && distinctCodes[0] === "H") out.check(summaryFields.form1099Received);
    out.amount(summaryFields.totalWages, wagesTotal);

    const statement: ContinuationStatement = {
      formTitle: label,
      taxYear,
      partLabel: "Lines 1-5 - Firms",
      subtitle: "Overflow misclassified-worker firms summarized on Line 5",
      roundingMode,
      columns: [
        { header: "Name of firm", width: 244 },
        { header: "Reason code", width: 80 },
        { header: "1099 received", width: 80 },
        { header: "Total wages", width: 120, align: "right" },
      ],
      rows: overflowEntries.map((entry, idx) => [
        entry.employerName ?? `Firm ${idx + FORM_8919_MAX_FIRM_ROWS}`,
        entry.reasonCode,
        entry.reasonCode === "H" ? "Yes" : "No",
        fmt(wagesAlloc[idx] ?? entry.totalWagesCents),
      ]),
      totalsRow: ["Total (Form 8919, Line 5)", "", "", fmt(wagesTotal)],
      totalChecks: [{ parentField: summaryFields.totalWages, columnIndex: 3 }],
    };
    out.addContinuation(statement);
  }
  out.amount(F.line6TotalWages, ownerResult.line6TotalWagesCents);
  out.amount(F.line8SsWagesAndTips, ownerResult.line8SsWagesAndTipsBeforeCents);
  out.amount(F.line9RemainingWageBase, ownerResult.line9RemainingSocialSecurityWageBaseCents);
  out.amount(F.line10SsTaxableWages, ownerResult.line10SsTaxableWagesCents);
  out.amount(F.line11SsTax, ownerResult.line11SsTaxCents);
  out.amount(F.line12MedicareTax, ownerResult.line12MedicareTaxCents);
  out.amount(F.line13TotalTax, ownerResult.line13TotalTaxCents);
  const rowTotalCents = sumSafeCents(ownerEntries.map((entry) => entry.totalWagesCents));
  const rowToleranceCents = roundingMode === "wholeDollar" ? ownerEntries.length * 100 : 0;
  const consistent =
    Math.abs(rowTotalCents - ownerResult.line6TotalWagesCents) <= rowToleranceCents &&
    sumSafeCents(visibleWages) === ownerResult.line6TotalWagesCents &&
    sumSafeCents([ownerResult.line11SsTaxCents, ownerResult.line12MedicareTaxCents]) === ownerResult.line13TotalTaxCents;
  if (!consistent) {
    out.diverge(divergence("FORM_8919_MISMATCH", label, "its lines do not reconcile."));
  }
  return out.done();
}

export function mapForm8919Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const form = result.federal.form8919;
  const out = supportingFieldWriter(result.federal.roundingMode);
  if (!form || form.owners.length === 0) return out.done();
  const activeOwners = form.owners.filter((ownerResult) => isActiveOwner(ownerResult, form.entries));
  const owners = activeOwners.length > 0 ? activeOwners : form.owners;
  const [firstOwner, ...spouseOwners] = owners;
  if (!firstOwner) return out.done();
  const primary = mapOwnerForm8919(firstOwner, form.entries, "Form 8919", result.federal.taxYear, result.federal.roundingMode);
  const done: SupportingFormFields = { ...primary, manualSteps: [...primary.manualSteps] };
  if (primary.divergence) done.divergence = primary.divergence;
  for (const ownerResult of spouseOwners) {
    const label = ownerResult.owner === "spouse" ? "Form 8919 (Spouse)" : "Form 8919";
    const copy = mapOwnerForm8919(ownerResult, form.entries, label, result.federal.taxYear, result.federal.roundingMode);
    if (copy.divergence && !done.divergence) done.divergence = copy.divergence;
    done.manualSteps.push(...copy.manualSteps);
    done.extraCopies = [...(done.extraCopies ?? []), { suffix: ownerResult.owner, label, values: copy }];
  }
  return done;
}
