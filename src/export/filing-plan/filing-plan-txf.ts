import { SCHEDULE_E_EXPENSE_KEYS } from "../../tax/core/index.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { miscOwner, taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

export type TxfCategoryId =
  | "w2"
  | "form_1099_int"
  | "form_1099_div"
  | "form_8949"
  | "form_1099_r"
  | "form_1099_nec"
  | "schedule_c"
  | "schedule_a"
  | "schedule_e"
  | "k1"
  | "form_1099_g"
  | "form_1099_misc"
  | "ssa_1099"
  | "form_1098_e";

export interface TxfCoverage {
  hasRecords: boolean;
  categories: TxfCategoryId[];
  formLabels: string[];
  coveredFormStepKeys: string[];
  manualEntryNotices: string[];
}

const TXF_CATEGORY_LABELS: Readonly<Record<TxfCategoryId, string>> = {
  w2: "W-2",
  form_1099_int: "1099-INT",
  form_1099_div: "1099-DIV",
  form_8949: "Form 8949",
  form_1099_r: "1099-R",
  form_1099_nec: "1099-NEC",
  schedule_c: "Schedule C",
  schedule_a: "Schedule A",
  schedule_e: "Schedule E",
  k1: "K-1",
  form_1099_g: "1099-G",
  form_1099_misc: "1099-MISC",
  ssa_1099: "SSA-1099",
  form_1098_e: "1098-E",
};

function anyAmount<T extends object>(records: readonly T[], fields: readonly (keyof T)[]): boolean {
  return records.some((record) =>
    fields.some((field) => {
      const value = record[field];
      return typeof value === "number" && value !== 0;
    }),
  );
}

