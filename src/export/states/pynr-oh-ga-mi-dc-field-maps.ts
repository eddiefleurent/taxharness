import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { GA_500_FIELDS, mapGa500Fields, mapOhIt1040Fields, OH_IT1040_FIELDS, ohBusinessSplitCents } from "./il-pa-oh-ga-mi-field-maps.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
  otherStateCreditCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const OH_ITNRC_FIELDS = {
  primStart: "prim-start",
  primEnd: "prim-end",
  spouseStart: "spouse-start",
  spouseEnd: "spouse-end",
  wagesA: "1a",
  wagesB: "1b",
  line2A: "2a",
  line2B: "2b",
  line3A: "3a",
  line3B: "3b",
  line4A: "4a",
  line4B: "4b",
  line5B: "5b",
  line6B: "6b",
  line7B: "7b",
  line8B: "8b",
  line9B: "9b",
  line10A: "10a",
  line10B: "10b",
  line11A: "11a",
  line11B: "11b",
  line12A: "12a",
  line12B: "12b",
  line13A: "13a",
  line13B: "13b",
  line14A: "14a",
  line14B: "14b",
  line15B: "15b",
  totalOhioAgi: "16b",
  ohioSourceAgi: "17b",
  nonOhioPortion: "18b",
  ratio: "19",
  nonresidentCredit: "20",
} as const;

export const GA_500_SCH3_FIELDS = {
  wagesA: "S3L1A",
  wagesB: "S3L1B",
  wagesC: "S3L1C",
  interestA: "S3L2A",
  interestB: "S3L2B",
  interestC: "S3L2C",
  businessA: "S3L3A",
  businessB: "S3L3B",
  businessC: "S3L3C",
  otherA: "S3L4A",
  otherB: "S3L4B",
  otherC: "S3L4C",
  totalA: "S3L5A",
  totalB: "S3L5B",
  totalC: "S3L5C",
  adj1040A: "S3L6A",
  adj1040B: "S3L6B",
  adj1040C: "S3L6C",
  adjSch1A: "S3L7A",
  adjSch1B: "S3L7B",
  adjSch1C: "S3L7C",
  agiA: "S3L8A",
  agiB: "S3L8B",
  agiC: "S3L8C",
  ratio: "S3L9",
  deductionType: "CB_DEDUCTION_TYPE",
  deduction: "S3L10",
  dependentCount: "S3L11_7C",
  dependentExemption: "S3L11",
  proratedTotal: "S3L12",
  taxableIncome: "S3L13",
  incomeBeforeNol: "S3L14",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;

function ratio4Trunc(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "1.0000" : "0.0000";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 10_000n) / BigInt(denCents));
  const clamped = Math.min(10_000, scaled);
  return `${Math.floor(clamped / 10_000)}.${String(clamped % 10_000).padStart(4, "0")}`;
}

function ohBusinessAmounts(input: TaxReturnInputDraft, r: TaxCalculationResult, magiCents: number, fullTaxableCents: number) {
  const split = ohBusinessSplitCents(input, r, fullTaxableCents);
  return { ...split, ohioAgiCents: Math.max(0, sumSafeCents([magiCents, -split.businessDeductionCents])) };
}

function gaStandardAndExemptionCents(input: TaxReturnInputDraft): number {
  const status = input.qualifyingSurvivingSpouse === true ? "hoh" : input.filingStatus;
  const year = input.taxYear ?? 2025;
  const standard =
    year >= 2026
      ? status === "mfj"
        ? 3_000_000
        : 1_500_000
      : year >= 2024
        ? status === "mfj"
          ? 2_400_000
          : 1_200_000
        : status === "mfj"
          ? 710_000
          : status === "mfs"
            ? 355_000
            : 540_000;
  const perDep = year >= 2026 ? 500_000 : year >= 2024 ? 400_000 : 300_000;
  const depCents = perDep * (input.federalDependentCredits?.dependents?.length ?? 0);
  const filerExemption = year < 2024 ? (status === "mfj" ? 740_000 : status === "mfs" ? 370_000 : 270_000) : 0;
  const joint = status === "mfj";
  const additionalStandard =
    year < 2024
      ? 130_000 *
        ((isPrimaryAtLeastAge(input, 65) ? 1 : 0) +
          (input.primaryBlind === true ? 1 : 0) +
          (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0) +
          (joint && input.spouseBlind === true ? 1 : 0))
      : 0;
  return sumSafeCents([standard, additionalStandard, depCents, filerExemption]);
}

