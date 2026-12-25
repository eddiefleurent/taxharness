import { taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { w2TotalLocalWithheldCents } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import { computeScheduleCBusinessAmounts, type TaxReturnInput } from "../../tax/core/schemas.js";
import { checkEqual, type ExportReconciliationIssue } from "./runtime-reconcile-shared.js";

function actualCode(codeTotals: ReadonlyMap<number, bigint>, code: number): bigint {
  return codeTotals.get(code) ?? 0n;
}

function sumBigInt(values: readonly number[]): bigint {
  return values.reduce((sum, value) => sum + BigInt(value), 0n);
}

function sumNegAbs(values: readonly number[]): bigint {
  return values.reduce((sum, value) => sum - BigInt(Math.abs(value)), 0n);
}

function checkSectionCode(
  issues: ExportReconciliationIssue[],
  codeTotals: ReadonlyMap<number, bigint>,
  txfCode: number,
  expected: bigint,
  issueCode: string,
): void {
  checkEqual(issues, "txf", issueCode, actualCode(codeTotals, txfCode), expected, `N${txfCode}`);
}

function reconcileW2Section(
  input: TaxReturnInput,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const included = includesSpouse ? input.w2s : input.w2s.filter((w) => w.owner !== "spouse");
  const primary = included.filter((w) => w.owner !== "spouse");
  const spouse = included.filter((w) => w.owner === "spouse");
  checkSectionCode(issues, codeTotals, 460, sumBigInt(primary.map((w) => w.box1WagesCents)), "w2_wages_mismatch");
  checkSectionCode(issues, codeTotals, 461, sumNegAbs(primary.map((w) => w.box2FedWithheldCents)), "w2_fed_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 462, sumNegAbs(primary.map((w) => w.socialSecurityTaxWithheldCents)), "w2_ss_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 463, sumNegAbs(primary.map((w) => w2TotalLocalWithheldCents(w))), "w2_local_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 464, sumNegAbs(primary.map((w) => w.box17StateWithheldCents)), "w2_state_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 480, sumNegAbs(primary.map((w) => w.box6MedicareWithheldCents)), "w2_medicare_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 506, sumBigInt(spouse.map((w) => w.box1WagesCents)), "w2_spouse_wages_mismatch");
  checkSectionCode(issues, codeTotals, 507, sumNegAbs(spouse.map((w) => w.box2FedWithheldCents)), "w2_spouse_fed_withheld_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    508,
    sumNegAbs(spouse.map((w) => w.socialSecurityTaxWithheldCents)),
    "w2_spouse_ss_withheld_mismatch",
  );
  checkSectionCode(
    issues,
    codeTotals,
    509,
    sumNegAbs(spouse.map((w) => w2TotalLocalWithheldCents(w))),
    "w2_spouse_local_withheld_mismatch",
  );
  checkSectionCode(
    issues,
    codeTotals,
    510,
    sumNegAbs(spouse.map((w) => w.box6MedicareWithheldCents)),
    "w2_spouse_medicare_withheld_mismatch",
  );
  checkSectionCode(issues, codeTotals, 511, sumNegAbs(spouse.map((w) => w.box17StateWithheldCents)), "w2_spouse_state_withheld_mismatch");
}

function reconcile1099RSection(
  input: TaxReturnInput,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const included = includesSpouse ? input.form1099Rs : input.form1099Rs.filter((f) => f.owner !== "spouse");
  const simple = included.filter((f) => f.iraSepSimple && (f.box7DistributionCode ?? "").toUpperCase().includes("S"));
  const iraSep = included.filter((f) => f.iraSepSimple && !(f.box7DistributionCode ?? "").toUpperCase().includes("S"));
  const pension = included.filter((f) => !f.iraSepSimple);

  checkSectionCode(issues, codeTotals, 623, sumBigInt(simple.map((f) => f.box1GrossDistributionCents)), "f1099r_simple_gross_mismatch");
  checkSectionCode(issues, codeTotals, 624, sumBigInt(simple.map((f) => taxableAmountFor1099R(f))), "f1099r_simple_taxable_mismatch");
  checkSectionCode(issues, codeTotals, 625, sumNegAbs(simple.map((f) => f.box4FedWithheldCents)), "f1099r_simple_fed_withheld_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    626,
    sumNegAbs(simple.map((f) => f.stateWithheldCents ?? 0)),
    "f1099r_simple_state_withheld_mismatch",
  );

  checkSectionCode(issues, codeTotals, 477, sumBigInt(iraSep.map((f) => f.box1GrossDistributionCents)), "f1099r_ira_gross_mismatch");
  checkSectionCode(issues, codeTotals, 478, sumBigInt(iraSep.map((f) => taxableAmountFor1099R(f))), "f1099r_ira_taxable_mismatch");
  checkSectionCode(issues, codeTotals, 532, sumNegAbs(iraSep.map((f) => f.box4FedWithheldCents)), "f1099r_ira_fed_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 533, sumNegAbs(iraSep.map((f) => f.stateWithheldCents ?? 0)), "f1099r_ira_state_withheld_mismatch");

  checkSectionCode(issues, codeTotals, 475, sumBigInt(pension.map((f) => f.box1GrossDistributionCents)), "f1099r_pension_gross_mismatch");
  checkSectionCode(issues, codeTotals, 476, sumBigInt(pension.map((f) => taxableAmountFor1099R(f))), "f1099r_pension_taxable_mismatch");
  checkSectionCode(issues, codeTotals, 529, sumNegAbs(pension.map((f) => f.box4FedWithheldCents)), "f1099r_pension_fed_withheld_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    530,
    sumNegAbs(pension.map((f) => f.stateWithheldCents ?? 0)),
    "f1099r_pension_state_withheld_mismatch",
  );
}

function reconcileOther1099And1098Sections(
  input: TaxReturnInput,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const necs = includesSpouse ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  const miscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const gs = includesSpouse ? input.form1099Gs : input.form1099Gs.filter((f) => f.owner !== "spouse");
  const ssas = input.ssa1099s.filter((f) => includesSpouse || f.recipient !== "spouse");
  const primarySsa = ssas.filter((f) => f.recipient !== "spouse");
  const spouseSsa = ssas.filter((f) => f.recipient === "spouse");
  const form1098Es = includesSpouse ? input.form1098Es : input.form1098Es.filter((f) => f.owner !== "spouse");

  checkSectionCode(issues, codeTotals, 561, sumBigInt(necs.map((f) => f.box1NonemployeeCompensationCents)), "f1099nec_comp_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    558,
    sumNegAbs([...necs.map((f) => f.box4FedWithheldCents), ...miscs.map((f) => f.box4FedWithheldCents)]),
    "f1099_nec_misc_fed_withheld_mismatch",
  );

  checkSectionCode(issues, codeTotals, 479, sumBigInt(gs.map((f) => f.box1UnemploymentCents)), "f1099g_unemployment_mismatch");
  checkSectionCode(issues, codeTotals, 260, sumBigInt(gs.map((f) => f.box2StateLocalRefundCents ?? 0)), "f1099g_state_refund_mismatch");
  checkSectionCode(issues, codeTotals, 606, sumNegAbs(gs.map((f) => f.box4FederalWithholdingCents)), "f1099g_fed_withheld_mismatch");

  checkSectionCode(issues, codeTotals, 555, sumBigInt(miscs.map((f) => f.box1RentsCents)), "f1099misc_rents_mismatch");
  checkSectionCode(issues, codeTotals, 556, sumBigInt(miscs.map((f) => f.box2RoyaltiesCents)), "f1099misc_royalties_mismatch");
  checkSectionCode(issues, codeTotals, 557, sumBigInt(miscs.map((f) => f.box3OtherIncomeCents)), "f1099misc_other_income_mismatch");
  checkSectionCode(issues, codeTotals, 559, sumBigInt(miscs.map((f) => f.box5FishingBoatProceedsCents)), "f1099misc_fishing_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    560,
    sumBigInt(miscs.map((f) => f.box6MedicalHealthCarePaymentsCents)),
    "f1099misc_medical_mismatch",
  );
  checkSectionCode(issues, codeTotals, 674, sumBigInt(miscs.map((f) => f.box8SubstitutePaymentsCents)), "f1099misc_substitute_mismatch");
  checkSectionCode(issues, codeTotals, 563, sumNegAbs(miscs.map((f) => f.stateWithheldCents ?? 0)), "f1099misc_state_withheld_mismatch");

  checkSectionCode(issues, codeTotals, 266, sumBigInt(primarySsa.map((f) => f.box5NetBenefitsCents)), "ssa1099_benefits_mismatch");
  checkSectionCode(issues, codeTotals, 611, sumNegAbs(primarySsa.map((f) => f.box6FederalTaxWithheldCents)), "ssa1099_withheld_mismatch");
  checkSectionCode(issues, codeTotals, 483, sumBigInt(spouseSsa.map((f) => f.box5NetBenefitsCents)), "ssa1099_spouse_benefits_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    612,
    sumNegAbs(spouseSsa.map((f) => f.box6FederalTaxWithheldCents)),
    "ssa1099_spouse_withheld_mismatch",
  );

  checkSectionCode(
    issues,
    codeTotals,
    636,
    sumNegAbs(form1098Es.map((f) => f.box1StudentLoanInterestCents)),
    "f1098e_student_loan_interest_mismatch",
  );
}

function reconcileScheduleASection(
  input: TaxReturnInput,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const a = input.scheduleA;
  checkSectionCode(issues, codeTotals, 273, a ? -BigInt(Math.abs(a.medicalExpensesCents ?? 0)) : 0n, "schedule_a_medical_mismatch");
  checkSectionCode(issues, codeTotals, 275, a ? -BigInt(Math.abs(a.stateAndLocalTaxesCents ?? 0)) : 0n, "schedule_a_salt_mismatch");
  checkSectionCode(issues, codeTotals, 276, a ? -BigInt(Math.abs(a.realEstateTaxesCents ?? 0)) : 0n, "schedule_a_real_estate_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    535,
    a ? -BigInt(Math.abs(a.personalPropertyTaxesCents ?? 0)) : 0n,
    "schedule_a_personal_property_mismatch",
  );
  checkSectionCode(issues, codeTotals, 283, a ? -BigInt(Math.abs(a.mortgageInterestCents)) : 0n, "schedule_a_mortgage_mismatch");
  checkSectionCode(issues, codeTotals, 280, a ? -BigInt(Math.abs(a.charitableCashCents)) : 0n, "schedule_a_charity_cash_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    485,
    a ? -BigInt(Math.abs(a.charitableNonCashCents ?? 0)) : 0n,
    "schedule_a_charity_noncash_mismatch",
  );
}

function reconcileScheduleCSection(
  input: TaxReturnInput,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  let gross293 = 0n;
  let cogs295 = 0n;
  let returns296 = 0n;
  let expenses302 = 0n;
  let otherIncome303 = 0n;

  if (includesSpouse || input.scheduleCOwner !== "spouse") {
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
  for (const business of input.scheduleCBusinesses ?? []) {
    if (business.owner === "spouse" && !includesSpouse) continue;
    const amounts = computeScheduleCBusinessAmounts(business);
    gross293 += BigInt(amounts.grossReceiptsCents);
    returns296 -= BigInt(Math.abs(amounts.returnsAndAllowancesCents));
    cogs295 -= BigInt(Math.abs(amounts.costOfGoodsSoldCents));
    otherIncome303 += BigInt(amounts.otherIncomeCents);
    expenses302 -= BigInt(Math.abs(sumSafeCents([amounts.totalExpensesCents, amounts.homeOfficeCents])));
  }

  checkSectionCode(issues, codeTotals, 293, gross293, "schedule_c_gross_mismatch");
  checkSectionCode(issues, codeTotals, 295, cogs295, "schedule_c_cogs_mismatch");
  checkSectionCode(issues, codeTotals, 296, returns296, "schedule_c_returns_mismatch");
  checkSectionCode(issues, codeTotals, 302, expenses302, "schedule_c_expenses_mismatch");
  checkSectionCode(issues, codeTotals, 303, otherIncome303, "schedule_c_other_income_mismatch");
}

function reconcileScheduleEAndK1Sections(
  input: TaxReturnInput,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const ordinary325 =
    (input.passiveActivities ?? []).length === 0 && input.scheduleEOrdinaryIncomeCents !== 0
      ? BigInt(input.scheduleEOrdinaryIncomeCents)
      : 0n;
  checkSectionCode(issues, codeTotals, 325, ordinary325, "schedule_e_ordinary_mismatch");

  const props = input.scheduleEProperties ?? [];
  checkSectionCode(issues, codeTotals, 326, sumBigInt(props.map((p) => p.rentsReceivedCents)), "schedule_e_rents_mismatch");
  checkSectionCode(issues, codeTotals, 327, sumBigInt(props.map((p) => p.royaltiesReceivedCents)), "schedule_e_royalties_mismatch");
  checkSectionCode(issues, codeTotals, 328, sumNegAbs(props.map((p) => p.advertisingCents)), "schedule_e_advertising_mismatch");
  checkSectionCode(issues, codeTotals, 329, sumNegAbs(props.map((p) => p.autoAndTravelCents)), "schedule_e_auto_travel_mismatch");
  checkSectionCode(issues, codeTotals, 330, sumNegAbs(props.map((p) => p.cleaningAndMaintenanceCents)), "schedule_e_cleaning_mismatch");
  checkSectionCode(issues, codeTotals, 331, sumNegAbs(props.map((p) => p.commissionsCents)), "schedule_e_commissions_mismatch");
  checkSectionCode(issues, codeTotals, 332, sumNegAbs(props.map((p) => p.insuranceCents)), "schedule_e_insurance_mismatch");
  checkSectionCode(issues, codeTotals, 333, sumNegAbs(props.map((p) => p.legalAndProfessionalCents)), "schedule_e_legal_mismatch");
  checkSectionCode(issues, codeTotals, 334, sumNegAbs(props.map((p) => p.mortgageInterestCents)), "schedule_e_mortgage_mismatch");
  checkSectionCode(issues, codeTotals, 335, sumNegAbs(props.map((p) => p.otherInterestCents)), "schedule_e_other_interest_mismatch");
  checkSectionCode(issues, codeTotals, 336, sumNegAbs(props.map((p) => p.repairsCents)), "schedule_e_repairs_mismatch");
  checkSectionCode(issues, codeTotals, 337, sumNegAbs(props.map((p) => p.suppliesCents)), "schedule_e_supplies_mismatch");
  checkSectionCode(issues, codeTotals, 338, sumNegAbs(props.map((p) => p.taxesCents)), "schedule_e_taxes_mismatch");
  checkSectionCode(issues, codeTotals, 339, sumNegAbs(props.map((p) => p.utilitiesCents)), "schedule_e_utilities_mismatch");
  checkSectionCode(
    issues,
    codeTotals,
    341,
    sumNegAbs(props.map((p) => sumSafeCents([p.otherExpensesCents, p.expensesCents]))),
    "schedule_e_other_expenses_mismatch",
  );
  checkSectionCode(issues, codeTotals, 502, sumNegAbs(props.map((p) => p.managementFeesCents)), "schedule_e_management_fees_mismatch");

  const k1Ordinary = sumBigInt(
    (input.k1s ?? []).map((k1) =>
      sumSafeCents([k1.nonpassiveIncomeCents, -k1.nonpassiveLossCents, -k1.section179Cents, k1.passiveIncomeCents, -k1.passiveLossCents]),
    ),
  );
  checkSectionCode(issues, codeTotals, 448, k1Ordinary, "k1_ordinary_income_mismatch");
}

export function reconcileTxfSections(
  input: TaxReturnInput,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  reconcileW2Section(input, includesSpouse, codeTotals, issues);
  reconcile1099RSection(input, includesSpouse, codeTotals, issues);
  reconcileOther1099And1098Sections(input, includesSpouse, codeTotals, issues);
  reconcileScheduleASection(input, codeTotals, issues);
  reconcileScheduleCSection(input, includesSpouse, codeTotals, issues);
  reconcileScheduleEAndK1Sections(input, codeTotals, issues);
}
