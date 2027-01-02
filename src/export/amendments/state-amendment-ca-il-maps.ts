import { roundToWholeDollarsCents as round, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import { type ResolvedFilingStatus, resolveCheckboxStatus } from "../states/state-checkbox-maps.js";
import {
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "../states/state-field-map-kit.js";
import { mapCa540Fields } from "../states/state-field-maps.js";
import { type OfficialAmendedFormEntry, reconcilePairs } from "./state-amendment-verify.js";

export const CA_SCHX_FIELDS = {
  amountOwedAmended: "Sch X Form 1003",
  priorOverpayment: "Sch X Form 1004",
  line3Total: "Sch X Form 1005",
  refundAmended: "Sch X Form 1006",
  priorPaid: "Sch X Form 1007",
  line6Total: "Sch X Form 1008",
  additionalOwed: "Sch X Form 1009",
  penalties: "Sch X Form 1010",
  interest: "Sch X Form 1011",
  totalPenaltiesInterest: "Sch X Form 1012",
  refundSubtotal: "Sch X Form 1013",
  appliedToNextYear: "Sch X Form 1014",
  additionalRefund: "Sch X Form 1015",
  reasonErrorCheckbox: "Sch X Form 1021 CB",
  reasonCreditCheckbox: "Sch X Form 1022 CB",
  reasonOtherCheckbox: "Sch X Form 1027 CB",
  explanation: "Sch X Form 1028",
} as const;

export const CA_540_AMENDED_CHECKBOX = "540_form_1001 CB";

const CA_SCHX_FIELDS_2026 = {
  ...CA_SCHX_FIELDS,
  amountOwedAmended: "Sch X Form 1003_AMT12",
  priorOverpayment: "Sch X Form 1004_AMT12",
  line3Total: "Sch X Form 1005_AMT12",
  refundAmended: "Sch X Form 1006_AMT12",
  priorPaid: "Sch X Form 1007_AMT12",
  line6Total: "Sch X Form 1008_AMT12",
  additionalOwed: "Sch X Form 1009_AMT12",
  penalties: "Sch X Form 1010_AMT12",
  interest: "Sch X Form 1011_AMT12",
  totalPenaltiesInterest: "Sch X Form 1012_AMT12",
  refundSubtotal: "Sch X Form 1013_AMT12",
  appliedToNextYear: "Sch X Form 1014_AMT12",
  additionalRefund: "Sch X Form 1015_AMT12",
} as const;

export const caSchXFieldsForYear = (taxYear: number) => (taxYear >= 2026 ? CA_SCHX_FIELDS_2026 : CA_SCHX_FIELDS);

export const IL_1040X_FIELDS = {
  filingStatus: "filing status",
  dependentYou: "dependent_you",
  dependentSpouse: "dependent_spouse",
  residency: "residency",
  age65You: "10b-you",
  age65Spouse: "10b-spouse",
  blindYou: "10c-you",
  blindSpouse: "10c-spouse",
  federalAgi: "Corrected federally adjusted gross income",
  taxExemptInterest: "Corrected federally tax-exempt",
  otherAdditions: "Corrected other additions",
  totalIncome: "Corrected other income",
  retirementSubtraction: "Corrected Social Security benefits",
  ilRefundSubtraction: "Corrected Illinois Income Tax",
  otherSubtractions: "Corrected other subtractions",
  totalSubtractions: "Corrected total subtractions",
  baseIncome: "Corrected Illinois base income",
  exemptionAllowance: "Corrected exemption allowance",
  netIncome: "Corrected Illinois net income",
  residentsTaxCalc: "Corrected residents calculation",
  recaptureTax: "Corrected recapture of investment tax credits",
  incomeTax: "Corrected income tax",
  creditSchCr: "Corrected credit from Schedule CR",
  creditSchIcr: "Corrected Schedule ICR",
  nonrefundableCredits: "Corrected nonrefundable credits",
  taxAfterCredits: "Corrected tax after nonrefundable credits",
  useTax: "Corrected use tax",
  totalTax: "Corrected total tax",
  totalTaxLine24: "Correted total tax from Line 23",
  withholding: "Corrected Illinois Income Tax withheld",
  estimatedPayments: "Corrected estimated payments",
  ptetCredit: "Corrected pass-through entity tax credit",
  eitc: "Corrected Earned Income Tax Credit",
  childTaxCredit: "Corrected Child Tax credit from Schedule IL-E/EITC",
  priorPaid: "Corrected total amount paid",
  totalPayments: "Corrected total payments and refundable credit",
  adjustedOverpayment: "Correct if Line 32 is greater",
  adjustedUnderpayment: "Corrected if Line 24 is greater",
  priorOverpayment: "Corrected overpayment, if any, as shown",
  overpayment: "Corrected overpayment",
  refund: "Corrected amount from Line 36",
  appliedToNextYear: "Corrected Subtract Line 38",
  amountOwed: "Corrected amount you owe",
  reasonFederal: "reason for change",
  reasonState: "reason for change - 3",
  filedFederal1040X: "did you file form 1040x or 1045",
  explanation: "step11Dexplain",
} as const;

const IL_1040X_FILING_STATUS: Record<ResolvedFilingStatus, string> = {
  single: "single",
  mfj: "married#20filing#20jointly",
  mfs: "married#20filing#20separately",
  hoh: "head#20of#20household",
  qss: "widowed",
};

const w = wholeDollarDigits;

export function mapCa540AmendedFields(
  input: TaxReturnInputDraft,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
): FormFieldValues {
  const base = mapCa540Fields(input, afterState, after);
  return { ...base, checkboxes: { ...base.checkboxes, [CA_540_AMENDED_CHECKBOX]: true } };
}

export function mapCaSchXFields(
  afterState: StateReturnResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
  taxYear = 2025,
): FormFieldValues {
  const F = caSchXFieldsForYear(taxYear);
  const settlement = stateReport.settlement;
  const line1 = afterState.amountOwedCents;
  const line2 = settlement?.priorOverpaymentCents ?? 0;
  const line3 = sumSafeCents([line1, line2]);
  const line4 = afterState.refundCents;
  const line5 = settlement?.priorPaidCents ?? 0;
  const line6 = sumSafeCents([line4, line5]);
  const line7 = Math.max(0, sumSafeCents([line3, -line6]));
  const line9 = Math.max(0, sumSafeCents([line6, -line3]));
  const isCredit = report.explanation.includes("Correction category: credits");
  const isOther = report.explanation.includes("Correction category: other");
  return {
    text: {
      [F.amountOwedAmended]: w(line1),
      [F.priorOverpayment]: w(line2),
      [F.line3Total]: w(line3),
      [F.refundAmended]: w(line4),
      [F.priorPaid]: w(line5),
      [F.line6Total]: w(line6),
      [F.additionalOwed]: w(line7),
      [F.penalties]: "0",
      [F.interest]: "0",
      [F.totalPenaltiesInterest]: "0",
      [F.refundSubtotal]: w(line9),
      [F.appliedToNextYear]: "0",
      [F.additionalRefund]: w(line9),
      [F.explanation]: report.explanation.slice(0, 320),
    },
    checkboxes: { [F.reasonErrorCheckbox]: !isCredit && !isOther, [F.reasonCreditCheckbox]: isCredit, [F.reasonOtherCheckbox]: isOther },
    warnings: [],
  };
}

export function planCaSchXEntry(
  taxYear: number,
  afterState: StateReturnResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
): OfficialAmendedFormEntry {
  const F = caSchXFieldsForYear(taxYear);
  const values = mapCaSchXFields(afterState, stateReport, report, taxYear);
  return {
    templateKey: "ca_schx",
    label: "CA Schedule X",
    values,
    pageIndices: [0],
    reconcileFields: reconcilePairs(values, [
      F.amountOwedAmended,
      F.priorOverpayment,
      ...(taxYear >= 2026 ? [F.refundAmended] : []),
      F.priorPaid,
      F.additionalOwed,
      ...(taxYear >= 2026 ? [F.refundSubtotal] : []),
      F.additionalRefund,
    ]),
    ...(taxYear >= 2026
      ? {
          reconcileLineSums: [
            {
              label: "Line 3 = Lines 1 + 2",
              left: [{ field: F.line3Total }],
              right: [{ field: F.amountOwedAmended }, { field: F.priorOverpayment }],
              maxRoundingDiffDollars: 1,
            },
            {
              label: "Line 6 = Lines 4 + 5",
              left: [{ field: F.line6Total }],
              right: [{ field: F.refundAmended }, { field: F.priorPaid }],
              maxRoundingDiffDollars: 1,
            },
          ],
        }
      : {}),
  };
}

export function mapIl1040XFields(
  input: TaxReturnInputDraft,
  _beforeState: StateReturnResult,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
): FormFieldValues {
  const F = IL_1040X_FIELDS;
  const settlement = stateReport.settlement;
  const fedAgi = after.federal.agiCents;
  const additions = stateLineCents(afterState, "3") ?? Math.max(0, sumSafeCents([stateLineCents(afterState, "9") ?? fedAgi, -fedAgi]));
  const totalIncome = stateLineCents(afterState, "4") ?? sumSafeCents([fedAgi, additions]);
  const baseIncome = stateLineCents(afterState, "9") ?? fedAgi;
  const retirementSubtraction = stateLineCents(afterState, "5") ?? 0;
  const totalSubtractions = Math.max(0, sumSafeCents([totalIncome, -baseIncome]));
  const otherSubtractions = Math.max(0, sumSafeCents([totalSubtractions, -retirementSubtraction]));
  const exemption = stateLineCents(afterState, "10") ?? Math.max(0, sumSafeCents([baseIncome, -afterState.taxableIncomeCents]));
  const ostc = otherStateCreditCentsOf(afterState);
  const nonrefLine18 = stateLineCents(afterState, "18") ?? 0;
  const totalNonrefCredits = sumSafeCents([nonrefLine18, ostc]);
  const useTax = stateLineCents(afterState, "21") ?? 0;
  const ptetApplied = ptetCreditAppliedCentsOf(afterState);
  const ptetTotal = round(ptetCreditTotalCentsOf(afterState));
  const grossTax =
    stateLineCents(afterState, "12") ??
    stateLineCents(afterState, "14") ??
    sumSafeCents([afterState.totalTaxCents, ptetApplied, totalNonrefCredits, -useTax]);
  const taxAfterCredits = round(Math.max(0, sumSafeCents([grossTax, -totalNonrefCredits])));
  const totalTax = sumSafeCents([taxAfterCredits, round(useTax)]);
  const withholding = round(sumSafeCents([afterState.withholdingCents, afterState.localWithholdingCents ?? 0]));
  const estimated = round(afterState.estimatedPaymentsCents);
  const eitc = round(stateLineCents(afterState, "29") ?? 0);
  const childTaxCredit = round(stateLineCents(afterState, "30") ?? 0);
  const priorPaid = round(settlement?.priorPaidCents ?? 0);
  const priorOverpayment = round(settlement?.priorOverpaymentCents ?? 0);
  const totalPayments = sumSafeCents([withholding, estimated, ptetTotal, eitc, childTaxCredit, priorPaid]);
  const line33 = Math.max(0, sumSafeCents([totalPayments, -totalTax]));
  const line34 = Math.max(0, sumSafeCents([totalTax, -totalPayments]));
  const line36 = Math.max(0, sumSafeCents([line33, -priorOverpayment]));
  const line39 = line33 > 0 ? Math.max(0, sumSafeCents([priorOverpayment, -line33])) : sumSafeCents([line34, priorOverpayment]);

  const text: Record<string, string> = {
    [F.federalAgi]: w(fedAgi),
    [F.taxExemptInterest]: "0",
    [F.otherAdditions]: w(additions),
    [F.totalIncome]: w(totalIncome),
    [F.retirementSubtraction]: w(retirementSubtraction),
    [F.ilRefundSubtraction]: "0",
    [F.otherSubtractions]: w(otherSubtractions),
    [F.totalSubtractions]: w(totalSubtractions),
    [F.baseIncome]: w(baseIncome),
    [F.exemptionAllowance]: w(exemption),
    [F.netIncome]: w(afterState.taxableIncomeCents),
    [F.residentsTaxCalc]: w(grossTax),
    [F.recaptureTax]: "0",
    [F.incomeTax]: w(grossTax),
    ...(ostc > 0 ? { [F.creditSchCr]: w(ostc) } : {}),
    ...(nonrefLine18 > 0 ? { [F.creditSchIcr]: w(nonrefLine18) } : {}),
    [F.nonrefundableCredits]: w(totalNonrefCredits),
    [F.taxAfterCredits]: w(taxAfterCredits),
    [F.useTax]: w(useTax),
    [F.totalTax]: w(totalTax),
    [F.totalTaxLine24]: w(totalTax),
    [F.withholding]: w(withholding),
    [F.estimatedPayments]: w(estimated),
    ...(ptetTotal > 0 ? { [F.ptetCredit]: w(ptetTotal) } : {}),
    ...(eitc > 0 ? { [F.eitc]: w(eitc) } : {}),
    ...(childTaxCredit > 0 ? { [F.childTaxCredit]: w(childTaxCredit) } : {}),
    [F.priorPaid]: w(priorPaid),
    [F.totalPayments]: w(totalPayments),
    [F.adjustedOverpayment]: w(line33),
    [F.adjustedUnderpayment]: w(line34),
    [F.priorOverpayment]: w(priorOverpayment),
    [F.overpayment]: w(line36),
    [F.refund]: w(line36),
    [F.appliedToNextYear]: "0",
    [F.amountOwed]: w(line39),
    [F.explanation]: report.explanation.slice(0, 320),
  };

  const status = resolveCheckboxStatus(input);
  const joint = status === "mfj";
  const federalChanged = report.rows.some((row) => row.changeCents !== 0);
  const checkboxes: Record<string, boolean | string> = {
    [F.filingStatus]: IL_1040X_FILING_STATUS[status],
    [F.dependentYou]: input.primaryClaimable === true,
    [F.dependentSpouse]: joint && input.spouseClaimable === true,
    [F.residency]: false,
    [F.age65You]: (input.primaryAge ?? 0) >= 65 || input.obbbDeductions?.primaryAge65OrOlder === true,
    [F.age65Spouse]: joint && ((input.spouseAge ?? 0) >= 65 || input.obbbDeductions?.spouseAge65OrOlder === true),
    [F.blindYou]: input.primaryBlind === true,
    [F.blindSpouse]: joint && input.spouseBlind === true,
    [F.reasonFederal]: federalChanged,
    [F.reasonState]: !federalChanged,
  };
  const radios: Record<string, RadioFieldValue> = { [F.filedFederal1040X]: federalChanged ? "Yes" : "yes" };

  return { text, checkboxes, radios, warnings: [] };
}
