import { ne1040nFieldForYear } from "../states/ne-1040n-field-names.js";
import { NJ_1040X_FIELDS as NJ } from "./state-amendment-nj-map.js";

export interface LineSumTerm {
  field: string;
  sign?: 1 | -1;
  negField?: string;
  centsField?: string;
}

export interface LineSumCheck {
  label: string;
  left: readonly LineSumTerm[];
  right: readonly LineSumTerm[];
  maxRoundingDiffDollars?: number;
  floorZero?: boolean;
}

const term = (field: string, sign: 1 | -1 = 1, negField?: string, centsField?: string): LineSumTerm => ({
  field,
  ...(sign === -1 ? { sign } : {}),
  ...(negField ? { negField } : {}),
  ...(centsField ? { centsField } : {}),
});
const terms = (fields: readonly string[]): LineSumTerm[] => fields.map((f) => term(f));
const sumCheck = (label: string, left: readonly LineSumTerm[], right: readonly LineSumTerm[]): LineSumCheck => ({ label, left, right });

export function neAmendmentLineSumsForYear(taxYear: number): readonly LineSumCheck[] {
  if (taxYear !== 2026) return RESIDENT_AMENDMENT_LINE_SUMS.NE;
  const rename = (field: string) => ne1040nFieldForYear(field, taxYear);
  const renameTerm = (item: LineSumTerm): LineSumTerm => ({ ...item, field: rename(item.field) });
  return RESIDENT_AMENDMENT_LINE_SUMS.NE.map((check) => ({
    ...check,
    label: check.label.replace(/Line (\d+)/g, (_match, line: string) => `Line ${rename(line)}`),
    left: check.left.map(renameTerm),
    right: check.right.map(renameTerm),
  }));
}
const coq = (n: number, sign: 1 | -1 = 1) => term(`Form Question ${n}`, sign);
const RI_P2 = "topmostSubform[0].Page2[0].";
const riTerm = (name: string, sign: 1 | -1 = 1, centsName?: string): LineSumTerm =>
  term(`${RI_P2}${name}[0]`, sign, undefined, `${RI_P2}${centsName ?? `${name}-00`}[0]`);

const nj = (d: string, c: string, sign: 1 | -1 = 1): LineSumTerm => term(d, sign, undefined, c);
const flooredCheck = (label: string, left: readonly LineSumTerm[], right: readonly LineSumTerm[]): LineSumCheck => ({
  ...sumCheck(label, left, right),
  floorZero: true,
});
const NJ_FIELDS: Readonly<Record<string, string>> = NJ;
const NJ_INC = ["wages", "interest", "dividends", "business", "gains", "pension", "partnership", "sCorp", "rents", "otherIncome"] as const;
const njCol = (col: "Orig" | "Amended"): LineSumCheck[] => {
  const p = (base: string, sign: 1 | -1 = 1) => nj(NJ_FIELDS[`${base}${col}Dollars`] ?? "", NJ_FIELDS[`${base}${col}Cents`] ?? "", sign);
  return [
    sumCheck(
      `${col} Line 27 = sum(Lines 15..26)`,
      [p("totalIncome")],
      NJ_INC.map((b) => p(b)),
    ),
    sumCheck(`${col} Line 28c = Line 28a + Line 28b`, [p("totalExcl")], [p("pensionExcl"), p("otherExcl")]),
    flooredCheck(`${col} Line 29 = max(0, Line 27 - Line 28c)`, [p("grossIncome")], [p("totalIncome"), p("totalExcl", -1)]),
    sumCheck(`${col} Line 38 = Line 30 + Line 31`, [p("totalDeductions")], [p("exemptions"), p("medical")]),
    flooredCheck(`${col} Line 39 = max(0, Line 29 - Line 38)`, [p("taxableBeforeProp")], [p("grossIncome"), p("totalDeductions", -1)]),
    flooredCheck(`${col} Line 42 = max(0, Line 39 - Line 41)`, [p("taxable")], [p("taxableBeforeProp"), p("propTaxDed", -1)]),
  ];
};

