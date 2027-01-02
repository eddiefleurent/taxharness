import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { orRegularExemptions, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { orFieldsForYear, orFilingStatusForYear } from "./or-field-layout.js";
import {
  mapStandard,
  otherStateCreditCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const OR_40_FIELDS = {
  federalAgi: "or-40-p3-1",
  additions: "or-40-p3-2",
  incomeAfterAdditions: "or-40-p3-3",
  federalTaxSubtraction: "or-40-p3-4",
  socialSecurity: "or-40-p3-5",
  orRefundSubtraction: "or-40-p3-6",
  otherSubtractionsAsc: "or-40-p3-7",
  totalSubtractions: "or-40-p3-8",
  incomeAfterSubtractions: "or-40-p3-9",
  itemizedDeduction: "or-40-p3-10",
  standardDeduction: "or-40-p3-11",
  largerDeduction: "or-40-p3-16",
  taxableIncome: "or-40-p3-17",
  exemptionSelfCount: "or-40-p2-1",
  exemptionSpouseCount: "or-40-p2-5",
  exemptionDependentsCount: "or-40-p2-32",
  exemptionDisabilityCount: "or-40-p2-33",
  exemptionTotalCount: "or-40-p2-34",
  tax20: "or-40-p4-1",
  totalAdditions23: "or-40-p4-6",
  taxBeforeCredits24: "or-40-p4-7",
  exemptionCredit25: "or-40-p4-8",
  standardCreditsAsc27: "or-40-p4-10",
  totalStandardCredits28: "or-40-p4-11",
  taxMinusStandard29: "or-40-p4-12",
  taxAfterCredits31: "or-40-p4-14",
  kicker32: "or-40-p5-1",
  withholding33: "or-40-p5-2",
  estimated35: "or-40-p5-4",
  eitc37: "or-40-p5-6",
  kidsCredit38: "or-40-p5-7",
  otherRefundable39: "or-40-p5-8",
  totalPayments40: "or-40-p5-9",
  overpayment41: "or-40-p5-10",
  netTax42: "or-40-p5-11",
  penaltyInterest45: "or-40-p6-1a",
  amountOwed46: "or-40-p6-1b",
  refund47: "or-40-p6-2",
  netRefund53: "or-40-p6-10",
  age65PrimaryCheckbox: "or-40-p3-12",
  blindPrimaryCheckbox: "or-40-p3-13",
  age65SpouseCheckbox: "or-40-p3-14",
  blindSpouseCheckbox: "or-40-p3-15",
  regularSelfCheckbox: "or-40-p2-2",
  claimableSelfCheckbox: "or-40-p2-4",
  regularSpouseCheckbox: "or-40-p2-6",
  claimableSpouseCheckbox: "or-40-p2-8",
} as const;

const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;
export function mapOr40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const { fields: F, kicker: kickerField } = orFieldsForYear(OR_40_FIELDS, "kicker32", input.taxYear);
  const { joint, self, spouse, deps, total } = orRegularExemptions(input);
  const fedTaxSubtraction = lineOf(s, "10");
  const ssTaxable = r.federal.socialSecurityTaxableCents ?? 0;
  const itemizedPresent = s.lines.some((row) => row.line === "16");
  const deductionUsed = itemizedPresent ? lineOf(s, "16") : lineOf(s, "17");
  const additions = sumSafeCents([stateAdditionsCentsOf(s), lineOf(s, "8")]);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const incomeAfterAdditions = sumSafeCents([r.federal.agiCents, additions]);
  const treasuryInput = treasuryObligationCentsOf(input);
  const refund = lineOf(s, "REFUND-SUB");
  const incomeAfterSubtractions =
    s.taxableIncomeCents === 0
      ? Math.max(0, sumSafeCents([incomeAfterAdditions, -ssTaxable, -fedTaxSubtraction, -refund, -treasuryInput]))
      : sumSafeCents([s.taxableIncomeCents, deductionUsed]);
  const treasurySubtraction = Math.max(
    0,
    sumSafeCents([incomeAfterAdditions, -ssTaxable, -fedTaxSubtraction, -refund, -incomeAfterSubtractions]),
  );
  const grossTax = lineOf(s, "20");
  const exemptionCredit = lineOf(s, "25");
  const ostcCents = otherStateCreditCentsOf(s);
  const totalStandard28 = sumSafeCents([exemptionCredit, ostcCents]);
  const line29 = Math.max(0, sumSafeCents([grossTax, -totalStandard28]));
  const line31 = line29;
  const kicker = lineOf(s, "32");
  const eitc = lineOf(s, "34");
  const kidsCredit = lineOf(s, "35");
  const wfhdc = lineOf(s, "36");
  const nonPtetRefundable = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const otherRefundable = Math.max(0, sumSafeCents([nonPtetRefundable, -eitc, -kidsCredit, -wfhdc, -kicker]));
  const line39Refundable = sumSafeCents([wfhdc, otherRefundable, ptetTotal]);
  const totalPayments40 = sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, kicker, eitc, kidsCredit, line39Refundable]);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: [F.taxMinusStandard29, F.taxAfterCredits31],
      withholding: F.withholding33,
      estimated: F.estimated35,
      totalPayments: F.totalPayments40,
      refund: [F.overpayment41, F.refund47, F.netRefund53],
      owed: [F.netTax42, F.amountOwed46],
    },
    [
      [F.additions, w(additions)],
      [F.incomeAfterAdditions, w(incomeAfterAdditions)],
      [F.federalTaxSubtraction, w(fedTaxSubtraction)],
      [F.socialSecurity, w(ssTaxable)],
      [F.orRefundSubtraction, w(refund)],
      [F.otherSubtractionsAsc, w(treasurySubtraction)],
      [F.totalSubtractions, w(sumSafeCents([fedTaxSubtraction, ssTaxable, refund, treasurySubtraction]))],
      [F.incomeAfterSubtractions, w(incomeAfterSubtractions)],
      [F.itemizedDeduction, w(itemizedPresent ? deductionUsed : 0)],
      [F.standardDeduction, w(itemizedPresent ? 0 : deductionUsed)],
      [F.largerDeduction, w(deductionUsed)],
      [F.tax20, w(grossTax)],
      [F.totalAdditions23, "0"],
      [F.taxBeforeCredits24, w(grossTax)],
      [F.exemptionCredit25, w(exemptionCredit)],
      ...(ostcCents > 0 ? ([[F.standardCreditsAsc27, w(ostcCents)]] as const) : []),
      [F.totalStandardCredits28, w(totalStandard28)],
      [F.taxMinusStandard29, w(line29)],
      [F.taxAfterCredits31, w(line31)],
      ...(kickerField ? ([[kickerField, w(kicker)]] as const) : []),
      [F.eitc37, w(eitc)],
      [F.kidsCredit38, w(kidsCredit)],
      [F.otherRefundable39, w(line39Refundable)],
      [F.totalPayments40, w(totalPayments40)],
      [F.penaltyInterest45, "0"],
      [F.exemptionSelfCount, self ? "1" : "0"],
      [F.exemptionSpouseCount, spouse ? "1" : "0"],
      [F.exemptionDependentsCount, String(deps)],
      [F.exemptionDisabilityCount, "0"],
      [F.exemptionTotalCount, String(total)],
    ],
  );
  const filingStatus = orFilingStatusForYear("or_40", input);
  mapped.checkboxes = {
    ...filingStatus.checkboxes,
    [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
    [F.blindPrimaryCheckbox]: input.primaryBlind === true,
    [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
    [F.blindSpouseCheckbox]: joint && input.spouseBlind === true,
    [F.regularSelfCheckbox]: self,
    [F.regularSpouseCheckbox]: spouse,
    [F.claimableSelfCheckbox]: !self,
    [F.claimableSpouseCheckbox]: joint && !spouse,
  };
  if (filingStatus.radios) mapped.radios = filingStatus.radios;
  if (treasurySubtraction > 0) {
    mapped.warnings.push(
      `OR_ASC_SUBTRACTIONS_BUNDLED: Oregon subtractions from Schedule OR-ASC of $${w(treasurySubtraction)} are entered on Line 13 of this PDF export; verify Schedule OR-ASC before filing.`,
    );
  }
  return mapped;
}
