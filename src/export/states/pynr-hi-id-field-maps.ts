import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { resolveIdahoPartYearMonths } from "../../tax/states/move-dates.js";
import type { FormFieldValues } from "../field-format.js";
import {
  apportionmentRatioOf,
  isoDateToMmDdYy,
  otherStateCreditCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  statePaymentsTotal,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetCreditExportAmounts, ptetPaymentExportAmounts } from "./state-ptet-export.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

function pct2(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "100.00" : "0.00";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 20_000n + BigInt(denCents)) / (2n * BigInt(denCents)));
  const clamped = Math.min(10_000, scaled);
  return `${Math.floor(clamped / 100)}.${String(clamped % 100).padStart(2, "0")}`;
}

function ratio2(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "1.00" : "0.00";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 200n + BigInt(denCents)) / (2n * BigInt(denCents)));
  const clamped = Math.min(100, scaled);
  return `${Math.floor(clamped / 100)}.${String(clamped % 100).padStart(2, "0")}`;
}

export const ID_43_FIELDS = {
  yourselfNonresidentCheckbox: "YourselfNonresident",
  spouseNonresidentCheckbox: "SpouseNonresident",
  yourselfPartYearCheckbox: "YourselfPartYear",
  spousePartYearCheckbox: "SpousePartYear",
  yourselfMonth: "FullMonthsYourself",
  spouseMonth: "FullMonthsSpouse",
  singleCheckbox: "FilingStatusSingle",
  jointCheckbox: "FilingStatusMarriedJoint",
  separateCheckbox: "FilingStatusMarriedSeparate",
  headCheckbox: "FilingStatusHead",
  qssCheckbox: "FilingStatusQualifying",
  householdYou: "6aYourself",
  householdSpouse: "6bSpouse",
  householdDependents: "6cDependents",
  householdTotal: "6dTotalHousehold",
  wages7: "L7Income",
  totalIncome20: "L20Income",
  totalAdjustments26: "L26Adjustments",
  idahoAgi27: "L27Adjustments",
  fedAgi28A: "L28AdjustmentsFederal",
  idahoAgi28B: "L28AdjustmentsIdaho",
  additions29A: "L29AdjustmentsFederal",
  additions29B: "L29AdjustmentsIdaho",
  subtractions30A: "L30AdjustmentsFederal",
  subtractions30B: "L30AdjustmentsIdaho",
  adjustedIncome31A: "L31AdjustmentsFederal",
  adjustedIncome31B: "L31AdjustmentsIdaho",
  age65YouCheckbox: "L32aYourself",
  age65SpouseCheckbox: "L32aSpouse",
  blindYouCheckbox: "L32bYourself",
  blindSpouseCheckbox: "L32bSpouse",
  dependentCheckbox: "L32cDependent",
  standardDeduction36: "L36",
  largerDeduction37: "L37",
  idahoPct38: "L38",
  proratedDeduction39: "L39",
  qbiDeduction40: "L40",
  taxableIncome41: "L41",
  tax42: "L42",
  otherStateCredit43: "L43Credits 2",
  otherCredits44: "L44Credits 2",
  businessCredits45: "L45Credits 2",
  childTaxCredit46: "L46Credits 2",
  taxAfterCredits47: "L47Credits 2",
  totalTax53: "OtherTaxesL53",
  totalPlusDonations62: "DonationsL62",
  foodTaxCreditInput63: "L63FoodTaxCredit Enter amount",
  foodTaxCredit63: "L63Amount",
  withholding66: "PymntsL66",
  estimatedPayments67: "PymntsL67",
  totalPayments70: "PymntsL70Total",
  taxDue71: "TxDueL71",
  totalDue74: "TxDueL74",
  overpaid75: "RefundL75",
  refund76: "RefundL76",
  applyNextYear76: "ApplyL76",
} as const;

export const ID_43_CHECKBOXES: readonly string[] = [
  ID_43_FIELDS.yourselfNonresidentCheckbox,
  ID_43_FIELDS.spouseNonresidentCheckbox,
  ID_43_FIELDS.yourselfPartYearCheckbox,
  ID_43_FIELDS.spousePartYearCheckbox,
  ID_43_FIELDS.singleCheckbox,
  ID_43_FIELDS.jointCheckbox,
  ID_43_FIELDS.separateCheckbox,
  ID_43_FIELDS.headCheckbox,
  ID_43_FIELDS.qssCheckbox,
  ID_43_FIELDS.age65YouCheckbox,
  ID_43_FIELDS.age65SpouseCheckbox,
  ID_43_FIELDS.blindYouCheckbox,
  ID_43_FIELDS.blindSpouseCheckbox,
  ID_43_FIELDS.dependentCheckbox,
];

