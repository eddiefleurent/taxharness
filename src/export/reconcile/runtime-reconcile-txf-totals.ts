import { lotStateWithheldCents } from "../../tax/core/capital-lot-withholding.js";
import { form1099KBusinessCentsForOwner } from "../../tax/core/info-return-totals.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleOneADeductionsCents } from "../../tax/index.js";
import { classifyTxfScheduleACoverage } from "../federal/txf-schedule-a.js";
import { buildTxfUnexportedManifest } from "../federal/txf-unexported.js";
import { checkEqual, type ExportReconciliationIssue, roundCents } from "./runtime-reconcile-shared.js";

const EMITTED_W2_FED_WITHHELD_CODES = [461, 507] as const;
const EMITTED_NON_W2_FED_WITHHELD_CODES = [615, 616, 529, 532, 625, 558, 606, 611, 612] as const;
const EMITTED_STATE_WITHHELD_CODES = [464, 511, 530, 533, 626, 563] as const;
const EMITTED_SCHEDULE_A_CODES = [273, 275, 276, 535, 283, 280, 485] as const;

function sumCodeNeg(codeTotals: ReadonlyMap<number, bigint>, codes: readonly number[]): bigint {
  return codes.reduce((sum, code) => sum - (codeTotals.get(code) ?? 0n), 0n);
}

function sumFormStateWithheld<T extends { additionalStates?: readonly { withheldCents: number }[] }>(
  forms: readonly T[],
  primaryCents: (form: T) => number,
): number {
  return sumSafeCents(forms.flatMap((form) => [primaryCents(form), ...(form.additionalStates ?? []).map((row) => row.withheldCents)]));
}

function totalIncludedInputStateWithheldCents(input: TaxReturnInput, includesSpouse: boolean): number {
  const byOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((f) => f.owner !== "spouse");
  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  return sumSafeCents([
    sumFormStateWithheld(byOwner(input.w2s), (w) => w.box17StateWithheldCents),
    sumFormStateWithheld(byOwner(input.form1099Rs), (f) => f.stateWithheldCents ?? 0),
    sumFormStateWithheld(byOwner(input.form1099Necs), (f) => f.stateWithheldCents ?? 0),
    sumFormStateWithheld(includedMiscs, (f) => f.stateWithheldCents ?? 0),
    sumFormStateWithheld(byOwner(input.form1099Ints), (f) => f.box17StateWithholdingCents ?? 0),
    sumFormStateWithheld(byOwner(input.form1099Divs), (f) => f.box16StateWithholdingCents ?? 0),
    sumFormStateWithheld(byOwner(input.form1099Gs), (f) => f.box11StateWithholdingCents),
    sumFormStateWithheld(byOwner(input.form1099Ks), (f) => f.box8StateWithholdingCents),
    sumFormStateWithheld(byOwner(input.formW2Gs), (f) => f.box15StateWithholdingCents),
    lotStateWithheldCents(byOwner(input.capitalLots)),
  ]);
}

