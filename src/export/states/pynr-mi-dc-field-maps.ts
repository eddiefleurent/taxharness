import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { DC_D40_FIELDS, dcSubtractionParts, mapDcD40Fields } from "./id-dc-mt-field-maps.js";
import { mapMi1040Fields } from "./il-pa-oh-ga-mi-field-maps.js";
import { mi1040FieldsForYear } from "./mi-year-amounts.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;

function pct4(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "100.0000" : "0.0000";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 1_000_000n + BigInt(denCents) / 2n) / BigInt(denCents));
  const clamped = Math.min(1_000_000, scaled);
  return `${Math.floor(clamped / 10_000)}.${String(clamped % 10_000).padStart(4, "0")}`;
}

function isoParts(iso?: string): { month: string; day: string; mmDdYyyy: string } {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return { month: "", day: "", mmDdYyyy: "" };
  const [, year = "", month = "", day = ""] = match;
  return { month, day, mmDdYyyy: `${month}${day}${year}` };
}

export const MI_SCHNR_FIELDS = {
  nonresidentCheckbox: "Check Box5",
  partYearCheckbox: "Check Box6",
  filerMonth1: "filer month 1",
  filerDay1: "filer day 1",
  spouseMonth1: "Spouse month 1",
  spouseDay1: "Spouse day 1",
  filerMonth2: "filer month 2",
  filerDay2: "filer day 2",
  spouseMonth2: "Spouse month 2",
  spouseDay2: "Spouse day 2",
  wagesA: "Line 5 col. A",
  wagesB: "Line 5 col B",
  wagesC: "line 5 col C",
  interestA: "Line 6 col. A",
  interestB: "Line 6 col B",
  interestC: "Text24.1",
  businessA: "Line 7 col. A",
  businessB: "Line 7 col B",
  businessC: "line 7 col C",
  gainsA: "Line 8 col. A",
  gainsB: "Line 8 col B",
  gainsC: "line 8 col C",
  scheduleEA: "Line 9 col. A",
  scheduleEB: "Line 9 col B",
  scheduleEC: "line 9 col C",
  pensionsA: "Line 10 col. A",
  pensionsB: "Line 10 col B",
  pensionsC: "line 10 col C",
  otherA: "Line 11 col. A",
  otherB: "Line 11 col B",
  otherC: "line 11 col C",
  totalA: "Line 12 col. A",
  totalB: "Line 12 col B",
  totalC: "line 12 col C",
  adjustmentsA: "Line 13 col. A",
  adjustmentsB: "Line 13 col B",
  adjustmentsC: "line 13 col C",
  incomeA: "Line 14 col A",
  incomeB: "Line 14 col B",
  incomeC: "line 14 col C",
  allowanceFull: "Line 15",
  michiganIncome: "Line 16",
  totalIncome: "Line 17",
  percentage: "Line 18",
  allowanceProrated: "Line 19",
} as const;

export const DC_D40B_FIELDS = { withholding: "INCOME_TAX", estimatedPayments: "TOTAL_TAX", refundRequest: "REFUND_REQUEST" } as const;

export const DC_D40_PART_YEAR_FIELDS = { partYearCheckbox: "PART_YR_TOTAL", partYearFrom: "PY_Month_1", partYearTo: "PY_Month_2" } as const;

