import { isPrimaryAtLeastAge, isSpouseAtLeastAge, taxParamsFor } from "../../tax/core/index.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  mapStandard,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetExclusionCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ar1000fRadios } from "./state-radio-maps.js";

export const UT_TC40_FIELDS = {
  federalAgi: "40 Line 4",
  additions: "40 Line 5",
  totalIncome: "40 Line 6",
  stateRefund: "40 Line 7",
  subtractions: "40 Line 8",
  taxableIncome: "40 Line 9",
  tax: "40 Line 10",
  personalExemption: "40 Line 11",
  federalDeduction: "40 Line 12",
  exemptionPlusDeduction: "40 Line 13",
  stateTaxInItemized: "40 Line 14",
  creditBase: "40 Line 15",
  initialCredit: "40 Line 16",
  phaseoutThreshold: "40 Line 17",
  incomeSubjectPhaseout: "40 Line 18",
  phaseoutAmount: "40 Line 19",
  taxpayerCredit: "40 Line 20",
  taxAfterCredit: "40 Line 22",
  dependentExemptionTotal: "40 Exemption total d",
  taxFromPage1: "40 Line 23",
  apportionableNonrefCredits: "40 Line 24",
  enterTax: "40 Line 25",
  nonapportionableNonref: "40 Line 26",
  taxAfterNonref: "40 Line 27",
  totalTax: "40 Line 32",
  withholding: "40 Line 33",
  prepaid: "40 Line 34",
  totalPayments: "40 Line 38",
  taxDue: "40 Line 39",
  totalDue: "40 Line 41",
  refund: "40 Line 42",
} as const;

export const AR_AR1000F_FIELDS = {
  personalCredit7aCount: "F_NR-1-48",
  personalCredit7a: "F_NR-1-49",
  personalCredit7bCount: "F_NR-1-68",
  personalCredit7b: "F_NR-1-69",
  personalCredit7c: "F_NR-1-70",
  totalIncome23: "F_NR0-2-50",
  adjustments24: "F_NR0-2-53",
  arkansasAgi25: "F_NR0-2-56",
  deduction27: "F_NR0-2-60",
  taxableIncome28: "F_NR0-2-62",
  tax29: "F_NR0-2-64",
  combinedTax30: "F_NR0-2-66",
  totalTax33: "F_NR0-2-69",
  personalCredits34: "F_NR0-2-70",
  otherStateCredit35: "F_NR0-2-71",
  otherCredits36: "F_NR0-2-72",
  totalCredits37: "F_NR0-2-73",
  netTax38: "F_NR0-2-74",
  withholding39a: "F_NR-3-1",
  estimated40: "F_NR-3-2",
  totalPayments44: "F_NR-3-7",
  adjustedPayments46: "F_NR-3-9",
  overpayment47: "F_NR-3-10",
  refund50: "F_NR-3-13",
  amountDue51: "F_NR-3-14",
  totalDue52c: "F_NR-3-17",
} as const;

const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const taxable1099R = (f: NonNullable<TaxReturnInputDraft["form1099Rs"]>[number]): number => {
  if (f.box2aTaxableAmountCents !== undefined) return Math.min(f.box2aTaxableAmountCents, f.box1GrossDistributionCents);
  const code = (f.box7DistributionCode ?? "7").charAt(0);
  return code === "G" || code === "H" ? 0 : f.box1GrossDistributionCents;
};
const w = wholeDollarDigits;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

const UT_RATES: Record<number, number> = { 2022: 48_500, 2023: 46_500, 2024: 45_500, 2025: 45_000, 2026: 44_500 };
const UT_DEP_EXEMPTION: Record<number, number> = { 2022: 180_200, 2023: 194_100, 2024: 204_600, 2025: 211_100, 2026: 217_500 };
const UT_PHASEOUT_2025: Record<string, number> = { single: 1_821_300, mfs: 1_821_300, hoh: 2_732_000, mfj: 3_642_600 };

