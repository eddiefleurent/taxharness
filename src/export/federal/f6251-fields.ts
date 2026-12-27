import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { calculateForm6251Line7Tax, type calculateForm6251PartThree, makeLineMath } from "../../tax/index.js";
import { lineRound } from "../field-format.js";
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
const p2 = (n: number) => `topmostSubform[0].Page2[0].f2_${n}[0]`;

const partThreeFields: Record<number, string> = {};
for (let index = 0; index < 29; index++) {
  partThreeFields[index + 12] = p2(index + 1);
}

export const FORM_6251_FIELDS = {
  line1a: p1(3),
  line1b: p1(4),
  line2aTaxesOrStandardDeduction: p1(5),
  line2bTaxRefund: p1(6),
  line2dDepletion: p1(8),
  line2gPrivateActivityBondInterest: p1(11),
  line2iIncentiveStockOptions: p1(13),
  line2mPassiveActivities: p1(17),
  line2tIntangibleDrillingCosts: p1(24),
  line3OtherAdjustments: p1(25),
  line4Amti: p1(26),
  line5Exemption: p1(27),
  line6: p1(28),
  line7: p1(29),
  line8AmtForeignTaxCredit: p1(30),
  line9TentativeMinimumTax: p1(31),
  line10RegularTax: p1(32),
  line11Amt: p1(33),
  partThree: partThreeFields,
} as const;

export function form6251Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form6251;
  const line10 = positive(minus(result.federal.incomeTaxCents, result.federal.foreignTaxCreditCents));
  return (
    !!form &&
    (result.federal.amtCents > 0 ||
      form.tentativeMinimumTaxBeforeFtcCents > line10 ||
      form.isoBargainElementCents > 0 ||
      form.privateActivityBondInterestCents > 0 ||
      (form.qsbsAmtPreferenceCents ?? 0) > 0 ||
      (form.otherAmtPreferencesCents ?? 0) !== 0)
  );
}

function fillPartThree(out: SupportingFieldWriter, partThree: ReturnType<typeof calculateForm6251PartThree>): number {
  partThree.lines.forEach((cents, index) => {
    const lineNum = index + 12;
    const field = FORM_6251_FIELDS.partThree[lineNum];
    if (!field) throw new RangeError(`No Form 6251 Part III field for line ${lineNum}`);
    out.amount(field, cents);
  });
  return partThree.line40;
}

