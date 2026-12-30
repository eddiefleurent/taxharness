import { z } from "zod";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import { rentalInputs } from "./activities.js";
import { businessInputs } from "./business.js";
import * as familyHelpers from "./family.js";
import { Fields } from "./fields.js";
import { applyHsaDistributions, hsaDistributionHints, hsaInputs } from "./hsa.js";
import { additionalIncome, adjustmentsToIncome, k1TaxExemptInterest, nonPassiveBusinessIncome, oidIncome } from "./income.js";
import { disasterLoss, investmentExpenses, otherItemizedDeductions, scheduleABaseInputs } from "./itemized.js";
import { marketplaceInput } from "./marketplace.js";
import type { PriorReturnFacts } from "./prior-return.js";
import { applyRetirementHints, type RetirementHints, retirementHints, scheduleRInput } from "./retirement.js";

export { mergeExtractedInput } from "./merge-input.js";

import { applyScheduleBOwners, type ScheduleBOwners, scheduleBOwners } from "./scheduleb-link.js";
import { applyScheduleCLinkage, scheduleCLinkage } from "./schedulec-link.js";
import type { Jurisdiction } from "./scoring-fields.js";
import { californiaAdjustments, newYorkAlimonyPaid, newYorkCredits } from "./state-adjustments.js";
import { statePaymentFields, vaFormInputs } from "./va-inputs.js";

type MapOptions = { followStatedNo?: boolean; documents?: unknown; priorReturn?: PriorReturnFacts };

const filingStatuses: ReadonlyMap<unknown, TaxReturnInput["filingStatus"]> = new Map([
  ["single", "single"],
  ["married_jointly", "mfj"],
  ["married_separately", "mfs"],
  ["head_of_household", "hoh"],
  ["qualifying_widower", "mfj"],
]);

function gate(fields: Fields, flag: string, amount: number, followStatedNo: boolean): number {
  return familyHelpers.gateStatedNo(fields, flag, amount, followStatedNo);
}

function statePayments(input: Fields, state: Jurisdiction, followStatedNo: boolean): Partial<TaxReturnInputDraft> {
  if (state === "us") return {};
  const wrapper = input.group(`${state}_tax_return`);
  const data = wrapper.group(`${state}_return_data`);
  let nyLocalResidency: TaxReturnInputDraft["nyLocalResidency"];
  let stateAdjustments: Partial<TaxReturnInputDraft> = {};
  let form: Fields;
  let paidFlag: string;
  let quarters: string[];
  if (state === "ny") {
    const ny = data.group("ny_process_bo");
    const composition = ny.group("ny_composition");
    const forms = composition.group("ny_composition_forms");
    form = forms.group("form_IT201");
    nyLocalResidency = familyHelpers.nyLocalResidencyInputs(
      form,
      gate(form, "subject_to_use_tax", form.dollars("use_tax"), followStatedNo),
    );
    stateAdjustments = {
      ...newYorkCredits(forms, followStatedNo),
      nyModifications: familyHelpers.nyModifications(forms.group("form_IT225")),
    };
    forms.finish();
    composition.finish();
    ny.finish();
    paidFlag = "made_ny_payments";
    quarters = [1, 2, 3, 4].map((n) => `estimated_payment_${n}`);
  } else if (state === "ca") {
    const ca = data.group("ca_form540");
    form = ca.group("ca_payments");
    stateAdjustments = californiaAdjustments(data, ca, followStatedNo, input.group("return_data"));
    ca.finish();
    paidFlag = "made_ca_payments";
    quarters = [1, 2, 3, 4].map((n) => `estimated_tax_payment_${n}`);
  } else if (state === "il") {
    form = data.group("il_formIL1040");
    paidFlag = "paid_quarterlies";
    quarters = [1, 2, 3, 4].map((n) => `estimated_payment_${n}`);
  } else {
    form = data.group("va_form760_cg");
    paidFlag = "made_va_payments";
    quarters = [1, 2, 3, 4].map((n) => `estimated_payment_q${n}`);
  }
  const estimated = gate(form, paidFlag, sumSafeCents(quarters.map((key) => form.dollars(key))), followStatedNo);
  const priorFlag = state === "va" ? "applied_refund_from_prior_year" : "applied_py_refund";
  const prior = gate(form, priorFlag, form.dollars("applied_from_prior_year"), followStatedNo);
  const extension = gate(form, "paid_extension", form.dollars("extension_payment"), followStatedNo);
  const il = state === "il" ? familyHelpers.illinoisInputs(data, form, followStatedNo) : undefined;
  const vaInputs = state === "va" ? vaFormInputs(data, form, gate, followStatedNo) : {};
  form.finish();
  data.finish();
  wrapper.finish();
  return { ...stateAdjustments, ...vaInputs, ...il, nyLocalResidency, ...statePaymentFields(state, estimated, prior, extension) };
}

