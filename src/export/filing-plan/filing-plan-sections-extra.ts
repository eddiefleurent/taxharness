import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner, taxParamsFor } from "../../tax/core/params.js";
import {
  computeScheduleEPropertyNetCents,
  computeScheduleEPropertyTotalExpensesCents,
  isScheduleESection280aApplicable,
  isScheduleEUnderMastersExclusion,
  type TaxReturnInput,
  type TaxReturnInputDraft,
} from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { applyScheduleEDepreciation } from "../../tax/index.js";
import { appliesPriorYearAndExtensionPayments, enteredStateEstimatedPayments } from "../../tax/states/client.js";
import { parseExportInput } from "../parse-export-input.js";
import {
  gamblingSlipFields,
  governmentPaymentSlipFields,
  miscellaneousSlipFields,
  moneyField,
  safeStateCode,
} from "./filing-plan-slips.js";
import type { FilingPlanField, FilingPlanSection } from "./filing-plan-types.js";

function pushMoney(items: FilingPlanField[], label: string, amountCents: number | undefined): void {
  if ((amountCents ?? 0) !== 0) items.push(moneyField(label, amountCents ?? 0));
}

function pushPositive(items: FilingPlanField[], label: string, amountCents: number | undefined): void {
  if ((amountCents ?? 0) > 0) items.push(moneyField(label, amountCents ?? 0));
}

