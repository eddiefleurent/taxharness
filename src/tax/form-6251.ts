import { computeScheduleBracketTax } from "./brackets.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionallyExact, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams, TaxBracket } from "./core/params.js";
import type { RoundingMode, TaxReturnInput } from "./core/schemas.js";
import { type AmtForm1116BasketInputs, type AmtForm1116BasketsInputs, calculateForm1116PassiveCredit } from "./credits.js";
import { capIndependentProducerIdcPreferenceCents } from "./oil-gas-breaks.js";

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
        -line(prefs.taxRefundAdjustmentCents),
      ])
    : 0;
  return sumSafeCents([manual, line(oilGasAmtPreferenceCents)]);
}

export interface Form6251Inputs {
  isoBargainElementCents: number;
  privateActivityBondInterestCents?: number;
  qsbsAmtPreferenceCents?: number;
  otherAmtPreferencesCents?: number;
  independentProducerExcessIdcCents?: number;
  unrecapturedSection1250GainCents?: number;
  rate28GainCents?: number;
  scheduleDLine10Cents?: number;
  priorYearAmtCreditCents: number;
  taxableIncomeBeforeFloorCents: number;
  taxableIncomeCents: number;
  netCapitalGainCents: number;
  deductionUsed: "standard" | "itemized";
  deductionCents: number;
  saltCappedCents: number;
  otherTaxesCents?: number;
  section68ReductionCents?: number;
  amtLine3aExcludedDeductionsCents?: number;
  taxAfterForeignCreditCents: number;
  appliedForeignTaxCreditCents: number;
  amtForm1116Baskets?: AmtForm1116BasketsInputs;
  seniorDeductionCents?: number;
  kiddieTaxApplies?: boolean;
  childEarnedIncomeCents?: number;
  form2555StackingCents?: number;
}

interface Form6251AmtFtcBaskets {
  passiveAllowedCreditCents: number;
  generalAllowedCreditCents: number;
  foreignBranchAllowedCreditCents: number;
  section951aAllowedCreditCents: number;
  tentativeMinimumTaxCapCents: number;
  tentativeMinimumTaxCapAppliedCents: number;
}

export interface Form6251Result {
  netCapitalGainCents: number;
  unrecapturedSection1250GainCents?: number;
  rate28GainCents?: number;
  isoBargainElementCents: number;
  privateActivityBondInterestCents: number;
  qsbsAmtPreferenceCents?: number;
  otherAmtPreferencesCents?: number;
  independentProducerIdcAmtPreferenceCents?: number;
  deductionAddBackCents: number;
  seniorDeductionAddBackCents: number;
  amtiCents: number;
  mfsHighIncomeAdjustmentCents: number;
  baseExemptionCents: number;
  exemptionReductionCents: number;
  exemptionCents: number;
  amtTaxableExcessCents: number;
  tentativeMinimumTaxBeforeFtcCents: number;
  amtForeignTaxCreditCents: number;
  amtForm1116Baskets?: Form6251AmtFtcBaskets;
  tentativeMinimumTaxCents: number;
  amtCents: number;
  priorYearAmtCreditAvailableCents: number;
  priorYearAmtCreditUsedCents: number;
  amtCreditCarryforwardOutCents: number;
  form8801NetRegularTaxCents?: number;
  form2555StackingCents?: number;
}

