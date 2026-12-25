import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { bracketTable, computeBracketTaxCents, computeFlatTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  mapStandard,
  muniAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditTotalCentsOf,
  ptetExclusionCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ky740Checkboxes } from "./state-radio-maps.js";

export const LA_IT540_FIELDS = {
  federalAgi: "FEDAGI",
  standardDeduction: "LASTDED",
  excessItemized: "EXCESS",
  taxableIncome: "LATXBL",
  tax: "LATAX",
  nonrefP1: "ONRP1CRS",
  liabilityAfterP1: "TLNRP1CRS",
  refundableChildCare: "RFCCC",
  refundableSchool: "RFSRCR",
  eitc: "LAEIC",
  otherRefundableP2: "INSCRDREDUCED",
  totalRefundableP2: "ORP2CRS",
  liabilityAfterRefundableP2: "TLRFP2CRS",
  overpaymentAfterRefundable: "OPARP2C",
  nonrefP3: "NRP3CRS",
  adjustedTax: "ADLATX",
  useTax: "USETAX",
  evFee: "E&HVRUFEE",
  totalTax: "INUSTX",
  overpaymentRefundableP2: "OPORP2C",
  refundableP4: "RFP4CRS",
  withholding: "TAXWTH",
  creditCarriedForward: "AMTFWD",
  estimatedPayments: "ESTPAY",
  extensionPayments: "EXTPAY",
  totalPayments: "TTLCR&PAY",
  overpayment: "OPYMNT",
  adjustedOverpayment: "ADJOPT",
  totalDonations: "TOTALDONATIONS",
  subtotal: "SUBTOT",
  creditForward: "CRDFWD",
  refund: "REFUND",
  amountOwed39: "TAXDUE",
  balanceDue: "TTLDUE",
  filingStatusCode: "FILSTA",
  scheduleECheckbox: "SDE",
  schedEFedAgi: "SchEFedAGI",
  schedEOtherAdd1: "SDE4A",
  schedETotalIncome: "SchETtlIncome",
  age65PrimaryCheckbox: "EXM65A",
  age65SpouseCheckbox: "EXMBA",
} as const;

export const KY_740_FIELDS = {
  filingStatus: "740FilingStatus",
  line5: "740Line5B",
  line6: "740Line6B",
  line7: "740Line7B",
  line8: "740Line8B",
  line9: "740Line9B",
  line10: "740Line10B",
  line11: "740Line11B",
  line12: "740Line12B",
  line13: "740Line13B",
  line14: "740Line14B",
  line15: "740Line15B",
  line16: "740Line16B",
  line17: "740Line17B",
  line18: "740Line18B",
  line19: "740Line19",
  line21: "740Line21",
  line22: "740Line22",
  line23: "740Line23",
  line24: "740Line24",
  line26: "740Line26",
  line27: "740Line27",
  line28: "740Line28",
  line30: "740Line30",
  line31a: "740Line31a",
  line31b: "740Line31b",
  line31g: "740Line31g",
  line32: "740Line32",
  line33: "740Line33",
  line35: "740Line35",
  line36: "740Line36",
  line37: "740Line37",
  line39: "740Line39",
  line40: "740Line40",
  line41: "740Line41",
} as const;

const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const taxable1099R = (f: NonNullable<TaxReturnInputDraft["form1099Rs"]>[number]): number => {
  if (f.box2aTaxableAmountCents !== undefined) return Math.min(f.box2aTaxableAmountCents, f.box1GrossDistributionCents);
  const code = (f.box7DistributionCode ?? "7").charAt(0);
  return code === "G" || code === "H" ? 0 : f.box1GrossDistributionCents;
};
const w = wholeDollarDigits;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const LA_PRE_2025_SINGLE_BRACKETS = bracketTable([12_500, 50_000], [18_500, 35_000, 42_500]);
const LA_PRE_2025_MFJ_BRACKETS = bracketTable([25_000, 100_000], [18_500, 35_000, 42_500]);

