import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { apportionedCentsByRatio, apportionmentRatioOf, formatRatio4, stateLineCents } from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function splitMoney(cents: number): readonly [string, string] {
  const magnitude = Math.abs(cents);
  const dollars = Math.trunc(magnitude / 100);
  const dollarsText = cents < 0 ? `-${dollars}` : String(dollars);
  return [dollarsText, String(magnitude % 100).padStart(2, "0")];
}

function riCentsField(dollarsField: string): string {
  if (dollarsField === "topmostSubform[0].Page1[0].RITaxafterFederalCredit[0]") {
    return "topmostSubform[0].Page1[0].RITaxAfterFederalCredit-00[0]";
  }
  const index = dollarsField.lastIndexOf("[0]");
  return `${dollarsField.slice(0, index)}-00[0]`;
}

function setRiMoney(text: Record<string, string>, dollarsField: string, cents: number): void {
  const [dollars, centsPart] = splitMoney(cents);
  text[dollarsField] = dollars;
  text[riCentsField(dollarsField)] = centsPart;
}

export const RI_1040NR_FIELDS = {
  singleCheckbox: "topmostSubform[0].Page1[0].StateFilingStatus_S[0]",
  jointCheckbox: "topmostSubform[0].Page1[0].StateFilingStatus_J[0]",
  separateCheckbox: "topmostSubform[0].Page1[0].StateFilingStatus_M[0]",
  headCheckbox: "topmostSubform[0].Page1[0].StateFilingStatus_H[0]",
  qssCheckbox: "topmostSubform[0].Page1[0].StateFilingStatus_W[0]",
  allIncomeRiCheckbox: "topmostSubform[0].Page1[0].AllIncomeFromRI[0]",
  nonresidentCheckbox: "topmostSubform[0].Page1[0].NonresidentIncome[0]",
  partYearCheckbox: "topmostSubform[0].Page1[0].PartyearResident[0]",
  federalAgi: "topmostSubform[0].Page1[0].AGI[0]",
  netModifications: "topmostSubform[0].Page1[0].NetMods[0]",
  modifiedAgi: "topmostSubform[0].Page1[0].ModifiedFedAGI[0]",
  standardDeduction: "topmostSubform[0].Page1[0].RIStandardDeduction[0]",
  afterDeduction: "topmostSubform[0].Page1[0].FedAGIAfterDed[0]",
  exemptionCount: "topmostSubform[0].Page1[0].NumFedExemptions[0]",
  exemptionAmount: "topmostSubform[0].Page1[0].RIExemptionAmount[0]",
  taxableIncome: "topmostSubform[0].Page1[0].RITaxableIncome[0]",
  incomeTax: "topmostSubform[0].Page1[0].RIIncomeTax[0]",
  federalCredit9: "topmostSubform[0].Page1[0].RIFederalCredit[0]",
  taxAfterFederalCredit10: "topmostSubform[0].Page1[0].RITaxafterFederalCredit[0]",
  allocatedTax11: "topmostSubform[0].Page1[0].OtherRICredits[0]",
  otherRiCredits12: "topmostSubform[0].Page1[0].TotalRICredits[0]",
  taxAfterCredits13a: "topmostSubform[0].Page1[0].RIIncomeTaxAfterCredit[0]",
  recapture13b: "topmostSubform[0].Page1[0].RecaptureofPriorYear[0]",
  contributions14: "topmostSubform[0].Page1[0].RIContributions[0]",
  useTax15a: "topmostSubform[0].Page1[0].UseSalesTaxDue[0]",
  mandatePenalty15b: "topmostSubform[0].Page1[0].IndividualMandate[0]",
  totalTax16a: "topmostSubform[0].Page1[0].TotalRITax[0]",
  totalTax16b: "topmostSubform[0].Page2[0].TotalRITax[0]",
  withholding17a: "topmostSubform[0].Page2[0].RIWithholding[0]",
  estimatedPayments17b: "topmostSubform[0].Page2[0].EstimatedTaxPayments[0]",
  nonresidentWithholding17c: "topmostSubform[0].Page2[0].NonResidentWithholding[0]",
  eitc17d: "topmostSubform[0].Page2[0].RIEarnedIncomeCredit[0]",
  otherPayments17e: "topmostSubform[0].Page2[0].OtherPayments[0]",
  totalPayments17f: "topmostSubform[0].Page2[0].TotalPaymentsAndCredits[0]",
  previouslyIssued17g: "topmostSubform[0].Page2[0].PreviouslyIssuedRefunds[0]",
  netPayments17h: "topmostSubform[0].Page2[0].NetPayments[0]",
  amountDue18a: "topmostSubform[0].Page2[0].AmountDue[0]",
  underestimatingInterest18b: "topmostSubform[0].Page2[0].UnderestimatingInterestDue[0]",
  totalAmountDue18c: "topmostSubform[0].Page2[0].TotalAmountDue[0]",
  amountOverpaid19: "topmostSubform[0].Page2[0].AmountOverpaid[0]",
  refund20: "topmostSubform[0].Page2[0].AmountToBeRefunded[0]",
  appliedToNextYear21: "topmostSubform[0].Page2[0].AmountToBeApplied[0]",
  schEicFed35: "topmostSubform[0].Page3[0].FedEarnedIncCrdts[0]",
  schEicRi37: "topmostSubform[0].Page3[0].RIEarnedIncomeCredit[0]",
  schEicAllocationRatio38: "topmostSubform[0].Page3[0].RIAllocation[0]",
  schEicTotal39: "topmostSubform[0].Page3[0].RIEIC[0]",
  scheduleWTotal: "topmostSubform[0].Page4[0].TotalRIIncWthld-1[0]",
  scheduleWTotalCents: "topmostSubform[0].Page4[0].TotalRIIncWthld-1[1]",
  scheduleEYourselfCheckbox: "topmostSubform[0].Page5[0].CheckBox_Yourself[0]",
  scheduleESpouseCheckbox: "topmostSubform[0].Page5[0].CheckBox_Spouse[0]",
  scheduleESummary3Count: "topmostSubform[0].Page5[0].SummaryLine3[0]",
  scheduleESummary4aCount: "topmostSubform[0].Page5[0].SummaryLine4a[0]",
  scheduleESummary4bCount: "topmostSubform[0].Page5[0].SummaryLine4b[0]",
  scheduleESummary4cCount: "topmostSubform[0].Page5[0].SummaryLine4c[0]",
  scheduleESummary5Count: "topmostSubform[0].Page5[0].SummaryLine5[0]",
} as const;