export function mapUtTc40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = UT_TC40_FIELDS;
  const year = input.taxYear ?? 2025;
  const grossTax = computeFlatTaxCents(s.taxableIncomeCents, UT_RATES[year] ?? 45_000, r.federal.roundingMode);
  const taxpayerCredit = lineOf(s, "4");
  const threshold = UT_PHASEOUT_2025[input.filingStatus ?? "single"] ?? 1_821_300;
  const phaseoutAmount = computeFlatTaxCents(Math.max(0, sumSafeCents([s.taxableIncomeCents, -threshold])), 13_000, r.federal.roundingMode);
  const depExemption = depCount(input) * (UT_DEP_EXEMPTION[year] ?? 211_100);
  const federalDeduction = r.federal.deductionCents;
  const math = makeLineMath(r.federal.roundingMode);
  let stateTaxInItemized = 0;
  const itemizedUsed = r.federal.deductionUsed === "itemized" && !!input.scheduleA;
  if (itemizedUsed && input.scheduleA) {
    const sch = input.scheduleA;
    const incomeTaxCents = math.line(sch.stateAndLocalTaxesCents ?? 0);
    const salesTaxCents = math.line(sch.stateAndLocalGeneralSalesTaxCents ?? 0);
    if (incomeTaxCents >= salesTaxCents && incomeTaxCents > 0) {
      const saltPaidCents = sumSafeCents([
        incomeTaxCents,
        math.line(sch.realEstateTaxesCents ?? 0),
        math.line(sch.personalPropertyTaxesCents ?? 0),
      ]);
      const saltParams = taxParamsFor(year, input.filingStatus ?? "single").federal.salt[input.filingStatus ?? "single"];
      const saltCapCents = r.federal.scheduleA?.saltLimitCents ?? saltParams.capCents;
      stateTaxInItemized =
        saltPaidCents > saltCapCents && saltPaidCents > 0
          ? math.applyRationalRate(saltCapCents, BigInt(incomeTaxCents), BigInt(saltPaidCents))
          : incomeTaxCents;
    }
  }
  const creditBase = Math.max(0, sumSafeCents([depExemption, federalDeduction, -stateTaxInItemized]));
  const initialCredit = computeFlatTaxCents(creditBase, 60_000, r.federal.roundingMode);
  const taxAfterCredit = Math.max(0, sumSafeCents([grossTax, -taxpayerCredit]));
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: [F.enterTax, F.taxAfterNonref, F.totalTax],
      withholding: F.withholding,
      estimated: F.prepaid,
      totalPayments: F.totalPayments,
      refund: F.refund,
      owed: [F.taxDue, F.totalDue],
    },
    [
      [F.additions, w(ptetAddbackCentsOf(s))],
      [F.totalIncome, w(sumSafeCents([r.federal.agiCents, ptetAddbackCentsOf(s)]))],
      [F.stateRefund, "0"],
      [F.subtractions, w(lineOf(s, "2"))],
      [F.tax, w(grossTax)],
      [F.personalExemption, w(depExemption)],
      [F.federalDeduction, w(federalDeduction)],
      [F.exemptionPlusDeduction, w(sumSafeCents([depExemption, federalDeduction]))],
      [F.stateTaxInItemized, w(stateTaxInItemized)],
      [F.creditBase, w(creditBase)],
      [F.initialCredit, w(initialCredit)],
      [F.phaseoutThreshold, w(threshold)],
      [F.incomeSubjectPhaseout, w(Math.max(0, sumSafeCents([s.taxableIncomeCents, -threshold])))],
      [F.phaseoutAmount, w(phaseoutAmount)],
      [F.taxpayerCredit, w(taxpayerCredit)],
      [F.taxAfterCredit, w(taxAfterCredit)],
      [F.taxFromPage1, w(taxAfterCredit)],
      [F.apportionableNonrefCredits, w(sumSafeCents([lineOf(s, "4a"), lineOf(s, "4b")]))],
      [F.nonapportionableNonref, w(ptetCreditAppliedCentsOf(s))],
      [F.dependentExemptionTotal, String(depCount(input))],
    ],
  );
  if (itemizedUsed && stateTaxInItemized > 0) {
    mapped.warnings.push(
      `UT_ITEMIZED_CREDIT_BASE_BUNDLED: Utah taxpayer-credit base on Line 15 of this PDF export excludes the Schedule A state income tax subtraction of $${w(stateTaxInItemized)} on Line 14 because itemized deductions were used on the federal return; verify Lines 12-14 before filing.`,
    );
  }
  return mapped;
}

