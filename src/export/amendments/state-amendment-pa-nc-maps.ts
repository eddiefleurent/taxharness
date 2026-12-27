import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mapNcD400Fields, NC_D400_FIELDS } from "../states/nc-field-maps.js";
import { mapPa40Fields, pa40CreditAmounts, paTotalTaxableCentsOf } from "../states/pa-40-field-map.js";
import { stateLineCents, statePaymentsTotal, wholeDollarDigits } from "../states/state-field-map-kit.js";

const paRow = (line: string, label: string): readonly [string, string, string] => [
  `Line ${line}. A. ${label}`,
  `Line ${line}. B. ${label}`,
  `Line ${line}. C. ${label}`,
];

export const PA_40X_ROWS = {
  grossCompensation: paRow("1a", "Gross Compensation"),
  unreimbursedExpenses: paRow("1b", "Unreimbursed Employee Business Expenses"),
  netCompensation: paRow("1c", "Net Compensation"),
  interest: paRow("2", "Interest Income"),
  dividends: paRow("3", "Dividend and Capital Gains Distributions Income"),
  business: paRow("4", "Net Income or Loss from the Operation of a Business, Profession or Farm"),
  gains: paRow("5", "Net Gain or Loss from the Sale, Exchange or Disposition of Property"),
  rents: paRow("6", "Net Income or Loss from Rents, Royalties, Patents or Copyrights"),
  estateTrust: paRow("7", "Estate or Trust Income"),
  gambling: paRow("8", "Gambling and Lottery Winnings"),
  totalTaxable: paRow("9", "Total PA Taxable Income"),
  otherDeductions: paRow("10", "Other Deductions"),
  adjustedTaxable: paRow("11", "Adjusted PA Taxable Income"),
  taxLiability: paRow("12", "PA Tax Liability"),
  withholding: paRow("13", "Total PA Tax Withheld"),
  priorYearCredit: paRow("14", "Credit from your Tax Year Specific PA Income Tax return"),
  estimatedPayments: paRow("15", "Estimated Installment Payments"),
  extensionPayment: paRow("16", "Extension Payment"),
  nonresidentWithholding: paRow("17", "Nonresident Tax Withheld from PA Schedule(s) NRK-1"),
  totalWithholdingsPayments: paRow("18", "Total Withholdings and Payments"),
  taxForgiveness: paRow("21", "Tax Forgiveness Credit"),
  residentCredit: paRow("22", "Resident Credit"),
  otherCredits: paRow("23", "Other Credits"),
  totalPaymentsCredits: paRow("24", "Total Payments and Credits"),
  useTax: paRow("25", "Use Tax"),
  penalties: paRow("27", "Penalties and Interest"),
} as const;

const PA_40X_LOSS_CHECKBOXES = {
  business: ["Line 4 A. LOSS", "Line 4 C. LOSS"],
  gains: ["Line 5 A. LOSS", "Line 5 C. LOSS"],
  rents: ["Line 6 A. LOSS", "Line 6 C. LOSS"],
} as const;

export const PA_40X_FIELDS = {
  amendedTax: "Part 2 A. Amended PA tax liability from Line 12, Column C of Page 1",
  amendedPayments: "Part 2 B. Amended total payments and credits from Line 24, Column C of Page 1",
  taxLessPayments: "Part 2 C. Subtract Line B from Line A",
  priorOverpayment: "Part 2 D. Amount of the overpayment from your original return or any previously amended returns",
  useTax: "Part 2 E. Amount of your amended use tax from Line 25, Column C of Page 1",
  penalties: "Part 2 F. Amount of your amended penalties from Line 27, Column C of Page 1",
  subtotal: "Part 2 G. Add the amounts on Lines C, D, E and F",
  priorPaid: "Part 2 H. Amount of all payments made with your original return and all previously amended PA-40 returns",
  balance: "Part 2 I. Subtract Line H from Line G",
  explanation: "Part 3 – Provide description or explanation",
} as const;

