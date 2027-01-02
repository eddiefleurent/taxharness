import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { MT_FORM2_2026_EXTRA_OVERRIDES, mapMtForm2Fields, mtForm2FieldsForYear } from "./mt-form2-field-map.js";
import { ne1040nFieldsForYear } from "./ne-1040n-field-names.js";
import { mapNe1040nFields } from "./ne-ky-in-field-maps.js";
import { mtPyNrLines, nePyNrLines } from "./pynr-mountain-east-lines.js";
import { apportionmentRatioOf, otherStateCreditCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

const w = wholeDollarDigits;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

function isoToMmDdYyyyDigits(iso?: string): string {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return "";
  const [, year = "", month = "", day = ""] = match;
  return `${month}${day}${year}`;
}

function splitRatio5(numCents: number, denCents: number): { whole: string; frac5: string } {
  if (denCents <= 0) return numCents > 0 ? { whole: "1", frac5: "00000" } : { whole: "0", frac5: "00000" };
  const scaled = Number((BigInt(Math.max(0, numCents)) * 200_000n + BigInt(denCents)) / (2n * BigInt(denCents)));
  const clamped = Math.min(100_000, scaled);
  return { whole: String(Math.floor(clamped / 100_000)), frac5: String(clamped % 100_000).padStart(5, "0") };
}

function ratio6(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "1.000000" : "0.000000";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 2_000_000n + BigInt(denCents)) / (2n * BigInt(denCents)));
  const clamped = Math.min(1_000_000, scaled);
  return `${Math.floor(clamped / 1_000_000)}.${String(clamped % 1_000_000).padStart(6, "0")}`;
}

export const NE_1040N_SCH3_FIELDS = {
  neSourceIncome1: "1_3",
  neAdjustments2: "2_3",
  neAgi3: "3_2",
  ratioNumeratorA: "text_4",
  ratioNumeratorB: "4 Ratio  Nebraskas share of the total income calculate to six decimal places and round to five",
  ratioFedAgi: "text_5",
  ratioAdditions: "text_6",
  ratioSubtractions: "text_7",
  ratioDenominator: "text_8",
  ratioWhole4: "4_3",
  ratioDecimal4: "4_3a",
  neTaxableIncome5: "5_3",
  taxBeforeCredits6a: "6a",
  elderlyCredit6b: "6b",
  cdccNonref6c: "6c",
  subtotalCredits6d: "6d",
  taxAfterCredits6: "6_3",
  personalExemptionCredit7: "7_3",
  taxAfterPersonal8: "8_3",
  neIncomeTax9: "9_3",
  eitcChildren11a: "11 a",
  eitcFederal11b: "11 b",
  eitcFull11: "11_3",
  eitcProrated12: "12_3",
} as const;

const ne1040nSch3Fields2026 = { ...NE_1040N_SCH3_FIELDS, ratioNumeratorA: "4_ratio_schIII" } as const;

export function ne1040nSch3FieldsForYear(taxYear?: number) {
  return taxYear === 2026 ? ne1040nSch3Fields2026 : NE_1040N_SCH3_FIELDS;
}

export function mapNe1040nFieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapNe1040nFields(input, s, r, residency);
  const F = ne1040nFieldsForYear(input.taxYear);
  const fedAgi = r.federal.agiCents;
  const { fullTaxable, deduction, incomeBeforeAdjustments, increasing, decreasing } = nePyNrLines(input, s, r);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const ptet = ptetPaymentExportAmounts(s);
  const ostc = otherStateCreditCentsOf(s);
  const prePtetTax = ptet.prePtetTaxCents;
  const taxBeforeOstc = sumSafeCents([prePtetTax, ostc]);
  const text: Record<string, string> = {
    ...base.text,
    ...pairs([
      [F.federalAgi, fedAgi],
      [F.standardDeduction, deduction],
      [F.totalItemized, 0],
      [F.neItemized, 0],
      [F.deduction, deduction],
      [F.incomeBeforeAdjustments, incomeBeforeAdjustments],
      [F.adjustmentsIncreasing, increasing],
      [F.adjustmentsDecreasing, decreasing],
      [F.taxableIncome, fullTaxable],
      [F.taxBeforeCredits, taxBeforeOstc],
      [F.taxBeforePersonalCredit, taxBeforeOstc],
      [F.personalExemptionCredit, 0],
      [F.otherStateCredit, ostc],
      [F.cdccNonrefundable, 0],
      [F.totalNonrefundableCredits, ostc],
      [F.taxAfterCredits, prePtetTax],
      [F.withholdingW2, withholding],
      [F.ptetCredit, ptet.ptetTotalCents],
      [F.estimatedPayments, s.estimatedPaymentsCents],
      [F.eitcRefundable, ptet.nonPtetRefundableCents],
      [F.cdccRefundable, 0],
      [F.totalPayments, ptet.totalPaymentsCents],
      [F.actualTaxPaid, ptet.totalPaymentsCents],
      [F.totalTaxPenalty, prePtetTax],
      [F.amountOwed, s.amountOwedCents],
      [F.overpayment, s.refundCents],
      [F.refund, s.refundCents],
    ]),
  };
  const warnings = base.warnings.filter((warning) => !warning.startsWith("NE_SCHEDULE_I_BUNDLED"));
  if (decreasing > 0) {
    warnings.push(
      `NE_SCHEDULE_I_BUNDLED: Nebraska decreasing adjustments of $${w(decreasing)} (U.S. obligation and Social Security subtractions) are entered as a single Schedule I total on Line 13 of this PDF export; attach Schedule I before filing.`,
    );
  }
  return { text, checkboxes: base.checkboxes, radios: base.radios, warnings };
}

