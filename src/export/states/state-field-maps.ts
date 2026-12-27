import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { ca540LinePairs } from "./ca540-line-map.js";
import { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
import { va760Checkboxes } from "./state-checkbox-maps.js";
import {
  apportionmentRatioOf,
  ca540ExportAmounts,
  ca540NrUseTaxAdjustment,
  ca540SettlementPairs,
  isoDateToMmDdDigits,
  mapStandard,
  muniAddbackCentsOf,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditCarryforwardCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  splitRatio4,
  stateAdditionsCentsOf,
  stateLineCents,
  statePaymentsTotal,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ca540NrRadios, ca540Radios, maForm1Radios, nj1040Radios } from "./state-radio-maps.js";

export { mapNcD400Fields, mapNcSchedulePnFields, NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS } from "./nc-field-maps.js";
export { NJ_1040_DIGIT_BOXES } from "./nj-1040-digit-boxes.js";
export {
  mapNyIt201Fields,
  mapNyIt203Fields,
  NY_IT201_FIELDS,
  NY_IT201_LOCAL_FIELDS,
  NY_IT201_STATE_LINE_FIELDS,
  NY_IT203_FIELDS,
  NY_IT203_LOCAL_FIELDS,
  NY_IT203_STATE_LINE_FIELDS,
} from "./ny-field-maps.js";

function setNjDigitBoxes(text: Record<string, string>, boxes: readonly string[], cents: number, mode: RoundingMode): void {
  const effective = Math.max(0, mode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);
  const digits = String(effective).padStart(3, "0");
  const count = Math.min(digits.length, boxes.length);
  for (let i = 0; i < count; i++) {
    const fieldName = boxes[boxes.length - 1 - i];
    const digit = digits[digits.length - 1 - i];
    if (fieldName === undefined || digit === undefined) continue;
    text[fieldName] = digit;
  }
}

export const CA_540_FIELDS = {
  federalAgi: "540_form_2019",
  taxableIncome: "540_form_2025",
  totalTax: "540_form_3010",
  useTax: "540_form_3019",
  paymentsBalance: "540_form_3023",
  useTaxBalance: "540_form_3024",
  paymentsAfterIsr: "540_form_3025",
  isrPenalty: "540_form_3022",
  isrBalance: "540_form_3026",
  withholding: "540_form_3011",
  estimatedPayments: "540_form_3012",
  calEitc: "540_form_3015",
  yctc: "540_form_3016",
  totalPayments: "540_form_3018",
  overpayment: "540_form_3027",
  taxDue: "540_form_4005",
  amountOwed: "540_form_5002",
  refund: "540_form_5007",
} as const;

export const CA_540NR_FIELDS = {
  federalAgi: "540NR_form_2005",
  totalTaxableIncome: "540NR_form_2011",
  caTaxableIncome: "540NR_form_2018",
  ratioWhole: "540NR_form_2022",
  ratioFrac: "540NR_form_2023",
  cdccCredit: "540NR_form_2030",
  line58CreditName: "540NR_form_3001",
  line58CreditCode: "540NR_form_3002",
  line58CreditAmount: "540NR_form_3003",
  line59CreditName: "540NR_form_3004",
  line59CreditCode: "540NR_form_3005",
  line59CreditAmount: "540NR_form_3006",
  rentersCredit: "540NR_form_3008",
  totalCredits: "540NR_form_3009",
  taxAfterCredits: "540NR_form_3010",
  totalTax: "540NR_form_3014",
  withholding: "540NR_form_3015",
  estimatedPayments: "540NR_form_3016",
  totalPayments: "540NR_form_3022",
  overpayment: "540NR_form_3027",
  taxDue: "540NR_form_4003",
  amountOwed: "540NR_form_5001",
  refund: "540NR_form_5007",
} as const;

export const VA_760_FIELDS = {
  federalAgi: "1. Federal Adjusted Gross Income",
  additions: "2. Additions",
  line3Subtotal: "3. Add Lines 1 and 2",
  stateRefund: "6. State Income tax refund or overpayment",
  vaAgi: "9. Virginia Adjusted Gross Income",
  taxableIncome: "15. Virginia Taxable income",
  netTax: "18. Net Amount of Tax",
  withholding: "19a Your Virginia Witholding",
  estimatedPayments: "20. Estimated Payments Made",
  priorYearApplied: "21. 2022 Overpayment applied to 2023",
  extensionPayments: "22. Extension Payments",
  creditLowIncome: "23. Tax Credit for Low Income or Earned Income",
  creditOtherState: "24. Credit for Taxes paid to another State",
  creditSchCr: "25. Credits from SCH CR",
  totalPayments: "26. Add Lines 19a Through 25",
  taxOwed: "27. Tax you owe",
  overpayment: "28. Overpayment",
  useTax: "33. Consumer's Use Tax",
  amountOwed: "35. Amount You Owe",
  refund: "36. Your Refund",
} as const;

export const MA_FORM1_FIELDS = {
  federalAgi: "b Total federal income from U.S. Form 1040, line 11a",
  rentPaid: "line 14a. Enter the total qualified rent paid in 2025 in the box",
  rentalDeduction: "line 14 rental deduction. line 14a divided by 2",
  taxableIncome: "line 21. Total Taxable 5.0% Income. Add lines 19 and 20",
  totalTax: "line 28. Total tax. Add lines 28a and 28b",
  limitedIncomeCredit: "line 29. Limited Income Credit (from worksheet)",
  otherStateCredit: "line 30. Income tax due to another state or jurisdiction (from worksheet). Not less than 0. Enclose Schedule OJC",
  taxAfterCredits: "line 32. Income Tax After Credits. Subtract total of lines 29 through 31 from line 28. Not less than 0",
  totalTaxLine37: "line 37. Income Tax After Credits, Contributions, Use Tax And Hc Penalty. Add lines 32 through 36",
  withholding: "Line 38. Total Massachusetts income tax withheld. Add lines 38a through 38c",
  estimatedPayments: "Line 40. 2025 Massachusetts estimated tax payments. Do not include line 39 amount",
  eitc: "line 43. line 43b multiplied by percentage in line 43c",
  childFamilyCredit: "line 46. child and family tax credit. multiply line 46a by line 46b",
  otherRefundableCredits: "line 47. Other refundable credits (from Schedule CMS)",
  totalRefundableCredits: "line 48. Total Refundable Credits. Add lines 43 through 47",
  totalPayments: "line 51. Total. Add lines 38 through 42 and lines 48 through 50",
  overpayment:
    "line 52. Overpayment. If line 37 is smaller than line 51, subtract line 37 from line 51. If line 37 is larger than line 51, go to line 55. If line 37 and line 51 are equal, enter 0 in line 54",
  refund: "line 54. This Is Your Refund. Subtract line 53 from line 52. Mail to: Massachusetts DOR, PO Box 7000, Boston, MA 02204",
  taxDue: "line 55. Tax Due. Subtract line 51 from line 37. Pay in full online at mass.gov/masstaxconnect",
} as const;

export function mapCa540Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = CA_540_FIELDS;
  const settlement = ca540SettlementPairs(s, ca540ExportAmounts(s), F);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: F.totalTax,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: [F.taxDue, F.amountOwed],
    },
    [...settlement, ...ca540LinePairs(input, s, settlement)],
  );
  mapped.radios = ca540Radios(input);
  const ptetCf = ptetCreditCarryforwardCentsOf(s);
  if (ptetCf > 0)
    mapped.warnings.push(`CA_PTET_CARRYFORWARD: $${wholeDollarDigits(ptetCf)} unused PTET credit (FTB 3804) carries forward.`);
  return mapped;
}

