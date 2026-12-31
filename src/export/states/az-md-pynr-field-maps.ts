import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { md505Checkboxes, mdUsesItemized } from "./state-checkbox-maps.js";
import { stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

export const MD_505_FIELDS = {
  wagesFederal: "1. Fill in federal income loss of wages, salaries ips, etc",
  wagesMaryland: "1. Fill in Maryland income loss of wages, salaries and tips",
  wagesNonMaryland: "1. Fill in non-Maryland income loss of wages, salaries, tips, etc",
  agiFederal17: "17. Fill in federal income loss of Adjusted gross income (Subtract line 16 from line 15.)",
  agiMaryland17: "17. Fill in Maryland income loss Adjusted gross income (Subtract line 16 from line 15.)",
  agiNonMaryland17: "17. Fill in non-Maryland income loss Adjusted gross income (Subtract line 16 from line 15.)",
  otherAdditions19: "19. Enter other additions to income from Instruction 12",
  additionsTotal20: "20. Enter Total additions (Add lines 18 and 19. See instructions.)",
  federalPlusAdditions21: "21.EnterTotal federal adjusted gross income and Maryland additions (Add lines 17 (Column 1) and 20.)",
  subtractionsTotal24: "24. Enter Total subtractions (Add lines 22 and 23. See instructions.)",
  mdAgiBeforeNonMd25: "25. Enter Maryland adjusted gross income before subtraction of non-Maryland income. (Subtract line 2",
  deduction26a: "26a. Enter deduction",
  deductionAmount26: "26. Enter amount (Multiply lines 26a or 26d by the AGI factor.)",
  netIncome27: "27. Enter Net income (Subtract line 26 from line 25.)",
  exemptionTotal28: "28. Enter Total exemption amount (from EXEMPTIONS area, page 1) See Instruction 10",
  agiFactorWhole29: "29. Enter your AGI factor",
  agiFactorFraction29: "29. Enter your AGI factor (from worksheet in Instruction 14)",
  exemptionAllowance30: "30. Maryland exemption allowance (Multiply line 28 by line 29.)",
  taxableIncome31: "31. Enter Taxable net income (Subtract line 30 from line 27.) Figure tax on Form 505NR",
  tax32a: "Text Field 9001",
  surtax32b: "Text Field 9002",
  recapture32c: "Text Field 9003",
  capGainTax32d: "Text Field 9004",
  totalTax32e: "Text Field 9005",
  povertyCredit33: "33. Enter Poverty level credit from worksheet in Instruction 20",
  otherCredits34: "34. Enter Other income tax credits for individuals from Part AA, line 14 of Form 502CR (Attach 502CR",
  totalCredits36: "36. Enter Total credits (Add lines 33 through 35.)",
  taxAfterCredits37: "37. Enter Maryland tax after credits (Subtract line 36 from line 32d.) If less than 0, enter 0",
  totalTaxContributions43: "42. Enter Total Maryland income tax and contributions ",
  withholdingDollars44: "43 Enter Dollars 4",
  withholdingCents44: "43 Enter Cents 4",
  estimatedDollars46: "42. Enter Total Maryland income tax and contributions  2",
  estimatedCents46: "43 Enter Cents",
  refundableDollars48: "46 Enter Dollars ",
  refundableCents48: "46 Enter Cents",
  totalPaymentsDollars49: "47 Enter Dollars  ",
  totalPaymentsCents49: "47 Enter Cents  2",
  balanceDueDollars50: "48 Enter Dollars ",
  balanceDueCents50: "48 Enter Cents ",
  overpaymentDollars51: "49 Enter Dollars",
  overpaymentCents51: "49 Enter Cents ",
  appliedDollars52: "50 Enter Dollars ",
  appliedCents52: "50 Enter Cents",
  refundDollars53: "51 Enter Dollars",
  refundCents53: "51 Enter Cents",
  totalDueDollars55: "52 Enter Dollars 2",
  totalDueCents55: "52 Enter Cents 2",
} as const;

export const MD_505_2026_FIELD_OVERRIDES = {
  otherAdditions19: "19. Enter other additions to income from Instruction 13",
  additionsTotal20: "20. Enter Total additions (Add lines 18 and 19. See instructions.) 1",
  federalPlusAdditions21: "21.EnterTotal federal adjusted gross income and Maryland additions (Add lines 17 (Column 1) and 20.) 1",
  subtractionsTotal24: "24. Enter Total subtractions (Add lines 22 and 23. See instructions.) 1",
  mdAgiBeforeNonMd25: "25. Enter Maryland adjusted gross income before subtraction of non-Maryland income. (Subtract line 3",
  deduction26a: "26a. Enter deduction 1",
  deductionAmount26: "26. Enter amount (Multiply lines 26a or 26d by the AGI factor.) 1",
  netIncome27: "27. Enter Net income (Subtract line 26 from line 25.) 1",
  exemptionTotal28: "28. Enter Total exemption amount (from EXEMPTIONS area, page 1) See Instruction 12",
  agiFactorWhole29: "29. Enter your AGI factor 1",
  agiFactorFraction29: "29. Enter your AGI factor (from worksheet in Instruction 14) 1",
  exemptionAllowance30: "30. Maryland exemption allowance (Multiply line 28 by line 29.) 1",
  taxableIncome31: "31. Enter Taxable net income (Subtract line 30 from line 27.) Figure tax on Form 505NR 1",
} as const;

export function md505FieldsForYear(taxYear: number): Record<keyof typeof MD_505_FIELDS, string> {
  return taxYear >= 2026 ? { ...MD_505_FIELDS, ...MD_505_2026_FIELD_OVERRIDES } : MD_505_FIELDS;
}

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

function splitDollarsCents(cents: number, roundingMode?: string): [string, string] {
  const rounded = roundingMode === "cents" ? cents : roundToWholeDollarsCents(cents);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  return [`${sign}${Math.trunc(abs / 100)}`, String(abs % 100).padStart(2, "0")];
}

export function mapMd505Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = md505FieldsForYear(input.taxYear);
  const fedAgi = r.federal.agiCents;
  const additions = sumSafeCents([lineOf(s, "3"), lineOf(s, "PTET-ADD"), lineOf(s, "PTET-OOS-ADD")]);
  const fedPlusAdditions = sumSafeCents([fedAgi, additions]);
  const mdAgi = lineOf(s, "505NR 8");
  const mdDeduction = lineOf(s, "505NR 10a");
  const mdExemption = lineOf(s, "505NR 12");
  const bracketTax = lineOf(s, "505NR 16");
  const specialNonresidentTax = s.localTaxCents ?? lineOf(s, "32b");
  const povertyCredit = lineOf(s, "33");
  const capGainSurtax = lineOf(s, "32d");
  const ptet = ptetPaymentExportAmounts(s);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const refundable = sumSafeCents([ptet.nonPtetRefundableCents, ptet.ptetTotalCents]);
  const totalPayments = ptet.totalPaymentsCents;
  const nonWageIncome =
    (r.federal.taxableInterestCents ?? 0) +
    (r.federal.ordinaryDividendsCents ?? 0) +
    Math.abs(r.federal.scheduleD?.allowableCapitalGainLossCents ?? 0) +
    Math.abs(input.scheduleCNetProfitCents ?? 0);
  const warnings: string[] = [
    "MD505_FACTOR_BUNDLED: The AGI factor on Lines 29 and 26 is entered as 1.000000 on this PDF export and Lines 25-31 are reconciled plugs so Line 31 equals Maryland taxable income; verify the Form 505NR worksheet before filing.",
  ];
  if (nonWageIncome !== 0) {
    warnings.push(
      "MD505_INCOME_BUNDLED: Total income is entered on the wages line of this PDF export; verify the income columns on Page 2 before filing.",
    );
  }
  if (ptet.ptetTotalCents > 0) {
    warnings.push(
      "MD505_PTET_BUNDLED: Maryland pass-through entity tax credit is bundled on Form 505 Line 46 (refundable credits) so Line 47 total payments and balance reconcile against pre-PTET tax on Line 42; verify Form 502CR Part CC before filing.",
    );
  }
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  const putSplit = (dollarsField: string, centsField: string, cents: number): void => {
    const [dollars, centsPart] = splitDollarsCents(cents, r.federal.roundingMode ?? input.roundingMode);
    text[dollarsField] = dollars;
    text[centsField] = centsPart;
  };
  put(F.wagesFederal, fedAgi);
  put(F.wagesMaryland, mdAgi);
  put(F.wagesNonMaryland, Math.max(0, sumSafeCents([fedAgi, -mdAgi])));
  put(F.agiFederal17, fedAgi);
  put(F.agiMaryland17, mdAgi);
  put(F.agiNonMaryland17, Math.max(0, sumSafeCents([fedAgi, -mdAgi])));
  if (additions > 0) {
    put(F.otherAdditions19, additions);
    put(F.additionsTotal20, additions);
  }
  put(F.federalPlusAdditions21, fedPlusAdditions);
  put(F.subtractionsTotal24, Math.max(0, sumSafeCents([fedPlusAdditions, -mdAgi])));
  put(F.mdAgiBeforeNonMd25, mdAgi);
  put(F.deduction26a, mdDeduction);
  put(F.deductionAmount26, mdDeduction);
  put(F.netIncome27, Math.max(0, sumSafeCents([mdAgi, -mdDeduction])));
  put(F.exemptionTotal28, mdExemption);
  text[F.agiFactorWhole29] = "1";
  text[F.agiFactorFraction29] = "000000";
  put(F.exemptionAllowance30, mdExemption);
  put(F.taxableIncome31, s.taxableIncomeCents);
  put(F.tax32a, bracketTax);
  put(F.surtax32b, specialNonresidentTax);
  put(F.recapture32c, 0);
  put(F.capGainTax32d, capGainSurtax);
  put(F.totalTax32e, lineOf(s, "32e"));
  put(F.povertyCredit33, povertyCredit);
  put(F.otherCredits34, 0);
  put(F.totalCredits36, povertyCredit);
  put(F.taxAfterCredits37, ptet.prePtetTaxCents);
  put(F.totalTaxContributions43, ptet.prePtetTaxCents);
  putSplit(F.withholdingDollars44, F.withholdingCents44, withholding);
  putSplit(F.estimatedDollars46, F.estimatedCents46, s.estimatedPaymentsCents);
  putSplit(F.refundableDollars48, F.refundableCents48, refundable);
  putSplit(F.totalPaymentsDollars49, F.totalPaymentsCents49, totalPayments);
  putSplit(F.balanceDueDollars50, F.balanceDueCents50, s.amountOwedCents);
  putSplit(F.overpaymentDollars51, F.overpaymentCents51, s.refundCents);
  putSplit(F.appliedDollars52, F.appliedCents52, 0);
  putSplit(F.refundDollars53, F.refundCents53, s.refundCents);
  putSplit(F.totalDueDollars55, F.totalDueCents55, s.amountOwedCents);
  return { text, checkboxes: md505Checkboxes(input, mdUsesItemized(s, "505NR 10a")), warnings };
}

export { AZ_140NR_FIELDS, AZ_140PY_FIELDS, mapAz140NrFields, mapAz140PyFields } from "./az-pynr-field-maps.js";
