import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { individualBreakAmounts } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { mnM1NrCheckboxes, utTc40BCheckboxes, wi1NprCheckboxes } from "./state-checkbox-maps.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetCreditExportAmounts } from "./state-ptet-export.js";
import { wiExemptionCounts } from "./wi-mn-field-maps.js";

export const WI_1NPR_FIELDS = {
  wagesA: "1a",
  wagesB: "1b",
  otherIncomeA: "15a",
  otherIncomeB: "15b",
  totalIncomeA: "16a",
  totalIncomeB: "16b",
  adjustmentsA: "29a",
  adjustmentsB: "29b",
  wiIncome: "30",
  fedIncome: "31",
  ratioWhole: "line32a",
  ratioDigit1: "line32b",
  ratioDigit2: "line32c",
  ratioDigit3: "line32d",
  ratioDigit4: "line32e",
  largerIncome: "33",
  standardDeduction: "34c",
  afterStandard: "35",
  exemptionCount: "36a",
  exemptionAmount: "36aa",
  seniorCount: "36b",
  seniorAmount: "36bb",
  exemptionsTotal: "36c",
  taxableIncome: "37",
  tax: "38",
  proratedTax: "39",
  itemizedCredit: "40",
  cdccCredit: "41",
  blindCredit: "42",
  schoolCredit: "43c",
  totalCredits: "44",
  afterCredits: "45",
  taxLine46: "46",
  eitcLine47: "47",
  marriedCoupleCredit: "48",
  scheduleCrNonrefundable: "49",
  otherStateCredit: "50",
  addLines51: "51",
  netTax: "52",
  useTax: "53",
  donations: "54",
  penalties: "55",
  otherPenalties: "56",
  totalTax: "57",
  withholding: "58",
  estimatedPayments: "59",
  eitcLine60: "60",
  farmlandA: "61a",
  farmlandB: "61b",
  repaymentCredit: "62",
  homesteadCredit: "63",
  veteransCredit: "64",
  refundableScheduleCr: "65",
  previousPayments: "66",
  totalPayments: "67",
  previousRefunds: "68",
  netPayments: "69",
  overpaid: "70",
  refund: "71",
  appliedNextYear: "72",
  underpaid: "73",
  underpaymentInterest: "74",
  amountOwed: "75",
  interest: "76",
  seniorYouCheckbox: "36byou",
  seniorSpouseCheckbox: "36bspouse",
} as const;

export const MN_M1NR_FIELDS = {
  otherIncomeA: "M1NRline8a",
  otherIncomeB: "M1NRline8b",
  bondInterestA: "M1NRline9a",
  bondInterestB: "M1NRline9b",
  totalIncomeA: "M1NRline15a",
  totalIncomeB: "M1NRline15b",
  otherSubtractionsA: "M1NRline22a",
  otherSubtractionsB: "M1NRline22b",
  totalAdjustmentsA: "M1NRline27a",
  totalAdjustmentsB: "M1NRline27b",
  mnAgi: "M1NRline28",
  worldwideAgi: "M1NRline29",
  ratio: "M1NRline30",
  formM1Line12: "M1NRline31",
  apportionedTax: "M1NRline32",
} as const;

