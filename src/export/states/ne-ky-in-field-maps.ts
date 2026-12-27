import { mulRateHalfUp, rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  apportionmentRatioOf,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  statePaymentsTotal,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ky740NpCheckboxes, ne1040nRadios } from "./state-radio-maps.js";

export const NE_1040N_FIELDS = {
  personalExemptionsSelf: "4a",
  personalExemptionsSpouse: "4b",
  personalExemptionsDependents: "4c",
  personalExemptionsTotal: "4",
  federalAgi: "5",
  standardDeduction: "6",
  totalItemized: "7",
  stateLocalTaxes: "8",
  neItemized: "9",
  deduction: "10",
  incomeBeforeAdjustments: "11",
  adjustmentsIncreasing: "12",
  adjustmentsDecreasing: "13",
  taxableIncome: "14",
  taxBeforeCredits: "15",
  otherTaxA: "16a",
  otherTaxB: "16b",
  otherTaxTotal: "16c",
  otherTax: "16",
  taxBeforePersonalCredit: "17",
  personalExemptionCredit: "18",
  otherStateCredit: "19",
  elderlyDisabledCredit: "20",
  cdccNonrefundable: "23",
  totalNonrefundableCredits: "34",
  taxAfterCredits: "35",
  withholdingW2: "36",
  withholdingOther: "37",
  withholdingK1n: "38",
  ptetCredit: "39",
  estimatedPayments: "40",
  cdccRefundable: "42",
  eitcRefundable: "44",
  totalPayments: "53",
  actualTaxPaid: "55",
  penalty: "56",
  totalTaxPenalty: "57",
  useTax: "58",
  amountOwed: "59",
  overpayment: "60",
  appliedNextYear: "61",
  donations: "62",
  refund: "63",
} as const;

export const KY_740NP_FIELDS = {
  percentage7: "740NPLine7(1)",
  federalAgi8: "740NPLine8",
  kyAgi9: "740NPLine9",
  standardDeduction10: "740NPLine10",
  itemizedDeductions11: "740NPLine11",
  itemizedProrated12: "740NPLine12",
  taxableIncome13: "740NPLine13",
  grossTax14: "740NPLine14",
  scheduleItc15: "740NPLine15",
  taxAfterItc16: "740NPLine16",
  personalCredit17: "740NPLine17",
  personalCreditProrated18: "740NPLine18",
  taxAfterPersonal19: "740NPLine19",
  familySizeCredit21: "740NPLine21",
  taxAfterFamily22: "740NPLine22",
  educationCredit23: "740NPLine23",
  cdccCredit24: "740NPLine24",
  incomeTaxLiability26: "740NPLine26",
  useTax27: "740NPLine27",
  totalTaxLiability28: "740NPLine28",
  totalTax30: "740NPLine30",
  withholding31a: "740NPLine31a",
  estimatedPayments31b: "740NPLine31b",
  refundableCredits31c: "740NPLine31c",
  totalPayments32: "740NPLine32",
  additionalTaxDue33: "740NPLine33",
  penalties35: "740NPLine35",
  amountOwed36: "740NPLine36",
  overpaid37: "740NPLine37",
  contributions39: "740NPLine39",
  creditForward40: "740NPLine40",
  refund41: "740NPLine41",
  sectionB33A: "740NPSectDLine33A",
  sectionB33B: "740NPSectDLine33B",
  sectionB34: "740NPLine34(1)",
} as const;

