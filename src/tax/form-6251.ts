import { computeScheduleBracketTax } from "./brackets.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionallyExact, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams, TaxBracket } from "./core/params.js";
import type { RoundingMode, TaxReturnInput } from "./core/schemas.js";
import { type AmtForm1116BasketInputs, type AmtForm1116BasketsInputs, calculateForm1116PassiveCredit } from "./credits.js";
import type { Form6251AmtFtcBaskets, Form6251Inputs, Form6251Result } from "./form-6251-types.js";
import { capIndependentProducerIdcPreferenceCents } from "./oil-gas-breaks.js";

export type { Form6251Inputs, Form6251Result };

export function privateActivityBondInterestCentsFor(
  input: Pick<TaxReturnInput, "privateActivityBondInterestCents" | "form1099Ints" | "form1099Divs"> &
    Partial<Pick<TaxReturnInput, "privateActivityBondExcludedCents">>,
): number {
  const grossCents = sumSafeCents([
    input.privateActivityBondInterestCents,
    ...input.form1099Ints.map((f) => f.box9PrivateActivityBondInterestCents ?? 0),
    ...input.form1099Divs.map((f) => f.box13SpecifiedPrivateActivityBondInterestCents),
  ]);
  const excludedCents = Math.min(grossCents, Math.max(0, input.privateActivityBondExcludedCents ?? 0));
  return sumSafeCents([grossCents, -excludedCents]);
}

export function otherAmtPreferencesCentsFor(
  input: Pick<TaxReturnInput, "amtPreferences">,
  { line }: Pick<LineMath, "line">,
  oilGasAmtPreferenceCents = 0,
): number {
  const prefs = input.amtPreferences;
  const manual = prefs
    ? sumSafeCents([
        line(prefs.depreciationAdjustmentCents),
        line(prefs.passiveActivitiesAdjustmentCents),
        line(prefs.lossLimitationsAdjustmentCents),
        line(prefs.depletionPreferenceCents),
        line(prefs.intangibleDrillingCostsCents),
        line(prefs.otherAdjustmentsCents),
      ])
    : 0;
  return sumSafeCents([manual, line(oilGasAmtPreferenceCents)]);
}

type CapitalGainFields = "netCapitalGainCents" | "unrecapturedSection1250GainCents" | "rate28GainCents" | "scheduleDLine10Cents";
type Form6251PartThreeInputs = Pick<Form6251Inputs, CapitalGainFields | "taxableIncomeCents"> & { amtTaxableExcessCents: number };
type Form6251Line7Inputs = Form6251PartThreeInputs & Pick<Form6251Inputs, "form2555StackingCents">;

function capitalGainRateGroups(inputs: Pick<Form6251Inputs, CapitalGainFields>, capitalGainExcessCents: number) {
  const enteredGainCents = Math.max(0, inputs.netCapitalGainCents);
  const rateGainCapCents = Math.min(enteredGainCents, Math.max(0, inputs.scheduleDLine10Cents ?? enteredGainCents));
  const entered1250Cents = Math.min(rateGainCapCents, Math.max(0, inputs.unrecapturedSection1250GainCents ?? 0));
  const entered28Cents = Math.min(sumSafeCents([rateGainCapCents, -entered1250Cents]), Math.max(0, inputs.rate28GainCents ?? 0));
  const excessOver28Cents = Math.max(0, sumSafeCents([capitalGainExcessCents, -entered28Cents]));
  const gainCents = Math.max(0, sumSafeCents([enteredGainCents, -capitalGainExcessCents]));
  const gain1250Cents = Math.max(0, sumSafeCents([entered1250Cents, -excessOver28Cents]));
  const gain28Cents = Math.max(0, sumSafeCents([entered28Cents, -capitalGainExcessCents]));
  const adjustedGainCents = sumSafeCents([gainCents, -gain1250Cents, -gain28Cents]);
  return { gainCents, gain1250Cents, adjustedGainCents, entered1250Cents, entered28Cents };
}

