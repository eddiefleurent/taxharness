import { taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mapStandard, otherStateCreditCentsOf, ptetExclusionCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { ar1000fRadios } from "./state-radio-maps.js";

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
const w = wholeDollarDigits;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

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
        .map((f) => taxableAmountFor1099R(f)),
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
      `AR_CREDITS_BUNDLED: Arkansas credits beyond the $${w(personalCredit)} personal tax credit${personalCount === 1 ? "" : "s"} totaling $${w(otherCredit)} are entered on Line 36 of this PDF export; verify Lines 34-36 before filing.`,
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