export function mapCa540NrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = CA_540NR_FIELDS;
  const [ratioWhole, ratioFrac] = splitRatio4(apportionmentRatioOf(s, residency));
  const useTaxAdjustment = ca540NrUseTaxAdjustment(s, F);
  const ostcCents = otherStateCreditCentsOf(s);
  const ptetCreditCents = ptetCreditAppliedCentsOf(s);
  const cdccCents = stateLineCents(s, "41") ?? 0;
  const rentersCreditCents = stateLineCents(s, "61") ?? 0;
  const totalCreditsCents = sumSafeCents([cdccCents, ostcCents, ptetCreditCents, rentersCreditCents]);
  const amtCents = stateLineCents(s, "NR AMT") ?? 0;
  const bhstCents = stateLineCents(s, "72") ?? 0;
  const earlyCents = stateLineCents(s, "NR EARLY") ?? 0;
  const taxAfterCreditsCents = Math.max(0, sumSafeCents([s.totalTaxCents, -amtCents, -bhstCents, -earlyCents]));
  const ptetSlot =
    ostcCents > 0
      ? ([F.line59CreditName, F.line59CreditCode, F.line59CreditAmount] as const)
      : ([F.line58CreditName, F.line58CreditCode, F.line58CreditAmount] as const);
  const creditPairs: Array<readonly [string, string]> = [
    ...(cdccCents > 0 ? ([[F.cdccCredit, wholeDollarDigits(cdccCents)]] as const) : []),
    ...(rentersCreditCents > 0 ? ([[F.rentersCredit, wholeDollarDigits(rentersCreditCents)]] as const) : []),
    ...(ostcCents > 0
      ? ([
          [F.line58CreditName, "Other State Tax"],
          [F.line58CreditCode, "187"],
          [F.line58CreditAmount, wholeDollarDigits(ostcCents)],
        ] as const)
      : []),
    ...(ptetCreditCents > 0
      ? ([
          [ptetSlot[0], "Pass-Through Entity"],
          [ptetSlot[1], "242"],
          [ptetSlot[2], wholeDollarDigits(ptetCreditCents)],
        ] as const)
      : []),
    ...(totalCreditsCents > 0
      ? ([
          [F.totalCredits, wholeDollarDigits(totalCreditsCents)],
          [F.taxAfterCredits, wholeDollarDigits(taxAfterCreditsCents)],
        ] as const)
      : []),
  ];
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.caTaxableIncome,
      tax: F.totalTax,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: [F.taxDue, F.amountOwed],
    },
    [
      [F.totalTaxableIncome, wholeDollarDigits(stateLineCents(s, "19") ?? s.taxableIncomeCents)],
      [F.ratioWhole, ratioWhole],
      [F.ratioFrac, ratioFrac],
      ...creditPairs,
      ...useTaxAdjustment.pairs,
    ],
  );
  if (useTaxAdjustment.warning !== undefined) mapped.warnings.push(useTaxAdjustment.warning);
  mapped.radios = ca540NrRadios(input);
  return mapped;
}