export function calculateForm6251PartThree(
  inputs: Form6251PartThreeInputs,
  amtBrackets: TaxBracket[],
  ltcgBrackets: TaxBracket[],
  ordinaryBrackets: TaxBracket[],
  roundingMode: RoundingMode,
  math: LineMath,
  gainExcess = { regularCents: 0, amtCents: 0 },
) {
  const [ltcg0, ltcg1] = ltcgBrackets;
  if (!ltcg0 || !ltcg1) throw new RangeError("Form 6251 Part III requires long-term capital gain brackets");
  const lines: number[] = [];
  const put = (v: number) => {
    lines.push(v);
    return v;
  };
  const line12 = put(Math.max(0, inputs.amtTaxableExcessCents));
  const regular = capitalGainRateGroups(inputs, gainExcess.regularCents);
  const amt = capitalGainRateGroups(inputs, gainExcess.amtCents);
  const line13 = put(amt.adjustedGainCents);
  const line14 = put(amt.gain1250Cents);
  const line15 = put(Math.min(sumSafeCents([line13, line14]), amt.gainCents));
  const line16 = put(Math.min(line12, line15));
  const line17 = put(sumSafeCents([line12, -line16]));
  const line18 = put(computeScheduleBracketTax(line17, amtBrackets, roundingMode));
  const line19 = put(ltcg0.upToCents);
  const line20 = put(Math.max(0, sumSafeCents([inputs.taxableIncomeCents, -regular.adjustedGainCents])));
  const line21 = put(Math.max(0, sumSafeCents([line19, -line20])));
  const line22 = put(Math.min(line12, line13));
  const line23 = put(Math.min(line21, line22));
  const line24 = put(sumSafeCents([line22, -line23]));
  const line25 = put(ltcg1.upToCents);
  const line26 = put(line21);
  const ceiling24 = ordinaryBrackets[3];
  if (!ceiling24) throw new RangeError("Form 6251 line 27 requires the 24% bracket");
  const ordinaryIncome = Math.max(0, sumSafeCents([inputs.taxableIncomeCents, -regular.gainCents]));
  const line27 = put(Math.max(ordinaryIncome, Math.min(line20, ceiling24.upToCents)));
  const line28 = put(sumSafeCents([line26, line27]));
  const line29 = put(Math.max(0, sumSafeCents([line25, -line28])));
  const line30 = put(Math.min(line24, line29));
  const line31 = put(math.applyRate(line30, ltcg1.rate));
  const line32 = put(sumSafeCents([line23, line30]));
  const line33 = put(sumSafeCents([line22, -line32]));
  const line34 = put(math.applyRationalRate(line33, 1n, 5n));
  const line35 = put(sumSafeCents([line17, line32, line33]));
  const line36 = put(sumSafeCents([line12, -line35]));
  const line37 = put(math.applyRationalRate(line36, 1n, 4n));
  const line38 = put(sumSafeCents([line18, line31, line34, line37]));
  const line39 = put(computeScheduleBracketTax(line12, amtBrackets, roundingMode));
  const line40 = put(Math.min(line38, line39));
  const resultFields = {
    ...(amt.entered1250Cents > 0 && { unrecapturedSection1250GainCents: amt.entered1250Cents }),
    ...(amt.entered28Cents > 0 && { rate28GainCents: amt.entered28Cents }),
  };
  const rates = { line13, line17, line30, line33, line36 };
  return { resultFields, rates, line16, line38, line39, line40, lines };
}
export function calculateForm6251Line7Tax(
  inputs: Form6251Line7Inputs,
  federal: Pick<ReturnTaxParams["federal"], "amt" | "ltcgBrackets" | "ordinaryBrackets">,
  roundingMode: RoundingMode,
  math: LineMath,
) {
  const { rate28ThresholdCents } = federal.amt;
  const amtBrackets: TaxBracket[] = [
    { upToCents: rate28ThresholdCents, rate: 0.26 },
    { upToCents: Number.POSITIVE_INFINITY, rate: 0.28 },
  ];
  const amtTaxableExcessCents = Math.max(0, inputs.amtTaxableExcessCents);
  const stack = Math.max(0, inputs.form2555StackingCents ?? 0);
  const gainOverCents = (cents: number) => (stack > 0 ? Math.max(0, sumSafeCents([inputs.netCapitalGainCents, -cents])) : 0);
  const gainExcess = { regularCents: gainOverCents(inputs.taxableIncomeCents), amtCents: gainOverCents(amtTaxableExcessCents) };
  const runPartThree = (excessCents: number, tiCents: number) =>
    calculateForm6251PartThree(
      { ...inputs, amtTaxableExcessCents: excessCents, taxableIncomeCents: tiCents },
      amtBrackets,
      federal.ltcgBrackets,
      federal.ordinaryBrackets,
      roundingMode,
      math,
      gainExcess,
    );
  if (amtTaxableExcessCents <= 0) {
    return { line7Cents: 0, excludedTaxCents: 0, usesPartThree: false, partThree: runPartThree(0, inputs.taxableIncomeCents) };
  }
  const partThree = runPartThree(sumSafeCents([amtTaxableExcessCents, stack]), sumSafeCents([inputs.taxableIncomeCents, stack]));
  const excludedTaxCents = stack > 0 ? computeScheduleBracketTax(stack, amtBrackets, roundingMode) : 0;
  const line7Cents = stack > 0 ? Math.max(0, sumSafeCents([partThree.line40, -excludedTaxCents])) : partThree.line40;
  return { line7Cents, excludedTaxCents, usesPartThree: partThree.line16 > 0, partThree };
}
export function calculateTentativeForm6251(
  inputs: Form6251Inputs,
  params: ReturnTaxParams,
  roundingMode: RoundingMode,
  math: LineMath,
): Form6251Result | undefined {
  const { line, applyRate } = math;
  const isoBargainElementCents = line(inputs.isoBargainElementCents);
  const privateActivityBondInterestCents = line(inputs.privateActivityBondInterestCents ?? 0);
  const qsbsAmtPreferenceCents = line(inputs.qsbsAmtPreferenceCents ?? 0);
  const baseOtherAmtPreferencesCents = line(inputs.otherAmtPreferencesCents ?? 0);
  const taxRefundCents = line(inputs.taxRefundCents ?? 0);
  const priorYearAmtCreditAvailableCents = line(inputs.priorYearAmtCreditCents);
  const deductionAddBackCents =
    inputs.deductionUsed === "standard"
      ? inputs.deductionCents
      : sumSafeCents([inputs.saltCappedCents, inputs.otherTaxesCents ?? 0, -(inputs.section68ReductionCents ?? 0)]);
  const seniorDeductionAddBackCents = inputs.seniorDeductionCents ?? 0;
  const amtiBaseCents = sumSafeCents([
    inputs.taxableIncomeBeforeFloorCents,
    deductionAddBackCents,
    seniorDeductionAddBackCents,
    isoBargainElementCents,
    privateActivityBondInterestCents,
    qsbsAmtPreferenceCents,
    baseOtherAmtPreferencesCents,
    -taxRefundCents,
  ]);
  const independentProducerIdcAmtPreferenceCents = capIndependentProducerIdcPreferenceCents(
    amtiBaseCents,
    inputs.independentProducerExcessIdcCents,
    math,
  );
  const otherAmtPreferencesCents = sumSafeCents([baseOtherAmtPreferencesCents, independentProducerIdcAmtPreferenceCents]);
  const amtiBeforeMfsAdjustmentCents = sumSafeCents([amtiBaseCents, independentProducerIdcAmtPreferenceCents]);
  const { exemptionCents: baseExemptionCents, phaseoutThresholdCents } = params.federal.amt;
  const kiddieCapCents = inputs.kiddieTaxApplies
    ? sumSafeCents([line(Math.max(0, inputs.childEarnedIncomeCents ?? 0)), params.federal.kiddieTaxAmtExemptionAddonCents])
    : undefined;
  const gateExemptionCents = kiddieCapCents !== undefined ? Math.min(baseExemptionCents, kiddieCapCents) : baseExemptionCents;
  const noPreferences =
    isoBargainElementCents === 0 &&
    privateActivityBondInterestCents === 0 &&
    qsbsAmtPreferenceCents === 0 &&
    otherAmtPreferencesCents === 0 &&
    priorYearAmtCreditAvailableCents === 0;
  if (amtiBeforeMfsAdjustmentCents <= gateExemptionCents && noPreferences) return undefined;
  const fullyPhasedOutAtCents = sumSafeCents([phaseoutThresholdCents, baseExemptionCents / params.federal.amtPhaseoutRate]);
  const mfsHighIncomeAdjustmentCents = params.federal.amtSeparateReturnAdjustment
    ? Math.min(
        baseExemptionCents,
        applyRate(Math.max(0, amtiBeforeMfsAdjustmentCents - fullyPhasedOutAtCents), params.federal.amtPhaseoutRate),
      )
    : 0;
  const amtiCents = sumSafeCents([amtiBeforeMfsAdjustmentCents, mfsHighIncomeAdjustmentCents]);
  const excessOverPhaseoutCents = Math.max(0, amtiCents - phaseoutThresholdCents);
  const exemptionReductionCents = applyRate(excessOverPhaseoutCents, params.federal.amtPhaseoutRate);
  const regularExemptionCents = Math.max(0, baseExemptionCents - exemptionReductionCents);
  const exemptionCents = kiddieCapCents !== undefined ? Math.min(regularExemptionCents, kiddieCapCents) : regularExemptionCents;
  const amtTaxableExcessCents = Math.max(0, amtiCents - exemptionCents);
  const form2555StackingCents = line(inputs.form2555StackingCents ?? 0);
  const { line7Cents: tentativeMinimumTaxBeforeFtcCents, partThree } = calculateForm6251Line7Tax(
    { ...inputs, amtTaxableExcessCents, form2555StackingCents },
    params.federal,
    roundingMode,
    math,
  );
  const amtLine3aExcl = inputs.amtLine3aExcludedDeductionsCents;
  const amtBaskets = evaluateAmtForm1116Baskets(
    inputs.amtForm1116Baskets,
    {
      amtGrossAddBackCents: sumSafeCents([isoBargainElementCents, privateActivityBondInterestCents]),
      amtForm1116Line3aDeductionCents:
        inputs.deductionUsed === "standard"
          ? 0
          : Math.max(0, sumSafeCents([inputs.deductionCents, -deductionAddBackCents, ...(amtLine3aExcl ? [-amtLine3aExcl] : [])])),
      amtForm1116MortgageInterestCents: inputs.deductionUsed === "standard" ? 0 : (inputs.form1116Itemized?.mortgageInterestCents ?? 0),
      amtForm1116InvestmentInterestCents: inputs.deductionUsed === "standard" ? 0 : (inputs.form1116Itemized?.investmentInterestCents ?? 0),
      amtiCents,
      tentativeMinimumTaxBeforeFtcCents,
      amtStackedExcessCents: sumSafeCents([amtTaxableExcessCents, form2555StackingCents]),
      partThree,
    },
    math,
  );
  const amtForeignTaxCreditCents =
    amtBaskets?.amtForeignTaxCreditCents ?? Math.min(tentativeMinimumTaxBeforeFtcCents, Math.max(0, inputs.appliedForeignTaxCreditCents));
  const tentativeMinimumTaxCents = Math.max(0, sumSafeCents([tentativeMinimumTaxBeforeFtcCents, -amtForeignTaxCreditCents]));
  const amtCents = Math.max(0, sumSafeCents([tentativeMinimumTaxCents, -inputs.taxAfterForeignCreditCents]));
  return {
    netCapitalGainCents: inputs.netCapitalGainCents,
    ...partThree.resultFields,
    isoBargainElementCents,
    privateActivityBondInterestCents,
    ...(qsbsAmtPreferenceCents > 0 && { qsbsAmtPreferenceCents }),
    ...(otherAmtPreferencesCents !== 0 && { otherAmtPreferencesCents }),
    ...(taxRefundCents > 0 && { taxRefundCents }),
    ...(independentProducerIdcAmtPreferenceCents ? { independentProducerIdcAmtPreferenceCents } : {}),
    deductionAddBackCents,
    seniorDeductionAddBackCents,
    amtiCents,
    mfsHighIncomeAdjustmentCents,
    baseExemptionCents,
    exemptionReductionCents,
    exemptionCents,
    amtTaxableExcessCents,
    tentativeMinimumTaxBeforeFtcCents,
    amtForeignTaxCreditCents,
    ...(amtBaskets && { amtForm1116Baskets: amtBaskets.summary }),
    tentativeMinimumTaxCents,
    amtCents,
    priorYearAmtCreditAvailableCents,
    priorYearAmtCreditUsedCents: 0,
    amtCreditCarryforwardOutCents: priorYearAmtCreditAvailableCents,
    ...(form2555StackingCents ? { form2555StackingCents } : {}),
  };
}