export function mapId43Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = ID_43_FIELDS;
  const joint = isJoint(input);
  const qss = isQss(input);
  const partYear = residency?.residency === "part_year";
  const fedAgi = r.federal.agiCents;
  const ratio = apportionmentRatioOf(s, residency);
  const ratioBps = Math.round(ratio * 10_000);
  const adjustedIncome = lineOf(s, "31A");
  const additions = stateAdditionsCentsOf(s);
  const idahoAgi =
    residency?.apportionmentRatio === undefined && residency?.stateSourceIncomeCents !== undefined
      ? Math.max(0, residency.stateSourceIncomeCents)
      : mulRateHalfUp(Math.max(0, adjustedIncome), ratioBps, 10_000);
  const taxable = s.taxableIncomeCents;
  const proratedDed = Math.max(0, sumSafeCents([idahoAgi, -taxable]));
  const fullDed = ratioBps > 0 ? Math.round((proratedDed * 10_000) / ratioBps) : proratedDed;
  const taxBefore = lineOf(s, "3");
  const ctcApplied = lineOf(s, "4a");
  const grocery = lineOf(s, "4b");
  const ostc = otherStateCreditCentsOf(s);
  const taxAfterCredits = Math.max(0, sumSafeCents([taxBefore, -ostc, -ctcApplied]));
  const blindPbfWaived = input.primaryBlind === true || (joint && input.spouseBlind === true);
  const pbf = taxable > 0 && !blindPbfWaived ? 1_000 : 0;
  const totalTax53 = sumSafeCents([taxAfterCredits, pbf]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const ptet = ptetPaymentExportAmounts(s);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, grocery, ptet.ptetTotalCents]);
  const deps = depCount(input);
  const you = input.primaryClaimable === true ? 0 : 1;
  const sp = joint && input.spouseClaimable !== true ? 1 : 0;
  const resolvedMonths = partYear ? resolveIdahoPartYearMonths(residency, input.taxYear ?? 2025) : undefined;
  const months = resolvedMonths !== undefined ? String(resolvedMonths) : "";
  const text: Record<string, string> = {
    ...pairs([
      [F.wages7, idahoAgi],
      [F.totalIncome20, idahoAgi],
      [F.totalAdjustments26, 0],
      [F.idahoAgi27, idahoAgi],
      [F.fedAgi28A, fedAgi],
      [F.idahoAgi28B, idahoAgi],
      [F.additions29A, additions],
      [F.additions29B, 0],
      [F.subtractions30A, Math.max(0, sumSafeCents([fedAgi, additions, -adjustedIncome]))],
      [F.subtractions30B, 0],
      [F.adjustedIncome31A, adjustedIncome],
      [F.adjustedIncome31B, idahoAgi],
      [F.standardDeduction36, fullDed],
      [F.largerDeduction37, fullDed],
      [F.proratedDeduction39, proratedDed],
      [F.qbiDeduction40, 0],
      [F.taxableIncome41, taxable],
      [F.tax42, taxBefore],
      [F.otherStateCredit43, ostc],
      [F.otherCredits44, 0],
      [F.businessCredits45, 0],
      [F.childTaxCredit46, ctcApplied],
      [F.taxAfterCredits47, taxAfterCredits],
      [F.totalTax53, totalTax53],
      [F.totalPlusDonations62, totalTax53],
      [F.foodTaxCreditInput63, grocery],
      [F.foodTaxCredit63, grocery],
      [F.withholding66, withholding],
      [F.estimatedPayments67, s.estimatedPaymentsCents],
      [F.totalPayments70, totalPayments],
      [F.taxDue71, s.amountOwedCents],
      [F.totalDue74, s.amountOwedCents],
      [F.overpaid75, s.refundCents],
      [F.refund76, s.refundCents],
      [F.applyNextYear76, 0],
    ]),
    [F.idahoPct38]: pct2(idahoAgi, adjustedIncome),
    [F.householdYou]: String(you),
    [F.householdSpouse]: String(sp),
    [F.householdDependents]: String(deps),
    [F.householdTotal]: String(you + sp + deps),
    ...(months !== "" ? { [F.yourselfMonth]: months, ...(joint ? { [F.spouseMonth]: months } : {}) } : {}),
  };
  const warnings: string[] = [];
  if (pbf === 0 && taxable === 0) {
    warnings.push(
      "ID_43_PBF_PRINTED: Permanent Building Fund tax does not apply, but $10 is printed on Line 52 of Form 43; cross it out and verify Line 53 before filing.",
    );
  }
  if (ptet.ptetTotalCents > 0) {
    warnings.push(
      `ID_43_PTET_BUNDLED: Idaho Affected Business Entity (ABE) / PTET credit of $${w(ptet.ptetTotalCents)} is included in Line 70 total payments on this Form 43 PDF export; enter it on the ABE/PTET payment line and attach Form ID K-1 before filing.`,
    );
  }
  return {
    text,
    checkboxes: {
      [F.yourselfPartYearCheckbox]: partYear,
      [F.yourselfNonresidentCheckbox]: !partYear,
      [F.spousePartYearCheckbox]: joint && partYear,
      [F.spouseNonresidentCheckbox]: joint && !partYear,
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.jointCheckbox]: joint,
      [F.separateCheckbox]: input.filingStatus === "mfs",
      [F.headCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: qss,
      [F.age65YouCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
      [F.blindYouCheckbox]: input.primaryBlind === true,
      [F.blindSpouseCheckbox]: joint && input.spouseBlind === true,
      [F.dependentCheckbox]: input.primaryClaimable === true,
    },
    warnings,
  };
}

