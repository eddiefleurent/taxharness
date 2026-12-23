import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { allocateWholeDollarsCents, formatIrsDollarString, lineRound } from "../field-format.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_6781_LINE1_ROWS = [
  {
    description: p1("Table_Line1[0].Row1[0].f1_03[0]"),
    loss: p1("Table_Line1[0].Row1[0].f1_04[0]"),
    gain: p1("Table_Line1[0].Row1[0].f1_05[0]"),
  },
  {
    description: p1("Table_Line1[0].Row2[0].f1_06[0]"),
    loss: p1("Table_Line1[0].Row2[0].f1_07[0]"),
    gain: p1("Table_Line1[0].Row2[0].f1_08[0]"),
  },
  {
    description: p1("Table_Line1[0].Row3[0].f1_09[0]"),
    loss: p1("Table_Line1[0].Row3[0].f1_10[0]"),
    gain: p1("Table_Line1[0].Row3[0].f1_11[0]"),
  },
] as const;

const FORM_6781_LINE1_ROWS_2026 = [
  {
    description: p1("Table_Line1[0].Row1[0].f1_3[0]"),
    loss: p1("Table_Line1[0].Row1[0].f1_4[0]"),
    gain: p1("Table_Line1[0].Row1[0].f1_5[0]"),
  },
  {
    description: p1("Table_Line1[0].Row2[0].f1_6[0]"),
    loss: p1("Table_Line1[0].Row2[0].f1_7[0]"),
    gain: p1("Table_Line1[0].Row2[0].f1_8[0]"),
  },
  {
    description: p1("Table_Line1[0].Row3[0].f1_9[0]"),
    loss: p1("Table_Line1[0].Row3[0].f1_10[0]"),
    gain: p1("Table_Line1[0].Row3[0].f1_11[0]"),
  },
] as const;

export const FORM_6781_FIELDS = {
  boxAMixedStraddle: p1("Checkbox_ReadOrder[0].c1_1[0]"),
  boxBStraddleByStraddle: p1("Checkbox_ReadOrder[0].c1_2[0]"),
  boxCMixedStraddleAccount: p1("c1_3[0]"),
  boxDNetLossCarryback: p1("c1_4[0]"),
  line2TotalLoss: p1("f1_12[0]"),
  line2TotalGain: p1("f1_13[0]"),
  line3NetGainLoss: p1("f1_14[0]"),
  line4Form1099BAdjustments: p1("f1_15[0]"),
  line5Combined: p1("f1_16[0]"),
  line6LossCarryback: p1("f1_17[0]"),
  line7NetGainLoss: p1("f1_18[0]"),
  line8ShortTerm: p1("f1_19[0]"),
  line9LongTerm: p1("f1_20[0]"),
} as const;

export function form6781Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.form6781 !== undefined;
}

export function mapForm6781Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form6781;
  if (!form) return out.done();

  const F = FORM_6781_FIELDS;
  if (input.form6781?.mixedStraddleElection) out.check(F.boxAMixedStraddle);
  if (input.form6781?.straddleByStraddleElection) out.check(F.boxBStraddleByStraddle);
  if (input.form6781?.mixedStraddleAccountElection) out.check(F.boxCMixedStraddleAccount);

  const line1Rows = federal.taxYear >= 2026 ? FORM_6781_LINE1_ROWS_2026 : FORM_6781_LINE1_ROWS;
  const maxRows = line1Rows.length;
  const overflow = form.contracts.length > maxRows;
  const directCount = overflow ? maxRows - 1 : form.contracts.length;
  for (let i = 0; i < directCount; i++) {
    const row = line1Rows[i];
    const item = form.contracts[i];
    if (!row || !item) continue;
    out.note(row.description, item.description);
    out.nonZero(row.loss, item.lossCents);
    out.nonZero(row.gain, item.gainCents);
  }
  if (overflow) {
    const lastRow = line1Rows[maxRows - 1];
    if (lastRow) {
      const rest = form.contracts.slice(directCount);
      const overflowLossRaw = rest.map((r) => r.lossCents);
      const overflowGainRaw = rest.map((r) => r.gainCents);
      const overflowLossCents = sumSafeCents(overflowLossRaw);
      const overflowGainCents = sumSafeCents(overflowGainRaw);
      const lossAlloc =
        federal.roundingMode === "wholeDollar"
          ? allocateWholeDollarsCents(overflowLossRaw, lineRound(overflowLossCents, federal.roundingMode))
          : overflowLossRaw;
      const gainAlloc =
        federal.roundingMode === "wholeDollar"
          ? allocateWholeDollarsCents(overflowGainRaw, lineRound(overflowGainCents, federal.roundingMode))
          : overflowGainRaw;
      const fmt = (cents: number) => (cents !== 0 ? formatIrsDollarString(cents, federal.roundingMode) : "");
      out.note(lastRow.description, "Additional section 1256 contracts (see attached statement)");
      out.nonZero(lastRow.loss, overflowLossCents);
      out.nonZero(lastRow.gain, overflowGainCents);
      out.addContinuation({
        formTitle: "Form 6781",
        taxYear: federal.taxYear,
        partLabel: "Part I - Section 1256 Contracts Marked to Market (Line 1)",
        subtitle: "Overflow section 1256 contracts summarized on Part I, line 1, row 3",
        roundingMode: federal.roundingMode,
        columns: [
          { header: "(a) Identification of account", width: 284 },
          { header: "(b) Loss", width: 120, align: "right" },
          { header: "(c) Gain", width: 120, align: "right" },
        ],
        rows: rest.map((item, idx) => [item.description, fmt(lossAlloc[idx] ?? item.lossCents), fmt(gainAlloc[idx] ?? item.gainCents)]),
        totalsRow: ["Total (carried to Form 6781, Part I, line 1, row 3)", fmt(overflowLossCents), fmt(overflowGainCents)],
        totalChecks: [
          { parentField: lastRow.loss, columnIndex: 1 },
          { parentField: lastRow.gain, columnIndex: 2 },
        ],
      });
    }
  }

  out.nonZero(F.line2TotalLoss, form.line2TotalLossCents);
  out.nonZero(F.line2TotalGain, form.line2TotalGainCents);
  out.amount(F.line3NetGainLoss, form.line3NetGainLossCents);
  out.nonZero(F.line4Form1099BAdjustments, form.line4Form1099BAdjustmentsCents);
  out.amount(F.line5Combined, form.line5CombinedGainLossCents);
  out.amount(F.line7NetGainLoss, form.line7NetGainLossCents);
  out.amount(F.line8ShortTerm, form.line8ShortTermGainLossCents);
  out.amount(F.line9LongTerm, form.line9LongTermGainLossCents);

  return out.done();
}
