import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import { deFieldsForYear, dePitNonFieldForYear } from "./de-acroform-fields.js";
import { apportionmentRatioOf, otherStateCreditCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

function isoToMmDdYyyyHyphen(iso?: string): string {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return "";
  const [, year = "", month = "", day = ""] = match;
  return `${month}-${day}-${year}`;
}

function ratio4(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "1.0000" : "0.0000";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 20_000n + BigInt(denCents)) / (2n * BigInt(denCents)));
  const clamped = Math.min(10_000, scaled);
  return `${Math.floor(clamped / 10_000)}.${String(clamped % 10_000).padStart(4, "0")}`;
}

export const DE_200_02_FIELDS = {
  partYearStart: "partYearStart",
  partYearEnd: "partYearEnd",
  fullYearNonResidentCheckbox: "fullYearNonResident",
  wagesColA: "ln01ColA",
  wagesColB: "ln01ColB",
  totalIncomeColA: "ln15ColA",
  totalIncomeColB: "ln15ColB",
  adjustmentsColA: "ln16ColA",
  adjustmentsColB: "ln16ColB",
  fedAgiColA: "ln17ColA",
  fedAgiColB: "ln17ColB",
  additionsColA: "ln20ColA",
  additionsColB: "ln20ColB",
  subtotalColA: "ln21ColA",
  subtotalColB: "ln21ColB",
  subtractionsColA: "ln27ColA",
  subtractionsColB: "ln27ColB",
  afterSubColA: "ln28ColA",
  afterSubColB: "ln28ColB",
  age60ExclColA: "ln29ColA",
  age60ExclColB: "ln29ColB",
  deSourceAgi30a: "ln30aColB",
  deWorldwideAgi30b: "ln30bColA",
  deAgi38: "ln38ColA",
  deduction39: "ln39ColA",
  additionalStd40: "ln40ColA",
  totalDeductions41: "ln41ColA",
  taxableIncome42: "ln42ColA",
  prorationNum43a: "ln43a",
  prorationDen43b: "ln43b",
  prorationDecimal43: "ln43ProrationWhole",
  scheduleTax43: "ln43ScheduleAmt",
  taxLiability43: "ln43ColA",
  exemptionsCount44a: "ln44aExemptions",
  exemptionsFactor44a: "ln44aExemptionsFactor",
  exemptionsProration44a: "ln44aProrationAmt",
  personalCredits44a: "ln44aColA",
  age60BoxCount: "ln44bNoChkBox",
  age60CreditCode: "ln44bCheckBoxFactor",
  age60Proration44b: "ln44bProration",
  age60Credits44b: "ln44bColA",
  otherStateCredit45: "ln45ColA",
  otherNonrefCredits46: "ln46ColA",
  totalNonrefCredits47: "ln47ColA",
  balance48: "ln48ColA",
  withholding49: "ln49ColA",
  estimatedPayments50: "ln50ColA",
  refundableCredits52: "ln52ColA",
  totalRefundable54: "ln54ColA",
  balanceDue55: "ln55ColA",
  overpayment56: "ln56ColA",
  contributions57: "ln57ColA",
  appliedNextYear58: "ln58ColA",
  penalties59: "ln59ColA",
  netBalanceDue60: "ln60ColA",
  netRefund61: "ln61ColA",
  age65SelfCheckbox: "ln4065",
  age65SpouseCheckbox: "ln40Spouse65",
  blindSelfCheckbox: "ln40Blind",
  blindSpouseCheckbox: "ln40SpouseBlind",
  age60SelfCheckbox: "ln44bSelf65",
  age60SpouseCheckbox: "ln44bSpouse65",
} as const;

const pitNon2026 = deFieldsForYear(DE_200_02_FIELDS, (field) => dePitNonFieldForYear(field, 2026));

export function dePitNonFieldsForYear(taxYear?: number) {
  return (taxYear ?? 2025) >= 2026 ? pitNon2026 : DE_200_02_FIELDS;
}