export function mapNe1040nSch3Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = ne1040nSch3FieldsForYear(input.taxYear);
  const fedAgi = r.federal.agiCents;
  const ratio = apportionmentRatioOf(s, residency);
  const neSource =
    stateLineCents(s, "Ratio") ??
    (residency?.apportionmentRatio === undefined && residency?.stateSourceIncomeCents !== undefined
      ? Math.max(0, residency.stateSourceIncomeCents)
      : mulRateHalfUp(Math.max(0, fedAgi), Math.round(ratio * 100_000), 100_000));
  const { fullTaxable, increasing, decreasing } = nePyNrLines(input, s, r);
  const worldwideNeAgi = Math.max(0, sumSafeCents([fedAgi, increasing, -decreasing]));
  const { whole, frac5 } = splitRatio5(neSource, worldwideNeAgi);
  const exemptions = 1 + (isJoint(input) ? 1 : 0) + depCount(input);
  const personalCredit = exemptions * (input.taxYear === 2026 ? 17_600 : 17_100);
  const ptet = ptetPaymentExportAmounts(s);
  const fullTaxAfterPersonal = stateLineCents(s, "Full") ?? ptet.prePtetTaxCents;
  const taxBeforePersonal = sumSafeCents([fullTaxAfterPersonal, personalCredit]);
  const fedEic = residency?.residency === "part_year" ? (r.federal.earnedIncomeCreditCents ?? 0) : 0;
  const fullEitc = mulRateHalfUp(fedEic, 10, 100);
  const proratedEitc = ptet.nonPtetRefundableCents;
  const text: Record<string, string> = {
    ...pairs([
      [F.neSourceIncome1, neSource],
      [F.neAdjustments2, 0],
      [F.neAgi3, neSource],
      [F.ratioNumeratorA, neSource],
      [F.ratioNumeratorB, neSource],
      [F.ratioFedAgi, fedAgi],
      [F.ratioAdditions, increasing],
      [F.ratioSubtractions, decreasing],
      [F.ratioDenominator, worldwideNeAgi],
      [F.neTaxableIncome5, fullTaxable],
      [F.taxBeforeCredits6a, taxBeforePersonal],
      [F.elderlyCredit6b, 0],
      [F.cdccNonref6c, 0],
      [F.subtotalCredits6d, 0],
      [F.taxAfterCredits6, taxBeforePersonal],
      [F.personalExemptionCredit7, personalCredit],
      [F.taxAfterPersonal8, fullTaxAfterPersonal],
      [F.neIncomeTax9, ptet.prePtetTaxCents],
      [F.eitcFederal11b, fedEic],
      [F.eitcFull11, fullEitc],
      [F.eitcProrated12, proratedEitc],
    ]),
    [F.ratioWhole4]: whole,
    [F.ratioDecimal4]: frac5,
    [F.eitcChildren11a]: String(fedEic > 0 ? depCount(input) : 0),
  };
  return { text, checkboxes: {}, warnings: [] };
}