export const IN_IT40PNR_FIELDS = {
  indianaIncome: "Line 1",
  addBacks: "Line 2",
  totalIncome: "Line 3",
  deductions: "Line 4",
  afterDeductions: "Line 5",
  exemptions: "Line 6",
  adjustedGrossIncome: "Line 7",
  stateTax: "Line 8",
  countyTax: "Line 9",
  otherTaxes: "Line 10",
  totalTaxes: "Line 11",
  scheduleFCredits: "Line 12",
  offsetCredits: "Line 13",
  totalCredits: "Line 14",
  taxesLine15: "Line 15",
  excessCredits: "Line 16",
  donations: "Line 17",
  overpayment: "Line 18",
  appliedTotal: "Line 19d",
  penalty: "Line 20",
  refund: "Line 21",
  amountDueBeforePenalties: "Line 23",
  latePenalty: "Line 24",
  lateInterest: "Line 25",
  amountOwed: "Line 26",
  marriedFilingSeparately: "Married Filing Separately",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;

export function mapNe1040nFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = NE_1040N_FIELDS;
  const fedAgi = stateLineCents(s, "1") ?? r.federal.agiCents;
  const deduction = lineOf(s, "3");
  const isItemized = s.lines.find((row) => row.line === "3")?.label.includes("itemized") ?? false;
  const bracketTax = lineOf(s, "7");
  const personalCredit = Math.min(bracketTax, lineOf(s, "8"));
  const taxAfterPersonal = Math.max(0, sumSafeCents([bracketTax, -personalCredit]));
  const ostcCents = otherStateCreditCentsOf(s);
  const federalCapReduction = lineOf(s, "8f");
  const additions = stateAdditionsCentsOf(s);
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const prePtetTax = sumSafeCents([s.totalTaxCents, ptetApplied]);
  const poolApplied = Math.max(0, sumSafeCents([taxAfterPersonal, -prePtetTax, -ostcCents, -federalCapReduction]));
  const excessRefundable = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const excessDollars = Number(w(excessRefundable));
  const eitcFullCents = mulRateHalfUp(r.federal.earnedIncomeCreditCents ?? 0, 10, 100);
  const eitcDollars = Math.min(Number(w(eitcFullCents)), excessDollars);
  const cdccDollars = Math.max(0, excessDollars - eitcDollars);
  const eitcRefundable = eitcDollars * 100;
  const cdccRefundable = cdccDollars * 100;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([statePaymentsTotal(s), ptetApplied]);
  const adjustmentsDecreasing = Math.max(0, sumSafeCents([fedAgi, -deduction, additions, -s.taxableIncomeCents]));
  const dependentCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const exemptionsSelf = 1;
  const exemptionsSpouse = isJoint(input) ? 1 : 0;
  const exemptionsTotal = exemptionsSelf + exemptionsSpouse + dependentCount;
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  text[F.personalExemptionsSelf] = String(exemptionsSelf);
  text[F.personalExemptionsSpouse] = String(exemptionsSpouse);
  text[F.personalExemptionsDependents] = String(dependentCount);
  text[F.personalExemptionsTotal] = String(exemptionsTotal);
  put(F.federalAgi, fedAgi);
  put(F.standardDeduction, isItemized ? 0 : deduction);
  put(F.totalItemized, isItemized ? deduction : 0);
  put(F.stateLocalTaxes, 0);
  put(F.neItemized, isItemized ? deduction : 0);
  put(F.deduction, deduction);
  put(F.incomeBeforeAdjustments, sumSafeCents([fedAgi, -deduction]));
  put(F.adjustmentsIncreasing, additions);
  put(F.adjustmentsDecreasing, adjustmentsDecreasing);
  put(F.taxableIncome, s.taxableIncomeCents);
  put(F.taxBeforeCredits, bracketTax);
  put(F.otherTaxA, 0);
  put(F.otherTaxB, 0);
  put(F.otherTaxTotal, 0);
  put(F.otherTax, 0);
  put(F.taxBeforePersonalCredit, bracketTax);
  put(F.personalExemptionCredit, personalCredit);
  put(F.otherStateCredit, ostcCents);
  put(F.elderlyDisabledCredit, 0);
  put(F.cdccNonrefundable, poolApplied);
  put(F.totalNonrefundableCredits, sumSafeCents([personalCredit, ostcCents, poolApplied]));
  put(F.taxAfterCredits, prePtetTax);
  put(F.withholdingW2, withholding);
  put(F.withholdingOther, 0);
  put(F.withholdingK1n, 0);
  put(F.ptetCredit, ptetTotal);
  put(F.estimatedPayments, s.estimatedPaymentsCents);
  put(F.cdccRefundable, cdccRefundable);
  put(F.eitcRefundable, eitcRefundable);
  put(F.totalPayments, totalPayments);
  put(F.actualTaxPaid, totalPayments);
  put(F.penalty, 0);
  put(F.totalTaxPenalty, prePtetTax);
  put(F.useTax, 0);
  put(F.amountOwed, s.amountOwedCents);
  put(F.overpayment, s.refundCents);
  put(F.appliedNextYear, 0);
  put(F.donations, 0);
  put(F.refund, s.refundCents);
  const warnings: string[] = [];
  if (adjustmentsDecreasing > 0) {
    warnings.push(
      `NE_SCHEDULE_I_BUNDLED: Nebraska decreasing adjustments of $${w(adjustmentsDecreasing)} (U.S. obligation and Social Security subtractions) are entered as a single Schedule I total on Line 13 of this PDF export; attach Schedule I before filing.`,
    );
  }
  if (poolApplied > 0 || excessRefundable > 0) {
    warnings.push(
      `NE_CREDITS_BUNDLED: Nebraska credits of $${w(poolApplied)} applied against tax beyond the personal exemption and other-state credits are entered on Line 23, and excess refundable credits of $${w(excessRefundable)} are split between refundable CDCC on Line 42 and EITC on Line 44 of this PDF export so Line 35 and total payments equal the engine amounts; verify the child and dependent care and earned income credits before filing.`,
    );
  }
  if (federalCapReduction > 0) {
    warnings.push(
      `NE_FEDERAL_TAX_CAP_WORKSHEET: Line 35 is reduced by $${w(federalCapReduction)} under the Form 1040N Federal Tax Liability Worksheet (Neb. Rev. Stat. § 77-2715(1)); check the federal tax box on Line 35 and attach your federal Form 1040.`,
    );
  }
  if (isItemized) {
    warnings.push(
      "NE_ITEMIZED_SALT_BUNDLED: Nebraska itemized deductions on Line 7 of this PDF export are net of the state and local income tax subtraction on Line 8; verify Schedule A before filing.",
    );
  }
  return { text, checkboxes: {}, radios: ne1040nRadios(input, residency), warnings };
}

