import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { computeMoveDateProration } from "../../tax/states/move-dates.js";
import type { FormFieldValues } from "../field-format.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  formatRatio4,
  mapStandard,
  otherStateCreditCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";
import { maForm1NrPyRadios, nj1040NrRadios } from "./state-radio-maps.js";

const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;

export const NJ_1040NR_FIELDS = {
  grossAllDollars: "41!@#@!#@!",
  grossAllCents: "41A!@#@!#@!",
  grossNjDollars: "36",
  grossNjCents: "36A",
  taxableDollars: "5157C__35ate34erdf",
  taxableCents: "51A57C__35ate34erdf57C__35ate34erdf57C__35ate34erdf",
  taxWorldwideDollars: "57A4757C__35ate34erdf57C__35ate34erdf",
  taxWorldwideCents: "57ae4757C__35ate34erdf57C__35ate34erdf57C__35ate34erdf",
  incomePercentage: "undefined_17",
  line42Amount: "41 NEW JERSEY TAX Multiply amount from line 39",
  line42Percentage: "x",
  njTaxDollars: "48",
  njTaxCents: "48A",
  balanceAfterCreditsDollars: "53",
  balanceAfterCreditsCents: "53A",
  totalTaxDueDollars: "56",
  totalTaxDueCents: "56A",
  withholdingDollars: "57B50",
  withholdingCents: "57be50",
  estimatedDollars: "57C__35ate34erdf",
  estimatedCents: "57ce__35ate34erdf_",
  totalPaymentsDollars: "57Caa3",
  totalPaymentsCents: "57ce57Caa3",
  taxDueDollars: "5857Caa3",
  taxDueCents: "58E57Caa3",
  overpaymentDollars: "57A",
  overpaymentCents: "57ae",
  balanceDueDollars: "63",
  balanceDueCents: "63a",
  refundDollars: "64",
  refundCents: "64a",
} as const;

export const MA_FORM1_NRPY_FIELDS = {
  federalAgi: "Line b Total federal adjusted gross income (from U.S. Form 1040, line 11a; 1040NR, line 11a)",
  residentDays: "Total days as Massachusetts resident",
  residentPercentage: "Total days as Massachusetts resident Percentage",
  sourceIncome: "line 14d. Total income this return. Add lines 14a through 14c",
  totalIncome: "line 14f. Total income. Add lines 14d and line 14e. See instructions",
  rentPaid: "line 18a. Enter the total qualified Massachusetts rent paid in 2025",
  rentalDeduction: "line 18. Enter the total qualified Massachusetts rent paid in 2025 divided by 2",
  exemption: "line 22. Part-year residents: Multiply line 22a by line 3. Nonresidents: Multiply line 22a by line 14g",
  taxableIncome: "line 25. Total Taxable 5.0% Income. Add Lines 23 And 24",
  taxPartB:
    "line 26. tax on 5.0% income (from tax table). if line 25 is more than $24,000, multiply by .05. Note: if choosing the optional 5.85% tax rate, fill in oval and see instructions",
  taxPartA: "line 27. total tax on income from schedule b. add lines 27a and 27b",
  surtax: "line 32b. 4% Surtax (from Schedule 4% Surtax, line 7)",
  totalTax: "line 32. Total tax. Subtract line 32c from the total of lines 32a and 32b",
  limitedIncomeCredit: "line 33. Limited Income Credit. Enclose Schedule NTS-L-NR/PY",
  otherStateCredit:
    "line 34. Income tax due to another state or jurisdiction (part-year residents only; from worksheet). Enclose Schedule OJC",
  taxAfterCredits: "line 36. Income tax after credits. subtract total of lines 33 through 35 from line 32. not less than 0",
  totalTaxLine41: "line 41. income tax after credits, contributions, use tax and hc penalty. add lines 36 through 40",
  withholding: "Line 42. Total Massachusetts income tax withheld. Add lines 38a through 38c",
  estimatedPayments: "line 44. 2025 Massachusetts estimated tax payments. Do not include line 43 amount",
  eitc: "line 47. line 47b multiplied by percentage in line 47c",
  childFamilyCredit: "line 50. child and family tax credit. multiply line 50a by line 50b",
  totalRefundableCredits: "line 52. total refundable credits. Add lines 47 through 51",
  totalPayments: "line 55. total. Add lines 42 through 46 and lines 52 through 54",
  overpayment:
    "line 56. overpayment. If line 41 is smaller than line 55, subtract line 41 from line 55. If line 41 is larger than line 55, go to line 59. If line 41 and line 55 are equal, enter 0 in line 58",
  refund: "line 58. This Is Your Refund. Subtract line 57 from line 56. Mail to: Massachusetts DOR, PO Box 7000, Boston, MA 02204",
  taxDue: "line 59. tax due. Subtract line 55 from line 41. Pay in full online at mass.gov/masstaxconnect",
} as const;