export function mapArAr1000fFields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = AR_AR1000F_FIELDS;
  const deduction = lineOf(s, "3");
  const halfSeAddback = Math.max(0, r.federal.deductibleHalfSeTaxCents ?? 0);
  const derivedNetAgi = Math.max(
    0,
    sumSafeCents([
      r.federal.agiCents,
      halfSeAddback,
      -lineOf(s, "2"),
      -lineOf(s, "2b"),
      -lineOf(s, "2c"),
      -ptetExclusionCentsOf(s),
      -(r.federal.socialSecurityTaxableCents ?? 0),
    ]),
  );
  const netAgi = s.taxableIncomeCents === 0 ? derivedNetAgi : sumSafeCents([s.taxableIncomeCents, deduction]);
  const totalIncome23 = Math.max(r.federal.agiCents, netAgi);
  const adjustments24 = sumSafeCents([totalIncome23, -netAgi]);
  const bracketTax = lineOf(s, "6");
  const credits = lineOf(s, "7");
  const seniorBoxes = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (isJoint(input) && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const retirementTaxableFor = (owner: "primary" | "spouse"): number =>
    sumSafeCents(
      (input.form1099Rs ?? [])
        .filter((f) => (owner === "primary" ? f.owner !== "spouse" : f.owner === "spouse"))
        .map((f) => taxable1099R(f)),
    );
  const agedSpecialCount =
    (isPrimaryAtLeastAge(input, 65) && retirementTaxableFor("primary") === 0 ? 1 : 0) +
    (isJoint(input) && isSpouseAtLeastAge(input, 65) && retirementTaxableFor("spouse") === 0 ? 1 : 0);
  const baseBoxes = input.filingStatus === "mfj" || input.filingStatus === "hoh" ? 2 : 1;
  const boxes7a = baseBoxes + seniorBoxes + agedSpecialCount;
  const boxes7b = depCount(input);
  const personalCount = boxes7a + boxes7b;
  const personalCredit = Math.min(credits, personalCount * 2_900);
  const amount7a = Math.min(personalCredit, boxes7a * 2_900);
  const amount7b = sumSafeCents([personalCredit, -amount7a]);
  const otherCredit = Math.max(0, sumSafeCents([credits, -personalCredit]));
  const ostc = otherStateCreditCentsOf(s);
  const totalCredits37 = sumSafeCents([credits, ostc]);
  const mapped = mapStandard(
    s,
    r,
    {
      taxable: F.taxableIncome28,
      tax: F.netTax38,
      withholding: F.withholding39a,
      estimated: F.estimated40,
      totalPayments: [F.totalPayments44, F.adjustedPayments46],
      refund: [F.overpayment47, F.refund50],
      owed: [F.amountDue51, F.totalDue52c],
    },
    [
      [F.personalCredit7aCount, String(boxes7a)],
      [F.personalCredit7a, w(amount7a)],
      [F.personalCredit7bCount, String(boxes7b)],
      [F.personalCredit7b, w(amount7b)],
      [F.personalCredit7c, w(personalCredit)],
      [F.totalIncome23, w(totalIncome23)],
      [F.adjustments24, w(adjustments24)],
      [F.arkansasAgi25, w(netAgi)],
      [F.deduction27, w(deduction)],
      [F.tax29, w(bracketTax)],
      [F.combinedTax30, w(bracketTax)],
      [F.totalTax33, w(bracketTax)],
      [F.personalCredits34, w(personalCredit)],
      [F.otherStateCredit35, w(ostc)],
      [F.otherCredits36, w(otherCredit)],
      [F.totalCredits37, w(totalCredits37)],
    ],
  );
  if (otherCredit > 0) {
    mapped.warnings.push(
      `AR_CREDITS_BUNDLED: Arkansas credits beyond the $29 personal tax credit totaling $${w(otherCredit)} are entered on Line 36 of this PDF export; verify Lines 34-36 before filing.`,
    );
  }
  if (lineOf(s, "2") > 0 || lineOf(s, "2b") > 0 || lineOf(s, "2c") > 0) {
    mapped.warnings.push(
      `AR_ADJUSTMENTS_BUNDLED: Arkansas subtractions and exemptions are bundled into Line 24 adjustments on this PDF export; verify Form AR1000ADJ before filing.`,
    );
  }
  const usingItemized = (s.lines.find((row) => row.line === "3")?.label ?? "").toLowerCase().includes("itemized");
  mapped.radios = ar1000fRadios(input, usingItemized);
  return mapped;
}
