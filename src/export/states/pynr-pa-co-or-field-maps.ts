import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { CO_DR0104_FIELDS } from "./co-az-md-in-field-maps.js";
import { applyPa40CreditsAndScheduleWarnings, PA_40_FIELDS } from "./pa-40-field-map.js";
import { pa40Checkboxes } from "./state-checkbox-maps.js";
import {
  apportionedCentsByUncappedRatio,
  apportionmentRatioOf,
  formatRatio4,
  mapStandard,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";
import { coDr0104PnRadios, coDr0104Radios } from "./state-radio-maps.js";
import { stateScheduleAttachments } from "./state-schedule-attachments.js";

export const PA_NRH_FIELDS = {
  daysInYear: "A-1. Total number of days in the tax year",
  weekendDays: "A-2a. Saturdays, Sundays and holidays",
  sickDays: "A-2b. Sick, illness or disability days",
  vacationDays: "A-2c. Vacation or leave days",
  nonworkingDays: "A-2. Total number of nonworking days",
  daysWorked: "A-3. Total number of days worked in the tax year",
  paDaysWorked: "A-4. Total number of days worked within Pennsylvania during the tax year",
  workingFraction: "A-5. Working days apportionment fraction",
  grossCompensation: "C-9. Gross taxable compensation from Form W-2 or pay stubs",
  workingPercentageC: "C-10. Working days apportionment percentage from Line 5 in Section A above",
  businessPercentageC: "C-11. Business volume apportionment percentage from Line 8 in Section B above",
  apportionedCompensation: "C-12. Apportioned PA gross taxable compensation",
  allowableExpenses: "D-13. Total allowable expenses from PA Schedule UE",
  workingPercentageD: "D-14. Working day apportionment percentage from Line 5 in Section A",
  businessPercentageD: "D-15. Business volume apportionment percentage from Line 8 in Section B above",
  apportionedExpenses: "D-16. Apportioned PA allowable employee business expenses",
  correctCompensation: "E-17. Correct PA gross taxable compensation from Form W-2",
  apportionedFromC: "E-18. Apportioned PA gross taxable compensation from Section C, Line 12 above",
  reimbursements: "E-19. Apportioned reimbursements for expenses not included in your Form W-2",
  totalCompensation: "E-20. Total PA gross taxable compensation",
  apportionedExpensesE: "E-21. Apportioned PA employee business expenses from Section D, Line 16 above",
  netCompensation: "E-22. Net taxable/apportioned PA gross taxable compensation",
  taxYear: "YEAR",
} as const;

export const CO_DR0104PN_FIELDS = {
  beginningTaxpayer: "Beginning Date for Taxpayer",
  endingTaxpayer: "Ending Date for Taxpayer",
  beginningSpouse: "Beginning Date for Taxpayers Spouse",
  endingSpouse: "Ending Date for Taxpayers Spouse 2",
  wagesFederal: "Federal Infomation Line 4",
  wagesColorado: "Colorado Information Line 5",
  interestFederal: "Federal Infomation Line 6",
  interestColorado: "Colorado Information Line 7",
  unemploymentFederal: "Federal Infomation Line 8",
  unemploymentColorado: "Colorado Information Line 9",
  capitalFederal: "Federal Infomation Line 10",
  capitalColorado: "Colorado Information Line 11",
  retirementFederal: "Federal Infomation Line 12",
  retirementColorado: "Colorado Information Line 13",
  businessFederal: "Federal Infomation Line 14",
  businessColorado: "Colorado Information Line 15",
  supplementalFederal: "Federal Infomation Line 16",
  supplementalColorado: "Colorado Information Line 17",
  otherFederal: "Federal Infomation Line 18",
  otherType: "List Type - Line 18",
  otherColorado: "Colorado Information Line 19",
  otherColoradoType: "List Type - Line 19",
  totalIncomeFederal: "Federal Infomation Line 20",
  totalIncomeColorado: "Colorado Information Line 21",
  adjustmentsFederal: "Federal Infomation Line 22",
  adjustmentsType: "List Type - Line 22",
  adjustmentsColorado: "Colorado Information Line 23",
  adjustmentsColoradoType: "List Type - Line 23",
  agiFederal: "Federal Infomation Line 24",
  agiColorado: "Colorado Information Line 25",
  additionsFederal: "Federal Infomation Line 26",
  additionsColorado: "Colorado Information Line 27",
  totalFederal28: "Federal Infomation Line 28",
  totalColorado29: "Colorado Information Line 29",
  subtractionsFederal: "Federal Infomation Line 30",
  subtractionsColorado: "Colorado Information Line 31",
  modifiedFederal: "Federal Infomation Line 32",
  modifiedColorado: "Colorado Information Line 33",
  ratio: "Federal Infomation Line 34",
  taxWorldwide: "Colorado Information Line 35",
  apportionedTax: "Federal Infomation Line 36",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const ratio4 = (num: number, den: number): string => {
  if (den <= 0) return num > 0 ? "1.0000" : "0.0000";
  const scaled = Number((BigInt(Math.max(0, num)) * 20_000n + BigInt(den)) / (2n * BigInt(den)));
  const clamped = Math.min(10_000, scaled);
  return `${Math.floor(clamped / 10_000)}.${String(clamped % 10_000).padStart(4, "0")}`;
};
const pct4 = (num: number, den: number): string => {
  if (den <= 0) return num > 0 ? "100.0000" : "0.0000";
  const scaled = Number((BigInt(Math.max(0, num)) * 2_000_000n + BigInt(den)) / (2n * BigInt(den)));
  return `${Math.floor(scaled / 10_000)}.${String(scaled % 10_000).padStart(4, "0")}`;
};
const monthYear = (iso?: string): string | undefined => {
  const m = iso ? /^(\d{4})-(\d{2})/.exec(iso) : null;
  if (!m) return undefined;
  const [, year, month] = m;
  return year && month ? `${month}/${year.slice(2)}` : undefined;
};

export function mapPa40FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = PA_40_FIELDS;
  const mapped = mapStandard(
    s,
    r,
    {
      taxable: [F.totalTaxable, F.adjustedTaxable],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      refund: [F.overpayment, F.refund],
      owed: [F.taxDue, F.totalDue],
    },
    [
      [F.grossCompensation, w(s.taxableIncomeCents)],
      [F.netCompensation, w(s.taxableIncomeCents)],
      [F.interest, "0"],
      [F.dividends, "0"],
      [F.business, "0"],
      [F.gains, "0"],
      [F.rents, "0"],
      [F.totalEstimated, w(s.estimatedPaymentsCents)],
      [F.useTax, "0"],
    ],
  );
  mapped.checkboxes = pa40Checkboxes(input, residency);
  applyPa40CreditsAndScheduleWarnings(mapped, input, s);
  mapped.warnings.push(
    "PA_PY_NR_INCOME_AGGREGATED: Pennsylvania income detail on PA-40 Lines 1 through 8 of this PDF export is aggregated on Line 1a/1c compensation so Lines 9 and 11 equal the engine Pennsylvania-source taxable income; verify the income sourcing detail before filing.",
  );
  return mapped;
}

export function mapPaNrHFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  void r;
  const F = PA_NRH_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const worldwide = Math.max(0, stateLineCents(s, "11") ?? s.taxableIncomeCents);
  const paSource = s.taxableIncomeCents;
  const daysInYear = input.taxYear % 4 === 0 && (input.taxYear % 100 !== 0 || input.taxYear % 400 === 0) ? 366 : 365;
  const daysWorked = 260;
  const paDays = Math.round(daysWorked * Math.min(1, Math.max(0, ratio)));
  const weekendDays = 104;
  const vacationDays = Math.max(0, daysInYear - daysWorked - weekendDays);
  const fraction = ratio4(paDays, daysWorked);
  const enginePct = formatRatio4(ratio);
  const text: Record<string, string> = {};
  const put = (field: string, value: string): void => {
    text[field] = value;
  };
  put(F.daysInYear, String(daysInYear));
  put(F.weekendDays, String(weekendDays));
  put(F.sickDays, "0");
  put(F.vacationDays, String(vacationDays));
  put(F.nonworkingDays, String(weekendDays + vacationDays));
  put(F.daysWorked, String(daysWorked));
  put(F.paDaysWorked, String(paDays));
  put(F.workingFraction, fraction);
  put(F.grossCompensation, w(worldwide));
  put(F.workingPercentageC, enginePct);
  put(F.apportionedCompensation, w(paSource));
  put(F.allowableExpenses, "0");
  put(F.workingPercentageD, enginePct);
  put(F.apportionedExpenses, "0");
  put(F.correctCompensation, "0");
  put(F.apportionedFromC, w(paSource));
  put(F.reimbursements, "0");
  put(F.totalCompensation, w(paSource));
  put(F.apportionedExpensesE, "0");
  put(F.netCompensation, w(paSource));
  put(F.taxYear, String(input.taxYear).slice(2));
  return {
    text,
    checkboxes: {},
    warnings: [
      "PA_NRH_WORKING_DAYS_ESTIMATED: Pennsylvania Schedule NRH Part A working days on this PDF export are estimated as 260 total worked days (104 weekend/holiday days) with Line 4 Pennsylvania days rounded to whole days from the engine apportionment ratio (so Line 5's rounded whole-day fraction may differ slightly from Lines 10 and 14, which use the engine apportionment ratio so Line 9 times Line 10 foots to Line 12), and Section II business apportionment is not filled; enter the actual employer-verified working days and complete Section II if it applies before filing.",
      "PA_NRH_COMPENSATION_AGGREGATED: Pennsylvania Schedule NRH Line 9 aggregates worldwide taxable income and Line 12 aggregates Pennsylvania-source taxable income as apportioned compensation so Line 22 equals the engine PA-40 Line 1c amount; verify the W-2 gross compensation and any Schedule UE expenses before filing.",
    ],
  };
}

