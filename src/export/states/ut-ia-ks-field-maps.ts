import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, federalSaltCapCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { KS_K40_FIELDS } from "./ks-k40-fields.js";
import { ia1040Checkboxes } from "./state-checkbox-maps.js";
import {
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditCarryforwardCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { UT_TC40_FIELDS } from "./ut-tc40-fields.js";

export { KS_K40_FIELDS, UT_TC40_FIELDS };

export const IA_1040_FIELDS = {
  personalCount: "a Personal Credit. Enter 1 (enter 2 if filing status 2 or 4)",
  personalAmount: "III a Personal Credit",
  seniorBlindCount: "b Enter 1 for each taxpayer 65 or older and/or 1 for each taxpayer who is blind",
  seniorBlindAmount: "b Amount for IIIb",
  dependentCount: "IIIc Dependends",
  dependentAmount: "IIIc Dependends - Amount",
  exemptionsTotal: "IIIc Total. Add lines a, b, and c",
  fedTotalIncome: "1a Federal total income from federal 1040, line 9",
  fedAdjustments: "1b Federal adjustments to income from federal 1040, line 10",
  fedAgi: "1c Federal adjusted gross income from federal 1040, line 11",
  fedDeduction: "1d Standard deduction or itemized deductions from federal 1040, line 12",
  fedQbi: "1e Qualified business income deduction from federal 1040, line 13",
  fedSeniorEnhanced: "1f Enhanced Deduction for Seniors from federal Schedule 1-A, line 37",
  fedTaxable: "2 Federal taxable income",
  iaModifications: "3 Net Iowa modifications from IA 1040 Schedule 1, line 22",
  iaTaxable: "4 Iowa taxable income. Add lines 2 and 3",
  iaTax: "5 Iowa Tax from tables or alternate tax",
  lumpSumTax: "6 Iowa lump-sum tax",
  totalTax: "7 Total Tax. Add lines 5 and 6",
  exemptionCredit: "8 Total exemption credit amount from Step 3",
  totalCredits: "11 Total Credits. Add lines 8, 9, and 10",
  balanceAfterCredits: "12 BALANCE. Subtract line 11 from line 7",
  partYearCredit: "13 Nonresident or part-year resident credit",
  balanceAfterPartYear: "14 BALANCE. Subtract line 13 from line 12",
  otherStateCredit: "15 Out-of-State tax credit",
  balanceAfterOtherState: "16 BALANCE. Subtract line 15 from line 14",
  otherNonrefundable: "17 Other nonrefundable Iowa credits",
  balanceAfterOtherNonrefundable: "18 BALANCE. Subtract line 17 from line 16",
  localSurtax: "19 School district surtax or EMS surtax",
  totalStateLocal: "20 Total state and local tax. Add lines 18 and 19",
  contributions: "21 Enter total here",
  totalWithContributions: "22 Total contributions. Add lines 20 and 21",
  cdccCredit: "24 Amount",
  eitc: "25 Iowa Earned Income Tax Credit",
  otherRefundable: "26 Other refundable credits",
  withholding: "28 Iowa income tax withheld",
  estimatedPayments: "29 Estimated and voucher payments",
  totalPayments: "30 TOTAL. Add lines 23 through 29",
  overpayment: "31a If line 30 is more than line 22, subtract line 22 from line 30",
  refund: "32 Amount of line 31 to be REFUNDED",
  appliedToNextYear: "33 Amount of line 31 to be applied to your estimated tax",
  amountDueBeforePenalty: "34 If line 30 is less than line 22, subtract line 30 from line 22",
  totalAmountDue: "37 TOTAL AMOUNT DUE. ADD lines 34, 35 and 36",
} as const;

function pairsToText(pairs: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairs) text[field] = wholeDollarDigits(cents);
  return text;
}