function evaluateAmtForm1116Baskets(
  baskets: AmtForm1116BasketsInputs | undefined,
  ctx: {
    amtGrossAddBackCents: number;
    amtForm1116Line3aDeductionCents: number;
    amtForm1116MortgageInterestCents: number;
    amtForm1116InvestmentInterestCents: number;
    amtiCents: number;
    tentativeMinimumTaxBeforeFtcCents: number;
    amtStackedExcessCents: number;
    partThree: ReturnType<typeof calculateForm6251PartThree>;
  },
  math: LineMath,
): { amtForeignTaxCreditCents: number; summary: Form6251AmtFtcBaskets } | undefined {
  if (!baskets || (!baskets.passive && !baskets.general && !baskets.foreignBranch && !baskets.section951a)) return undefined;
  const amtPartThreeApplies = ctx.partThree.line38 < ctx.partThree.line39;
  const evalBasket = (basket: AmtForm1116BasketInputs | undefined, allowCarryover: boolean) => {
    if (!basket) return 0;
    return calculateForm1116PassiveCredit(
      {
        foreignTaxPaidCents: basket.foreignTaxPaidCents,
        priorCarryforwardCents: allowCarryover ? (basket.priorCarryforwardCents ?? 0) : 0,
        foreignPassiveIncomeCents: basket.foreignIncomeCents,
        relatedExpensesCents: basket.relatedExpensesCents,
        grossForeignIncomeCents: basket.grossForeignIncomeCents,
        worldwideGrossIncomeCents: Math.max(0, sumSafeCents([basket.worldwideGrossIncomeCents, ctx.amtGrossAddBackCents])),
        deductionCents: ctx.amtForm1116Line3aDeductionCents,
        worldwideTaxableIncomeCents: ctx.amtiCents,
        regularTaxCents: ctx.tentativeMinimumTaxBeforeFtcCents,
        ...((ctx.amtForm1116MortgageInterestCents > 0 || ctx.amtForm1116InvestmentInterestCents > 0) && {
          interest: {
            homeMortgageInterestCents: ctx.amtForm1116MortgageInterestCents,
            investmentInterestCents: ctx.amtForm1116InvestmentInterestCents,
            ...(basket.totalGrossForeignIncomeCents !== undefined && { totalGrossForeignIncomeCents: basket.totalGrossForeignIncomeCents }),
            ...(basket.foreignAssetsCents !== undefined && { foreignAssetsCents: basket.foreignAssetsCents }),
            ...(basket.worldwideTotalAssetsCents !== undefined && { worldwideTotalAssetsCents: basket.worldwideTotalAssetsCents }),
          },
        }),
        ...(basket.qdcg &&
          amtPartThreeApplies && {
            qdcg: {
              ...basket.qdcg,
              worldwideNetCapitalGainCents: ctx.partThree.rates.line13,
              worldwide25Cents: ctx.partThree.rates.line36,
              amtRateGroups: ctx.partThree.rates,
              topRatePercent: 28,
              stackingBaseCents: ctx.amtStackedExcessCents,
            },
          }),
      },
      math,
    ).allowedCreditCents;
  };
  const weights = [
    evalBasket(baskets.passive, true),
    evalBasket(baskets.general, true),
    evalBasket(baskets.foreignBranch, true),
    evalBasket(baskets.section951a, false),
  ] as const;
  const tentativeMinimumTaxCapCents = Math.max(0, ctx.tentativeMinimumTaxBeforeFtcCents);
  const tentativeMinimumTaxCapAppliedCents = Math.max(0, sumSafeCents([sumSafeCents(weights), -tentativeMinimumTaxCapCents]));
  const reductions =
    tentativeMinimumTaxCapAppliedCents > 0
      ? allocateProportionallyExact(tentativeMinimumTaxCapAppliedCents, weights, math.roundRational)
      : ([0, 0, 0, 0] as const);
  const passiveAllowedCreditCents = sumSafeCents([weights[0], -reductions[0]]);
  const generalAllowedCreditCents = sumSafeCents([weights[1], -reductions[1]]);
  const foreignBranchAllowedCreditCents = sumSafeCents([weights[2], -reductions[2]]);
  const section951aAllowedCreditCents = sumSafeCents([weights[3], -reductions[3]]);
  return {
    amtForeignTaxCreditCents: sumSafeCents([
      passiveAllowedCreditCents,
      generalAllowedCreditCents,
      foreignBranchAllowedCreditCents,
      section951aAllowedCreditCents,
    ]),
    summary: {
      passiveAllowedCreditCents,
      generalAllowedCreditCents,
      foreignBranchAllowedCreditCents,
      section951aAllowedCreditCents,
      tentativeMinimumTaxCapCents,
      tentativeMinimumTaxCapAppliedCents,
    },
  };
}

