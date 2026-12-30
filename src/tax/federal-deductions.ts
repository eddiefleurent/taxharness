import { standaloneOilGasRoyaltiesFor } from "./business-investor-breaks.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { computeScheduleEPropertyAmounts, isScheduleERoyaltyProperty, type TaxReturnInput } from "./core/schemas.js";
import { selectDeductions } from "./deduction-selection.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { calculateForm4952 } from "./form-4952.js";
import { calculateQbiDeduction, type QbiDeduction } from "./form-8995a.js";
import type { ScheduleALtcContext } from "./health-exclusions.js";
import { k1PtpIncomeCents, k1QbiWarnings, type PassiveActivityView, qbiInputWithK1Trades } from "./k1-qbi.js";
import { extractQbiWagesAndUbia } from "./qbi-inputs.js";
import type { ScheduleALine16Extras } from "./schedule-a.js";
import { type SeHealthInsuranceResult, type SeRetirementResult, seHealthMedicalExpenseReductionCents } from "./se-benefits.js";

const ZERO_QBI: QbiDeduction = { qbiDeductionCents: 0, qbiLossCarryforwardOutCents: 0, qbiSstbLossCarryforwardOutCents: 0 };

function portfolioRoyalties(
  input: TaxReturnInput,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  line: (cents: number) => number,
): { portfolioRoyaltiesGrossCents: number; portfolioRoyaltyExpensesCents: number } {
  const scheduleE = (input.scheduleEProperties ?? [])
    .filter(isScheduleERoyaltyProperty)
    .map((prop) => computeScheduleEPropertyAmounts(prop, line));
  const standaloneOilGas = standaloneOilGasRoyaltiesFor(sources.oilGasBreaks?.properties ?? [], input, line);
  const portfolioRoyaltiesGrossCents = sumSafeCents([
    sources.necMisc.miscRoyaltiesCents,
    ...scheduleE.map((a) => a.royaltiesCents),
    ...standaloneOilGas.map((p) => p.grossIncomeCents),
  ]);
  const portfolioRoyaltyExpensesCents = sumSafeCents([
    ...scheduleE.map((a) => a.totalExpensesCents),
    ...standaloneOilGas.flatMap((p) => [p.operatingExpensesCents, p.idcDeductionCents, p.allowedDepletionCents]),
  ]);
  return { portfolioRoyaltiesGrossCents, portfolioRoyaltyExpensesCents };
}