export const HI_N15_FIELDS = {
  partYearFromDate: "text1",
  partYearToDate: "text2",
  partYearMark: "ckbox1.0.0",
  nonresidentMark: "ckbox1.0.1",
  singleMark: "CB SINGLE",
  mfjMark: "CB MFJ",
  mfsMark: "CB MFS",
  hohMark: "CB HOH",
  qssMark: "CB QW",
  yourself65Mark: "ckbox1.3.0",
  spouse65Mark: "ckbox1.3.1",
  exemptions6ab: "6B",
  dependentsCount: "6C",
  exemptionsTotalCount: "6E",
  wagesColA: "7a.0",
  wagesColB: "7a.1",
  totalIncomeColA: "20a.0",
  totalIncomeColB: "20a.1",
  totalAdjustmentsColA: "34a",
  totalAdjustmentsColB: "34b",
  agiColA: "35a",
  agiColB: "35b",
  federalAgi36: "36",
  hiAgiRatio: "37",
  itemized39: "39",
  standardFull40a: "40a",
  standardProrated40b: "40b",
  afterDeduction41: "41",
  blindYourselfMark: "ckbx42.0",
  blindSpouseMark: "ckbx42.1",
  exemptionFull42a: "42a",
  exemptionProrated42b: "42b",
  taxableIncome43: "43",
  tax44: "44",
  taxRateScheduleMark: "ckbxTax2",
  foodExcise45: "45",
  cdcc47: "47",
  scheduleCrRefundable49: "49",
  totalRefundable50: "50",
  adjustedTaxLiability51: "51",
  nonrefundableCredits52: "52",
  balance53: "53",
  withholding54: "54",
  estimatedPayments55: "55",
  totalPayments58: "58",
  overpaid59: "59",
  line62: "62",
  appliedNextYear63: "63",
  refund64a: "64a",
  amountOwed65: "65",
  paymentAmount66: "66",
} as const;

const HI_STD_2025: Record<string, number> = { single: 440_000, mfs: 440_000, hoh: 642_400, mfj: 880_000 };