function retirementAdjustments(data: Fields, followStatedNo: boolean, primaryAge?: number, spouseAge?: number) {
  const ira = data.group("ira");
  const primaryTraditional = gate(data, "ira_contributions_credits_screen", ira.dollars("IRAcontributionTP"), followStatedNo);
  const spouseTraditional = gate(data, "ira_contributions_credits_screen", ira.dollars("IRAcontributionSP"), followStatedNo);
  const primaryRoth = gate(data, "ira_contributions_credits_screen", ira.dollars("rothIRAcontributionTP"), followStatedNo);
  const spouseRoth = gate(data, "ira_contributions_credits_screen", ira.dollars("rothIRAcontributionSP"), followStatedNo);
  ira.finish();
  const iraDeduction =
    primaryTraditional || spouseTraditional || primaryRoth || spouseRoth
      ? {
          primary: { traditionalContributionCents: primaryTraditional, rothContributionCents: primaryRoth, age: primaryAge },
          spouse: { traditionalContributionCents: spouseTraditional, rothContributionCents: spouseRoth, age: spouseAge },
        }
      : undefined;
  if (iraDeduction) data.warnings.push("IRA workplace-plan coverage may require W-2 documents");

  const hsa = hsaInputs(data, followStatedNo, gate, primaryAge, spouseAge);
  return { iraDeduction, hsa };
}

const DocumentSchema = z
  .object({
    w2s: TaxReturnInputSchema.shape.w2s,
    form1099Ints: TaxReturnInputSchema.shape.form1099Ints,
    form1099Divs: TaxReturnInputSchema.shape.form1099Divs,
    form1099Rs: TaxReturnInputSchema.shape.form1099Rs,
    form1099Necs: TaxReturnInputSchema.shape.form1099Necs,
    form1099Miscs: TaxReturnInputSchema.shape.form1099Miscs,
    form1099Gs: TaxReturnInputSchema.shape.form1099Gs,
    form1099Ks: TaxReturnInputSchema.shape.form1099Ks,
    formW2Gs: TaxReturnInputSchema.shape.formW2Gs,
    form1098Es: TaxReturnInputSchema.shape.form1098Es,
    form1099SAs: TaxReturnInputSchema.shape.form1099SAs,
    capitalLots: TaxReturnInputSchema.shape.capitalLots,
  })
  .strict();