function pct2(numCents: number, denCents: number): string {
  if (denCents <= 0) return numCents > 0 ? "100.00" : "0.00";
  const scaled = Number((BigInt(Math.max(0, numCents)) * 20_000n + BigInt(denCents)) / (2n * BigInt(denCents)));
  const clamped = Math.min(10_000, scaled);
  return `${Math.floor(clamped / 100)}.${String(clamped % 100).padStart(2, "0")}`;
}

function isoParts(iso?: string): { month: string; day: string; mmDdYyyy: string } {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) return { month: "", day: "", mmDdYyyy: "" };
  const [, year = "", month = "", day = ""] = match;
  return { month, day, mmDdYyyy: `${month}${day}${year}` };
}

export function mapOhIt1040FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapOhIt1040Fields(input, s, r, residency);
  const text = { ...base.text };
  const F = OH_IT1040_FIELDS;
  const fullTaxable = lineOf(s, "IT 1040 5");
  const totalOhioAgi = lineOf(s, "NRC 15");
  const biz = ohBusinessAmounts(input, r, totalOhioAgi, fullTaxable);
  const exemptionCents = Math.max(0, sumSafeCents([biz.ohioAgiCents, -fullTaxable]));
  const taxBeforeNrc = lineOf(s, "IT 1040 8c");
  const nrcCredit = Math.max(0, sumSafeCents([taxBeforeNrc, -s.totalTaxCents]));
  const creditsDollars = Math.max(0, Number(w(taxBeforeNrc)) - Number(w(s.totalTaxCents)));
  const ostcCents = otherStateCreditCentsOf(s);
  const nonresidentDollars = Math.max(0, creditsDollars - Number(w(ostcCents)));
  text[F.deductions] = w(Math.max(0, sumSafeCents([r.federal.agiCents, -biz.ohioAgiCents])));
  text[F.ohioAgi] = w(biz.ohioAgiCents);
  text[F.exemption] = w(exemptionCents);
  text[F.taxableIncome] = w(fullTaxable);
  text[F.businessIncome] = w(biz.taxableBusinessCents);
  text[F.nonbusinessIncome] = w(biz.nonbusinessCents);
  const businessTaxCents = Math.min(biz.businessTaxCents, Math.max(0, taxBeforeNrc));
  text[F.nonbusinessTax] = w(Math.max(0, sumSafeCents([taxBeforeNrc, -businessTaxCents])));
  text[F.businessTax] = w(businessTaxCents);
  text[F.taxBeforeCredits] = w(taxBeforeNrc);
  text[F.taxAfterCredits] = w(s.totalTaxCents);
  text[F.totalTax] = w(s.totalTaxCents);
  text[F.creditsLine9] = String(creditsDollars);
  if (ostcCents > 0) {
    text[F.schedCNonresidentCredit] = String(nonresidentDollars);
    text[F.schedCTotalNonrefCredits] = String(creditsDollars);
  }
  const warnings = [...base.warnings];
  if (nrcCredit > 0) {
    warnings.push(
      `OH_IT1040_NRC_CREDIT_ON_L9: The Ohio nonresident credit of $${nonresidentDollars} from IT NRC Line 20 is entered on IT 1040 Line 9 of this PDF export so Lines 8c, 10, and 13 reconcile to the engine tax; verify the Schedule of Credits before filing.`,
    );
  }
  return { text, checkboxes: base.checkboxes, warnings };
}