export function mapNj1040Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const B = NJ_1040_DIGIT_BOXES;
  const mode = r.federal.roundingMode;
  const tp = statePaymentsTotal(s);
  const ostcCents = otherStateCreditCentsOf(s);
  const ptetAppliedCents = ptetCreditAppliedCentsOf(s);
  const ptetTotalCents = ptetCreditTotalCentsOf(s);
  const line53Cents = sumSafeCents([s.totalTaxCents, ptetAppliedCents]);
  const line43Cents = stateLineCents(s, "43") ?? sumSafeCents([line53Cents, ostcCents]);
  const totalPaymentsCents = sumSafeCents([tp, ptetAppliedCents]);
  const text: Record<string, string> = {};
  const pairs: ReadonlyArray<readonly [readonly string[], number]> = [
    [B.grossIncome, stateLineCents(s, "29") ?? r.federal.agiCents],
    [B.taxableIncome, s.taxableIncomeCents],
    [B.tax, line43Cents],
    ...(ostcCents > 0
      ? ([
          [B.otherStateCredit, ostcCents],
          [B.balanceOfTax, Math.max(0, sumSafeCents([line43Cents, -ostcCents]))],
        ] as const)
      : []),
    [B.totalTax, line53Cents],
    [B.withholding, s.withholdingCents],
    [B.estimatedPayments, s.estimatedPaymentsCents],
    ...(ptetTotalCents > 0 ? ([[B.ptetCredit, ptetTotalCents]] as const) : []),
    [B.totalPayments, totalPaymentsCents],
    [B.taxDue, s.amountOwedCents],
    [B.balanceDue, s.amountOwedCents],
    [B.overpayment, s.refundCents],
    [B.refund, s.refundCents],
  ];
  for (const [boxes, cents] of pairs) setNjDigitBoxes(text, boxes, cents, mode);
  const warnings: string[] = [];
  if (residency?.residency === "part_year") {
    const fillDate = (iso: string | undefined, boxes: readonly string[]): boolean => {
      const digits = isoDateToMmDdDigits(iso);
      if (!digits) return false;
      boxes.forEach((f, i) => {
        if (digits[i] !== undefined) text[f] = digits[i];
      });
      return true;
    };
    const hasFrom = fillDate(residency.startDate, B.residencyFrom);
    const hasTo = fillDate(residency.endDate, B.residencyTo);
    if (!hasFrom || !hasTo) {
      warnings.push(
        "NJ_PART_YEAR_DATES_MISSING: New Jersey part-year residency dates (startDate/endDate) are incomplete; enter the From and To MM/DD residency dates on Form NJ-1040 before filing.",
      );
    }
  }
  return { text, checkboxes: {}, radios: nj1040Radios(input), warnings };
}

