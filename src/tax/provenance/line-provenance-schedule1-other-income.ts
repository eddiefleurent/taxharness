import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import { summarizeNecAndMisc } from "../core/self-employment.js";
import type { Ctx } from "./line-provenance-support.js";

interface Schedule1OtherIncomeArgs {
  hsaOtherIncomeCents: number;
  form2555ExclusionCents: number;
  gambling: number;
  unemployment: number;
  alaska: number;
  stateRefund: number;
  excessBusinessLossLine8pCents: number;
}

export function schedule1OtherIncomeAttribution(
  input: Ctx["input"],
  fed: Ctx["fed"],
  args: Schedule1OtherIncomeArgs,
): { line8zCents: number; source: string; label: string } {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const math = makeLineMath(fed.roundingMode);
  const hsaResidualFor = (account: NonNullable<Ctx["fed"]["hsa"]>["primary"]) =>
    sumSafeCents([
      account.taxableIncomeCents,
      -account.taxableDistributionCents,
      -account.part3TotalIncomeCents,
      -account.earningsOnExcessCents,
    ]);
  const hsaResidualCents = fed.hsa
    ? sumSafeCents([hsaResidualFor(fed.hsa.primary), fed.hsa.spouse ? hsaResidualFor(fed.hsa.spouse) : 0])
    : 0;
  const hsaEarningsCents = fed.hsa ? sumSafeCents([fed.hsa.primary.earningsOnExcessCents, fed.hsa.spouse?.earningsOnExcessCents ?? 0]) : 0;
  const nolLine8aCents = fed.nolCarryforward?.schedule1Line8aCents ?? 0;
  const line8zCents = sumSafeCents([
    fed.otherIncomeCents,
    args.form2555ExclusionCents,
    -args.gambling,
    -args.alaska,
    -args.hsaOtherIncomeCents,
    -args.excessBusinessLossLine8pCents,
    -args.unemployment,
    -args.stateRefund,
    -nolLine8aCents,
  ]);
  const form1099QTaxableCents = fed.form1099Q?.totalTaxableEarningsCents ?? 0;
  const canceledDebtTaxableCents = fed.form982?.taxableCanceledDebtCents ?? 0;
  const adbTaxableCents = fed.individualBreaks?.acceleratedDeathBenefits?.taxableExcessCents ?? 0;
  const statutoryExclusionCents = fed.statutoryExclusions?.schedule1ExclusionAdjustmentCents ?? 0;
  const manualOtherIncomeCents = math.line(input.additionalIncomeCents ?? 0);
  const miscOtherIncomeCents = summarizeNecAndMisc(input, params, math).otherIncomeCents;
  const hasExplicit982 = (input.form982?.canceledDebtCents ?? 0) > 0;
  const has1099Cs = (input.form1099Cs ?? []).length > 0;
  const canceledDebtSources =
    canceledDebtTaxableCents === 0
      ? []
      : hasExplicit982
        ? ["input.form982"]
        : has1099Cs
          ? input.form982
            ? ["input.form1099Cs", "input.form982"]
            : ["input.form1099Cs"]
          : input.form982
            ? ["input.form982"]
            : [];
  const explicitAdb =
    input.acceleratedDeathBenefits &&
    ((input.acceleratedDeathBenefits.grossBenefitsReceivedCents ?? 0) > 0 ||
      (input.acceleratedDeathBenefits.grossLtcPaymentsCents ?? 0) > 0 ||
      (input.acceleratedDeathBenefits.qualifiedLtcPaymentsCents ?? 0) > 0 ||
      (input.acceleratedDeathBenefits.acceleratedDeathBenefitsCents ?? 0) > 0);
  const adbSources =
    adbTaxableCents === 0
      ? []
      : explicitAdb
        ? ["input.acceleratedDeathBenefits"]
        : (input.form1099Ltcs ?? []).length > 0
          ? input.acceleratedDeathBenefits
            ? ["input.acceleratedDeathBenefits", "input.form1099Ltcs"]
            : ["input.form1099Ltcs"]
          : input.acceleratedDeathBenefits
            ? ["input.acceleratedDeathBenefits"]
            : [];
  const hsaSources: string[] = [];
  if (fed.hsa && (hsaResidualCents !== 0 || hsaEarningsCents !== 0)) {
    if (hsaEarningsCents !== 0) hsaSources.push("input.form1099SAs");
    if (hsaResidualCents !== 0) hsaSources.push("input.w2s");
    if (input.hsa) hsaSources.push("input.hsa");
  }
  const otherIncomeSources = [
    ...(miscOtherIncomeCents !== 0 ? ["input.form1099Miscs"] : []),
    ...(hsaSources.length > 0 ? [hsaSources.join(" + ")] : []),
    ...(manualOtherIncomeCents !== 0 ? ["input.additionalIncomeCents"] : []),
    ...(form1099QTaxableCents !== 0 ? ["input.form1099Qs"] : []),
    ...canceledDebtSources,
    ...adbSources,
    ...(statutoryExclusionCents !== 0 ? ["input.statutoryExclusions"] : []),
  ];
  const source = otherIncomeSources.length > 0 ? otherIncomeSources.join(" + ") : "unattributed";
  const onlySource = otherIncomeSources.length === 1 ? otherIncomeSources[0] : undefined;
  const canceledDebtOnly = canceledDebtSources.length > 0 && otherIncomeSources.every((entry) => canceledDebtSources.includes(entry));
  const label =
    onlySource === "input.form1099Qs"
      ? "Other income (Form 1099-Q taxable earnings)"
      : onlySource === "input.form1099Miscs"
        ? "Other income (Form 1099-MISC)"
        : canceledDebtOnly
          ? "Other income (canceled debt)"
          : "Other income";
  return { line8zCents, source, label };
}
