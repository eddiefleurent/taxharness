import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  evaluateForm2210SafeHarbor,
  type Form2210Inputs,
  type Form2210Result,
  form2210EstimatedPaymentsCents,
  individualBreakAmounts,
  makeLineMath,
  scheduleThreeCreditsCents,
  scheduleTwoPartTwoTaxCents,
} from "../../tax/index.js";
import {
  divergence,
  minus,
  positive,
  returnParams,
  type SupportingFieldWriter,
  type SupportingFormFields,
  supportingFieldWriter,
} from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const secA = (line: number, col: number) => `topmostSubform[0].Page2[0].SectionATable[0].Line${line}[0].f2_${(line - 10) * 4 + col + 1}[0]`;
const schedAi = (line: number, col: number) => `topmostSubform[0].Page3[0].Part1Table[0].Line${line}[0].f3_${(line - 1) * 4 + col + 1}[0]`;
const cols = (line: number, builder: (line: number, col: number) => string) =>
  [builder(line, 0), builder(line, 1), builder(line, 2), builder(line, 3)] as const;

export const FORM_2210_FIELDS = {
  line1TaxAfterCredits: p1(3),
  line2OtherTaxes: p1(4),
  line3OtherPayments: p1(5),
  line4CurrentYearTax: p1(6),
  line5NinetyPercent: p1(7),
  line6Withholding: p1(8),
  line7TaxAfterWithholding: p1(9),
  line8PriorYearThreshold: p1(10),
  line9RequiredAnnualPayment: p1(11),
  nextNo: "topmostSubform[0].Page1[0].c1_1[0]",
  nextYes: "topmostSubform[0].Page1[0].c1_1[1]",
  boxA: "topmostSubform[0].Page1[0].c1_2[0]",
  boxB: "topmostSubform[0].Page1[0].c1_3[0]",
  boxC: "topmostSubform[0].Page1[0].c1_4[0]",
  boxD: "topmostSubform[0].Page1[0].c1_5[0]",
  boxE: "topmostSubform[0].Page1[0].c1_6[0]",
  partThree: {
    line10Required: cols(10, secA),
    line11Paid: cols(11, secA),
    line12PrevOverpayment: cols(12, secA),
    line13Available: cols(13, secA),
    line14PrevShortfall: cols(14, secA),
    line15NetAvailable: cols(15, secA),
    line16CarryoverShortfall: cols(16, secA),
    line17Underpayment: cols(17, secA),
    line18Overpayment: cols(18, secA),
  },
  line19Penalty: "topmostSubform[0].Page2[0].f2_37[0]",
  scheduleAi: {
    line19AnnualizedTax: cols(19, schedAi),
    line21RequiredCumulative: cols(21, schedAi),
    line22PrevRequired: cols(22, schedAi),
    line23NetAnnualized: cols(23, schedAi),
    line24RegularQuarter: cols(24, schedAi),
    line25PrevUnused: cols(25, schedAi),
    line26RegularAvailable: cols(26, schedAi),
    line27Installment: cols(27, schedAi),
  },
} as const;

function reducesPenalty(candidate: Form2210Result | undefined, baseline: Form2210Result | undefined): boolean {
  if (!candidate || !baseline) return false;
  if (candidate.estimatedPenaltyCents !== undefined && baseline.estimatedPenaltyCents !== undefined) {
    return candidate.estimatedPenaltyCents < baseline.estimatedPenaltyCents;
  }
  if (!candidate.installments || !baseline.installments) return false;
  const underpayment = (res: Form2210Result) => sumSafeCents((res.installments ?? []).map((inst) => inst.underpaymentCents));
  return underpayment(candidate) < underpayment(baseline);
}

function otherRefundableCredits(federal: TaxCalculationResult["federal"]): number {
  return sumSafeCents([
    federal.earnedIncomeCreditCents,
    federal.educationRefundableCreditCents,
    individualBreakAmounts(federal.individualBreaks).adoptionRefundableCreditCents,
    federal.netPremiumTaxCreditCents,
  ]);
}