export function mapForm6251Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const engine = federal.form6251;
  const F = FORM_6251_FIELDS;
  if (!engine) return out.done();
  const params = returnParams(input);
  const seniorCents = federal.obbbDeductions?.seniorDeductionCents ?? 0;
  const line14Cents = sumSafeCents([federal.deductionCents, federal.qbiDeductionCents, federal.obbbDeductionsCents]);
  const line1a = minus(line14Cents, seniorCents);
  const line1b = minus(federal.agiCents, line1a);
  const qsbsPref = engine.qsbsAmtPreferenceCents ?? 0;
  const depletionPref = sumSafeCents([
    lineRound(input.amtPreferences?.depletionPreferenceCents ?? 0, federal.roundingMode),
    lineRound(federal.oilGasBreaks?.totalExcessDepletionAmtPreferenceCents ?? 0, federal.roundingMode),
  ]);
  const passivePref = sumSafeCents([
    lineRound(input.amtPreferences?.passiveActivitiesAdjustmentCents ?? 0, federal.roundingMode),
    lineRound(federal.oilGasBreaks?.passiveAmtAdjustmentCents ?? 0, federal.roundingMode),
  ]);
  const idcPref = sumSafeCents([
    lineRound(input.amtPreferences?.intangibleDrillingCostsCents ?? 0, federal.roundingMode),
    lineRound(federal.oilGasBreaks?.totalIdcAmtPreferenceCents ?? 0, federal.roundingMode),
  ]);
  const otherPref = engine.otherAmtPreferencesCents ?? 0;
  const line3Extra = sumSafeCents([qsbsPref, otherPref, -depletionPref, -passivePref, -idcPref]);
  const line4 = sumSafeCents([
    line1b,
    engine.deductionAddBackCents,
    -(engine.taxRefundCents ?? 0),
    depletionPref,
    engine.privateActivityBondInterestCents,
    engine.isoBargainElementCents,
    passivePref,
    idcPref,
    line3Extra,
    engine.mfsHighIncomeAdjustmentCents,
  ]);
  out.amount(F.line1a, line1a);
  out.amount(F.line1b, line1b);
  const form4684 = federal.form4684;
  const hasStructured4684 = Boolean(form4684 && (form4684.sectionAEvents.length > 0 || form4684.sectionBEvents.length > 0));
  const effectiveQualifiedDisaster = hasStructured4684
    ? (form4684?.netQualifiedDisasterLossCents ?? 0)
    : (input.qualifiedDisasterLossCents ?? 0);
  const increasedStandard = effectiveQualifiedDisaster > 0 && federal.deductionUsed === "standard";
  if (increasedStandard) {
    out.amount(F.line3OtherAdjustments, sumSafeCents([engine.deductionAddBackCents, line3Extra]));
  } else {
    out.amount(F.line2aTaxesOrStandardDeduction, engine.deductionAddBackCents);
    out.nonZero(F.line3OtherAdjustments, line3Extra);
  }
  out.nonZero(F.line2bTaxRefund, engine.taxRefundCents ?? 0);
  out.nonZero(F.line2dDepletion, depletionPref);
  out.nonZero(F.line2gPrivateActivityBondInterest, engine.privateActivityBondInterestCents);
  out.nonZero(F.line2iIncentiveStockOptions, engine.isoBargainElementCents);
  out.nonZero(F.line2mPassiveActivities, passivePref);
  out.nonZero(F.line2tIntangibleDrillingCosts, idcPref);
  out.amount(F.line4Amti, line4);
  out.amount(F.line5Exemption, engine.exemptionCents);
  out.amount(F.line6, engine.amtTaxableExcessCents);

  const line7Eval = calculateForm6251Line7Tax(
    {
      amtTaxableExcessCents: engine.amtTaxableExcessCents,
      taxableIncomeCents: federal.taxableIncomeCents,
      netCapitalGainCents: engine.netCapitalGainCents,
      unrecapturedSection1250GainCents: engine.unrecapturedSection1250GainCents,
      rate28GainCents: engine.rate28GainCents,
      form2555StackingCents: engine.form2555StackingCents,
    },
    params.federal,
    federal.roundingMode,
    makeLineMath(federal.roundingMode),
  );
  if (line7Eval.usesPartThree) fillPartThree(out, line7Eval.partThree);
  const line7 = line7Eval.line7Cents;
  out.amount(F.line7, line7);
  const amtForeignTaxCreditCents = engine.amtForeignTaxCreditCents;
  out.nonZero(F.line8AmtForeignTaxCredit, amtForeignTaxCreditCents);
  out.amount(F.line9TentativeMinimumTax, engine.tentativeMinimumTaxCents);
  out.amount(F.line10RegularTax, positive(minus(federal.incomeTaxCents, federal.foreignTaxCreditCents)));
  out.amount(F.line11Amt, federal.amtCents);

  if (federal.deductionUsed === "itemized" && federal.deductionCents > 0 && !input.scheduleA) {
    out.diverge(
      divergence(
        "FORM_6251_SCHEDULE_A_DETAIL_MISSING",
        "Form 6251",
        "line 2a requires the state and local tax amount from Schedule A, line 7, which is not available from a lump-sum itemized total.",
      ),
    );
  }
  if (line4 !== engine.amtiCents) {
    out.diverge(
      divergence(
        "FORM_6251_SENIOR_ADD_BACK",
        "Form 6251",
        "line 4 adds back the Schedule 1-A senior deduction, but the alternative minimum tax on Form 1040, line 17 does not.",
      ),
    );
  }
  const line9 = positive(minus(line7, amtForeignTaxCreditCents));
  if (line7 !== engine.tentativeMinimumTaxBeforeFtcCents || line9 !== engine.tentativeMinimumTaxCents) {
    out.diverge(
      divergence("FORM_6251_LINE_7_MISMATCH", "Form 6251", "line 7 does not equal the tentative minimum tax used for Form 1040, line 17."),
    );
  }
  if (federal.priorYearAmtCreditUsedCents > 0 || engine.amtCreditCarryforwardOutCents > 0) {
    out.step({
      code: "FORM_6251_AMT_CREDIT_TRACKING",
      message: "Form 6251: keep this form with Form 8801 to track the minimum tax credit carryforward.",
    });
  }
  return out.done();
}
