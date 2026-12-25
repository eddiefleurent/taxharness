import { taxParamsFor } from "../../tax/core/params.js";
import type { RoundingMode, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  type AllocatedForm8949Lot,
  allocateForm8949Lots,
  type ColumnCents,
  capitalDateWarnings,
  FORM_8949_LONG_BOXES,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_SHORT_BOXES,
  type Form8949LongBox,
  type Form8949ShortBox,
  form8949AdjustmentCode,
  form8949Box,
  form8949Lots,
  sumColumns,
} from "../../tax/index.js";
import {
  type FormFieldValues,
  formatIrsPrintedDate as form8949PrintedDate,
  formatAdjustment,
  formatIrsDollarString,
  pad2,
} from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { scheduleDForm8949Lots } from "./capital-form-amounts.js";

export { FORM_8949_ROWS_PER_PAGE, type Form8949LongBox, type Form8949ShortBox, form8949Box, form8949PrintedDate };

export interface Form8949SheetPair {
  part1?: { box: Form8949ShortBox; fields: FormFieldValues };
  part2?: { box: Form8949LongBox; fields: FormFieldValues };
}

export const FORM_8949_PART1_BOX_FIELDS: Record<Form8949ShortBox, string> = {
  A: "topmostSubform[0].Page1[0].c1_1[0]",
  B: "topmostSubform[0].Page1[0].c1_1[1]",
  C: "topmostSubform[0].Page1[0].c1_1[2]",
  G: "topmostSubform[0].Page1[0].c1_1[3]",
  H: "topmostSubform[0].Page1[0].c1_1[4]",
  I: "topmostSubform[0].Page1[0].c1_1[5]",
};

export const FORM_8949_PART2_BOX_FIELDS: Record<Form8949LongBox, string> = {
  D: "topmostSubform[0].Page2[0].c2_1[0]",
  E: "topmostSubform[0].Page2[0].c2_1[1]",
  F: "topmostSubform[0].Page2[0].c2_1[2]",
  J: "topmostSubform[0].Page2[0].c2_1[3]",
  K: "topmostSubform[0].Page2[0].c2_1[4]",
  L: "topmostSubform[0].Page2[0].c2_1[5]",
};

export const FORM_8949_TOTAL_FIELDS = {
  part1Proceeds: "topmostSubform[0].Page1[0].f1_91[0]",
  part1Basis: "topmostSubform[0].Page1[0].f1_92[0]",
  part1Adjustments: "topmostSubform[0].Page1[0].f1_94[0]",
  part1GainLoss: "topmostSubform[0].Page1[0].f1_95[0]",
  part2Proceeds: "topmostSubform[0].Page2[0].f2_91[0]",
  part2Basis: "topmostSubform[0].Page2[0].f2_92[0]",
  part2Adjustments: "topmostSubform[0].Page2[0].f2_94[0]",
  part2GainLoss: "topmostSubform[0].Page2[0].f2_95[0]",
} as const;

export function form8949RowFields(
  part: 1 | 2,
  rowIndex: number,
): {
  description: string;
  dateAcquired: string;
  dateSold: string;
  proceeds: string;
  basis: string;
  code: string;
  adjustment: string;
  gainLoss: string;
} {
  const pagePrefix = part === 1 ? "Page1[0]" : "Page2[0]";
  const tableName = part === 1 ? "Table_Line1_Part1[0]" : "Table_Line1_Part2[0]";
  const fieldPrefix = part === 1 ? "f1" : "f2";
  const base = 3 + rowIndex * 8;
  const rowPrefix = `topmostSubform[0].${pagePrefix}.${tableName}.Row${rowIndex + 1}[0]`;

  return {
    description: `${rowPrefix}.${fieldPrefix}_${pad2(base)}[0]`,
    dateAcquired: `${rowPrefix}.${fieldPrefix}_${pad2(base + 1)}[0]`,
    dateSold: `${rowPrefix}.${fieldPrefix}_${pad2(base + 2)}[0]`,
    proceeds: `${rowPrefix}.${fieldPrefix}_${pad2(base + 3)}[0]`,
    basis: `${rowPrefix}.${fieldPrefix}_${pad2(base + 4)}[0]`,
    code: `${rowPrefix}.${fieldPrefix}_${pad2(base + 5)}[0]`,
    adjustment: `${rowPrefix}.${fieldPrefix}_${pad2(base + 6)}[0]`,
    gainLoss: `${rowPrefix}.${fieldPrefix}_${pad2(base + 7)}[0]`,
  };
}

function isQofDeferralRow(lot: AllocatedForm8949Lot["lot"]): boolean {
  return lot.adjustmentCode === "Z" && lot.proceedsCents === 0 && lot.costBasisCents === 0;
}