export function mapHousehold(
  remainingData: unknown,
  jurisdiction: Jurisdiction,
  options: MapOptions = {},
): {
  input: TaxReturnInput;
  warnings: string[];
  retirement: RetirementHints;
  scheduleCLinkage: ReturnType<typeof scheduleCLinkage>;
  scheduleBOwners: ScheduleBOwners;
  saltElection: "G" | "L" | undefined;
} {
  const warnings: string[] = [];
  const followStatedNo = options.followStatedNo ?? false;
  const root = new Fields(remainingData, "remaining_data", warnings);
  const input = root.group("input");
  input.ignore("return_header");
  const data = input.group("return_data");
  const form = data.group("irs1040");

  const status = form.value("filing_status");
  const filingStatus = filingStatuses.get(status);
  if (!filingStatus) throw new Error("Unsupported or missing filing status");
  if (status === "qualifying_widower") warnings.push("Qualifying surviving spouse uses the engine's MFJ filing-status proxy");
  const basic3 = data.group("basic3");
  const livedApart = basic3.value("livedApartFromSpouse");
  basic3.finish();
  const livedApartBool = familyHelpers.statedYes(livedApart) ? true : familyHelpers.statedNo(livedApart) ? false : undefined;
  const mfsLivedApartAllYear = filingStatus === "mfs" ? livedApartBool : undefined;
  const primaryAge = familyHelpers.age(form, "tp_date_of_birth", true);
  const spouseAge = familyHelpers.age(form, "sp_date_of_birth", true);
  form.ignore("account_number", "bank_account_type", "refund_method", "routing_number");

  const fedEstimatedPaymentsCents = gate(
    form,
    "paid_estimated_tax_pmts",
    sumSafeCents([1, 2, 3, 4].map((n) => form.dollars(`estimated_tax_payment_${n}`))),
    followStatedNo,
  );
  const schedule1 = data.group("irs1040_schedule1");
  const primaryStudentLoanInterestCents = gate(
    schedule1,
    "paid_student_loan_interest",
    schedule1.dollars("student_interest"),
    followStatedNo,
  );
  const spouseStudentLoanInterestCents = gate(
    schedule1,
    "paid_student_loan_interest",
    schedule1.dollars("student_interest_spouse"),
    followStatedNo,
  );
  const loanInterest = sumSafeCents([primaryStudentLoanInterestCents, spouseStudentLoanInterestCents]);
  const primaryExpenses = gate(schedule1, "qualified_educator", schedule1.dollars("tp_educator_exp_amount"), followStatedNo);
  const spouseExpenses = gate(schedule1, "qualified_educator", schedule1.dollars("sp_educator_exp_amount"), followStatedNo);
  const alaskaPermanentFundDividendsCents = schedule1.dollars("alaska_permanent_dividend_tp_input");
  schedule1.finish();

  const scheduleD = data.group("irs1040_schedule_d");
  const priorShortTermLossCarryforwardCents = Math.abs(scheduleD.dollars("st_capital_loss_carryover_input"));
  const priorLongTermLossCarryforwardCents = Math.abs(scheduleD.dollars("lt_capital_loss_carryover_input"));
  scheduleD.finish();

  const ssa = data.group("ssa_1099");
  const ssa1099s = ssa.list("ssa_1099_grp").map((row) => {
    const owner = row.value("ssa_who_applies_to");
    if (owner !== "taxpayer" && owner !== "spouse") throw new Error(`Unsupported recipient at ${row.path}`);
    const result = {
      recipient: owner === "spouse" ? ("spouse" as const) : ("primary" as const),
      box5NetBenefitsCents: row.dollars("ssa_net_benefits"),
      box6FederalTaxWithheldCents: row.dollars("ssa_federal_withholding"),
    };
    row.finish();
    return result;
  });
  ssa.finish();

  const retirement = { ...retirementHints(data), hsaDistributions: hsaDistributionHints(data) };
  const careEntries = familyHelpers.dependentCareEntries(data);
  const careAmounts = careEntries.map((entry) => entry.amount);

  const {
    charitableCashCents,
    charitableNonCashCents,
    personalPropertyTaxesCents,
    realEstateTaxesCents,
    stateAndLocalGeneralSalesTaxCents,
    otherTaxesCents,
    medicalExpensesCents,
    stateTaxOrSalesTaxElection,
  } = scheduleABaseInputs(data);
  const investmentInterest = investmentExpenses(data);
  const mortgageInterestCents = data.group("f8396").dollars("intPd");
  const { gamblingWinningsCents, additionalIncomeCents } = additionalIncome(data, options.priorReturn?.priorYearItemized);
  const { gamblingLossesCents, otherItemizedCents: scheduleOtherCents } = otherItemizedDeductions(data, gamblingWinningsCents);
  const otherItemizedCents = sumSafeCents([scheduleOtherCents, otherTaxesCents]);
  const scheduleA =
    mortgageInterestCents ||
    investmentInterest ||
    personalPropertyTaxesCents ||
    charitableCashCents ||
    charitableNonCashCents ||
    realEstateTaxesCents ||
    medicalExpensesCents ||
    gamblingLossesCents ||
    otherItemizedCents ||
    stateAndLocalGeneralSalesTaxCents
      ? {
          mortgageInterestCents,
          investmentInterest,
          personalPropertyTaxesCents,
          charitableCashCents,
          charitableNonCashCents,
          realEstateTaxesCents,
          medicalExpensesCents,
          gamblingLossesCents: gamblingLossesCents || undefined,
          otherItemizedCents,
          stateAndLocalGeneralSalesTaxCents: stateTaxOrSalesTaxElection === "L" ? 0 : stateAndLocalGeneralSalesTaxCents,
          ...(stateTaxOrSalesTaxElection === "G" ? { stateAndLocalTaxesCents: 0 } : {}),
        }
      : undefined;

  const state = ({ us: "none", ca: "CA", il: "IL", ny: "NY", va: "VA" } satisfies Record<Jurisdiction, "none" | "CA" | "IL" | "NY" | "VA">)[
    jurisdiction
  ];
  const payments = statePayments(input, jurisdiction, followStatedNo);
  const documents = DocumentSchema.safeParse(options.documents === undefined ? {} : options.documents);
  if (!documents.success) {
    throw new Error(
      `Invalid input.json document fields: ${documents.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ")}`,
    );
  }
  const family = familyHelpers.familyInputs(data, form, primaryAge, spouseAge, options.priorReturn);
  const linkage = scheduleCLinkage(data);
  const scheduleB = scheduleBOwners(data);
  if (payments.ilCredits)
    payments.ilCredits.childlessAgeException =
      family.earnedIncomeCredit?.meetsAgeAndResidencyRules === false &&
      Math.max(primaryAge ?? 0, filingStatus === "mfj" ? (spouseAge ?? 0) : 0) >= 18;
  if (payments.nyLocalResidency?.nycFullYearResident && careEntries.length > 0)
    payments.nyLocalResidency.nycUnder4CareExpensesCents = familyHelpers.nycUnder4CareExpenses(
      careEntries,
      family.federalDependentCredits?.dependents ?? [],
      family.rowToDependentIndex,
    );
  const { rowToDependentIndex: _rowToDependentIndex, ...familyInput } = family;
  const ilK1TaxExemptInterestCents = jurisdiction === "il" ? k1TaxExemptInterest(data) : 0;
  const ilScheduleMOtherAdditionsCents = sumSafeCents([ilK1TaxExemptInterestCents, payments.ilScheduleMOtherAdditionsCents ?? 0]);
  const draft: TaxReturnInputDraft = {
    ...documents.data,
    form1099Rs: applyRetirementHints(documents.data.form1099Rs ?? [], retirement),
    form1099SAs: applyHsaDistributions(documents.data.form1099SAs ?? [], retirement.hsaDistributions),
    form8962: marketplaceInput(
      data,
      (filingStatus === "mfj" ? 2 : 1) + (family.federalDependentCredits?.dependents?.length ?? 0),
      followStatedNo,
    ),
    scheduleR: scheduleRInput(data, form),
    niitAdditionalModificationsCents: data.group("f8960").dollars("additionalMods"),
    form8606: retirement.form8606,
    spouseForm8606: retirement.spouseForm8606,
    alaskaPermanentFundDividendsCents,
    gamblingWinningsCents,
    additionalIncomeCents,
    adjustmentsToIncomeCents: adjustmentsToIncome(data),
    scheduleEOrdinaryIncomeCents: nonPassiveBusinessIncome(data),
    form1099Ints: [...(documents.data.form1099Ints ?? []), ...oidIncome(data)],
    qualifiedDisasterLossCents: disasterLoss(data),
    isoBargainElementCents: data.group("f6251").dollars("stockOption"),
    ...(jurisdiction === "ny" ? { nyAlimonyPaidSubtractionCents: newYorkAlimonyPaid(data) } : {}),
    ...(data.value("deduction_override") === "force_itemized" ? { electItemized: true } : {}),
    ...businessInputs(data),
    ...rentalInputs(data),
    ...retirementAdjustments(data, followStatedNo, primaryAge, spouseAge),
    taxYear: 2025,
    roundingMode: "wholeDollar",
    filingStatus,
    ...(mfsLivedApartAllYear !== undefined ? { mfsLivedApartAllYear, scheduleEMfsLivedApartAllYear: mfsLivedApartAllYear } : {}),
    state,
    primaryAge,
    spouseAge,
    ssa1099s,
    scheduleA,
    dependentCareExpensesCents: sumSafeCents(careAmounts),
    dependentCareQualifyingPersons: careAmounts.length || undefined,
    priorShortTermLossCarryforwardCents,
    priorLongTermLossCarryforwardCents,
    fedEstimatedPaymentsCents,
    ...payments,
    ...(jurisdiction === "il" && ilScheduleMOtherAdditionsCents > 0 ? { ilScheduleMOtherAdditionsCents } : {}),
    ...familyInput,
    studentLoanInterest: loanInterest
      ? {
          interestPaidCents: primaryStudentLoanInterestCents,
          spouseInterestPaidCents: spouseStudentLoanInterestCents,
          disqualified: familyHelpers.statedYes(form.value("tp_dependent")),
        }
      : undefined,
    educatorExpenses:
      primaryExpenses || spouseExpenses ? { primaryExpensesCents: primaryExpenses, spouseExpensesCents: spouseExpenses } : undefined,
  };
  form.finish();
  data.finish();
  input.finish();
  root.finish();
  const parsed = TaxReturnInputSchema.safeParse(draft);
  if (!parsed.success) {
    throw new Error(`Invalid mapped engine fields: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
  }
  const linkedInput =
    options.documents === undefined ? parsed.data : applyScheduleBOwners(applyScheduleCLinkage(parsed.data, [], linkage), [], scheduleB);
  return {
    input: linkedInput,
    warnings,
    retirement,
    scheduleCLinkage: linkage,
    scheduleBOwners: scheduleB,
    saltElection: stateTaxOrSalesTaxElection,
  };
}
