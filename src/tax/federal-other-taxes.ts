import { calculateAdditionalMedicare } from "./additional-medicare.js";
import { resolveForm2555NiitMagi } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { miscOwner, type ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { resolveForeignTaxCredit } from "./credits.js";
import type { selectDeductions } from "./deduction-selection.js";
import { uncollectedFicaBox12Cents } from "./dependent-credits-special.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { calculateForm1099Qs } from "./form-1099q.js";
import type { Form1116GrossIncome } from "./form-1116-gross-income.js";
import { form1116PartOneWarnings } from "./form-1116-warnings.js";
import { form1116GeneralIncome } from "./form-2555.js";
import { calculateForms4137And8919 } from "./form-4137-8919.js";
import { limitNiitAllocableDeductions } from "./schedule-a.js";

export { ssTaxableTipsAndWagesByOwner, tips8919IncomeCents } from "./form-4137-8919.js";

import type { Form8582Result } from "./form-8582.js";
import { section1231Netting } from "./pass-through-gains.js";
import { calculateScheduleH } from "./schedule-h.js";

export function calculateNetInvestmentIncomeTax(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  { line, applyRate, roundRational }: LineMath,
  values: {
    investmentInterestCents?: number;
    niitAllocableStateTaxCents?: number;
    itemizedAfterSection68Cents?: number;
    agiCents: number;
    taxableInterestCents: number;
    ordinaryDividendsCents: number;
    allowableCapitalGainLossCents: number;
    scheduleEOrdinaryIncomeCents: number;
    form8582?: Form8582Result;
    traderMtmNetOrdinaryGainLossCents?: number;
    traderMtm?: { netOrdinaryGainLossCents: number };
  },
) {
  const rentalAdjustmentCents = -sumSafeCents(
    (values.form8582?.activities ?? []).map((activity, index) => {
      const source =
        activity.sourceKind === "schedule_e_property"
          ? input.scheduleEProperties?.[activity.sourceIndex ?? -1]
          : activity.sourceKind === "k1" || activity.sourceKind === "oil_gas_working_interest"
            ? undefined
            : input.passiveActivities?.[activity.sourceIndex ?? index];
      return activity.treatedAsNonPassive &&
        (source?.section162RentalBusiness ||
          source?.niitRealEstateSafeHarbor ||
          (source?.selfRentalRecharacterization && activity.netScheduleECents > 0))
        ? activity.netScheduleECents
        : 0;
    }),
  );
  const nonPassiveK1AdjustmentCents = -sumSafeCents(
    (input.k1s ?? [])
      .filter((k1) => !k1.tradingFinancialInstrumentsOrCommodities)
      .map((k1) => sumSafeCents([line(k1.nonpassiveIncomeCents), -line(k1.nonpassiveLossCents), -line(k1.section179Cents)])),
  );
  const scheduleEAdjustmentCents = sumSafeCents([rentalAdjustmentCents, nonPassiveK1AdjustmentCents]);
  const includedScheduleECents = sumSafeCents([values.scheduleEOrdinaryIncomeCents, scheduleEAdjustmentCents]);
  const activeNonTrading1231GainCents = sumSafeCents(
    (input.k1s ?? [])
      .filter((k1) => !k1.tradingFinancialInstrumentsOrCommodities)
      .map((k1) => line(k1.nonpassiveSection1231GainCents ?? 0)),
  );
  const netSection1231ScheduleDGainCents = section1231Netting(
    line(input.form4797Section1231GainCents),
    line(input.priorNonrecapturedSection1231LossCents),
  ).scheduleDGainCents;
  const excludedPropertyGainCents = Math.min(activeNonTrading1231GainCents, netSection1231ScheduleDGainCents);
  const cappedExcludedPropertyGainCents = Math.min(Math.max(0, values.allowableCapitalGainLossCents), excludedPropertyGainCents);
  const propertyGainAdjustmentCents = cappedExcludedPropertyGainCents > 0 ? -cappedExcludedPropertyGainCents : 0;
  const includedPropertyGainCents = sumSafeCents([values.allowableCapitalGainLossCents, propertyGainAdjustmentCents]);
  const includedMiscs = params.includesSpouseWages
    ? input.form1099Miscs
    : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const traderMtmGainLossCents = values.traderMtmNetOrdinaryGainLossCents ?? values.traderMtm?.netOrdinaryGainLossCents ?? 0;
  const otherInvestmentIncomeCents = line(
    sumSafeCents([
      ...includedMiscs.filter((form) => !form.subjectToSeTax).map((form) => form.box8SubstitutePaymentsCents),
      traderMtmGainLossCents,
    ]),
  );
  const investmentIncomeCents = sumSafeCents([
    values.taxableInterestCents,
    values.ordinaryDividendsCents,
    includedPropertyGainCents,
    includedScheduleECents,
    otherInvestmentIncomeCents,
  ]);
  const rawInvestmentInterestCents = Math.max(0, values.investmentInterestCents ?? 0);
  const rawNiitAllocableStateTaxCents = Math.max(0, values.niitAllocableStateTaxCents ?? 0);
  const limitedNiitDeductions =
    values.itemizedAfterSection68Cents === undefined
      ? { investmentInterestCents: rawInvestmentInterestCents, niitAllocableStateTaxCents: rawNiitAllocableStateTaxCents }
      : limitNiitAllocableDeductions(
          rawInvestmentInterestCents,
          rawNiitAllocableStateTaxCents,
          values.itemizedAfterSection68Cents,
          params,
          { roundRational },
        );
  const investmentInterestCents = limitedNiitDeductions.investmentInterestCents;
  const niitAllocableStateTaxCents = limitedNiitDeductions.niitAllocableStateTaxCents;
  const netInvestmentIncomeCents = Math.max(
    0,
    sumSafeCents([
      investmentIncomeCents,
      -investmentInterestCents,
      -niitAllocableStateTaxCents,
      -line(input.niitAdditionalModificationsCents),
    ]),
  );
  const thresholdCents = params.federal.niitThresholdCents;
  const form2555Magi = resolveForm2555NiitMagi(input, { line });
  const magiCents = sumSafeCents([values.agiCents, form2555Magi.netAddBackCents]);
  const excessMagiCents = Math.max(0, sumSafeCents([magiCents, -thresholdCents]));
  const baseCents = Math.min(netInvestmentIncomeCents, excessMagiCents);
  return {
    rentalAdjustmentCents,
    nonPassiveK1AdjustmentCents,
    scheduleEAdjustmentCents,
    includedScheduleECents,
    propertyGainAdjustmentCents,
    includedPropertyGainCents,
    otherInvestmentIncomeCents,
    investmentIncomeCents,
    investmentInterestCents,
    niitAllocableStateTaxCents,
    netInvestmentIncomeCents,
    magiCents,
    thresholdCents,
    excessMagiCents,
    baseCents,
    niitCents: applyRate(baseCents, params.federal.niitRate),
  };
}

export function calculateFederalOtherTaxes(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  values: {
    investmentInterestCents?: number;
    niitAllocableStateTaxCents?: number;
    itemizedAfterSection68Cents?: number;
    agiCents: number;
    scheduleEOrdinaryIncomeCents: number;
    form8582?: Form8582Result;
    totalIncomeCents: number;
    form1116Gross: Form1116GrossIncome;
    deductionCents: number;
    form1116Itemized?: { mortgageInterestCents: number; investmentInterestCents: number };
    taxableIncomeBeforeFloorCents: number;
    obbbDeductions: ReturnType<typeof selectDeductions>["obbbDeductions"];
    capitalGainRates: {
      netCapitalGainCents: number;
      unrecapturedSection1250GainCents: number;
      rate28GainCents: number;
      scheduleDLine10Cents: number;
    };
    incomeTaxCents: number;
    preScheduleJIncomeTaxCents?: number;
  },
) {
  const { line } = math;
  const { totalIncomeCents, deductionCents, taxableIncomeBeforeFloorCents, obbbDeductions, capitalGainRates, incomeTaxCents } = values;
  const { netCapitalGainCents, unrecapturedSection1250GainCents, rate28GainCents, scheduleDLine10Cents } = capitalGainRates;
  const { taxableInterestCents, ordinaryDividendsCents, allowableCapitalGainLossCents } = sources;
  const {
    netInvestmentIncomeCents,
    niitCents,
    magiCents: niitMagiCents,
  } = calculateNetInvestmentIncomeTax(input, params, math, {
    ...values,
    taxableInterestCents,
    ordinaryDividendsCents,
    allowableCapitalGainLossCents,
    traderMtmNetOrdinaryGainLossCents: sources.traderMtm?.netOrdinaryGainLossCents ?? 0,
  });

  const additionalMedicare = calculateAdditionalMedicare(input.w2s, sources.seNetEarningsCents, params, math);
  const { additionalMedicareWithheldCents } = additionalMedicare;
  let additionalMedicareWageTaxCents = additionalMedicare.wageTaxCents;
  let additionalMedicareSeTaxCents = additionalMedicare.selfEmploymentTaxCents;
  const additionalMedicareRrtaTaxCents = additionalMedicare.rrtaTaxCents;
  let additionalMedicareTaxCents = additionalMedicare.additionalMedicareTaxCents;
  const { form4137, form8919 } = calculateForms4137And8919(input, params, math);
  const extraMedicareWagesCents = sumSafeCents([form4137?.medicareTaxableTipsCents ?? 0, form8919?.totalWagesCents ?? 0]);
  if (extraMedicareWagesCents > 0) {
    const combinedMedicareWagesCents = sumSafeCents([additionalMedicare.medicareWagesCents, extraMedicareWagesCents]);
    const thresholdCents = params.federal.additionalMedicareThresholdCents;
    const rate = params.federal.additionalMedicareRate;
    additionalMedicareWageTaxCents = math.applyRate(Math.max(0, sumSafeCents([combinedMedicareWagesCents, -thresholdCents])), rate);
    const remainingThresholdCents = Math.max(0, sumSafeCents([thresholdCents, -combinedMedicareWagesCents]));
    additionalMedicareSeTaxCents = math.applyRate(Math.max(0, sumSafeCents([sources.seNetEarningsCents, -remainingThresholdCents])), rate);
    additionalMedicareTaxCents = sumSafeCents([
      additionalMedicareWageTaxCents,
      additionalMedicareSeTaxCents,
      additionalMedicareRrtaTaxCents,
    ]);
  }
  const form2555AddBackCents = resolveForm2555NiitMagi(input, math).netAddBackCents;
  const generalIncome = form1116GeneralIncome(input, params, math, form2555AddBackCents);
  const resolvedCredit = resolveForeignTaxCredit(
    input,
    {
      foreignTaxPaidCents: sources.foreignTaxCreditCents,
      priorCarryforwardCents: line(input.priorForeignTaxCreditCarryforwardCents),
      totalIncomeCents,
      worldwideGrossIncomeCents: sumSafeCents([values.form1116Gross.grossIncomeCents, form2555AddBackCents]),
      deductionCents,
      taxableIncomeBeforeFloorCents,
      seniorDeductionCents: obbbDeductions?.seniorDeductionCents ?? 0,
      netCapitalGainCents,
      unrecapturedSection1250GainCents,
      rate28GainCents,
      scheduleDLine10Cents,
      incomeTaxCents,
      ltcgBrackets: params.federal.ltcgBrackets,
      ...(generalIncome && { generalIncome }),
    },
    math,
    params,
  );
  const foreignCredit = {
    ...resolvedCredit,
    warnings: [
      ...resolvedCredit.warnings,
      ...form1116PartOneWarnings(input, values.form1116Gross, resolvedCredit, values.form1116Itemized),
    ],
  };
  const {
    form1116,
    form1116General,
    form1116ForeignBranch,
    form1116Section951a,
    form1116Baskets,
    carryforwardOutCents: foreignTaxCreditCarryforwardOutCents,
  } = foreignCredit;
  const regularForeignCreditCents = foreignCredit.regularCreditCents;
  const regularTaxAfterForeignCreditCents = sumSafeCents([incomeTaxCents, -regularForeignCreditCents]);
  const amtRegularTaxAfterForeignCreditCents = sumSafeCents([
    values.preScheduleJIncomeTaxCents ?? incomeTaxCents,
    -regularForeignCreditCents,
  ]);
  const scheduleH = input.scheduleH ? calculateScheduleH(input.scheduleH, params, math) : undefined;
  const form1099Q = calculateForm1099Qs(input.form1099Qs, params, math, input.iraDeduction).result;
  const includedW2s = params.includesSpouseWages ? input.w2s : input.w2s.filter((w2) => w2.owner !== "spouse");
  const uncollectedFicaTaxCents = math.line(uncollectedFicaBox12Cents(includedW2s));
  const otherTaxesCents = sumSafeCents([
    scheduleH?.totalTaxCents ?? 0,
    form1099Q?.totalAdditionalTaxCents ?? 0,
    form4137?.totalTaxCents ?? 0,
    form8919?.totalTaxCents ?? 0,
    uncollectedFicaTaxCents,
  ]);
  const otherTaxesSection = {
    otherTaxesCents,
    uncollectedFicaTaxCents,
    niitMagiCents,
    niitCents,
    additionalMedicareTaxCents,
    additionalMedicareSeTaxCents,
    additionalMedicareWageAndRrtaTaxCents: sumSafeCents([additionalMedicareWageTaxCents, additionalMedicareRrtaTaxCents]),
    additionalMedicareWithheldCents,
    foreignTaxCreditCents: regularForeignCreditCents,
    foreignTaxCreditCarryforwardOutCents,
    ...(form1116 && { form1116 }),
    ...(form1116General && { form1116General }),
    ...(form1116ForeignBranch && { form1116ForeignBranch }),
    ...(form1116Section951a && { form1116Section951a }),
    ...(form1116Baskets && { form1116Baskets }),
    ...(scheduleH && { scheduleH }),
    ...(form1099Q && { form1099Q }),
    ...(form4137 && { form4137 }),
    ...(form8919 && { form8919 }),
  };

  return {
    otherTaxesSection,
    netInvestmentIncomeCents,
    niitMagiCents,
    niitCents,
    additionalMedicareTaxCents,
    additionalMedicareWithheldCents,
    additionalMedicareWageTaxCents,
    additionalMedicareSeTaxCents,
    foreignCredit,
    form1116,
    form1116General,
    form1116ForeignBranch,
    form1116Section951a,
    form1116Baskets,
    foreignTaxCreditCarryforwardOutCents,
    regularForeignCreditCents,
    regularTaxAfterForeignCreditCents,
    amtRegularTaxAfterForeignCreditCents,
  };
}
