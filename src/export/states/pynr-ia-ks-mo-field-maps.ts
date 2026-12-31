import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { MO_MO1040_FIELDS, mapMoMo1040Fields, moFederalTaxPercent } from "./mo-field-map.js";
import {
  iaPyNrLines,
  ksPyNrDeductionLines,
  moPyNrIntermediateLines,
  pynrAllSourcesIncomeCents,
  resolvePynrSourceIncomeRatio,
} from "./pynr-midwest-south-lines.js";
import { ptetCreditTotalCentsOf, stateAdditionsCentsOf, stateLineCents, wholeDollarDigits as w } from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";
import { IA_1040_FIELDS, KS_K40_FIELDS, mapIa1040Fields, mapKsK40Fields } from "./ut-ia-ks-field-maps.js";

export const MO_NRI_FIELDS = {
  nonresidentCheckbox: "Check Box1",
  partYearCheckbox: "Check Box2",
  spouseNonresidentCheckbox: "Check Box3",
  spousePartYearCheckbox: "Check Box4",
  dateFrom: "Date From",
  dateTo: "Date To",
  moIncomeY: "Part C 1Y",
  totalAgiY: "2Y",
  moPercentY: "3Y",
} as const;

export const IA_126_FIELDS = {
  residencyStatus: "Residency Status",
  spouseResidencyStatus: "Spouse's Residency Status",
  partYearStart: "Part Year Resident Start MMDDYYYY",
  partYearEnd: "Part Year Resident End MMDDYYYY",
  iaGrossIncome: "13 Iowa Source gross income. Add lines 1-12",
  fedTotalIncome: "14 Federal total income from federal 1040, line 9",
  allSourceAgi: "16 Adjusted Gross Income. Add lines 14 and 15",
  iaNetIncome: "27 Iowa Source Net income. Subtract line 26 from line 13",
  allSourceNetIncome: "28 All Source Net income. Subtract line 26 from line 16",
  iaIncomePct: "29 Iowa income percentage: Divide line 27 by line 28",
  creditPct: "30 Nonresident or part-year resident credit percentage. Subtract the percentage on line 29 from 100.0%",
  totalTaxLine31: "31 Total tax on total income from IA 1040, line 5",
  taxAfterCreditsLine33: "33 Tax after credits. Subtract line 32 from line 31",
  nonresidentCreditLine34: "34 Nonresident or part-year resident credit. Multiply line 33 by line 30",
} as const;

export const KS_S_PARTB_FIELDS = {
  b1FedTotal: "b1 total from federal return",
  b1KsSource: "b1 wages salaries amount form kansas sources",
  b12TotalKsIncome: "b12 total income from kansas sources",
  b19KsAfterAdj: "b19 ks source income after federal adjustment",
  b21ModifiedKsIncome: "b21 modified kansas source income",
  b22KsAgi: "b22 kansas adjusted gross income",
  b23AllocationPct: "b23 nonresident allocation percentage",
} as const;

const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;

function formatMmDdYyyy(iso?: string): string {
  if (!iso) return "";
  const parts = iso.split("-");
  return parts.length === 3 ? `${parts[1]}${parts[2]}${parts[0]}` : iso;
}

function formatMmDdYy(iso?: string): string {
  if (!iso) return "";
  const parts = iso.split("-");
  return parts.length === 3 ? `${parts[1]}/${parts[2]}/${(parts[0] ?? "").slice(-2)}` : iso;
}

