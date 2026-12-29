import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { allocateWholeDollarsCents, type FormFieldValues, formatIrsDollarString, pad2 } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";

export const SCHEDULE_B_PART1_MAX_ROWS = 14;
export const SCHEDULE_B_PART2_MAX_ROWS = 15;
const SCHEDULE_B_PART3_LINE7B_LINE1_MAX_CODES = 12;
export const SCHEDULE_B_FIELDS = {
  part1Line2TotalInterest: "topmostSubform[0].Page1[0].f1_31[0]",
  part1Line3ExcludableInterest: "topmostSubform[0].Page1[0].f1_32[0]",
  part1Line4TaxableInterest: "topmostSubform[0].Page1[0].f1_33[0]",
  part2Line6TotalDividends: "topmostSubform[0].Page1[0].f1_64[0]",
  part3Line7aYes: "topmostSubform[0].Page1[0].TagcorrectingSubform[0].c1_1[0]",
  part3Line7aNo: "topmostSubform[0].Page1[0].TagcorrectingSubform[0].c1_1[1]",
  part3Line7aFbarYes: "topmostSubform[0].Page1[0].c1_2[0]",
  part3Line7aFbarNo: "topmostSubform[0].Page1[0].c1_2[1]",
  part3Line7bCountries1: "topmostSubform[0].Page1[0].f1_65[0]",
  part3Line7bCountries2: "topmostSubform[0].Page1[0].f1_66[0]",
  part3Line8Yes: "topmostSubform[0].Page1[0].c1_3[0]",
  part3Line8No: "topmostSubform[0].Page1[0].c1_3[1]",
} as const;

function splitScheduleBLine7bCountries(countryCodes: readonly string[]): { line1?: string; line2?: string } {
  if (countryCodes.length === 0) return {};
  const line1 = countryCodes.slice(0, SCHEDULE_B_PART3_LINE7B_LINE1_MAX_CODES).join(", ");
  const rest = countryCodes.slice(SCHEDULE_B_PART3_LINE7B_LINE1_MAX_CODES);
  return rest.length > 0 ? { line1, line2: rest.join(", ") } : { line1 };
}

export function scheduleBInterestRowFields(rowIndex: number): { payer: string; amount: string } {
  const payerIdx = 3 + rowIndex * 2;
  const amountIdx = payerIdx + 1;
  const payerSuffix = `f1_${pad2(payerIdx)}[0]`;
  const payer =
    rowIndex === 0 ? `topmostSubform[0].Page1[0].Line1_ReadOrder[0].${payerSuffix}` : `topmostSubform[0].Page1[0].${payerSuffix}`;
  const amount = `topmostSubform[0].Page1[0].f1_${pad2(amountIdx)}[0]`;
  return { payer, amount };
}

export function scheduleBDividendRowFields(rowIndex: number): { payer: string; amount: string } {
  const payerIdx = 34 + rowIndex * 2;
  const amountIdx = payerIdx + 1;
  const payerSuffix = `f1_${pad2(payerIdx)}[0]`;
  const payer =
    rowIndex === 0 ? `topmostSubform[0].Page1[0].ReadOrderControl[0].${payerSuffix}` : `topmostSubform[0].Page1[0].${payerSuffix}`;
  const amount = `topmostSubform[0].Page1[0].f1_${pad2(amountIdx)}[0]`;
  return { payer, amount };
}

function includedPayers(input: TaxReturnInput) {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const includedInts = includesSpouse ? input.form1099Ints : input.form1099Ints.filter((f) => f.owner !== "spouse");
  const includedDivs = includesSpouse ? input.form1099Divs : input.form1099Divs.filter((f) => f.owner !== "spouse");

  return { includedInts, includedDivs };
}

export function shouldAttachScheduleB(input: TaxReturnInputDraft, { federal }: TaxCalculationResult): boolean {
  const part3 = federal.foreignAssets?.scheduleB;
  if (
    federal.taxableInterestCents !== 0 ||
    federal.taxExemptInterestCents !== 0 ||
    federal.ordinaryDividendsCents !== 0 ||
    federal.qualifiedDividendsCents !== 0 ||
    (federal.form8815?.appliedExclusionCents ?? 0) > 0 ||
    part3?.line7aAccount ||
    part3?.line8ForeignTrust
  )
    return true;
  if (!input.form1099Ints?.length && !input.form1099Divs?.length && !input.scheduleK1s?.length) return false;
  const { includedInts, includedDivs } = includedPayers(parseExportInput(input));
  return includedInts.length > 0 || includedDivs.length > 0;
}

