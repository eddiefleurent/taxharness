import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form1040LineLabels } from "../../tax/index.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { SCHEDULE_1_FIELDS, type Schedule1FieldMap } from "../federal/f1040s1-fields.js";
import { SCHEDULE_1_2026_FIELDS } from "../federal/f1040s1-fields-2026.js";
import type { SupportingIrsFormKey } from "../federal/supporting-forms.js";
import type { FormFieldValues } from "../field-format.js";

export const GUARDED_SCHEDULE_KEYS = [
  "Form 1040::Sch 1 L8a",
  "Form 1040::Sch 1 L8e",
  "Form 1040::Sch 1 L8p",
  "Form 1040::Sch 1 L8z",
  "Form 1040::Sch 1 L13",
  "Form 1040::Sch 2 L4",
  "Form 1040::Sch 2 L5",
  "Form 1040::Sch 2 L6",
  "Form 1040::Sch 2 L8",
  "Form 1040::Sch 2 L9",
  "Form 1040::Sch 2 L11",
  "Form 1040::Sch 2 L12",
  "Form 1040::Sch 2 L13",
  "Form 1040::Sch 2 L16a",
  "Form 1040::Sch 2 L16b",
  "Form 1040::Sch 2 L17a",
  "Form 1040::Sch 2 L17b",
  "Form 1040::Sch 2 L17c",
  "Form 1040::Sch 2 L18",
  "Form 1040::23",
  "Form 8889::17b (Sch 2 L17c)",
  "Form 8889::21 (Sch 2 L17d)",
  "Form 8889::17b (Sch 2 L13c)",
  "Form 8889::21 (Sch 2 L13d)",
  "Form 5329::Sch 2 L8",
  "Form 5329::Sch 2 L5 / L18",
] as const;

type SupportingScheduleForms = Partial<Record<SupportingIrsFormKey, FormFieldValues | readonly FormFieldValues[]>>;

type CompareScheduleField = (form: FormFieldValues, field: string, transferCents: number, code: string, label: string) => void;

function isFormFieldValues(entry: FormFieldValues | readonly FormFieldValues[]): entry is FormFieldValues {
  return "text" in entry;
}

function primaryForm(forms: SupportingScheduleForms, key: "f1040s1" | "f1040s2" | "f1040s3"): FormFieldValues | undefined {
  const entry = forms[key];
  if (!entry) return undefined;
  return isFormFieldValues(entry) ? entry : entry[0];
}