export const IL_SCHEDULE_NR_FIELDS = {
  ilBaseIncome:
    'Step 5: Line 46 - Subtract Line 45 from Line 41. If Line 45 is larger than Line 41, enter zero. This is your illinois base income.  If line 46 is zero, skip Lines 47 through 51, and enter "0" on line 52',
  totalBaseIncome: "Step 5: Line 47 - Enter the base income from Form IL-1040, Line 9",
  baseRatioLong:
    "Step 5: Line 48 - Divide Line 46 by Line 47 (round to three decimal places). Enter the appropriate decimal.  If Line 46 is greater than Line 47, enter 1.000",
  baseRatio: "step5-48",
  totalExemption: "Step 5: Line 49 - Enter your exemption allowance from your Form IL-1040, Line 10",
  proratedExemption: "Step 5: Line 50 - Multiply Line 49 by the decimal on Line 48. This is your Illinois exemption allowance",
  ilNetIncome:
    "Step 5: Line 51 - Subtract Line 50 from Line 46. This is your Illinois net income.  Enter the amount here and on your Form IL-1040, line 11",
  ilTax:
    "Step 5: Line 52 - Multiply the amount on Line 51 by 4.95% ( 0.0495). This amount may not be less than zero. Enter the amount here and on your Form IL-1040, Line 12. This is your tax",
  federalAgiTotal: "Step 3: Line 37 - Columm A Federal Total Enter your adjusted gross income as reported on your Form IL-1040, Line 1",
  ilPortionTotalIncome:
    "Step 4: Line 41 - Column B Illinois Portion Add Column B, Lines 38, 39, and 40. This is the Illinois portion of your total income",
} as const;

function njMoney(
  text: Record<string, string>,
  dollarsField: string,
  centsField: string,
  cents: number,
  mode: TaxCalculationResult["federal"]["roundingMode"],
): void {
  const effective = Math.max(0, mode === "wholeDollar" ? roundToWholeDollarsCents(cents) : cents);
  text[dollarsField] = String(Math.floor(effective / 100));
  text[centsField] = String(effective % 100).padStart(2, "0");
}

