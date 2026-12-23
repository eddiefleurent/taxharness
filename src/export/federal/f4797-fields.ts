import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { allocateWholeDollarsCents, formatIrsDollarString, lineRound } from "../field-format.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

const line10Row = (rowIndex: number, startField: number) => ({
  description: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField}[0]`),
  dateAcquired: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField + 1}[0]`),
  dateSold: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField + 2}[0]`),
  proceeds: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField + 3}[0]`),
  depreciation: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField + 4}[0]`),
  basis: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField + 5}[0]`),
  gainLoss: p1(`TableLine10[0].Row${rowIndex}[0].f1_${startField + 6}[0]`),
});

export const FORM_4797_PART2_LINE10_ROWS = [line10Row(1, 41), line10Row(2, 48), line10Row(3, 55), line10Row(4, 62)] as const;

export const FORM_4797_FIELDS = {
  line11: p1("f1_69[0]"),
  line12: p1("f1_70[0]"),
  line13: p1("f1_71[0]"),
  line14: p1("f1_72[0]"),
  line15: p1("f1_73[0]"),
  line16: p1("f1_74[0]"),
  line17: p1("f1_75[0]"),
  line18a: p1("f1_76[0]"),
  line18b: p1("f1_77[0]"),
} as const;

interface Form4797Part2RowData {
  description: string;
  dateAcquired: string;
  dateSold: string;
  proceedsCents: number;
  basisCents: number;
  gainLossCents: number;
}

function form4684Line14Cents(result: TaxCalculationResult): number {
  const f4684 = result.federal.form4684;
  if (!f4684) return 0;
  return sumSafeCents([f4684.sectionBLine31NetShortTermCents, f4684.sectionBLine38aNetLongTermBusinessCents]);
}

export function form4797Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (
    result.federal.traderMtm !== undefined ||
    (result.federal.section1244?.ordinaryLossAllowedCents ?? 0) > 0 ||
    form4684Line14Cents(result) !== 0
  );
}

