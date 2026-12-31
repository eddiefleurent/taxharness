import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { AL_FORM40_FIELDS, mapAlForm40Fields } from "./al-hi-field-maps.js";
import {
  alPyNrDeductionLines,
  laIt540bSourceAndDeduction,
  ok511NrDeductionLines,
  resolvePynrSourceIncomeRatio,
} from "./pynr-midwest-south-lines.js";
import {
  isoDateToMmDdYyyy,
  otherStateCreditCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits as w,
} from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

export const AL_40NR_FIELDS = {
  withholdingLine5a: "LINE5A",
  allWagesLine5b: "LINE5B",
  alWagesLine5c: "LINE5C",
  allTotalIncome7b: "LINE7B",
  alTotalIncome7c: "LINE7C",
  allAdjTotal9b: "LINE9B",
  alAdjTotal9c: "LINE9C",
  alPercentage10: "LINE10",
  allAgi12b: "LINE12B",
  alAgi12c: "LINE12C",
  deduction13: "LINE13",
  fedTaxDeduction14: "LINE14",
  personalExemption15: "LINE15",
  dependentExemption16: "LINE16",
  totalDeductions17: "LINE17",
  taxableIncome18: "LINE18",
  taxDue19: "LINE19",
  netTaxDue20: "LINE20",
  withholding21: "LINE21",
  estimated22: "LINE22",
  totalPayments26: "LINE26",
  adjustedTotalPayments28: "LINE28",
  amountOwed29: "LINE29",
  overpaid31: "LINE31",
  refund33: "LINE33",
  singleCheckbox: "S",
  mfjCheckbox: "MFJ",
  mfsCheckbox: "MFS",
  hofCheckbox: "HOF",
  itemizedCheckbox: "LINE13A",
  standardCheckbox: "LINE13B",
} as const;

export const LA_IT540B_FIELDS = {
  filingStatusCode: "FILSTA",
  federalAgi: "FEDAGI",
  laAgi: "LAAGI",
  ratioWhole: "LAAGI_FEDAGI",
  ratioDecimal: "LAAGI_FEDAGI DECIMAL",
  standardDeduction: "LASTDED",
  excessItemized: "EXCESS",
  allowableDeductions: "ALWDED",
  taxableIncome: "LANETINC",
  tax: "LATAX",
  liabilityAfterP1: "TLNRP1CRS",
  adjustedTax: "ADLATX",
  totalTax: "INUSTX",
  withholding: "TAXWTH",
  estimatedPayments: "ESTPAY",
  totalPayments: "TTLCR&PAY",
  overpayment: "OPYMNT",
  adjustedOverpayment: "ADJOPT",
  subtotal: "SUBTOT",
  refund: "REFUND",
  taxDue: "TAXDUE",
  balanceDue: "TTLDUE",
  age65PrimaryCheckbox: "EXM65A",
  age65SpouseCheckbox: "EXMBA",
  partYearCheckbox: "PartYear",
  nonresidentCheckbox: "Nonres",
} as const;

export const OK_511NR_FIELDS = {
  federalAgiB1: "511NR B 1",
  okSourceIncomeB6: "511NR B 6",
  federalAmountA7: "511NR A 7",
  line8: "511NR 8",
  line9: "511NR 9",
  line10: "511NR 10",
  exemptionCount11a: "511NR 11a",
  exemptions11: "511NR 11",
  totalDeductions12: "511NR 12",
  taxableIncome13: "511NR 13",
  taxTable14a: "511NR 14a",
  incomeTax14c: "511NR 14c",
  taxBase16: "511NR 16",
  pctOk17a: "511NR 17a",
  pctFed17b: "511NR 17b",
  taxPct17: "511NR 17",
  okIncomeTax18: "511NR 18",
  afterCredits21: "511NR 21",
  balance23: "511NR 23",
  withholding24: "511NR 24",
  estimated25: "511NR 25",
  payments31: "511NR 31",
  totalPayments33: "511NR 33",
  overpayment34: "511NR 34",
  refund38: "511NR 38",
  taxDue39: "511NR 39",
  totalDue43: "511NR 43",
  filingStatusCheckbox: "Filing Status",
  residencyStatusCheckbox: "Residency Status",
  partYearFrom: "Part Year From",
  partYearTo: "Part Year To",
  age65PrimaryCheckbox: "65 Yourself?",
  age65SpouseCheckbox: "65 Spouse?",
} as const;

const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;

