import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { makeLineMath } from "../../tax/index.js";
import { writeForm8582Allocations } from "./f8582-allocation.js";
import { summarizeForm8582 } from "./f8582-summary.js";
import { writeForm8582TableRows } from "./f8582-table.js";
import { divergence, minus, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_8582_FIELDS = {
  line1aActiveIncome: p1("f1_03[0]"),
  line1bActiveLoss: p1("f1_04[0]"),
  line1cActivePriorLoss: p1("f1_05[0]"),
  line1dActiveNet: p1("f1_06[0]"),
  line2aOtherIncome: p1("f1_07[0]"),
  line2bOtherLoss: p1("f1_08[0]"),
  line2cOtherPriorLoss: p1("f1_09[0]"),
  line2dOtherNet: p1("f1_10[0]"),
  line3CombinedNet: p1("f1_11[0]"),
  line4SmallerLoss: p1("f1_12[0]"),
  line5MagiLimit: p1("f1_13[0]"),
  line6Magi: p1("f1_14[0]"),
  line7MagiExcess: p1("f1_15[0]"),
  line8HalfMagiExcess: p1("f1_16[0]"),
  line9SpecialAllowance: p1("f1_17[0]"),
  line10TotalIncome: p1("f1_18[0]"),
  line11TotalLossesAllowed: p1("f1_19[0]"),
  partFourTotalIncome: p1("Table_Part4[0].Row6[0].f1_50[0]"),
  partFourTotalLoss: p1("Table_Part4[0].Row6[0].f1_51[0]"),
  partFourTotalPriorLoss: p1("Table_Part4[0].Row6[0].f1_52[0]"),
  partFourTotalGain: p1("Table_Part4[0].Row6[0].f1_53[0]"),
  partFourTotalOverallLoss: p1("Table_Part4[0].Row6[0].f1_54[0]"),
  partFiveTotalIncome: p2("Table_Part5[0].Total[0].f2_31[0]"),
  partFiveTotalLoss: p2("Table_Part5[0].Total[0].f2_32[0]"),
  partFiveTotalPriorLoss: p2("Table_Part5[0].Total[0].f2_33[0]"),
  partFiveTotalGain: p2("Table_Part5[0].Total[0].f2_34[0]"),
  partFiveTotalOverallLoss: p2("Table_Part5[0].Total[0].f2_35[0]"),
} as const;

const FORM_8582_FIELDS_2026 = {
  ...FORM_8582_FIELDS,
  line1aActiveIncome: p1("f1_3[0]"),
  line1bActiveLoss: p1("f1_4[0]"),
  line1cActivePriorLoss: p1("f1_5[0]"),
  line1dActiveNet: p1("f1_6[0]"),
  line2aOtherIncome: p1("f1_7[0]"),
  line2bOtherLoss: p1("f1_8[0]"),
  line2cOtherPriorLoss: p1("f1_9[0]"),
  partFourTotalIncome: p1("Table_PartIV[0].Row6[0].f1_50[0]"),
  partFourTotalLoss: p1("Table_PartIV[0].Row6[0].f1_51[0]"),
  partFourTotalPriorLoss: p1("Table_PartIV[0].Row6[0].f1_52[0]"),
  partFourTotalGain: p1("Table_PartIV[0].Row6[0].f1_53[0]"),
  partFourTotalOverallLoss: p1("Table_PartIV[0].Row6[0].f1_54[0]"),
  partFiveTotalIncome: p2("Table_PartV[0].Total[0].f2_31[0]"),
  partFiveTotalLoss: p2("Table_PartV[0].Total[0].f2_32[0]"),
  partFiveTotalPriorLoss: p2("Table_PartV[0].Total[0].f2_33[0]"),
  partFiveTotalGain: p2("Table_PartV[0].Total[0].f2_34[0]"),
  partFiveTotalOverallLoss: p2("Table_PartV[0].Total[0].f2_35[0]"),
} as const;

export const form8582FieldsForYear = (taxYear: number) => (taxYear >= 2026 ? FORM_8582_FIELDS_2026 : FORM_8582_FIELDS);
export const FORM_8582_MAX_TABLE_ROWS = 5;

export function form8582PartFourRow(index: number, taxYear = 2025) {
  const row = index + 1;
  const base = 20 + index * 6;
  const table = taxYear >= 2026 ? "Table_PartIV[0]" : "Table_Part4[0]";
  const cell = (offset: number) => p1(`${table}.Row${row}[0].f1_${base + offset}[0]`);
  return { name: cell(0), netIncome: cell(1), netLoss: cell(2), priorLoss: cell(3), gain: cell(4), loss: cell(5) };
}

export function form8582PartFiveRow(index: number, taxYear = 2025) {
  const row = index + 1;
  const base = 1 + index * 6;
  const table = taxYear >= 2026 ? "Table_PartV[0]" : "Table_Part5[0]";
  const fmt = (n: number) => (taxYear >= 2026 ? String(n) : String(n).padStart(2, "0"));
  const cell = (offset: number) => p2(`${table}.Row${row}[0].f2_${fmt(base + offset)}[0]`);
  return { name: cell(0), netIncome: cell(1), netLoss: cell(2), priorLoss: cell(3), gain: cell(4), loss: cell(5) };
}

export function form8582Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  if (federal.passiveLossDisallowedCents > 0) return true;
  const s = summarizeForm8582(input, result);
  const totalFormLosses = sumSafeCents([s.line1b, s.line1c, s.line2b, s.line2c]);
  if (totalFormLosses === 0) return false;
  const phaseoutStartCents = minus(s.zeroAtMagiCents, s.maximumCents * 2);
  return s.line1c > 0 || s.line2b > 0 || s.line2c > 0 || (s.line3 < 0 && s.magiCents > phaseoutStartCents);
}