const roundedSumCheck = (label: string, left: readonly LineSumTerm[], right: readonly LineSumTerm[]): LineSumCheck => ({
  ...sumCheck(label, left, right),
  maxRoundingDiffDollars: 1,
});
export const exactLineSums = (checks: readonly LineSumCheck[]): LineSumCheck[] =>
  checks.map(({ label, left, right, floorZero }) => ({ ...sumCheck(label, left, right), ...(floorZero ? { floorZero } : {}) }));

export const RESIDENT_AMENDMENT_LINE_SUMS = {
  IL: [
    sumCheck(
      "Line 32 = Line 25 + Line 26 + Line 28 + Line 29 + Line 30 + Line 31",
      [term("Corrected total payments and refundable credit")],
      terms([
        "Corrected Illinois Income Tax withheld",
        "Corrected estimated payments",
        "Corrected pass-through entity tax credit",
        "Corrected Earned Income Tax Credit",
        "Corrected Child Tax credit from Schedule IL-E/EITC",
        "Corrected total amount paid",
      ]),
    ),
    sumCheck(
      "Line 33 - Line 34 = Line 32 - Line 24",
      [term("Correct if Line 32 is greater"), term("Corrected if Line 24 is greater", -1)],
      [term("Corrected total payments and refundable credit"), term("Correted total tax from Line 23", -1)],
    ),
    sumCheck(
      "Line 36 - Line 39 = Line 33 - Line 34 - Line 35",
      [term("Corrected overpayment"), term("Corrected amount you owe", -1)],
      [
        term("Correct if Line 32 is greater"),
        term("Corrected if Line 24 is greater", -1),
        term("Corrected overpayment, if any, as shown", -1),
      ],
    ),
    sumCheck(
      "Line 37 = Line 36 - Line 38",
      [term("Corrected amount from Line 36")],
      [term("Corrected overpayment"), term("Corrected Subtract Line 38", -1)],
    ),
  ],
  MA: [
    sumCheck(
      "Line 37 = Line 32 + Line 36",
      [term("line 37. Income Tax After Credits, Contributions, Use Tax And Hc Penalty. Add lines 32 through 36")],
      terms([
        "line 32. Income Tax After Credits. Subtract total of lines 29 through 31 from line 28. Not less than 0",
        "line 36. Amended Return Only. Overpayment from original return. Not less than 0. See instructions",
      ]),
    ),
    sumCheck(
      "Line 51 = Line 38 + Line 40 + Line 42 + Line 48",
      [term("line 51. Total. Add lines 38 through 42 and lines 48 through 50")],
      terms([
        "Line 38. Total Massachusetts income tax withheld. Add lines 38a through 38c",
        "Line 40. 2025 Massachusetts estimated tax payments. Do not include line 39 amount",
        "line 42. Amended Return Only. Payments made with original return. Not less than 0. See instructions",
        "line 48. Total Refundable Credits. Add lines 43 through 47",
      ]),
    ),
    sumCheck(
      "Line 52 - Line 55 = Line 51 - Line 37",
      [
        term(
          "line 52. Overpayment. If line 37 is smaller than line 51, subtract line 37 from line 51. If line 37 is larger than line 51, go to line 55. If line 37 and line 51 are equal, enter 0 in line 54",
        ),
        term("line 55. Tax Due. Subtract line 51 from line 37. Pay in full online at mass.gov/masstaxconnect", -1),
      ],
      [
        term("line 51. Total. Add lines 38 through 42 and lines 48 through 50"),
        term("line 37. Income Tax After Credits, Contributions, Use Tax And Hc Penalty. Add lines 32 through 36", -1),
      ],
    ),
    sumCheck(
      "Line 54 = Line 52",
      [term("line 54. This Is Your Refund. Subtract line 53 from line 52. Mail to: Massachusetts DOR, PO Box 7000, Boston, MA 02204")],
      [
        term(
          "line 52. Overpayment. If line 37 is smaller than line 51, subtract line 37 from line 51. If line 37 is larger than line 51, go to line 55. If line 37 and line 51 are equal, enter 0 in line 54",
        ),
      ],
    ),
  ],
  KS: [
    sumCheck(
      "Line 27 = sum(Lines 19..25) - Line 26",
      [term("27 total refundable credits, add lines 19 - 25 and subtract line 26", 1, "27 if a negative check this field")],
      [
        term("19 kansas income tax withheld from w2 and or 1099s"),
        term("20 estimated tax paid"),
        term("21 amount paid with kansas extension"),
        term("22 refundable portion of earned income tax credit"),
        term("23 refundable portion of tax credits"),
        term("24 payments remitted with original return"),
        term("25 credit for tax paid on the K-120S, enlcose K-9"),
        term("26 overpayment from original return", -1),
      ],
    ),
    sumCheck(
      "Line 33 - Line 28 = Line 27 - Line 18",
      [
        term("33 overpayment, if line 18 is less than 27 enter differnce here"),
        term("28 underpayment, if line 18 is greater than line 27 enter the difference here", -1),
      ],
      [
        term("27 total refundable credits, add lines 19 - 25 and subtract line 26", 1, "27 if a negative check this field"),
        term("18 total tax balance, subtract lines 17 from line 16; Cannot be less than zero", -1),
      ],
    ),
    sumCheck(
      "Line 32 = Line 28",
      [term("32 amount you owe, add lines 28 - 31 and any entries on lines 35 - 42")],
      [term("28 underpayment, if line 18 is greater than line 27 enter the difference here")],
    ),
    sumCheck(
      "Line 43 = Line 33",
      [term("43 refund, subtract lines 34 - 42 from line 33")],
      [term("33 overpayment, if line 18 is less than 27 enter differnce here")],
    ),
  ],
  KY: [
    sumCheck("Line 30 = Line 28 + Line 29", [term("740Line30")], terms(["740Line28", "740Line29"])),
    sumCheck(
      "Line 32 = Line 31a + Line 31b + Line 31g + Line 31h",
      [term("740Line32")],
      terms(["740Line31a", "740Line31b", "740Line31g", "740Line31h"]),
    ),
    sumCheck(
      "Line 37 - Line 33 = Line 32 - Line 30",
      [term("740Line37"), term("740Line33", -1)],
      [term("740Line32"), term("740Line30", -1)],
    ),
    sumCheck("Line 36 = Line 33", [term("740Line36")], [term("740Line33")]),
    sumCheck("Line 41 = Line 37", [term("740Line41")], [term("740Line37")]),
  ],
  OH: [
    sumCheck("L17 = L14 + L15 + L16", [term("L17")], terms(["L14", "L15", "L16"])),
    sumCheck("L19 = L17 - L18", [term("L19", 1, "L19_NEG")], [term("L17"), term("L18", -1)]),
    sumCheck("L23 - L20 = L19 - L13", [term("L23"), term("L20", -1)], [term("L19", 1, "L19_NEG"), term("L13", -1)]),
    sumCheck("L22 = L20", [term("L22")], [term("L20")]),
    sumCheck("L26 = L23", [term("L26")], [term("L23")]),
  ],
  MI: [
    sumCheck(
      "Line 34 = sum(Lines 26..33c)",
      [term("Line 34")],
      terms(["Line 26", "Line 27", "Line 28b", "Line 29", "Line 30", "Line 31", "Line 32", "Line 33c"]),
    ),
    sumCheck("Line 37 - Line 36 = Line 34 - Line 25", [term("Line 37"), term("Line 36", -1)], [term("Line 34"), term("Line 25", -1)]),
    sumCheck("Line 39 = Line 37 - Line 38", [term("Line 39")], [term("Line 37"), term("Line 38", -1)]),
  ],
  MN: [
    sumCheck(
      "Line 24 = sum(15C..22C) + Line 23",
      [term("24")],
      terms(["undefined_13", "undefined_14", "1_11", "2_11", "1_13", "2_13", "1_15", "2_15", "23"]),
    ),
    sumCheck("Line 26 = Line 24 - Line 25", [term("26")], [term("24"), term("25", -1)]),
    sumCheck("Line 27 - Line 29 = Line 26 - Line 14C", [term("27"), term("29", -1)], [term("26"), term("undefined_11", -1)]),
    sumCheck("Line 31 = Line 29 + Line 30", [term("31")], terms(["29", "30"])),
    sumCheck("Line 33 = Line 31 + Line 32", [term("33")], terms(["31", "32"])),
  ],
  CO: [
    sumCheck(
      "Line 33 = sum(Lines 24..32)",
      [coq(33)],
      [24, 25, 26, 27, 44, 29, 30, 31, 32].map((n) => coq(n)),
    ),
    sumCheck("Line 39 = Line 33 + Line 38", [coq(39)], [coq(33), coq(38)]),
    sumCheck("Line 40 - Line 42 = Line 39 - Line 23", [coq(40), coq(43, -1)], [coq(39), coq(23, -1)]),
    sumCheck("Line 46 = Line 44 + Line 45", [coq(48)], [coq(46), coq(47)]),
    sumCheck(
      "Line 50 = sum(Lines 46..49)",
      [coq(59)],
      [48, 49, 50, 58].map((n) => coq(n)),
    ),
    sumCheck("Line 53 = Line 51 + Line 52", [coq(53)], [coq(51), coq(52)]),
    sumCheck("Line 55 = Line 53 - Line 54", [coq(55)], [coq(53), coq(54, -1)]),
  ],
  AL: [
    sumCheck(
      "TOTPMT = TOTALWH + ESTMEXTSIONPMT + REFUNDABLERC + AMENDEDPAYMENTS",
      [term("TOTPMT")],
      terms(["TOTALWH", "ESTMEXTSIONPMT", "REFUNDABLERC", "AMENDEDPAYMENTS"]),
    ),
    sumCheck(
      "ADJUSTEDTOTALPAYMENTS = TOTPMT - AMENDEDRETURNONLY",
      [term("ADJUSTEDTOTALPAYMENTS")],
      [term("TOTPMT"), term("AMENDEDRETURNONLY", -1)],
    ),
    sumCheck(
      "OVERPAID - AMTOWE = ADJUSTEDTOTALPAYMENTS - TOTTAXLIB",
      [term("OVERPAID"), term("AMTOWE", -1)],
      [term("ADJUSTEDTOTALPAYMENTS"), term("TOTTAXLIB", -1)],
    ),
    sumCheck("REFTOYOU = OVERPAID", [term("REFTOYOU")], [term("OVERPAID")]),
  ],
  AR: [
    sumCheck("Line 44 = Line 39a + Line 40 + Prior Paid", [term("F_NR-3-7")], terms(["F_NR-3-1", "F_NR-3-2", "F_NR-3-4"])),
    sumCheck("Line 46 = Line 44 - Prior Refund", [term("F_NR-3-9")], [term("F_NR-3-7"), term("F_NR-3-8", -1)]),
    sumCheck(
      "Line 47 - Line 51 = Line 46 - Line 38",
      [term("F_NR-3-10"), term("F_NR-3-14", -1)],
      [term("F_NR-3-9"), term("F_NR0-2-74", -1)],
    ),
    sumCheck("Line 50 = Line 47", [term("F_NR-3-13")], [term("F_NR-3-10")]),
    sumCheck("Line 52c = Line 51", [term("F_NR-3-17")], [term("F_NR-3-14")]),
  ],
  UT: [
    roundedSumCheck("Line 6 = Line 4 + Line 5", [term("40 Line 6")], terms(["40 Line 4", "40 Line 5"])),
    roundedSumCheck("Line 13 = Line 11 + Line 12", [term("40 Line 13")], terms(["40 Line 11", "40 Line 12"])),
    sumCheck("Line 32 = Line 27 + Line 29", [term("40 Line 32")], terms(["40 Line 27", "40 Line 29"])),
    sumCheck("Line 38 = Line 33 + Line 34 + Line 35", [term("40 Line 38")], terms(["40 Line 33", "40 Line 34", "40 Line 35"])),
    sumCheck(
      "Line 42 - Line 39 = Line 38 - Line 32",
      [term("40 Line 42"), term("40 Line 39", -1)],
      [term("40 Line 38"), term("40 Line 32", -1)],
    ),
    sumCheck("Line 41 = Line 39", [term("40 Line 41")], [term("40 Line 39")]),
  ],
  ID: [
    sumCheck(
      "Line 50 = Line 43 + Line 46 + Line 47 + Line 48",
      [term("PymntOtherCreditL50 Total 3")],
      terms(["FoodCreditL43-1 Amount 1", "PymntOtherCreditL46", "PymntOtherCreditL47", "PymntOtherCreditL48-4 Amount 3"]),
    ),
    sumCheck(
      "Line 55 - Line 54 = Line 50 - Line 41",
      [term("TxDueRefundL55"), term("TxDueRefundL54", -1)],
      [term("PymntOtherCreditL50 Total 3"), term("DonationsL41", -1)],
    ),
    sumCheck("AmendL58 = Line 54 - Line 55", [term("AmendL58")], [term("TxDueRefundL54"), term("TxDueRefundL55", -1)]),
    sumCheck("AmendL61 = AmendL58 + AmendL59 - AmendL60", [term("AmendL61")], [term("AmendL58"), term("AmendL59"), term("AmendL60", -1)]),
  ],
  NE: [
    sumCheck("Line 53 = sum(36..44) + Line 52", [term("53")], terms(["36", "37", "38", "39", "40", "42", "44", "52"])),
    sumCheck("Line 55 = Line 53 - Line 54", [term("55")], [term("53"), term("54", -1)]),
    sumCheck("Line 60 - Line 59 = Line 55 - Line 35", [term("60"), term("59", -1)], [term("55"), term("35", -1)]),
    sumCheck("Line 63 = Line 60", [term("63")], [term("60")]),
  ],
  MT: [
    sumCheck(
      "Line 21 = Line 11 + Line 12 + Line 15 + Line 18 - Line 20",
      [term("Page 1 Line 21")],
      [term("Page 1 Line 11"), term("Page 1 Line 12"), term("Page 1 Line 15"), term("Page 1 Line 18"), term("Page 1 Line 20", -1)],
    ),
    sumCheck(
      "Line 23 - Line 22 = Line 21 - Line 10",
      [term("Page 1 Line 23"), term("Page 1 Line 22", -1)],
      [term("Page 1 Line 21"), term("Page 1 Line 10", -1)],
    ),
    sumCheck("Line 26 = Line 23", [term("Page 1 Line 26")], [term("Page 1 Line 23")]),
  ],
  DE: [
    sumCheck("Line 48 = Line 40 + Line 34", [term("ln48ColB")], terms(["ln40ColB", "ln34ColB"])),
    sumCheck("Line 50 = Line 48 + Line 49", [term("ln50ColB")], terms(["ln48ColB", "ln49ColB"])),
    sumCheck("Line 53 = Line 50 - Line 51 - Line 52", [term("ln53ColB")], [term("ln50ColB"), term("ln51ColB", -1), term("ln52ColB", -1)]),
    sumCheck("Line 55 - Line 54 = Line 53 - Line 33", [term("ln55ColB"), term("ln54ColB", -1)], [term("ln53ColB"), term("ln33ColB", -1)]),
    sumCheck("Line 58 = Line 54 + Line 57", [term("ln58ColB")], terms(["ln54ColB", "ln57ColB"])),
    sumCheck("Line 59 = Line 55 - Line 56", [term("ln59ColB")], [term("ln55ColB"), term("ln56ColB", -1)]),
  ],
  DC: [
    sumCheck(
      "TOTAL_PAYMENT = TOTALCR + DC_TAX_WITHHELD + EST_PMT + EXTEN + TAX AMEND PAID",
      [term("TOTAL_PAYMENT")],
      terms(["TOTALCR", "DC_TAX_WITHHELD", "EST_PMT", "EXTEN", "TAX AMEND PAID"]),
    ),
    sumCheck(
      "OVERPAYMENT - TAX_DUE = TOTAL_PAYMENT - TAX AMEND REF - D40_Line_26",
      [term("OVERPAYMENT"), term("TAX_DUE", -1)],
      [term("TOTAL_PAYMENT"), term("TAX AMEND REF", -1), term("D40_Line_26", -1)],
    ),
    sumCheck("TOTAL AMOUNT DUE = TAX_DUE", [term("TOTAL AMOUNT DUE")], [term("TAX_DUE")]),
    sumCheck("NET_REFUND = OVERPAYMENT", [term("NET_REFUND")], [term("OVERPAYMENT")]),
  ],
  WI: [
    sumCheck(
      "Line 37 = sum(Lines 28..36)",
      [term("37")],
      terms(["line28", "line29", "line30", "line31a", "line31b", "line32", "33", "34", "35", "36"]),
    ),
    sumCheck("Line 39 = Line 37 - Line 38", [term("39")], [term("37"), term("38", -1)]),
    sumCheck("Line 40 - Line 43 = Line 39 - Line 27", [term("40"), term("43", -1)], [term("39"), term("27", -1)]),
    sumCheck("Line 41 = Line 40 - Line 42", [term("41")], [term("40"), term("42", -1)]),
    sumCheck("Line 45 = Line 43 + Line 44", [term("45")], terms(["43", "44"])),
  ],
  RI: [
    sumCheck(
      "Line 14g = sum(14a..14f)",
      [riTerm("TotalPaymentsAndCredits")],
      [
        riTerm("RIWithholding"),
        riTerm("EstimatedTaxPayments"),
        riTerm("PropertyTaxReliefCredit"),
        riTerm("RIEarnedIncomeCredit"),
        riTerm("RIResidentialLeadPaintCredit"),
        riTerm("OtherPayments"),
      ],
    ),
    sumCheck(
      "Line 14i = Line 14g - Line 14h",
      [riTerm("NetPayments")],
      [riTerm("TotalPaymentsAndCredits"), riTerm("PreviouslyIssuedRefunds", -1)],
    ),
    sumCheck(
      "Line 16 - Line 15a = Line 14i - Line 13b",
      [riTerm("AmountOverpaid"), riTerm("AmountDue", -1)],
      [riTerm("NetPayments"), riTerm("TotalRITax", -1, "RIIncomeTax-00")],
    ),
    sumCheck("Line 15c = Line 15a + Line 15b", [riTerm("TotalAmountDue")], [riTerm("AmountDue"), riTerm("UnderestimatingInterestDue")]),
    sumCheck("Line 17 = Line 16 - Line 18", [riTerm("AmountToBeRefunded")], [riTerm("AmountOverpaid"), riTerm("AmountToBeApplied", -1)]),
  ],
  NJ: [
    ...njCol("Orig"),
    ...njCol("Amended"),
    sumCheck(
      "Line 69 = Line 67 - Line 68",
      [nj(NJ.netPaymentsDollars, NJ.netPaymentsCents)],
      [nj(NJ.totalPaymentsDollars, NJ.totalPaymentsCents), nj(NJ.priorOverpaymentDollars, NJ.priorOverpaymentCents, -1)],
    ),
    sumCheck(
      "Line 71 - Line 70 = Line 69 - Line 54",
      [nj(NJ.overpaymentDollars, NJ.overpaymentCents), nj(NJ.amountOwedDollars, NJ.amountOwedCents, -1)],
      [nj(NJ.netPaymentsDollars, NJ.netPaymentsCents), nj(NJ.totalTaxAmendedDollars, NJ.totalTaxAmendedCents, -1)],
    ),
    sumCheck(
      "Line 72a + Line 72b = Line 71",
      [nj(NJ.refundDollars, NJ.refundCents), nj(NJ.creditedDollars, NJ.creditedCents)],
      [nj(NJ.overpaymentDollars, NJ.overpaymentCents)],
    ),
  ],
} as const;