export function mapOhItNrcFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = OH_ITNRC_FIELDS;
  const total = lineOf(s, "NRC 15");
  const sourceRaw = lineOf(s, "NRC 14");
  const biz = ohBusinessAmounts(input, r, total, lineOf(s, "IT 1040 5"));
  const line16Dollars = Number(w(biz.ohioAgiCents));
  const sourceDollars =
    total > 0 && line16Dollars > 0 ? Math.min(line16Dollars, Math.round((line16Dollars * Math.max(0, sourceRaw)) / total)) : 0;
  const nonOhioDollars = Math.max(0, line16Dollars - sourceDollars);
  const credit = lineOf(s, "NRC 20");
  const prim = isoParts(residency?.residency === "part_year" ? residency.startDate : undefined);
  const primEnd = isoParts(residency?.residency === "part_year" ? residency.endDate : undefined);
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.wagesA, r.federal.agiCents);
  put(F.wagesB, sourceDollars * 100);
  for (const field of [F.line2A, F.line3A, F.line4A, F.line2B, F.line3B, F.line4B, F.line5B, F.line6B, F.line7B, F.line8B]) put(field, 0);
  put(F.line9B, sourceDollars * 100);
  for (const field of [
    F.line10A,
    F.line11A,
    F.line12A,
    F.line13A,
    F.line14A,
    F.line10B,
    F.line11B,
    F.line12B,
    F.line13B,
    F.line14B,
    F.line15B,
  ]) {
    put(field, 0);
  }
  put(F.totalOhioAgi, biz.ohioAgiCents);
  put(F.ohioSourceAgi, sourceDollars * 100);
  put(F.nonOhioPortion, nonOhioDollars * 100);
  const ratioFull = ratio4Trunc(nonOhioDollars * 100, line16Dollars * 100);
  const ratioText = ratioFull === "1.0000" ? "1" : ratioFull.startsWith("0.") ? ratioFull.slice(1) : ratioFull;
  text[F.ratio] = ratioText;
  put(F.nonresidentCredit, credit);
  text[F.primStart] = prim.mmDdYyyy;
  text[F.primEnd] = primEnd.mmDdYyyy;
  const jointPy = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true && residency?.residency === "part_year";
  text[F.spouseStart] = jointPy ? prim.mmDdYyyy : "";
  text[F.spouseEnd] = jointPy ? primEnd.mmDdYyyy : "";
  const warnings: string[] = [
    "OH_ITNRC_COLUMNS_AGGREGATED: Ohio income and adjustment detail on IT NRC Lines 1 through 15 of this PDF export is aggregated on Line 1 (wages) in each column so Line 17 equals the engine Ohio-source AGI (scaled to Line 16b when a business income deduction applies) and Lines 16 through 20 reconcile to the engine amounts; verify the Column A/Column B sourcing detail before filing.",
  ];
  if (biz.businessDeductionCents > 0) {
    warnings.push(
      `OH_ITNRC_BIZ_DEDUCTION_SCALED: Line 16b on this PDF export ($${w(biz.ohioAgiCents)}) is Ohio AGI from IT 1040 Line 3 after the business income deduction, and Ohio-source AGI on Line 17b is scaled proportionately from the engine source amount so Line 17b plus Line 18b equals Line 16b and the Line 19 ratio matches the engine nonresident ratio; verify IT NRC Lines 16-20 before filing.`,
    );
  }
  if (sourceRaw > total) {
    warnings.push(
      `OH_ITNRC_SOURCE_EXCEEDS_TOTAL: Ohio-source AGI ($${w(sourceRaw)}) exceeds total Ohio AGI before the business income deduction ($${w(total)}) because an out-of-state loss offsets Ohio-source income, so Line 17b on this PDF export is capped at Line 16b ($${w(biz.ohioAgiCents)}); verify IT NRC Lines 16-18 sourcing before filing.`,
    );
  }
  const taxSubject = lineOf(s, "NRC 17");
  const printedCredit = Math.round(Number(ratioText) * taxSubject);
  if (taxSubject > 0 && Math.abs(printedCredit - credit) > 100) {
    warnings.push(
      `OH_ITNRC_RATIO_RECONCILED: Ohio nonresident credit on Line 20 of this PDF export ($${w(credit)}) is the engine credit, which differs from Line 19 multiplied by the tax subject to the credit because the engine applies the exact income ratio; verify IT NRC Lines 19-20 before filing.`,
    );
  }
  return { text, checkboxes: {}, warnings };
}