export const DE_200_02_CHECKBOXES: readonly string[] = [
  DE_200_02_FIELDS.fullYearNonResidentCheckbox,
  DE_200_02_FIELDS.age65SelfCheckbox,
  DE_200_02_FIELDS.age65SpouseCheckbox,
  DE_200_02_FIELDS.blindSelfCheckbox,
  DE_200_02_FIELDS.blindSpouseCheckbox,
  DE_200_02_FIELDS.age60SelfCheckbox,
  DE_200_02_FIELDS.age60SpouseCheckbox,
];

function de20002Radios(input: TaxReturnInputDraft, itemizing: boolean): Record<string, RadioFieldValue> {
  const status =
    input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true
      ? "Choice2"
      : input.filingStatus === "mfs"
        ? "marriedFilingSeparate"
        : input.filingStatus === "hoh"
          ? "headOfHousehold"
          : "Choice1";
  return {
    [dePitNonFieldForYear("filingStatus", input.taxYear)]: status,
    [dePitNonFieldForYear("ln39RadioDeduction", input.taxYear)]: itemizing ? "itemized" : "standard",
  };
}

function de20002SectionELines(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency) {
  const deSourceAgi = lineOf(s, "1");
  const proratedDed = lineOf(s, "20");
  const ratio = apportionmentRatioOf(s, residency);
  const ratioBps = Math.round(ratio * 10_000);
  const worldwideDeAgi = s.lines.find((row) => row.line === "Worldwide")?.amountCents ?? r.federal.agiCents;
  const fullYearDed = s.lines.find((row) => row.line === "FullDed")?.amountCents ?? proratedDed;
  const worldwideTaxable = Math.max(0, sumSafeCents([worldwideDeAgi, -fullYearDed]));
  return { deSourceAgi, ratioBps, worldwideDeAgi, fullYearDed, worldwideTaxable };
}

export function de20002WorldwideTaxableCents(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency): number {
  return de20002SectionELines(s, r, residency).worldwideTaxable;
}