export function mapAlForm40FieldsPy(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapAlForm40Fields(input, s, r);
  const F = AL_FORM40_FIELDS;
  const al = alPyNrDeductionLines(input, s, r, residency, true);
  const totalAdjustments = sumSafeCents([r.federal.agiCents, -al.alIncome]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const ptet = ptetPaymentExportAmounts(s);
  const ostc = otherStateCreditCentsOf(s);
  const grossTax17 = sumSafeCents([ptet.prePtetTaxCents, ostc]);
  const refundable = sumSafeCents([ptet.nonPtetRefundableCents, ptet.ptetTotalCents]);
  const overpaid = Math.max(0, sumSafeCents([ptet.totalPaymentsCents, -ptet.prePtetTaxCents]));
  const begDate = isoDateToMmDdYyyy(residency?.startDate);
  const endDate = isoDateToMmDdYyyy(residency?.endDate);
  return {
    ...base,
    text: {
      ...base.text,
      [F.totalAdjustments]: w(totalAdjustments),
      [F.alAgi]: w(al.alIncome),
      [F.deduction]: w(al.deduction),
      [F.fedTaxDeduction]: w(al.fedTaxDeduction),
      [F.personalExemption]: w(al.personalExemption),
      [F.dependentExemption]: w(al.dependentExemption),
      [F.totalDeductions]: w(al.totalDeductions),
      [F.taxableIncome]: w(s.taxableIncomeCents),
      [F.taxLine17]: w(grossTax17),
      [F.netTaxDue]: w(ptet.prePtetTaxCents),
      [F.totalTaxLiability]: w(ptet.prePtetTaxCents),
      [F.withholding5a]: w(withholding),
      [F.withholdingTotal]: w(withholding),
      [F.estimatedPayments]: w(s.estimatedPaymentsCents),
      [F.refundableCredits]: w(refundable),
      [F.totalPayments]: w(ptet.totalPaymentsCents),
      [F.adjustedTotalPayments]: w(ptet.totalPaymentsCents),
      [F.amountOwed]: w(s.amountOwedCents),
      [F.overpaid]: w(overpaid),
      [F.refund]: w(s.refundCents),
      ...(begDate ? { PRTYRBEGDATE: begDate } : {}),
      ...(endDate ? { PRTYRENDDTE: endDate } : {}),
    },
    checkboxes: {
      ...base.checkboxes,
      [F.itemizedCheckbox]: al.itemized,
      [F.standardCheckbox]: !al.itemized,
      [F.fullYearResidentCheckbox]: false,
      CHKPRTYRRES: true,
    },
  };
}

export function mapAl40NrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = AL_40NR_FIELDS;
  const joint = isJoint(input);
  const al = alPyNrDeductionLines(input, s, r, residency, false);
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const ptet = ptetPaymentExportAmounts(s);
  const overpaid = Math.max(0, sumSafeCents([ptet.totalPaymentsCents, -ptet.prePtetTaxCents]));
  return {
    text: {
      [F.withholdingLine5a]: w(withholding),
      [F.allWagesLine5b]: w(r.federal.agiCents),
      [F.alWagesLine5c]: w(al.alIncome),
      [F.allTotalIncome7b]: w(r.federal.agiCents),
      [F.alTotalIncome7c]: w(al.alIncome),
      [F.allAdjTotal9b]: w(r.federal.agiCents),
      [F.alAdjTotal9c]: w(al.alIncome),
      [F.alPercentage10]: (ratio * 100).toFixed(2),
      [F.allAgi12b]: w(r.federal.agiCents),
      [F.alAgi12c]: w(al.alIncome),
      [F.deduction13]: w(al.deduction),
      [F.fedTaxDeduction14]: w(al.fedTaxDeduction),
      [F.personalExemption15]: w(al.personalExemption),
      [F.dependentExemption16]: w(al.dependentExemption),
      [F.totalDeductions17]: w(al.totalDeductions),
      [F.taxableIncome18]: w(s.taxableIncomeCents),
      [F.taxDue19]: w(ptet.prePtetTaxCents),
      [F.netTaxDue20]: w(ptet.prePtetTaxCents),
      [F.withholding21]: w(withholding),
      [F.estimated22]: w(s.estimatedPaymentsCents),
      [F.totalPayments26]: w(ptet.totalPaymentsCents),
      [F.adjustedTotalPayments28]: w(ptet.totalPaymentsCents),
      [F.amountOwed29]: w(s.amountOwedCents),
      [F.overpaid31]: w(overpaid),
      [F.refund33]: w(s.refundCents),
    },
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.mfjCheckbox]: joint,
      [F.mfsCheckbox]: input.filingStatus === "mfs",
      [F.hofCheckbox]: input.filingStatus === "hoh" || (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true),
      [F.itemizedCheckbox]: al.itemized,
      [F.standardCheckbox]: !al.itemized,
    },
    warnings:
      ptet.ptetTotalCents > 0
        ? [
            `AL_40NR_PTET_BUNDLED: Alabama Electing Pass-Through Entity credit of $${w(ptet.ptetTotalCents)} is included in Line 26 total payments on this Form 40NR PDF export; enter it on Line 25 refundable credits (Schedule EPT) before filing.`,
          ]
        : [],
  };
}