export function mapCoDr0104PnFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = CO_DR0104PN_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const worldwideModified = stateLineCents(s, "PN 32") ?? Math.max(0, fedAgi);
  const coModified = stateLineCents(s, "PN 33") ?? apportionedCentsByUncappedRatio(worldwideModified, ratio);
  const additionsFederal = Math.max(0, stateLineCents(s, "PN 26") ?? 0);
  const totalFederal28 = sumSafeCents([fedAgi, additionsFederal]);
  const subtractionsFederal = Math.max(0, stateLineCents(s, "PN 11") ?? Math.max(0, sumSafeCents([totalFederal28, -worldwideModified])));
  const rawAdditionsColorado = apportionedCentsByUncappedRatio(additionsFederal, ratio);
  const rawSubtractionsColorado = apportionedCentsByUncappedRatio(subtractionsFederal, ratio);
  let coAgi: number;
  let additionsColorado: number;
  let totalColorado29: number;
  let subtractionsColorado: number;
  if (coModified > 0) {
    totalColorado29 = sumSafeCents([coModified, rawSubtractionsColorado]);
    additionsColorado = Math.min(rawAdditionsColorado, totalColorado29);
    coAgi = sumSafeCents([totalColorado29, -additionsColorado]);
    subtractionsColorado = rawSubtractionsColorado;
  } else {
    coAgi = apportionedCentsByUncappedRatio(Math.max(0, fedAgi), ratio);
    additionsColorado = rawAdditionsColorado;
    totalColorado29 = sumSafeCents([coAgi, additionsColorado]);
    subtractionsColorado = Math.max(rawSubtractionsColorado, totalColorado29);
  }
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.wagesFederal, 0);
  put(F.otherFederal, fedAgi);
  put(F.totalIncomeFederal, fedAgi);
  put(F.wagesColorado, 0);
  put(F.otherColorado, coAgi);
  put(F.totalIncomeColorado, coAgi);
  put(F.adjustmentsFederal, 0);
  put(F.adjustmentsColorado, 0);
  put(F.agiFederal, fedAgi);
  put(F.agiColorado, coAgi);
  put(F.additionsFederal, additionsFederal);
  put(F.additionsColorado, additionsColorado);
  put(F.totalFederal28, totalFederal28);
  put(F.totalColorado29, totalColorado29);
  put(F.subtractionsFederal, subtractionsFederal);
  put(F.subtractionsColorado, subtractionsColorado);
  put(F.modifiedFederal, worldwideModified);
  put(F.modifiedColorado, coModified);
  text[F.ratio] = pct4(coModified, worldwideModified);
  put(F.taxWorldwide, lineOf(s, "PN 35"));
  put(F.apportionedTax, stateLineCents(s, "PN 36") ?? ptetPaymentExportAmounts(s).prePtetTaxCents);
  const begin = monthYear(residency?.startDate);
  const end = monthYear(residency?.endDate);
  if (begin) text[F.beginningTaxpayer] = begin;
  if (end) text[F.endingTaxpayer] = end;
  if (isJoint(input)) {
    if (begin) text[F.beginningSpouse] = begin;
    if (end) text[F.endingSpouse] = end;
  }
  const warnings = [
    "CO_DR0104PN_COLUMNS_AGGREGATED: Colorado income detail on Lines 4 through 19 of this PDF export is aggregated on Line 18 (federal) and Line 19 (Colorado) so Lines 20, 21, 24, 25, 32, and 33 equal the engine amounts; verify the income sourcing detail before filing.",
    ...(additionsFederal > 0
      ? [
          "CO_DR0104PN_ADDITIONS_PRORATED: Colorado column additions on Line 27 of this PDF export are prorated from worldwide additions on Line 26 using the Colorado apportionment ratio because the return input does not provide separate Colorado-sourced additions; verify DR 0104PN Line 27 against your Colorado-source additions before filing.",
        ]
      : []),
  ];
  return { text, checkboxes: {}, radios: coDr0104PnRadios(input, residency), warnings };
}

