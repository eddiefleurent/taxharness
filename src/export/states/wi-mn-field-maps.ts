import { form1099MiscSeCents, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../tax/core/index.js";
import { allocateWholeDollarsCents, mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft, TaxYear } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { bracketTable, computeBracketTaxCents, type StateReturnResult } from "../../tax/states/client.js";
import { MN_DEPENDENT_EXEMPTION_CENTS, MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS, MN_MFS_LIMIT } from "../../tax/states/mn-tables.js";
import type { FormFieldValues } from "../field-format.js";
import { wiForm1Checkboxes } from "./state-checkbox-maps.js";
import {
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetExclusionCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const WI_FORM1_FIELDS = {
  fedAgi: "line1",
  adjustments: "2",
  wiAgi: "3",
  additions: "4",
  afterAdditions: "5",
  subtractions: "6",
  wiIncome: "7",
  standardDeduction: "8",
  afterStandard: "9",
  exemptionCount: "10a",
  exemptionAmount: "line10a",
  seniorCount: "10b",
  seniorAmount: "line10b",
  exemptionsTotal: "10c",
  taxableIncome: "11",
  tax: "12",
  itemizedCredit: "13",
  cdccCredit: "14",
  blindCredit: "15b",
  schoolRentCredit: "Line16aaa",
  schoolPropCredit: "16bb",
  marriedCoupleCredit: "18",
  scheduleCrNonrefundable: "19",
  otherStateCredit: "20",
  totalCredits: "21",
  netTax: "22",
  useTax: "23",
  donations: "24",
  penalties: "25",
  otherPenalties: "26",
  totalTax: "27",
  withholding: "line28",
  estimatedPayments: "line29",
  eitc: "line30",
  farmlandA: "line31a",
  farmlandB: "line31b",
  repaymentCredit: "line32",
  homesteadCredit: "33",
  veteransCredit: "34",
  refundableScheduleCr: "35",
  previousPayments: "36",
  totalPayments: "37",
  previousRefunds: "38",
  netPayments: "39",
  overpaid: "40",
  refund: "41",
  appliedToNextYear: "42",
  underpaid: "43",
  underpaymentInterest: "44",
  amountOwed: "45",
  interest: "46",
} as const;

export const MN_M1_FIELDS = {
  fedAgi: "m1line1",
  additions: "m1line2",
  afterAdditions: "m1line3",
  deduction: "m1line4",
  exemptions: "m1line5",
  stateRefund: "m1line6",
  subtractions: "m1line7",
  totalSubtractions: "m1line8",
  taxableIncome: "m1line9",
  tax: "m1line10",
  amt: "m1line11",
  afterAmt: "m1line12",
  apportionedTax: "m1line13",
  apportionedSource: "m1line13a",
  apportionedWorldwide: "m1line13b",
  otherTaxes: "m1line14a",
  advanceChildRepayment: "m1line14b",
  taxBeforeCredits: "m1line15",
  nonrefundableCredits: "m1line16",
  taxAfterNonrefundable: "m1line17",
  wildlifeContribution: "m1line18",
  totalTax: "m1line19",
  withholding: "m1line20",
  estimatedPayments: "m1line21",
  refundableCredits: "m1line22",
  totalPayments: "m1line23",
  refund: "m1line24",
  amountOwed: "m1line26",
  penaltySchedule: "m1line27",
  penaltyInterest: "m1line28",
  refundSent: "m1line29",
  appliedToNextYear: "m1line30",
} as const;

function pairsToText(pairs: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairs) text[field] = wholeDollarDigits(cents);
  return text;
}

function earnedForOwner(input: TaxReturnInputDraft, owner: "primary" | "spouse"): number {
  const w2 = (input.w2s ?? []).filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const se = input.scheduleCOwner === owner ? (input.scheduleCNetProfitCents ?? 0) : 0;
  const nec = (input.form1099Necs ?? []).filter((f) => (f.owner ?? "primary") === owner).map((f) => f.box1NonemployeeCompensationCents);
  const misc = (input.form1099Miscs ?? [])
    .filter((f) => miscOwner(f, { scheduleCOwner: input.scheduleCOwner ?? "primary" }) === owner)
    .map(form1099MiscSeCents);
  return Math.max(0, sumSafeCents([...w2, se, ...nec, ...misc]));
}

function toTaxYear(y: number | undefined): TaxYear {
  return y === 2022 || y === 2023 || y === 2024 || y === 2026 ? y : 2025;
}

function wiCdccCents(input: TaxReturnInputDraft, r: TaxCalculationResult): number {
  const fedCdcc = r.federal.childAndDependentCareCreditCents ?? 0;
  if (fedCdcc <= 0) return 0;
  const taxYear = toTaxYear(input.taxYear);
  if (taxYear < 2024) return mulRateHalfUp(fedCdcc, 50, 100);
  const persons =
    input.dependentCareQualifyingPersons ??
    input.federalDependentCredits?.dependents?.filter((dep) => dep.qualifyingChildUnder17 === true).length ??
    0;
  const expenses = input.dependentCareExpensesCents ?? 0;
  if (persons <= 0 || expenses <= 0) return fedCdcc;
  const fedCap = persons >= 2 ? 600_000 : 300_000;
  if (expenses <= fedCap) return fedCdcc;
  const wiCap = persons >= 2 ? 2_000_000 : 1_000_000;
  const netCap = Math.max(0, sumSafeCents([wiCap, -(input.employerDependentCareBenefitsCents ?? 0)]));
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const earnedCap = joint ? Math.min(earnedForOwner(input, "primary"), earnedForOwner(input, "spouse")) : earnedForOwner(input, "primary");
  const allowable = Math.min(expenses, netCap, earnedCap);
  const agiExcess = Math.max(0, sumSafeCents([r.federal.agiCents, -1_500_000]));
  const reductionPct = Math.min(15, Math.floor((agiExcess + 199_999) / 200_000));
  return mulRateHalfUp(allowable, BigInt(35 - reductionPct), 100n);
}

function wiMarriedCoupleCents(input: TaxReturnInputDraft): number {
  if (!(input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true)) return 0;
  const lower = Math.min(earnedForOwner(input, "primary"), earnedForOwner(input, "spouse"));
  return lower > 0 ? mulRateHalfUp(Math.min(lower, 1_600_000), 3, 100) : 0;
}

export function wiForm1RawPaymentCents(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
): [number, number, number] {
  const restricted = (s.lines.find((row) => row.line === "4d")?.label ?? "").includes("credits restricted");
  const children =
    input.earnedIncomeCredit?.qualifyingChildrenCount ??
    input.federalDependentCredits?.dependents?.filter((dep) => dep.qualifyingChildUnder17 === true).length ??
    0;
  const eitcPct = restricted ? 0 : children >= 3 ? 34 : children === 2 ? 11 : children === 1 ? 4 : 0;
  const eitcFull = mulRateHalfUp(r.federal.earnedIncomeCreditCents ?? 0, eitcPct, 100);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  return [withholding, s.estimatedPaymentsCents, eitcFull];
}

export function wiForm1AllocatedPaymentCents(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
): [number, number, number] {
  const raw = wiForm1RawPaymentCents(input, s, r);
  const allocated = allocateWholeDollarsCents(raw, sumSafeCents(raw));
  return [allocated[0] ?? 0, allocated[1] ?? 0, allocated[2] ?? 0];
}

export function mnDependentExemptionCents(input: TaxReturnInputDraft, agiCents: number): number {
  const deps = input.federalDependentCredits?.dependents?.length ?? 0;
  if (deps <= 0) return 0;
  const taxYear = toTaxYear(input.taxYear);
  const base = (MN_DEPENDENT_EXEMPTION_CENTS[taxYear] ?? MN_DEPENDENT_EXEMPTION_CENTS[2025]) * deps;
  const mnStatus = input.filingStatus ?? "single";
  const mfs = MN_MFS_LIMIT[mnStatus];
  const start = MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS[taxYear][mnStatus];
  if (agiCents <= start) return base;
  const step = mfs ? 125_000 : 250_000;
  const steps = Math.min(50, Math.floor((sumSafeCents([agiCents, -start]) + step - 1) / step));
  return mulRateHalfUp(base, BigInt(100 - steps * 2), 100n);
}

const WI_EDGES_BY_YEAR = {
  2022: { single: [12_760, 25_520, 280_950], mfj: [17_010, 34_030, 374_600], mfs: [8_510, 17_010, 187_300] },
  2023: { single: [13_810, 27_630, 304_170], mfj: [18_420, 36_840, 405_550], mfs: [9_210, 18_420, 202_780] },
  2024: { single: [14_320, 28_640, 315_310], mfj: [19_090, 38_190, 420_420], mfs: [9_550, 19_090, 210_210] },
  2025: { single: [14_680, 50_480, 323_290], mfj: [19_580, 67_300, 431_060], mfs: [9_790, 33_650, 215_530] },
  2026: { single: [15_110, 51_950, 332_720], mfj: [20_150, 69_260, 443_630], mfs: [10_080, 34_630, 221_820] },
} as const;
const WI_RATES = [35_000, 44_000, 53_000, 76_500] as const;
const WI_RATES_2022 = [35_400, 46_500, 53_000, 76_500] as const;

export function mapWiForm1Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = WI_FORM1_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const fedAgi = r.federal.agiCents;
  const additions = stateAdditionsCentsOf(s);
  const afterAdditions = sumSafeCents([fedAgi, additions]);
  const subtractions = sumSafeCents([line("4"), line("4b"), line("4c"), line("4d"), ptetExclusionCentsOf(s)]);
  const wiIncome = Math.max(0, sumSafeCents([afterAdditions, -subtractions]));
  const standardDeduction = line("5");
  const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const exemptionCountTotal = (joint ? 2 : 1) + depCount;
  const seniorTotal = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const exemptionAmount = exemptionCountTotal * 70_000;
  const seniorAmount = seniorTotal * 25_000;
  const exemptions = sumSafeCents([exemptionAmount, seniorAmount]);
  const afterStandard = Math.max(0, sumSafeCents([wiIncome, -standardDeduction]));
  const wiStatus = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true ? "hoh" : input.filingStatus;
  const wiYear = toTaxYear(input.taxYear);
  const wiEdges = WI_EDGES_BY_YEAR[wiYear] ?? WI_EDGES_BY_YEAR[2025];
  const edges = wiStatus === "mfj" ? wiEdges.mfj : wiStatus === "mfs" ? wiEdges.mfs : wiEdges.single;
  const wiRates = wiYear === 2022 ? WI_RATES_2022 : WI_RATES;
  const grossTax = computeBracketTaxCents(s.taxableIncomeCents, bracketTable([...edges], [...wiRates]), "perBracket");
  const itemizedCredit = line("13");
  const schoolCredit = line("12");
  const restricted = (s.lines.find((row) => row.line === "4d")?.label ?? "").includes("credits restricted");
  const [withholding, estimatedPayments, eitcFull] = wiForm1RawPaymentCents(input, s, r);
  const eitcExcess = s.refundableCreditsCents ?? 0;
  const taxBeforeEitc = sumSafeCents([s.totalTaxCents, eitcFull, -eitcExcess]);
  const ostcCents = otherStateCreditCentsOf(s);
  const knownCredits = sumSafeCents([itemizedCredit, schoolCredit, ostcCents]);
  const totalCredits = Math.max(knownCredits, sumSafeCents([grossTax, -taxBeforeEitc]));
  const cdccFull = restricted ? 0 : wiCdccCents(input, r);
  const marriedFull = restricted ? 0 : wiMarriedCoupleCents(input);
  const afterKnown = Math.max(0, sumSafeCents([totalCredits, -knownCredits]));
  const cdccCredit = Math.min(cdccFull, afterKnown);
  const marriedCredit = Math.min(marriedFull, Math.max(0, sumSafeCents([afterKnown, -cdccCredit])));
  const residualCredits = Math.max(0, sumSafeCents([afterKnown, -cdccCredit, -marriedCredit]));
  const netTax = Math.max(0, sumSafeCents([grossTax, -totalCredits]));
  const totalPayments = sumSafeCents([withholding, estimatedPayments, eitcFull]);
  const overpaid = Math.max(0, sumSafeCents([totalPayments, -netTax]));
  const [allocatedWithholding = 0, allocatedEstimated = 0, allocatedEitc = 0] = allocateWholeDollarsCents(
    [withholding, estimatedPayments, eitcFull],
    totalPayments,
  );
  return {
    text: {
      ...pairsToText([
        [F.fedAgi, fedAgi],
        [F.adjustments, 0],
        [F.wiAgi, fedAgi],
        [F.additions, additions],
        [F.afterAdditions, afterAdditions],
        [F.subtractions, subtractions],
        [F.wiIncome, wiIncome],
        [F.standardDeduction, standardDeduction],
        [F.afterStandard, afterStandard],
        [F.exemptionAmount, exemptionAmount],
        [F.seniorAmount, seniorAmount],
        [F.exemptionsTotal, exemptions],
        [F.taxableIncome, s.taxableIncomeCents],
        [F.tax, grossTax],
        [F.itemizedCredit, itemizedCredit],
        [F.cdccCredit, cdccCredit],
        [F.blindCredit, 0],
        [F.schoolRentCredit, 0],
        [F.schoolPropCredit, schoolCredit],
        [F.marriedCoupleCredit, marriedCredit],
        [F.scheduleCrNonrefundable, residualCredits],
        [F.otherStateCredit, ostcCents],
        [F.totalCredits, totalCredits],
        [F.netTax, netTax],
        [F.useTax, 0],
        [F.donations, 0],
        [F.penalties, 0],
        [F.otherPenalties, 0],
        [F.totalTax, netTax],
        [F.withholding, allocatedWithholding],
        [F.estimatedPayments, allocatedEstimated],
        [F.eitc, allocatedEitc],
        [F.farmlandA, 0],
        [F.farmlandB, 0],
        [F.repaymentCredit, 0],
        [F.homesteadCredit, 0],
        [F.veteransCredit, 0],
        [F.refundableScheduleCr, 0],
        [F.previousPayments, 0],
        [F.totalPayments, totalPayments],
        [F.previousRefunds, 0],
        [F.netPayments, totalPayments],
        [F.overpaid, overpaid],
        [F.refund, s.refundCents],
        [F.appliedToNextYear, 0],
        [F.underpaid, Math.max(0, sumSafeCents([netTax, -totalPayments]))],
        [F.underpaymentInterest, 0],
        [F.amountOwed, s.amountOwedCents],
        [F.interest, 0],
      ]),
      [F.exemptionCount]: String(exemptionCountTotal),
      [F.seniorCount]: String(seniorTotal),
    },
    checkboxes: { ...wiForm1Checkboxes(input), you: isPrimaryAtLeastAge(input, 65), spouse: joint && isSpouseAtLeastAge(input, 65) },
    warnings: [],
  };
}