const IN_RATES: Record<number, number> = { 2022: 32_300, 2023: 31_500, 2024: 30_500, 2025: 30_000, 2026: 29_500 };

export function mapInIt40PnrFields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = IN_IT40PNR_FIELDS;
  const sourceIncome = stateLineCents(s, "Sch A 37B") ?? Math.max(0, sumSafeCents([s.taxableIncomeCents, lineOf(s, "Sch D 4")]));
  const proratedExemptions = lineOf(s, "Sch D 4");
  const countyTax = stateLineCents(s, "9") ?? s.localTaxCents ?? 0;
  const grossStateTax = computeFlatTaxCents(s.taxableIncomeCents, IN_RATES[input.taxYear ?? 2025] ?? 30_000, r.federal.roundingMode);
  const grossCombined = sumSafeCents([grossStateTax, countyTax]);
  const excessRefundable = s.refundableCreditsCents ?? 0;
  const proratedEitc = Math.max(0, sumSafeCents([grossCombined, -s.totalTaxCents, excessRefundable]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const credits12 = sumSafeCents([withholding, s.estimatedPaymentsCents, proratedEitc]);
  const excessCredits = Math.max(0, sumSafeCents([credits12, -grossCombined]));
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  const deductions = sumSafeCents([lineOf(s, "Sch C 1"), lineOf(s, "Sch C 2")]);
  const afterDeductions = Math.max(0, sumSafeCents([sourceIncome, -deductions]));
  put(F.indianaIncome, sourceIncome);
  put(F.addBacks, 0);
  put(F.totalIncome, sourceIncome);
  put(F.deductions, deductions);
  put(F.afterDeductions, afterDeductions);
  put(F.exemptions, proratedExemptions);
  put(F.adjustedGrossIncome, s.taxableIncomeCents);
  put(F.stateTax, grossStateTax);
  put(F.countyTax, countyTax);
  put(F.otherTaxes, 0);
  put(F.totalTaxes, grossCombined);
  put(F.scheduleFCredits, credits12);
  put(F.offsetCredits, 0);
  put(F.totalCredits, credits12);
  put(F.taxesLine15, grossCombined);
  put(F.excessCredits, excessCredits);
  put(F.donations, 0);
  put(F.overpayment, excessCredits);
  put(F.appliedTotal, 0);
  put(F.penalty, 0);
  put(F.refund, s.refundCents);
  put(F.amountDueBeforePenalties, Math.max(0, sumSafeCents([grossCombined, -credits12])));
  put(F.latePenalty, 0);
  put(F.lateInterest, 0);
  put(F.amountOwed, s.amountOwedCents);
  const warnings: string[] = [];
  if (proratedEitc > 0) {
    warnings.push(
      `IN_PNR_EITC_BUNDLED: The prorated Indiana earned income credit of $${w(proratedEitc)} is included in Schedule F credits on Line 12 of this PDF export so the refund or amount owed reconciles to the engine; verify Schedule F before filing.`,
    );
  }
  return { text, checkboxes: { [F.marriedFilingSeparately]: input.filingStatus === "mfs" }, warnings };
}

export function mapKy740NpFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = KY_740NP_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const kyAgi = lineOf(s, "9");
  const deduction = lineOf(s, "10");
  const isItemized = s.lines.find((row) => row.line === "10")?.label.includes("itemized") ?? false;
  const grossTax = lineOf(s, "12");
  const creditsApplied = Math.max(0, sumSafeCents([grossTax, -s.totalTaxCents]));
  const excessRefundable = s.refundableCreditsCents ?? 0;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = statePaymentsTotal(s);
  const pctTextFromBps = (bps: number): string =>
    bps >= 10_000 ? "100" : `${Math.floor(bps / 100)}.${String(bps % 100).padStart(2, "0")}`;
  const ratioBps = (value: number): number => {
    const rat = rateToRational(Math.min(1, Math.max(0, value)));
    return Number((rat.num * 20_000n + rat.den) / (2n * rat.den));
  };
  const printedBps = (numeratorWhole: number, denominatorWhole: number): number =>
    denominatorWhole <= 0
      ? numeratorWhole > 0
        ? 10_000
        : 0
      : Number((BigInt(Math.max(0, numeratorWhole)) * 20_000n + BigInt(denominatorWhole)) / (2n * BigInt(denominatorWhole)));
  const grossUpItemized = (cents: number, value: number): number => {
    if (!(value > 0)) return cents;
    const rat = rateToRational(value);
    return rat.num <= 0n ? cents : roundRationalHalfUpToCents(BigInt(cents) * rat.den, rat.num);
  };
  const pctText = pctTextFromBps(ratioBps(ratio));
  const sectionBPctText = pctTextFromBps(printedBps(Number(w(kyAgi)), Number(w(r.federal.agiCents))));
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  text[F.percentage7] = pctText;
  put(F.federalAgi8, r.federal.agiCents);
  put(F.kyAgi9, kyAgi);
  if (isItemized) {
    put(F.standardDeduction10, 0);
    put(F.itemizedDeductions11, grossUpItemized(deduction, ratio));
    put(F.itemizedProrated12, deduction);
  } else {
    put(F.standardDeduction10, deduction);
    put(F.itemizedDeductions11, 0);
    put(F.itemizedProrated12, 0);
  }
  put(F.taxableIncome13, s.taxableIncomeCents);
  put(F.grossTax14, grossTax);
  put(F.scheduleItc15, creditsApplied);
  put(F.taxAfterItc16, Math.max(0, sumSafeCents([grossTax, -creditsApplied])));
  put(F.personalCredit17, 0);
  put(F.personalCreditProrated18, 0);
  put(F.taxAfterPersonal19, s.totalTaxCents);
  put(F.familySizeCredit21, 0);
  put(F.taxAfterFamily22, s.totalTaxCents);
  put(F.educationCredit23, 0);
  put(F.cdccCredit24, 0);
  put(F.incomeTaxLiability26, s.totalTaxCents);
  put(F.useTax27, 0);
  put(F.totalTaxLiability28, s.totalTaxCents);
  put(F.totalTax30, s.totalTaxCents);
  put(F.withholding31a, withholding);
  put(F.estimatedPayments31b, s.estimatedPaymentsCents);
  put(F.refundableCredits31c, excessRefundable);
  put(F.totalPayments32, totalPayments);
  put(F.additionalTaxDue33, Math.max(0, sumSafeCents([s.totalTaxCents, -totalPayments])));
  put(F.penalties35, 0);
  put(F.amountOwed36, s.amountOwedCents);
  put(F.overpaid37, s.refundCents);
  put(F.contributions39, 0);
  put(F.creditForward40, 0);
  put(F.refund41, s.refundCents);
  put(F.sectionB33A, r.federal.agiCents);
  put(F.sectionB33B, kyAgi);
  text[F.sectionB34] = sectionBPctText;
  const warnings: string[] = [];
  if (creditsApplied > 0) {
    warnings.push(
      `KYNP_CREDITS_BUNDLED: Kentucky credits of $${w(creditsApplied)} are entered on Schedule ITC Line 15 of this PDF export so Line 26 equals the engine tax; verify Schedule ITC and the family size credit before filing.`,
    );
  }
  if (isItemized) {
    warnings.push(
      "KYNP_ITEMIZED_BUNDLED: Kentucky itemized deductions on Lines 11 and 12 of this PDF export are the reconciling amounts so Line 13 equals Kentucky taxable income; attach Schedule A before filing.",
    );
  }
  if (sectionBPctText !== pctText) {
    warnings.push(
      `KYNP_SECTION_B_PERCENTAGE_RECONCILED: Section B Line 34 is printed as ${sectionBPctText}% from printed Lines 33B/33A, which differs from the Line 7 apportionment percentage of ${pctText}% because Kentucky subtractions reduce Line 9 below the apportioned federal AGI; verify Section B before filing.`,
    );
  }
  return { text, checkboxes: ky740NpCheckboxes(input, residency), warnings };
}