export function mapCoDr0104FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const ratio = apportionmentRatioOf(s, residency);
  const grossUp = (cents: number): number => {
    if (!(ratio > 0)) return cents;
    const millionths = BigInt(Math.round(ratio * 1_000_000));
    return millionths <= 0n ? cents : Number((BigInt(Math.max(0, cents)) * 1_000_000n + millionths / 2n) / millionths);
  };
  const fullYearTaxable = stateLineCents(s, "PN 12") ?? grossUp(s.taxableIncomeCents);
  const subtractions = stateLineCents(s, "PN 11") ?? Math.max(0, sumSafeCents([grossUp(s.taxableIncomeCents), -s.taxableIncomeCents]));
  const federalTaxable = sumSafeCents([fullYearTaxable, subtractions]);
  const ptet = ptetPaymentExportAmounts(s);
  const grossTax = ptet.prePtetTaxCents;
  const refundable = sumSafeCents([ptet.nonPtetRefundableCents, ptet.ptetTotalCents]);
  const payments = ptet.totalPaymentsCents;
  const F = CO_DR0104_FIELDS;
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.federalTaxableIncome, federalTaxable);
  put(F.otherAdditions, 0);
  put(F.subtotalAdditions, federalTaxable);
  put(F.subtractions, subtractions);
  put(F.taxableIncome, fullYearTaxable);
  put(F.tax, grossTax);
  put(F.taxSubtotal, grossTax);
  put(F.netTax, grossTax);
  put(F.netTaxAndRepayment, grossTax);
  put(F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]));
  put(F.estimatedPayments, s.estimatedPaymentsCents);
  put(F.refundableCredits, refundable);
  put(F.paymentsSubtotal, payments);
  put(F.federalAgi, r.federal.agiCents);
  put(F.modifiedAgi, r.federal.agiCents);
  put(F.taborRefund, 0);
  put(F.totalPayments, payments);
  put(F.overpayment, s.refundCents);
  put(F.refund, s.refundCents);
  put(F.netTaxDue, Math.max(0, sumSafeCents([grossTax, -payments])));
  put(F.amountOwed, s.amountOwedCents);
  return {
    text,
    checkboxes: {},
    radios: coDr0104Radios(true),
    warnings: [
      "CO_DR0104_PY_NR_FULL_YEAR_LINE12: Colorado Lines 1, 10, 11, and 12 on DR 0104 of this PDF export carry the full-year amounts so Line 12 equals the engine full-year taxable income taxed on DR 0104PN Line 35, with Line 1 bundling federal additions and Line 11 showing the engine Colorado subtractions; verify DR 0104AD additions and subtractions before filing.",
      ...stateScheduleAttachments(s, input).map((item) => `${item.code}: ${item.message}`),
    ],
  };
}