export const PA_40X_FORM_PAGE_INDICES = [0, 1] as const;
export const PA_40_AMENDED_CHECKBOX = "Amended Return";

export const NC_SCHEDULE_AM_FIELDS = {
  calendarYear: "y_d400schAwf_CalendarYear",
  explanation: "y_d400schAwf_explanationofchanges",
  additionalIncome: "y_d400schAMwf_Additional",
  taxCredits: "y_d400schAMwf_Tax",
  scheduleA: "y_d400schAMwf_AdjustmentsD400SchA",
  others: "y_d400schAMwf_Others",
} as const;

export const NC_SCHEDULE_AM_FORM_PAGE_INDICES = [1] as const;
export const NC_D400_FORM_PAGE_INDICES = [1, 2] as const;

export const NC_D400_AMENDED_FIELDS = {
  amendedCheckbox: "y_d400wf_amendedreturn",
  additionalPayments: "y_d400wf_li22_pg2_good",
  previousRefunds: "y_d400wf_li24_pg2_good",
} as const;

const wholeCents = roundToWholeDollarsCents;
const w = wholeDollarDigits;

type PaRowKey = keyof typeof PA_40X_ROWS;

function paColumn(s: StateReturnResult): Record<PaRowKey, number> {
  const line = (n: string): number => wholeCents(stateLineCents(s, n) ?? 0);
  const credits = pa40CreditAmounts(s);
  const taxForgiveness = wholeCents(credits.forgivenessCents);
  const residentCredit = wholeCents(credits.residentCreditCents);
  const otherCredits = wholeCents(credits.otherCreditsCents);
  const withholding = wholeCents(sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]));
  const estimated = wholeCents(s.estimatedPaymentsCents);
  const taxable = wholeCents(s.taxableIncomeCents);
  const line18 = sumSafeCents([withholding, estimated]);
  return {
    grossCompensation: line("1"),
    unreimbursedExpenses: 0,
    netCompensation: line("1"),
    interest: line("2"),
    dividends: line("3"),
    business: line("4"),
    gains: line("5"),
    rents: line("6"),
    estateTrust: 0,
    gambling: 0,
    totalTaxable: wholeCents(paTotalTaxableCentsOf(s)),
    otherDeductions: line("10"),
    adjustedTaxable: taxable,
    taxLiability: wholeCents(credits.grossTaxCents),
    withholding,
    priorYearCredit: 0,
    estimatedPayments: estimated,
    extensionPayment: 0,
    nonresidentWithholding: 0,
    totalWithholdingsPayments: line18,
    taxForgiveness,
    residentCredit,
    otherCredits,
    totalPaymentsCredits: sumSafeCents([line18, taxForgiveness, residentCredit, otherCredits]),
    useTax: 0,
    penalties: 0,
  };
}

