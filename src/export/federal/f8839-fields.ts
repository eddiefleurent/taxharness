import { individualBreaksParamsFor } from "../../tax/core/individual-breaks-params.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { allocateWholeDollarsCents } from "../field-format.js";
import { divergence, positive, type SupportingFieldWriter, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_8839_MAX_CHILDREN_PER_COPY = 3;

export const FORM_8839_FIELDS = {
  line2MaxPerChild: [15, 16, 17].map((n) => p1(`Child${n - 14}[0].f1_${n}[0]`)),
  line3PriorYearNo: p1("Line3_ReadOrder[0].Line3Checkboxes_ReadOrder[0].c1_13[0]"),
  line3PriorYearYes: p1("Line3_ReadOrder[0].Line3Checkboxes_ReadOrder[0].c1_13[1]"),
  line3PriorYearAmounts: [18, 19, 20].map((n) => p1(`f1_${n}[0]`)),
  line4AfterPriorYear: [21, 22, 23].map((n) => p1(`f1_${n}[0]`)),
  line5QualifiedExpenses: [24, 25, 26].map((n) => p1(`f1_${n}[0]`)),
  line6SmallerOfLine4OrLine5: [27, 28, 29].map((n) => p1(`f1_${n}[0]`)),
  line7Magi: p1("f1_30[0]"),
  line8No: p1("Line8_ReadOrder[0].c1_14[0]"),
  line8Yes: p1("Line8_ReadOrder[0].c1_14[1]"),
  line8ExcessMagi: p1("f1_31[0]"),
  line9RatioWhole: p1("f1_32[0]"),
  line9RatioDecimal: p1("f1_33[0]"),
  line10PhaseoutReduction: [34, 35, 36].map((n) => p1(`f1_${n}[0]`)),
  line11aAfterPhaseout: [37, 38, 39].map((n) => p1(`f1_${n}[0]`)),
  line11bRefundablePerChild: [40, 41, 42].map((n) => p1(`f1_${n}[0]`)),
  line11cRefundableTotal: p1("f1_43[0]"),
  line12TotalAfterPhaseout: p1("f1_44[0]"),
  line13RefundableCredit: p1("f1_45[0]"),
  line14NonrefundableCurrentYear: p1("f1_46[0]"),
  line15CarryforwardIn: p1("f1_47[0]"),
  line16TotalNonrefundableAvailable: p1("f1_48[0]"),
  line17TaxLimit: p1("f1_49[0]"),
  line18NonrefundableCredit: p1("f1_50[0]"),
} as const;

export interface Form8839FieldMap {
  readonly line2MaxPerChild: readonly string[];
  readonly line3PriorYearNo: string;
  readonly line3PriorYearYes: string;
  readonly line3PriorYearAmounts: readonly string[];
  readonly line4AfterPriorYear: readonly string[];
  readonly line5QualifiedExpenses: readonly string[];
  readonly line6SmallerOfLine4OrLine5: readonly string[];
  readonly line7Magi: string;
  readonly line8No: string;
  readonly line8Yes: string;
  readonly line8ExcessMagi: string;
  readonly line9RatioWhole: string;
  readonly line9RatioDecimal: string;
  readonly line10PhaseoutReduction: readonly string[];
  readonly line11aAfterPhaseout: readonly string[];
  readonly line11bRefundablePerChild: readonly string[];
  readonly line11cRefundableTotal: string;
  readonly line12TotalAfterPhaseout: string;
  readonly line13RefundableCredit: string;
  readonly line14NonrefundableCurrentYear: string;
  readonly line15CarryforwardIn: string;
  readonly line16TotalNonrefundableAvailable: string;
  readonly line17TaxLimit: string;
  readonly line18NonrefundableCredit: string;
  readonly line18bCarryforwardOut?: string;
}

export function form8839Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.individualBreaks?.adoptionCredit;
  return (form?.nonrefundableCreditCents ?? 0) > 0 || (form?.refundableCreditCents ?? 0) > 0 || (form?.carryforwardOutCents ?? 0) > 0;
}

function ratioParts(numeratorCents: number, denominatorCents: number): { whole: string; decimal: string } {
  if (denominatorCents <= 0 || numeratorCents >= denominatorCents) return { whole: "1", decimal: "000" };
  if (numeratorCents <= 0) return { whole: "0", decimal: "000" };
  const scaled = (BigInt(numeratorCents) * 1000n * 2n + BigInt(denominatorCents)) / (BigInt(denominatorCents) * 2n);
  if (scaled >= 1000n) return { whole: "1", decimal: "000" };
  return { whole: "0", decimal: scaled.toString().padStart(3, "0") };
}

function writeChildCell(writer: SupportingFieldWriter, field: string | undefined, nonZeroOnly: boolean, value: number): void {
  if (!field) return;
  if (nonZeroOnly) writer.nonZero(field, value);
  else writer.amount(field, value);
}