export const MT_FORM2_SCH2_FIELDS = {
  filingStatusCheckbox: "Filing Status",
  residencyStatusCheckbox: "Residency Status",
  dateOfResidencyChange: "Date of Residency Change",
  sch2Wages1: "Schedule II Line 1",
  sch2MtOrdinaryTotal15: "Schedule II Line 15",
  sch2EverywhereTotal16a: "Schedule II Line 16a",
  sch2EverywhereAdj16b: "Schedule II Line 16b",
  sch2EverywhereLtcg16c: "Schedule II Line 16c",
  sch2EverywhereOrd16: "Schedule II Line 16",
  sch2OrdRatio17: "Schedule II Line 17",
  sch2OrdTax18: "Schedule II Line 18",
  sch2MtOrdTax19: "Schedule II Line 19",
  sch2TotalLtcg20: "Schedule II Line 20",
  sch2MtLtcg21: "Schedule II Line 21",
  sch2LtcgRatio22: "Schedule II Line 22",
  sch2LtcgTax23: "Schedule II Line 23",
  sch2MtLtcgTax24: "Schedule II Line 24",
  sch2TotalMtTax25: "Schedule II Line 25",
} as const;

export const MT_FORM2_2026_STATUS_RADIOS = {
  single: { field: "FilingStatus_A", value: "Single" },
  mfj: { field: "FilingStatus_B", value: "Married Filing Jointly" },
  mfs: { field: "FilingStatus_C", value: "Married Filing Separately" },
  qss: { field: "FilingStatus_D", value: "Qualifying Surviving Spouse" },
  hoh: { field: "FilingStatus_E", value: "Head of Household" },
  resident: { field: "ResidencyStatus_A", value: "Resident" },
  partYear: { field: "ResidencyStatus_B", value: "Part-year Resident" },
  mixed: { field: "ResidencyStatus_C", value: "Mixed Residency" },
  nonresident: { field: "ResidencyStatus_D", value: "Nonresident" },
} as const;

function mtFilingStatusValue(input: TaxReturnInputDraft): string {
  if (isQss(input)) return "Qualifying#20Surviving#20Spouse";
  if (input.filingStatus === "mfj") return "2a";
  if (input.filingStatus === "mfs") return "Married#20Filing#20Separately";
  if (input.filingStatus === "hoh") return "Head#20of#20Household";
  return "Single";
}

function mtFilingStatusRadio2026(input: TaxReturnInputDraft): { readonly field: string; readonly value: string } {
  if (isQss(input)) return MT_FORM2_2026_STATUS_RADIOS.qss;
  if (input.filingStatus === "mfj") return MT_FORM2_2026_STATUS_RADIOS.mfj;
  if (input.filingStatus === "mfs") return MT_FORM2_2026_STATUS_RADIOS.mfs;
  if (input.filingStatus === "hoh") return MT_FORM2_2026_STATUS_RADIOS.hoh;
  return MT_FORM2_2026_STATUS_RADIOS.single;
}