export function describeTxfCoverage(input: TaxReturnInputDraft, result?: TaxCalculationResult): TxfCoverage {
  const includesSpouse = taxParamsFor(
    input.taxYear,
    input.filingStatus ?? "mfj",
    input.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  const includedByOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((form) => form.owner !== "spouse");
  const miscIncluded = (input.form1099Miscs ?? []).filter(
    (f) => includesSpouse || miscOwner(f, { scheduleCOwner: input.scheduleCOwner ?? "primary" }) !== "spouse",
  );

  const hasW2 = anyAmount(includedByOwner(input.w2s), [
    "box1WagesCents",
    "box2FedWithheldCents",
    "socialSecurityTaxWithheldCents",
    "box6MedicareWithheldCents",
    "box17StateWithheldCents",
    "box19NycWithheldCents",
    "box19YonkersWithheldCents",
  ]);
  const has1099Int = anyAmount(includedByOwner(input.form1099Ints), [
    "box1InterestCents",
    "box2EarlyWithdrawalPenaltyCents",
    "box3UsTreasuryInterestCents",
    "box4FedWithheldCents",
    "box6ForeignTaxPaidCents",
    "box8TaxExemptInterestCents",
  ]);
  const includedDivs = includedByOwner(input.form1099Divs);
  const has1099Div = anyAmount(includedDivs, [
    "box1aOrdinaryDividendsCents",
    "box1bQualifiedDividendsCents",
    "box2aCapitalGainDistCents",
    "box2bUnrecap1250GainCents",
    "box2dCollectiblesGainCents",
    "box4FedWithheldCents",
    "box7ForeignTaxPaidCents",
    "exemptInterestDividendsCents",
  ]);
  const has8949 = (input.capitalLots ?? []).some((lot) => lot.isMarkToMarket !== true);
  const has1099R = anyAmount(includedByOwner(input.form1099Rs), [
    "box1GrossDistributionCents",
    "box2aTaxableAmountCents",
    "box4FedWithheldCents",
    "stateWithheldCents",
  ]);
  const has1099Nec = anyAmount(includedByOwner(input.form1099Necs), ["box1NonemployeeCompensationCents", "box4FedWithheldCents"]);
  const hasScheduleC =
    ((includesSpouse || input.scheduleCOwner !== "spouse") &&
      ((input.scheduleCNetProfitCents ?? 0) !== 0 || (input.scheduleCExpensesCents ?? 0) > 0)) ||
    (includesSpouse && (input.spouseScheduleCNetProfitCents ?? 0) !== 0) ||
    anyAmount(includedByOwner(input.scheduleCBusinesses), [
      "grossReceiptsCents",
      "returnsAndAllowancesCents",
      "costOfGoodsSoldCents",
      "otherIncomeCents",
      "advertisingCents",
      "carAndTruckCents",
      "commissionsAndFeesCents",
      "contractLaborCents",
      "depletionCents",
      "depreciationCents",
      "employeeBenefitProgramsCents",
      "insuranceCents",
      "interestMortgageCents",
      "interestOtherCents",
      "legalAndProfessionalCents",
      "officeExpenseCents",
      "pensionAndProfitSharingCents",
      "rentVehiclesMachineryCents",
      "rentOtherPropertyCents",
      "repairsAndMaintenanceCents",
      "suppliesCents",
      "taxesAndLicensesCents",
      "travelCents",
      "deductibleMealsCents",
      "utilitiesCents",
      "wagesCents",
      "energyEfficientBuildingsCents",
      "homeOfficeCents",
    ]) ||
    includedByOwner(input.scheduleCBusinesses).some((b) => (b.otherExpenses ?? []).some((expense) => expense.amountCents !== 0));
  const hasScheduleA = input.scheduleA
    ? anyAmount(
        [input.scheduleA],
        [
          "medicalExpensesCents",
          "stateAndLocalTaxesCents",
          "realEstateTaxesCents",
          "personalPropertyTaxesCents",
          "mortgageInterestCents",
          "charitableCashCents",
          "charitableNonCashCents",
        ],
      )
    : false;
  const hasScheduleE =
    ((input.passiveActivities ?? []).length === 0 && (input.scheduleEOrdinaryIncomeCents ?? 0) !== 0) ||
    anyAmount(input.scheduleEProperties ?? [], [
      "rentsReceivedCents",
      "royaltiesReceivedCents",
      ...SCHEDULE_E_EXPENSE_KEYS,
      "expensesCents",
    ]);
  const hasK1 =
    (input.k1s ?? []).some(
      (k1) =>
        sumSafeCents([
          k1.nonpassiveIncomeCents ?? 0,
          -(k1.nonpassiveLossCents ?? 0),
          -(k1.section179Cents ?? 0),
          k1.passiveIncomeCents ?? 0,
          -(k1.passiveLossCents ?? 0),
        ]) !== 0,
    ) ||
    (input.k1ShortTermCapitalGainCents ?? 0) !== 0 ||
    (input.k1LongTermCapitalGainCents ?? 0) !== 0;
  const has1099G = anyAmount(includedByOwner(input.form1099Gs), [
    "box1UnemploymentCents",
    "box2StateLocalRefundCents",
    "box4FederalWithholdingCents",
  ]);
  const has1099Misc = anyAmount(miscIncluded, [
    "box1RentsCents",
    "box2RoyaltiesCents",
    "box3OtherIncomeCents",
    "box5FishingBoatProceedsCents",
    "box6MedicalHealthCarePaymentsCents",
    "box8SubstitutePaymentsCents",
    "box4FedWithheldCents",
    "stateWithheldCents",
  ]);
  const hasSsa1099 = anyAmount(
    (input.ssa1099s ?? []).filter((f) => includesSpouse || f.recipient !== "spouse"),
    ["box5NetBenefitsCents", "box6FederalTaxWithheldCents"],
  );
  const has1098E = anyAmount(includedByOwner(input.form1098Es), ["box1StudentLoanInterestCents"]);

  const categoryEntries: ReadonlyArray<readonly [TxfCategoryId, boolean]> = [
    ["w2", hasW2],
    ["form_1099_int", has1099Int],
    ["form_1099_div", has1099Div],
    ["form_8949", has8949],
    ["form_1099_r", has1099R],
    ["form_1099_nec", has1099Nec],
    ["schedule_c", hasScheduleC],
    ["schedule_a", hasScheduleA],
    ["schedule_e", hasScheduleE],
    ["k1", hasK1],
    ["form_1099_g", has1099G],
    ["form_1099_misc", has1099Misc],
    ["ssa_1099", hasSsa1099],
    ["form_1098_e", has1098E],
  ];

  const categories = categoryEntries.filter(([, present]) => present).map(([id]) => id);
  const formLabels = categories.map((id) => TXF_CATEGORY_LABELS[id]);

  const coveredFormStepKeys: string[] = [];
  const hasForm8606 = result ? Boolean(result.federal.form8606) : Boolean(input.form8606);
  if (has1099R && !hasForm8606) coveredFormStepKeys.push("form-1099-r");
  if (has1099Nec) coveredFormStepKeys.push("form-1099-nec");
  if (has1099Misc) coveredFormStepKeys.push("form-1099-misc");
  if (hasScheduleA) coveredFormStepKeys.push("schedule-a");
  if ((hasScheduleE || hasK1) && (input.passiveActivities?.length ?? 0) === 0) coveredFormStepKeys.push("schedule-e");

  const manualEntryNotices: string[] = [];
  const section199aCents = sumSafeCents(includedDivs.map((form) => Math.max(0, form.section199aDividendsCents ?? 0)));
  if (section199aCents > 0) {
    manualEntryNotices.push(
      `1099-DIV Box 5 Section 199A dividends (${formatUsd(section199aCents)}) are not supported by TXF V042; enter Box 5 manually in desktop tax software to claim the Section 199A QBI REIT dividend deduction.`,
    );
  }
  if (has1099R && hasForm8606) {
    manualEntryNotices.push(
      "Form 8606 nondeductible IRA basis modifies per-slip 1099-R taxable amounts beyond TXF codes; complete Form 8606 manually in desktop tax software and verify Form 1040 line 4b.",
    );
  }

  return { hasRecords: categories.length > 0, categories, formLabels, coveredFormStepKeys, manualEntryNotices };
}