export function mapNj1040NrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = NJ_1040NR_FIELDS;
  const mode = r.federal.roundingMode;
  const ratio = apportionmentRatioOf(s, residency);
  const ostcCents = otherStateCreditCentsOf(s);
  const ptet = ptetPaymentExportAmounts(s);
  const prePtetTax = ptet.prePtetTaxCents;
  const text: Record<string, string> = {};
  const grossAll = stateLineCents(s, "29 A") ?? r.federal.agiCents;
  const grossNj = stateLineCents(s, "29 B") ?? apportionedCentsByRatio(grossAll, ratio);
  const taxable = stateLineCents(s, "39") ?? s.taxableIncomeCents;
  const worldwideTax = stateLineCents(s, "40") ?? sumSafeCents([prePtetTax, ostcCents]);
  const njTax = stateLineCents(s, "42") ?? sumSafeCents([prePtetTax, ostcCents]);
  const moneyPairs: Array<readonly [string, string, number]> = [
    [F.grossAllDollars, F.grossAllCents, grossAll],
    [F.grossNjDollars, F.grossNjCents, grossNj],
    [F.taxableDollars, F.taxableCents, taxable],
    [F.taxWorldwideDollars, F.taxWorldwideCents, worldwideTax],
    [F.njTaxDollars, F.njTaxCents, njTax],
    [F.balanceAfterCreditsDollars, F.balanceAfterCreditsCents, prePtetTax],
    [F.totalTaxDueDollars, F.totalTaxDueCents, prePtetTax],
    [F.withholdingDollars, F.withholdingCents, s.withholdingCents],
    [F.estimatedDollars, F.estimatedCents, s.estimatedPaymentsCents],
    [F.totalPaymentsDollars, F.totalPaymentsCents, ptet.totalPaymentsCents],
    [F.taxDueDollars, F.taxDueCents, s.amountOwedCents],
    [F.overpaymentDollars, F.overpaymentCents, s.refundCents],
    [F.balanceDueDollars, F.balanceDueCents, s.amountOwedCents],
    [F.refundDollars, F.refundCents, s.refundCents],
  ];
  for (const [dollarsField, centsField, cents] of moneyPairs) njMoney(text, dollarsField, centsField, cents, mode);
  const pct = (Math.max(0, ratio) * 100).toFixed(4);
  text[F.incomePercentage] = pct;
  text[F.line42Amount] = w(worldwideTax);
  text[F.line42Percentage] = pct;
  return {
    text,
    checkboxes: {},
    radios: nj1040NrRadios(input),
    warnings:
      ptet.ptetTotalCents > 0
        ? [
            `NJ_1040NR_PTET_BUNDLED: New Jersey Pass-Through Business Alternative Income Tax (BAIT) credit of $${w(ptet.ptetTotalCents)} is included in Line 55 total payments on this Form NJ-1040NR PDF export; enter it on the BAIT credit line and attach Schedule NJK-1 before filing.`,
          ]
        : [],
  };
}

export { mapVa760PyFields, mapVa763Fields, VA_760PY_FIELDS, VA_763_FIELDS } from "./va-pynr-field-maps.js";

