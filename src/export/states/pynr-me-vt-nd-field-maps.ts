import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mapVtIn111Fields, VT_IN111_FIELDS } from "./de-vt-field-maps.js";
import { ME_1040ME_FIELDS, mapMe1040meFields } from "./me-mo-field-maps.js";
import { mapNdNd1Fields, ND_ND1_FIELDS } from "./nd-ri-field-maps.js";
import { mePyNrLines, vtPyNrLines } from "./pynr-mountain-east-lines.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  formatRatio4,
  isoDateToMmDdYyyy,
  stateLineCents,
  statePaymentsTotal,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

const w = wholeDollarDigits;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;

function parseIsoParts(iso?: string): readonly [string, string, string] | undefined {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return undefined;
  const [, year, month, day] = match;
  return year && month && day ? [month, day, year] : undefined;
}

function splitPercent4(ratio: number): readonly [string, string] {
  const scaled = Math.round(Math.min(1, Math.max(0, ratio)) * 1_000_000);
  return [String(Math.trunc(scaled / 10_000)), String(scaled % 10_000).padStart(4, "0")];
}

export const ME_1040ME_NR_FIELDS = {
  fromMonth: "NR From Month",
  fromDay: "NR From Day",
  fromYear: "NR From Year",
  toMonth: "NR to Month",
  toDay: "NR to Day",
  toYear: "NR To Year",
  federalIncome1a: "NR Box A",
  maineIncome1b: "NR Box B",
  nonMaineIncome1c: "NR Box C",
  incomeRatio2: "NR Ratio of income",
  nonMaineFedAdj3: "NR Federal income adjustments",
  nonMaineFedAgi4: "NR Federal adjusted gross income",
  nonMaineModsTotal5c: "NR Total",
  nonMaineAgi6: "NR Non maine adjusted gross income",
  maineAgiRatio7: "NR Ratio of Maine adjusted gross income",
  maineIncomeTax8: "NR Maine income tax",
  nonresidentCredit9: "NR Non resident credit",
} as const;

export function mapMe1040meFieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const mapped = mapMe1040meFields(input, s, r, residency);
  const F = ME_1040ME_FIELDS;
  const me = mePyNrLines(input, s, r);
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const nonresidentCredit = Math.max(0, sumSafeCents([fullTax, -s.totalTaxCents]));
  const totalPayments = statePaymentsTotal(s);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const refundableExcess = s.refundableCreditsCents ?? 0;
  mapped.text[F.federalAgi] = w(r.federal.agiCents);
  mapped.text[F.additions] = w(me.additions);
  mapped.text[F.subtractions] = w(me.subtractions);
  mapped.text[F.maineAgi] = w(me.maineAgi);
  mapped.text[F.deduction] = w(me.deduction);
  mapped.text[F.exemption] = w(me.exemption);
  mapped.text[F.taxableIncome] = w(me.fullTaxable);
  mapped.text[F.incomeTax] = w(fullTax);
  mapped.text[F.nonresidentCredit] = w(nonresidentCredit);
  mapped.text[F.totalTax] = w(s.totalTaxCents);
  mapped.text[F.taxCredits] = "0";
  mapped.text[F.netTax] = w(s.totalTaxCents);
  mapped.text[F.withholding] = w(withholding);
  mapped.text[F.estimatedPayments] = w(s.estimatedPaymentsCents);
  mapped.text[F.refundableCredits] = w(refundableExcess);
  mapped.text[F.salesTaxFairnessCredit] = "0";
  mapped.text[F.totalPayments] = w(totalPayments);
  mapped.text[F.line27] = w(totalPayments);
  mapped.text[F.overpaid] = w(s.refundCents);
  mapped.text[F.underpaid] = w(s.amountOwedCents);
  mapped.text[F.netOverpayment] = w(s.refundCents);
  mapped.text[F.refund] = w(s.refundCents);
  mapped.text[F.amountDue] = w(s.amountOwedCents);
  const warnings = mapped.warnings.filter((warning) => !warning.startsWith("ME_SUBTRACTIONS_BUNDLED"));
  if (me.subtractions > 0) {
    warnings.push(
      "ME_SUBTRACTIONS_BUNDLED: Social Security, pension, and U.S. Treasury interest subtractions are combined into the Line 15b amount on this PDF export so Line 16 equals Maine AGI; verify Schedules 1A/1S before filing.",
    );
  }
  return { ...mapped, warnings };
}