export const UT_TC40B_FIELDS = {
  otherIncomeA: "40B PT3 COL A Line 14",
  otherIncomeB: "40B PT3 COL B Line 14",
  totalIncomeA: "40B PT3 COL A Line 18",
  totalIncomeB: "40B PT3 COL B Line 18",
  subtractionsA: "40B PT3 COL A Line 33",
  subtractionsB: "40B PT3 COL B Line 33",
  totalAdjustmentsA: "40B SUM COL A Line 37",
  totalAdjustmentsB: "40B SUM COL B Line 37",
  agiA: "40B SUM COL A Line 38",
  agiB: "40B SUM COL B Line 38",
  ratio: "40B Ratio Line 39",
  line40: "40B Line 40",
  line41: "40B Line 41",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

function ratio4FromWhole(numeratorWhole: number, denominatorWhole: number): string {
  if (denominatorWhole <= 0) return numeratorWhole > 0 ? "1.0000" : "0.0000";
  const scaled = Number((BigInt(Math.max(0, numeratorWhole)) * 20_000n + BigInt(denominatorWhole)) / (2n * BigInt(denominatorWhole)));
  const clamped = Math.min(10_000, scaled);
  return `${Math.floor(clamped / 10_000)}.${String(clamped % 10_000).padStart(4, "0")}`;
}

export function mapWi1NprFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = WI_1NPR_FIELDS;
  const fedAgi = r.federal.agiCents;
  const wiIncome = lineOf(s, "Ratio");
  const larger = lineOf(s, "33");
  const standard = lineOf(s, "Std");
  const credits = lineOf(s, "Credits");
  const apportioned = lineOf(s, "Apportioned");
  const marriedCoupleCredit = Math.min(credits, lineOf(s, "48"));
  const schoolCredit = Math.min(sumSafeCents([credits, -marriedCoupleCredit]), lineOf(s, "43c"));
  const itemizedCredit = sumSafeCents([credits, -marriedCoupleCredit, -schoolCredit]);
  const creditsBeforeLine45 = sumSafeCents([itemizedCredit, schoolCredit]);
  const { exemptionCount, primarySenior, spouseSenior } = wiExemptionCounts(input);
  const seniorCount = Number(primarySenior) + Number(spouseSenior);
  const exemptionAmount = exemptionCount * 70_000;
  const seniorAmount = seniorCount * 25_000;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]);
  const [ratioWhole, ratioFrac = ""] = ratio4FromWhole(Number(w(wiIncome)), Number(w(fedAgi))).split(".");
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.wagesA, 0);
  put(F.otherIncomeA, fedAgi);
  put(F.totalIncomeA, fedAgi);
  put(F.wagesB, 0);
  put(F.otherIncomeB, wiIncome);
  put(F.totalIncomeB, wiIncome);
  put(F.adjustmentsA, 0);
  put(F.adjustmentsB, 0);
  put(F.wiIncome, wiIncome);
  put(F.fedIncome, fedAgi);
  text[F.ratioWhole] = ratioWhole ?? "0";
  text[F.ratioDigit1] = ratioFrac[0] ?? "0";
  text[F.ratioDigit2] = ratioFrac[1] ?? "0";
  text[F.ratioDigit3] = ratioFrac[2] ?? "0";
  text[F.ratioDigit4] = ratioFrac[3] ?? "0";
  put(F.largerIncome, larger);
  put(F.standardDeduction, standard);
  put(F.afterStandard, Math.max(0, sumSafeCents([larger, -standard])));
  text[F.exemptionCount] = String(exemptionCount);
  put(F.exemptionAmount, exemptionAmount);
  text[F.seniorCount] = String(seniorCount);
  put(F.seniorAmount, seniorAmount);
  put(F.exemptionsTotal, sumSafeCents([exemptionAmount, seniorAmount]));
  put(F.taxableIncome, lineOf(s, "Base") || s.taxableIncomeCents);
  put(F.tax, lineOf(s, "Gross"));
  put(F.proratedTax, apportioned);
  put(F.itemizedCredit, itemizedCredit);
  put(F.cdccCredit, 0);
  put(F.blindCredit, 0);
  put(F.schoolCredit, schoolCredit);
  const ostcCents = otherStateCreditCentsOf(s);
  const taxAfterCreditsBeforeOstc = sumSafeCents([s.totalTaxCents, ostcCents]);
  const taxAfterLine44 = sumSafeCents([taxAfterCreditsBeforeOstc, marriedCoupleCredit]);
  put(F.totalCredits, creditsBeforeLine45);
  put(F.afterCredits, taxAfterLine44);
  put(F.taxLine46, taxAfterLine44);
  put(F.eitcLine47, 0);
  put(F.marriedCoupleCredit, marriedCoupleCredit);
  put(F.scheduleCrNonrefundable, 0);
  put(F.otherStateCredit, ostcCents);
  put(F.addLines51, sumSafeCents([marriedCoupleCredit, ostcCents]));
  put(F.netTax, s.totalTaxCents);
  put(F.useTax, 0);
  put(F.donations, 0);
  put(F.penalties, 0);
  put(F.otherPenalties, 0);
  put(F.totalTax, s.totalTaxCents);
  put(F.withholding, withholding);
  put(F.estimatedPayments, s.estimatedPaymentsCents);
  put(F.eitcLine60, 0);
  put(F.farmlandA, 0);
  put(F.farmlandB, 0);
  put(F.repaymentCredit, 0);
  put(F.homesteadCredit, 0);
  put(F.veteransCredit, 0);
  put(F.refundableScheduleCr, 0);
  put(F.previousPayments, 0);
  put(F.totalPayments, totalPayments);
  put(F.previousRefunds, 0);
  put(F.netPayments, totalPayments);
  put(F.overpaid, Math.max(0, sumSafeCents([totalPayments, -s.totalTaxCents])));
  put(F.refund, s.refundCents);
  put(F.appliedNextYear, 0);
  put(F.underpaid, Math.max(0, sumSafeCents([s.totalTaxCents, -totalPayments])));
  put(F.underpaymentInterest, 0);
  put(F.amountOwed, s.amountOwedCents);
  put(F.interest, 0);
  const warnings = [
    "WI_1NPR_COLUMNS_AGGREGATED: Wisconsin income detail on Lines 1 through 28 of this PDF export is aggregated on Line 15 (other income) in each column so Lines 16, 30, and 31 equal the engine amounts; verify the income sourcing detail before filing.",
  ];
  return {
    text,
    checkboxes: { ...wi1NprCheckboxes(input, residency), [F.seniorYouCheckbox]: primarySenior, [F.seniorSpouseCheckbox]: spouseSenior },
    warnings,
  };
}