export function mapGa500FieldsPyNr(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const base = mapGa500Fields(input, s, r);
  const text = { ...base.text };
  const F = GA_500_FIELDS;
  const G = GA_500_SCH3_FIELDS;
  const fedAgi = r.federal.agiCents;
  const totalAgi =
    lineOf(s, "Sch 3 8A") ||
    Math.max(0, sumSafeCents([fedAgi, -treasuryObligationCentsOf(input), -(r.federal.socialSecurityTaxableCents ?? 0)]));
  const gaAgi = Math.min(totalAgi, lineOf(s, "Sch 3 8C"));
  const nonGaAgi = Math.max(0, sumSafeCents([totalAgi, -gaAgi]));
  const sch3TotalDed = lineOf(s, "Sch 3 10");
  const sch3Prorated = lineOf(s, "Sch 3 12");
  const deps = input.federalDependentCredits?.dependents?.length ?? 0;
  const depFull = deps * 400_000;
  const ratio = apportionmentRatioOf(s, residency);
  void ratio;
  text[F.residencyStatus] = residency?.residency === "nonresident" ? "3" : "2";
  text[F.adjustments] = "";
  text[F.gaAgi] = "";
  text[F.standardDeduction] = "";
  text[F.itemizedDeduction] = "";
  text[F.incomeAfterDeduction] = "";
  text[F.dependentCount14] = "";
  text[F.dependentExemption] = "";
  text[F.taxableIncome] = w(s.taxableIncomeCents);
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(G.wagesA, 0);
  put(G.wagesB, 0);
  put(G.wagesC, 0);
  put(G.interestA, 0);
  put(G.interestB, 0);
  put(G.interestC, 0);
  put(G.businessA, 0);
  put(G.businessB, 0);
  put(G.businessC, 0);
  put(G.otherA, fedAgi);
  put(G.otherB, nonGaAgi);
  put(G.otherC, gaAgi);
  put(G.totalA, fedAgi);
  put(G.totalB, nonGaAgi);
  put(G.totalC, gaAgi);
  put(G.adj1040A, 0);
  put(G.adj1040B, 0);
  put(G.adj1040C, 0);
  put(G.adjSch1A, sumSafeCents([totalAgi, -fedAgi]));
  put(G.adjSch1B, 0);
  put(G.adjSch1C, 0);
  put(G.agiA, totalAgi);
  put(G.agiB, nonGaAgi);
  put(G.agiC, gaAgi);
  text[G.ratio] = pct2(gaAgi, totalAgi);
  const deductionFull = Math.max(0, sumSafeCents([sch3TotalDed, -depFull]));
  put(G.deduction, deductionFull);
  text[G.dependentCount] = String(deps);
  put(G.dependentExemption, depFull);
  put(G.proratedTotal, sumSafeCents([deductionFull, depFull]));
  put(G.taxableIncome, sch3Prorated);
  put(G.incomeBeforeNol, Math.max(0, sumSafeCents([gaAgi, -sch3Prorated])));
  const warnings = [...base.warnings];
  warnings.push(
    "GA_SCH3_COLUMNS_AGGREGATED: Georgia income detail on Schedule 3 Lines 1 through 4 of this PDF export is aggregated on Line 4 (other income) in each column and Georgia adjustments are entered on Line 7 Column A so Line 8 equals the engine amounts; verify the Column A/Column B/Column C sourcing detail before filing.",
  );
  const ratioProrated = apportionedCentsByRatio(sch3TotalDed, ratio);
  if (Math.abs(ratioProrated - sch3Prorated) > 100) {
    warnings.push(
      `GA_SCH3_PRORATION_RECONCILED: Schedule 3 Line 13 on this PDF export ($${w(sch3Prorated)}) is the engine prorated deductions and exemptions, which differs from Line 9 times Line 12 because the engine applies the exact income ratio; verify Schedule 3 Lines 9-14 before filing.`,
    );
  }
  const tipsOvertimeCents =
    (input.taxYear ?? 2025) >= 2026
      ? sumSafeCents([input.obbbDeductions?.qualifiedTipsCents ?? 0, input.obbbDeductions?.qualifiedOvertimeCents ?? 0])
      : 0;
  const itemizedGa = r.federal.deductionUsed === "itemized" && Boolean(input.scheduleA ?? r.federal.stateScheduleA);
  const jointGa = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const retirementPresentCents =
    (r.federal.taxableIraAndPensionCents ?? 0) > 0 &&
    ((input.primaryAge ?? 0) >= 62 ||
      input.obbbDeductions?.primaryAge65OrOlder === true ||
      (jointGa && ((input.spouseAge ?? 0) >= 62 || input.obbbDeductions?.spouseAge65OrOlder === true)))
      ? 101
      : 0;
  const residualCents = itemizedGa
    ? retirementPresentCents
    : Math.max(retirementPresentCents, Math.max(0, sumSafeCents([sch3TotalDed, -gaStandardAndExemptionCents(input)])));
  if (tipsOvertimeCents > 0 || residualCents > 100) {
    warnings.push(
      `GA_SCH3_L10_RETIREMENT_TIPS_FOLDED: Schedule 3 Line 10 on this PDF export ($${w(Math.max(0, sumSafeCents([sch3TotalDed, -depFull])))}) includes the Georgia retirement exclusion and any 2026 tips/overtime adjustments folded into the engine deductions total; verify the Schedule 3 Line 10 worksheet before filing.`,
    );
  }
  return { text, checkboxes: { ...base.checkboxes, [G.deductionType]: itemizedGa ? "I" : "S" }, warnings };
}
