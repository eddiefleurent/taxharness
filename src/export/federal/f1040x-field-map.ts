import type { AmendmentReport } from "../../tax/index.js";
import { type FormFieldValues, formatAdjustment, formatIrsDollarString } from "../field-format.js";

const P1 = "topmostSubform[0].Page1[0]";
const P2 = "topmostSubform[0].Page2[0]";
const INC = `${P1}.Table_IncomeDeductions[0]`;
const TAX = `${P1}.Table_TaxLiability[0]`;
const PAY = `${P1}.Table_Payments[0]`;
const REF = `${PAY}.Line15[0].Refundable[0]`;
const DEP = `${P2}.Table_Lines24-29[0]`;
const DEP_TABLE = `${P2}.Table_Dependents[0]`;

export const FORM_1040X_LINE_FIELDS: Readonly<Record<string, readonly [string, string, string]>> = {
  "1": [`${INC}.Line1[0].f1_18[0]`, `${INC}.Line1[0].f1_19[0]`, `${INC}.Line1[0].f1_20[0]`],
  "2": [`${INC}.Line2[0].f1_21[0]`, `${INC}.Line2[0].f1_22[0]`, `${INC}.Line2[0].f1_23[0]`],
  "3": [`${INC}.Line3[0].f1_24[0]`, `${INC}.Line3[0].f1_25[0]`, `${INC}.Line3[0].f1_26[0]`],
  "4a": [`${INC}.Line4a[0].f1_27[0]`, `${INC}.Line4a[0].f1_28[0]`, `${INC}.Line4a[0].f1_29[0]`],
  "4b": [`${INC}.Line4b[0].f1_30[0]`, `${INC}.Line4b[0].f1_31[0]`, `${INC}.Line4b[0].f1_32[0]`],
  "5": [`${INC}.Line5[0].f1_33[0]`, `${INC}.Line5[0].f1_34[0]`, `${INC}.Line5[0].f1_35[0]`],
  "6": [`${TAX}.Line6[0].f1_37[0]`, `${TAX}.Line6[0].f1_38[0]`, `${TAX}.Line6[0].f1_39[0]`],
  "7": [`${TAX}.Line7[0].f1_40[0]`, `${TAX}.Line7[0].f1_41[0]`, `${TAX}.Line7[0].f1_42[0]`],
  "8": [`${TAX}.Line8[0].f1_43[0]`, `${TAX}.Line8[0].f1_44[0]`, `${TAX}.Line8[0].f1_45[0]`],
  "10": [`${TAX}.Line10[0].f1_49[0]`, `${TAX}.Line10[0].f1_50[0]`, `${TAX}.Line10[0].f1_51[0]`],
  "11": [`${TAX}.Line11[0].f1_52[0]`, `${TAX}.Line11[0].f1_53[0]`, `${TAX}.Line11[0].f1_54[0]`],
  "12": [`${PAY}.Line12[0].f1_55[0]`, `${PAY}.Line12[0].f1_56[0]`, `${PAY}.Line12[0].f1_57[0]`],
  "13": [`${PAY}.Line13[0].f1_58[0]`, `${PAY}.Line13[0].f1_59[0]`, `${PAY}.Line13[0].f1_60[0]`],
  "14": [`${PAY}.Line14[0].f1_61[0]`, `${PAY}.Line14[0].f1_62[0]`, `${PAY}.Line14[0].f1_63[0]`],
  "15": [`${PAY}.Line15[0].f1_65[0]`, `${PAY}.Line15[0].f1_66[0]`, `${PAY}.Line15[0].f1_67[0]`],
};

export const FORM_1040X_SETTLEMENT_FIELDS: Readonly<Record<string, string>> = {
  "16": `${P1}.f1_68[0]`,
  "17": `${P1}.f1_69[0]`,
  "18": `${P1}.f1_70[0]`,
  "19": `${P1}.f1_71[0]`,
  "20": `${P1}.f1_72[0]`,
  "21": `${P1}.f1_73[0]`,
  "22": `${P1}.f1_74[0]`,
  "23": `${P1}.f1_76[0]`,
};

export const FORM_1040X_FIELDS = {
  taxYear: `${P1}.f1_01[0]`,
  filingStatusSingle: `${P1}.c1_3[0]`,
  filingStatusMfj: `${P1}.c1_3[1]`,
  filingStatusMfs: `${P1}.c1_3[2]`,
  filingStatusHoh: `${P1}.c1_3[3]`,
  filingStatusQss: `${P1}.c1_3[4]`,
  line6TaxMethod: `${TAX}.Line6[0].Tax[0].f1_36[0]`,
  line15Schedule8812: `${REF}.c1_6[0]`,
  line15Form2439: `${REF}.c1_7[0]`,
  line15Form4136: `${REF}.c1_8[0]`,
  line15Form8863: `${REF}.c1_9[0]`,
  line15Form8885: `${REF}.c1_10[0]`,
  line15Form8962: `${REF}.c1_11[0]`,
  line15OtherCheckbox: `${REF}.c1_12[0]`,
  line15OtherSpecify: `${REF}.f1_64[0]`,
  line23AppliedTaxYear: `${P1}.f1_75[0]`,
  line25ChildrenOriginalCount: `${DEP}.Line25[0].f2_04[0]`,
  line25ChildrenChangeCount: `${DEP}.Line25[0].f2_05[0]`,
  line25ChildrenCorrectedCount: `${DEP}.Line25[0].f2_06[0]`,
  line27OtherOriginalCount: `${DEP}.Line27[0].f2_10[0]`,
  line27OtherChangeCount: `${DEP}.Line27[0].f2_11[0]`,
  line27OtherCorrectedCount: `${DEP}.Line27[0].f2_12[0]`,
  part1MoreThanFourDependents: `${P2}.Dependents_ReadOrder[0].c2_1[0]`,
  part2Explanation: `${P2}.f2_35[0]`,
} as const;