export function mapLaIt540Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = LA_IT540_FIELDS;
  const joint = isJoint(input);
  const qss = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const laSingleStdByYear = new Map<number, number>([
    [2022, 450_000],
    [2023, 450_000],
    [2024, 450_000],
    [2025, 1_250_000],
    [2026, 1_283_800],
  ]);
  const laSingleStdCents = laSingleStdByYear.get(input.taxYear ?? 2025) ?? 1_250_000;
  const standardDeduction = laSingleStdCents * (joint || input.filingStatus === "hoh" || qss ? 2 : 1);
  const ssTaxable = r.federal.socialSecurityTaxableCents ?? 0;
  const muniAddback = muniAddbackCentsOf(s);
  const laAgi =
    s.taxableIncomeCents === 0
      ? Math.max(
          0,
          sumSafeCents([
            r.federal.agiCents,
            muniAddback,
            -treasuryObligationCentsOf(input),
            -ssTaxable,
            -ptetExclusionCentsOf(s),
            -Math.max(0, sumSafeCents([lineOf(s, "3"), -standardDeduction])),
          ]),
        )
      : sumSafeCents([s.taxableIncomeCents, standardDeduction]);
  const taxYear = input.taxYear ?? 2025;
  const totalDedAndEx = lineOf(s, "3");
  const laBrackets = input.filingStatus === "mfj" ? LA_PRE_2025_MFJ_BRACKETS : LA_PRE_2025_SINGLE_BRACKETS;
  const grossTax =
    taxYear <= 2024
      ? Math.max(
          0,
          sumSafeCents([
            computeBracketTaxCents(sumSafeCents([s.taxableIncomeCents, totalDedAndEx]), laBrackets, "perBracket"),
            -computeBracketTaxCents(totalDedAndEx, laBrackets, "perBracket"),
          ]),
        )
      : computeFlatTaxCents(s.taxableIncomeCents, 30_000, r.federal.roundingMode);
  const agiCents = r.federal.agiCents;
  const fdCdccCents = r.federal.childAndDependentCareCreditCents ?? 0;
  const refundableCdcc = agiCents <= 2_500_000 ? mulRateHalfUp(fdCdccCents, 50, 100) : 0;
  const laEitc = mulRateHalfUp(r.federal.earnedIncomeCreditCents ?? 0, 5, 100);
  const cdccNonrefPct = agiCents <= 2_500_000 ? 0 : agiCents <= 3_500_000 ? 30 : 10;
  const cdccNonref = mulRateHalfUp(fdCdccCents, cdccNonrefPct, 100);
  const nonrefCdccRaw = cdccNonrefPct === 0 ? 0 : agiCents > 6_000_000 ? Math.min(2_500, cdccNonref) : cdccNonref;
  const excessRefundable = s.refundableCreditsCents ?? 0;
  const nonrefP1 = Math.min(grossTax, nonrefCdccRaw);
  const liabilityAfterP1 = sumSafeCents([grossTax, -nonrefP1]);
  const derivedRefundableP2 = Math.max(0, sumSafeCents([liabilityAfterP1, -s.totalTaxCents, excessRefundable]));
  const otherRefundable = Math.max(0, sumSafeCents([derivedRefundableP2, -refundableCdcc, -laEitc]));
  const refundableP2 = sumSafeCents([refundableCdcc, laEitc, otherRefundable]);
  const liabilityAfterRefundableP2 = Math.max(0, sumSafeCents([liabilityAfterP1, -refundableP2]));
  const overpaymentAfterRefundable = Math.max(0, sumSafeCents([refundableP2, -liabilityAfterP1]));
  const totalPayments = sumSafeCents([
    overpaymentAfterRefundable,
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
  ]);
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -s.totalTaxCents]));
  const mapped = mapStandard(
    s,
    r,
    {
      taxable: F.taxableIncome,
      tax: [F.adjustedTax, F.totalTax],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      refund: [F.overpayment, F.adjustedOverpayment, F.subtotal, F.refund],
      owed: [F.amountOwed39, F.balanceDue],
    },
    [
      [F.federalAgi, w(r.federal.agiCents)],
      ...(laAgi !== r.federal.agiCents || muniAddback > 0
        ? ([
            [F.schedEFedAgi, w(r.federal.agiCents)],
            ...(muniAddback > 0 ? ([[F.schedEOtherAdd1, w(muniAddback)]] as const) : []),
            [F.schedETotalIncome, w(laAgi)],
          ] as const)
        : []),
      [F.standardDeduction, w(standardDeduction)],
      [F.excessItemized, "0"],
      [F.tax, w(grossTax)],
      [F.nonrefP1, w(nonrefP1)],
      [F.liabilityAfterP1, w(liabilityAfterP1)],
      [F.refundableChildCare, w(refundableCdcc)],
      [F.refundableSchool, "0"],
      [F.eitc, w(laEitc)],
      [F.otherRefundableP2, w(otherRefundable)],
      [F.totalRefundableP2, w(refundableP2)],
      [F.liabilityAfterRefundableP2, w(liabilityAfterRefundableP2)],
      [F.overpaymentAfterRefundable, w(overpaymentAfterRefundable)],
      [F.nonrefP3, "0"],
      [F.useTax, "0"],
      [F.evFee, "0"],
      [F.overpaymentRefundableP2, w(overpaymentAfterRefundable)],
      [F.refundableP4, "0"],
      [F.creditCarriedForward, "0"],
      [F.extensionPayments, "0"],
      [F.totalPayments, w(totalPayments)],
      [F.totalDonations, "0"],
      [F.creditForward, "0"],
      [F.filingStatusCode, qss ? "5" : joint ? "2" : input.filingStatus === "mfs" ? "3" : input.filingStatus === "hoh" ? "4" : "1"],
    ],
  );
  mapped.text[F.totalPayments] = w(totalPayments);
  mapped.text[F.overpayment] = w(overpayment);
  mapped.text[F.adjustedOverpayment] = w(overpayment);
  mapped.checkboxes = {
    [F.scheduleECheckbox]: laAgi !== r.federal.agiCents,
    [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
    [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
  };
  if (lineOf(s, "3") !== standardDeduction || laAgi !== r.federal.agiCents) {
    mapped.warnings.push(
      "LA_SCHEDULE_E_BUNDLED: Louisiana Schedule E modifications (including out-of-state municipal bond interest, subtractions, and retirement exemptions) apply to this return while Line 7 reports Federal AGI; verify Schedule E before filing.",
    );
  }
  return mapped;
}

const KY_RATES: Record<number, number> = { 2022: 50_000, 2023: 45_000, 2024: 40_000, 2025: 40_000, 2026: 35_000 };

export function mapKy740Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = KY_740_FIELDS;
  const joint = isJoint(input);
  const treasury = treasuryObligationCentsOf(input);
  const form1099Rs = input.form1099Rs ?? [];
  const pensionFor = (owner: "primary" | "spouse"): number =>
    Math.min(
      3_111_000,
      Math.max(
        0,
        sumSafeCents(
          form1099Rs.filter((f) => (owner === "primary" ? f.owner !== "spouse" : joint && f.owner === "spouse")).map(taxable1099R),
        ),
      ),
    );
  const additions = stateAdditionsCentsOf(s);
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const prePtetTax = sumSafeCents([s.totalTaxCents, ptetApplied]);
  const scheduleM = sumSafeCents([treasury, r.federal.socialSecurityTaxableCents ?? 0, pensionFor("primary"), pensionFor("spouse")]);
  const grossTax = computeFlatTaxCents(s.taxableIncomeCents, KY_RATES[input.taxYear ?? 2025] ?? 40_000, r.federal.roundingMode);
  const creditsTotal = Math.max(0, sumSafeCents([grossTax, -prePtetTax]));
  const seniorCount = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const personalCredit = Math.min(creditsTotal, seniorCount * 4_000);
  const cdccCredit = Math.min(Math.max(0, sumSafeCents([creditsTotal, -personalCredit])), lineOf(s, "24"));
  const fedEducation = sumSafeCents([r.federal.educationNonrefundableCreditCents ?? 0, r.federal.educationRefundableCreditCents ?? 0]);
  const educationCredit = Math.min(
    Math.max(0, sumSafeCents([creditsTotal, -personalCredit, -cdccCredit])),
    mulRateHalfUp(fedEducation, 25, 100),
  );
  const familySizeCredit = Math.max(0, sumSafeCents([creditsTotal, -personalCredit, -cdccCredit, -educationCredit]));
  const line7 = sumSafeCents([r.federal.agiCents, additions]);
  const kyAgi = Math.max(0, sumSafeCents([line7, -scheduleM]));
  const deduction10 = Math.min(kyAgi, Math.max(0, sumSafeCents([lineOf(s, "2"), -scheduleM])));
  const afterPersonal = Math.max(0, sumSafeCents([grossTax, -personalCredit]));
  const totalPayments = sumSafeCents([
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
    s.refundableCreditsCents ?? 0,
    ptetApplied,
  ]);
  const mapped = mapStandard(
    s,
    r,
    {
      taxable: F.line11,
      tax: [F.line26, F.line28, F.line30],
      withholding: F.line31a,
      estimated: F.line31b,
      totalPayments: F.line32,
      refund: [F.line37, F.line41],
      owed: [F.line33, F.line36],
    },
    [
      [F.line5, w(r.federal.agiCents)],
      [F.line6, w(additions)],
      [F.line7, w(line7)],
      [F.line8, w(scheduleM)],
      [F.line9, w(kyAgi)],
      [F.line10, w(deduction10)],
      [F.line12, w(grossTax)],
      [F.line13, "0"],
      [F.line14, w(grossTax)],
      [F.line15, "0"],
      [F.line16, w(grossTax)],
      [F.line17, w(personalCredit)],
      [F.line18, w(afterPersonal)],
      [F.line19, w(afterPersonal)],
      [F.line21, w(familySizeCredit)],
      [F.line22, w(Math.max(0, sumSafeCents([afterPersonal, -familySizeCredit])))],
      [F.line23, w(educationCredit)],
      [F.line24, w(cdccCredit)],
      [F.line26, w(prePtetTax)],
      [F.line27, "0"],
      [F.line28, w(prePtetTax)],
      [F.line30, w(prePtetTax)],
      ...(ptetTotal > 0 ? ([[F.line31g, w(ptetTotal)]] as const) : []),
      [F.line32, w(totalPayments)],
      [F.line35, "0"],
      [F.line39, "0"],
      [F.line40, "0"],
    ],
  );
  if (creditsTotal > 0) {
    mapped.warnings.push(
      `KY_CREDITS_ALLOCATED: Kentucky credits totaling $${w(creditsTotal)} are allocated across Lines 17, 21, 23, and 24 on this PDF export to match the engine total tax; verify Schedule ITC before filing.`,
    );
  }
  if (scheduleM > 0) {
    mapped.warnings.push(
      `KY_SCHEDULE_M_BUNDLED: Kentucky subtractions of $${w(scheduleM)} (U.S. obligations, Social Security, and pension exclusion) are entered as a single Schedule M total on Line 8 of this PDF export; attach Schedule M before filing.`,
    );
  }
  mapped.checkboxes = ky740Checkboxes(input);
  return mapped;
}

export { mapOr40Fields, OR_40_FIELDS } from "./or-field-map.js";