export function mapMoMo1040FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapMoMo1040Fields(input, s, r);
  const F = MO_MO1040_FIELDS;
  const { fullTaxable, pensionSsExemption, totalDeductions, subtotal } = moPyNrIntermediateLines(input, s, r);
  const moAgi = pynrAllSourcesIncomeCents(s, r);
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const pct = String(Math.round(ratio * 100));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const ptet = ptetPaymentExportAmounts(s);
  const prePtetTax = ptet.prePtetTaxCents;
  const appliedWftc = stateLineCents(s, "PostCredit") ?? 0;
  const preWftcApportionedTax = stateLineCents(s, "PreCreditTax") ?? sumSafeCents([prePtetTax, appliedWftc]);
  const totalTax = sumSafeCents([prePtetTax, appliedWftc]);
  const totalPayments = sumSafeCents([ptet.totalPaymentsCents, appliedWftc]);
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -totalTax]));
  const underpayment = Math.max(0, sumSafeCents([totalTax, -totalPayments]));
  const warnings =
    appliedWftc > 0 && !base.warnings.some((msg) => msg.includes("MO_WFTC_IN_PAYMENTS"))
      ? [
          ...base.warnings,
          "MO_WFTC_IN_PAYMENTS: The Missouri Working Family Tax Credit is entered on Line 44 of this PDF export (in total payments) rather than as a reduction of Line 36 total tax; attach Form MO-WFTC before filing.",
        ]
      : base.warnings;
  return {
    ...base,
    text: {
      ...base.text,
      [F.subtractionsY]: w(Math.max(0, sumSafeCents([r.federal.agiCents, stateAdditionsCentsOf(s), -moAgi]))),
      [F.moAgiY]: w(moAgi),
      [F.moAgiTotal]: w(moAgi),
      [F.fedTaxPct]: moFederalTaxPercent(moAgi),
      [F.pensionSsExemption]: w(pensionSsExemption),
      [F.totalDeductions]: w(totalDeductions),
      [F.subtotal]: w(subtotal),
      [F.allocatedY]: w(subtotal),
      [F.taxableY]: w(fullTaxable),
      [F.taxY]: w(fullTax),
      [F.moPctY]: pct,
      [F.balanceY]: w(preWftcApportionedTax),
      [F.subtotalTaxY]: w(totalTax),
      [F.totalTax]: w(totalTax),
      [F.withholding]: w(withholding),
      [F.estimatedPayments]: w(s.estimatedPaymentsCents),
      [F.miscCredits]: w(ptet.ptetAppliedCents),
      [F.workingFamilyCredit]: w(appliedWftc),
      [F.totalPayments]: w(totalPayments),
      [F.overpayment]: w(overpayment),
      [F.refund]: w(s.refundCents),
      [F.underpayment]: w(underpayment),
      [F.amountDue]: w(s.amountOwedCents),
    },
    warnings,
  };
}

export function mapMoNriFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = MO_NRI_FIELDS;
  const joint = isJoint(input);
  const isPartYear = residency?.residency === "part_year";
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const moSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? Math.round(r.federal.agiCents * ratio);
  const pct = String(Math.round(ratio * 100));
  return {
    text: {
      [F.moIncomeY]: w(moSource),
      [F.totalAgiY]: w(pynrAllSourcesIncomeCents(s, r)),
      [F.moPercentY]: pct,
      ...(isPartYear && residency?.startDate ? { [F.dateFrom]: formatMmDdYy(residency.startDate) } : {}),
      ...(isPartYear && residency?.endDate ? { [F.dateTo]: formatMmDdYy(residency.endDate) } : {}),
    },
    checkboxes: {
      [F.nonresidentCheckbox]: !isPartYear,
      [F.partYearCheckbox]: isPartYear,
      ...(joint ? { [F.spouseNonresidentCheckbox]: !isPartYear, [F.spousePartYearCheckbox]: isPartYear } : {}),
    },
    warnings: [],
  };
}

function iaCentsPairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) {
    const neg = cents < 0;
    const abs = Math.abs(cents);
    text[field] = `${neg ? "-" : ""}${Math.trunc(abs / 100)}`;
    text[`${field} (cents)`] = String(abs % 100).padStart(2, "0");
  }
  return text;
}

export function mapIa1040FieldsPyNr(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const base = mapIa1040Fields(input, s, r);
  const F = IA_1040_FIELDS;
  const { fullTaxable, iaModifications, exemptionTotal, grossIaTax, fullTax, pyCredit, ...balances } = iaPyNrLines(input, s, r);
  const { balanceAfterPartYear, balanceAfterOtherState, totalStateLocal, eitc, cdcc, totalPayments } = balances;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -totalStateLocal]));
  const amountDue = Math.max(0, sumSafeCents([totalStateLocal, -totalPayments]));
  return {
    ...base,
    text: {
      ...base.text,
      ...iaCentsPairs([
        [F.iaModifications, iaModifications],
        [F.iaTaxable, fullTaxable],
        [F.iaTax, grossIaTax],
        [F.totalTax, grossIaTax],
        [F.exemptionCredit, exemptionTotal],
        [F.totalCredits, exemptionTotal],
        [F.balanceAfterCredits, fullTax],
        [F.partYearCredit, pyCredit],
        [F.balanceAfterPartYear, balanceAfterPartYear],
        [F.balanceAfterOtherState, balanceAfterOtherState],
        [F.balanceAfterOtherNonrefundable, balanceAfterOtherState],
        [F.localSurtax, s.localTaxCents ?? 0],
        [F.totalStateLocal, totalStateLocal],
        [F.totalWithContributions, totalStateLocal],
        [F.cdccCredit, cdcc],
        [F.eitc, eitc],
        [F.otherRefundable, ptetCreditTotalCentsOf(s)],
        [F.withholding, withholding],
        [F.estimatedPayments, s.estimatedPaymentsCents],
        [F.totalPayments, totalPayments],
        [F.overpayment, overpayment],
        [F.refund, s.refundCents],
        [F.amountDueBeforePenalty, amountDue],
        [F.totalAmountDue, s.amountOwedCents],
      ]),
    },
  };
}