export const RI_1040NR_CHECKBOXES: readonly string[] = [
  RI_1040NR_FIELDS.singleCheckbox,
  RI_1040NR_FIELDS.jointCheckbox,
  RI_1040NR_FIELDS.separateCheckbox,
  RI_1040NR_FIELDS.headCheckbox,
  RI_1040NR_FIELDS.qssCheckbox,
  RI_1040NR_FIELDS.allIncomeRiCheckbox,
  RI_1040NR_FIELDS.nonresidentCheckbox,
  RI_1040NR_FIELDS.partYearCheckbox,
  RI_1040NR_FIELDS.scheduleEYourselfCheckbox,
  RI_1040NR_FIELDS.scheduleESpouseCheckbox,
];

const RI_1040NR_MONEY_DOLLAR_FIELDS: readonly string[] = [
  RI_1040NR_FIELDS.federalAgi,
  RI_1040NR_FIELDS.netModifications,
  RI_1040NR_FIELDS.modifiedAgi,
  RI_1040NR_FIELDS.standardDeduction,
  RI_1040NR_FIELDS.afterDeduction,
  RI_1040NR_FIELDS.exemptionAmount,
  RI_1040NR_FIELDS.taxableIncome,
  RI_1040NR_FIELDS.incomeTax,
  RI_1040NR_FIELDS.federalCredit9,
  RI_1040NR_FIELDS.taxAfterFederalCredit10,
  RI_1040NR_FIELDS.allocatedTax11,
  RI_1040NR_FIELDS.otherRiCredits12,
  RI_1040NR_FIELDS.taxAfterCredits13a,
  RI_1040NR_FIELDS.recapture13b,
  RI_1040NR_FIELDS.contributions14,
  RI_1040NR_FIELDS.useTax15a,
  RI_1040NR_FIELDS.mandatePenalty15b,
  RI_1040NR_FIELDS.totalTax16a,
  RI_1040NR_FIELDS.totalTax16b,
  RI_1040NR_FIELDS.withholding17a,
  RI_1040NR_FIELDS.estimatedPayments17b,
  RI_1040NR_FIELDS.nonresidentWithholding17c,
  RI_1040NR_FIELDS.eitc17d,
  RI_1040NR_FIELDS.otherPayments17e,
  RI_1040NR_FIELDS.totalPayments17f,
  RI_1040NR_FIELDS.previouslyIssued17g,
  RI_1040NR_FIELDS.netPayments17h,
  RI_1040NR_FIELDS.amountDue18a,
  RI_1040NR_FIELDS.underestimatingInterest18b,
  RI_1040NR_FIELDS.totalAmountDue18c,
  RI_1040NR_FIELDS.amountOverpaid19,
  RI_1040NR_FIELDS.refund20,
  RI_1040NR_FIELDS.appliedToNextYear21,
  RI_1040NR_FIELDS.schEicFed35,
  RI_1040NR_FIELDS.schEicRi37,
  RI_1040NR_FIELDS.schEicTotal39,
];

export function ri1040nrTextFieldNames(): string[] {
  const moneySet = new Set(RI_1040NR_MONEY_DOLLAR_FIELDS);
  return Object.values(RI_1040NR_FIELDS)
    .filter((name) => !RI_1040NR_CHECKBOXES.includes(name))
    .flatMap((name) => (moneySet.has(name) ? [name, riCentsField(name)] : [name]));
}