export function mapMnM1Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = MN_M1_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const fedAgi = r.federal.agiCents;
  const additions = sumSafeCents([line("M1M-1"), ptetAddbackCentsOf(s)]);
  const afterAdditions = sumSafeCents([fedAgi, additions]);
  const deduction = line("4");
  const subtractions = sumSafeCents([line("3"), line("3a"), line("3b")]);
  const depExemption = mnDependentExemptionCents(input, fedAgi);
  const totalSubtractions = sumSafeCents([deduction, depExemption, subtractions]);
  const tax = line("7");
  const amt = line("M1MT");
  const afterAmt = sumSafeCents([tax, amt]);
  const niit = line("8");
  const taxBeforeCredits = sumSafeCents([afterAmt, niit]);
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const ostcCents = otherStateCreditCentsOf(s);
  const marriageCredit = line("M1MA");
  const nonrefundable = sumSafeCents([marriageCredit, ostcCents]);
  const taxAfterNonrefundable = Math.max(0, sumSafeCents([taxBeforeCredits, -nonrefundable]));
  const refundableFull = Math.max(0, sumSafeCents([taxBeforeCredits, -nonrefundable, -s.totalTaxCents, refundableExcess]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableFull]);
  return {
    text: pairsToText([
      [F.fedAgi, fedAgi],
      [F.additions, additions],
      [F.afterAdditions, afterAdditions],
      [F.deduction, deduction],
      [F.exemptions, depExemption],
      [F.stateRefund, 0],
      [F.subtractions, subtractions],
      [F.totalSubtractions, totalSubtractions],
      [F.taxableIncome, s.taxableIncomeCents],
      [F.tax, tax],
      [F.amt, amt],
      [F.afterAmt, afterAmt],
      [F.apportionedTax, afterAmt],
      [F.otherTaxes, niit],
      [F.advanceChildRepayment, 0],
      [F.taxBeforeCredits, taxBeforeCredits],
      [F.nonrefundableCredits, nonrefundable],
      [F.taxAfterNonrefundable, taxAfterNonrefundable],
      [F.wildlifeContribution, 0],
      [F.totalTax, taxAfterNonrefundable],
      [F.withholding, withholding],
      [F.estimatedPayments, s.estimatedPaymentsCents],
      [F.refundableCredits, refundableFull],
      [F.totalPayments, totalPayments],
      [F.refund, s.refundCents],
      [F.amountOwed, s.amountOwedCents],
      [F.penaltySchedule, 0],
      [F.penaltyInterest, 0],
      [F.refundSent, s.refundCents],
      [F.appliedToNextYear, 0],
    ]),
    checkboxes: {
      checkifsingle: input.filingStatus === "single",
      checkifmarriedfilingjoint: input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true,
      checkifmarriedfilingseparately: input.filingStatus === "mfs",
      checkifheadofhousehold: input.filingStatus === "hoh",
      checkifqualifyingwidower: input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true,
    },
    warnings: [],
  };
}