export function mapIa126Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = IA_126_FIELDS;
  const joint = isJoint(input);
  const isPartYear = residency?.residency === "part_year";
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const iaSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? Math.round(r.federal.agiCents * ratio);
  const { fullTax, pyCredit } = iaPyNrLines(input, s, r);
  const statusValue = isPartYear ? "Part#20Year" : "Nonresident";
  return {
    text: {
      ...iaCentsPairs([
        [F.iaGrossIncome, iaSource],
        [F.fedTotalIncome, r.federal.agiCents],
        [F.allSourceAgi, r.federal.agiCents],
        [F.iaNetIncome, iaSource],
        [F.allSourceNetIncome, r.federal.agiCents],
        [F.totalTaxLine31, fullTax],
        [F.taxAfterCreditsLine33, fullTax],
        [F.nonresidentCreditLine34, pyCredit],
      ]),
      [F.iaIncomePct]: (ratio * 100).toFixed(1),
      [F.creditPct]: ((1 - ratio) * 100).toFixed(1),
      ...(isPartYear && residency?.startDate ? { [F.partYearStart]: formatMmDdYyyy(residency.startDate) } : {}),
      ...(isPartYear && residency?.endDate ? { [F.partYearEnd]: formatMmDdYyyy(residency.endDate) } : {}),
    },
    checkboxes: { [F.residencyStatus]: statusValue, ...(joint ? { [F.spouseResidencyStatus]: statusValue } : {}) },
    warnings: [],
  };
}

export function mapKsK40FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapKsK40Fields(input, s, r);
  const F = KS_K40_FIELDS;
  const isPartYear = residency?.residency === "part_year";
  const { fullTaxable, deduction, exemption, totalDeductions } = ksPyNrDeductionLines(input, s, r);
  const ksAgi = pynrAllSourcesIncomeCents(s, r);
  const modifications = sumSafeCents([ksAgi, -r.federal.agiCents]);
  const ptet = ptetPaymentExportAmounts(s);
  const prePtetTax = ptet.prePtetTaxCents;
  const fullTax = stateLineCents(s, "Full") ?? prePtetTax;
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = ptet.totalPaymentsCents;
  return {
    ...base,
    text: {
      ...base.text,
      [F.modifications]: w(modifications),
      [F.ksAgi]: w(ksAgi),
      [F.deduction]: w(deduction),
      [F.exemptionAllowance]: w(exemption),
      [F.totalDeductions]: w(totalDeductions),
      [F.exemptionsTotal]: w(exemption),
      [F.taxableIncome]: w(fullTaxable),
      [F.tax]: w(fullTax),
      "9 nonresident percentage, from sch s line b23 or if 100% enter 100.0000": (ratio * 100).toFixed(4),
      "10 nonresident tax, multiply line 8 by line 9": w(prePtetTax),
      [F.totalIncomeTax]: w(prePtetTax),
      [F.cdccCredit]: w(0),
      [F.subtotal]: w(prePtetTax),
      [F.eitc]: w(0),
      [F.totalTaxBalance]: w(prePtetTax),
      [F.withholding]: w(withholding),
      [F.estimatedPayments]: w(s.estimatedPaymentsCents),
      [F.eitcRefundable]: w(ptet.nonPtetRefundableCents),
      ...(ptet.ptetTotalCents > 0 ? { [F.ptetCredit]: w(ptet.ptetTotalCents) } : {}),
      [F.totalRefundable]: w(totalPayments),
      [F.underpayment]: w(s.amountOwedCents),
      [F.amountOwed]: w(s.amountOwedCents),
      [F.overpayment]: w(Math.max(0, sumSafeCents([totalPayments, -prePtetTax]))),
      [F.refund]: w(s.refundCents),
    },
    checkboxes: {
      ...base.checkboxes,
      [F.residentCheckbox]: false,
      "2 if a negative check this field": modifications < 0,
      "residency status - nonresident": !isPartYear,
      "residency status - part-year resident": isPartYear,
    },
  };
}

export function mapKsSPartBFields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = KS_S_PARTB_FIELDS;
  const ratio = resolvePynrSourceIncomeRatio(s, r, residency);
  const ksSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? Math.round(r.federal.agiCents * ratio);
  return {
    text: {
      [F.b1FedTotal]: w(r.federal.agiCents),
      [F.b1KsSource]: w(ksSource),
      [F.b12TotalKsIncome]: w(ksSource),
      [F.b19KsAfterAdj]: w(ksSource),
      [F.b21ModifiedKsIncome]: w(ksSource),
      [F.b22KsAgi]: w(pynrAllSourcesIncomeCents(s, r)),
      [F.b23AllocationPct]: (ratio * 100).toFixed(4),
    },
    checkboxes: {},
    warnings: [],
  };
}