export function buildExtraFilingPlanSections(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  parsedInput?: TaxReturnInput,
): FilingPlanSection[] {
  const f = result.federal;
  const includesSpouse = taxParamsFor(input.taxYear, result.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const filterOwner = <T extends { owner?: string }>(items: readonly T[] | undefined): T[] =>
    (items ?? []).filter((item) => includesSpouse || item.owner !== "spouse");
  const sections: FilingPlanSection[] = [];

  const scheduleEItems: FilingPlanField[] = [];
  pushMoney(scheduleEItems, "Schedule E ordinary income (rental / K-1)", input.scheduleEOrdinaryIncomeCents);
  pushMoney(scheduleEItems, "K-1 short-term capital gain", input.k1ShortTermCapitalGainCents);
  pushMoney(scheduleEItems, "K-1 long-term capital gain", input.k1LongTermCapitalGainCents);
  const parsedBusinessInput = parsedInput ?? parseExportInput(input);
  const appliedScheduleE = applyScheduleEDepreciation(parsedBusinessInput, f.form4562, 0);
  for (const [index, activity] of (appliedScheduleE.passiveInput.passiveActivities ?? []).entries()) {
    pushMoney(scheduleEItems, `Passive activity #${index + 1} income/(loss)`, activity.currentIncomeOrLossCents);
  }
  const scheduleENotes: string[] = [];
  for (const [index, prop] of (appliedScheduleE.passiveInput.scheduleEProperties ?? []).entries()) {
    const label = `Schedule E property #${index + 1}`;
    if (isScheduleEUnderMastersExclusion(prop)) {
      scheduleENotes.push(`${label}: excluded under the IRC 280A(g) Masters rule; rents, expenses, and net are $0 on Schedule E.`);
      continue;
    }
    if (isScheduleESection280aApplicable(prop) && prop.fairRentalDays === 0) {
      scheduleENotes.push(
        `${label}: pure-personal residence (0 fair rental days) under IRC 280A; rents, expenses, and net are $0 on Schedule E.`,
      );
      continue;
    }
    if (isScheduleESection280aApplicable(prop))
      scheduleENotes.push(
        `${label}: IRC 280A(c)(5) allocation/cap applied; expenses are prorated/capped at gross rent (net cannot be negative).`,
      );
    pushPositive(scheduleEItems, `${label} Rents received`, prop.rentsReceivedCents);
    pushPositive(scheduleEItems, `${label} Royalties received`, prop.royaltiesReceivedCents);
    pushPositive(scheduleEItems, `${label} Total expenses`, computeScheduleEPropertyTotalExpensesCents(prop));
    pushMoney(scheduleEItems, `${label} Net income/(loss)`, computeScheduleEPropertyNetCents(prop));
  }
  for (const [index, k1] of (parsedBusinessInput.k1s ?? []).entries()) {
    const label = `K-1 #${index + 1}`;
    pushMoney(
      scheduleEItems,
      `${label} Nonpassive income/(loss) net`,
      sumSafeCents([k1.nonpassiveIncomeCents, -k1.nonpassiveLossCents, -k1.section179Cents]),
    );
    pushMoney(scheduleEItems, `${label} Passive income/(loss) net`, sumSafeCents([k1.passiveIncomeCents, -k1.passiveLossCents]));
  }
  sections.push({
    id: "schedule_e",
    title: "Rental & K-1 Income (Schedule E)",
    wizardOrder: 6.5,
    present: scheduleEItems.length > 0 || scheduleENotes.length > 0,
    notes: scheduleENotes,
    items: scheduleEItems,
  });

  const scheduleAItems: FilingPlanField[] = [];
  const a = parsedBusinessInput.scheduleA;
  if (a) {
    pushPositive(scheduleAItems, "Schedule A mortgage interest (Form 1098)", a.mortgageInterestCents);
    pushPositive(scheduleAItems, "Schedule A real estate taxes", a.realEstateTaxesCents);
    pushPositive(scheduleAItems, "Schedule A state & local taxes (SALT)", a.stateAndLocalTaxesCents);
    pushPositive(scheduleAItems, "Schedule A state & local general sales tax", a.stateAndLocalGeneralSalesTaxCents);
    pushPositive(scheduleAItems, "Schedule A personal property taxes", a.personalPropertyTaxesCents);
    pushPositive(scheduleAItems, "Schedule A other taxes", a.otherTaxesCents);
    pushPositive(scheduleAItems, "Schedule A charitable cash contributions", a.charitableCashCents);
    pushPositive(scheduleAItems, "Schedule A charitable noncash contributions", a.charitableNonCashCents);
    pushPositive(scheduleAItems, "Schedule A medical expenses", a.medicalExpensesCents);
    pushPositive(scheduleAItems, "Schedule A gambling losses", a.gamblingLossesCents);
    pushPositive(scheduleAItems, "Schedule A other itemized deductions", a.otherItemizedCents);
  }
  pushPositive(scheduleAItems, "Itemized deductions (total entered)", input.itemizedDeductionsCents);
  sections.push({
    id: "schedule_a",
    title: "Itemized Deductions (Schedule A / Form 1098)",
    wizardOrder: 8.5,
    present: scheduleAItems.length > 0,
    notes: [],
    items: scheduleAItems,
  });

  const gItems = filterOwner(input.form1099Gs).flatMap((slip, index) => governmentPaymentSlipFields(slip, index, input.taxYear));
  sections.push({
    id: "form_1099_g",
    title: "Government Payments (1099-G)",
    wizardOrder: 4.5,
    present: gItems.length > 0,
    notes: [],
    items: gItems,
  });

  const miscItems = (input.form1099Miscs ?? [])
    .filter((item) => includesSpouse || miscOwner(item, parsedBusinessInput) !== "spouse")
    .flatMap(miscellaneousSlipFields);
  sections.push({
    id: "form_1099_misc",
    title: "Miscellaneous Income (1099-MISC)",
    wizardOrder: 4.6,
    present: miscItems.length > 0,
    notes: [],
    items: miscItems,
  });

  const w2gItems = filterOwner(input.formW2Gs).flatMap(gamblingSlipFields);
  pushPositive(w2gItems, "Gambling winnings (other)", input.gamblingWinningsCents);
  sections.push({
    id: "form_w2g",
    title: "Gambling Winnings (W-2G)",
    wizardOrder: 4.7,
    present: w2gItems.length > 0,
    notes: [],
    items: w2gItems,
  });

  const eduItems: FilingPlanField[] = [];
  filterOwner(input.form1098Es).forEach((item, idx) => {
    pushPositive(eduItems, `1098-E #${idx + 1} Box 1 Student loan interest`, item.box1StudentLoanInterestCents);
  });
  pushPositive(eduItems, "Student loan interest deduction", input.studentLoanInterest?.interestPaidCents);
  if (includesSpouse) {
    pushPositive(eduItems, "Student loan interest deduction (spouse)", input.studentLoanInterest?.spouseInterestPaidCents);
  }
  if (input.form8863) {
    pushPositive(eduItems, "Education credit (nonrefundable)", f.educationNonrefundableCreditCents);
    pushPositive(eduItems, "American opportunity refundable credit", f.educationRefundableCreditCents);
  }
  sections.push({
    id: "education",
    title: "Education (1098-E / Form 8863)",
    wizardOrder: 8.6,
    present: eduItems.length > 0,
    notes: eduItems.length > 0 ? ["Form 1098-T amounts, if issued by your school, are entered through the education credit inputs."] : [],
    items: eduItems,
  });

  const acaItems: FilingPlanField[] = [];
  if (f.form8962) {
    pushPositive(acaItems, "1095-A total enrollment premiums", f.form8962.totalEnrollmentPremiumsCents);
    pushPositive(acaItems, "Net premium tax credit (Form 8962 / 1095-A)", f.form8962.netPremiumTaxCreditCents);
    pushPositive(acaItems, "Form 8962 excess advance premium tax credit repayment", f.form8962.excessAptcRepaymentCents);
  } else {
    pushPositive(acaItems, "Net premium tax credit (Form 8962 / 1095-A)", f.netPremiumTaxCreditCents);
  }
  sections.push({
    id: "health_aca",
    title: "Health Insurance Marketplace (1095-A / Form 8962)",
    wizardOrder: 8.7,
    present: acaItems.length > 0,
    notes: [],
    items: acaItems,
  });

  const contribItems: FilingPlanField[] = [];
  const ira = input.iraDeduction;
  if (ira?.primary) {
    pushPositive(contribItems, "IRA traditional contribution (primary)", ira.primary.traditionalContributionCents);
    pushPositive(contribItems, "IRA Roth contribution (primary)", ira.primary.rothContributionCents);
  }
  if (includesSpouse && ira?.spouse) {
    pushPositive(contribItems, "IRA traditional contribution (spouse)", ira.spouse.traditionalContributionCents);
    pushPositive(contribItems, "IRA Roth contribution (spouse)", ira.spouse.rothContributionCents);
  }
  if (input.hsa) {
    pushPositive(contribItems, "HSA direct contributions (primary)", input.hsa.directContributionsCents);
    if (includesSpouse) pushPositive(contribItems, "HSA direct contributions (spouse)", input.hsa.spouseDirectContributionsCents);
  }
  const contribNotes: string[] = [];
  const seRetOwner = f.individualBreaks?.seRetirement?.owner ?? input.seRetirement?.owner ?? input.scheduleCOwner;
  if (input.seRetirement && (includesSpouse || seRetOwner !== "spouse")) {
    pushPositive(
      contribItems,
      "Self-employed retirement contribution (SEP-IRA/SIMPLE/Solo 401(k))",
      input.seRetirement.employerContributionCents,
    );
    pushPositive(contribItems, "Self-employed retirement employee deferral", input.seRetirement.employeeDeferralCents);
    const sponsor = f.individualBreaks?.seRetirement?.sponsoringBusinessName ?? f.individualBreaks?.seRetirement?.sponsoringBusinessId;
    if (sponsor) contribNotes.push(`Self-employed retirement plan limit uses earned income from Schedule C business "${sponsor}".`);
  }
  sections.push({
    id: "contributions",
    title: "IRA / HSA / Retirement Contributions",
    wizardOrder: 8.8,
    present: contribItems.length > 0,
    notes: contribNotes,
    items: contribItems,
  });

  const payItems: FilingPlanField[] = [];
  const enteredFedEst = input.fedEstimatedPaymentsCents ?? 0;
  pushPositive(payItems, "Federal estimated tax payments (Form 1040 line 26)", enteredFedEst);
  if (f.estimatedPaymentsCents > 0 && f.estimatedPaymentsCents !== enteredFedEst) {
    pushPositive(payItems, "Federal estimated payments (calculated)", f.estimatedPaymentsCents);
  }
  pushPositive(payItems, "NC estimated tax payments", enteredStateEstimatedPayments(input, "NC").cents);
  for (const [code, amount] of Object.entries(input.stateEstimatedPaymentsCents ?? {})) {
    const validState = safeStateCode(code);
    if (!validState || validState === "NC") continue;
    pushPositive(payItems, `${validState} estimated tax payments`, amount);
  }
  for (const [code, amount] of Object.entries(input.statePriorYearAppliedCents ?? {})) {
    const validState = safeStateCode(code);
    if (!validState || !appliesPriorYearAndExtensionPayments(parsedBusinessInput, validState)) continue;
    pushPositive(payItems, `${validState} prior-year overpayment applied`, amount);
  }
  for (const [code, amount] of Object.entries(input.stateExtensionPaymentsCents ?? {})) {
    const validState = safeStateCode(code);
    if (!validState || !appliesPriorYearAndExtensionPayments(parsedBusinessInput, validState)) continue;
    pushPositive(payItems, `${validState} extension tax payment`, amount);
  }
  sections.push({
    id: "estimated_payments",
    title: "Estimated Tax Payments (Federal & State)",
    wizardOrder: 9.5,
    present: payItems.length > 0,
    notes: [],
    items: payItems,
  });

  const energyItems: FilingPlanField[] = [];
  const form5695 = f.individualBreaks?.form5695;
  if (form5695) {
    pushPositive(energyItems, "Form 5695 Part I residential clean energy credit", form5695.partICreditCents);
    pushPositive(energyItems, "Form 5695 Part II energy efficient home improvement credit", form5695.partIICreditCents);
    pushPositive(energyItems, "Form 5695 total credit", sumSafeCents([form5695.partICreditCents, form5695.partIICreditCents]));
  } else if (input.form5695) {
    pushPositive(
      energyItems,
      "Form 5695 residential clean energy costs entered",
      sumSafeCents([
        input.form5695.solarElectricCostCents ?? 0,
        input.form5695.solarWaterHeatingCostCents ?? 0,
        input.form5695.batteryStorageCostCents ?? 0,
      ]),
    );
  }
  sections.push({
    id: "form_5695",
    title: "Energy Credits (Form 5695)",
    wizardOrder: 9.2,
    present: energyItems.length > 0,
    notes: [],
    items: energyItems,
  });

  const communityItems: FilingPlanField[] = [];
  if (f.form8958) {
    pushMoney(communityItems, "Form 8958 total amount", f.form8958.totalAmountCents);
    pushMoney(communityItems, "Form 8958 allocated to taxpayer", f.form8958.totalTaxpayerAllocatedCents);
    pushMoney(communityItems, "Form 8958 allocated to spouse", f.form8958.totalSpouseAllocatedCents);
  }
  sections.push({
    id: "form_8958",
    title: "Community Property Allocation (Form 8958)",
    wizardOrder: 6.6,
    present: communityItems.length > 0,
    notes: communityItems.length > 0 ? ["Attach Form 8958; both spouses report matching allocated amounts."] : [],
    items: communityItems,
  });

  const otherCreditItems: FilingPlanField[] = [];
  pushPositive(otherCreditItems, "Schedule R credit for the elderly or disabled", f.scheduleRCreditCents ?? 0);
  pushPositive(otherCreditItems, "Saver's Credit (Form 8880)", f.individualBreaks?.saversCredit?.creditCents);
  pushPositive(otherCreditItems, "Adoption credit nonrefundable (Form 8839)", f.individualBreaks?.adoptionCredit?.nonrefundableCreditCents);
  pushPositive(otherCreditItems, "Adoption credit refundable (Form 8839)", f.individualBreaks?.adoptionCredit?.refundableCreditCents);
  pushPositive(otherCreditItems, "Mortgage interest credit (Form 8396)", f.individualBreaks?.form8396?.creditCents);
  sections.push({
    id: "schedule_r_credits",
    title: "Schedule R & Other Credits (Forms 8880 / 8839 / 8396)",
    wizardOrder: 9.3,
    present: otherCreditItems.length > 0,
    notes: [],
    items: otherCreditItems,
  });

  const mtm = f.traderMtm;
  const mtmItems: FilingPlanField[] = [];
  if (
    mtm &&
    (mtm.entries.length > 0 || mtm.totalProceedsCents !== 0 || mtm.totalCostBasisCents !== 0 || mtm.netOrdinaryGainLossCents !== 0)
  ) {
    mtmItems.push(moneyField("Form 4797 Part II MTM proceeds", mtm.totalProceedsCents));
    mtmItems.push(moneyField("Form 4797 Part II MTM cost basis", mtm.totalCostBasisCents));
    mtmItems.push(moneyField("Form 4797 Part II Line 10 net ordinary gain/(loss)", mtm.netOrdinaryGainLossCents));
  }
  sections.push({
    id: "form_4797_trader_mtm",
    title: "Trader Mark-to-Market (Form 4797 Part II)",
    wizardOrder: 5.5,
    present: mtmItems.length > 0,
    notes:
      mtmItems.length > 0
        ? [
            "Section 475(f) mark-to-market trades are reported as ordinary gain/(loss) on Form 4797 Part II Line 10 and Schedule 1 Line 4, not Form 8949.",
          ]
        : [],
    items: mtmItems,
  });

  const sf = f.scheduleF;
  const scheduleFItems: FilingPlanField[] = [];
  const scheduleFNotes: string[] = [];
  if (sf) {
    if (sf.partIII) {
      const p = sf.partIII;
      pushPositive(scheduleFItems, "Schedule F Part III sales (Line 37)", p.line37SalesCents);
      pushPositive(scheduleFItems, "Schedule F Part III taxable cooperative distributions (Line 38b)", p.line38bCooperativeTaxableCents);
      pushPositive(scheduleFItems, "Schedule F Part III taxable agricultural program payments (Line 39b)", p.line39bAgProgramsTaxableCents);
      pushPositive(scheduleFItems, "Schedule F Part III CCC loans reported under election (Line 40a)", p.line40aCccLoansElectionCents);
      pushPositive(scheduleFItems, "Schedule F Part III taxable CCC loans forfeited (Line 40c)", p.line40cCccLoansForfeitedTaxableCents);
      pushPositive(scheduleFItems, "Schedule F Part III crop insurance proceeds (Line 41)", p.line41CropInsuranceCents);
      pushPositive(scheduleFItems, "Schedule F Part III custom hire income (Line 42)", p.line42CustomHireCents);
      pushPositive(scheduleFItems, "Schedule F Part III other farm income (Line 43)", p.line43OtherIncomeCents);
      pushPositive(scheduleFItems, "Schedule F Part III beginning inventory (Line 45)", p.line45BeginningInventoryCents);
      pushPositive(scheduleFItems, "Schedule F Part III cost of livestock/products purchased (Line 46)", p.line46CostOfPurchasesCents);
      pushPositive(scheduleFItems, "Schedule F Part III ending inventory (Line 48)", p.line48EndingInventoryCents);
      pushMoney(scheduleFItems, "Schedule F Part III cost of products sold (Line 49)", p.line49CostOfProductsSoldCents);
    } else {
      pushPositive(scheduleFItems, "Schedule F livestock/items bought for resale sales (Line 1a)", sf.line1aResaleSalesCents);
      pushPositive(scheduleFItems, "Schedule F cost of livestock/items bought for resale (Line 1b)", sf.line1bResaleCostCents);
      pushPositive(scheduleFItems, "Schedule F sales of raised livestock/produce (Line 2)", sf.line2RaisedSalesCents);
      pushPositive(scheduleFItems, "Schedule F taxable cooperative distributions (Line 3b)", sf.line3bCooperativeCents);
      pushPositive(scheduleFItems, "Schedule F taxable agricultural program payments (Line 4b)", sf.line4bAgProgramsCents);
      pushPositive(scheduleFItems, "Schedule F other farm income (Line 8)", sf.line8OtherIncomeCents);
    }
    scheduleFItems.push(moneyField("Schedule F gross farm income (Line 9)", sf.line9GrossIncomeCents));
    pushPositive(scheduleFItems, "Schedule F conservation expenses deduction (Line 12)", sf.line12ConservationDeductionCents);
    scheduleFItems.push(moneyField("Schedule F total farm expenses (Line 33)", sf.line33TotalExpensesCents));
    scheduleFItems.push(moneyField("Schedule F net farm profit/(loss) (Line 34)", sf.line34NetFarmProfitCents));
    if (sf.accountingMethod === "accrual") {
      scheduleFNotes.push("Accrual-method farm income uses Schedule F Part III (Line 50 gross income flows to Line 9).");
    }
    if (sf.conservationCarryforwardOutCents > 0) {
      scheduleFNotes.push("IRC Section 175 conservation expenses exceeded the 25% gross farm income cap; carry forward the excess.");
    }
  }
  sections.push({
    id: "schedule_f",
    title: "Farm Income & Expenses (Schedule F)",
    wizardOrder: 6.2,
    present: scheduleFItems.length > 0,
    notes: scheduleFNotes,
    items: scheduleFItems,
  });

  return sections;
}