function form2210PartTwoBoxes(input: TaxReturnInput, result: TaxCalculationResult): { boxC: boolean; boxD: boolean; boxE: boolean } {
  const f22Input = input.form2210;
  const form = result.federal.form2210;
  const boxE = Boolean(form && !form.deMinimisExempt && form.boxETriggered);
  if (!f22Input || !form || form.deMinimisExempt || !form.installments || form.installments.length !== 4) {
    return { boxC: false, boxD: false, boxE };
  }
  const hasAnnualized = Boolean(f22Input.annualizedTaxCents || f22Input.quarterlyAnnualizedIncomeCents);
  if (!hasAnnualized && !f22Input.quarterlyWithholdingCents) {
    return { boxC: false, boxD: false, boxE };
  }
  const math = makeLineMath(result.federal.roundingMode);
  const params = returnParams(input);
  const values: Form2210Inputs = {
    totalTaxCents: result.federal.totalTaxCents,
    additionalChildTaxCreditCents: result.federal.additionalChildTaxCreditCents,
    otherRefundableCreditsCents: otherRefundableCredits(result.federal),
    excessSocialSecurityCreditCents: result.federal.excessSocialSecurityCreditCents,
    totalWithheldCents: result.federal.totalWithheldCents,
    estimatedPaymentsCents: math.line(form2210EstimatedPaymentsCents(f22Input) ?? input.fedEstimatedPaymentsCents),
  };
  const zeroQuarterly: [number, number, number, number] = [0, 0, 0, 0];
  const fallbackQuarterly =
    !f22Input.quarterlyEstimatedPaymentsCents && !f22Input.penaltyTiming && values.estimatedPaymentsCents === 0
      ? { quarterlyEstimatedPaymentsCents: zeroQuarterly }
      : {};
  const evalAlt = (override: Partial<NonNullable<TaxReturnInput["form2210"]>>) =>
    evaluateForm2210SafeHarbor({ ...f22Input, ...fallbackQuarterly, ...override }, values, params, math)?.result;

  const neither = evalAlt({
    annualizedTaxCents: undefined,
    quarterlyAnnualizedIncomeCents: undefined,
    quarterlyWithholdingCents: undefined,
  });
  const withoutC = hasAnnualized ? evalAlt({ annualizedTaxCents: undefined, quarterlyAnnualizedIncomeCents: undefined }) : form;
  const withoutD = f22Input.quarterlyWithholdingCents ? evalAlt({ quarterlyWithholdingCents: undefined }) : form;
  const boxC = hasAnnualized && (reducesPenalty(form, withoutC) || (!reducesPenalty(form, withoutD) && reducesPenalty(withoutD, neither)));
  const boxD =
    Boolean(f22Input.quarterlyWithholdingCents) &&
    (reducesPenalty(form, withoutD) || (!reducesPenalty(form, withoutC) && reducesPenalty(withoutC, neither)));
  return { boxC, boxD, boxE };
}

export function form2210Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { boxC, boxD, boxE } = form2210PartTwoBoxes(input, result);
  const plainPenalty = (result.federal.form2210?.estimatedPenaltyCents ?? 0) > 0 && input.form2210?.letIrsCalculatePenalty !== true;
  return boxC || boxD || boxE || plainPenalty;
}

function fillScheduleAi(
  out: SupportingFieldWriter,
  annualizedTaxCents: readonly [number, number, number, number],
  requiredAnnualPaymentCents: number,
  expectedRequired: readonly number[],
  roundingMode: TaxCalculationResult["federal"]["roundingMode"],
): void {
  const { line, applyRationalRate } = makeLineMath(roundingMode);
  const S = FORM_2210_FIELDS.scheduleAi;
  let prevRequired = 0;
  let prevRegular = 0;
  let prevUnused = 0;
  for (let i = 0; i < 4; i++) {
    const q = BigInt(i + 1);
    const l19 = line(at(annualizedTaxCents, i));
    const l21 = applyRationalRate(l19, 9n * q, 40n);
    const l22 = prevRequired;
    const l23 = positive(minus(l21, l22));
    const regularCum = applyRationalRate(requiredAnnualPaymentCents, q, 4n);
    const l24 = minus(regularCum, prevRegular);
    const l25 = prevUnused;
    const l26 = sumSafeCents([l24, l25]);
    const l27 = Math.min(l23, l26);
    out.amount(at(S.line19AnnualizedTax, i), l19);
    out.amount(at(S.line21RequiredCumulative, i), l21);
    out.amount(at(S.line22PrevRequired, i), l22);
    out.amount(at(S.line23NetAnnualized, i), l23);
    out.amount(at(S.line24RegularQuarter, i), l24);
    out.amount(at(S.line25PrevUnused, i), l25);
    out.amount(at(S.line26RegularAvailable, i), l26);
    out.amount(at(S.line27Installment, i), l27);
    if (l27 !== expectedRequired[i]) {
      out.diverge(divergence("FORM_2210_AI_MISMATCH", "Form 2210", "Schedule AI line 27 does not match Part III line 10."));
    }
    prevRequired = sumSafeCents([prevRequired, l27]);
    prevRegular = regularCum;
    prevUnused = minus(l26, l27);
  }
}

