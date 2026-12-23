import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { Form4562AssetResult } from "../../tax/index.js";
import { type Form4562Section179Entry, fillForm4562RealPropertyRows, fillForm4562Section179Rows } from "./f4562-continuations.js";
import { fillForm4562PartSix } from "./f4562-part-six.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;
const p3 = (path: string) => `topmostSubform[0].Page3[0].${path}`;

export const FORM_4562_MAX_SECTION_179_ROWS = 2;
export const FORM_4562_MAX_REAL_PROPERTY_ROWS = 2;

export const FORM_4562_FIELDS = {
  businessOrActivity: p1("f1_2[0]"),
  line1MaxAmount: p1("f1_4[0]"),
  line2TotalCost: p1("f1_5[0]"),
  line3ThresholdCost: p1("f1_6[0]"),
  line4Reduction: p1("f1_7[0]"),
  line5DollarLimit: p1("f1_8[0]"),
  line7ListedProperty: p1("f1_15[0]"),
  line8TotalElected: p1("f1_16[0]"),
  line9TentativeDeduction: p1("f1_17[0]"),
  line10CarryoverIn: p1("f1_18[0]"),
  line11BusinessIncomeLimit: p1("f1_19[0]"),
  line12Section179Deduction: p1("f1_20[0]"),
  line13CarryoverOut: p1("f1_21[0]"),
  line14BonusDepreciation: p1("f1_22[0]"),
  line17PriorYearMacrs: p1("f1_25[0]"),
  line21ListedPropertySummary: p2("f2_1[0]"),
  line22TotalDepreciation: p2("f2_2[0]"),
  line43PriorAmortization: p3("f3_13[0]"),
  line44TotalAmortization: p3("f3_14[0]"),
} as const;

export const FORM_4562_PART_VI_ROWS = [
  {
    description: p3("PartVITable[0].BodyRow1[0].f3_1[0]"),
    dateBegins: p3("PartVITable[0].BodyRow1[0].f3_2[0]"),
    amortizableAmount: p3("PartVITable[0].BodyRow1[0].f3_3[0]"),
    codeSection: p3("PartVITable[0].BodyRow1[0].f3_4[0]"),
    period: p3("PartVITable[0].BodyRow1[0].f3_5[0]"),
    amortizationForYear: p3("PartVITable[0].BodyRow1[0].f3_6[0]"),
  },
  {
    description: p3("PartVITable[0].BodyRow2[0].f3_7[0]"),
    dateBegins: p3("PartVITable[0].BodyRow2[0].f3_8[0]"),
    amortizableAmount: p3("PartVITable[0].BodyRow2[0].f3_9[0]"),
    codeSection: p3("PartVITable[0].BodyRow2[0].f3_10[0]"),
    period: p3("PartVITable[0].BodyRow2[0].f3_11[0]"),
    amortizationForYear: p3("PartVITable[0].BodyRow2[0].f3_12[0]"),
  },
] as const;

const SECTION_179_ROWS = [
  {
    description: p1("Table_Ln6[0].BodyRow1[0].f1_9[0]"),
    cost: p1("Table_Ln6[0].BodyRow1[0].f1_10[0]"),
    elected: p1("Table_Ln6[0].BodyRow1[0].f1_11[0]"),
  },
  {
    description: p1("Table_Ln6[0].BodyRow2[0].f1_12[0]"),
    cost: p1("Table_Ln6[0].BodyRow2[0].f1_13[0]"),
    elected: p1("Table_Ln6[0].BodyRow2[0].f1_14[0]"),
  },
] as const;

export function form4562Section179RowFields(index: number) {
  const row = SECTION_179_ROWS[index];
  if (!row) throw new RangeError(`No Section 179 row at index ${index}`);
  return row;
}