interface Form6251Line7Inputs {
  amtTaxableExcessCents: number;
  taxableIncomeCents: number;
  netCapitalGainCents: number;
  unrecapturedSection1250GainCents?: number;
  rate28GainCents?: number;
  scheduleDLine10Cents?: number;
  form2555StackingCents?: number;
}
export function calculateForm6251PartThree(
  inputs: Omit<Form6251Line7Inputs, "form2555StackingCents">,
  amtBrackets: TaxBracket[],
  ltcgBrackets: TaxBracket[],
  ordinaryBrackets: TaxBracket[],
  roundingMode: RoundingMode,
  math: LineMath,
) {
  const [ltcg0, ltcg1] = ltcgBrackets;
  if (!ltcg0 || !ltcg1) throw new RangeError("Form 6251 Part III requires long-term capital gain brackets");
  const lines: number[] = [];
  const put = (v: number) => {
    lines.push(v);
    return v;
  };
  const line12 = put(Math.max(0, inputs.amtTaxableExcessCents));
  const netCapitalGainCents = Math.max(0, inputs.netCapitalGainCents);
  const rateGainCapCents = Math.min(netCapitalGainCents, Math.max(0, inputs.scheduleDLine10Cents ?? netCapitalGainCents));
  const s1250 = Math.min(rateGainCapCents, Math.max(0, inputs.unrecapturedSection1250GainCents ?? 0));
  const rate28GainCents = Math.min(sumSafeCents([rateGainCapCents, -s1250]), Math.max(0, inputs.rate28GainCents ?? 0));
  const line13 = put(sumSafeCents([netCapitalGainCents, -s1250, -rate28GainCents]));
  const line14 = put(s1250);
  const line15 = put(Math.min(sumSafeCents([line13, line14]), netCapitalGainCents));
  const line16 = put(Math.min(line12, line15));
  const line17 = put(sumSafeCents([line12, -line16]));
  const line18 = put(computeScheduleBracketTax(line17, amtBrackets, roundingMode));
  const line19 = put(ltcg0.upToCents);
  const line20 = put(Math.max(0, sumSafeCents([inputs.taxableIncomeCents, -line13])));
  const line21 = put(Math.max(0, sumSafeCents([line19, -line20])));
  const line22 = put(Math.min(line12, line13));
  const line23 = put(Math.min(line21, line22));
  const line24 = put(sumSafeCents([line22, -line23]));
  const line25 = put(ltcg1.upToCents);
  const line26 = put(line21);
  const ceiling24 = ordinaryBrackets[3];
  if (!ceiling24) throw new RangeError("Form 6251 line 27 requires the 24% bracket");
  const ordinaryIncome = Math.max(0, sumSafeCents([inputs.taxableIncomeCents, -netCapitalGainCents]));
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
  const resultFields = { ...(line14 > 0 && { unrecapturedSection1250GainCents: line14 }), ...(rate28GainCents > 0 && { rate28GainCents }) };
  const rates = { line13, line17, line30, line33, line36 };
  return { unrecapturedSection1250GainCents: line14, rate28GainCents, resultFields, rates, line16, line38, line39, line40, lines };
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
  const runPartThree = (excessCents: number, tiCents: number) =>
    calculateForm6251PartThree(
      { ...inputs, amtTaxableExcessCents: excessCents, taxableIncomeCents: tiCents },
      amtBrackets,
      federal.ltcgBrackets,
      federal.ordinaryBrackets,
      roundingMode,
      math,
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
  const weights = [baskets.passive, baskets.general, baskets.foreignBranch, baskets.section951a].map((b, i) => evalBasket(b, i < 3));
  const tentativeMinimumTaxCapCents = Math.max(0, ctx.tentativeMinimumTaxBeforeFtcCents);
  const tentativeMinimumTaxCapAppliedCents = Math.max(0, sumSafeCents([sumSafeCents(weights), -tentativeMinimumTaxCapCents]));
  const reductions =
    tentativeMinimumTaxCapAppliedCents > 0
      ? allocateProportionallyExact(tentativeMinimumTaxCapAppliedCents, weights, math.roundRational)
      : [0, 0, 0, 0];
  const allowed = weights.map((w, i) => sumSafeCents([w, -(reductions[i] ?? 0)]));
  return {
    amtForeignTaxCreditCents: sumSafeCents(allowed),
    summary: {
      passiveAllowedCreditCents: allowed[0] ?? 0,
      generalAllowedCreditCents: allowed[1] ?? 0,
      foreignBranchAllowedCreditCents: allowed[2] ?? 0,
      section951aAllowedCreditCents: allowed[3] ?? 0,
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