const UT_RATES: Record<TaxYear, number> = { 2022: 48_500, 2023: 46_500, 2024: 45_500, 2025: 45_000, 2026: 44_500 };
const UT_DEP_EXEMPTION_CENTS: Record<TaxYear, number> = { 2022: 180_200, 2023: 194_100, 2024: 204_600, 2025: 211_100, 2026: 216_700 };
const UT_PHASEOUT_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_554_800, mfs: 1_554_800, hoh: 2_332_200, mfj: 3_109_600 },
  2023: { single: 1_674_200, mfs: 1_674_200, hoh: 2_511_400, mfj: 3_348_400 },
  2024: { single: 1_765_200, mfs: 1_765_200, hoh: 2_647_800, mfj: 3_530_400 },
  2025: { single: 1_821_300, mfs: 1_821_300, hoh: 2_732_000, mfj: 3_642_600 },
  2026: { single: 1_869_600, mfs: 1_869_600, hoh: 2_804_500, mfj: 3_739_200 },
};

export function mapUtTc40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = UT_TC40_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const mode = r.federal.roundingMode;
  const math = makeLineMath(mode);
  const taxYear: TaxYear =
    input.taxYear === 2022 || input.taxYear === 2023 || input.taxYear === 2024 || input.taxYear === 2026 ? input.taxYear : 2025;
  const fedAgi = r.federal.agiCents;
  const additions = stateAdditionsCentsOf(s);
  const totalIncome = sumSafeCents([fedAgi, additions]);
  const subtraction = line("2");
  const taxable = s.taxableIncomeCents;
  const grossTax = computeFlatTaxCents(taxable, UT_RATES[taxYear] ?? 45_000, mode);
  const depExemption = (input.federalDependentCredits?.dependents?.length ?? 0) * (UT_DEP_EXEMPTION_CENTS[taxYear] ?? 211_100);
  const fedDeduction = r.federal.deductionCents;
  const afterExemptions = sumSafeCents([depExemption, fedDeduction]);
  const utStatus = input.filingStatus ?? "single";
  const threshold = UT_PHASEOUT_CENTS[taxYear]?.[utStatus] ?? UT_PHASEOUT_CENTS[2025][utStatus] ?? 0;
  const phaseoutIncome = Math.max(0, sumSafeCents([taxable, -threshold]));
  const phaseout = computeFlatTaxCents(phaseoutIncome, 13_000, mode);
  let stateTaxInItemized = 0;
  if (r.federal.deductionUsed === "itemized" && input.scheduleA) {
    const sch = input.scheduleA;
    const incomeTaxCents = math.line(sch.stateAndLocalTaxesCents ?? 0);
    const salesTaxCents = math.line(sch.stateAndLocalGeneralSalesTaxCents ?? 0);
    if (incomeTaxCents >= salesTaxCents && incomeTaxCents > 0) {
      const saltPaidCents = sumSafeCents([
        incomeTaxCents,
        math.line(sch.realEstateTaxesCents ?? 0),
        math.line(sch.personalPropertyTaxesCents ?? 0),
      ]);
      const saltCapCents = federalSaltCapCents(parseExportInput(input), fedAgi, math);
      stateTaxInItemized =
        saltPaidCents > saltCapCents && saltPaidCents > 0
          ? math.applyRationalRate(saltCapCents, BigInt(incomeTaxCents), BigInt(saltPaidCents))
          : incomeTaxCents;
    }
  }
  const creditBase = Math.max(0, sumSafeCents([afterExemptions, -stateTaxInItemized]));
  const initialCredit = computeFlatTaxCents(creditBase, 60_000, mode);
  const taxpayerCredit = Math.max(0, sumSafeCents([initialCredit, -phaseout]));
  const taxAfterCredit = Math.max(0, sumSafeCents([grossTax, -taxpayerCredit]));
  const ageSsCredit = line("4a");
  const eitc = line("4b");
  const apportionable = sumSafeCents([ageSsCredit, eitc]);
  const afterNonrefundable = Math.max(0, sumSafeCents([taxAfterCredit, -apportionable]));
  const ostc = otherStateCreditCentsOf(s);
  const ptetCredit = ptetCreditAppliedCentsOf(s);
  const nonApportionableCredits = sumSafeCents([ostc, ptetCredit]);
  const afterApportionment = Math.max(0, sumSafeCents([afterNonrefundable, -nonApportionableCredits]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const prepaid = s.estimatedPaymentsCents;
  const totalWithholding = sumSafeCents([withholding, prepaid]);
  const statusCode =
    input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true
      ? "5"
      : input.filingStatus === "mfj"
        ? "2"
        : input.filingStatus === "mfs"
          ? "3"
          : input.filingStatus === "hoh"
            ? "4"
            : "1";
  return {
    text: {
      ...pairsToText([
        [F.fedAgi, fedAgi],
        [F.additions, additions],
        [F.totalIncome, totalIncome],
        [F.stateRefund, line("REFUND-SUB")],
        [F.subtractions, subtraction],
        [F.taxableIncome, taxable],
        [F.tax, grossTax],
        [F.personalExemption, depExemption],
        [F.federalDeduction, fedDeduction],
        [F.afterExemptions, afterExemptions],
        [F.stateTaxInItemized, stateTaxInItemized],
        [F.creditBase, creditBase],
        [F.initialCredit, initialCredit],
        [F.phaseoutThreshold, threshold],
        [F.phaseoutIncome, phaseoutIncome],
        [F.phaseoutAmount, phaseout],
        [F.taxpayerCredit, taxpayerCredit],
        [F.taxAfterCredit, taxAfterCredit],
        [F.carryTax, taxAfterCredit],
        [F.apportionableNonrefundable, apportionable],
        [F.afterNonrefundable, afterNonrefundable],
        [F.nonresidentTax, nonApportionableCredits],
        [F.afterApportionment, afterApportionment],
        [F.useTax, 0],
        [F.totalTaxUseTax, afterApportionment],
        [F.withholding, withholding],
        [F.prepaid, prepaid],
        [F.totalWithholdingRefundable, totalWithholding],
        [F.taxDue, Math.max(0, sumSafeCents([afterApportionment, -totalWithholding]))],
        [F.totalDue, s.amountOwedCents],
        [F.refund, s.refundCents],
        [F.voluntaryFromRefund, 0],
      ]),
      [F.filingStatus]: statusCode,
    },
    checkboxes: {},
    warnings: [
      ...(ostc > 0
        ? [
            `UT_TC40S_REQUIRED: Utah credit for income tax paid to another state of $${wholeDollarDigits(ostc)} is entered on Form TC-40 Line 26 of this PDF export; complete and attach Form TC-40S before filing.`,
          ]
        : []),
      ...(ptetCreditCarryforwardCentsOf(s) > 0
        ? [
            `UT_PTET_CARRYFORWARD: $${wholeDollarDigits(ptetCreditCarryforwardCentsOf(s))} unused Utah PTET credit carries forward (5-year limit).`,
          ]
        : []),
    ],
  };
}

function iaSplitCents(cents: number): readonly [string, string] {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.trunc(abs / 100);
  const rem = abs % 100;
  return [`${neg ? "-" : ""}${dollars}`, String(rem).padStart(2, "0")];
}

function iaText(pairs: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairs) {
    const [dollars, rem] = iaSplitCents(cents);
    text[field] = dollars;
    text[`${field} (cents)`] = rem;
  }
  return text;
}