export function riAllocatedAmounts(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency, taxYear?: number) {
  const ptet = ptetPaymentExportAmounts(s);
  const fedEic = r.federal.earnedIncomeCreditCents ?? 0;
  const eitcRate = taxYear !== undefined && taxYear <= 2023 ? 15 : 16;
  const schEicRi37 = mulRateHalfUp(fedEic, eitcRate, 100);
  const schEicTotal39 = apportionedCentsByRatio(schEicRi37, apportionmentRatioOf(s, residency));
  const applied = Math.max(0, sumSafeCents([schEicTotal39, -ptet.nonPtetRefundableCents]));
  return { fedEic, schEicRi37, schEicTotal39, applied, allocatedTax: sumSafeCents([ptet.prePtetTaxCents, applied]), ptet };
}

export function mapRi1040nrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = RI_1040NR_FIELDS;
  const joint = isJoint(input);
  const isPartYear = residency?.residency === "part_year";
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const { fedEic, schEicRi37, schEicTotal39, applied, allocatedTax, ptet } = riAllocatedAmounts(s, r, residency, input.taxYear);
  const fullTax = sumSafeCents([stateLineCents(s, "Full") ?? ptet.prePtetTaxCents, schEicRi37, -(stateLineCents(s, "FullExcess") ?? 0)]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([ptet.totalPaymentsCents, applied]);
  const deps = depCount(input);
  const filerBoxes = joint ? 2 : 1;
  const exemptionCount = filerBoxes + deps;
  const exemptionAmount = Math.min(Math.max(0, sumSafeCents([fedAgi, -fullTaxable])), 510_000 * exemptionCount);
  const deduction = Math.max(0, sumSafeCents([fedAgi, -fullTaxable, -exemptionAmount]));
  const afterDeduction = Math.max(0, sumSafeCents([fedAgi, -deduction]));
  const text: Record<string, string> = {};
  const money: ReadonlyArray<readonly [string, number]> = [
    [F.federalAgi, fedAgi],
    [F.netModifications, 0],
    [F.modifiedAgi, fedAgi],
    [F.standardDeduction, deduction],
    [F.afterDeduction, afterDeduction],
    [F.exemptionAmount, exemptionAmount],
    [F.taxableIncome, fullTaxable],
    [F.incomeTax, fullTax],
    [F.federalCredit9, 0],
    [F.taxAfterFederalCredit10, fullTax],
    [F.allocatedTax11, allocatedTax],
    [F.otherRiCredits12, 0],
    [F.taxAfterCredits13a, allocatedTax],
    [F.recapture13b, 0],
    [F.contributions14, 0],
    [F.useTax15a, 0],
    [F.mandatePenalty15b, 0],
    [F.totalTax16a, allocatedTax],
    [F.totalTax16b, allocatedTax],
    [F.withholding17a, withholding],
    [F.estimatedPayments17b, s.estimatedPaymentsCents],
    [F.nonresidentWithholding17c, 0],
    [F.eitc17d, schEicTotal39],
    [F.otherPayments17e, ptet.ptetTotalCents],
    [F.totalPayments17f, totalPayments],
    [F.previouslyIssued17g, 0],
    [F.netPayments17h, totalPayments],
    [F.amountDue18a, s.amountOwedCents],
    [F.underestimatingInterest18b, 0],
    [F.totalAmountDue18c, s.amountOwedCents],
    [F.amountOverpaid19, s.refundCents],
    [F.refund20, s.refundCents],
    [F.appliedToNextYear21, 0],
    [F.schEicFed35, fedEic],
    [F.schEicRi37, schEicRi37],
    [F.schEicTotal39, schEicTotal39],
  ];
  for (const [field, cents] of money) setRiMoney(text, field, cents);
  const [swDollars, swCents] = splitMoney(withholding);
  text[F.scheduleWTotal] = swDollars;
  text[F.scheduleWTotalCents] = swCents;
  text[F.schEicAllocationRatio38] = formatRatio4(ratio);
  text[F.exemptionCount] = String(exemptionCount);
  text[F.scheduleESummary3Count] = String(filerBoxes);
  text[F.scheduleESummary4aCount] = String(deps);
  text[F.scheduleESummary4bCount] = "0";
  text[F.scheduleESummary4cCount] = "0";
  text[F.scheduleESummary5Count] = String(exemptionCount);
  return {
    text,
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.jointCheckbox]: joint,
      [F.separateCheckbox]: input.filingStatus === "mfs",
      [F.headCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: isQss(input),
      [F.allIncomeRiCheckbox]: false,
      [F.nonresidentCheckbox]: !isPartYear,
      [F.partYearCheckbox]: isPartYear,
      [F.scheduleEYourselfCheckbox]: true,
      [F.scheduleESpouseCheckbox]: joint,
    },
    warnings:
      ptet.ptetTotalCents > 0
        ? [
            "RI_1040NR_PTET_ON_LINE_17E: Rhode Island pass-through entity tax credit is entered on Form RI-1040NR Line 17e (other payments) so Line 17f total payments and balance reconcile to pre-PTET tax on Line 16a/16b; verify Form RI-PTE before filing.",
          ]
        : [],
  };
}