export function mapLaIt540BFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = LA_IT540B_FIELDS;
  const joint = isJoint(input);
  const qss = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const statusCode = qss ? "5" : joint ? "2" : input.filingStatus === "mfs" ? "3" : input.filingStatus === "hoh" ? "4" : "1";
  const isPartYear = residency?.residency === "part_year";
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const { laSource, standardDeduction, excessItemized, allowableDeductions } = laIt540bSourceAndDeduction(s, r, residency);
  const pctScaled = Math.floor(ratio * 10000);
  const ratioWhole = String(Math.floor(pctScaled / 100));
  const ratioDecimal = String(pctScaled % 100).padStart(2, "0");
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]);
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -s.totalTaxCents]));
  return {
    text: {
      [F.filingStatusCode]: statusCode,
      [F.federalAgi]: w(r.federal.agiCents),
      [F.laAgi]: w(laSource),
      [F.ratioWhole]: ratioWhole,
      [F.ratioDecimal]: ratioDecimal,
      [F.standardDeduction]: w(standardDeduction),
      [F.excessItemized]: w(excessItemized),
      [F.allowableDeductions]: w(allowableDeductions),
      [F.taxableIncome]: w(s.taxableIncomeCents),
      [F.tax]: w(s.totalTaxCents),
      [F.liabilityAfterP1]: w(s.totalTaxCents),
      [F.adjustedTax]: w(s.totalTaxCents),
      [F.totalTax]: w(s.totalTaxCents),
      [F.withholding]: w(withholding),
      [F.estimatedPayments]: w(s.estimatedPaymentsCents),
      [F.totalPayments]: w(totalPayments),
      [F.overpayment]: w(overpayment),
      [F.adjustedOverpayment]: w(overpayment),
      [F.subtotal]: w(overpayment),
      [F.refund]: w(s.refundCents),
      [F.taxDue]: w(s.amountOwedCents),
      [F.balanceDue]: w(s.amountOwedCents),
    },
    checkboxes: {
      [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
      [F.partYearCheckbox]: isPartYear,
      [F.nonresidentCheckbox]: !isPartYear,
    },
    warnings: [],
  };
}

export function mapOk511NrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = OK_511NR_FIELDS;
  const joint = isJoint(input);
  const qss = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const statusExport = qss
    ? "Widower"
    : joint
      ? "Married#20Joint"
      : input.filingStatus === "mfs"
        ? "Married#20Separate"
        : input.filingStatus === "hoh"
          ? "HoH"
          : "Single";
  const isPartYear = residency?.residency === "part_year";
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const okSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? Math.round(r.federal.agiCents * ratio);
  const ok = ok511NrDeductionLines(input, s, r);
  const subtractions = Math.max(0, sumSafeCents([r.federal.agiCents, stateAdditionsCentsOf(s), -ok.okAgi]));
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]);
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -s.totalTaxCents]));
  return {
    text: {
      [F.federalAgiB1]: w(r.federal.agiCents),
      [F.okSourceIncomeB6]: w(okSource),
      [F.federalAmountA7]: w(ok.okAgi),
      [F.line8]: w(0),
      [F.line9]: w(ok.okAgi),
      [F.line10]: w(ok.deduction),
      [F.exemptionCount11a]: String(ok.exemptionCount),
      [F.exemptions11]: w(ok.exemptions),
      [F.totalDeductions12]: w(ok.totalDeductions),
      [F.taxableIncome13]: w(ok.fullTaxable),
      [F.taxTable14a]: w(fullTax),
      [F.incomeTax14c]: w(fullTax),
      [F.taxBase16]: w(fullTax),
      [F.pctOk17a]: w(okSource),
      [F.pctFed17b]: w(ok.okAgi),
      [F.taxPct17]: (ratio * 100).toFixed(2),
      [F.okIncomeTax18]: w(s.totalTaxCents),
      [F.afterCredits21]: w(s.totalTaxCents),
      [F.balance23]: w(s.totalTaxCents),
      [F.withholding24]: w(withholding),
      [F.estimated25]: w(s.estimatedPaymentsCents),
      [F.payments31]: w(totalPayments),
      [F.totalPayments33]: w(totalPayments),
      [F.overpayment34]: w(overpayment),
      [F.refund38]: w(s.refundCents),
      [F.taxDue39]: w(s.amountOwedCents),
      [F.totalDue43]: w(s.amountOwedCents),
      ...(isPartYear && residency?.startDate ? { [F.partYearFrom]: residency.startDate } : {}),
      ...(isPartYear && residency?.endDate ? { [F.partYearTo]: residency.endDate } : {}),
    },
    checkboxes: {
      [F.filingStatusCheckbox]: statusExport,
      [F.residencyStatusCheckbox]: isPartYear ? "partyear" : "noresident",
      [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
    },
    warnings:
      subtractions > 0
        ? [
            `OK_511NR_SUBTRACTIONS_LINE_5: Enter Oklahoma subtractions of $${w(subtractions)} in the federal column of Line 5 and on Schedule 511-NR-B; Lines 7, 9 and 17 of this PDF export already use income after them.`,
          ]
        : [],
  };
}