export function mnM1NrLine28Cents(s: StateReturnResult, worldwideCents: number, ratio: number): number {
  return stateLineCents(s, "M1NR 28") ?? Math.min(worldwideCents, apportionedCentsByRatio(worldwideCents, ratio) || 0);
}

export function mapMnM1NrFields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = MN_M1NR_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const worldwideLine = stateLineCents(s, "M1NR 26") ?? Math.max(0, r.federal.agiCents);
  const sourceLine = lineOf(s, "M1NR 27");
  const fedAgi = r.federal.agiCents;
  const mnAgi = mnM1NrLine28Cents(s, worldwideLine, ratio);
  const bonds = lineOf(s, "M1M-1");
  const residentBonds = residency?.residency === "part_year" ? Math.min(mnAgi, apportionedCentsByRatio(bonds, ratio)) : 0;
  const nonresidentLoanInterest =
    residency?.residency === "nonresident" ? individualBreakAmounts(r.federal.individualBreaks).studentLoanInterestDeductionCents : 0;
  const totalA = sumSafeCents([fedAgi, bonds, ptetAddbackCentsOf(s), nonresidentLoanInterest]);
  const adjA = Math.max(0, sumSafeCents([totalA, -worldwideLine]));
  const adjB = Math.max(0, sumSafeCents([sourceLine, -mnAgi]));
  const totalB = sumSafeCents([mnAgi, adjB]);
  const apportionedRegularTax = lineOf(s, "M1NR 32");
  const apportionedAmt = lineOf(s, "M1MT");
  const apportionedTax = sumSafeCents([apportionedRegularTax, apportionedAmt]);
  const formM1Line12 = sumSafeCents([lineOf(s, "M1 10"), lineOf(s, "M1 11")]);
  const five =
    worldwideLine > 0 ? Number((BigInt(Math.max(0, mnAgi)) * 200_000n + BigInt(worldwideLine)) / (2n * BigInt(worldwideLine))) : 0;
  const ratioText = five >= 100_000 ? "1" : five <= 0 ? "0" : `0.${String(five).padStart(5, "0")}`;
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.otherIncomeA, sumSafeCents([totalA, -bonds]));
  put(F.otherIncomeB, sumSafeCents([totalB, -residentBonds]));
  put(F.bondInterestA, bonds);
  put(F.bondInterestB, residentBonds);
  put(F.totalIncomeA, totalA);
  put(F.totalIncomeB, totalB);
  put(F.otherSubtractionsA, adjA);
  put(F.otherSubtractionsB, adjB);
  put(F.totalAdjustmentsA, adjA);
  put(F.totalAdjustmentsB, adjB);
  put(F.mnAgi, mnAgi);
  put(F.worldwideAgi, worldwideLine);
  text[F.ratio] = ratioText;
  put(F.formM1Line12, formM1Line12);
  put(F.apportionedTax, apportionedTax);
  return {
    text,
    checkboxes: mnM1NrCheckboxes(residency),
    warnings: [
      ...(residentBonds > 0
        ? ["MN_M1NR_BOND_REVIEW: Line 9B estimates interest using the income ratio. Verify the amount received while resident."]
        : []),
      "MN_M1NR_COLUMNS_AGGREGATED: Except for bond interest on Line 9, Minnesota income and adjustment detail on Lines 1 through 27 of this PDF export is aggregated on Line 8 (other income) and Line 22 (other subtractions) in each column so Lines 28 and 29 equal the engine amounts; verify the Column A/Column B sourcing detail before filing.",
    ],
  };
}

