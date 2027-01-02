import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, gaItemizes, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import {
  mapStandard,
  otherStateCreditCentsOf,
  ptetExclusionCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { stateScheduleAttachments } from "./state-schedule-attachments.js";

export const GA_500_FIELDS = {
  residencyStatus: "L4_RESIDENCY_STATUS",
  filingStatus: "L5_FILING_STATUS",
  dependentsA: "L7A",
  dependentsC: "L7C",
  dep1NameInit: "L7_DEP1_NAME_INIT",
  dep1LastName: "L7_DEP1_LASTNAME",
  dep1Ssn: "L7_DEP1_SSN",
  dep1Rel: "L7_DEP1_REL",
  dep2NameInit: "L7_DEP2_NAME_INIT",
  dep2LastName: "L7_DEP2_LASTNAME",
  dep2Ssn: "L7_DEP2_SSN",
  dep2Rel: "L7_DEP2_REL",
  dep3NameInit: "L7_DEP3_NAME_INIT",
  dep3LastName: "L7_DEP3_LASTNAME",
  dep3Ssn: "L7_DEP3_SSN",
  dep3Rel: "L7_DEP3_REL",
  dep4NameInit: "L7_DEP4_NAME_INIT",
  dep4LastName: "L7_DEP4_LASTNAME",
  dep4Ssn: "L7_DEP4_SSN",
  dep4Rel: "L7_DEP4_REL",
  federalAgi: "L8",
  adjustments: "L9",
  gaAgi: "L10",
  standardDeduction: "L11",
  federalItemizedDeduction: "L12A",
  itemizedAdjustments: "L12B",
  itemizedDeduction: "L12C",
  incomeAfterDeduction: "L13",
  dependentCount14: "L14_7C",
  dependentExemption: "L14",
  incomeBeforeCredits: "L15A",
  taxableIncome: "L15C",
  tax: "L16",
  lowIncomeCredit: "L17",
  otherStateCredit: "L18",
  itemizerCredit: "L19",
  indCrCredits: "L20",
  totalCredits: "L22",
  balanceAfterCredits: "L23",
  withholding: "L24",
  estimatedPayments: "L26",
  totalPrepayments: "L28",
  balanceDue: "L29",
  overpayment: "L30",
  owed: "L45",
  refund: "L46",
  sch1Path2College529: "S1L9",
  sch1NetAdjustments: "S1L14",
} as const;

const GA_500_2026_FIELDS = { ...GA_500_FIELDS, sch1Path2College529: "S1L10" } as const;

export function ga500FieldsForYear(taxYear: number | undefined) {
  return taxYear === 2026 ? GA_500_2026_FIELDS : GA_500_FIELDS;
}

const GA_DEP_FIELD_SLOTS = [
  [GA_500_FIELDS.dep1NameInit, GA_500_FIELDS.dep1LastName, GA_500_FIELDS.dep1Ssn, GA_500_FIELDS.dep1Rel],
  [GA_500_FIELDS.dep2NameInit, GA_500_FIELDS.dep2LastName, GA_500_FIELDS.dep2Ssn, GA_500_FIELDS.dep2Rel],
  [GA_500_FIELDS.dep3NameInit, GA_500_FIELDS.dep3LastName, GA_500_FIELDS.dep3Ssn, GA_500_FIELDS.dep3Rel],
  [GA_500_FIELDS.dep4NameInit, GA_500_FIELDS.dep4LastName, GA_500_FIELDS.dep4Ssn, GA_500_FIELDS.dep4Rel],
] as const;

const w = wholeDollarDigits;
const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

function formatDependentSsn(raw?: string): string | undefined {
  const digits = raw?.replace(/[-\s]/g, "").trim();
  if (!digits || !/^\d{9}$/.test(digits)) return undefined;
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

function gaDependentEntries(input: TaxReturnInputDraft): Array<readonly [string, string]> {
  const dependents = input.federalDependentCredits?.dependents ?? [];
  const entries: Array<readonly [string, string]> = [];
  dependents.slice(0, 4).forEach((dependent, index) => {
    const slot = GA_DEP_FIELD_SLOTS[index];
    const details = dependent.eicDetails;
    if (!slot || !details) return;
    const [nameField, lastField, ssnField, relField] = slot;
    const firstName = details.firstName?.trim().slice(0, 15);
    const lastName = details.lastName?.trim().slice(0, 17);
    const ssn = formatDependentSsn(details.ssn);
    const rel = details.relationship?.trim().slice(0, 17);
    if (firstName) entries.push([nameField, firstName]);
    if (lastName) entries.push([lastField, lastName]);
    if (ssn) entries.push([ssnField, ssn]);
    if (rel) entries.push([relField, rel]);
  });
  return entries;
}

export function mapGa500Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const is2026 = input.taxYear === 2026;
  const F = ga500FieldsForYear(input.taxYear);
  const agiCents = r.federal.agiCents;
  const dependents = input.federalDependentCredits?.dependents ?? [];
  const deps = dependents.length;
  const exemptionCents = stateLineCents(s, "14") ?? deps * (is2026 ? 500_000 : 400_000);
  const filingLetter =
    input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true
      ? "B"
      : input.filingStatus === "mfs"
        ? "C"
        : input.filingStatus === "hoh" || input.qualifyingSurvivingSpouse === true
          ? "D"
          : "A";
  const itemized =
    stateLineCents(s, "12c") !== undefined ||
    gaItemizes(parseExportInput(input), r.federal.deductionUsed === "itemized", r.federal.stateScheduleA);
  const otherSubtractionsCents = sumSafeCents([treasuryObligationCentsOf(input), line(s, "REFUND-SUB")]);
  const ssCents = r.federal.socialSecurityTaxableCents ?? 0;
  const ptetExclCents = ptetExclusionCentsOf(s);
  const standardFallback = is2026 ? (filingLetter === "B" ? 3_000_000 : 1_500_000) : filingLetter === "B" ? 2_400_000 : 1_200_000;
  const standardCents = stateLineCents(s, "11") ?? standardFallback;
  const line9Cents = stateLineCents(s, "9");
  const adjustmentsCents =
    line9Cents ??
    (itemized || s.taxableIncomeCents === 0
      ? -sumSafeCents([otherSubtractionsCents, ssCents, ptetExclCents])
      : sumSafeCents([s.taxableIncomeCents, standardCents, exemptionCents, -agiCents]));
  const gaAgiCents = stateLineCents(s, "10") ?? sumSafeCents([agiCents, adjustmentsCents]);
  const gaItemizedCents = stateLineCents(s, "12c") ?? Math.max(0, sumSafeCents([gaAgiCents, -s.taxableIncomeCents, -exemptionCents]));
  const fedItemizedCents = stateLineCents(s, "12a") ?? gaItemizedCents;
  const itemizedAdjCents = stateLineCents(s, "12b") ?? Math.max(0, sumSafeCents([fedItemizedCents, -gaItemizedCents]));
  const deductionCents = itemized ? gaItemizedCents : standardCents;
  const incomeAfterDeductionCents = stateLineCents(s, "13") ?? Math.max(0, sumSafeCents([gaAgiCents, -deductionCents]));
  const grossTaxCents =
    stateLineCents(s, "16") ?? computeFlatTaxCents(s.taxableIncomeCents, is2026 ? 49_900 : 51_900, r.federal.roundingMode);
  const lowIncomeCreditCents = line(s, "17");
  const otherStateCreditCents = otherStateCreditCentsOf(s);
  const itemizerCreditCents = line(s, "19");
  const indCrCreditsCents = line(s, "20");
  const totalCreditsCents = Math.max(0, sumSafeCents([grossTaxCents, -s.totalTaxCents]));
  const ga529Cents = line(s, "S1 9");
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: [F.taxableIncome],
      tax: F.balanceAfterCredits,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPrepayments,
      refund: [F.overpayment, F.refund],
      owed: [F.balanceDue, F.owed],
    },
    [
      [F.residencyStatus, "1"],
      [F.filingStatus, filingLetter],
      [F.dependentsA, String(deps)],
      [F.dependentsC, String(deps)],
      ...gaDependentEntries(input),
      [F.adjustments, w(adjustmentsCents)],
      [F.gaAgi, w(gaAgiCents)],
      ...(itemized
        ? ([
            [F.federalItemizedDeduction, w(fedItemizedCents)],
            [F.itemizedAdjustments, w(itemizedAdjCents)],
            [F.itemizedDeduction, w(gaItemizedCents)],
          ] as const)
        : ([[F.standardDeduction, w(standardCents)]] as const)),
      [F.incomeAfterDeduction, w(incomeAfterDeductionCents)],
      [F.dependentCount14, String(Math.min(deps, 9))],
      [F.dependentExemption, w(exemptionCents)],
      [F.incomeBeforeCredits, w(s.taxableIncomeCents)],
      [F.tax, w(grossTaxCents)],
      ...(lowIncomeCreditCents > 0 ? ([[F.lowIncomeCredit, w(Math.min(lowIncomeCreditCents, 99_900))]] as const) : []),
      ...(otherStateCreditCents > 0 ? ([[F.otherStateCredit, w(otherStateCreditCents)]] as const) : []),
      ...(itemizerCreditCents > 0 ? ([[F.itemizerCredit, w(itemizerCreditCents)]] as const) : []),
      ...(indCrCreditsCents > 0 ? ([[F.indCrCredits, w(indCrCreditsCents)]] as const) : []),
      [F.totalCredits, w(totalCreditsCents)],
      [F.totalPrepayments, w(sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]))],
      ...(ga529Cents > 0 ? ([[F.sch1Path2College529, w(ga529Cents)]] as const) : []),
      ...(adjustmentsCents !== 0 || ga529Cents > 0 ? ([[F.sch1NetAdjustments, w(adjustmentsCents)]] as const) : []),
    ],
  );
  if (deps > 4) {
    mapped.warnings.push(
      `GA_500_ADDITIONAL_DEPENDENTS_LIST: Form 500 Line 7d has 4 dependent slots, so ${deps - 4} additional dependent(s) must be attached on a supplemental list.`,
    );
  }
  for (const item of stateScheduleAttachments(s, input)) mapped.warnings.push(`${item.code}: ${item.message}`);
  return mapped;
}
