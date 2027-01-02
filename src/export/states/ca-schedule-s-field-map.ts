import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { ApportionedStateReturn, OtherStateTaxCreditItem, StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  apportionmentRatioOf,
  formatRatio4,
  otherStateCreditCentsOf,
  productMatchesRatio4,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import type { StateReconciliationDescriptor } from "./state-pdf-plan.js";

export const CA_540_S_FIELDS = {
  row1Desc: "540 Shedule S Form 1003",
  row1CaIncome: "540 Shedule S Form 1004",
  row1OtherIncome: "540 Shedule S Form 1005",
  totalCaIncome: "540 Shedule S Form 1012",
  totalOtherIncome: "540 Shedule S Form 1013",
  caTaxLiability: "540 Shedule S Form 1014",
  caDoubleTaxedIncome: "540 Shedule S Form 1015",
  caAgi: "540 Shedule S Form 1016",
  caRatio: "540 Shedule S Form 1017",
  caTaxOnDoubleTaxed: "540 Shedule S Form 1018",
  otherStateAbbrev: "540 Shedule S Form 1019",
  otherStateTaxPaid: "540 Shedule S Form 1020",
  otherDoubleTaxedIncome: "540 Shedule S Form 1021",
  otherStateAgi: "540 Shedule S Form 1022",
  otherRatio: "540 Shedule S Form 1023",
  otherTaxOnDoubleTaxed: "540 Shedule S Form 1024",
  credit: "540 Shedule S Form 1025",
} as const;

const CA_540_S_FIELDS_2026 = {
  ...CA_540_S_FIELDS,
  row1CaIncome: "540 Shedule S Form 1004_AMT12",
  row1OtherIncome: "540 Shedule S Form 1005_AMT12",
  totalCaIncome: "540 Shedule S Form 1012_AMT12",
  totalOtherIncome: "540 Shedule S Form 1013_AMT12",
  caTaxLiability: "540 Shedule S Form 1014_AMT12",
  caDoubleTaxedIncome: "540 Shedule S Form 1015_AMT12",
  caAgi: "540 Shedule S Form 1016_AMT12",
  caRatio: "540 Shedule S Form 1017_DEC4",
  caTaxOnDoubleTaxed: "540 Shedule S Form 1018_AMT12",
  otherStateAbbrev: "540 Shedule S Form 1019_ST",
  otherStateTaxPaid: "540 Shedule S Form 1020_AMT12",
  otherDoubleTaxedIncome: "540 Shedule S Form 1021_AMT12",
  otherStateAgi: "540 Shedule S Form 1022_AMT12",
  otherRatio: "540 Shedule S Form 1023_DEC4",
  otherTaxOnDoubleTaxed: "540 Shedule S Form 1024_AMT12",
  credit: "540 Shedule S Form 1025_AMT12",
} as const;

export const caScheduleSFieldsForYear = (taxYear: number) => (taxYear >= 2026 ? CA_540_S_FIELDS_2026 : CA_540_S_FIELDS);

interface CaScheduleSAmounts {
  items: readonly OtherStateTaxCreditItem[];
  primary: OtherStateTaxCreditItem | undefined;
  caTaxLiabilityCents: number;
  caAgiCents: number;
  doubleTaxedCents: number;
  caRatioText: string;
  caTaxOnDoubleTaxedCents: number;
  otherStateAbbrev: string;
  otherStateTaxPaidCents: number;
  otherStateAgiCents: number;
  otherRatioText: string;
  otherTaxOnDoubleTaxedCents: number;
  creditCents: number;
}

function hasOtherStateTaxCredits(s: StateReturnResult): s is ApportionedStateReturn {
  return "otherStateTaxCredits" in s && Array.isArray(s.otherStateTaxCredits);
}

const combedRatio = (ratioText: string): string => ratioText.replace(".", "");

function computeCaScheduleSAmounts(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
): CaScheduleSAmounts {
  const items = hasOtherStateTaxCredits(s) ? s.otherStateTaxCredits : [];
  const primary = items[0];
  const ostcCents = otherStateCreditCentsOf(s);
  const isPartYearOrNr = residency !== undefined && residency.residency !== "full_year";
  const line31 = stateLineCents(s, "31");
  const caTaxLiabilityCents = isPartYearOrNr
    ? (stateLineCents(s, "40") ?? sumSafeCents([s.totalTaxCents, ostcCents]))
    : line31 !== undefined
      ? Math.max(
          0,
          sumSafeCents([line31, -(stateLineCents(s, "32") ?? 0), -(stateLineCents(s, "40") ?? 0), -(stateLineCents(s, "46") ?? 0)]),
        )
      : sumSafeCents([s.totalTaxCents, ostcCents]);
  const caAgiCents = isPartYearOrNr
    ? (stateLineCents(s, "32") ?? residency.stateSourceIncomeCents ?? result.federal.agiCents)
    : (stateLineCents(s, "17") ?? result.federal.agiCents);
  const claimingRatio = apportionmentRatioOf(s, residency);
  const overlapShare = primary && claimingRatio > 0 ? Math.min(1, Math.max(0, primary.overlapRatio) / claimingRatio) : 0;
  const doubleTaxedCents =
    primary?.doubleTaxedIncomeCents !== undefined
      ? Math.max(0, primary.doubleTaxedIncomeCents)
      : Math.round(Math.max(0, caAgiCents) * overlapShare);
  const caRatio = caAgiCents > 0 ? doubleTaxedCents / caAgiCents : 0;
  const caTaxOnDoubleTaxedCents = primary
    ? primary.reverseCredit
      ? primary.nonresidentTaxPaidOnOverlapCents
      : primary.residentTaxOnOverlapCents
    : ostcCents;
  const otherStateAbbrev = primary?.otherState ?? "";
  const otherEntry = primary ? input.partYearStates?.find((entry) => entry.state === primary.otherState) : undefined;
  const otherReturn = primary ? result.stateReturns?.find((entry) => entry.code === primary.otherState) : undefined;
  const otherTaxOnDoubleTaxedCents = primary
    ? primary.reverseCredit
      ? primary.residentTaxOnOverlapCents
      : primary.nonresidentTaxPaidOnOverlapCents
    : ostcCents;
  const otherStateTaxPaidCents = primary
    ? (primary.actualOtherStateTaxPaidCents ?? otherReturn?.totalTaxCents ?? otherTaxOnDoubleTaxedCents)
    : ostcCents;
  const otherTaxedAgiCents =
    otherEntry?.residency === "full_year"
      ? result.federal.agiCents
      : (otherEntry?.stateSourceIncomeCents ??
        (otherReturn ? Math.round(result.federal.agiCents * apportionmentRatioOf(otherReturn, otherEntry)) : doubleTaxedCents));
  const otherStateAgiCents = Math.max(doubleTaxedCents, otherTaxedAgiCents);
  const otherRatio = otherStateAgiCents > 0 ? doubleTaxedCents / otherStateAgiCents : 0;
  const creditCents = primary ? primary.creditCents : ostcCents;

  return {
    items,
    primary,
    caTaxLiabilityCents,
    caAgiCents,
    doubleTaxedCents,
    caRatioText: formatRatio4(caRatio),
    caTaxOnDoubleTaxedCents,
    otherStateAbbrev,
    otherStateTaxPaidCents,
    otherStateAgiCents,
    otherRatioText: formatRatio4(otherRatio),
    otherTaxOnDoubleTaxedCents,
    creditCents,
  };
}

export function mapCaScheduleSFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = caScheduleSFieldsForYear(input.taxYear);
  const a = computeCaScheduleSAmounts(input, s, result, residency);
  const w = wholeDollarDigits;
  const text: Record<string, string> = {
    [F.row1Desc]: a.primary
      ? `${a.primary.reverseCredit ? "CA" : a.otherStateAbbrev}-source double-taxed income`
      : "Other-state double-taxed income",
    [F.row1CaIncome]: w(a.doubleTaxedCents),
    [F.row1OtherIncome]: w(a.doubleTaxedCents),
    [F.totalCaIncome]: w(a.doubleTaxedCents),
    [F.totalOtherIncome]: w(a.doubleTaxedCents),
    [F.caTaxLiability]: w(a.caTaxLiabilityCents),
    [F.caDoubleTaxedIncome]: w(a.doubleTaxedCents),
    [F.caAgi]: w(a.caAgiCents),
    [F.caRatio]: combedRatio(a.caRatioText),
    [F.caTaxOnDoubleTaxed]: w(a.caTaxOnDoubleTaxedCents),
    [F.otherStateAbbrev]: a.otherStateAbbrev,
    [F.otherStateTaxPaid]: w(a.otherStateTaxPaidCents),
    [F.otherDoubleTaxedIncome]: w(a.doubleTaxedCents),
    [F.otherStateAgi]: w(a.otherStateAgiCents),
    [F.otherRatio]: combedRatio(a.otherRatioText),
    [F.otherTaxOnDoubleTaxed]: w(a.otherTaxOnDoubleTaxedCents),
    [F.credit]: w(a.creditCents),
  };

  const warnings: string[] = [];
  const otherStatesLabel = a.items.length > 0 ? [...new Set(a.items.map((item) => item.otherState))].join(", ") : "the other state";
  warnings.push(
    `CA_SCHEDULE_S_OTHER_STATE_RETURN_COPY: Attach a copy of the ${otherStatesLabel} income tax return and proof of tax paid to California Schedule S before filing.`,
  );
  const unreconciledLines = [
    ...(productMatchesRatio4(a.caTaxLiabilityCents, a.caRatioText, a.caTaxOnDoubleTaxedCents) ? [] : ["line 6 (line 2 times line 5)"]),
    ...(productMatchesRatio4(a.otherStateTaxPaidCents, a.otherRatioText, a.otherTaxOnDoubleTaxedCents)
      ? []
      : ["line 11 (line 7 times line 10)"]),
  ];
  if (unreconciledLines.length > 0) {
    warnings.push(
      `CA_SCHEDULE_S_CALCULATION_REVIEW: California Schedule S ${unreconciledLines.join(" and ")} does not equal the amounts printed above it; confirm the California tax liability, tax paid to the other state, and double-taxed income, then recompute lines 6, 11, and 12 before filing.`,
    );
  }
  if (a.items.length > 1) {
    const extraStates = a.items
      .slice(1)
      .map((item) => item.otherState)
      .join(", ");
    warnings.push(
      `CA_SCHEDULE_S_MULTIPLE_STATES: California Schedule S covers one other state per form (${a.otherStateAbbrev} is populated here); complete and attach an additional Schedule S for ${extraStates} so total credits match Form 540 credit code 187.`,
    );
  }
  return { text, checkboxes: {}, warnings };
}

