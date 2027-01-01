import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateFederalOtherTaxes, calculateNetInvestmentIncomeTax } from "../../src/tax/federal-other-taxes.ts";

const SECTION_AMOUNTS = [
  "otherTaxesCents", "uncollectedFicaTaxCents", "niitMagiCents", "niitCents", "additionalMedicareTaxCents", "additionalMedicareSeTaxCents",
  "additionalMedicareWageAndRrtaTaxCents", "additionalMedicareWithheldCents", "foreignTaxCreditCents",
];
const RETURN_AMOUNTS = [
  "netInvestmentIncomeCents", "additionalMedicareWageTaxCents", "regularTaxAfterForeignCreditCents", "amtRegularTaxAfterForeignCreditCents",
];

const pick = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key]]));

function scheduleTwo(c, params, math) {
  const { input, values } = c;
  const parsed = TaxReturnInputSchema.parse({ taxYear: c.year, filingStatus: c.status, roundingMode: c.mode, state: "none", ...input });
  const { traderMtm, taxableInterestCents, ordinaryDividendsCents, allowableCapitalGainLossCents, form4797OrdinaryLossCents, seNetEarningsCents, foreignTaxCreditCents } = values;
  const taxes = calculateFederalOtherTaxes(
    parsed,
    params,
    math,
    {
      traderMtm,
      taxableInterestCents,
      ordinaryDividendsCents,
      allowableCapitalGainLossCents,
      ...(form4797OrdinaryLossCents !== undefined && { form4797OrdinaryLossCents }),
      seNetEarningsCents,
      foreignTaxCreditCents,
    },
    {
      agiCents: values.agiCents,
      scheduleEOrdinaryIncomeCents: values.scheduleEOrdinaryIncomeCents,
      totalIncomeCents: 0,
      form1116Itemized: values.form1116Itemized,
      form1116Gross: { grossIncomeCents: values.grossCents ?? 0, businessDeductionsCents: 0, netOnlySources: [] },
      deductionCents: 0,
      taxableIncomeBeforeFloorCents: values.taxableIncomeBeforeFloorCents,
      obbbDeductions: values.seniorDeductionCents === undefined ? undefined : { seniorDeductionCents: values.seniorDeductionCents },
      capitalGainRates: { netCapitalGainCents: 0, unrecapturedSection1250GainCents: 0, rate28GainCents: 0, scheduleDLine10Cents: 0 },
      incomeTaxCents: values.incomeTaxCents,
      preScheduleJIncomeTaxCents: values.preScheduleJIncomeTaxCents,
    },
  );
  const section = taxes.otherTaxesSection;
  return {
    attached: Object.keys(section).filter((key) => typeof section[key] !== "number").sort(),
    ...pick(section, SECTION_AMOUNTS),
    ...pick(taxes, RETURN_AMOUNTS),
    form1116MortgageCents: section.form1116General?.line4aInterestCents ?? 0,
    form1116InvestmentCents: section.form1116General?.line4bInterestCents ?? 0,
    form1116Line18Cents: section.form1116General?.worldwideTaxableIncomeCents ?? 0,
    form1116GeneralGrossCents: section.form1116General?.grossForeignIncomeCents ?? 0,
    niitWarningCount: taxes.niitWarnings.length,
  };
}

export function run(c) {
  const params = taxParamsFor(c.year, c.status, c.survivingSpouse);
  const math = makeLineMath(c.mode);
  if (c.kind === "scheduleTwo") return scheduleTwo(c, params, math);
  return calculateNetInvestmentIncomeTax({ filingStatus: c.status, form1099Miscs: [], form1099Rs: [], ...c.input }, params, math, c.values);
}