export function mapMi1040FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapMi1040Fields(input, s, r);
  const text = { ...base.text };
  const F = mi1040FieldsForYear(input.taxYear);
  const miSource = lineOf(s, "NR 14A");
  const nr17 = lineOf(s, "NR 17");
  const totalBase = lineOf(s, "NR 14B");
  const incomeSubject = Math.max(0, sumSafeCents([miSource, -nr17]));
  const allowance = lineOf(s, "NR 16");
  const baseTotalIncome = sumSafeCents([r.federal.agiCents, lineOf(s, "1a")]);
  const sourceExcess = Math.max(0, sumSafeCents([incomeSubject, -baseTotalIncome]));
  const totalIncome = sumSafeCents([baseTotalIncome, sourceExcess]);
  text[F.additions] = w(sumSafeCents([lineOf(s, "1a"), sourceExcess]));
  text[F.totalIncome] = w(totalIncome);
  text[F.incomeSubjectToTax] = w(incomeSubject);
  text[F.subtractions] = w(Math.max(0, sumSafeCents([totalIncome, -incomeSubject])));
  text[F.exemptionAllowance] = w(allowance);
  text[F.taxableIncome] = w(Math.max(0, sumSafeCents([incomeSubject, -allowance])));
  const joint = isJoint(input);
  const warnings = [...base.warnings];
  warnings.push(
    "MI_1040_PY_SUBTRACTIONS_BUNDLED: Michigan subtractions on Line 13 of this PDF export is the reconciling amount (total income less Michigan income subject to tax) so Line 14 equals Schedule NR Michigan income less any senior/retirement pension subtraction; verify Schedule 1 before filing.",
  );
  if (nr17 > 0) {
    warnings.push(
      `MI_1040_NR17_PENSION_IN_SUBTRACTIONS: The prorated senior/retirement pension subtraction of $${w(nr17)} from Schedule NR Line 17 is included in Michigan subtractions on Line 13 of this PDF export so Lines 12-16 foot to the engine taxable income; verify Schedule 1 before filing.`,
    );
  }
  if (miSource > totalBase) {
    warnings.push(
      `MI_1040_SOURCE_EXCEEDS_TOTAL: Michigan income on this PDF export ($${w(miSource)}) exceeds total income on Schedule NR ($${w(totalBase)}) because an out-of-state loss offsets Michigan-source income; verify Schedule NR sourcing before filing.`,
    );
  }
  return {
    text,
    checkboxes: {
      ...base.checkboxes,
      [F.residentCheckbox]: false,
      [F.nonresidentCheckbox]: residency?.residency === "nonresident",
      [F.partYearCheckbox]: residency?.residency === "part_year",
      [F.jointCheckbox]: joint,
    },
    warnings,
  };
}

export function mapMiSchNrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = MI_SCHNR_FIELDS;
  const fedAgi = r.federal.agiCents;
  const totalBase = lineOf(s, "NR 14B");
  const miSourceRaw = lineOf(s, "NR 14A");
  const miSource = miSourceRaw;
  const sourceExcess = Math.max(0, sumSafeCents([miSource, -totalBase]));
  const otherIncome = sumSafeCents([totalBase, -miSource]);
  const otherA = sumSafeCents([fedAgi, sourceExcess]);
  const adjustments = sumSafeCents([otherA, -totalBase]);
  const otherTotal = sumSafeCents([otherA, -miSource]);
  const from = isoParts(residency?.startDate);
  const to = isoParts(residency?.endDate);
  const joint = isJoint(input);
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  for (const [a, b, c] of [
    [F.wagesA, F.wagesB, F.wagesC],
    [F.interestA, F.interestB, F.interestC],
    [F.businessA, F.businessB, F.businessC],
    [F.gainsA, F.gainsB, F.gainsC],
    [F.scheduleEA, F.scheduleEB, F.scheduleEC],
    [F.pensionsA, F.pensionsB, F.pensionsC],
  ] as const) {
    put(a, 0);
    put(b, 0);
    put(c, 0);
  }
  put(F.otherA, otherA);
  put(F.otherB, miSource);
  put(F.otherC, otherTotal);
  put(F.totalA, otherA);
  put(F.totalB, miSource);
  put(F.totalC, otherTotal);
  put(F.adjustmentsA, adjustments);
  put(F.adjustmentsB, 0);
  put(F.adjustmentsC, adjustments);
  put(F.incomeA, totalBase);
  put(F.incomeB, miSource);
  put(F.incomeC, otherIncome);
  put(F.allowanceFull, lineOf(s, "NR 15"));
  put(F.michiganIncome, miSource);
  put(F.totalIncome, totalBase);
  text[F.percentage] = pct4(miSource, totalBase);
  put(F.allowanceProrated, lineOf(s, "NR 16"));
  text[F.filerMonth1] = residency?.residency === "part_year" ? from.month : "";
  text[F.filerDay1] = residency?.residency === "part_year" ? from.day : "";
  text[F.filerMonth2] = residency?.residency === "part_year" ? to.month : "";
  text[F.filerDay2] = residency?.residency === "part_year" ? to.day : "";
  text[F.spouseMonth1] = joint && residency?.residency === "part_year" ? from.month : "";
  text[F.spouseDay1] = joint && residency?.residency === "part_year" ? from.day : "";
  text[F.spouseMonth2] = joint && residency?.residency === "part_year" ? to.month : "";
  text[F.spouseDay2] = joint && residency?.residency === "part_year" ? to.day : "";
  const schNrWarnings = [
    "MI_SCHNR_COLUMNS_AGGREGATED: Michigan income detail on Schedule NR Lines 5 through 11 of this PDF export is aggregated on Line 11 (other income) in each column and total adjustments are entered on Line 13 so Line 14 equals the engine amounts; verify the Column A/B/C allocation detail before filing.",
  ];
  if (miSourceRaw > totalBase) {
    schNrWarnings.push(
      `MI_SCHNR_SOURCE_EXCEEDS_TOTAL: Michigan income on Line 14 Column B of this PDF export ($${w(miSourceRaw)}) exceeds total income on Line 17 ($${w(totalBase)}) because an out-of-state loss offsets Michigan-source income; verify Schedule NR sourcing before filing.`,
    );
  }
  const printedAllowance = Math.round((Number(text[F.percentage]) / 100) * lineOf(s, "NR 15"));
  if (totalBase > 0 && Math.abs(printedAllowance - lineOf(s, "NR 16")) > 100) {
    schNrWarnings.push(
      `MI_SCHNR_LINE18_ROUNDING: Line 19 prorated allowance on this PDF export ($${w(lineOf(s, "NR 16"))}) differs from Line 15 times the Line 18 percentage by more than $1 because the engine applies the exact apportionment ratio; verify Schedule NR Lines 15-19 before filing.`,
    );
  }
  return {
    text,
    checkboxes: {
      [F.nonresidentCheckbox]: residency?.residency === "nonresident",
      [F.partYearCheckbox]: residency?.residency === "part_year",
    },
    warnings: schNrWarnings,
  };
}

