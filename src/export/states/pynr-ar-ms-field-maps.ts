import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { FilingStatus, StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  formatRatio4,
  isoDateToMmDdYyyy,
  otherStateCreditCentsOf,
  stateLineCents,
  statePaymentsTotal,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

const w = wholeDollarDigits;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function isoToMmDdYyyyDigits(iso?: string): string | undefined {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return undefined;
  const [, year, month, day] = match;
  return year && month && day ? `${month}${day}${year}` : undefined;
}

export const AR_AR1000NR_FIELDS = {
  partYearFromDate: "ARNR-1-24",
  partYearToDate: "ARNR-1-25",
  personalCredit7aCount: "ARNR-49",
  personalCredit7a: "ARNR-50",
  personalCredit7bCount: "ARNR-1-69",
  personalCredit7b: "ARNR-1-70",
  personalCredit7c: "ARNR-1-71",
  totalIncome23ColA: "ARNR-2-50",
  totalIncome23ColC: "ARNR-2-52",
  adjustments24ColA: "ARNR-2-53",
  adjustments24ColC: "ARNR-2-55",
  agi25ColA: "ARNR-2-56",
  agi25ColC: "ARNR-2-58",
  deduction27ColA: "ARNR-2-61",
  taxableIncome28ColA: "ARNR-2-63",
  tax29ColA: "ARNR-2-65",
  combinedTax30: "ARNR-2-67",
  totalTax33: "ARNR-2-70",
  personalCredits34: "ARNR-2-71",
  childCareCredit35: "ARNR-2-72",
  otherCredits36: "ARNR-2-73",
  totalCredits37: "ARNR-2-74",
  netTax38: "ARNR-2-75",
  arSourceAgi38A: "ARNR-2-76",
  totalAgi38B: "ARNR-2-77",
  apportionmentRatio38C: "ARNR-2-78",
  apportionedTax38D: "ARNR-2-79",
  withholding39a: "ARNR-2-80",
  estimated40: "ARNR-2-81",
  totalPayments44: "ARNR-2-86",
  adjustedPayments46: "ARNR-2-88",
  overpayment47: "ARNR-2-89",
  refund50: "ARNR-2-92",
  amountDue51: "ARNR-2-93",
  totalDue52c: "ARNR-2-96",
} as const;

export function mapArAr1000nrFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = AR_AR1000NR_FIELDS;
  const isPartYear = residency?.residency === "part_year";
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const arSource = stateLineCents(s, "Ratio") ?? residency?.stateSourceIncomeCents ?? apportionedCentsByRatio(fedAgi, ratio);
  const fullTaxable = stateLineCents(s, "Base") ?? s.taxableIncomeCents;
  const fullTax = stateLineCents(s, "Full") ?? s.totalTaxCents;
  const deduction = Math.max(0, sumSafeCents([fedAgi, -fullTaxable]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = statePaymentsTotal(s);
  const baseBoxes = input.filingStatus === "mfj" || input.filingStatus === "hoh" ? 2 : 1;
  const seniorBoxes = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (isJoint(input) && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const boxes7a = baseBoxes + seniorBoxes;
  const boxes7b = depCount(input);
  const personalCreditCents = (boxes7a + boxes7b) * 2_900;
  const grossTax = stateLineCents(s, "Gross") ?? fullTax;
  const otherCredits = Math.max(0, sumSafeCents([grossTax, -fullTax, -personalCreditCents]));
  const text: Record<string, string> = {
    [F.personalCredit7aCount]: String(boxes7a),
    [F.personalCredit7a]: w(boxes7a * 2_900),
    [F.personalCredit7bCount]: String(boxes7b),
    [F.personalCredit7b]: w(boxes7b * 2_900),
    [F.personalCredit7c]: w(personalCreditCents),
    [F.totalIncome23ColA]: w(fedAgi),
    [F.totalIncome23ColC]: w(arSource),
    [F.adjustments24ColA]: "0",
    [F.adjustments24ColC]: "0",
    [F.agi25ColA]: w(fedAgi),
    [F.agi25ColC]: w(arSource),
    [F.deduction27ColA]: w(deduction),
    [F.taxableIncome28ColA]: w(fullTaxable),
    [F.tax29ColA]: w(grossTax),
    [F.combinedTax30]: w(grossTax),
    [F.totalTax33]: w(grossTax),
    [F.personalCredits34]: w(personalCreditCents),
    [F.childCareCredit35]: "0",
    [F.otherCredits36]: w(otherCredits),
    [F.totalCredits37]: w(sumSafeCents([personalCreditCents, otherCredits])),
    [F.netTax38]: w(fullTax),
    [F.arSourceAgi38A]: w(arSource),
    [F.totalAgi38B]: w(fedAgi),
    [F.apportionmentRatio38C]: formatRatio4(ratio),
    [F.apportionedTax38D]: w(s.totalTaxCents),
    [F.withholding39a]: w(withholding),
    [F.estimated40]: w(s.estimatedPaymentsCents),
    [F.totalPayments44]: w(totalPayments),
    [F.adjustedPayments46]: w(totalPayments),
    [F.overpayment47]: w(s.refundCents),
    [F.refund50]: w(s.refundCents),
    [F.amountDue51]: w(s.amountOwedCents),
    [F.totalDue52c]: w(s.amountOwedCents),
  };
  if (isPartYear) {
    const start = isoDateToMmDdYyyy(residency.startDate);
    const end = isoDateToMmDdYyyy(residency.endDate);
    if (start) text[F.partYearFromDate] = start;
    if (end) text[F.partYearToDate] = end;
  }
  const filingChoice = isQss(input)
    ? "6"
    : input.filingStatus === "mfj"
      ? "2"
      : input.filingStatus === "hoh"
        ? "3"
        : input.filingStatus === "mfs"
          ? "5"
          : "1";
  return {
    text,
    checkboxes: {},
    radios: {
      "ARNR-21": isPartYear ? "Part" : "Non",
      "ARNR-34": filingChoice,
      "ARNR-2-59": s.deductionUsed === "itemized" ? "Choice3" : "Choice2",
    },
    warnings: [],
  };
}

export const MS_80205_FIELDS = {
  nonresidentCheckbox: "N R",
  partYearCheckbox: "P YR",
  partYearBeginDate: "PartYearBegin",
  partYearEndDate: "PartYearEnd",
  filingStatusCheckbox: "Filing St",
  dependentsTotalLine7Count: "TotalDependents",
  taxpayerOver65Checkbox: "TaxpayerOver65",
  taxpayerBlindCheckbox: "TaxpayerBlind",
  spouseOver65Checkbox: "SpouseOver65",
  spouseBlindCheckbox: "SpouseBlind",
  dependentsPlusBoxesLine9Count: "Total dependents line 7 plus number of boxes checked line 8",
  dependentBonusLine10: "Line10",
  filingStatusExemptionLine11: "Line11",
  totalExemptionsLine12: "Line12",
  msAgi13a: "13a",
  allSourcesAgi13b: "13b",
  prorationPctWhole13c1: "13c1",
  prorationPctFrac13c2: "13c2",
  totalDeductions14a: "14a",
  msDeductions14b: "14b",
  totalExemptions15a: "15a",
  msExemptions15b: "15b",
  msAgiTaxpayer16A: "16A",
  msAgiSpouse16B: "16B",
  deductionTaxpayer17A: "17A",
  deductionSpouse17B: "17B",
  exemptionsTaxpayer18A: "18A",
  exemptionsSpouse18B: "18B",
  taxableTaxpayer19A: "19A",
  taxableSpouse19B: "19B",
  incomeTaxDue20: "20",
  otherCredits21: "21",
  netIncomeTax22: "22",
  useTax23: "23",
  catastropheTax24: "24",
  totalTaxDue25: "25",
  withholding26: "26",
  estimatedPayments27: "27",
  passThroughCredit28: "28",
  priorRefund29: "29",
  totalPayments30: "30",
  overpayment31: "31",
  interestPenalty32: "32",
  adjustedOverpayment33: "33",
  appliedToNextYear34: "34",
  refund35: "35",
  balanceDue36: "36",
  interestPenaltyDue37: "37",
  totalDue38: "38",
  totalIncomeAllSources50A: "49A",
  totalIncomeMs50B: "49B",
  totalAdjAllSources66A: "65A",
  totalAdjMs66B: "65B",
  agiAllSources67A: "66A",
  agiMs67B: "66B",
  splitMsAgiTaxpayer68A: "67A",
  splitMsAgiSpouse68B: "67B",
} as const;

export const MS_80205_CHECKBOXES: readonly string[] = [
  MS_80205_FIELDS.nonresidentCheckbox,
  MS_80205_FIELDS.partYearCheckbox,
  MS_80205_FIELDS.filingStatusCheckbox,
  MS_80205_FIELDS.taxpayerOver65Checkbox,
  MS_80205_FIELDS.taxpayerBlindCheckbox,
  MS_80205_FIELDS.spouseOver65Checkbox,
  MS_80205_FIELDS.spouseBlindCheckbox,
];

const MS_EXEMPTION_CENTS: Record<FilingStatus, number> = { single: 600_000, mfj: 1_200_000, hoh: 800_000, mfs: 600_000 };
const MS_FILING_STATUS_RADIO: Record<FilingStatus, string> = { mfj: "1", mfs: "3", hoh: "4", single: "5" };
const isMsCode = (state: string | undefined): boolean => (state ?? "").trim().toUpperCase() === "MS";

function hasSpouseMsSourceIncome(input: TaxReturnInputDraft, isPartYear: boolean): boolean {
  const nz = (cents: number | undefined): number => cents ?? 0;
  const hasSpouseMsW2 = (input.w2s ?? []).some((w2) => {
    if (w2.owner !== "spouse" || nz(w2.box1WagesCents) <= 0) return false;
    const hasLabel = (w2.state ?? "").trim() !== "" || (w2.additionalStates ?? []).some((row) => row.state.trim() !== "");
    if (!hasLabel) return true;
    return isMsCode(w2.state) || (w2.additionalStates ?? []).some((row) => isMsCode(row.state));
  });
  const hasSpouseSe =
    nz(input.spouseScheduleCNetProfitCents) > 0 ||
    (input.scheduleCOwner === "spouse" && nz(input.scheduleCNetProfitCents) > 0) ||
    (input.scheduleCBusinesses ?? []).some(
      (b) => b.owner === "spouse" && sumSafeCents([nz(b.grossReceiptsCents), nz(b.otherIncomeCents)]) > 0,
    ) ||
    (input.form1099Necs ?? []).some((f) => f.owner === "spouse" && nz(f.box1NonemployeeCompensationCents) > 0) ||
    (input.form1099Ks ?? []).some((f) => f.owner === "spouse" && f.isPersonalOrNonBusiness !== true && nz(f.box1aGrossAmountCents) > 0);
  if (hasSpouseMsW2 || hasSpouseSe) return true;
  if (!isPartYear) return false;
  return (
    (input.form1099Ints ?? []).some(
      (f) => f.owner === "spouse" && sumSafeCents([nz(f.box1InterestCents), nz(f.box3UsTreasuryInterestCents)]) > 0,
    ) ||
    (input.form1099Divs ?? []).some(
      (f) => f.owner === "spouse" && sumSafeCents([nz(f.box1aOrdinaryDividendsCents), nz(f.box2aCapitalGainDistCents)]) > 0,
    )
  );
}

export function mapMs80205Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = MS_80205_FIELDS;
  const joint = isJoint(input);
  const isPartYear = residency?.residency === "part_year";
  const ratio = apportionmentRatioOf(s, residency);
  const allSourcesAgi = r.federal.agiCents;
  const msAgi = stateLineCents(s, "MS AGI") ?? residency?.stateSourceIncomeCents ?? apportionedCentsByRatio(allSourcesAgi, ratio);
  const proratedCombined = stateLineCents(s, "Prorated") ?? Math.max(0, sumSafeCents([msAgi, -s.taxableIncomeCents]));
  const deps = depCount(input);
  const seniorPrimary = isPrimaryAtLeastAge(input, 65);
  const seniorSpouse = joint && isSpouseAtLeastAge(input, 65);
  const blindPrimary = input.primaryBlind === true;
  const blindSpouse = joint && input.spouseBlind === true;
  const boxesChecked = (seniorPrimary ? 1 : 0) + (seniorSpouse ? 1 : 0) + (blindPrimary ? 1 : 0) + (blindSpouse ? 1 : 0);
  const dependentBonus = 150_000 * (deps + boxesChecked);
  const msStatus = isQss(input) ? "hoh" : (input.filingStatus ?? "single");
  const filingExemption = MS_EXEMPTION_CENTS[msStatus];
  const totalExemptions = sumSafeCents([dependentBonus, filingExemption]);
  const proratedExemptions = Math.min(proratedCombined, apportionedCentsByRatio(totalExemptions, ratio));
  const proratedDeductions = Math.max(0, sumSafeCents([proratedCombined, -proratedExemptions]));
  const totalDeductions =
    ratio > 0 ? Math.max(proratedDeductions, Math.round(proratedDeductions / Math.min(1, ratio))) : proratedDeductions;
  const scaledPct = Math.round(Math.min(1, Math.max(0, ratio)) * 1_000_000);
  const pctWhole = Math.min(99, Math.trunc(scaledPct / 10_000));
  const pctFrac = scaledPct >= 1_000_000 ? "9999" : String(scaledPct % 10_000).padStart(4, "0");
  const ptet = ptetPaymentExportAmounts(s);
  const ostc = otherStateCreditCentsOf(s);
  const splitMsAgiA = stateLineCents(s, "MS AGI A");
  const splitMsAgiB = stateLineCents(s, "MS AGI B");
  const splitTaxableA = stateLineCents(s, "Taxable A");
  const splitTaxableB = stateLineCents(s, "Taxable B");
  const hasSpouseSplit =
    joint && splitMsAgiA !== undefined && splitMsAgiB !== undefined && splitTaxableA !== undefined && splitTaxableB !== undefined;
  const msAgiTaxpayer = hasSpouseSplit ? splitMsAgiA : msAgi;
  const msAgiSpouse = hasSpouseSplit ? splitMsAgiB : 0;
  const taxableTaxpayer = hasSpouseSplit ? splitTaxableA : s.taxableIncomeCents;
  const taxableSpouse = hasSpouseSplit ? splitTaxableB : 0;
  const spouseDedExBudget = hasSpouseSplit ? Math.min(proratedCombined, Math.max(0, sumSafeCents([msAgiSpouse, -taxableSpouse]))) : 0;
  const deductionSpouse = hasSpouseSplit ? Math.min(proratedDeductions, spouseDedExBudget) : 0;
  const exemptionSpouse = hasSpouseSplit
    ? Math.min(proratedExemptions, Math.max(0, sumSafeCents([spouseDedExBudget, -deductionSpouse])))
    : 0;
  const deductionTaxpayer = Math.max(0, sumSafeCents([proratedDeductions, -deductionSpouse]));
  const exemptionTaxpayer = Math.max(0, sumSafeCents([proratedExemptions, -exemptionSpouse]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const passThroughCredit = sumSafeCents([ptet.nonPtetRefundableCents, ptet.ptetTotalCents]);
  const totalPayments = ptet.totalPaymentsCents;
  const warnings: string[] = [];
  if (ptet.ptetTotalCents > 0 && ptet.nonPtetRefundableCents > 0) {
    warnings.push(
      "MS_80205_PTET_BUNDLED: Mississippi pass-through entity tax credit and other refundable credits are combined on Form 80-205 Line 28; verify Form 80-161 and Line 28 before filing.",
    );
  }
  if (ostc > 0) {
    warnings.push(
      "MS_80205_OSTC_UNSUPPORTED_LINE: Mississippi Form 80-205 Line 21 is limited to Form 80-401 credits and does not support Form 80-160 other-state tax credits; review the credit and net tax manually before filing.",
    );
  }
  if (joint && !hasSpouseSplit && msAgi > 0 && hasSpouseMsSourceIncome(input, isPartYear)) {
    warnings.push(
      "MS_80205_MFJ_COLUMN_A_BUNDLED: Spouse Mississippi income is bundled into Column A on Form 80-205 on this PDF export (Column B is zero) so the joint amounts reconcile; verify Columns A and B before filing.",
    );
  }
  const text: Record<string, string> = {
    [F.dependentsTotalLine7Count]: String(deps),
    [F.dependentsPlusBoxesLine9Count]: String(deps + boxesChecked),
    [F.dependentBonusLine10]: w(dependentBonus),
    [F.filingStatusExemptionLine11]: w(filingExemption),
    [F.totalExemptionsLine12]: w(totalExemptions),
    [F.msAgi13a]: w(msAgi),
    [F.allSourcesAgi13b]: w(allSourcesAgi),
    [F.prorationPctWhole13c1]: String(pctWhole),
    [F.prorationPctFrac13c2]: pctFrac,
    [F.totalDeductions14a]: w(totalDeductions),
    [F.msDeductions14b]: w(proratedDeductions),
    [F.totalExemptions15a]: w(totalExemptions),
    [F.msExemptions15b]: w(proratedExemptions),
    [F.msAgiTaxpayer16A]: w(msAgiTaxpayer),
    [F.msAgiSpouse16B]: w(msAgiSpouse),
    [F.deductionTaxpayer17A]: w(deductionTaxpayer),
    [F.deductionSpouse17B]: w(deductionSpouse),
    [F.exemptionsTaxpayer18A]: w(exemptionTaxpayer),
    [F.exemptionsSpouse18B]: w(exemptionSpouse),
    [F.taxableTaxpayer19A]: w(taxableTaxpayer),
    [F.taxableSpouse19B]: w(taxableSpouse),
    [F.incomeTaxDue20]: w(ptet.prePtetTaxCents),
    [F.otherCredits21]: "0",
    [F.netIncomeTax22]: w(ptet.prePtetTaxCents),
    [F.useTax23]: "0",
    [F.catastropheTax24]: "0",
    [F.totalTaxDue25]: w(ptet.prePtetTaxCents),
    [F.withholding26]: w(withholding),
    [F.estimatedPayments27]: w(s.estimatedPaymentsCents),
    [F.passThroughCredit28]: w(passThroughCredit),
    [F.priorRefund29]: "0",
    [F.totalPayments30]: w(totalPayments),
    [F.overpayment31]: w(s.refundCents),
    [F.interestPenalty32]: "0",
    [F.adjustedOverpayment33]: w(s.refundCents),
    [F.appliedToNextYear34]: "0",
    [F.refund35]: w(s.refundCents),
    [F.balanceDue36]: w(s.amountOwedCents),
    [F.interestPenaltyDue37]: "0",
    [F.totalDue38]: w(s.amountOwedCents),
    [F.totalIncomeAllSources50A]: w(allSourcesAgi),
    [F.totalIncomeMs50B]: w(msAgi),
    [F.totalAdjAllSources66A]: "0",
    [F.totalAdjMs66B]: "0",
    [F.agiAllSources67A]: w(allSourcesAgi),
    [F.agiMs67B]: w(msAgi),
    [F.splitMsAgiTaxpayer68A]: w(msAgiTaxpayer),
    [F.splitMsAgiSpouse68B]: w(msAgiSpouse),
  };
  if (isPartYear) {
    const start = isoToMmDdYyyyDigits(residency.startDate);
    const end = isoToMmDdYyyyDigits(residency.endDate);
    if (start) text[F.partYearBeginDate] = start;
    if (end) text[F.partYearEndDate] = end;
  }
  return {
    text,
    checkboxes: {
      [F.nonresidentCheckbox]: !isPartYear,
      [F.partYearCheckbox]: isPartYear,
      [F.filingStatusCheckbox]: MS_FILING_STATUS_RADIO[msStatus],
      [F.taxpayerOver65Checkbox]: seniorPrimary,
      [F.taxpayerBlindCheckbox]: blindPrimary,
      [F.spouseOver65Checkbox]: seniorSpouse,
      [F.spouseBlindCheckbox]: blindSpouse,
    },
    warnings,
  };
}