export function mapMe1040meNrFields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = ME_1040ME_NR_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const maineAgi = stateLineCents(s, "Worldwide") ?? fedAgi;
  const meSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? apportionedCentsByRatio(maineAgi, ratio);
  const nonMeIncome = Math.max(0, sumSafeCents([fedAgi, -meSource]));
  const incomeRatio2 = fedAgi > 0 ? nonMeIncome / fedAgi : 0;
  const nonMaineAgi6 = Math.max(0, sumSafeCents([maineAgi, -meSource]));
  const nonMaineModsTotal5c = sumSafeCents([nonMaineAgi6, -nonMeIncome]);
  const nonMeRatio = Math.max(0, Math.min(1, 1 - ratio));
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const nonresidentCredit = Math.max(0, sumSafeCents([fullTax, -s.totalTaxCents]));
  const text: Record<string, string> = {
    [F.federalIncome1a]: w(fedAgi),
    [F.maineIncome1b]: w(meSource),
    [F.nonMaineIncome1c]: w(nonMeIncome),
    [F.incomeRatio2]: formatRatio4(incomeRatio2),
    [F.nonMaineFedAdj3]: "0",
    [F.nonMaineFedAgi4]: w(nonMeIncome),
    [F.nonMaineModsTotal5c]: w(nonMaineModsTotal5c),
    [F.nonMaineAgi6]: w(nonMaineAgi6),
    [F.maineAgiRatio7]: formatRatio4(nonMeRatio),
    [F.maineIncomeTax8]: w(fullTax),
    [F.nonresidentCredit9]: w(nonresidentCredit),
  };
  if (residency?.residency === "part_year") {
    const start = parseIsoParts(residency.startDate);
    const end = parseIsoParts(residency.endDate);
    if (start) {
      text[F.fromMonth] = start[0];
      text[F.fromDay] = start[1];
      text[F.fromYear] = start[2];
    }
    if (end) {
      text[F.toMonth] = end[0];
      text[F.toDay] = end[1];
      text[F.toYear] = end[2];
    }
  }
  return { text, checkboxes: {}, warnings: [] };
}

export const VT_IN113_FIELDS = {
  residencyFromDate: "VTRes-FROM",
  residencyToDate: "VTRes-TO",
  totalIncomeFed14a: "Line14a",
  totalIncomeVt14b: "Line14b",
  totalAdjFed26a: "Line 26a",
  totalAdjVt26b: "Line 26b",
  agi27: "Line 27",
  vtPortionAgi28: "Line 28",
  nonVtIncome29: "Line 29",
  agiPart2Line30: "Line 30",
  nonVtIncome31: "Line 31",
  militaryPay32: "Line 32",
  totalExempt33: "Line 33",
  vtIncome34: "Line 34",
  incomeAdjustmentWhole: "Line 35-1",
  incomeAdjustmentFraction: "Line 35-2",
} as const;

export function mapVtIn111FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const mapped = mapVtIn111Fields(input, s, r, residency);
  const F = VT_IN111_FIELDS;
  const vt = vtPyNrLines(input, s, r);
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const [pctWhole, pctFrac] = splitPercent4(apportionmentRatioOf(s, residency));
  mapped.text[F.federalAgi] = w(r.federal.agiCents);
  mapped.text[F.netModifications] = w(vt.netModifications);
  mapped.text[F.vtAgiWithModifications] = w(vt.vtAgiWithModifications);
  mapped.text[F.standardDeduction] = w(vt.standardDeduction);
  mapped.text[F.personalExemptionAmount] = w(vt.personalExemptionAmount);
  mapped.text[F.totalExemptionsDeduction] = w(vt.totalExemptionsDeduction);
  mapped.text[F.taxableIncome] = w(vt.fullTaxable);
  mapped.text[F.taxBeforeAdjustment] = w(fullTax);
  mapped.text[F.taxWithAdjustment] = w(fullTax);
  mapped.text[F.taxAfterCharity] = w(fullTax);
  mapped.text[F.incomeAdjustmentWhole] = pctWhole;
  mapped.text[F.incomeAdjustmentFraction] = pctFrac;
  mapped.text[F.adjustedTax] = w(s.totalTaxCents);
  mapped.text[F.taxAfterCredits] = w(s.totalTaxCents);
  mapped.text[F.totalTaxes] = w(s.totalTaxCents);
  mapped.text[F.totalWithContributions] = w(s.totalTaxCents);
  return mapped;
}

export function mapVtIn113Fields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = VT_IN113_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const vtSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? apportionedCentsByRatio(fedAgi, ratio);
  const nonVt = Math.max(0, sumSafeCents([fedAgi, -vtSource]));
  const [pctWhole, pctFrac] = splitPercent4(ratio);
  const text: Record<string, string> = {
    [F.totalIncomeFed14a]: w(fedAgi),
    [F.totalIncomeVt14b]: w(vtSource),
    [F.totalAdjFed26a]: "0",
    [F.totalAdjVt26b]: "0",
    [F.agi27]: w(fedAgi),
    [F.vtPortionAgi28]: w(vtSource),
    [F.nonVtIncome29]: w(nonVt),
    [F.agiPart2Line30]: w(fedAgi),
    [F.nonVtIncome31]: w(nonVt),
    [F.militaryPay32]: "0",
    [F.totalExempt33]: w(nonVt),
    [F.vtIncome34]: w(vtSource),
    [F.incomeAdjustmentWhole]: pctWhole,
    [F.incomeAdjustmentFraction]: pctFrac,
  };
  if (residency?.residency === "part_year") {
    const start = isoDateToMmDdYyyy(residency.startDate);
    const end = isoDateToMmDdYyyy(residency.endDate);
    if (start) text[F.residencyFromDate] = start;
    if (end) text[F.residencyToDate] = end;
  }
  return { text, checkboxes: {}, warnings: [] };
}