export function mapDcD40FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapDcD40Fields(input, s, r);
  const text = { ...base.text };
  const F = DC_D40_FIELDS;
  const fedAgi = r.federal.agiCents;
  const sourceAgi = lineOf(s, "Line 8");
  const deduction = lineOf(s, "Deductions");
  const taxBeforeCredits = lineOf(s, "Tax");
  const credits = lineOf(s, "Credits");
  const ptetAddback = ptetAddbackCentsOf(s);
  const sourceExcess = sourceAgi > 0 ? Math.max(0, sumSafeCents([sourceAgi, -fedAgi])) : 0;
  const additionsOther = Math.max(ptetAddback, sourceExcess);
  const additionsTotal = sumSafeCents([fedAgi, additionsOther]);
  const subtractionsTotal = Math.max(0, sumSafeCents([additionsTotal, -sourceAgi]));
  const ostc = otherStateCreditCentsOf(s);
  const totalNonrefCredits = sumSafeCents([credits, ostc]);
  const excessRefundable = s.refundableCreditsCents ?? 0;
  const qualifyingChildren = input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0;
  const taxAfterCredits = Math.max(0, sumSafeCents([taxBeforeCredits, -totalNonrefCredits]));
  const refundableR = sumSafeCents([excessRefundable, Math.max(0, sumSafeCents([taxAfterCredits, -s.totalTaxCents]))]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableR]);
  const ratio = apportionmentRatioOf(s, residency);
  const prorateInput = (cents: number): number => apportionedCentsByRatio(Math.max(0, cents), ratio);
  const subtractionParts = dcSubtractionParts(r, subtractionsTotal);
  text[F.federalAgi] = w(fedAgi);
  text[F.additionsOther] = w(additionsOther);
  text[F.additionsTotal] = w(additionsTotal);
  text[F.stateRefund] = w(subtractionParts.refund);
  text[F.socialSecurity] = w(subtractionParts.socialSecurity);
  text[F.unemployment] = w(subtractionParts.unemployment);
  text[F.nonresidentIncome] = w(subtractionParts.rest);
  text[F.otherSubtractions] = w(0);
  text[F.subtractionsTotal] = w(subtractionsTotal);
  text[F.dcAgi] = w(sourceAgi);
  text[F.deduction] = w(deduction);
  text[F.taxableIncome] = w(s.taxableIncomeCents);
  text[F.tax] = w(taxBeforeCredits);
  text[F.childCareExpenses] = w(credits);
  text[F.nonrefChildCare] = w(ostc);
  text[F.totalNonrefCredits] = w(totalNonrefCredits);
  text[F.taxAfterCredits] = w(taxAfterCredits);
  text[F.totalTax] = w(taxAfterCredits);
  text[F.childCareInput] = w(prorateInput(r.federal.childAndDependentCareCreditCents ?? 0));
  text[F.eitcLine27d] = w(qualifyingChildren > 0 ? refundableR : 0);
  text[F.eitcLine27e] = w(qualifyingChildren === 0 ? refundableR : 0);
  text[F.refundableCreditsLine29] = w(0);
  text[F.totalRefundableCredits] = w(refundableR);
  text[F.withholding] = w(withholding);
  text[F.totalPayments] = w(totalPayments);
  text[F.taxDue] = w(s.amountOwedCents);
  text[F.overpayment] = w(s.refundCents);
  text[F.totalAmountDue] = w(s.amountOwedCents);
  text[F.refund] = w(s.refundCents);
  const from = isoParts(residency?.startDate);
  const to = isoParts(residency?.endDate);
  text[DC_D40_PART_YEAR_FIELDS.partYearFrom] = residency?.residency === "part_year" ? from.mmDdYyyy : "";
  text[DC_D40_PART_YEAR_FIELDS.partYearTo] = residency?.residency === "part_year" ? to.mmDdYyyy : "";
  const warnings = [
    ...base.warnings,
    "DC_D40_PART_YEAR_PRORATION: Part-year DC amounts on this D-40 PDF export are the engine apportioned amounts: Line 8 is the nonresident-period income subtraction (DC AGI is Line 16), the deduction and nonrefundable child-care credit are prorated, the child-care input line is prorated by the apportionment ratio, and the DC EITC on Line 27d or 27e is the full-year credit prorated by days of DC residency; verify the part-year proration worksheet before filing.",
  ];
  if (sourceAgi > 0 && sourceAgi > sumSafeCents([fedAgi, ptetAddback])) {
    warnings.push(
      `DC_PY_SOURCE_EXCEEDS_FEDERAL_AGI: DC income on this PDF export ($${w(sourceAgi)}) exceeds federal AGI ($${w(fedAgi)}) because an out-of-DC loss offsets DC-source income, so the excess of $${w(sourceExcess)} is entered as other additions on Line 6 so Line 7 minus Line 15 equals Line 16 DC AGI; verify the part-year sourcing before filing.`,
    );
  }
  return {
    text,
    checkboxes: { [DC_D40_PART_YEAR_FIELDS.partYearCheckbox]: residency?.residency === "part_year" },
    radios: base.radios,
    warnings,
  };
}

export function mapDcD40bFields(input: TaxReturnInputDraft, s: StateReturnResult, _r: TaxCalculationResult): FormFieldValues {
  const F = DC_D40B_FIELDS;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const refund = sumSafeCents([withholding, s.estimatedPaymentsCents]);
  const text: Record<string, string> = {
    [F.withholding]: w(withholding),
    [F.estimatedPayments]: w(s.estimatedPaymentsCents),
    [F.refundRequest]: w(refund),
  };
  const warnings: string[] = [];
  if (isJoint(input)) {
    warnings.push(
      "DC_D40B_NO_JOINT_REFUND: Form D-40B does not permit a joint refund request; each spouse must file a separate D-40B for any DC withholding refund on this married-filing-jointly nonresident return.",
    );
  }
  if (s.refundCents !== refund) {
    warnings.push(
      `DC_D40B_REFUND_RECONCILED: Refund request on Line 3 of this PDF export ($${w(refund)}) is DC withholding plus DC estimated payments; the engine refund of $${w(s.refundCents)} differs and must be reconciled before filing.`,
    );
  }
  return { text, checkboxes: {}, warnings };
}