export function reconcileTxfManifestTotals(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  includesSpouse: boolean,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const wholeDollar = f.roundingMode === "wholeDollar";
  const manifest = buildTxfUnexportedManifest(input, result);

  const emittedW2FedWithheld = sumCodeNeg(codeTotals, EMITTED_W2_FED_WITHHELD_CODES);
  const emittedNonW2FedWithheld = sumCodeNeg(codeTotals, EMITTED_NON_W2_FED_WITHHELD_CODES);
  const reconciledFedWithheld =
    roundCents(emittedW2FedWithheld, wholeDollar) +
    roundCents(emittedNonW2FedWithheld + BigInt(manifest.totalUnexportedFedWithheldCents), wholeDollar) +
    BigInt(f.additionalMedicareWithheldCents);
  checkEqual(issues, "txf", "total_fed_withheld_mismatch", reconciledFedWithheld, BigInt(f.totalWithheldCents), "total_fed_withheld");

  const emittedStateWithheld = sumCodeNeg(codeTotals, EMITTED_STATE_WITHHELD_CODES);
  const reconciledStateWithheld = emittedStateWithheld + BigInt(manifest.totalUnexportedStateWithheldCents);
  const expectedStateWithheld = BigInt(totalIncludedInputStateWithheldCents(input, includesSpouse));
  checkEqual(issues, "txf", "total_state_withheld_mismatch", reconciledStateWithheld, expectedStateWithheld, "total_state_withheld");

  const emittedEarlyWithdrawalPenalty = roundCents(-(codeTotals.get(265) ?? 0n), wholeDollar);
  const emitted1098EInterest = roundCents(-(codeTotals.get(636) ?? 0n), wholeDollar);
  const combinedStudentLoanPaid = roundCents(emitted1098EInterest + BigInt(manifest.manualStudentLoanInterest.inputCents), wholeDollar);
  const engineStudentLoanPaid = BigInt(f.individualBreaks?.studentLoanInterest?.interestPaidCents ?? 0);
  checkEqual(issues, "txf", "student_loan_interest_total_mismatch", combinedStudentLoanPaid, engineStudentLoanPaid, "N636+manual_sli");

  const engineOnlyAdjustmentsCents = sumSafeCents([
    f.deductibleHalfSeTaxCents,
    f.hsa?.deductionCents ?? 0,
    f.otherAdjustmentsCents,
    f.form2555?.housingDeductionCents ?? 0,
    f.form2106?.schedule1Line12Cents ?? 0,
    f.form3903?.schedule1Line14Cents ?? 0,
    f.schedule1Line24fCents,
    f.legalFeeAdjustments?.totalDeductionCents ?? 0,
  ]);
  const reconciledAdjustments =
    emittedEarlyWithdrawalPenalty +
    BigInt(f.individualBreaks?.studentLoanInterest?.deductionCents ?? 0) +
    BigInt(manifest.totalUnexportedAdjustmentsDeductionCents) +
    BigInt(engineOnlyAdjustmentsCents);
  checkEqual(issues, "txf", "total_adjustments_mismatch", reconciledAdjustments, BigInt(f.adjustmentsCents), "adjustments_total");

  const manifestGambling = roundCents(BigInt(manifest.w2g.grossWinningsCents) + BigInt(manifest.gamblingWinnings.amountCents), wholeDollar);
  checkEqual(issues, "txf", "unexported_gambling_mismatch", manifestGambling, BigInt(f.gamblingWinningsCents ?? 0), "gambling_winnings");

  checkEqual(
    issues,
    "txf",
    "unexported_1099q_mismatch",
    BigInt(manifest.form1099Q.formRoundedGrossDistributionCents),
    BigInt(f.form1099Q?.totalGrossDistributionCents ?? 0),
    "form_1099q_gross",
  );

  const engineHsaGross = BigInt(sumSafeCents([f.hsa?.primary.grossDistributionCents ?? 0, f.hsa?.spouse?.grossDistributionCents ?? 0]));
  checkEqual(
    issues,
    "txf",
    "unexported_1099sa_mismatch",
    BigInt(manifest.form1099Sa.form8889GrossDistributionCents),
    engineHsaGross,
    "form_1099sa_gross",
  );

  const passThroughOrdinaryGainCents = sumSafeCents(
    (f.form7203s ?? []).flatMap((r) =>
      r.loans.filter((loan) => loan.repaymentGainCharacter === "ordinary").map((loan) => loan.line34RepaymentGainCents),
    ),
  );
  const nonSection1231Form4797Ordinary = sumSafeCents([
    f.form4684?.sectionBLine31NetShortTermCents ?? 0,
    f.form4684?.sectionBLine38aNetLongTermBusinessCents ?? 0,
    f.section1244?.form4797OrdinaryLossCents ?? 0,
    f.traderMtm?.netOrdinaryGainLossCents ?? 0,
    f.form6252?.ordinaryRecaptureCents ?? 0,
    f.form8824?.ordinaryRecaptureCents ?? 0,
  ]);
  const engineSection1231Net =
    BigInt(f.form4797OrdinaryLossCents) -
    BigInt(nonSection1231Form4797Ordinary) -
    roundCents(BigInt(passThroughOrdinaryGainCents), wholeDollar) +
    BigInt(f.scheduleD.form4797Section1231GainLossCents);
  const manifestSection1231Net =
    roundCents(BigInt(manifest.form4797.section1231GainCents), wholeDollar) + BigInt(f.form4684?.sectionBLine39LongTermNetGainCents ?? 0);
  checkEqual(issues, "txf", "unexported_form4797_mismatch", manifestSection1231Net, engineSection1231Net, "form_4797_1231");

  const engine1099KBusinessGross = BigInt(
    sumSafeCents([form1099KBusinessCentsForOwner(input, "primary"), includesSpouse ? form1099KBusinessCentsForOwner(input, "spouse") : 0]),
  );
  checkEqual(
    issues,
    "txf",
    "unexported_1099k_mismatch",
    BigInt(manifest.form1099K.businessGrossCents),
    engine1099KBusinessGross,
    "form_1099k_business",
  );

  checkEqual(
    issues,
    "txf",
    "unexported_schedule_f_gross_mismatch",
    BigInt(manifest.scheduleF.grossIncomeCents),
    BigInt(f.scheduleF?.line9GrossIncomeCents ?? 0),
    "schedule_f_gross",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_schedule_f_expenses_mismatch",
    BigInt(manifest.scheduleF.totalExpensesCents),
    BigInt(f.scheduleF?.line33TotalExpensesCents ?? 0),
    "schedule_f_expenses",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_schedule_f_net_mismatch",
    BigInt(manifest.scheduleF.netFarmProfitCents),
    BigInt(f.scheduleF?.line34NetFarmProfitCents ?? 0),
    "schedule_f_net",
  );
  if (f.scheduleF && !manifest.items.some((item) => item.key === "schedule-f")) {
    issues.push({ scope: "txf", code: "unexported_schedule_f_missing_descriptor", field: "schedule_f" });
  }

  checkEqual(
    issues,
    "txf",
    "unexported_trader_mtm_proceeds_mismatch",
    BigInt(manifest.traderMtm.totalProceedsCents),
    BigInt(f.traderMtm?.totalProceedsCents ?? 0),
    "trader_mtm_proceeds",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_trader_mtm_basis_mismatch",
    BigInt(manifest.traderMtm.totalCostBasisCents),
    BigInt(f.traderMtm?.totalCostBasisCents ?? 0),
    "trader_mtm_basis",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_trader_mtm_net_mismatch",
    BigInt(manifest.traderMtm.netOrdinaryGainLossCents),
    BigInt(f.traderMtm?.netOrdinaryGainLossCents ?? 0),
    "trader_mtm_net",
  );
  const engineMtmActive =
    f.traderMtm !== undefined &&
    (f.traderMtm.entries.length > 0 ||
      f.traderMtm.totalProceedsCents !== 0 ||
      f.traderMtm.totalCostBasisCents !== 0 ||
      f.traderMtm.netOrdinaryGainLossCents !== 0);
  if (engineMtmActive && !manifest.items.some((item) => item.key === "form-4797-trader-mtm")) {
    issues.push({ scope: "txf", code: "unexported_trader_mtm_missing_descriptor", field: "trader_mtm" });
  }

  const engineS1aCents = scheduleOneADeductionsCents(f);
  const engineCharityCents = f.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0;
  const manifestS1aItemCents = manifest.items.find((item) => item.key === "schedule-1-a")?.amountCents ?? 0;
  const manifestCharityItemCents = manifest.items.find((item) => item.key === "non-itemizer-charitable")?.amountCents ?? 0;
  checkEqual(
    issues,
    "txf",
    "unexported_obbb_s1a_mismatch",
    BigInt(manifest.obbbDeductions.scheduleOneATotalCents),
    BigInt(engineS1aCents),
    "obbb_schedule_1a",
  );
  checkEqual(issues, "txf", "unexported_obbb_s1a_mismatch", BigInt(manifestS1aItemCents), BigInt(engineS1aCents), "obbb_schedule_1a_item");
  checkEqual(
    issues,
    "txf",
    "unexported_obbb_charity_mismatch",
    BigInt(manifest.obbbDeductions.nonItemizerCharitableDeductionCents),
    BigInt(engineCharityCents),
    "obbb_line_12f",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_obbb_charity_mismatch",
    BigInt(manifestCharityItemCents),
    BigInt(engineCharityCents),
    "obbb_line_12f_item",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_obbb_total_mismatch",
    BigInt(manifest.obbbDeductions.totalDeductionCents),
    BigInt(f.obbbDeductionsCents),
    "obbb_total",
  );
  checkEqual(
    issues,
    "txf",
    "unexported_obbb_total_mismatch",
    BigInt(f.obbbDeductions?.totalDeductionCents ?? 0),
    BigInt(f.obbbDeductionsCents),
    "obbb_result_total",
  );
}

