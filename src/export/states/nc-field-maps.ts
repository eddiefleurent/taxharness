import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  apportionmentRatioOf,
  formatRatio4,
  isoDateToMmDdYy,
  mapStandard,
  ptetExclusionCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const NC_D400_FIELDS = {
  federalAgi: "y_d400wf_li6_good",
  additions: "y_d400wf_li7_good",
  line8Subtotal: "y_d400wf_li8_good",
  deductionsFromAgi: "y_d400wf_li9_good",
  partYearRatio: "y_d400wf_li13_page1_good",
  taxableIncome: "y_d400wf_li14_pg1_good",
  incomeTax: "y_d400wf_li15_pg1_good",
  taxCredits: "y_d400wf_li16_pg2_good",
  taxAfterCredits: "y_d400wf_li17_pg2_good",
  totalTax: "y_d400wf_li19_pg2_good",
  withholding: "y_d400wf_li20a_pg2_good",
  estimatedPayments: "y_d400wf_li21a_pg2_good",
  totalPayments: "y_d400wf_li23_pg2_good",
  netPayments: "y_d400wf_li25_pg2_good",
  taxDue: "y_d400wf_li26a_pg2_good",
  amountDue: "y_d400wf_li27_pg2_good",
  overpayment: "y_d400wf_li28_pg2_good",
  refund: "y_d400wf_li34_pg2_good",
} as const;

export const NC_SCHEDULE_PN_FIELDS = {
  partYearBox: "y_d400wf_Taxpayer_Pat-Yearresident1",
  nonresidentBox: "y_d400wf_Taxpayer_nonresident1",
  residencyBegan: "y_d400schswf_TaxpayerDateResidencyBegan",
  residencyEnded: "y_d400schswf_TaxpayerDateResidencyEnded",
  colATotal: "y_d400schpnwf_li21_columnA",
  colBTotal: "y_d400schpnwf_li21_columnB",
  line19cColumnA: "y_d400schpnwf_li19c_columnA",
  line22NcIncome: "y_d400schpnwf_li22",
  line23AllIncome: "y_d400schpnwf_li23",
  line24Percentage: "y_d400schpnwf_li24",
} as const;

export function mapNcD400Fields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = NC_D400_FIELDS;
  const extra: Array<readonly [string, string]> =
    residency && residency.residency !== "full_year" ? [[F.partYearRatio, formatRatio4(apportionmentRatioOf(s, residency), true)]] : [];
  const line7Cents = stateLineCents(s, "7") ?? 0;
  const line9Cents = stateLineCents(s, "9") ?? ptetExclusionCentsOf(s);
  if (line7Cents > 0 || line9Cents > 0) {
    if (line7Cents > 0) extra.push([F.additions, wholeDollarDigits(line7Cents)]);
    extra.push([F.line8Subtotal, wholeDollarDigits(sumSafeCents([r.federal.agiCents, line7Cents]))]);
    if (line9Cents > 0) extra.push([F.deductionsFromAgi, wholeDollarDigits(line9Cents)]);
  }
  const credits =
    "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number"
      ? s.otherStateTaxCreditCents
      : (stateLineCents(s, "16") ?? 0);
  if (credits > 0) extra.push([F.taxCredits, wholeDollarDigits(credits)]);
  extra.push([F.incomeTax, wholeDollarDigits(stateLineCents(s, "15") ?? sumSafeCents([s.totalTaxCents, credits]))]);
  return mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: [F.taxAfterCredits, F.totalTax],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: [F.totalPayments, F.netPayments],
      owed: [F.taxDue, F.amountDue],
      refund: [F.overpayment, F.refund],
    },
    extra,
  );
}

export function mapNcSchedulePnFields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = NC_SCHEDULE_PN_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const ssTaxableCents = r.federal.socialSecurityTaxableCents ?? 0;
  const allIncomeCents = Math.max(
    0,
    sumSafeCents([r.federal.agiCents, stateLineCents(s, "7") ?? 0, -(stateLineCents(s, "9") ?? 0), -ssTaxableCents]),
  );
  const ncIncomeCents = residency?.stateSourceIncomeCents ?? Math.round(allIncomeCents * ratio);
  const text: Record<string, string> = {
    [F.colATotal]: wholeDollarDigits(allIncomeCents),
    [F.colBTotal]: wholeDollarDigits(ncIncomeCents),
    [F.line22NcIncome]: wholeDollarDigits(ncIncomeCents),
    [F.line23AllIncome]: wholeDollarDigits(allIncomeCents),
    [F.line24Percentage]: formatRatio4(ratio, true),
  };
  if (ssTaxableCents > 0) text[F.line19cColumnA] = wholeDollarDigits(ssTaxableCents);
  const startDate = isoDateToMmDdYy(residency?.startDate);
  const endDate = isoDateToMmDdYy(residency?.endDate);
  if (startDate) text[F.residencyBegan] = startDate;
  if (endDate) text[F.residencyEnded] = endDate;
  const checkboxes: Record<string, boolean> = {};
  if (residency?.residency === "part_year") checkboxes[F.partYearBox] = true;
  else if (residency?.residency === "nonresident") checkboxes[F.nonresidentBox] = true;
  return { text, checkboxes, warnings: [] };
}
