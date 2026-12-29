import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { gaItemizes, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { GA_500_FIELDS, mapGa500Fields, ohBusinessSplitCents } from "./il-pa-oh-ga-mi-field-maps.js";
import {
  apportionedCentsByRatio,
  apportionmentRatioOf,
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
  businessTotalA: "67",
  businessTotalC: "69",
  businessDeduction: "81",
  businessTaxable: "84",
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

export function mapOhItNrcFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = OH_ITNRC_FIELDS;
  const { business } = ohBusinessSplitCents(input, r, lineOf(s, "IT 1040 5"));
  const apportionedBusinessCents = lineOf(s, "NRC BUS");
  const taxableBusinessCents =
    apportionedBusinessCents <= 0
      ? apportionedBusinessCents
      : Math.max(0, sumSafeCents([apportionedBusinessCents, -business.deductionCents]));
  const totalCents = lineOf(s, "NRC 15");
  const sourceCents = lineOf(s, "NRC 14");
  const nonOhioCents = lineOf(s, "NRC 16");
  const prim = isoParts(residency?.residency === "part_year" ? residency.startDate : undefined);
  const primEnd = isoParts(residency?.residency === "part_year" ? residency.endDate : undefined);
  const text: Record<string, string> = {};
  const put = (field: string, cents: number): void => {
    text[field] = w(cents);
  };
  put(F.wagesA, r.federal.agiCents);
  put(F.wagesB, sumSafeCents([sourceCents, -taxableBusinessCents]));
  put(F.line5B, taxableBusinessCents);
  put(F.line9B, sourceCents);
  for (const field of [
    F.line2A,
    F.line3A,
    F.line4A,
    F.line2B,
    F.line3B,
    F.line4B,
    F.line6B,
    F.line7B,
    F.line8B,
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
  put(F.totalOhioAgi, totalCents);
  put(F.ohioSourceAgi, sourceCents);
  put(F.nonOhioPortion, nonOhioCents);
  const ratioFull = ratio4Trunc(nonOhioCents, totalCents);
  text[F.ratio] = ratioFull === "1.0000" ? "1" : ratioFull.startsWith("0.") ? ratioFull.slice(1) : ratioFull;
  put(F.nonresidentCredit, lineOf(s, "NRC 20"));
  text[F.primStart] = prim.mmDdYyyy;
  text[F.primEnd] = primEnd.mmDdYyyy;
  const jointPy = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true && residency?.residency === "part_year";
  text[F.spouseStart] = jointPy ? prim.mmDdYyyy : "";
  text[F.spouseEnd] = jointPy ? primEnd.mmDdYyyy : "";
  const warnings: string[] = [
    "OH_ITNRC_COLUMNS_AGGREGATED: Ohio nonbusiness income and adjustment detail on IT NRC Lines 1 through 15 of this PDF export is aggregated on Line 1 (wages) in each column so Lines 9 and 17 equal the engine Ohio income; verify the Column A/Column B sourcing detail before filing.",
  ];
  if (business.totalCents !== 0 || apportionedBusinessCents !== 0) {
    put(F.businessTotalA, business.totalCents);
    put(F.businessTotalC, apportionedBusinessCents);
    if (apportionedBusinessCents > 0) {
      put(F.businessDeduction, business.deductionCents);
      put(F.businessTaxable, taxableBusinessCents);
    }
    warnings.push(
      "OH_ITNRC_BUSINESS_DETAIL: IT NRC Section II Lines 22 through 24 of this PDF export hold totals only; list each business on Section II and complete Section III for each one with Ohio apportionment before filing.",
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
  text[F.federalItemizedDeduction] = "";
  text[F.itemizedAdjustments] = "";
  text[F.itemizedDeduction] = "";
  text[F.incomeAfterDeduction] = "";
  text[F.dependentCount14] = "";
  text[F.dependentExemption] = "";
  delete text[F.sch1Path2College529];
  delete text[F.sch1NetAdjustments];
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
  const itemizedGa = gaItemizes(parseExportInput(input), r.federal.deductionUsed === "itemized", r.federal.stateScheduleA);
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