export function mapMtForm2FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const is2026Plus = (input.taxYear ?? 2025) >= 2026;
  const base = mapMtForm2Fields(input, s, r);
  const F = mtForm2FieldsForYear(input.taxYear);
  const S2 = MT_FORM2_SCH2_FIELDS;
  const partYear = residency?.residency === "part_year";
  const fedAgi = r.federal.agiCents;
  const mt = mtPyNrLines(input, s, r);
  const stdOrItemized = is2026Plus ? Math.min(mt.deductionPlusQbi, Math.max(0, r.federal.deductionCents)) : mt.deductionPlusQbi;
  const additionalDeductions = is2026Plus ? Math.max(0, sumSafeCents([mt.deductionPlusQbi, -stdOrItemized])) : 0;
  const ratio = apportionmentRatioOf(s, residency);
  const ratioMillionths = Math.round(ratio * 1_000_000);
  const mtTotalSource =
    stateLineCents(s, "Ratio") ??
    (residency?.apportionmentRatio === undefined && residency?.stateSourceIncomeCents !== undefined
      ? Math.max(0, residency.stateSourceIncomeCents)
      : mulRateHalfUp(Math.max(0, fedAgi), ratioMillionths, 1_000_000));
  const mtLtcg =
    residency?.stateSourceLongTermCapitalGainCents !== undefined
      ? Math.max(0, residency.stateSourceLongTermCapitalGainCents)
      : mulRateHalfUp(mt.netLtcg, ratioMillionths, 1_000_000);
  const mtOrdinary = Math.max(0, sumSafeCents([mtTotalSource, -mtLtcg]));
  const everywhereOrd = Math.max(0, sumSafeCents([fedAgi, -mt.netLtcg]));
  const ptet = ptetPaymentExportAmounts(s);
  const prePtetTax = ptet.prePtetTaxCents;
  const fullTax = stateLineCents(s, "Full") ?? prePtetTax;
  const fullOrdTax = Math.max(0, sumSafeCents([fullTax, -mt.fullLtcgTax]));
  const mtOrdTax =
    stateLineCents(s, "Ord") ?? Math.max(0, sumSafeCents([prePtetTax, -mulRateHalfUp(mt.fullLtcgTax, ratioMillionths, 1_000_000)]));
  const mtLtcgTax = stateLineCents(s, "LTCG") ?? Math.max(0, sumSafeCents([prePtetTax, -mtOrdTax]));
  const totalMtTax25 = sumSafeCents([mtOrdTax, mtLtcgTax]);
  const changeDate = partYear ? isoToMmDdYyyyDigits(residency?.startDate ?? residency?.endDate) : "";
  const text: Record<string, string> = {
    ...base.text,
    ...pairs([
      [F.deductionPlusQbi, stdOrItemized],
      ...(is2026Plus ? ([[MT_FORM2_2026_EXTRA_OVERRIDES.additionalDeductions, additionalDeductions]] as const) : []),
      [F.startingBase, mt.startingBase],
      [F.additions, mt.additions],
      [F.subtractions, mt.subtractions],
      [F.seniorExemption, mt.seniorExemption],
      [F.taxableIncome, mt.fullTaxable],
      [F.taxBeforeCredits, totalMtTax25],
      [F.taxAfterCredits, prePtetTax],
      [F.p2TaxableIncome, mt.fullTaxable],
      [F.p2LesserLtcg, mt.p2Lesser],
      ...(is2026Plus
        ? ([
            [MT_FORM2_2026_EXTRA_OVERRIDES.p2EntrepreneurMagnetGains, 0],
            [MT_FORM2_2026_EXTRA_OVERRIDES.p2NetLtcgAfterMagnet, mt.p2Lesser],
          ] as const)
        : []),
      [F.p2OrdinaryIncome, mt.p2Ordinary],
      [F.p2Threshold, mt.threshold],
      [F.p2ThresholdRoom, mt.room],
      [F.p2LtcgLowerBase, mt.lowerLtcg],
      [F.p2LtcgLowerTax, mt.lowerTax],
      [F.p2LtcgUpperBase, mt.upperLtcg],
      [F.p2LtcgUpperTax, mt.upperTax],
      [F.p2LtcgTax, mt.fullLtcgTax],
      [F.p2OrdinaryTax, fullOrdTax],
      [S2.sch2Wages1, mtOrdinary],
      [S2.sch2MtOrdinaryTotal15, mtOrdinary],
      [S2.sch2EverywhereTotal16a, r.federal.totalIncomeCents],
      [S2.sch2EverywhereAdj16b, r.federal.adjustmentsCents],
      [S2.sch2EverywhereLtcg16c, mt.netLtcg],
      [S2.sch2EverywhereOrd16, everywhereOrd],
      [S2.sch2OrdTax18, fullOrdTax],
      [S2.sch2MtOrdTax19, mtOrdTax],
      [S2.sch2TotalLtcg20, mt.netLtcg],
      [S2.sch2MtLtcg21, mtLtcg],
      [S2.sch2LtcgTax23, mt.fullLtcgTax],
      [S2.sch2MtLtcgTax24, mtLtcgTax],
      [S2.sch2TotalMtTax25, totalMtTax25],
    ]),
    [S2.sch2OrdRatio17]: ratio6(mtOrdinary, everywhereOrd),
    [S2.sch2LtcgRatio22]: mt.netLtcg > 0 ? ratio6(mtLtcg, mt.netLtcg) : "0.000000",
    ...(changeDate !== "" ? { [S2.dateOfResidencyChange]: changeDate } : {}),
  };
  delete text[F.p2ResidentTax];
  const warnings = base.warnings.filter(
    (warning) => !warning.startsWith("MT_FORM2_STATUS_BUNDLED") && !warning.startsWith("MT_SUBTRACTIONS_BUNDLED"),
  );
  if (mt.subtractions > 0) {
    warnings.push(
      "MT_SUBTRACTIONS_BUNDLED: Montana subtractions on Line 5 of this PDF export are a reconciling plug so Line 7 equals Montana taxable income; verify Schedule I before filing.",
    );
  }
  if (is2026Plus) {
    const filingRadio = mtFilingStatusRadio2026(input);
    const residencyRadio = partYear ? MT_FORM2_2026_STATUS_RADIOS.partYear : MT_FORM2_2026_STATUS_RADIOS.nonresident;
    return {
      text,
      checkboxes: {},
      radios: { [filingRadio.field]: filingRadio.value, [residencyRadio.field]: residencyRadio.value },
      warnings,
    };
  }
  return {
    text,
    checkboxes: {
      [S2.filingStatusCheckbox]: mtFilingStatusValue(input),
      [S2.residencyStatusCheckbox]: partYear ? "Part-year#20Resident" : "Nonresident",
    },
    warnings,
  };
}