export function mapHiN15Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = HI_N15_FIELDS;
  const joint = isJoint(input);
  const qss = isQss(input);
  const partYear = residency?.residency === "part_year";
  const fedAgi = r.federal.agiCents;
  const hiAgiB = lineOf(s, "35B");
  const ratio = apportionmentRatioOf(s, residency);
  const ratioPct = Math.round(ratio * 100);
  const hiAgiA = ratioPct > 0 ? Math.round((hiAgiB * 100) / ratioPct) : fedAgi;
  const totalProratedDedEx = lineOf(s, "40b/42b");
  const deps = depCount(input);
  const selfEx = input.primaryClaimable === true ? 0 : 1;
  const spEx = joint && input.spouseClaimable !== true ? 1 : 0;
  const self65 = selfEx > 0 && isPrimaryAtLeastAge(input, 65) ? 1 : 0;
  const sp65 = spEx > 0 && isSpouseAtLeastAge(input, 65) ? 1 : 0;
  const ex6ab = selfEx + spEx + self65 + sp65;
  const totalEx = ex6ab + deps;
  const fullExCents = totalEx * 114_400;
  const proratedEx = Math.min(totalProratedDedEx, mulRateHalfUp(fullExCents, ratioPct, 100));
  const proratedDed = Math.max(0, sumSafeCents([totalProratedDedEx, -proratedEx]));
  const fullStdCents = HI_STD_2025[input.filingStatus ?? "single"] ?? 440_000;
  const afterDed41 = Math.max(0, sumSafeCents([hiAgiB, -proratedDed]));
  const ostc = otherStateCreditCentsOf(s);
  const ptet = ptetCreditExportAmounts(
    s,
    ostc,
    `HI_N15_PTET_BUNDLED: Hawaii Pass-Through Entity Tax credit of $${w(s.ptetCreditAppliedCents ?? 0)} is included in Line 52 nonrefundable credits (Schedule CR) on this Form N-15 PDF export; attach Schedule CR before filing.`,
  );
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const tax44 = sumSafeCents([ptet.prePtetTaxCents, ostc]);
  const adjusted51 = sumSafeCents([tax44, -refundableExcess]);
  const balance53 = sumSafeCents([adjusted51, -ptet.combinedNonrefundableCents]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments58 = sumSafeCents([withholding, s.estimatedPaymentsCents]);
  const text: Record<string, string> = {
    ...pairs([
      [F.wagesColA, hiAgiA],
      [F.wagesColB, hiAgiB],
      [F.totalIncomeColA, hiAgiA],
      [F.totalIncomeColB, hiAgiB],
      [F.totalAdjustmentsColA, 0],
      [F.totalAdjustmentsColB, 0],
      [F.agiColA, hiAgiA],
      [F.agiColB, hiAgiB],
      [F.federalAgi36, fedAgi],
      [F.itemized39, 0],
      [F.standardFull40a, fullStdCents],
      [F.standardProrated40b, proratedDed],
      [F.afterDeduction41, afterDed41],
      [F.exemptionFull42a, fullExCents],
      [F.exemptionProrated42b, proratedEx],
      [F.taxableIncome43, s.taxableIncomeCents],
      [F.tax44, tax44],
      [F.foodExcise45, 0],
      [F.cdcc47, 0],
      [F.scheduleCrRefundable49, refundableExcess],
      [F.totalRefundable50, refundableExcess],
      [F.adjustedTaxLiability51, adjusted51],
      [F.nonrefundableCredits52, ptet.combinedNonrefundableCents],
      [F.balance53, balance53],
      [F.withholding54, withholding],
      [F.estimatedPayments55, s.estimatedPaymentsCents],
      [F.totalPayments58, totalPayments58],
      [F.overpaid59, s.refundCents],
      [F.line62, s.refundCents],
      [F.appliedNextYear63, 0],
      [F.refund64a, s.refundCents],
      [F.amountOwed65, s.amountOwedCents],
      [F.paymentAmount66, s.amountOwedCents],
    ]),
    [F.hiAgiRatio]: ratio2(hiAgiB, hiAgiA),
    [F.partYearMark]: partYear ? "X" : "",
    [F.nonresidentMark]: partYear ? "" : "X",
    [F.singleMark]: input.filingStatus === "single" ? "X" : "",
    [F.mfjMark]: joint ? "X" : "",
    [F.mfsMark]: input.filingStatus === "mfs" ? "X" : "",
    [F.hohMark]: input.filingStatus === "hoh" ? "X" : "",
    [F.qssMark]: qss ? "X" : "",
    [F.yourself65Mark]: self65 > 0 ? "X" : "",
    [F.spouse65Mark]: sp65 > 0 ? "X" : "",
    [F.exemptions6ab]: String(ex6ab),
    [F.dependentsCount]: String(deps),
    [F.exemptionsTotalCount]: String(totalEx),
    [F.blindYourselfMark]: input.primaryBlind === true ? "X" : "",
    [F.blindSpouseMark]: joint && input.spouseBlind === true ? "X" : "",
    [F.taxRateScheduleMark]: "X",
  };
  if (partYear) {
    const start = isoDateToMmDdYy(residency?.startDate);
    const end = isoDateToMmDdYy(residency?.endDate);
    if (start) text[F.partYearFromDate] = start.replaceAll("-", "");
    if (end) text[F.partYearToDate] = end.replaceAll("-", "");
  }
  const warnings: string[] = ptet.warning ? [ptet.warning] : [];
  if (statePaymentsTotal(s) !== sumSafeCents([totalPayments58, refundableExcess])) {
    warnings.push("HI_N15_CREDITS_BUNDLED: Verify Hawaii refundable credits on Lines 45-50 before filing.");
  }
  return { text, checkboxes: {}, warnings };
}