export function mapVa760Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = VA_760_FIELDS;
  const additions = Math.max(stateLineCents(s, "2") ?? 0, stateAdditionsCentsOf(s));
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const netTax = stateLineCents(s, "18") ?? sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]);
  const stateRefund = stateLineCents(s, "6") ?? 0;
  const priorYear = stateLineCents(s, "21") ?? 0;
  const extension = stateLineCents(s, "22") ?? 0;
  const credit23 = stateLineCents(s, "23") ?? Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const line24 = stateLineCents(s, "24") ?? 0;
  const ostc = Math.max(otherStateCreditCentsOf(s), line24);
  const line26 = stateLineCents(s, "26");
  const basePay =
    line26 ?? sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, priorYear, extension, credit23]);
  const totalPay = sumSafeCents([basePay, ostc, -(line24 > 0 && line26 !== undefined ? Math.min(line24, ostc) : 0), ptetTotal]);
  const preUseBalance = sumSafeCents([totalPay, -netTax]);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: F.netTax,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
    },
    [
      ...(additions > 0
        ? ([
            [F.additions, wholeDollarDigits(additions)],
            [F.line3Subtotal, wholeDollarDigits(sumSafeCents([r.federal.agiCents, additions]))],
          ] as const)
        : []),
      ...(stateRefund > 0 ? [[F.stateRefund, wholeDollarDigits(stateRefund)] as const] : []),
      [F.vaAgi, wholeDollarDigits(stateLineCents(s, "9") ?? stateLineCents(s, "10") ?? r.federal.agiCents)],
      [F.taxableIncome, wholeDollarDigits(stateLineCents(s, "15") ?? s.taxableIncomeCents)],
      [F.netTax, wholeDollarDigits(netTax)],
      [F.priorYearApplied, wholeDollarDigits(priorYear)],
      [F.extensionPayments, wholeDollarDigits(extension)],
      ...(credit23 > 0 ? [[F.creditLowIncome, wholeDollarDigits(credit23)] as const] : []),
      ...(ostc > 0 ? [[F.creditOtherState, wholeDollarDigits(ostc)] as const] : []),
      ...(ptetTotal > 0 ? [[F.creditSchCr, wholeDollarDigits(ptetTotal)] as const] : []),
      [F.totalPayments, wholeDollarDigits(totalPay)],
      [F.taxOwed, wholeDollarDigits(Math.max(0, -preUseBalance))],
      [F.overpayment, wholeDollarDigits(Math.max(0, preUseBalance))],
      [F.useTax, wholeDollarDigits(stateLineCents(s, "33") ?? 0)],
      [F.amountOwed, wholeDollarDigits(s.amountOwedCents)],
      [F.refund, wholeDollarDigits(s.refundCents)],
    ],
  );
  mapped.checkboxes = va760Checkboxes(input);
  return mapped;
}

export function mapMaForm1Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = MA_FORM1_FIELDS;
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const limitedIncome = stateLineCents(s, "4b") ?? stateLineCents(s, "33") ?? 0;
  const ostc = otherStateCreditCentsOf(s);
  const prePtetTax = sumSafeCents([s.totalTaxCents, ptetApplied]);
  const optionalPairs: Array<readonly [string, number | undefined]> = [
    [F.rentPaid, stateLineCents(s, "14a")],
    [F.rentalDeduction, stateLineCents(s, "14")],
    [F.eitc, stateLineCents(s, "43")],
    [F.childFamilyCredit, stateLineCents(s, "46")],
    [F.otherRefundableCredits, ptetCreditTotalCentsOf(s)],
    [F.totalRefundableCredits, sumSafeCents([s.refundableCreditsCents ?? 0, ptetApplied])],
    [F.limitedIncomeCredit, limitedIncome],
    [F.otherStateCredit, ostc],
  ];
  const extra: Array<readonly [string, string]> = [
    ...optionalPairs.flatMap(([f, c]) => (c && c > 0 ? [[f, wholeDollarDigits(c)] as const] : [])),
    [F.totalTax, wholeDollarDigits(sumSafeCents([prePtetTax, limitedIncome, ostc]))],
    [F.taxAfterCredits, wholeDollarDigits(prePtetTax)],
    [F.totalTaxLine37, wholeDollarDigits(prePtetTax)],
    [F.totalPayments, wholeDollarDigits(sumSafeCents([statePaymentsTotal(s), ptetApplied]))],
  ];
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: [F.taxAfterCredits, F.totalTaxLine37],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: F.taxDue,
    },
    extra,
  );
  mapped.radios = maForm1Radios(input);
  const maMuniAdd = muniAddbackCentsOf(s);
  if (maMuniAdd > 0)
    mapped.warnings.push(
      `MA_MUNI_ADD_SCHEDULE_B_REQUIRED: Massachusetts out-of-state municipal bond interest of $${wholeDollarDigits(maMuniAdd)} is included in Line 21 taxable income on this PDF export; complete and attach Schedule B before filing.`,
    );
  return mapped;
}