export function applyForm8801Credit(form: Form6251Result, netRegularTaxCents: number): Form6251Result {
  const creditLimitCents = Math.max(0, sumSafeCents([netRegularTaxCents, -form.tentativeMinimumTaxCents]));
  const priorYearAmtCreditUsedCents = Math.min(form.priorYearAmtCreditAvailableCents, creditLimitCents);
  return {
    ...form,
    priorYearAmtCreditUsedCents,
    amtCreditCarryforwardOutCents: sumSafeCents([form.priorYearAmtCreditAvailableCents, -priorYearAmtCreditUsedCents]),
    form8801NetRegularTaxCents: netRegularTaxCents,
  };
}
export function exposeForm6251(form: Form6251Result | undefined, regularTaxAfterForeignCreditCents?: number): Form6251Result | undefined {
  if (!form) return undefined;
  const triggered =
    form.amtCents > 0 ||
    (regularTaxAfterForeignCreditCents !== undefined && form.tentativeMinimumTaxBeforeFtcCents > regularTaxAfterForeignCreditCents) ||
    form.isoBargainElementCents > 0 ||
    form.privateActivityBondInterestCents > 0 ||
    (form.qsbsAmtPreferenceCents ?? 0) > 0 ||
    (form.otherAmtPreferencesCents ?? 0) !== 0 ||
    form.priorYearAmtCreditAvailableCents > 0;
  return triggered ? form : undefined;
}