function mapForm8949SinglePart(
  part: 1 | 2,
  box: Form8949ShortBox | Form8949LongBox,
  entries: readonly AllocatedForm8949Lot[],
  totals: ColumnCents,
  taxYear: number,
  mode: RoundingMode,
): FormFieldValues {
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};

  if (part === 1) {
    if (box === "A" || box === "B" || box === "C" || box === "G" || box === "H" || box === "I") {
      checkboxes[FORM_8949_PART1_BOX_FIELDS[box]] = true;
    }
  } else if (box === "D" || box === "E" || box === "F" || box === "J" || box === "K" || box === "L") {
    checkboxes[FORM_8949_PART2_BOX_FIELDS[box]] = true;
  }

  entries.forEach(({ lot, amount }, idx) => {
    const f = form8949RowFields(part, idx);
    const qofDeferral = isQofDeferralRow(lot);
    text[f.description] = lot.description;
    const printedAcquired = form8949PrintedDate(lot.dateAcquired);
    if (qofDeferral) {
      if (printedAcquired !== undefined) text[f.dateAcquired] = printedAcquired;
    } else {
      text[f.dateAcquired] = printedAcquired ?? "VARIOUS";
      text[f.dateSold] = form8949PrintedDate(lot.dateSold) ?? String(taxYear);
      text[f.proceeds] = fmt(amount.proceedsCents);
      text[f.basis] = fmt(amount.basisCents);
    }
    const code = form8949AdjustmentCode(lot);
    if (code) text[f.code] = code;
    if (amount.adjustmentCents !== 0 || lot.adjustmentCents !== undefined) {
      text[f.adjustment] = formatAdjustment(amount.adjustmentCents, mode);
    }
    text[f.gainLoss] = fmt(amount.gainLossCents);
  });

  const totalFields =
    part === 1
      ? {
          proceeds: FORM_8949_TOTAL_FIELDS.part1Proceeds,
          basis: FORM_8949_TOTAL_FIELDS.part1Basis,
          adjustments: FORM_8949_TOTAL_FIELDS.part1Adjustments,
          gainLoss: FORM_8949_TOTAL_FIELDS.part1GainLoss,
        }
      : {
          proceeds: FORM_8949_TOTAL_FIELDS.part2Proceeds,
          basis: FORM_8949_TOTAL_FIELDS.part2Basis,
          adjustments: FORM_8949_TOTAL_FIELDS.part2Adjustments,
          gainLoss: FORM_8949_TOTAL_FIELDS.part2GainLoss,
        };
  text[totalFields.proceeds] = fmt(totals.proceedsCents);
  text[totalFields.basis] = fmt(totals.basisCents);
  if (totals.adjustmentCents !== 0) {
    text[totalFields.adjustments] = formatAdjustment(totals.adjustmentCents, mode);
  }
  text[totalFields.gainLoss] = fmt(totals.gainLossCents);

  return { text, checkboxes, warnings: [] };
}

function includedCapitalInput(input: TaxReturnInput): TaxReturnInput {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return includesSpouse ? input : { ...input, capitalLots: input.capitalLots.filter((lot) => lot.owner !== "spouse") };
}

export function countForm8949Sheets(rawInput: TaxReturnInputDraft, result?: TaxCalculationResult): number {
  const input: TaxReturnInput = parseExportInput(rawInput);
  const lots = result ? scheduleDForm8949Lots(input, result.federal) : form8949Lots(includedCapitalInput(input), input.roundingMode);
  const counts = new Map<Form8949ShortBox | Form8949LongBox, number>();
  for (const lot of lots) {
    const box = form8949Box(lot);
    counts.set(box, (counts.get(box) ?? 0) + 1);
  }
  let part1Pages = 0;
  for (const box of FORM_8949_SHORT_BOXES) {
    const count = counts.get(box) ?? 0;
    if (count > 0) part1Pages += Math.ceil(count / FORM_8949_ROWS_PER_PAGE);
  }
  let part2Pages = 0;
  for (const box of FORM_8949_LONG_BOXES) {
    const count = counts.get(box) ?? 0;
    if (count > 0) part2Pages += Math.ceil(count / FORM_8949_ROWS_PER_PAGE);
  }
  return Math.max(part1Pages, part2Pages);
}

export function mapForm8949Sheets(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
): { sheets: Form8949SheetPair[]; warnings: string[] } {
  const input: TaxReturnInput = parseExportInput(rawInput);
  const included = includedCapitalInput(input);
  const mode = result.federal.roundingMode;
  const warnings: string[] = included.capitalLots.flatMap((lot) => capitalDateWarnings(lot).map((warning) => warning.message));

  if (included.capitalLots.some((lot) => lot.adjustmentCents && !lot.adjustmentCode)) {
    warnings.push("Form 8949: one or more nonzero column (g) amounts need a column (f) code.");
  }

  const allocated = allocateForm8949Lots(scheduleDForm8949Lots(input, result.federal), mode);
  const renderPart = <Box extends Form8949ShortBox | Form8949LongBox>(
    part: 1 | 2,
    boxes: readonly Box[],
  ): Array<{ box: Box; fields: FormFieldValues }> =>
    boxes.flatMap((box) => {
      const entries = allocated.filter((entry) => entry.box === box);
      if (entries.length > FORM_8949_ROWS_PER_PAGE) {
        const pageCount = Math.ceil(entries.length / FORM_8949_ROWS_PER_PAGE);
        warnings.push(
          `Form 8949 Part ${part === 1 ? "I" : "II"} (Box ${box}) has ${entries.length} rows (> ${FORM_8949_ROWS_PER_PAGE} rows per page); generated ${pageCount} continuation pages.`,
        );
      }
      const pages: Array<{ box: Box; fields: FormFieldValues }> = [];
      for (let start = 0; start < entries.length; start += FORM_8949_ROWS_PER_PAGE) {
        const slice = entries.slice(start, start + FORM_8949_ROWS_PER_PAGE);
        pages.push({
          box,
          fields: mapForm8949SinglePart(part, box, slice, sumColumns(slice.map(({ amount }) => amount)), input.taxYear, mode),
        });
      }
      return pages;
    });
  const part1Pages = renderPart(1, FORM_8949_SHORT_BOXES);
  const part2Pages = renderPart(2, FORM_8949_LONG_BOXES);

  const sheetCount = Math.max(part1Pages.length, part2Pages.length);
  const sheets: Form8949SheetPair[] = [];
  for (let i = 0; i < sheetCount; i++) {
    sheets.push({ part1: part1Pages[i], part2: part2Pages[i] });
  }

  return { sheets, warnings };
}
