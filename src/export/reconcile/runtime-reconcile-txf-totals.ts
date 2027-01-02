import { form1099KBusinessCentsForOwner } from "../../tax/core/info-return-totals.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { buildTxfUnexportedManifest } from "../federal/txf-unexported.js";
import { checkEqual, type ExportReconciliationIssue, roundCents } from "./runtime-reconcile-shared.js";

const EMITTED_W2_FED_WITHHELD_CODES = [461, 507] as const;
const EMITTED_NON_W2_FED_WITHHELD_CODES = [615, 616, 529, 532, 625, 558, 606, 611, 612] as const;

function sumCodeNeg(codeTotals: ReadonlyMap<number, bigint>, codes: readonly number[]): bigint {
  return codes.reduce((sum, code) => sum - (codeTotals.get(code) ?? 0n), 0n);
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
}
