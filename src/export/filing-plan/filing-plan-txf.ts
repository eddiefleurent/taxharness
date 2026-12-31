import { normalizeStatutoryEmployeeW2s, SCHEDULE_E_EXPENSE_KEYS, w2TotalLocalWithheldCents } from "../../tax/core/index.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { miscOwner, taxParamsFor } from "../../tax/core/params.js";
import { ScheduleEPropertyInputSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { normalizeMarketplaceDraft } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import {
  txf1099GStateRefundNotice,
  txfScheduleCAdjustments,
  txfScheduleEWithDepreciation,
  txfTaxableStateRefundCents,
} from "../federal/txf-deductions.js";
import { txfScheduleEEntries } from "../federal/txf-schedule-e.js";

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

function safePositiveCents(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function describeTxfCoverage(input: TaxReturnInputDraft, result?: TaxCalculationResult): TxfCoverage {
  const params = taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true);
  const includesSpouse = params.includesSpouseWages;
  const normalized = normalizeStatutoryEmployeeW2s(input, includesSpouse);
  const includedByOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((form) => form.owner !== "spouse");
  const miscIncluded = (input.form1099Miscs ?? []).filter(
    (f) => includesSpouse || miscOwner(f, { scheduleCOwner: input.scheduleCOwner ?? "primary" }) !== "spouse",
  );

  const includedRawW2s = includedByOwner(input.w2s);
  const includedNormalizedW2s = includedByOwner(normalized.w2s);
  const hasW2 =
    anyAmount(includedNormalizedW2s, [
      "box1WagesCents",
      "box2FedWithheldCents",
      "socialSecurityTaxWithheldCents",
      "box6MedicareWithheldCents",
      "box17StateWithheldCents",
    ]) || includedNormalizedW2s.some((w2) => w2TotalLocalWithheldCents(w2) !== 0);
  const has1099Int = anyAmount(includedByOwner(input.form1099Ints), [
    "box1InterestCents",
    "box2EarlyWithdrawalPenaltyCents",
    "box3UsTreasuryInterestCents",
    "box4FedWithheldCents",
    "box6ForeignTaxPaidCents",
    "box8TaxExemptInterestCents",
    "box9PrivateActivityBondInterestCents",
  ]);
  const includedDivs = includedByOwner(input.form1099Divs);
  const has1099Div = anyAmount(includedDivs, [
    "box1aOrdinaryDividendsCents",
    "box1bQualifiedDividendsCents",
    "box2aCapitalGainDistCents",
    "box2bUnrecap1250GainCents",
    "box2dCollectiblesGainCents",
    "box3NondividendDistributionsCents",
    "box4FedWithheldCents",
    "box7ForeignTaxPaidCents",
    "exemptInterestDividendsCents",
  ]);
  const has8949 = (input.capitalLots ?? []).some((lot) => lot.isMarkToMarket !== true);
  const has1099R = anyAmount(includedByOwner(input.form1099Rs), [
    "box1GrossDistributionCents",
    "box4FedWithheldCents",
    "stateWithheldCents",
  ]);
  const has1099Nec = anyAmount(includedByOwner(input.form1099Necs), ["box1NonemployeeCompensationCents", "box4FedWithheldCents"]);
  const scheduleCAdjustments = txfScheduleCAdjustments(result, includesSpouse);
  const hasScheduleC =
    ((includesSpouse || input.scheduleCOwner !== "spouse") &&
      ((input.scheduleCNetProfitCents ?? 0) !== 0 || (input.scheduleCExpensesCents ?? 0) > 0)) ||
    (includesSpouse && (input.spouseScheduleCNetProfitCents ?? 0) !== 0) ||
    scheduleCAdjustments.primaryExtraCents > 0 ||
    scheduleCAdjustments.spouseExtraCents > 0 ||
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
  const form1098s = input.form1098s ?? [];
  const hasExplicitScheduleA = input.scheduleA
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
  const lumpSumPreserved = !input.scheduleA && safePositiveCents(input.itemizedDeductionsCents) > 0;
  const hasForm1098ScheduleA =
    !lumpSumPreserved &&
    form1098s.some(
      (f) =>
        safePositiveCents(f.box1MortgageInterestCents) > 0 ||
        safePositiveCents(f.box6PointsPaidCents) > 0 ||
        safePositiveCents(f.box10PropertyTaxesCents) > 0,
    );
  const hasScheduleA = hasExplicitScheduleA || hasForm1098ScheduleA;
  const parsedScheduleEProperties = input.scheduleEProperties?.map((prop) => ScheduleEPropertyInputSchema.parse(prop));
  const hydratedScheduleE = (() => {
    if (!(result?.federal.form4562 && result.federal.form4562.scheduleEDepreciationCents > 0)) {
      return { properties: parsedScheduleEProperties, additionalRentalCents: 0 };
    }
    const parsed = TaxReturnInputSchema.safeParse(normalizeMarketplaceDraft(input));
    if (parsed.success) return txfScheduleEWithDepreciation(parsed.data, result);
    const minimal = TaxReturnInputSchema.parse({
      taxYear: input.taxYear,
      filingStatus: input.filingStatus,
      ...(parsedScheduleEProperties !== undefined ? { scheduleEProperties: parsedScheduleEProperties } : {}),
      ...(input.passiveActivities !== undefined ? { passiveActivities: input.passiveActivities } : {}),
    });
    return txfScheduleEWithDepreciation(minimal, result);
  })();
  const scheduleEEntries = txfScheduleEEntries(hydratedScheduleE.properties, result?.federal.roundingMode ?? input.roundingMode ?? "cents");
  const reportableScheduleEAmounts = scheduleEEntries.filter((entry) => !entry.excluded).map((entry) => entry.amounts);
  const hasScheduleE =
    ((input.passiveActivities ?? []).length === 0 && (input.scheduleEOrdinaryIncomeCents ?? 0) !== 0) ||
    anyAmount(reportableScheduleEAmounts, ["rentsCents", "royaltiesCents", ...SCHEDULE_E_EXPENSE_KEYS]);
  const includedK1s = includedByOwner(input.k1s);
  const includedScheduleK1s = includedByOwner(input.scheduleK1s);
  const hasK1 =
    includedK1s.some(
      (k1) =>
        sumSafeCents([
          k1.nonpassiveIncomeCents ?? 0,
          -(k1.nonpassiveLossCents ?? 0),
          -(k1.section179Cents ?? 0),
          k1.passiveIncomeCents ?? 0,
          -(k1.passiveLossCents ?? 0),
        ]) !== 0,
    ) ||
    includedScheduleK1s.some(
      (k1) =>
        (k1.ordinaryBusinessCents ?? 0) !== 0 ||
        (k1.netRentalRealEstateCents ?? 0) !== 0 ||
        (k1.otherNetRentalCents ?? 0) !== 0 ||
        (k1.guaranteedPaymentsCents ?? 0) !== 0 ||
        (k1.otherIncomeLossCents ?? 0) !== 0 ||
        (k1.section179Cents ?? 0) !== 0 ||
        (k1.netShortTermCapitalGainCents ?? 0) !== 0 ||
        (k1.netLongTermCapitalGainCents ?? 0) !== 0,
    ) ||
    (input.k1ShortTermCapitalGainCents ?? 0) !== 0 ||
    (input.k1LongTermCapitalGainCents ?? 0) !== 0;
  const included1099Gs = includedByOwner(input.form1099Gs);
  const raw1099GStateRefundCents = sumSafeCents(included1099Gs.map((form) => Math.max(0, form.box2StateLocalRefundCents ?? 0)));
  const taxable1099GStateRefundCents = txfTaxableStateRefundCents(input, result);
  const has1099G = anyAmount(included1099Gs, ["box1UnemploymentCents", "box4FederalWithholdingCents"]) || taxable1099GStateRefundCents > 0;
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
  const hasForm8606 = result
    ? Boolean(result.federal.form8606 || (includesSpouse && result.federal.spouseForm8606))
    : Boolean(input.form8606 || (includesSpouse && input.spouseForm8606));
  if (has1099R && !hasForm8606) coveredFormStepKeys.push("form-1099-r");
  if (has1099Nec) coveredFormStepKeys.push("form-1099-nec");
  if (has1099Misc) coveredFormStepKeys.push("form-1099-misc");
  if (hasScheduleA) coveredFormStepKeys.push("schedule-a");
  if ((hasScheduleE || hasK1) && (input.passiveActivities?.length ?? 0) === 0 && hydratedScheduleE.additionalRentalCents === 0)
    coveredFormStepKeys.push("schedule-e");

  const manualEntryNotices: string[] = [];
  const movedStatutoryW2Cents = sumSafeCents(
    includedRawW2s.map((w2, index) =>
      w2.box1WagesCents > 0 && includedNormalizedW2s[index]?.box1WagesCents === 0 ? w2.box1WagesCents : 0,
    ),
  );
  if (movedStatutoryW2Cents > 0) {
    manualEntryNotices.push(
      `Statutory employee W-2 Box 1 wages (${formatUsd(movedStatutoryW2Cents)}) are omitted from TXF W-2 wages and reported on Schedule C; verify the W-2 Box 13 statutory employee checkbox and Schedule C statutory employee indicator in desktop tax software.`,
    );
  }
  const divSection199aCents = sumSafeCents(includedDivs.map((form) => Math.max(0, form.section199aDividendsCents ?? 0)));
  if (divSection199aCents > 0) {
    manualEntryNotices.push(
      `1099-DIV Box 5 Section 199A dividends (${formatUsd(divSection199aCents)}) are not supported by TXF V042; enter Box 5 manually in desktop tax software to claim the Section 199A QBI REIT dividend deduction.`,
    );
  }
  const k1ReitDividendsCents = sumSafeCents(includedScheduleK1s.map((k1) => Math.max(0, k1.qbiReitDividendsCents ?? 0)));
  if (k1ReitDividendsCents > 0) {
    manualEntryNotices.push(
      `Schedule K-1 Section 199A qualified REIT dividends (${formatUsd(k1ReitDividendsCents)}) are not supported by TXF V042; enter them manually from Schedule K-1 on Form 8995 / 8995-A in desktop tax software.`,
    );
  }
  const hasK1Qbi =
    includedScheduleK1s.some(
      (k1) =>
        (k1.qbiIncomeCents ?? 0) !== 0 || (k1.qbiW2WagesCents ?? 0) > 0 || (k1.qbiUbiaCents ?? 0) > 0 || (k1.qbiPtpIncomeCents ?? 0) !== 0,
    ) ||
    includedK1s.some(
      (k1) => (k1.qbi?.qbiCents ?? 0) !== 0 || (k1.qbi?.ptpCents ?? 0) !== 0 || (k1.qbiW2WagesCents ?? 0) > 0 || (k1.qbiUbiaCents ?? 0) > 0,
    );
  if (hasK1Qbi) {
    manualEntryNotices.push(
      "Schedule K-1 Section 199A QBI statement items (QBI income, W-2 wages, UBIA, and PTP income) are not supported by TXF V042; enter K-1 Section 199A amounts manually in desktop tax software on Form 8995 / 8995-A.",
    );
  }
  if (has1099R && hasForm8606) {
    manualEntryNotices.push(
      "Form 8606 nondeductible IRA basis modifies per-slip 1099-R taxable amounts beyond TXF codes; complete Form 8606 manually in desktop tax software and verify Form 1040 line 4b.",
    );
  }
  const stateRefundNotice = txf1099GStateRefundNotice(input, raw1099GStateRefundCents, taxable1099GStateRefundCents);
  if (stateRefundNotice) {
    manualEntryNotices.push(stateRefundNotice);
  }
  if (scheduleEEntries.some((entry) => entry.excluded)) {
    manualEntryNotices.push(
      "Schedule E properties excluded under IRC Section 280A (Masters 14-day rule or 0 fair rental days) are omitted from TXF; verify excluded rental activity is not re-entered in desktop tax software.",
    );
  }
  if (scheduleEEntries.some((entry) => !entry.excluded && entry.amounts.section280aApplicable)) {
    manualEntryNotices.push(
      "Schedule E mixed-use vacation home expenses reflect IRC Section 280A(c)(5) day-ratio allocation and gross-rent caps in TXF; verify personal-use days, rental days, and any Section 280A carryover in desktop tax software.",
    );
  }
  if (form1098s.length > 0) {
    const box5PmiCents = sumSafeCents(form1098s.map((f) => safePositiveCents(f.box5MortgageInsurancePremiumsCents)));
    const sumBox2PrincipalCents = sumSafeCents(form1098s.map((f) => safePositiveCents(f.box2OutstandingPrincipalCents)));
    const hasSplitBalance =
      input.scheduleA?.mortgagePreDec2017AverageBalanceCents !== undefined ||
      input.scheduleA?.mortgagePostDec2017AverageBalanceCents !== undefined;
    const explicitBalanceCents = hasSplitBalance
      ? sumSafeCents([
          safePositiveCents(input.scheduleA?.mortgagePreDec2017AverageBalanceCents),
          safePositiveCents(input.scheduleA?.mortgagePostDec2017AverageBalanceCents),
        ])
      : safePositiveCents(input.scheduleA?.mortgageAverageBalanceCents);
    const hasExplicitBalance = hasSplitBalance || explicitBalanceCents > 0;
    const effectiveBalanceCents = hasExplicitBalance ? explicitBalanceCents : sumBox2PrincipalCents;
    const scheduleAResult = result?.federal.scheduleA;
    const debtLimitCents = scheduleAResult?.mortgageDebtLimitCents ?? params.federal.mortgageDebtLimitCents;
    const debtLimitProrated =
      scheduleAResult !== undefined &&
      scheduleAResult.mortgageInterestDisallowedCents > scheduleAResult.mortgageInterestCreditReductionCents;
    const details: string[] = [];
    if (box5PmiCents > 0) {
      details.push(`Box 5 mortgage insurance premiums (${formatUsd(box5PmiCents)})`);
    }
    const balanceLabel = hasExplicitBalance ? "Schedule A average mortgage balance" : "Form 1098 Box 2 outstanding principal";
    if (effectiveBalanceCents > debtLimitCents) {
      const multiFormNote =
        !hasExplicitBalance && form1098s.length > 1 ? " across multiple Forms 1098 (confirm average balance if refinanced)" : "";
      details.push(
        `${balanceLabel} (${formatUsd(effectiveBalanceCents)}) above the ${formatUsd(debtLimitCents)} debt limit${multiFormNote}`,
      );
    } else if (debtLimitProrated) {
      details.push(
        `mortgage interest limited by the ${formatUsd(debtLimitCents)} mortgage debt cap (${balanceLabel} ${formatUsd(effectiveBalanceCents)})`,
      );
    }
    if (details.length > 0) {
      manualEntryNotices.push(
        `Form 1098 includes ${details.join(" and ")}, which TXF V042 N283 does not carry (N283 carries only gross mortgage interest and points); verify mortgage interest limitations and enter Box 2 / Box 5 details manually in desktop tax software.`,
      );
    }
  }

  if (hydratedScheduleE.additionalRentalCents < 0) {
    manualEntryNotices.push(
      `Form 4562 Schedule E depreciation (${formatUsd(Math.abs(hydratedScheduleE.additionalRentalCents))}) could not be attached to a Schedule E rental property in TXF; enter it manually on Schedule E and Form 4562 in desktop tax software.`,
    );
  }
  const hasScheduleCForm4562 = scheduleCAdjustments.primaryDepreciationCents > 0 || scheduleCAdjustments.spouseDepreciationCents > 0;
  const hasScheduleCForm8829 = scheduleCAdjustments.primaryHomeOfficeCents > 0 || scheduleCAdjustments.spouseHomeOfficeCents > 0;
  const hasAttachedScheduleEForm4562 =
    (result?.federal.form4562?.scheduleEDepreciationCents ?? 0) > 0 && hydratedScheduleE.additionalRentalCents === 0;
  if (hasScheduleCForm4562 || hasScheduleCForm8829 || hasAttachedScheduleEForm4562) {
    const parts: string[] = [];
    if (hasScheduleCForm4562 || hasAttachedScheduleEForm4562) parts.push("Form 4562 asset depreciation schedules");
    if (hasScheduleCForm8829) parts.push("Form 8829 home office details");
    const placement =
      hasScheduleCForm4562 || hasScheduleCForm8829
        ? " and review Schedule C Line 13 (depreciation) and Line 30 (home office) placement"
        : "";
    manualEntryNotices.push(
      `TXF carries computed deduction totals only; attach ${parts.join(" and ")}${placement} in desktop tax software.`,
    );
  }
  return { hasRecords: categories.length > 0, categories, formLabels, coveredFormStepKeys, manualEntryNotices };
}