export function mapForm8839WithFields(input: TaxReturnInput, result: TaxCalculationResult, fields: Form8839FieldMap): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.individualBreaks?.adoptionCredit;
  if (!form || !form8839Triggered(input, result)) return out.done();

  const F = fields;
  const children = form.children;
  const inputChildren = input.adoptionCredit?.children ?? [];
  const adoptionParams = individualBreaksParamsFor(result.federal.taxYear).adoption;
  const excessMagiCents = positive(sumSafeCents([form.magiCents, -adoptionParams.phaseoutStartCents]));
  const phaseoutRangeCents = sumSafeCents([adoptionParams.phaseoutEndCents, -adoptionParams.phaseoutStartCents]);
  const currentNonrefundableCents = sumSafeCents(children.map((child) => child.nonrefundableCreditCents));
  const totalAfterPhaseoutCents = sumSafeCents(children.map((child) => child.creditAfterPhaseoutCents));
  const afterPhaseoutRaw = children.map((child) => child.creditAfterPhaseoutCents);
  const refundableRaw = children.map((child) => child.refundableCreditCents);
  const afterPhaseoutAlloc =
    federal.roundingMode === "wholeDollar" && afterPhaseoutRaw.length > 0
      ? allocateWholeDollarsCents(afterPhaseoutRaw, totalAfterPhaseoutCents)
      : afterPhaseoutRaw;
  const refundableAlloc =
    federal.roundingMode === "wholeDollar" && refundableRaw.length > 0
      ? allocateWholeDollarsCents(refundableRaw, form.refundableCreditCents)
      : refundableRaw;

  const fillCopy = (writer: SupportingFieldWriter, startIndex: number, endIndex: number) => {
    const copyChildren = children.slice(startIndex, endIndex);
    const hasPriorYearExpenses = copyChildren.some(
      (_child, offset) => (inputChildren[startIndex + offset]?.priorYearExpensesCents ?? 0) > 0,
    );
    if (copyChildren.length > 0) {
      if (hasPriorYearExpenses) writer.check(F.line3PriorYearYes, true);
      else writer.check(F.line3PriorYearNo, true);
    }

    copyChildren.forEach((child, index) => {
      const globalIndex = startIndex + index;
      const inputChild = inputChildren[globalIndex];
      const priorYearCents = inputChild?.priorYearExpensesCents ?? 0;
      const line4Cents = positive(sumSafeCents([child.maxCreditCents, -priorYearCents]));
      writeChildCell(writer, F.line2MaxPerChild[index], false, child.maxCreditCents);
      writeChildCell(writer, F.line3PriorYearAmounts[index], true, priorYearCents);
      writeChildCell(writer, F.line4AfterPriorYear[index], false, line4Cents);
      writeChildCell(writer, F.line5QualifiedExpenses[index], true, inputChild?.qualifiedExpensesCents ?? 0);
      writeChildCell(writer, F.line6SmallerOfLine4OrLine5[index], false, child.tentativeCreditCents);
      writeChildCell(writer, F.line10PhaseoutReduction[index], true, child.phaseoutReductionCents);
      writeChildCell(writer, F.line11aAfterPhaseout[index], false, afterPhaseoutAlloc[globalIndex] ?? child.creditAfterPhaseoutCents);
      writeChildCell(writer, F.line11bRefundablePerChild[index], true, refundableAlloc[globalIndex] ?? child.refundableCreditCents);
    });

    writer.amount(F.line7Magi, form.magiCents);
    if (excessMagiCents > 0) {
      writer.check(F.line8Yes, true);
      writer.amount(F.line8ExcessMagi, excessMagiCents);
      const ratio = ratioParts(excessMagiCents, phaseoutRangeCents);
      writer.note(F.line9RatioWhole, ratio.whole);
      writer.note(F.line9RatioDecimal, ratio.decimal);
    } else {
      writer.check(F.line8No, true);
    }
  };

  const copyCount = Math.max(1, Math.ceil(children.length / FORM_8839_MAX_CHILDREN_PER_COPY));
  for (let copyIndex = 0; copyIndex < copyCount; copyIndex++) {
    const startIndex = copyIndex * FORM_8839_MAX_CHILDREN_PER_COPY;
    const endIndex = startIndex + FORM_8839_MAX_CHILDREN_PER_COPY;
    if (copyIndex === 0) {
      fillCopy(out, startIndex, endIndex);
    } else {
      const copyOut = supportingFieldWriter(federal.roundingMode);
      fillCopy(copyOut, startIndex, endIndex);
      out.addCopy({ suffix: `p${copyIndex + 1}`, label: `Form 8839 (Copy ${copyIndex + 1})`, values: copyOut.done() });
    }
  }

  out.amount(F.line11cRefundableTotal, form.refundableCreditCents);
  out.amount(F.line12TotalAfterPhaseout, totalAfterPhaseoutCents);
  out.amount(F.line13RefundableCredit, form.refundableCreditCents);
  out.amount(F.line14NonrefundableCurrentYear, currentNonrefundableCents);
  out.nonZero(F.line15CarryforwardIn, form.eligibleCarryforwardCents);
  out.amount(F.line16TotalNonrefundableAvailable, form.nonrefundableAvailableCents);
  out.amount(F.line17TaxLimit, form.taxLimitCents);
  out.amount(F.line18NonrefundableCredit, form.nonrefundableCreditCents);
  if (F.line18bCarryforwardOut) {
    out.nonZero(F.line18bCarryforwardOut, form.carryforwardOutCents);
  }

  if (
    children.some((child) => child.refundableCreditCents > adoptionParams.refundableCapCents) ||
    form.refundableCreditCents !== sumSafeCents(refundableRaw) ||
    currentNonrefundableCents !== sumSafeCents([totalAfterPhaseoutCents, -form.refundableCreditCents]) ||
    sumSafeCents([currentNonrefundableCents, form.eligibleCarryforwardCents]) !== form.nonrefundableAvailableCents ||
    form.nonrefundableCreditCents !== Math.min(form.nonrefundableAvailableCents, form.taxLimitCents)
  ) {
    out.diverge(
      divergence(
        "FORM_8839_MISMATCH",
        "Form 8839",
        "line 13, line 14, or line 18 does not reconcile with the Form 8839 adoption credit limits and Schedule 3, line 6c.",
      ),
    );
  }
  return out.done();
}

export function mapForm8839Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm8839WithFields(input, result, FORM_8839_FIELDS);
}