export function mapForm2210Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form2210;
  const F = FORM_2210_FIELDS;
  if (!form) return out.done();

  const line1 = positive(
    sumSafeCents([
      federal.incomeTaxCents,
      federal.amtCents,
      federal.excessAptcRepaymentCents,
      -federal.childTaxCreditAndOdcCents,
      -scheduleThreeCreditsCents(federal),
    ]),
  );
  const line2 = scheduleTwoPartTwoTaxCents(federal);
  const line3 = sumSafeCents([federal.additionalChildTaxCreditCents, otherRefundableCredits(federal)]);
  const line6 = sumSafeCents([federal.totalWithheldCents, federal.excessSocialSecurityCreditCents]);

  out.amount(F.line1TaxAfterCredits, line1);
  out.amount(F.line2OtherTaxes, line2);
  out.nonZero(F.line3OtherPayments, line3);
  out.amount(F.line4CurrentYearTax, form.currentYearTaxCents);
  out.amount(F.line5NinetyPercent, form.currentYearThresholdCents);
  out.amount(F.line6Withholding, line6);
  out.amount(F.line7TaxAfterWithholding, form.taxAfterWithholdingCents);
  out.amount(F.line8PriorYearThreshold, form.priorYearThresholdCents);
  out.amount(F.line9RequiredAnnualPayment, form.requiredAnnualPaymentCents);

  const line9OverLine6 = form.requiredAnnualPaymentCents > line6;
  out.check(F.nextNo, !line9OverLine6);
  out.check(F.nextYes, line9OverLine6);
  const { boxC, boxD, boxE } = form2210PartTwoBoxes(input, result);
  out.check(F.boxC, boxC);
  out.check(F.boxD, boxD);
  out.check(F.boxE, boxE);

  if (positive(sumSafeCents([line1, line2, -line3])) !== form.currentYearTaxCents) {
    out.diverge(divergence("FORM_2210_LINE_4_MISMATCH", "Form 2210", "Part I lines 1 through 3 do not reconcile to line 4."));
  }

  if (form.installments && form.installments.length === 4) {
    const P = F.partThree;
    let prevOverpayment = 0;
    let prevShortfall = 0;
    for (let i = 0; i < 4; i++) {
      const inst = at(form.installments, i);
      const l10 = inst.requiredCents;
      const l11 = inst.paidCents;
      out.amount(at(P.line10Required, i), l10);
      out.amount(at(P.line11Paid, i), l11);
      if (i > 0) {
        out.amount(at(P.line12PrevOverpayment, i), prevOverpayment);
      }
      const l13 = sumSafeCents([l11, prevOverpayment]);
      if (i > 0) {
        out.amount(at(P.line13Available, i), l13);
        out.amount(at(P.line14PrevShortfall, i), prevShortfall);
      }
      const l15 = i === 0 ? l11 : positive(minus(l13, prevShortfall));
      const l16 = i === 0 || l15 > 0 ? 0 : positive(minus(prevShortfall, l13));
      const l17 = l10 >= l15 ? minus(l10, l15) : 0;
      const l18 = l15 > l10 ? minus(l15, l10) : 0;
      out.amount(at(P.line15NetAvailable, i), l15);
      if (i > 0) out.amount(at(P.line16CarryoverShortfall, i), l16);
      out.amount(at(P.line17Underpayment, i), l17);
      out.amount(at(P.line18Overpayment, i), l18);
      if (sumSafeCents([l16, l17]) !== inst.underpaymentCents) {
        out.diverge(divergence("FORM_2210_INSTALLMENT_MISMATCH", "Form 2210", "Part III Section A underpayment does not reconcile."));
      }
      prevOverpayment = l18;
      prevShortfall = sumSafeCents([l16, l17]);
    }
    if (form.estimatedPenaltyCents !== undefined && form.estimatedPenaltyCents > 0) {
      out.amount(F.line19Penalty, form.estimatedPenaltyCents);
    }
    const aiFromResult = form.scheduleAI?.annualizedTaxCents;
    const scheduleAiTuple: [number, number, number, number] | undefined = aiFromResult
      ? [aiFromResult[0] ?? 0, aiFromResult[1] ?? 0, aiFromResult[2] ?? 0, aiFromResult[3] ?? 0]
      : undefined;
    const scheduleAiTax = input.form2210?.annualizedTaxCents ?? scheduleAiTuple;
    if (boxC && (input.form2210?.annualizedTaxCents || input.form2210?.quarterlyAnnualizedIncomeCents) && scheduleAiTax) {
      fillScheduleAi(
        out,
        scheduleAiTax,
        form.requiredAnnualPaymentCents,
        form.installments.map((inst) => inst.requiredCents),
        federal.roundingMode,
      );
      out.step({
        code: "FORM_2210_SCHEDULE_AI_DETAIL",
        message:
          "Form 2210, Schedule AI: enter the period AGI, deductions, and self-employment details for lines 1 through 18 and Part II.",
      });
    }
  } else if (!form.safeHarborMet) {
    out.step({
      code: "FORM_2210_PART_III_REQUIRED",
      message:
        "Form 2210, Part III: enter quarterly payment dates and amounts to compute any underpayment penalty, or let the IRS calculate it.",
    });
  }

  return out.done();
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Missing entry at index ${index}`);
  return item;
}