function scheduleBOverflowRows(
  payers: readonly { payer: string; amountCents: number }[],
  maxRows: number,
  mode: TaxReturnInput["roundingMode"],
  targetTotalCents: number,
): {
  printedRows: Array<{ payer: string; amountCents: number }>;
  printedAmounts: number[];
  overflowPayers: Array<{ payer: string; amountCents: number }>;
} {
  const overflow = payers.length > maxRows;
  const direct = overflow ? payers.slice(0, maxRows - 1) : payers;
  const overflowRaw = overflow ? payers.slice(maxRows - 1) : [];
  const printedRows = overflow
    ? [
        ...direct,
        {
          payer: `Additional payers (${overflowRaw.length}) (see attached statement)`,
          amountCents: sumSafeCents(overflowRaw.map((row) => row.amountCents)),
        },
      ]
    : [...payers];
  const printedAmounts =
    mode === "wholeDollar"
      ? allocateWholeDollarsCents(
          printedRows.map((row) => row.amountCents),
          targetTotalCents,
        )
      : printedRows.map((row) => row.amountCents);
  if (!overflow) {
    return { printedRows, printedAmounts, overflowPayers: [] };
  }
  const summaryAmountCents = printedAmounts[maxRows - 1] ?? sumSafeCents(overflowRaw.map((row) => row.amountCents));
  const overflowAllocated =
    mode === "wholeDollar"
      ? allocateWholeDollarsCents(
          overflowRaw.map((row) => row.amountCents),
          summaryAmountCents,
        )
      : overflowRaw.map((row) => row.amountCents);
  return {
    printedRows,
    printedAmounts,
    overflowPayers: overflowRaw.map((row, idx) => ({ payer: row.payer, amountCents: overflowAllocated[idx] ?? row.amountCents })),
  };
}

export function scheduleBContinuation(input: TaxReturnInput, totals?: { grossInterestCents?: number; ordinaryDividendsCents?: number }) {
  const { includedInts, includedDivs } = includedPayers(input);
  const interestByPayer = includedInts.map((f) => ({
    payer: f.payer,
    amountCents: sumSafeCents([f.box1InterestCents, f.box3UsTreasuryInterestCents]),
  }));
  const divByPayer = includedDivs.map((f) => ({ payer: f.payer, amountCents: f.box1aOrdinaryDividendsCents }));
  const intTotal = totals?.grossInterestCents ?? sumSafeCents(interestByPayer.map((row) => row.amountCents));
  const divTotal = totals?.ordinaryDividendsCents ?? sumSafeCents(divByPayer.map((row) => row.amountCents));
  const intPlan = scheduleBOverflowRows(interestByPayer, SCHEDULE_B_PART1_MAX_ROWS, input.roundingMode, intTotal);
  const divPlan = scheduleBOverflowRows(divByPayer, SCHEDULE_B_PART2_MAX_ROWS, input.roundingMode, divTotal);
  const toPair = (row: { payer: string; amountCents: number }): [string, number] => [row.payer, row.amountCents];
  return { interest: intPlan.overflowPayers.map(toPair), dividends: divPlan.overflowPayers.map(toPair) };
}