const GDS_PERSONAL_ROWS = {
  3: {
    basis: p1("SectionBTable[0].Line19a[0].f1_27[0]"),
    period: p1("SectionBTable[0].Line19a[0].f1_28[0]"),
    convention: p1("SectionBTable[0].Line19a[0].f1_29[0]"),
    method: p1("SectionBTable[0].Line19a[0].f1_30[0]"),
    deduction: p1("SectionBTable[0].Line19a[0].f1_31[0]"),
  },
  5: {
    basis: p1("SectionBTable[0].Line19b[0].f1_33[0]"),
    period: p1("SectionBTable[0].Line19b[0].f1_34[0]"),
    convention: p1("SectionBTable[0].Line19b[0].f1_35[0]"),
    method: p1("SectionBTable[0].Line19b[0].f1_36[0]"),
    deduction: p1("SectionBTable[0].Line19b[0].f1_37[0]"),
  },
  7: {
    basis: p1("SectionBTable[0].Line19c[0].f1_39[0]"),
    period: p1("SectionBTable[0].Line19c[0].f1_40[0]"),
    convention: p1("SectionBTable[0].Line19c[0].f1_41[0]"),
    method: p1("SectionBTable[0].Line19c[0].f1_42[0]"),
    deduction: p1("SectionBTable[0].Line19c[0].f1_43[0]"),
  },
  10: {
    basis: p1("SectionBTable[0].Line19d[0].f1_45[0]"),
    period: p1("SectionBTable[0].Line19d[0].f1_46[0]"),
    convention: p1("SectionBTable[0].Line19d[0].f1_47[0]"),
    method: p1("SectionBTable[0].Line19d[0].f1_48[0]"),
    deduction: p1("SectionBTable[0].Line19d[0].f1_49[0]"),
  },
  15: {
    basis: p1("SectionBTable[0].Line19e[0].f1_51[0]"),
    period: p1("SectionBTable[0].Line19e[0].f1_52[0]"),
    convention: p1("SectionBTable[0].Line19e[0].f1_53[0]"),
    method: p1("SectionBTable[0].Line19e[0].f1_54[0]"),
    deduction: p1("SectionBTable[0].Line19e[0].f1_55[0]"),
  },
  20: {
    basis: p1("SectionBTable[0].Line19f[0].f1_57[0]"),
    period: p1("SectionBTable[0].Line19f[0].f1_58[0]"),
    convention: p1("SectionBTable[0].Line19f[0].f1_59[0]"),
    method: p1("SectionBTable[0].Line19f[0].f1_60[0]"),
    deduction: p1("SectionBTable[0].Line19f[0].f1_61[0]"),
  },
} as const;

const GDS_REAL_ROWS = {
  27.5: [
    {
      monthYear: p1("SectionBTable[0].Line19i_1[0].f1_74[0]"),
      basis: p1("SectionBTable[0].Line19i_1[0].f1_75[0]"),
      deduction: p1("SectionBTable[0].Line19i_1[0].f1_79[0]"),
    },
    {
      monthYear: p1("SectionBTable[0].Line19i_2[0].f1_80[0]"),
      basis: p1("SectionBTable[0].Line19i_2[0].f1_81[0]"),
      deduction: p1("SectionBTable[0].Line19i_2[0].f1_85[0]"),
    },
  ],
  39: [
    {
      monthYear: p1("SectionBTable[0].Line19j_1[0].f1_86[0]"),
      basis: p1("SectionBTable[0].Line19j_1[0].f1_87[0]"),
      deduction: p1("SectionBTable[0].Line19j_1[0].f1_91[0]"),
    },
    {
      monthYear: p1("SectionBTable[0].Line19j_2[0].f1_92[0]"),
      basis: p1("SectionBTable[0].Line19j_2[0].f1_93[0]"),
      period: p1("SectionBTable[0].Line19j_2[0].f1_94[0]"),
      deduction: p1("SectionBTable[0].Line19j_2[0].f1_97[0]"),
    },
  ],
} as const;

export function form4562GdsPersonalRowFields(period: 3 | 5 | 7 | 10 | 15 | 20) {
  return GDS_PERSONAL_ROWS[period];
}

export function form4562GdsRealRowFields(period: 27.5 | 39, index: number) {
  const row = GDS_REAL_ROWS[period][index];
  if (!row) throw new RangeError(`No GDS real property row at index ${index}`);
  return row;
}

export function form4562Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  if ((result.federal.scheduleCBreaks?.totalStartupAmortizationCents ?? 0) > 0) return true;
  const form = result.federal.form4562;
  if (!form) return false;
  return (
    form.section179AllowedCents > 0 ||
    form.section179TentativeCents > 0 ||
    form.section179PriorCarryforwardInCents > 0 ||
    form.section179CarryforwardOutCents > 0 ||
    form.bonusDepreciationCents > 0 ||
    form.assets.some((asset) => asset.placedInServiceYear >= result.federal.taxYear && asset.totalDepreciationCents > 0)
  );
}

function formatMethodLabel(method: Form4562AssetResult["method"]): string {
  if (method === "200DB") return "200 DB";
  if (method === "150DB") return "150 DB";
  return "S/L";
}