export function mapDe20002Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = dePitNonFieldsForYear(input.taxYear);
  const joint = isJoint(input);
  const partYear = residency?.residency === "part_year";
  const fedAgi = r.federal.agiCents;
  const { deSourceAgi, ratioBps, worldwideDeAgi, fullYearDed, worldwideTaxable } = de20002SectionELines(s, r, residency);
  const itemizing = (s.lines.find((row) => row.line === "20")?.label ?? "").includes("itemized");
  const pAge60 = isPrimaryAtLeastAge(input, 60) || isPrimaryAtLeastAge(input, 65);
  const sAge60 = joint && (isSpouseAtLeastAge(input, 60) || isSpouseAtLeastAge(input, 65));
  const exemptions = 1 + (joint ? 1 : 0) + depCount(input);
  const age60Boxes = (pAge60 ? 1 : 0) + (sAge60 ? 1 : 0);
  const separateElected = s.warnings.some((warning) => warning.code === "DE_PYNR_SEPARATE_TAX_ELECTION");
  const fullPersonalCredit = exemptions * 11_000;
  const fullAge60Credit = age60Boxes * 11_000;
  const rawPersonalCredit = mulRateHalfUp(fullPersonalCredit, ratioBps, 10_000);
  const rawAge60Credit = mulRateHalfUp(fullAge60Credit, ratioBps, 10_000);
  const engineCredits = stateLineCents(s, "Credits") ?? 0;
  const proratedPersonalCredit = separateElected ? (stateLineCents(s, "PersonalCredits") ?? 0) : rawPersonalCredit;
  const proratedAge60Credit = separateElected ? (stateLineCents(s, "Age60Credits") ?? 0) : rawAge60Credit;
  const otherNonrefCredits46 = separateElected
    ? Math.max(0, sumSafeCents([engineCredits, -proratedPersonalCredit, -proratedAge60Credit]))
    : 0;
  const ostc = otherStateCreditCentsOf(s);
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const totalNonrefCredits = sumSafeCents([proratedPersonalCredit, proratedAge60Credit, ostc, otherNonrefCredits46]);
  const taxLiability43 = stateLineCents(s, "28") ?? (separateElected ? 0 : sumSafeCents([s.totalTaxCents, totalNonrefCredits]));
  const scheduleTax43 = ratioBps > 0 ? mulRateHalfUp(taxLiability43, 10_000, ratioBps) : taxLiability43;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalRefundable54 = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableExcess]);
  const ratioStr = ratio4(deSourceAgi, worldwideDeAgi);
  const text: Record<string, string> = {
    ...pairs([
      [F.wagesColA, fedAgi],
      [F.wagesColB, deSourceAgi],
      [F.totalIncomeColA, fedAgi],
      [F.totalIncomeColB, deSourceAgi],
      [F.adjustmentsColA, 0],
      [F.adjustmentsColB, 0],
      [F.fedAgiColA, fedAgi],
      [F.fedAgiColB, deSourceAgi],
      [F.additionsColA, 0],
      [F.additionsColB, 0],
      [F.subtotalColA, fedAgi],
      [F.subtotalColB, deSourceAgi],
      [F.subtractionsColA, Math.max(0, sumSafeCents([fedAgi, -worldwideDeAgi]))],
      [F.subtractionsColB, 0],
      [F.afterSubColA, worldwideDeAgi],
      [F.afterSubColB, deSourceAgi],
      [F.age60ExclColA, 0],
      [F.age60ExclColB, 0],
      [F.deSourceAgi30a, deSourceAgi],
      [F.deWorldwideAgi30b, worldwideDeAgi],
      [F.deAgi38, worldwideDeAgi],
      [F.deduction39, fullYearDed],
      [F.additionalStd40, 0],
      [F.totalDeductions41, fullYearDed],
      [F.taxableIncome42, worldwideTaxable],
      [F.prorationNum43a, deSourceAgi],
      [F.prorationDen43b, worldwideDeAgi],
      [F.scheduleTax43, scheduleTax43],
      [F.taxLiability43, taxLiability43],
      [F.exemptionsFactor44a, fullPersonalCredit],
      [F.personalCredits44a, proratedPersonalCredit],
      [F.age60CreditCode, fullAge60Credit],
      [F.age60Credits44b, proratedAge60Credit],
      [F.otherStateCredit45, ostc],
      [F.otherNonrefCredits46, otherNonrefCredits46],
      [F.totalNonrefCredits47, totalNonrefCredits],
      [F.balance48, s.totalTaxCents],
      [F.withholding49, withholding],
      [F.estimatedPayments50, s.estimatedPaymentsCents],
      [F.refundableCredits52, refundableExcess],
      [F.totalRefundable54, totalRefundable54],
      [F.balanceDue55, s.amountOwedCents],
      [F.overpayment56, s.refundCents],
      [F.contributions57, 0],
      [F.appliedNextYear58, 0],
      [F.penalties59, 0],
      [F.netBalanceDue60, s.amountOwedCents],
      [F.netRefund61, s.refundCents],
    ]),
    [F.prorationDecimal43]: ratioStr,
    [F.exemptionsCount44a]: String(exemptions),
    [F.exemptionsProration44a]: ratioStr,
    [F.age60BoxCount]: String(age60Boxes),
    [F.age60Proration44b]: ratioStr,
    ...(partYear && residency?.startDate ? { [F.partYearStart]: isoToMmDdYyyyHyphen(residency.startDate) } : {}),
    ...(partYear && residency?.endDate ? { [F.partYearEnd]: isoToMmDdYyyyHyphen(residency.endDate) } : {}),
  };
  return {
    text,
    checkboxes: {
      [F.fullYearNonResidentCheckbox]: !partYear,
      [F.age65SelfCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
      [F.blindSelfCheckbox]: input.primaryBlind === true,
      [F.blindSpouseCheckbox]: joint && input.spouseBlind === true,
      [F.age60SelfCheckbox]: pAge60,
      [F.age60SpouseCheckbox]: sAge60,
    },
    radios: de20002Radios(input, itemizing),
    warnings: [
      ...(separateElected
        ? [
            "DE_200_02_SEPARATE_RETURNS_REQUIRED: Line 43 tax uses separate spouse computation, so this joint-column PDF is a worksheet only; prepare two Form PIT-NON returns under Filing Status 3, each with that spouse's own income and proration decimal.",
          ]
        : []),
      "DE_200_02_PRORATED_DEDUCTION_BASIS: Delaware Form PIT-NON Section E lines 39-43 reconstruct pre-proration tax from statutory prorated-deduction apportionment; verify Section E lines 38-43 before filing.",
    ],
  };
}