export function mapUtTc40BFields(
  _input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = UT_TC40B_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const baseTaxable = lineOf(s, "Base");
  const fullTax = lineOf(s, "Full");
  const colAgi = s.taxableIncomeCents;
  let colAIncome = apportionedCentsByRatio(fedAgi, ratio);
  if (colAIncome < colAgi) colAIncome = colAgi;
  const adjA = Math.max(0, sumSafeCents([colAIncome, -colAgi]));
  const adjB = Math.max(0, sumSafeCents([fedAgi, -baseTaxable]));
  const ratioText = ratio4FromWhole(Number(w(colAgi)), Number(w(baseTaxable)));
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.otherIncomeA, colAIncome);
  put(F.otherIncomeB, fedAgi);
  put(F.totalIncomeA, colAIncome);
  put(F.totalIncomeB, fedAgi);
  put(F.subtractionsA, adjA);
  put(F.subtractionsB, adjB);
  put(F.totalAdjustmentsA, adjA);
  put(F.totalAdjustmentsB, adjB);
  put(F.agiA, colAgi);
  put(F.agiB, baseTaxable);
  text[F.ratio] = ratioText;
  const ostcCents = otherStateCreditCentsOf(s);
  const ptet = ptetCreditExportAmounts(s, ostcCents);
  const apportionedBeforeOstc = sumSafeCents([ptet.prePtetTaxCents, ostcCents]);
  put(F.line40, fullTax);
  put(F.line41, apportionedBeforeOstc);
  const warnings: string[] = [
    "UT_TC40B_COLUMNS_AGGREGATED: Utah income detail on Lines 1 through 17 of this PDF export is aggregated on Line 14 (other income) in each column and subtractions are bundled on Line 33 so Line 38 column B equals TC-40 Line 9 as if a full-year resident; verify the Column A/Column B sourcing detail before filing.",
  ];
  if (ostcCents > 0) {
    warnings.push(
      `UT_TC40B_OTHER_STATE_CREDIT: Utah tax on Line 41 of this PDF export ($${w(apportionedBeforeOstc)}) is the apportioned tax before the other-state credit of $${w(ostcCents)}, which is entered on TC-40 Line 26 so Line 41 reconciles to Line 40 multiplied by Line 39 and TC-40 Line 27 equals the engine tax; verify other-state credit forms before filing.`,
    );
  }
  const printed = mulRateHalfUp(fullTax, BigInt(Math.round(Number(ratioText) * 10_000)), 10_000n);
  if (printed !== apportionedBeforeOstc && fullTax > 0) {
    warnings.push(
      `UT_TC40B_RATIO_RECONCILED: Utah tax on Line 41 of this PDF export ($${w(apportionedBeforeOstc)}) is the engine apportioned tax, which differs from Line 40 multiplied by the printed Line 39 ratio because the engine applies the exact income ratio; verify TC-40B Lines 39-41 before filing.`,
    );
  }
  return { text, checkboxes: utTc40BCheckboxes(residency), warnings };
}