function formatPlacedMonthYear(rawDate: string | undefined, fallbackYear: number): string {
  const match = rawDate ? /^(\d{4})-(\d{2})-\d{2}$/.exec(rawDate) : null;
  if (match) return `${match[2]}/${match[1]}`;
  return `01/${fallbackYear}`;
}

function activityLabel(
  scheduleCCents: number,
  scheduleECents: number,
  assets: readonly Form4562AssetResult[],
  hasK1Section179: boolean,
): string {
  const hasC = scheduleCCents > 0 || assets.some((a) => a.activity === "scheduleC");
  const hasE = scheduleECents > 0 || hasK1Section179 || assets.some((a) => a.activity === "scheduleE");
  if (hasC && hasE) return "Schedule C and Schedule E";
  if (hasE) return "Schedule E";
  return "Schedule C";
}

export function mapForm4562Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  if (!form4562Triggered(input, result)) return out.done();
  const form = federal.form4562;
  const startupItems = (federal.scheduleCBreaks?.businesses ?? [])
    .map((biz) => biz.startup)
    .filter((item): item is NonNullable<typeof item> => item !== undefined && item.currentYearAmortizationCents > 0);
  const F = FORM_4562_FIELDS;
  const fillPartSix = () =>
    fillForm4562PartSix({
      out,
      startupItems,
      rows: FORM_4562_PART_VI_ROWS,
      line43Field: F.line43PriorAmortization,
      line44Field: F.line44TotalAmortization,
      taxYear: federal.taxYear,
      roundingMode: federal.roundingMode,
    });
  if (!form) {
    out.note(F.businessOrActivity, "Schedule C");
    fillPartSix();
    return out.done();
  }

  const hasPartOne =
    form.section179TentativeCents > 0 ||
    form.section179PriorCarryforwardInCents > 0 ||
    form.section179AllowedCents > 0 ||
    form.section179CarryforwardOutCents > 0;

  const electedAssets = hasPartOne ? form.assets.filter((asset) => asset.section179TentativeCents > 0) : [];

  const rawAssets = input.form4562?.assets ?? [];
  const realPeriods: readonly (27.5 | 39)[] = [27.5, 39];
  const realGroups = new Map<27.5 | 39, Map<string, { basisCents: number; deductionCents: number }>>();
  for (const period of realPeriods) {
    const byMonth = new Map<string, { basisCents: number; deductionCents: number }>();
    form.assets.forEach((asset, index) => {
      if (asset.placedInServiceYear !== federal.taxYear || asset.recoveryPeriodYears !== period || asset.macrsDepreciationCents <= 0) {
        return;
      }
      const monthYear = formatPlacedMonthYear(rawAssets[index]?.placedInServiceDate, asset.placedInServiceYear);
      const existing = byMonth.get(monthYear) ?? { basisCents: 0, deductionCents: 0 };
      byMonth.set(monthYear, {
        basisCents: sumSafeCents([existing.basisCents, asset.macrsBasisCents]),
        deductionCents: sumSafeCents([existing.deductionCents, asset.macrsDepreciationCents]),
      });
    });
    realGroups.set(period, byMonth);
  }

  out.note(
    F.businessOrActivity,
    activityLabel(
      form.scheduleCDepreciationCents,
      form.scheduleEDepreciationCents,
      form.assets,
      (form.k1Section179RequestedCents ?? 0) > 0,
    ),
  );

  if (hasPartOne) {
    out.amount(F.line1MaxAmount, form.section179DollarLimitCents);
    out.amount(F.line2TotalCost, form.section179TotalPropertyCostCents);
    out.amount(F.line3ThresholdCost, form.section179PhaseoutThresholdCents);
    out.amount(F.line4Reduction, form.section179PhaseoutReductionCents);
    out.amount(F.line5DollarLimit, form.section179ReducedDollarLimitCents);

    const directElectedTotal = sumSafeCents(electedAssets.map((asset) => asset.section179TentativeCents));
    const k1Section179TentativeCents = form.k1Section179TentativeCents ?? 0;
    const line8TotalElected = sumSafeCents([directElectedTotal, k1Section179TentativeCents]);
    const section179Entries: Form4562Section179Entry[] = [
      ...electedAssets.map((asset, index) => ({
        description: asset.description ?? `Section 179 property ${index + 1}`,
        costCents: asset.depreciableBasisCents,
        electedCents: asset.section179TentativeCents,
      })),
      ...(k1Section179TentativeCents > 0
        ? [{ description: "Passthrough Section 179 (Schedule K-1)", electedCents: k1Section179TentativeCents }]
        : []),
    ];
    fillForm4562Section179Rows({
      out,
      entries: section179Entries,
      rows: SECTION_179_ROWS,
      line8TotalElected,
      taxYear: federal.taxYear,
      roundingMode: federal.roundingMode,
    });
    const line9Tentative = Math.min(form.section179ReducedDollarLimitCents, line8TotalElected);
    const line11Limit = Math.min(form.section179ReducedDollarLimitCents, form.section179BusinessIncomeLimitCents);
    const expectedLine12 = Math.min(sumSafeCents([line9Tentative, form.section179PriorCarryforwardInCents]), line11Limit);

    if (expectedLine12 !== form.section179AllowedCents) {
      out.diverge(
        divergence(
          "FORM_4562_SECTION_179_LIMIT_MISMATCH",
          "Form 4562",
          "line 12 section 179 deduction exceeds the Form 4562 line 11 dollar limitation.",
        ),
      );
      return out.done();
    }

    out.amount(F.line8TotalElected, line8TotalElected);
    out.amount(F.line9TentativeDeduction, line9Tentative);
    out.nonZero(F.line10CarryoverIn, form.section179PriorCarryforwardInCents);
    out.amount(F.line11BusinessIncomeLimit, line11Limit);
    out.amount(F.line12Section179Deduction, form.section179AllowedCents);
    out.nonZero(F.line13CarryoverOut, form.section179CarryforwardOutCents);
  }

  out.nonZero(F.line14BonusDepreciation, form.bonusDepreciationCents);

  const priorYearMacrsCents = sumSafeCents(
    form.assets.filter((asset) => asset.placedInServiceYear < federal.taxYear).map((asset) => asset.macrsDepreciationCents),
  );
  out.nonZero(F.line17PriorYearMacrs, priorYearMacrsCents);

  const personalPeriods: readonly (3 | 5 | 7 | 10 | 15 | 20)[] = [3, 5, 7, 10, 15, 20];
  let currentYearMacrsTotalCents = 0;

  for (const period of personalPeriods) {
    const group = form.assets.filter(
      (asset) => asset.placedInServiceYear === federal.taxYear && asset.recoveryPeriodYears === period && asset.macrsDepreciationCents > 0,
    );
    if (group.length === 0) continue;
    const basisCents = sumSafeCents(group.map((asset) => asset.macrsBasisCents));
    const deductionCents = sumSafeCents(group.map((asset) => asset.macrsDepreciationCents));
    currentYearMacrsTotalCents = sumSafeCents([currentYearMacrsTotalCents, deductionCents]);

    const conventions = [...new Set(group.map((asset) => asset.convention))];
    const methods = [...new Set(group.map((asset) => formatMethodLabel(asset.method)))];
    const row = form4562GdsPersonalRowFields(period);
    out.amount(row.basis, basisCents);
    out.note(row.period, `${period} yrs`);
    out.note(row.convention, conventions.length === 1 ? (conventions[0] ?? "VAR") : "VAR");
    out.note(row.method, methods.length === 1 ? (methods[0] ?? "VAR") : "VAR");
    out.amount(row.deduction, deductionCents);
  }

  for (const period of realPeriods) {
    const byMonth = realGroups.get(period);
    if (!byMonth || byMonth.size === 0) continue;
    const entries = [...byMonth.entries()].map(([monthYear, totals]) => ({
      monthYear,
      basisCents: totals.basisCents,
      deductionCents: totals.deductionCents,
    }));
    const periodDeductionCents = fillForm4562RealPropertyRows({
      out,
      period,
      entries,
      rows: GDS_REAL_ROWS[period],
      taxYear: federal.taxYear,
      roundingMode: federal.roundingMode,
    });
    currentYearMacrsTotalCents = sumSafeCents([currentYearMacrsTotalCents, periodDeductionCents]);
  }

  const computedLine22 = sumSafeCents([
    form.section179AllowedCents,
    form.bonusDepreciationCents,
    priorYearMacrsCents,
    currentYearMacrsTotalCents,
  ]);
  if (computedLine22 !== form.totalDepreciationCents) {
    out.diverge(
      divergence(
        "FORM_4562_TOTAL_MISMATCH",
        "Form 4562",
        "line 22 total depreciation does not reconcile with the return depreciation total.",
      ),
    );
    return out.done();
  }

  out.amount(F.line22TotalDepreciation, form.totalDepreciationCents);
  fillPartSix();
  return out.done();
}