export function mapForm4797Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  if (!form4797Triggered(input, result)) return out.done();

  const rows: Form4797Part2RowData[] = (federal.traderMtm?.entries ?? []).map((entry) => ({
    description: entry.description,
    dateAcquired: entry.dateAcquired ?? "VARIOUS",
    dateSold: entry.dateSold ?? `${federal.taxYear}-12-31`,
    proceedsCents: entry.proceedsCents,
    basisCents: entry.costBasisCents,
    gainLossCents: entry.ordinaryGainLossCents,
  }));

  if (federal.section1244 && federal.section1244.ordinaryLossAllowedCents > 0) {
    rows.push({
      description: "Section 1244 small business stock ordinary loss",
      dateAcquired: "VARIOUS",
      dateSold: `${federal.taxYear}-12-31`,
      proceedsCents: 0,
      basisCents: federal.section1244.ordinaryLossAllowedCents,
      gainLossCents: -federal.section1244.ordinaryLossAllowedCents,
    });
  }

  const line14Cents = form4684Line14Cents(result);
  const line15Cents = federal.form6252?.ordinaryRecaptureCents ?? 0;
  const line16Cents = federal.form8824?.ordinaryRecaptureCents ?? 0;
  const totalOrdinaryCents = federal.form4797OrdinaryLossCents;
  if (rows.length === 0 && line14Cents === 0 && line15Cents === 0 && line16Cents === 0 && totalOrdinaryCents === 0) return out.done();

  const maxRows = FORM_4797_PART2_LINE10_ROWS.length;
  const overflow = rows.length > maxRows;
  const directCount = overflow ? maxRows - 1 : rows.length;
  for (let i = 0; i < directCount; i++) {
    const target = FORM_4797_PART2_LINE10_ROWS[i];
    const item = rows[i];
    if (!target || !item) continue;
    out.note(target.description, item.description);
    out.note(target.dateAcquired, item.dateAcquired);
    out.note(target.dateSold, item.dateSold);
    out.nonZero(target.proceeds, item.proceedsCents);
    out.nonZero(target.basis, item.basisCents);
    out.amount(target.gainLoss, item.gainLossCents);
  }

  if (overflow) {
    const lastRow = FORM_4797_PART2_LINE10_ROWS[maxRows - 1];
    if (lastRow) {
      const rest = rows.slice(directCount);
      const rawProceeds = rest.map((r) => r.proceedsCents);
      const rawBasis = rest.map((r) => r.basisCents);
      const rawGain = rest.map((r) => r.gainLossCents);
      const totalProceeds = sumSafeCents(rawProceeds);
      const totalBasis = sumSafeCents(rawBasis);
      const totalGain = sumSafeCents(rawGain);
      const proceedsAlloc =
        federal.roundingMode === "wholeDollar"
          ? allocateWholeDollarsCents(rawProceeds, lineRound(totalProceeds, federal.roundingMode))
          : rawProceeds;
      const basisAlloc =
        federal.roundingMode === "wholeDollar"
          ? allocateWholeDollarsCents(rawBasis, lineRound(totalBasis, federal.roundingMode))
          : rawBasis;
      const gainAlloc =
        federal.roundingMode === "wholeDollar" ? allocateWholeDollarsCents(rawGain, lineRound(totalGain, federal.roundingMode)) : rawGain;
      const fmt = (cents: number) => formatIrsDollarString(cents, federal.roundingMode);
      out.note(lastRow.description, "Additional Part II ordinary gain/loss entries (see attached statement)");
      out.note(lastRow.dateAcquired, "VARIOUS");
      out.note(lastRow.dateSold, `${federal.taxYear}-12-31`);
      out.nonZero(lastRow.proceeds, totalProceeds);
      out.nonZero(lastRow.basis, totalBasis);
      out.amount(lastRow.gainLoss, totalGain);
      out.addContinuation({
        formTitle: "Form 4797",
        taxYear: federal.taxYear,
        partLabel: "Part II - Ordinary Gains and Losses (Line 10)",
        subtitle: "Overflow Part II, line 10 entries summarized on Part II, line 10, row 4",
        roundingMode: federal.roundingMode,
        columns: [
          { header: "(a) Description of property", width: 174 },
          { header: "(b) Acquired", width: 65 },
          { header: "(c) Sold", width: 65 },
          { header: "(d) Gross sales", width: 73, align: "right" },
          { header: "(f) Cost/basis", width: 73, align: "right" },
          { header: "(g) Gain or loss", width: 74, align: "right" },
        ],
        rows: rest.map((item, idx) => [
          item.description,
          item.dateAcquired,
          item.dateSold,
          fmt(proceedsAlloc[idx] ?? item.proceedsCents),
          fmt(basisAlloc[idx] ?? item.basisCents),
          fmt(gainAlloc[idx] ?? item.gainLossCents),
        ]),
        totalsRow: ["Total (carried to Form 4797, Part II, line 10, row 4)", "", "", fmt(totalProceeds), fmt(totalBasis), fmt(totalGain)],
        totalChecks: [{ parentField: lastRow.gainLoss, columnIndex: 5 }],
      });
    }
  }

  out.nonZero(FORM_4797_FIELDS.line14, line14Cents);
  out.nonZero(FORM_4797_FIELDS.line15, line15Cents);
  out.nonZero(FORM_4797_FIELDS.line16, line16Cents);
  out.amount(FORM_4797_FIELDS.line17, totalOrdinaryCents);
  out.amount(FORM_4797_FIELDS.line18b, totalOrdinaryCents);

  const line10TotalCents = sumSafeCents(rows.map((row) => row.gainLossCents));
  const part2TotalCents = sumSafeCents([line10TotalCents, line14Cents, line15Cents, line16Cents]);
  if (part2TotalCents !== totalOrdinaryCents) {
    out.diverge(
      divergence(
        "FORM_4797_PART_II_MISMATCH",
        "Form 4797",
        "Part II lines 10, 14, 15, and 16 do not add up to line 17 (Schedule 1, line 4).",
      ),
    );
  }

  return out.done();
}