export function caScheduleSReconcileForYear(taxYear: number): StateReconciliationDescriptor {
  const F = caScheduleSFieldsForYear(taxYear);
  return {
    fields: [
      { field: F.caTaxLiability, expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).caTaxLiabilityCents },
      { field: F.caDoubleTaxedIncome, expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).doubleTaxedCents },
      { field: F.caAgi, expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).caAgiCents },
      { field: F.caTaxOnDoubleTaxed, expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).caTaxOnDoubleTaxedCents },
      { field: F.otherStateTaxPaid, expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).otherStateTaxPaidCents },
      {
        field: F.otherTaxOnDoubleTaxed,
        expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).otherTaxOnDoubleTaxedCents,
      },
      { field: F.credit, expectedCents: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).creditCents },
    ],
    textFields: [
      { field: F.caRatio, expected: (i, s, r, res) => combedRatio(computeCaScheduleSAmounts(i, s, r, res).caRatioText) },
      { field: F.otherStateAbbrev, expected: (i, s, r, res) => computeCaScheduleSAmounts(i, s, r, res).otherStateAbbrev },
      { field: F.otherRatio, expected: (i, s, r, res) => combedRatio(computeCaScheduleSAmounts(i, s, r, res).otherRatioText) },
    ],
  };
}
