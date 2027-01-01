import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { schedule8812Exclusions } from "../../src/tax/dependent-credits-special.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { calculateFederalIncomeSources } from "../../src/tax/federal-income-sources.ts";
import { calculateForm4952, investmentCapitalGains } from "../../src/tax/form-4952.ts";
import { calculateForm8396CurrentYear, finalizeForm8396Credit } from "../../src/tax/form-8396.ts";
import { k1ScheduleSeCents } from "../../src/tax/k1-self-employment.ts";
import { nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "../../src/tax/obbb-deductions.ts";
import { evaluateNolForAdjustedIncome } from "../../src/tax/pre-nol-deductions.ts";
import { allocateCentsByBigIntWeights } from "../../src/tax/qbi-shared-deductions.ts";

function mortgageCredit(c, math) {
  const input = {
    mortgageInterestPaidCents: c.interest, certificateCreditRatePercent: c.rate, ownershipSharePercent: c.share,
    carryforwardFromThreeYearsAgoCents: c.three, carryforwardFromTwoYearsAgoCents: c.two, carryforwardFromOneYearAgoCents: c.one,
  };
  const currentYear = calculateForm8396CurrentYear(input, taxParamsFor(2025, "single"), math);
  const evaluation = finalizeForm8396Credit(
    c.missing === "form" ? undefined : input, c.missing === "currentYear" ? undefined : currentYear, c.limit, math,
  );
  if (!evaluation) return { creditCents: null };
  const { result, warnings } = evaluation;
  return { ...result, warnings: warnings.map((w) => w.code) };
}

function childCreditExclusions(c, math) {
  const facts = { dependents: [], puertoRicoExcludedIncomeCents: c.puertoRico, form2555ExclusionCents: c.form2555, form4563ExclusionCents: c.form4563 };
  return schedule8812Exclusions(facts, math, c.section911, c.territory);
}

function scheduleOneALines({ total, parts }) {
  const obbbDeductions = parts && {
    tipsDeductionCents: parts.tips, overtimeDeductionCents: parts.overtime, autoLoanInterestDeductionCents: parts.auto,
    seniorDeductionCents: parts.senior, nonItemizerCharitableDeductionCents: parts.charity,
  };
  const federal = { obbbDeductionsCents: total, obbbDeductions };
  return { charitableCents: nonItemizerCharitableDeductionCents(federal), scheduleOneACents: scheduleOneADeductionsCents(federal) };
}

function investmentGains({ combined, longTerm, scheduleD, homeSale, conversion, form6252, form8824 }, math) {
  const sources = {
    taxableInterestCents: 0, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0,
    combinedCapitalGainLossCents: combined,
    netLongTermGainLossCents: longTerm,
    ...(scheduleD && {
      scheduleD: {
        homeSaleShortTermGainCents: scheduleD.short,
        homeSaleTaxableGainCents: scheduleD.long,
        form4797Section1231GainLossCents: scheduleD.section1231,
      },
    }),
    ...(homeSale && { homeSale: { taxableShortTermGainCents: homeSale.short, taxableLongTermGainCents: homeSale.long } }),
    ...(conversion && {
      involuntaryConversion: {
        propertyType: conversion.type, recognizedGainCents: conversion.recognized, recognizedLongTermGainCents: conversion.recognizedLong,
      },
    }),
    ...(form6252 && {
      form6252: {
        propertyType: form6252.propertyType,
        recognizedShortTermGainCents: form6252.short,
        recognizedLongTermGainCents: form6252.long,
      },
    }),
    ...(form8824 && {
      form8824: {
        ...(form8824.propertyType !== undefined && { propertyType: form8824.propertyType }),
        recognizedShortTermGainCents: form8824.short,
        recognizedLongTermGainCents: form8824.long,
      },
    }),
  };
  const { warnings } = calculateForm4952({ investmentInterestExpenseCents: 1 }, sources, math);
  return {
    ...investmentCapitalGains(sources),
    unspecifiedPropertyTypeWarning: warnings.some((w) => w.code === "FORM_8824_PROPERTY_TYPE_UNSPECIFIED"),
  };
}

function preNolIncome(c, math) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025, filingStatus: c.status, roundingMode: c.mode, state: "none",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: c.wages, box2FedWithheldCents: 0 }],
    obbbDeductions: { qualifiedTipsCents: c.tips, qualifiedOvertimeCents: c.overtime },
    nolCarryforward: { pre2018CarryforwardCents: c.pre2018, post2017CarryforwardCents: c.post2017 },
  });
  const params = taxParamsFor(2025, c.status);
  const sources = calculateFederalIncomeSources(input, params, math);
  const { nolCarryforward: nol } = evaluateNolForAdjustedIncome(input, params, sources.wagesBeforeTipsCents, math, {
    sources,
    f8815: { taxableInterestCents: sources.taxableInterestCents, usTreasuryInterestCents: sources.usTreasuryInterestCents },
    adj: { form461: { excessBusinessLossCents: 0 } },
    specialLine16Extras: {},
    unmergedK1CharitableCashCents: 0,
  });
  if (!nol) return null;
  return {
    taxableIncomeBeforeNolCents: nol.taxableIncomeBeforeNolCents, pre2018AllowedCents: nol.pre2018AllowedCents,
    post2017AllowedCents: nol.post2017AllowedCents, schedule1Line8aCents: nol.schedule1Line8aCents, carryforwardOutCents: nol.carryforwardOutCents,
  };
}

function smallForeignTax(c) {
  const { federal } = calculateReturn({
    taxYear: 2025, filingStatus: c.status, roundingMode: c.mode, state: "none",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: c.wages, box2FedWithheldCents: 0 }],
    form1099Divs: [{ id: "d", payer: "Synthetic", box1aOrdinaryDividendsCents: c.dividends, box7ForeignTaxPaidCents: c.foreignTax }],
  });
  const { incomeTaxCents, foreignTaxCreditCents, totalTaxCents } = federal;
  return { incomeTaxCents, foreignTaxCreditCents, totalTaxCents };
}

function partnerEarnings(c) {
  const k1 = {
    form: c.form, limitedPartner: c.limited, selfEmploymentEarningsCents: c.reported, guaranteedPaymentsCents: c.guaranteed,
    guaranteedPaymentsServicesCents: c.services, guaranteedPaymentsCapitalCents: c.capital,
  };
  return k1ScheduleSeCents(k1, c.section179);
}

const KINDS = {
  mortgageCredit, childCreditExclusions, scheduleOneALines, investmentGains, preNolIncome, smallForeignTax, partnerEarnings,
  unitShares: (c) => allocateCentsByBigIntWeights(c.total, c.weights, c.unit, c.keys && [...c.keys]),
};

export function evalLineItemFlow(c) {
  return KINDS[c.kind](c, makeLineMath(c.mode));
}