export function reconcileTransferSheetAgainstSchedules(
  result: TaxCalculationResult,
  byFormLine: ReadonlyMap<string, number>,
  supportingForms: SupportingScheduleForms,
  compare: CompareScheduleField,
): void {
  const f = result.federal;
  const f1040Lines = form1040LineLabels(f.taxYear);
  const yearSupporting = acroFormYearPipeline(f.taxYear).supportingReconcile;
  const get = (key: string) => byFormLine.get(key) ?? 0;

  const s1 = primaryForm(supportingForms, "f1040s1");
  if (s1) {
    const s1Fields: Schedule1FieldMap = f.taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;
    const s1Checks: ReadonlyArray<[string, number, string]> = [
      [s1Fields.line1TaxableStateTaxRefunds, get("Form 1040::Sch 1 L1"), "Form 1040::Sch 1 L1"],
      [s1Fields.line3BusinessIncome, get("Form 1040::Sch 1 L3"), "Form 1040::Sch 1 L3"],
      [s1Fields.line4OtherGainsLosses, get("Form 1040::Sch 1 L4"), "Form 1040::Sch 1 L4"],
      [s1Fields.line5RentalIncome, get("Form 1040::Sch 1 L5"), "Form 1040::Sch 1 L5"],
      [s1Fields.line6FarmIncome, get("Form 1040::Sch 1 L6"), "Form 1040::Sch 1 L6"],
      [s1Fields.line7Unemployment, get("Form 1040::Sch 1 L7"), "Form 1040::Sch 1 L7"],
      [s1Fields.line8aNetOperatingLoss, Math.abs(get("Form 1040::Sch 1 L8a")), "Form 1040::Sch 1 L8a"],
      [s1Fields.line8bGambling, get("Form 1040::Sch 1 L8b"), "Form 1040::Sch 1 L8b"],
      [s1Fields.line8dForeignEarnedIncomeExclusion, get("Form 1040::Sch 1 L8d"), "Form 1040::Sch 1 L8d"],
      [s1Fields.line8eForm8853, get("Form 1040::Sch 1 L8e"), "Form 1040::Sch 1 L8e"],
      [s1Fields.line8fForm8889, sumSafeCents([get("Form 8889::16 (Sch 1 L8f)"), get("Form 8889::20 (Sch 1 L8f)")]), "Form 8889::Sch 1 L8f"],
      [s1Fields.line8gAlaskaDividends, get("Form 1040::Sch 1 L8g"), "Form 1040::Sch 1 L8g"],
      [s1Fields.line8pExcessBusinessLoss, get("Form 1040::Sch 1 L8p"), "Form 1040::Sch 1 L8p"],
      [s1Fields.line8zOtherIncome, get("Form 1040::Sch 1 L8z"), "Form 1040::Sch 1 L8z"],
      [s1Fields.line11EducatorExpenses, get("Form 1040::Sch 1 L11"), "Form 1040::Sch 1 L11"],
      [s1Fields.line12Form2106, get("Form 1040::Sch 1 L12"), "Form 1040::Sch 1 L12"],
      [s1Fields.line13HsaDeduction, get("Form 1040::Sch 1 L13"), "Form 1040::Sch 1 L13"],
      [s1Fields.line13HsaDeduction, get("Form 8889::13 (Sch 1 L13)"), "Form 8889::13 (Sch 1 L13)"],
      [s1Fields.line14MovingExpenses, get("Form 1040::Sch 1 L14"), "Form 1040::Sch 1 L14"],
      [s1Fields.line15HalfSeTax, get("Form 1040::Sch 1 L15"), "Form 1040::Sch 1 L15"],
      [s1Fields.line16SeRetirement, get("Form 1040::Sch 1 L16"), "Form 1040::Sch 1 L16"],
      [s1Fields.line17SeHealthInsurance, get("Form 1040::Sch 1 L17"), "Form 1040::Sch 1 L17"],
      [s1Fields.line18EarlyWithdrawalPenalty, get("Form 1040::Sch 1 L18"), "Form 1040::Sch 1 L18"],
      [s1Fields.line20IraDeduction, get("Form 1040::Sch 1 L20"), "Form 1040::Sch 1 L20"],
      [s1Fields.line21StudentLoanInterest, get("Form 1040::Sch 1 L21"), "Form 1040::Sch 1 L21"],
      [s1Fields.line24fSection501c18d, get("Form 1040::Sch 1 L24f"), "Form 1040::Sch 1 L24f"],
      [s1Fields.line24hDiscriminationLegalFees, get("Form 1040::Sch 1 L24h"), "Form 1040::Sch 1 L24h"],
      [s1Fields.line24iWhistleblowerLegalFees, get("Form 1040::Sch 1 L24i"), "Form 1040::Sch 1 L24i"],
      [s1Fields.line24jForeignHousingDeduction, get("Form 1040::Sch 1 L24j"), "Form 1040::Sch 1 L24j"],
      [s1Fields.line24zOtherAdjustments, get("Form 1040::Sch 1 L24z"), "Form 1040::Sch 1 L24z"],
      [s1Fields.line26Adjustments, get("Form 1040::10"), "Form 1040::10"],
    ];
    for (const [field, amount, label] of s1Checks) compare(s1, field, amount, "schedule_1_acroform_mismatch", label);
  }

  const s2 = primaryForm(supportingForms, "f1040s2");
  if (s2) {
    const s2Year = yearSupporting.f1040s2;
    const amtKey = `Form 6251::11 (Sch 2 L${f1040Lines.schedule2Amt})`;
    const commonChecks: ReadonlyArray<[string, number, string]> = [
      [s2Year.fields.line1aExcessAptc, get("Form 1040::Sch 2 L1a"), "Form 1040::Sch 2 L1a"],
      [s2Year.fields.line2Amt, get(amtKey), amtKey],
      [s2Year.fields.line4SelfEmploymentTax, get("Form 1040::Sch 2 L4"), "Form 1040::Sch 2 L4"],
      [s2Year.fields.line21TotalOtherTaxes, get("Form 1040::23"), "Form 1040::23"],
    ];
    for (const [field, amount, label] of commonChecks) compare(s2, field, amount, "schedule_2_acroform_mismatch", label);
    if (s2Year.layout === "2026") {
      const F = s2Year.fields;
      const checks2026: ReadonlyArray<[string, number, string]> = [
        [F.line5AdditionalRetirementTax, get("Form 1040::Sch 2 L5"), "Form 1040::Sch 2 L5"],
        [F.line6NetInvestmentIncomeTax, get("Form 1040::Sch 2 L6"), "Form 1040::Sch 2 L6"],
        [F.line11AdditionalMedicareSeTax, get("Form 1040::Sch 2 L11"), "Form 1040::Sch 2 L11"],
        [F.line13cHsaDistributionTax, get("Form 8889::17b (Sch 2 L13c)"), "Form 8889::17b (Sch 2 L13c)"],
        [F.line13dHsaEligibilityTax, get("Form 8889::21 (Sch 2 L13d)"), "Form 8889::21 (Sch 2 L13d)"],
        [F.line16aForm4137Tax, get("Form 1040::Sch 2 L16a"), "Form 1040::Sch 2 L16a"],
        [F.line16bForm8919Tax, get("Form 1040::Sch 2 L16b"), "Form 1040::Sch 2 L16b"],
        [F.line17aHouseholdEmploymentTaxes, get("Form 1040::Sch 2 L17a"), "Form 1040::Sch 2 L17a"],
        [F.line17bAdditionalMedicareWageTax, get("Form 1040::Sch 2 L17b"), "Form 1040::Sch 2 L17b"],
        [F.line17cUncollectedFicaTax, get("Form 1040::Sch 2 L17c"), "Form 1040::Sch 2 L17c"],
        [F.line18ExcessContributionsTax, get("Form 1040::Sch 2 L18"), "Form 1040::Sch 2 L18"],
      ];
      for (const [field, amount, label] of checks2026) compare(s2, field, amount, "schedule_2_acroform_mismatch", label);
    } else {
      const F = s2Year.fields;
      const checks2025: ReadonlyArray<[string, number, string]> = [
        [F.line5Form4137Tax, get("Form 1040::Sch 2 L5"), "Form 1040::Sch 2 L5"],
        [F.line6Form8919Tax, get("Form 1040::Sch 2 L6"), "Form 1040::Sch 2 L6"],
        [F.line8AdditionalRetirementTax, get("Form 1040::Sch 2 L8"), "Form 1040::Sch 2 L8"],
        [F.line9HouseholdEmploymentTaxes, get("Form 1040::Sch 2 L9"), "Form 1040::Sch 2 L9"],
        [F.line11AdditionalMedicareTax, get("Form 1040::Sch 2 L11"), "Form 1040::Sch 2 L11"],
        [F.line12NetInvestmentIncomeTax, get("Form 1040::Sch 2 L12"), "Form 1040::Sch 2 L12"],
        [F.line13UncollectedFicaTax, get("Form 1040::Sch 2 L13"), "Form 1040::Sch 2 L13"],
        [F.line17cHsaDistributionTax, get("Form 8889::17b (Sch 2 L17c)"), "Form 8889::17b (Sch 2 L17c)"],
        [F.line17dHsaEligibilityTax, get("Form 8889::21 (Sch 2 L17d)"), "Form 8889::21 (Sch 2 L17d)"],
      ];
      for (const [field, amount, label] of checks2025) compare(s2, field, amount, "schedule_2_acroform_mismatch", label);
    }
  }

  const s3 = primaryForm(supportingForms, "f1040s3");
  if (s3) {
    const s3Fields = yearSupporting.f1040s3;
    const s3Checks: ReadonlyArray<readonly [string, number, string]> = [
      [s3Fields.line1ForeignTaxCredit, get("Form 1040::Sch 3 L1"), "Form 1040::Sch 3 L1"],
      [s3Fields.line2DependentCareCredit, get("Form 2441::11 (Sch 3 L2)"), "Form 2441::11 (Sch 3 L2)"],
      [s3Fields.line3EducationCredit, get("Form 8863::19 (Sch 3 L3)"), "Form 8863::19 (Sch 3 L3)"],
      [s3Fields.line4RetirementSavingsCredit, get("Form 8880::12 (Sch 3 L4)"), "Form 8880::12 (Sch 3 L4)"],
      [s3Fields.line5aResidentialCleanEnergyCredit, get("Form 1040::Sch 3 L5a"), "Form 1040::Sch 3 L5a"],
      ...(s3Fields.line5bEnergyEfficientHomeImprovementCredit
        ? ([[s3Fields.line5bEnergyEfficientHomeImprovementCredit, get("Form 1040::Sch 3 L5b"), "Form 1040::Sch 3 L5b"]] as const)
        : []),
      [s3Fields.line6bPriorYearMinimumTaxCredit, get("Form 8801::25 (Sch 3 L6b)"), "Form 8801::25 (Sch 3 L6b)"],
      [s3Fields.line6cAdoptionCredit, get("Form 8839::18a (Sch 3 L6c)"), "Form 8839::18a (Sch 3 L6c)"],
      [s3Fields.line6dScheduleRCredit, get("Schedule R::(Sch 3 L6d)"), "Schedule R::(Sch 3 L6d)"],
      [s3Fields.line6gMortgageInterestCredit, get("Form 1040::Sch 3 L6g"), "Form 1040::Sch 3 L6g"],
      [s3Fields.line8NonrefundableCredits, get("Form 1040::20"), "Form 1040::20"],
      [s3Fields.line9NetPremiumTaxCredit, get("Form 8962::26 (Sch 3 L9)"), "Form 8962::26 (Sch 3 L9)"],
      [s3Fields.line11ExcessSocialSecurity, get("Form 1040::Sch 3 L11"), "Form 1040::Sch 3 L11"],
      [s3Fields.line13bSection1341Credit, get("Form 1040::Sch 3 L13b"), "Form 1040::Sch 3 L13b"],
      [s3Fields.line15OtherPayments, get("Form 1040::31"), "Form 1040::31"],
    ];
    for (const [field, amount, label] of s3Checks) compare(s3, field, amount, "schedule_3_acroform_mismatch", label);
  }
}