export function reconcileScheduleACoverage(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  codeTotals: ReadonlyMap<number, bigint>,
  issues: ExportReconciliationIssue[],
): void {
  const sa = result.federal.scheduleA;
  if (!sa) return;
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  const { line } = makeLineMath(result.federal.roundingMode);
  const coverage = classifyTxfScheduleACoverage(input, result);
  const accountedByKey = new Map<string, number>();
  for (const item of coverage.uncoveredItems) {
    accountedByKey.set(item.key, sumSafeCents([accountedByKey.get(item.key) ?? 0, item.accountedCents]));
  }
  const requireClassified = (key: string, engineCents: number): void => {
    if (engineCents <= 0) return;
    const accounted = accountedByKey.get(key) ?? 0;
    if (accounted < engineCents) {
      issues.push({ scope: "txf", code: "schedule_a_unaccounted_deduction", field: key });
    }
  };

  if (sa.saltElection === "sales") requireClassified("general-sales-tax", sa.stateAndLocalGeneralSalesTaxCents);
  requireClassified("other-taxes", sa.otherTaxesCents);
  requireClassified("investment-interest", sa.investmentInterestCents);
  requireClassified("mortgage-insurance-premiums", sa.mortgageInsurancePremiumsCents);
  requireClassified("gambling-losses", sa.gamblingLossesCents);
  requireClassified("other-itemized", sa.otherItemizedCents);
  requireClassified("impairment-related-work-expenses", sa.impairmentRelatedWorkExpensesCents);
  requireClassified("irc-1341-deduction", sa.irc1341DeductionCents);
  requireClassified("excess-educator-expenses", sa.excessEducatorExpensesCents);
  const form4684Total = sumSafeCents([
    result.federal.qualifiedDisasterLossCents ?? 0,
    result.federal.form4684?.scheduleALine15CasualtyLossCents ?? 0,
    result.federal.form4684?.sectionBScheduleALine16LossCents ?? 0,
  ]);
  requireClassified("form-4684-casualty-disaster", form4684Total);
  requireClassified("long-term-care-premiums", sa.medicalAdditions.ltcAllowedCents);
  requireClassified("medical-home-improvements", sa.medicalAdditions.homeImprovementsAllowedCents);
  const sc = sa.specializedCharity;
  requireClassified("charitable-volunteer-miles", sc.volunteerMileageCents);
  requireClassified("conservation-easement", sa.charitableConservationDeductibleCents);
  requireClassified(
    "charitable-gift-annuity",
    sumSafeCents([sc.giftAnnuityCashCents, sc.giftAnnuityNonCash30Cents, sc.giftAnnuityNonCash50Cents]),
  );
  requireClassified("residence-remainder", sumSafeCents([sc.residenceRemainder30Cents, sc.residenceRemainder50Cents]));
  requireClassified("museum-art-gift", sumSafeCents([sc.museumArt30Cents, sc.museumArt50Cents]));
  requireClassified("life-insurance-gift", sc.lifeInsurance50Cents);
  if (sa.secondHomeBoatOrRvQualified) {
    requireClassified("second-home-boat-rv", line(input.scheduleA?.secondHomeBoatOrRv?.interestCents ?? 0));
  }

  const exportedScheduleAGross = EMITTED_SCHEDULE_A_CODES.reduce(
    (sum, code) => sum + roundCents(-(codeTotals.get(code) ?? 0n), wholeDollar),
    0n,
  );
  const coveredTotal = exportedScheduleAGross + BigInt(coverage.totalAccountedCents);
  const engineTotal = BigInt(sa.itemizedBeforeSection68Cents);
  if (coveredTotal < engineTotal) {
    issues.push({ scope: "txf", code: "schedule_a_unaccounted_deduction", field: "schedule_a_total" });
  }
}