export function mapForm8582Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const math = makeLineMath(federal.roundingMode);
  const F = federal.taxYear >= 2026 ? FORM_8582_FIELDS_2026 : FORM_8582_FIELDS;
  const s = summarizeForm8582(input, result);
  const totalFormLosses = sumSafeCents([s.line1b, s.line1c, s.line2b, s.line2c]);
  if (totalFormLosses === 0 && federal.passiveLossDisallowedCents === 0) return out.done();

  writeForm8582TableRows({
    out,
    rows: s.activeRows,
    maxRows: FORM_8582_MAX_TABLE_ROWS,
    rowFields: (index) => form8582PartFourRow(index, federal.taxYear),
    totals: {
      income: F.partFourTotalIncome,
      loss: F.partFourTotalLoss,
      priorLoss: F.partFourTotalPriorLoss,
      gain: F.partFourTotalGain,
      overallLoss: F.partFourTotalOverallLoss,
    },
    taxYear: federal.taxYear,
    roundingMode: federal.roundingMode,
    partLabel: "Part IV - Activities With Active Participation in Rental Real Estate",
    row5Label: "Form 8582, Part IV, Row 5",
  });
  writeForm8582TableRows({
    out,
    rows: s.otherRows,
    maxRows: FORM_8582_MAX_TABLE_ROWS,
    rowFields: (index) => form8582PartFiveRow(index, federal.taxYear),
    totals: {
      income: F.partFiveTotalIncome,
      loss: F.partFiveTotalLoss,
      priorLoss: F.partFiveTotalPriorLoss,
      gain: F.partFiveTotalGain,
      overallLoss: F.partFiveTotalOverallLoss,
    },
    taxYear: federal.taxYear,
    roundingMode: federal.roundingMode,
    partLabel: "Part V - Other Passive Activities",
    row5Label: "Form 8582, Part V, Row 5",
  });

  if (s.activeRows.length > 0) {
    out.nonZero(F.line1aActiveIncome, s.line1a);
    out.nonZero(F.line1bActiveLoss, s.line1b);
    out.nonZero(F.line1cActivePriorLoss, s.line1c);
    out.amount(F.line1dActiveNet, s.line1d);
  }
  if (s.otherRows.length > 0) {
    out.nonZero(F.line2aOtherIncome, s.line2a);
    out.nonZero(F.line2bOtherLoss, s.line2b);
    out.nonZero(F.line2cOtherPriorLoss, s.line2c);
    out.amount(F.line2dOtherNet, s.line2d);
  }
  out.amount(F.line3CombinedNet, s.line3);

  let line9 = 0;
  let line11 = totalFormLosses;
  if (s.line3 < 0) {
    if (s.line1d < 0 && s.allowsPartTwo) {
      const line4 = Math.min(-s.line1d, -s.line3);
      const line5 = s.zeroAtMagiCents;
      const line6 = s.magiCents;
      out.amount(F.line4SmallerLoss, line4);
      out.amount(F.line5MagiLimit, line5);
      out.amount(F.line6Magi, line6);
      if (line6 >= line5) {
        line9 = 0;
      } else {
        const line7 = minus(line5, line6);
        const line8 = Math.min(s.maximumCents, math.applyRationalRate(line7, 1n, 2n));
        line9 = Math.min(line4, line8);
        out.amount(F.line7MagiExcess, line7);
        out.amount(F.line8HalfMagiExcess, line8);
      }
      out.amount(F.line9SpecialAllowance, line9);
    }
    const line10 = sumSafeCents([s.line1a, s.line2a]);
    line11 = sumSafeCents([line9, line10]);
    out.amount(F.line10TotalIncome, line10);
    out.amount(F.line11TotalLossesAllowed, line11);
  }

  const expectedDisallowed = s.line3 < 0 ? minus(totalFormLosses, line11) : 0;
  writeForm8582Allocations({
    out,
    activeRows: s.activeRows,
    otherRows: s.otherRows,
    specialAllowanceCents: line9,
    unallowedCents: expectedDisallowed,
    roundRational: math.roundRational,
    taxYear: federal.taxYear,
    roundingMode: federal.roundingMode,
  });
  const expectedAllowed = sumSafeCents([line11, s.releasedOutsideFormCents]);
  const allowanceMatches = !federal.form8582 || federal.form8582.specialAllowanceCents === line9;
  if (
    expectedDisallowed !== federal.passiveLossDisallowedCents ||
    expectedAllowed !== federal.passiveLossAllowedCents ||
    !allowanceMatches
  ) {
    out.diverge(
      divergence(
        "FORM_8582_RECONCILIATION_MISMATCH",
        "Form 8582",
        "its passive activity loss allowance does not reconcile with Schedule E.",
      ),
    );
  }

  return out.done();
}