interface Form1040XLine30DependentFields {
  readonly livedWithYouMoreThanHalfYear: string;
  readonly livedInUsMoreThanHalfYear: string;
  readonly fullTimeStudent: string;
  readonly permanentlyDisabled: string;
  readonly childTaxCredit: string;
  readonly creditForOtherDependents: string;
}

export const FORM_1040X_LINE30_CHECKBOXES: readonly Form1040XLine30DependentFields[] = [
  {
    livedWithYouMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent1[0].c2_2[0]`,
    livedInUsMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent1[0].c2_3[0]`,
    fullTimeStudent: `${DEP_TABLE}.Row6[0].Dependent1[0].c2_10[0]`,
    permanentlyDisabled: `${DEP_TABLE}.Row6[0].Dependent1[0].c2_11[0]`,
    childTaxCredit: `${DEP_TABLE}.Row7[0].Dependent1[0].c2_18[0]`,
    creditForOtherDependents: `${DEP_TABLE}.Row7[0].Dependent1[0].c2_18[1]`,
  },
  {
    livedWithYouMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent2[0].c2_4[0]`,
    livedInUsMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent2[0].c2_5[0]`,
    fullTimeStudent: `${DEP_TABLE}.Row6[0].Dependent2[0].c2_12[0]`,
    permanentlyDisabled: `${DEP_TABLE}.Row6[0].Dependent2[0].c2_13[0]`,
    childTaxCredit: `${DEP_TABLE}.Row7[0].Dependent2[0].c2_19[0]`,
    creditForOtherDependents: `${DEP_TABLE}.Row7[0].Dependent2[0].c2_19[1]`,
  },
  {
    livedWithYouMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent3[0].c2_6[0]`,
    livedInUsMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent3[0].c2_7[0]`,
    fullTimeStudent: `${DEP_TABLE}.Row6[0].Dependent3[0].c2_14[0]`,
    permanentlyDisabled: `${DEP_TABLE}.Row6[0].Dependent3[0].c2_15[0]`,
    childTaxCredit: `${DEP_TABLE}.Row7[0].Dependent3[0].c2_20[0]`,
    creditForOtherDependents: `${DEP_TABLE}.Row7[0].Dependent3[0].c2_20[1]`,
  },
  {
    livedWithYouMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent4[0].c2_8[0]`,
    livedInUsMoreThanHalfYear: `${DEP_TABLE}.Row5[0].Dependent4[0].c2_9[0]`,
    fullTimeStudent: `${DEP_TABLE}.Row6[0].Dependent4[0].c2_16[0]`,
    permanentlyDisabled: `${DEP_TABLE}.Row6[0].Dependent4[0].c2_17[0]`,
    childTaxCredit: `${DEP_TABLE}.Row7[0].Dependent4[0].c2_21[0]`,
    creditForOtherDependents: `${DEP_TABLE}.Row7[0].Dependent4[0].c2_21[1]`,
  },
];

export type Form1040XDraftReport = Pick<AmendmentReport, "taxYear" | "filingStatus" | "rows" | "settlement" | "explanation"> &
  Partial<Pick<AmendmentReport, "qualifyingSurvivingSpouse" | "roundingMode" | "taxMethod" | "refundableCredits" | "dependents">>;

function assertSafeAmount(value: number | undefined): number {
  if (value === undefined || !Number.isSafeInteger(value)) throw new Error("Invalid amendment amount.");
  return value;
}

export function formatSignedCount(value: number): string {
  return value < 0 ? `(${Math.abs(value)})` : String(value);
}

export function hasPart1DependentChanges(dependents: Form1040XDraftReport["dependents"]): boolean {
  if (!dependents) return false;
  if (dependents.changed !== undefined) return dependents.changed;
  return dependents.children.changeCount !== 0 || dependents.other.changeCount !== 0;
}

export function mapForm1040XFields(report: Form1040XDraftReport): FormFieldValues {
  const mode = report.roundingMode ?? "wholeDollar";
  const qss = report.filingStatus === "mfj" && report.qualifyingSurvivingSpouse === true;
  const text: Record<string, string> = { [FORM_1040X_FIELDS.taxYear]: String(report.taxYear) };
  const checkboxes: Record<string, boolean> = {
    [FORM_1040X_FIELDS.filingStatusSingle]: report.filingStatus === "single",
    [FORM_1040X_FIELDS.filingStatusMfj]: report.filingStatus === "mfj" && !qss,
    [FORM_1040X_FIELDS.filingStatusMfs]: report.filingStatus === "mfs",
    [FORM_1040X_FIELDS.filingStatusHoh]: report.filingStatus === "hoh",
    [FORM_1040X_FIELDS.filingStatusQss]: qss,
  };

  const remaining = new Set(Object.keys(FORM_1040X_LINE_FIELDS));
  for (const row of report.rows) {
    const fields = FORM_1040X_LINE_FIELDS[row.line];
    if (!fields || !remaining.has(row.line)) throw new Error("Invalid amendment row.");
    remaining.delete(row.line);
    const orig = assertSafeAmount(row.originalCents);
    const change = assertSafeAmount(row.changeCents);
    const corr = assertSafeAmount(row.correctedCents);
    text[fields[0]] = orig < 0 ? formatAdjustment(orig, mode) : formatIrsDollarString(orig, mode);
    text[fields[1]] = formatAdjustment(change, mode);
    text[fields[2]] = corr < 0 ? formatAdjustment(corr, mode) : formatIrsDollarString(corr, mode);
  }
  if (remaining.size > 0) throw new Error("Incomplete amendment rows.");

  if (report.taxMethod) {
    text[FORM_1040X_FIELDS.line6TaxMethod] = report.taxMethod;
  }

  const credits = report.refundableCredits;
  if (credits) {
    checkboxes[FORM_1040X_FIELDS.line15Schedule8812] = credits.schedule8812;
    checkboxes[FORM_1040X_FIELDS.line15Form2439] = credits.form2439;
    checkboxes[FORM_1040X_FIELDS.line15Form4136] = credits.form4136;
    checkboxes[FORM_1040X_FIELDS.line15Form8863] = credits.form8863;
    checkboxes[FORM_1040X_FIELDS.line15Form8885] = credits.form8885;
    checkboxes[FORM_1040X_FIELDS.line15Form8962] = credits.form8962;
    const hasOther = Boolean(credits.other);
    checkboxes[FORM_1040X_FIELDS.line15OtherCheckbox] = hasOther;
    if (credits.other) {
      text[FORM_1040X_FIELDS.line15OtherSpecify] = credits.other;
    }
  }

  for (let n = 16; n <= 23; n++) {
    const key = String(n);
    const value = assertSafeAmount(report.settlement[key]);
    if (n >= 20 && value === 0) continue;
    const field = FORM_1040X_SETTLEMENT_FIELDS[key];
    if (field) {
      text[field] = value < 0 ? formatAdjustment(value, mode) : formatIrsDollarString(value, mode);
    }
  }
  if ((report.settlement["23"] ?? 0) > 0) {
    text[FORM_1040X_FIELDS.line23AppliedTaxYear] = String(report.taxYear + 1);
  }

  const dependents = report.dependents;
  if (dependents && hasPart1DependentChanges(dependents)) {
    if (dependents.children.originalCount > 0 || dependents.children.correctedCount > 0) {
      text[FORM_1040X_FIELDS.line25ChildrenOriginalCount] = String(dependents.children.originalCount);
      text[FORM_1040X_FIELDS.line25ChildrenChangeCount] = formatSignedCount(dependents.children.changeCount);
      text[FORM_1040X_FIELDS.line25ChildrenCorrectedCount] = String(dependents.children.correctedCount);
    }
    if (dependents.other.originalCount > 0 || dependents.other.correctedCount > 0) {
      text[FORM_1040X_FIELDS.line27OtherOriginalCount] = String(dependents.other.originalCount);
      text[FORM_1040X_FIELDS.line27OtherChangeCount] = formatSignedCount(dependents.other.changeCount);
      text[FORM_1040X_FIELDS.line27OtherCorrectedCount] = String(dependents.other.correctedCount);
    }
    checkboxes[FORM_1040X_FIELDS.part1MoreThanFourDependents] = dependents.moreThanFour;
    FORM_1040X_LINE30_CHECKBOXES.forEach((slot, index) => {
      const flags = dependents.line30?.[index];
      checkboxes[slot.livedWithYouMoreThanHalfYear] = flags?.livedWithYouMoreThanHalfYear === true;
      checkboxes[slot.livedInUsMoreThanHalfYear] = flags?.livedInUsMoreThanHalfYear === true;
      checkboxes[slot.fullTimeStudent] = flags?.fullTimeStudent === true;
      checkboxes[slot.permanentlyDisabled] = flags?.permanentlyDisabled === true;
      checkboxes[slot.childTaxCredit] = flags?.childTaxCredit === true;
      checkboxes[slot.creditForOtherDependents] = flags?.creditForOtherDependents === true;
    });
  }

  text[FORM_1040X_FIELDS.part2Explanation] = report.explanation;
  return { text, checkboxes, warnings: [] };
}