export const ND_1NR_FIELDS = {
  nonresidentPrimaryCheckbox: "Nonresident 1",
  partYearPrimaryCheckbox: "Partyear 1",
  nonresidentSpouseCheckbox: "Nonresident 2",
  partYearSpouseCheckbox: "Partyear 2",
  primaryFromDate: "date 1",
  primaryToDate: "date 2",
  spouseFromDate: "date 3",
  spouseToDate: "date 4",
  totalIncomeFed9a: "9a",
  totalIncomeNd9b: "9b",
  totalAdjFed15a: "15a",
  totalAdjNd15b: "15b",
  agiFed16a: "16a",
  treasuryInterest17a: "17a",
  ndSourceIncome18: "18",
  netFedAgi19a: "19a",
  ndIncomeRatio20: "20",
  ndTaxableIncome21a: "21a",
  fullYearTax22: "22",
  ndSourceTax23: "23",
} as const;

export const ND_1NR_CHECKBOXES: readonly string[] = [
  ND_1NR_FIELDS.nonresidentPrimaryCheckbox,
  ND_1NR_FIELDS.partYearPrimaryCheckbox,
  ND_1NR_FIELDS.nonresidentSpouseCheckbox,
  ND_1NR_FIELDS.partYearSpouseCheckbox,
];

export function mapNdNd1FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  _residency?: StateResidency,
): FormFieldValues {
  const mapped = mapNdNd1Fields(input, s, r);
  const F = ND_ND1_FIELDS;
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const treasury = treasuryObligationCentsOf(input);
  const ssExclusion = r.federal.socialSecurityTaxableCents ?? 0;
  mapped.text[F.federalAgi] = w(r.federal.agiCents);
  mapped.text[F.federalTaxable] = w(r.federal.taxableIncomeCents);
  mapped.text[F.preSubtractionTotal] = w(r.federal.taxableIncomeCents);
  mapped.text[F.treasuryInterest] = w(treasury);
  mapped.text[F.socialSecurityExclusion] = w(ssExclusion);
  mapped.text[F.totalSubtractions] = w(Math.max(0, sumSafeCents([r.federal.taxableIncomeCents, -fullTaxable])));
  mapped.text[F.ndTaxableIncome] = w(fullTaxable);
  mapped.text[F.taxableIncomeLine19] = w(fullTaxable);
  mapped.text[F.taxLine20] = w(s.totalTaxCents);
  mapped.text[F.netTax] = w(s.totalTaxCents);
  return mapped;
}

export function mapNd1NrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = ND_1NR_FIELDS;
  const joint = isJoint(input);
  const isPartYear = residency?.residency === "part_year";
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const treasury = treasuryObligationCentsOf(input);
  const netFedAgi = Math.max(0, sumSafeCents([fedAgi, -treasury]));
  const ndSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? apportionedCentsByRatio(netFedAgi, ratio);
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const text: Record<string, string> = {
    [F.totalIncomeFed9a]: w(fedAgi),
    [F.totalIncomeNd9b]: w(ndSource),
    [F.totalAdjFed15a]: "0",
    [F.totalAdjNd15b]: "0",
    [F.agiFed16a]: w(fedAgi),
    [F.treasuryInterest17a]: w(treasury),
    [F.ndSourceIncome18]: w(ndSource),
    [F.netFedAgi19a]: w(netFedAgi),
    [F.ndIncomeRatio20]: formatRatio4(ratio),
    [F.ndTaxableIncome21a]: w(fullTaxable),
    [F.fullYearTax22]: w(fullTax),
    [F.ndSourceTax23]: w(s.totalTaxCents),
  };
  if (isPartYear) {
    const start = isoDateToMmDdYyyy(residency.startDate);
    const end = isoDateToMmDdYyyy(residency.endDate);
    if (start) {
      text[F.primaryFromDate] = start;
      if (joint) text[F.spouseFromDate] = start;
    }
    if (end) {
      text[F.primaryToDate] = end;
      if (joint) text[F.spouseToDate] = end;
    }
  }
  return {
    text,
    checkboxes: {
      [F.nonresidentPrimaryCheckbox]: !isPartYear,
      [F.partYearPrimaryCheckbox]: isPartYear,
      [F.nonresidentSpouseCheckbox]: joint && !isPartYear,
      [F.partYearSpouseCheckbox]: joint && isPartYear,
    },
    warnings: [],
  };
}
