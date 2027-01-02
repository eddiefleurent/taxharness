import { taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { w2TotalLocalWithheldCents } from "../../tax/core/index.js";
import { form1099KBusinessCentsForOwner } from "../../tax/core/info-return-totals.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { form1099MiscSeCents } from "../../tax/core/self-employment.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { txfScheduleCAdjustments, txfScheduleEWithDepreciation } from "../federal/txf-deductions.js";
import { txfScheduleCBusinesses } from "../federal/txf-schedule-c.js";
import { txfScheduleEEntries } from "../federal/txf-schedule-e.js";
import { checkEqual, type ExportReconciliationIssue, reconcile1099RAccountBucket, roundCents } from "./runtime-reconcile-shared.js";
import { reconcileScheduleACoverage, reconcileTxfManifestTotals } from "./runtime-reconcile-txf-totals.js";

type SectionCheck = (txfCode: number, expected: bigint, issueCode: string) => void;

const CORE_SUMMARY_CODES = [265, 286, 287, 288, 289, 290, 453, 454, 487, 488, 615, 616, 641, 644, 645, 647, 649, 683] as const;
const SCHEDULE_E_NET_CODES = [325, 326, 327, 328, 329, 330, 331, 332, 333, 334, 335, 336, 337, 338, 339, 340, 341, 502] as const;

function sumBigInt(values: readonly number[]): bigint {
  return values.reduce((sum, value) => sum + BigInt(value), 0n);
}

function sumNegAbs(values: readonly number[]): bigint {
  return values.reduce((sum, value) => sum - BigInt(Math.abs(value)), 0n);
}

function reconcileW2Section(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  check: SectionCheck,
  issues: ExportReconciliationIssue[],
): void {
  const included = includesSpouse ? input.w2s : input.w2s.filter((w) => w.owner !== "spouse");
  const primary = included.filter((w) => w.owner !== "spouse");
  const spouse = included.filter((w) => w.owner === "spouse");
  check(460, sumBigInt(primary.map((w) => w.box1WagesCents)), "w2_wages_mismatch");
  check(461, sumNegAbs(primary.map((w) => w.box2FedWithheldCents)), "w2_fed_withheld_mismatch");
  check(462, sumNegAbs(primary.map((w) => w.socialSecurityTaxWithheldCents)), "w2_ss_withheld_mismatch");
  check(463, sumNegAbs(primary.map((w) => w2TotalLocalWithheldCents(w))), "w2_local_withheld_mismatch");
  check(464, sumNegAbs(primary.map((w) => w.box17StateWithheldCents)), "w2_state_withheld_mismatch");
  check(480, sumNegAbs(primary.map((w) => w.box6MedicareWithheldCents)), "w2_medicare_withheld_mismatch");
  check(506, sumBigInt(spouse.map((w) => w.box1WagesCents)), "w2_spouse_wages_mismatch");
  check(507, sumNegAbs(spouse.map((w) => w.box2FedWithheldCents)), "w2_spouse_fed_withheld_mismatch");
  check(508, sumNegAbs(spouse.map((w) => w.socialSecurityTaxWithheldCents)), "w2_spouse_ss_withheld_mismatch");
  check(509, sumNegAbs(spouse.map((w) => w2TotalLocalWithheldCents(w))), "w2_spouse_local_withheld_mismatch");
  check(510, sumNegAbs(spouse.map((w) => w.box6MedicareWithheldCents)), "w2_spouse_medicare_withheld_mismatch");
  check(511, sumNegAbs(spouse.map((w) => w.box17StateWithheldCents)), "w2_spouse_state_withheld_mismatch");
  const f = result.federal;
  const wholeDollar = f.roundingMode === "wholeDollar";
  const engineW2WagesCents = sumSafeCents([
    f.wagesCents,
    -(f.form2441?.taxableEmployerBenefitsCents ?? 0),
    -(f.form4137?.unreportedTipsIncomeCents ?? 0),
    -(f.form8919?.totalWagesCents ?? 0),
    -(f.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0),
    -(f.clergyTax?.taxableExcessHousingAllowanceCents ?? 0),
  ]);
  const emittedW2Wages = (codeTotals.get(460) ?? 0n) + (codeTotals.get(506) ?? 0n);
  checkEqual(issues, "txf", "w2_wages_total_mismatch", roundCents(emittedW2Wages, wholeDollar), BigInt(engineW2WagesCents), "N460+N506");
}

function reconcile1099RSection(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  check: SectionCheck,
  issues: ExportReconciliationIssue[],
): void {
  const included = includesSpouse ? input.form1099Rs : input.form1099Rs.filter((f) => f.owner !== "spouse");
  const simple = included.filter((f) => reconcile1099RAccountBucket(f) === "simple_ira");
  const iraSep = included.filter((f) => {
    const bucket = reconcile1099RAccountBucket(f);
    return bucket === "roth_ira" || bucket === "traditional_ira";
  });
  const pension = included.filter((f) => reconcile1099RAccountBucket(f) === "non_ira_plan");

  check(623, sumBigInt(simple.map((f) => f.box1GrossDistributionCents)), "f1099r_simple_gross_mismatch");
  check(624, sumBigInt(simple.map((f) => taxableAmountFor1099R(f))), "f1099r_simple_taxable_mismatch");
  check(625, sumNegAbs(simple.map((f) => f.box4FedWithheldCents)), "f1099r_simple_fed_withheld_mismatch");
  check(626, sumNegAbs(simple.map((f) => f.stateWithheldCents ?? 0)), "f1099r_simple_state_withheld_mismatch");

  check(477, sumBigInt(iraSep.map((f) => f.box1GrossDistributionCents)), "f1099r_ira_gross_mismatch");
  check(478, sumBigInt(iraSep.map((f) => taxableAmountFor1099R(f))), "f1099r_ira_taxable_mismatch");
  check(532, sumNegAbs(iraSep.map((f) => f.box4FedWithheldCents)), "f1099r_ira_fed_withheld_mismatch");
  check(533, sumNegAbs(iraSep.map((f) => f.stateWithheldCents ?? 0)), "f1099r_ira_state_withheld_mismatch");

  check(475, sumBigInt(pension.map((f) => f.box1GrossDistributionCents)), "f1099r_pension_gross_mismatch");
  check(476, sumBigInt(pension.map((f) => taxableAmountFor1099R(f))), "f1099r_pension_taxable_mismatch");
  check(529, sumNegAbs(pension.map((f) => f.box4FedWithheldCents)), "f1099r_pension_fed_withheld_mismatch");
  check(530, sumNegAbs(pension.map((f) => f.stateWithheldCents ?? 0)), "f1099r_pension_state_withheld_mismatch");

  const f = result.federal;
  const wholeDollar = f.roundingMode === "wholeDollar";
  const hasForm8606 = Boolean(f.form8606) || Boolean(f.spouseForm8606);
  if (!hasForm8606) {
    const iraTaxable = (codeTotals.get(624) ?? 0n) + (codeTotals.get(478) ?? 0n);
    const pensionTaxable = codeTotals.get(476) ?? 0n;
    const qcdExcluded = BigInt(f.individualBreaks?.qcd?.excludedQcdCents ?? 0);
    const publicSafetyExcluded = BigInt(f.publicSafety402l?.totalExcludedCents ?? 0);
    const disasterDeferred = BigInt(f.form5329?.totalDisasterDeferredIncomeCents ?? 0);
    const preDisaster = roundCents(iraTaxable, wholeDollar) + roundCents(pensionTaxable, wholeDollar) - qcdExcluded - publicSafetyExcluded;
    const adjustedTaxable = (preDisaster > 0n ? preDisaster : 0n) - disasterDeferred;
    checkEqual(issues, "txf", "f1099r_taxable_total_mismatch", adjustedTaxable, BigInt(f.taxableIraAndPensionCents), "N476+N478+N624");
  }
}

function reconcileOther1099And1098Sections(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  check: SectionCheck,
): void {
  const necs = includesSpouse ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  const miscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const gs = includesSpouse ? input.form1099Gs : input.form1099Gs.filter((f) => f.owner !== "spouse");
  const ssas = input.ssa1099s.filter((f) => includesSpouse || f.recipient !== "spouse");
  const primarySsa = ssas.filter((f) => f.recipient !== "spouse");
  const spouseSsa = ssas.filter((f) => f.recipient === "spouse");
  const form1098Es = includesSpouse ? input.form1098Es : input.form1098Es.filter((f) => f.owner !== "spouse");

  check(561, sumBigInt(necs.map((f) => f.box1NonemployeeCompensationCents)), "f1099nec_comp_mismatch");
  check(
    558,
    sumNegAbs([...necs.map((f) => f.box4FedWithheldCents), ...miscs.map((f) => f.box4FedWithheldCents)]),
    "f1099_nec_misc_fed_withheld_mismatch",
  );

  check(479, sumBigInt(gs.map((f) => f.box1UnemploymentCents)), "f1099g_unemployment_mismatch");
  check(260, BigInt(result.federal.taxableStateTaxRefundCents ?? 0), "f1099g_state_refund_mismatch");
  check(606, sumNegAbs(gs.map((f) => f.box4FederalWithholdingCents)), "f1099g_fed_withheld_mismatch");

  check(555, sumBigInt(miscs.map((f) => f.box1RentsCents)), "f1099misc_rents_mismatch");
  check(556, sumBigInt(miscs.map((f) => f.box2RoyaltiesCents)), "f1099misc_royalties_mismatch");
  check(557, sumBigInt(miscs.map((f) => f.box3OtherIncomeCents)), "f1099misc_other_income_mismatch");
  check(559, sumBigInt(miscs.map((f) => f.box5FishingBoatProceedsCents)), "f1099misc_fishing_mismatch");
  check(560, sumBigInt(miscs.map((f) => f.box6MedicalHealthCarePaymentsCents)), "f1099misc_medical_mismatch");
  check(674, sumBigInt(miscs.map((f) => f.box8SubstitutePaymentsCents)), "f1099misc_substitute_mismatch");
  check(563, sumNegAbs(miscs.map((f) => f.stateWithheldCents ?? 0)), "f1099misc_state_withheld_mismatch");

  check(266, sumBigInt(primarySsa.map((f) => f.box5NetBenefitsCents)), "ssa1099_benefits_mismatch");
  check(611, sumNegAbs(primarySsa.map((f) => f.box6FederalTaxWithheldCents)), "ssa1099_withheld_mismatch");
  check(483, sumBigInt(spouseSsa.map((f) => f.box5NetBenefitsCents)), "ssa1099_spouse_benefits_mismatch");
  check(612, sumNegAbs(spouseSsa.map((f) => f.box6FederalTaxWithheldCents)), "ssa1099_spouse_withheld_mismatch");

  check(636, sumNegAbs(form1098Es.map((f) => f.box1StudentLoanInterestCents)), "f1098e_student_loan_interest_mismatch");
}

function reconcileScheduleASection(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  codeTotals: ReadonlyMap<number, bigint>,
  check: SectionCheck,
  issues: ExportReconciliationIssue[],
): void {
  const a = input.scheduleA;
  check(273, a ? -BigInt(Math.abs(a.medicalExpensesCents ?? 0)) : 0n, "schedule_a_medical_mismatch");
  check(275, a ? -BigInt(Math.abs(a.stateAndLocalTaxesCents ?? 0)) : 0n, "schedule_a_salt_mismatch");
  check(276, a ? -BigInt(Math.abs(a.realEstateTaxesCents ?? 0)) : 0n, "schedule_a_real_estate_mismatch");
  check(535, a ? -BigInt(Math.abs(a.personalPropertyTaxesCents ?? 0)) : 0n, "schedule_a_personal_property_mismatch");
  check(283, a ? -BigInt(Math.abs(a.mortgageInterestCents)) : 0n, "schedule_a_mortgage_mismatch");
  check(280, a ? -BigInt(Math.abs(a.charitableCashCents)) : 0n, "schedule_a_charity_cash_mismatch");
  check(485, a ? -BigInt(Math.abs(a.charitableNonCashCents ?? 0)) : 0n, "schedule_a_charity_noncash_mismatch");
  reconcileScheduleACoverage(input, result, codeTotals, issues);
}

function reconcileScheduleCSection(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  check: SectionCheck,
  issues: ExportReconciliationIssue[],
): void {
  let gross293 = 0n;
  let cogs295 = 0n;
  let returns296 = 0n;
  let expenses302 = 0n;
  let otherIncome303 = 0n;

  const block1Included = includesSpouse || input.scheduleCOwner !== "spouse";
  if (block1Included) {
    const preExpense = input.scheduleCNetProfitCents;
    gross293 += BigInt(Math.max(preExpense, 0));
    const expenses = sumSafeCents([input.scheduleCExpensesCents, Math.max(-preExpense, 0)]);
    expenses302 -= BigInt(Math.abs(expenses));
  }
  if (includesSpouse && input.spouseScheduleCNetProfitCents !== 0) {
    if (input.spouseScheduleCNetProfitCents > 0) {
      gross293 += BigInt(input.spouseScheduleCNetProfitCents);
    } else {
      expenses302 -= BigInt(Math.abs(input.spouseScheduleCNetProfitCents));
    }
  }
  const mode = result.federal.roundingMode;
  for (const entry of txfScheduleCBusinesses(input, includesSpouse, mode, result)) {
    const amounts = entry.resolved.amounts;
    gross293 += BigInt(amounts.grossReceiptsCents);
    returns296 -= BigInt(Math.abs(amounts.returnsAndAllowancesCents));
    cogs295 -= BigInt(Math.abs(amounts.costOfGoodsSoldCents));
    otherIncome303 += BigInt(amounts.otherIncomeCents);
    expenses302 -= BigInt(Math.abs(entry.baseExpenseTotalCents));
  }
  const adjustments = txfScheduleCAdjustments(result, includesSpouse);
  expenses302 -= BigInt(adjustments.primaryExtraCents) + BigInt(adjustments.spouseExtraCents);

  check(293, gross293, "schedule_c_gross_mismatch");
  check(295, cogs295, "schedule_c_cogs_mismatch");
  check(296, returns296, "schedule_c_returns_mismatch");
  check(302, expenses302, "schedule_c_expenses_mismatch");
  check(303, otherIncome303, "schedule_c_other_income_mismatch");

  const math = makeLineMath(mode);
  const includedNecs = includesSpouse ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  const primaryNecCents = math.line(
    sumSafeCents(includedNecs.filter((f) => f.owner === "primary").map((f) => f.box1NonemployeeCompensationCents)),
  );
  const spouseNecCents = includesSpouse
    ? math.line(sumSafeCents(includedNecs.filter((f) => f.owner === "spouse").map((f) => f.box1NonemployeeCompensationCents)))
    : 0;
  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const primaryMiscSeCents = math.line(
    sumSafeCents(includedMiscs.filter((f) => miscOwner(f, input) === "primary").map(form1099MiscSeCents)),
  );
  const spouseMiscSeCents = includesSpouse
    ? math.line(sumSafeCents(includedMiscs.filter((f) => miscOwner(f, input) === "spouse").map(form1099MiscSeCents)))
    : 0;
  const primaryKCents = math.line(form1099KBusinessCentsForOwner(input, "primary"));
  const spouseKCents = includesSpouse ? math.line(form1099KBusinessCentsForOwner(input, "spouse")) : 0;
  const standaloneWorkingNetCents = sumSafeCents(
    (result.federal.oilGasBreaks?.properties ?? [])
      .filter((p) => p.source === "standalone" && p.nonpassiveWorkingInterest)
      .map((p) => p.netOilGasIncomeCents),
  );
  const nonScheduleCTxfSeNet = BigInt(
    sumSafeCents([
      primaryNecCents,
      spouseNecCents,
      primaryMiscSeCents,
      spouseMiscSeCents,
      primaryKCents,
      spouseKCents,
      standaloneWorkingNetCents,
    ]),
  );
  const rawScalarNet = sumSafeCents([
    block1Included ? input.scheduleCNetProfitCents : 0,
    block1Included ? -input.scheduleCExpensesCents : 0,
    includesSpouse ? input.spouseScheduleCNetProfitCents : 0,
  ]);
  const engineScalarNet = sumSafeCents([
    block1Included ? math.line(input.scheduleCNetProfitCents) : 0,
    block1Included ? -math.line(input.scheduleCExpensesCents) : 0,
    includesSpouse ? math.line(input.spouseScheduleCNetProfitCents) : 0,
  ]);
  const scalarRoundingDelta = BigInt(engineScalarNet) - BigInt(rawScalarNet);
  const emittedScheduleCNet =
    (codeTotals.get(293) ?? 0n) +
    (codeTotals.get(303) ?? 0n) +
    (codeTotals.get(295) ?? 0n) +
    (codeTotals.get(296) ?? 0n) +
    (codeTotals.get(302) ?? 0n);
  checkEqual(
    issues,
    "txf",
    "schedule_c_net_profit_mismatch",
    emittedScheduleCNet + nonScheduleCTxfSeNet + scalarRoundingDelta,
    BigInt(result.federal.scheduleCNetProfitCents),
    "N293+N303+N295+N296+N302",
  );
}

function reconcileScheduleEAndK1Sections(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  check: SectionCheck,
  issues: ExportReconciliationIssue[],
): void {
  const ordinary325 =
    (input.passiveActivities ?? []).length === 0 && input.scheduleEOrdinaryIncomeCents !== 0
      ? BigInt(input.scheduleEOrdinaryIncomeCents)
      : 0n;
  check(325, ordinary325, "schedule_e_ordinary_mismatch");

  const { properties: hydratedScheduleEProperties } = txfScheduleEWithDepreciation(input, result);
  const amounts = txfScheduleEEntries(hydratedScheduleEProperties, result.federal.roundingMode)
    .filter((entry) => !entry.excluded)
    .map((entry) => entry.amounts);
  check(326, sumBigInt(amounts.map((a) => a.rentsCents)), "schedule_e_rents_mismatch");
  check(327, sumBigInt(amounts.map((a) => a.royaltiesCents)), "schedule_e_royalties_mismatch");
  check(328, sumNegAbs(amounts.map((a) => a.advertisingCents)), "schedule_e_advertising_mismatch");
  check(329, sumNegAbs(amounts.map((a) => a.autoAndTravelCents)), "schedule_e_auto_travel_mismatch");
  check(330, sumNegAbs(amounts.map((a) => a.cleaningAndMaintenanceCents)), "schedule_e_cleaning_mismatch");
  check(331, sumNegAbs(amounts.map((a) => a.commissionsCents)), "schedule_e_commissions_mismatch");
  check(332, sumNegAbs(amounts.map((a) => a.insuranceCents)), "schedule_e_insurance_mismatch");
  check(333, sumNegAbs(amounts.map((a) => a.legalAndProfessionalCents)), "schedule_e_legal_mismatch");
  check(334, sumNegAbs(amounts.map((a) => a.mortgageInterestCents)), "schedule_e_mortgage_mismatch");
  check(335, sumNegAbs(amounts.map((a) => a.otherInterestCents)), "schedule_e_other_interest_mismatch");
  check(336, sumNegAbs(amounts.map((a) => a.repairsCents)), "schedule_e_repairs_mismatch");
  check(337, sumNegAbs(amounts.map((a) => a.suppliesCents)), "schedule_e_supplies_mismatch");
  check(338, sumNegAbs(amounts.map((a) => a.taxesCents)), "schedule_e_taxes_mismatch");
  check(339, sumNegAbs(amounts.map((a) => a.utilitiesCents)), "schedule_e_utilities_mismatch");
  check(340, sumNegAbs(amounts.map((a) => a.depreciationCents)), "depreciation_mismatch");
  check(341, sumNegAbs(amounts.map((a) => a.otherExpensesCents)), "schedule_e_other_expenses_mismatch");
  check(502, sumNegAbs(amounts.map((a) => a.managementFeesCents)), "schedule_e_management_fees_mismatch");
  if ((input.scheduleEProperties ?? []).length > 0 && amounts.length === 0 && input.scheduleEOrdinaryIncomeCents === 0) {
    const emittedScheduleENet = SCHEDULE_E_NET_CODES.reduce((sum, code) => sum + (codeTotals.get(code) ?? 0n), 0n);
    checkEqual(issues, "txf", "schedule_e_excluded_net_mismatch", emittedScheduleENet, 0n, "schedule_e_net");
  }

  const includedK1s = includesSpouse ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse");
  const k1Ordinary = sumBigInt(
    includedK1s.map((k1) =>
      sumSafeCents([k1.nonpassiveIncomeCents, -k1.nonpassiveLossCents, -k1.section179Cents, k1.passiveIncomeCents, -k1.passiveLossCents]),
    ),
  );
  check(448, k1Ordinary, "k1_ordinary_income_mismatch");
}

export function reconcileTxfSections(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const checkedCodes = new Set<number>(CORE_SUMMARY_CODES);
  const check: SectionCheck = (txfCode, expected, issueCode) => {
    checkedCodes.add(txfCode);
    checkEqual(issues, "txf", issueCode, codeTotals.get(txfCode) ?? 0n, expected, `N${txfCode}`);
  };
  reconcileW2Section(input, result, includesSpouse, codeTotals, check, issues);
  reconcile1099RSection(input, result, includesSpouse, codeTotals, check, issues);
  reconcileOther1099And1098Sections(input, result, includesSpouse, check);
  reconcileScheduleASection(input, result, codeTotals, check, issues);
  reconcileScheduleCSection(input, result, includesSpouse, codeTotals, check, issues);
  reconcileScheduleEAndK1Sections(input, result, includesSpouse, codeTotals, check, issues);
  reconcileTxfManifestTotals(input, result, includesSpouse, codeTotals, issues);
  for (const code of codeTotals.keys()) {
    if (!checkedCodes.has(code)) issues.push({ scope: "txf", code: "unexpected_txf_code", field: `N${code}` });
  }
}