export function mapMaForm1NrPyFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = MA_FORM1_NRPY_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const limited = line(s, "33");
  const ostcCents = otherStateCreditCentsOf(s);
  const ptet = ptetPaymentExportAmounts(s);
  const prePtetTax = ptet.prePtetTaxCents;
  const grossTax = sumSafeCents([prePtetTax, limited, ostcCents]);
  const taxAfterCredits = prePtetTax;
  const refundable = sumSafeCents([ptet.nonPtetRefundableCents, ptet.ptetTotalCents]);
  const totalIncomeCents = stateLineCents(s, "14f") ?? r.federal.agiCents;
  const extra: Array<readonly [string, string]> = [
    [F.sourceIncome, w(stateLineCents(s, "14d") ?? apportionedCentsByRatio(totalIncomeCents, ratio))],
    [F.totalIncome, w(totalIncomeCents)],
    [F.exemption, w(line(s, "22"))],
    [F.taxableIncome, w(stateLineCents(s, "25") ?? s.taxableIncomeCents)],
    [F.taxPartB, w(line(s, "26"))],
    [F.taxPartA, w(line(s, "27"))],
    [F.surtax, w(line(s, "32b"))],
    [F.totalTax, w(grossTax)],
    [F.taxAfterCredits, w(stateLineCents(s, "36") ?? taxAfterCredits)],
    [F.totalTaxLine41, w(prePtetTax)],
    [F.totalPayments, w(ptet.totalPaymentsCents)],
  ];
  if (line(s, "18") > 0) {
    extra.push([F.rentPaid, w(line(s, "18a"))], [F.rentalDeduction, w(line(s, "18"))]);
  }
  if (limited > 0) extra.push([F.limitedIncomeCredit, w(limited)]);
  if (ostcCents > 0) extra.push([F.otherStateCredit, w(ostcCents)]);
  if (line(s, "47") > 0) extra.push([F.eitc, w(line(s, "47"))]);
  if (line(s, "50") > 0) extra.push([F.childFamilyCredit, w(line(s, "50"))]);
  if (refundable > 0) extra.push([F.totalRefundableCredits, w(refundable)]);
  const allDays = input.taxYear % 4 === 0 ? 366 : 365;
  const proration = computeMoveDateProration(residency?.startDate, residency?.endDate, input.taxYear);
  const dateDays = proration.ok ? proration.residentDays : undefined;
  const resolvedResidentDays = residency?.residency === "part_year" ? (residency.residentDays ?? dateDays) : residency?.residentDays;
  if (resolvedResidentDays !== undefined) {
    const clampedDays = Math.min(allDays, Math.max(0, resolvedResidentDays));
    extra.push([F.residentDays, String(resolvedResidentDays)]);
    const pct = (clampedDays / allDays) * 100;
    extra.push([F.residentPercentage, pct >= 100 ? "100" : pct.toFixed(1)]);
  }
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: F.totalTaxLine41,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: [F.overpayment, F.refund],
      owed: F.taxDue,
    },
    extra,
  );
  mapped.radios = maForm1NrPyRadios(input, residency);
  if (ptet.ptetTotalCents > 0) {
    mapped.warnings.push(
      `MA_FORM1_NRPY_PTET_BUNDLED: Massachusetts Pass-Through Entity Excise credit of $${w(ptet.ptetTotalCents)} is included in Line 52 total refundable credits and Line 55 total payments on this Form 1-NR/PY PDF export; enter it on Line 51 (Schedule CMS) before filing.`,
    );
  }
  return mapped;
}

export function mapIlScheduleNrFields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = IL_SCHEDULE_NR_FIELDS;
  const ilBase = line(s, "NR 46");
  const totalBase = stateLineCents(s, "NR 47") ?? ilBase;
  const ratio3 = totalBase > 0 ? (ilBase / totalBase).toFixed(3) : formatRatio4(apportionmentRatioOf(s, residency)).slice(0, 5);
  const decimal = Number(ratio3) > 1 ? "1.000" : ratio3;
  const [ratioWhole = "0", ratioFrac = "000"] = decimal.split(".");
  const grossTax =
    stateLineCents(s, "IL 13") ?? sumSafeCents([s.totalTaxCents, otherStateCreditCentsOf(s), line(s, "NR 18"), -line(s, "21")]);
  const text: Record<string, string> = {
    [F.ilBaseIncome]: w(ilBase),
    [F.totalBaseIncome]: w(totalBase),
    [F.baseRatioLong]: ratioFrac.padEnd(3, "0").slice(0, 3),
    [F.baseRatio]: ratioWhole,
    [F.totalExemption]: w(line(s, "NR 49")),
    [F.proratedExemption]: w(line(s, "NR 50")),
    [F.ilNetIncome]: w(stateLineCents(s, "NR 51") ?? s.taxableIncomeCents),
    [F.ilTax]: w(grossTax),
    [F.federalAgiTotal]: w(stateLineCents(s, "1") ?? r.federal.agiCents),
  };
  return {
    text,
    checkboxes: {},
    warnings: [
      "IL_SCHEDULE_NR_COLUMNS_NOT_SEPARATED: Illinois Schedule NR Step 3/Step 4 income columns are not separately filled on this PDF export; Step 5 amounts (lines 46-52) are filled from the apportioned Illinois computation and the IL-1040 totals, so verify the Column A/Column B income detail before filing.",
    ],
  };
}