export function mapIa1040Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = IA_1040_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const fedTotal = r.federal.totalIncomeCents ?? r.federal.agiCents;
  const fedAgi = r.federal.agiCents;
  const fedTaxable = r.federal.taxableIncomeCents;
  const iaTaxable = s.taxableIncomeCents;
  const modifications = sumSafeCents([iaTaxable, -fedTaxable]);
  const iaTax = line("4");
  const filerUnits = joint || input.filingStatus === "hoh" ? 2 : 1;
  const personalAmount = joint || input.filingStatus === "hoh" ? 8_000 : 4_000;
  const seniors = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const blinds = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const seniorBlindCount = seniors + blinds;
  const seniorBlindAmount = (seniors + blinds) * 2_000;
  const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const depAmount = depCount * 4_000;
  const exemptionTotal = sumSafeCents([personalAmount, seniorBlindAmount, depAmount]);
  const balanceAfterExemption = Math.max(0, sumSafeCents([iaTax, -exemptionTotal]));
  const ostc = otherStateCreditCentsOf(s);
  const balanceAfterOtherState = Math.max(0, sumSafeCents([balanceAfterExemption, -ostc]));
  const eitcFull = line("4b");
  const cdccFull = line("4c");
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([cdccFull, eitcFull, ptetTotal, withholding, s.estimatedPaymentsCents]);
  const totalStateLocal = sumSafeCents([balanceAfterOtherState, s.localTaxCents ?? 0]);
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -totalStateLocal]));
  return {
    text: {
      ...iaText([
        [F.fedTotalIncome, fedTotal],
        [F.fedAdjustments, r.federal.adjustmentsCents],
        [F.fedAgi, fedAgi],
        [F.fedDeduction, r.federal.deductionCents],
        [F.fedQbi, r.federal.qbiDeductionCents ?? 0],
        [F.fedSeniorEnhanced, 0],
        [F.fedTaxable, fedTaxable],
        [F.iaModifications, modifications],
        [F.iaTaxable, iaTaxable],
        [F.iaTax, iaTax],
        [F.lumpSumTax, 0],
        [F.totalTax, iaTax],
        [F.exemptionCredit, exemptionTotal],
        [F.totalCredits, exemptionTotal],
        [F.balanceAfterCredits, balanceAfterExemption],
        [F.partYearCredit, 0],
        [F.balanceAfterPartYear, balanceAfterExemption],
        [F.otherStateCredit, ostc],
        [F.balanceAfterOtherState, balanceAfterOtherState],
        [F.otherNonrefundable, 0],
        [F.balanceAfterOtherNonrefundable, balanceAfterOtherState],
        [F.localSurtax, s.localTaxCents ?? 0],
        [F.totalStateLocal, totalStateLocal],
        [F.contributions, 0],
        [F.totalWithContributions, totalStateLocal],
        [F.cdccCredit, cdccFull],
        [F.eitc, eitcFull],
        [F.otherRefundable, ptetTotal],
        [F.withholding, withholding],
        [F.estimatedPayments, s.estimatedPaymentsCents],
        [F.totalPayments, totalPayments],
        [F.overpayment, overpayment],
        [F.refund, s.refundCents],
        [F.appliedToNextYear, 0],
        [F.amountDueBeforePenalty, Math.max(0, sumSafeCents([totalStateLocal, -totalPayments]))],
        [F.totalAmountDue, s.amountOwedCents],
      ]),
      [F.personalCount]: String(filerUnits),
      [F.personalAmount]: wholeDollarDigits(personalAmount),
      [`${F.personalAmount} (cents)`]: "00",
      [F.seniorBlindCount]: String(seniorBlindCount),
      [F.seniorBlindAmount]: wholeDollarDigits(seniorBlindAmount),
      [`${F.seniorBlindAmount} (cents)`]: "00",
      [F.dependentCount]: String(depCount),
      [F.dependentAmount]: wholeDollarDigits(depAmount),
      [`${F.dependentAmount} (cents)`]: "00",
      [F.exemptionsTotal]: wholeDollarDigits(exemptionTotal),
      [`${F.exemptionsTotal} (cents)`]: "00",
    },
    checkboxes: {
      ...ia1040Checkboxes(input),
      "Check if - over 65": isPrimaryAtLeastAge(input, 65),
      "Check if - spouse over 65": joint && isSpouseAtLeastAge(input, 65),
      "Check if - blind": input.primaryBlind === true,
      "Check if - Spouse is blind": joint && input.spouseBlind === true,
    },
    warnings: [],
  };
}