export function mapScheduleBFields(rawInput: TaxReturnInputDraft, result: TaxCalculationResult): FormFieldValues {
  const input: TaxReturnInput = parseExportInput(rawInput);
  const { federal } = result;
  const mode = federal.roundingMode;
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);

  const text: Record<string, string> = {};
  const warnings: string[] = [];
  const continuations: NonNullable<FormFieldValues["continuations"]> = [];
  const { includedInts, includedDivs } = includedPayers(input);

  if (includedInts.length > SCHEDULE_B_PART1_MAX_ROWS) {
    warnings.push(
      `Schedule B Part I has ${includedInts.length} interest payers (> ${SCHEDULE_B_PART1_MAX_ROWS} rows); aggregated remaining payers onto row ${SCHEDULE_B_PART1_MAX_ROWS}.`,
    );
  }

  const interestByPayer = includedInts.map((f) => ({
    payer: f.payer,
    amountCents: sumSafeCents([f.box1InterestCents, f.box3UsTreasuryInterestCents]),
  }));
  const appliedExclusionCents = federal.form8815?.appliedExclusionCents ?? 0;
  const grossInterestCents = sumSafeCents([federal.taxableInterestCents, appliedExclusionCents]);
  const intPlan = scheduleBOverflowRows(interestByPayer, SCHEDULE_B_PART1_MAX_ROWS, mode, grossInterestCents);

  intPlan.printedRows.forEach((row, idx) => {
    const fields = scheduleBInterestRowFields(idx);
    const amountCents = intPlan.printedAmounts[idx];
    if (amountCents === undefined) return;
    text[fields.payer] = row.payer;
    text[fields.amount] = fmt(amountCents);
  });

  if (intPlan.overflowPayers.length > 0) {
    const summaryField = scheduleBInterestRowFields(SCHEDULE_B_PART1_MAX_ROWS - 1).amount;
    const summaryCents = intPlan.printedAmounts[SCHEDULE_B_PART1_MAX_ROWS - 1] ?? 0;
    continuations.push({
      formTitle: "Schedule B (Form 1040)",
      taxYear: federal.taxYear,
      partLabel: "Part I - Interest (Line 1)",
      subtitle: "Overflow interest payers summarized on Part I, line 1, row 14",
      roundingMode: mode,
      columns: [
        { header: "Name of payer", width: 404 },
        { header: "Amount", width: 120, align: "right" },
      ],
      rows: intPlan.overflowPayers.map((row) => [row.payer, fmt(row.amountCents)]),
      totalsRow: ["Total (carried to Schedule B, Part I, row 14)", fmt(summaryCents)],
      totalChecks: [{ parentField: summaryField, columnIndex: 1 }],
    });
  }

  text[SCHEDULE_B_FIELDS.part1Line2TotalInterest] = fmt(grossInterestCents);
  if (appliedExclusionCents > 0) {
    text[SCHEDULE_B_FIELDS.part1Line3ExcludableInterest] = fmt(appliedExclusionCents);
  }
  text[SCHEDULE_B_FIELDS.part1Line4TaxableInterest] = fmt(federal.taxableInterestCents);

  if (includedDivs.length > SCHEDULE_B_PART2_MAX_ROWS) {
    warnings.push(
      `Schedule B Part II has ${includedDivs.length} dividend payers (> ${SCHEDULE_B_PART2_MAX_ROWS} rows); aggregated remaining payers onto row ${SCHEDULE_B_PART2_MAX_ROWS}.`,
    );
  }

  const divByPayer = includedDivs.map((f) => ({ payer: f.payer, amountCents: f.box1aOrdinaryDividendsCents }));
  const divPlan = scheduleBOverflowRows(divByPayer, SCHEDULE_B_PART2_MAX_ROWS, mode, federal.ordinaryDividendsCents);

  divPlan.printedRows.forEach((row, idx) => {
    const fields = scheduleBDividendRowFields(idx);
    const amountCents = divPlan.printedAmounts[idx];
    if (amountCents === undefined) return;
    text[fields.payer] = row.payer;
    text[fields.amount] = fmt(amountCents);
  });

  if (divPlan.overflowPayers.length > 0) {
    const summaryField = scheduleBDividendRowFields(SCHEDULE_B_PART2_MAX_ROWS - 1).amount;
    const summaryCents = divPlan.printedAmounts[SCHEDULE_B_PART2_MAX_ROWS - 1] ?? 0;
    continuations.push({
      formTitle: "Schedule B (Form 1040)",
      taxYear: federal.taxYear,
      partLabel: "Part II - Ordinary Dividends (Line 5)",
      subtitle: "Overflow dividend payers summarized on Part II, line 5, row 15",
      roundingMode: mode,
      columns: [
        { header: "Name of payer", width: 404 },
        { header: "Amount", width: 120, align: "right" },
      ],
      rows: divPlan.overflowPayers.map((row) => [row.payer, fmt(row.amountCents)]),
      totalsRow: ["Total (carried to Schedule B, Part II, row 15)", fmt(summaryCents)],
      totalChecks: [{ parentField: summaryField, columnIndex: 1 }],
    });
  }

  text[SCHEDULE_B_FIELDS.part2Line6TotalDividends] = fmt(federal.ordinaryDividendsCents);

  const checkboxes: Record<string, boolean> = {};
  if (federal.foreignAssets) {
    const part3 = federal.foreignAssets.scheduleB;
    checkboxes[part3.line7aAccount ? SCHEDULE_B_FIELDS.part3Line7aYes : SCHEDULE_B_FIELDS.part3Line7aNo] = true;
    if (part3.line7aAccount) {
      checkboxes[part3.line7aFbarRequired ? SCHEDULE_B_FIELDS.part3Line7aFbarYes : SCHEDULE_B_FIELDS.part3Line7aFbarNo] = true;
      if (part3.line7aFbarRequired && part3.line7bCountryCodes.length > 0) {
        const { line1, line2 } = splitScheduleBLine7bCountries(part3.line7bCountryCodes);
        if (line1) text[SCHEDULE_B_FIELDS.part3Line7bCountries1] = line1;
        if (line2) text[SCHEDULE_B_FIELDS.part3Line7bCountries2] = line2;
      }
    }
    checkboxes[part3.line8ForeignTrust ? SCHEDULE_B_FIELDS.part3Line8Yes : SCHEDULE_B_FIELDS.part3Line8No] = true;
  }

  return { text, checkboxes, warnings, ...(continuations.length > 0 && { continuations }) };
}