export function mapPa40XFields(
  beforeState: StateReturnResult,
  afterState: StateReturnResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
): FormFieldValues {
  const F = PA_40X_FIELDS;
  const original = new Map<string, number>(Object.entries(paColumn(beforeState)));
  const correctedColumn = paColumn(afterState);
  const corrected = new Map<string, number>(Object.entries(correctedColumn));
  const text: Record<string, string> = {};
  for (const [rowKey, [fa, fb, fc]] of Object.entries(PA_40X_ROWS)) {
    const a = original.get(rowKey) ?? 0;
    const c = corrected.get(rowKey) ?? 0;
    text[fa] = w(Math.abs(a));
    text[fb] = w(sumSafeCents([c, -a]));
    text[fc] = w(Math.abs(c));
  }
  const checkboxes: Record<string, boolean> = {};
  for (const [rowKey, [lossA, lossC]] of Object.entries(PA_40X_LOSS_CHECKBOXES)) {
    checkboxes[lossA] = (original.get(rowKey) ?? 0) < 0;
    checkboxes[lossC] = (corrected.get(rowKey) ?? 0) < 0;
  }
  const lineA = correctedColumn.taxLiability;
  const lineB = correctedColumn.totalPaymentsCredits;
  const lineC = sumSafeCents([lineA, -lineB]);
  const lineD = wholeCents(stateReport.settlement?.priorOverpaymentCents ?? 0);
  const lineE = correctedColumn.useTax;
  const lineF = correctedColumn.penalties;
  const lineG = sumSafeCents([lineC, lineD, lineE, lineF]);
  const lineH = wholeCents(stateReport.settlement?.priorPaidCents ?? 0);
  text[F.amendedTax] = w(lineA);
  text[F.amendedPayments] = w(lineB);
  text[F.taxLessPayments] = w(lineC);
  text[F.priorOverpayment] = w(lineD);
  text[F.useTax] = w(lineE);
  text[F.penalties] = w(lineF);
  text[F.subtotal] = w(lineG);
  text[F.priorPaid] = w(lineH);
  text[F.balance] = w(sumSafeCents([lineG, -lineH]));
  text[F.explanation] = report.explanation.slice(0, 320);
  return { text, checkboxes, warnings: [] };
}

export function mapPa40AmendedFields(
  input: TaxReturnInputDraft,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
): FormFieldValues {
  const base = mapPa40Fields(input, afterState, after);
  return { ...base, checkboxes: { ...base.checkboxes, [PA_40_AMENDED_CHECKBOX]: true } };
}

export function mapNcScheduleAmFields(input: TaxReturnInputDraft, report: AmendmentReport): FormFieldValues {
  const F = NC_SCHEDULE_AM_FIELDS;
  const category = /Correction category: (\w+)/.exec(report.explanation)?.[1] ?? "other";
  return {
    text: { [F.calendarYear]: String(input.taxYear ?? ""), [F.explanation]: report.explanation.slice(0, 256) },
    checkboxes: {
      [F.additionalIncome]: category === "income",
      [F.taxCredits]: category === "credits",
      [F.scheduleA]: category === "deductions",
      [F.others]: category !== "income" && category !== "credits" && category !== "deductions",
    },
    warnings: [],
  };
}

export function mapNcD400AmendedFields(
  input: TaxReturnInputDraft,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
  stateReport: StateAmendmentReport,
): FormFieldValues {
  const F = NC_D400_FIELDS;
  const A = NC_D400_AMENDED_FIELDS;
  const base = mapNcD400Fields(input, afterState, after);
  const line19 = wholeCents(afterState.totalTaxCents);
  const line22 = wholeCents(stateReport.settlement?.priorPaidCents ?? 0);
  const line23 = sumSafeCents([wholeCents(statePaymentsTotal(afterState)), line22]);
  const line24 = wholeCents(stateReport.settlement?.priorOverpaymentCents ?? 0);
  const net = sumSafeCents([line23, -line24]);
  const due = Math.max(0, sumSafeCents([line19, -net]));
  const overpayment = Math.max(0, sumSafeCents([net, -line19]));
  const warnings = [...base.warnings];
  if (net < 0) {
    warnings.push(
      `NC_D400_LINE25_NEGATIVE: Amended Form D-400 Line 23 is less than Line 24 previous refunds by $${w(-net)}; Line 25 is shown as 0 and the difference is included in Line 26a tax due per the Line 25 instructions; verify before filing.`,
    );
  }
  return {
    text: {
      ...base.text,
      [A.additionalPayments]: w(line22),
      [F.totalPayments]: w(line23),
      [A.previousRefunds]: w(line24),
      [F.netPayments]: w(Math.max(0, net)),
      [F.taxDue]: w(due),
      [F.amountDue]: w(due),
      [F.overpayment]: w(overpayment),
      [F.refund]: w(overpayment),
    },
    checkboxes: { ...base.checkboxes, [A.amendedCheckbox]: true },
    warnings,
  };
}