export function mapKsK40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = KS_K40_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const ksStatus = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true ? "hoh" : input.filingStatus;
  const fedAgi = r.federal.agiCents;
  const additions = stateAdditionsCentsOf(s);
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const modifications = sumSafeCents([additions, -line("2"), -line("2s"), -line("REFUND-SUB")]);
  const ksAgi = sumSafeCents([fedAgi, modifications]);
  const deduction = line("3");
  const exemption = line("4");
  const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const newbornCents = line("4n");
  const cdccFull = mulRateHalfUp(r.federal.childAndDependentCareCreditCents ?? 0, 50, 100);
  const eitcFull = mulRateHalfUp(r.federal.earnedIncomeCreditCents ?? 0, 17, 100);
  const eitcExcess = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const eitcApplied = Math.max(0, sumSafeCents([eitcFull, -eitcExcess]));
  const ostc = otherStateCreditCentsOf(s);
  const prePtetTaxBalance = sumSafeCents([s.totalTaxCents, ptetApplied]);
  const taxAfterCdcc = sumSafeCents([prePtetTaxBalance, eitcApplied]);
  const grossTax = sumSafeCents([taxAfterCdcc, cdccFull, ostc]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, eitcExcess, ptetTotal]);
  const singleLike = ksStatus === "single" || ksStatus === "mfs" || ksStatus === "hoh";
  return {
    text: {
      ...pairsToText([
        [F.fedAgi, fedAgi],
        [F.modifications, modifications],
        [F.ksAgi, ksAgi],
        [F.deduction, deduction],
        [F.exemptionAllowance, exemption],
        [F.totalDeductions, sumSafeCents([deduction, exemption])],
        [F.taxableIncome, s.taxableIncomeCents],
        [F.tax, grossTax],
        [F.totalIncomeTax, grossTax],
        [F.otherStateCredit, ostc],
        [F.cdccCredit, cdccFull],
        [F.subtotal, taxAfterCdcc],
        [F.eitc, eitcFull],
        [F.totalTaxBalance, prePtetTaxBalance],
        [F.withholding, withholding],
        [F.estimatedPayments, s.estimatedPaymentsCents],
        [F.extensionPayments, 0],
        [F.eitcRefundable, eitcExcess],
        [F.refundableOther, 0],
        ...(ptetTotal > 0 ? ([[F.ptetCredit, ptetTotal]] as const) : []),
        [F.totalRefundable, totalPayments],
        [F.underpayment, s.amountOwedCents],
        [F.amountOwed, s.amountOwedCents],
        [F.overpayment, Math.max(0, sumSafeCents([totalPayments, -prePtetTaxBalance]))],
        [F.refund, s.refundCents],
      ]),
      ...(joint
        ? { [F.jointCount]: "2", [F.jointAmount]: wholeDollarDigits(1_832_000) }
        : singleLike
          ? { [F.singleCount]: "1", [F.singleAmount]: wholeDollarDigits(916_000) }
          : {}),
      ...(ksStatus === "hoh" ? { [F.hohAmount]: wholeDollarDigits(232_000) } : {}),
      [F.dependentCount]: String(depCount),
      [F.dependentAmount]: wholeDollarDigits(depCount * 232_000),
      ...(newbornCents > 0 ? { [F.newbornCount]: String(newbornCents / 232_000), [F.newbornAmount]: wholeDollarDigits(newbornCents) } : {}),
      [F.exemptionsTotal]: wholeDollarDigits(exemption),
    },
    checkboxes: {
      [F.jointCheckbox]: joint,
      [F.separateCheckbox]: !joint && singleLike,
      [F.singleStatusCheckbox]: input.filingStatus === "single",
      [F.jointStatusCheckbox]: joint,
      [F.separateStatusCheckbox]: input.filingStatus === "mfs",
      [F.hohStatusCheckbox]: input.filingStatus === "hoh" || (input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true),
      [F.residentCheckbox]: true,
      "2 if a negative check this field": modifications < 0,
      "1 if a negative check this field": fedAgi < 0,
      "3 if a negative check this field": ksAgi < 0,
    },
    warnings: [],
  };
}