export function calculateFederalDeductions(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  agiCents: number,
  adj: {
    seRetirement?: SeRetirementResult;
    seHealthInsurance?: SeHealthInsuranceResult;
    form8582?: { activities: readonly PassiveActivityView[] } | undefined;
    form461: { excessBusinessLossCents: number };
  },
  line16Extras?: ScheduleALine16Extras,
  unmergedK1CharitableCashCents = 0,
  excludeQbi = false,
) {
  const seRetirementDeductionCents = adj.seRetirement?.deductionCents ?? 0;
  const { seHealthInsurance } = adj;
  const seHealthInsuranceDeductionCents = seHealthInsurance?.deductionCents ?? 0;
  const preferentialCapGainCents =
    sources.netLongTermGainLossCents > 0 && sources.combinedCapitalGainLossCents > 0
      ? Math.min(sources.netLongTermGainLossCents, sources.combinedCapitalGainLossCents)
      : 0;
  const preferential = sumSafeCents([sources.qualifiedDividendsCents, preferentialCapGainCents]);
  const form4952Eval = calculateForm4952(input, { ...sources, ...portfolioRoyalties(input, sources, math.line) }, math);
  const election = form4952Eval.electedPreferentialCents;
  const netCapitalGainCents = sumSafeCents([preferential, -election]);
  const scheduleDLine10Cents = Math.max(0, sumSafeCents([preferentialCapGainCents, -form4952Eval.electedCapitalGainCents]));
  const investmentInterestCents = form4952Eval.deductibleCents;
  const netShortTermLossCents = Math.max(0, -sources.scheduleD.netShortTermGainLossCents);
  const residualLossCents = Math.max(
    0,
    sumSafeCents([netShortTermLossCents, math.line(input.priorLongTermLossCarryforwardCents), -sources.totalRate28SourceCents]),
  );
  const grossUnrecaptured1250Cents = sumSafeCents([
    Math.min(sources.homeSale?.taxableSection1250GainCents ?? 0, sources.homeSaleRecognizedLongTermCents),
    sources.form6252?.recognizedUnrecaptured1250GainCents ?? 0,
    sources.form8824?.recognizedUnrecaptured1250GainCents ?? 0,
    sources.unrecaptured1250DistributionsCents,
  ]);
  const unrecapturedSection1250GainCents =
    grossUnrecaptured1250Cents > 0
      ? Math.min(preferentialCapGainCents, Math.max(0, sumSafeCents([grossUnrecaptured1250Cents, -residualLossCents])))
      : 0;
  const rate28GainCents = sources.scheduleD.rate28GainCents ?? 0;
  const makeQbiAt = excludeQbi
    ? () => () => ZERO_QBI
    : (() => {
        const extractedQbi = extractQbiWagesAndUbia(input, params, math);
        const businessQbi = extractQbiWagesAndUbia({ ...input, k1s: [] }, params, math);
        const qbiInput = qbiInputWithK1Trades(
          input,
          { ...sources, businessW2WagesCents: businessQbi.w2WagesCents, businessUbiaCents: businessQbi.ubiaCents },
          {
            activities: adj.form8582?.activities ?? [],
            primaryK1HalfSeTaxCents: sources.primaryK1DeductibleHalfSeTaxCents,
            spouseK1HalfSeTaxCents: sources.spouseK1DeductibleHalfSeTaxCents,
          },
        );
        const reitAndPtpCents = sumSafeCents([sources.section199aDividendsCents, k1PtpIncomeCents(input.k1s ?? [])]);
        return (gainCents: number) => (taxableIncomeBeforeQbiCents: number) =>
          calculateQbiDeduction(
            qbiInput,
            params,
            {
              taxableIncomeBeforeQbiCents: Math.max(0, taxableIncomeBeforeQbiCents),
              netCapitalGainCents: gainCents,
              scheduleCNetProfitCents: sources.scheduleCNetProfitCents,
              scheduleFNetProfitCents: sources.scheduleFNetProfitCents,
              deductibleHalfSeTaxCents: sumSafeCents([sources.deductibleHalfSeTaxCents, -sources.k1DeductibleHalfSeTaxCents]),
              seRetirementDeductionCents,
              seRetirementOwner: adj.seRetirement?.owner,
              seRetirementBusinessId: adj.seRetirement?.sponsoringBusinessId,
              businessDeductions: adj.seRetirement?.businessDeductions,
              seHealthInsuranceDeductionCents,
              seHealthInsuranceOwner: seHealthInsurance?.owner,
              section199aDividendsCents: Math.max(0, reitAndPtpCents),
              extractedW2WagesCents: extractedQbi.w2WagesCents,
              extractedUbiaCents: extractedQbi.ubiaCents,
            },
            math,
          );
      })();
  const qbiAt = makeQbiAt(netCapitalGainCents);

  const seLtcUsed = seHealthInsurance?.ltcDeductionCents ?? 0;
  const ltcContext: ScheduleALtcContext | undefined =
    seLtcUsed > 0
      ? seHealthInsurance?.owner === "spouse"
        ? { seHealthLtcUsedSpouseCents: seLtcUsed }
        : { seHealthLtcUsedPrimaryCents: seLtcUsed }
      : undefined;
  const selected = selectDeductions(
    input,
    params,
    agiCents,
    qbiAt,
    math,
    seHealthMedicalExpenseReductionCents(seHealthInsurance),
    sources.form8396CurrentYear?.scheduleAMortgageInterestReductionCents ?? 0,
    investmentInterestCents,
    sources.scheduleCNetProfitCents,
    sources.deductibleHalfSeTaxCents,
    sources.w2WagesCents,
    line16Extras,
    sources.form4684,
    ltcContext,
    sources.scheduleFNetProfitCents,
    unmergedK1CharitableCashCents,
  );
  const { scheduleA, section68ReductionCents, useItemized, deductionUsed, deductionCents, obbbDeductions, obbbDeductionsCents } = selected;
  const deductionWarnings = selected.warnings;
  const finalNetCapitalGainCents = useItemized ? netCapitalGainCents : preferential;
  const finalScheduleDLine10Cents = useItemized ? scheduleDLine10Cents : preferentialCapGainCents;
  const qbi =
    !useItemized && election > 0
      ? makeQbiAt(finalNetCapitalGainCents)(sumSafeCents([agiCents, -deductionCents, -obbbDeductionsCents]))
      : selected.qbi;

  const { qbiDeductionCents, qbiLossCarryforwardOutCents, qbiSstbLossCarryforwardOutCents, tradeResults: qbiTrades } = qbi;
  const taxableIncomeBeforeQbiCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -obbbDeductionsCents]));
  const qbiAboveThreshold = taxableIncomeBeforeQbiCents > params.federal.qbiThresholdCents;

  return {
    preferentialCapGainCents,
    scheduleDLine10Cents: finalScheduleDLine10Cents,
    netCapitalGainCents: finalNetCapitalGainCents,
    unrecapturedSection1250GainCents,
    rate28GainCents,
    form4952: form4952Eval.result,
    form4684: selected.form4684,
    effectiveQualifiedDisasterLossCents: selected.effectiveQualifiedDisasterLossCents,
    casualtyAndDisasterLossCents: selected.casualtyAndDisasterLossCents,
    scheduleA,
    stateScheduleA: selected.stateScheduleA,
    charitableDeductionCents: scheduleA
      ? sumSafeCents([
          scheduleA.charitableCashDeductibleCents,
          scheduleA.charitableNonCashDeductibleCents,
          scheduleA.charitableConservationDeductibleCents,
        ])
      : undefined,
    section68ReductionCents,
    useItemized,
    deductionUsed,
    deductionCents,
    form1116Line3aDeductionCents: selected.form1116Line3aDeductionCents,
    form1116Itemized: selected.form1116Itemized,
    amtForm1116ExcludedDeductionsCents: selected.amtForm1116ExcludedDeductionsCents,
    obbbDeductions,
    obbbDeductionsCents,
    qbiDeductionCents,
    qbiLossCarryforwardOutCents,
    qbiSstbLossCarryforwardOutCents,
    qbiAboveThreshold,
    qbiTrades,
    warnings: [
      ...deductionWarnings,
      ...form4952Eval.warnings,
      ...(qbi.warnings ?? []),
      ...k1QbiWarnings(input.k1s ?? [], sources.section199aDividendsCents, adj.form461.excessBusinessLossCents),
    ],
  };
}
