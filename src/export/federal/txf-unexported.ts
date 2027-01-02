import { makeLineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { Form1099Sa, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { buildUnexportedAdjustmentsAndWithholding } from "./txf-unexported-adjustments.js";
import { buildObbbUnexported, buildScheduleFUnexported, buildTraderMtmUnexported } from "./txf-unexported-extra.js";
import { collectUnexportedStateWithholding } from "./txf-unexported-state-withholding.js";
import { type TxfUnexportedDescriptor, type TxfUnexportedManifest, withholdingDetail } from "./txf-unexported-types.js";

export type { TxfUnexportedDescriptor } from "./txf-unexported-types.js";

function isMsa1099Sa(form: Form1099Sa): boolean {
  return form.accountType === "archerMsa" || form.accountType === "maMsa";
}

export function buildTxfUnexportedManifest(input: TaxReturnInput, result?: TaxCalculationResult): TxfUnexportedManifest {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const mode = result?.federal.roundingMode ?? input.roundingMode;
  const math = makeLineMath(mode);
  const { line } = math;
  const byOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((f) => f.owner !== "spouse");
  const items: TxfUnexportedDescriptor[] = [];

  const w2gs = byOwner(input.formW2Gs);
  const w2gGross = sumSafeCents(w2gs.map((f) => f.box1GrossWinningsCents));
  const w2gFed = sumSafeCents(w2gs.map((f) => f.box4FederalWithholdingCents));
  const w2gState = sumSafeCents(
    w2gs.flatMap((f) => [f.box15StateWithholdingCents, ...(f.additionalStates ?? []).map((r) => r.withheldCents)]),
  );
  if (w2gs.length > 0 && (w2gGross > 0 || w2gFed > 0 || w2gState > 0)) {
    const wh = withholdingDetail(w2gFed, w2gState);
    const label = w2gs.length === 1 ? "Form W-2G" : `${w2gs.length} Forms W-2G`;
    items.push({
      key: "form-w2g",
      title: `Gambling winnings (Form W-2G: ${formatUsd(w2gGross)})`,
      notice: `${label} gambling winnings (${formatUsd(w2gGross)}${wh}) are not supported by TXF V042; enter each Form W-2G manually on Schedule 1, line 8b and federal/state withholding screens in desktop tax software.`,
      stepBody: `Enter ${label} manually: gross winnings ${formatUsd(w2gGross)}${wh}.`,
      amountCents: w2gGross,
      fedWithheldCents: w2gFed,
      stateWithheldCents: w2gState,
      adjustmentDeductionCents: 0,
    });
  }

  const gamblingCents = input.gamblingWinningsCents ?? 0;
  if (gamblingCents > 0) {
    items.push({
      key: "gambling-winnings",
      title: `Other gambling winnings (${formatUsd(gamblingCents)})`,
      notice: `Non-W-2G gambling winnings (${formatUsd(gamblingCents)}) are not supported by TXF V042; enter them manually on Schedule 1, line 8b in desktop tax software.`,
      stepBody: `Enter non-W-2G gambling winnings of ${formatUsd(gamblingCents)} manually on Schedule 1, line 8b.`,
      amountCents: gamblingCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  const f1099Ks = byOwner(input.form1099Ks);
  const kGross = sumSafeCents(f1099Ks.map((f) => f.box1aGrossAmountCents));
  const kBusinessGross = sumSafeCents(f1099Ks.filter((f) => f.isPersonalOrNonBusiness !== true).map((f) => f.box1aGrossAmountCents));
  const kFed = sumSafeCents(f1099Ks.map((f) => f.box4FederalWithholdingCents));
  const kState = sumSafeCents(
    f1099Ks.flatMap((f) => [f.box8StateWithholdingCents, ...(f.additionalStates ?? []).map((r) => r.withheldCents)]),
  );
  if (f1099Ks.length > 0 && (kGross > 0 || kFed > 0 || kState > 0)) {
    const wh = withholdingDetail(kFed, kState);
    const label = f1099Ks.length === 1 ? "Form 1099-K" : `${f1099Ks.length} Forms 1099-K`;
    items.push({
      key: "form-1099-k",
      title: `Payment card / third-party network transactions (Form 1099-K: ${formatUsd(kGross)})`,
      notice: `${label} gross payments (${formatUsd(kGross)}${wh}) are not supported by TXF V042; enter each Form 1099-K manually on Schedule C or the 1099-K screen and verify backup withholding in desktop tax software.`,
      stepBody: `Enter ${label} manually: Box 1a gross amount ${formatUsd(kGross)}${wh}.`,
      amountCents: kGross,
      fedWithheldCents: kFed,
      stateWithheldCents: kState,
      adjustmentDeductionCents: 0,
    });
  }

  const f1099SAs = byOwner(input.form1099SAs);
  const saGross = sumSafeCents(f1099SAs.map((f) => f.box1GrossDistributionCents));
  const saForm8889Gross = sumSafeCents(
    f1099SAs
      .filter((f) => !isMsa1099Sa(f) && f.distributionCode !== "6")
      .map((f) => line(Math.max(f.box1GrossDistributionCents, f.distributionCode === "4" ? (f.box4FmvOnDateOfDeathCents ?? 0) : 0))),
  );
  const saTaxable = result?.federal.hsa?.taxableIncomeCents ?? 0;
  if (f1099SAs.length > 0 && (saGross > 0 || saForm8889Gross > 0 || saTaxable > 0)) {
    const label = f1099SAs.length === 1 ? "Form 1099-SA" : `${f1099SAs.length} Forms 1099-SA`;
    const taxableText = saTaxable > 0 ? ` (${formatUsd(saTaxable)} taxable)` : "";
    items.push({
      key: "form-1099-sa",
      title: `HSA / MSA distributions (Form 1099-SA / Form 8889: ${formatUsd(saGross)})`,
      notice: `${label} distributions (${formatUsd(saGross)}${taxableText}) are not supported by TXF V042; enter Form 1099-SA and Form 8889 (or Form 8853 for MSA) manually in desktop tax software.`,
      stepBody: `Enter ${label} manually on Form 8889 (or Form 8853 for MSA): gross distributions ${formatUsd(saGross)}${taxableText}.`,
      amountCents: saGross,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  const f1099Qs = byOwner(input.form1099Qs);
  const qGross = sumSafeCents(f1099Qs.map((f) => f.box1GrossDistributionCents));
  const qRoundedGross = sumSafeCents(f1099Qs.map((f) => line(f.box1GrossDistributionCents)));
  const qTaxable = result?.federal.form1099Q?.totalTaxableEarningsCents ?? 0;
  if (f1099Qs.length > 0 && (qGross > 0 || qTaxable > 0)) {
    const label = f1099Qs.length === 1 ? "Form 1099-Q" : `${f1099Qs.length} Forms 1099-Q`;
    const taxableText = qTaxable > 0 ? ` (${formatUsd(qTaxable)} taxable earnings)` : "";
    items.push({
      key: "form-1099-q",
      title: `Education savings distributions (Form 1099-Q: ${formatUsd(qGross)})`,
      notice: `${label} distributions (${formatUsd(qGross)}${taxableText}) are not supported by TXF V042; enter each Form 1099-Q and qualified education expenses manually in desktop tax software.`,
      stepBody: `Enter ${label} manually: gross distributions ${formatUsd(qGross)}${taxableText}.`,
      amountCents: qGross,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  const s1231Cents = input.form4797Section1231GainCents;
  if (s1231Cents !== 0) {
    const kind = s1231Cents > 0 ? "gain" : "loss";
    items.push({
      key: "form-4797-1231",
      title: `Business property Section 1231 ${kind} (Form 4797: ${formatUsd(s1231Cents)})`,
      notice: `Form 4797 Section 1231 ${kind} (${formatUsd(s1231Cents)}) is not supported by TXF V042; enter Form 4797 Section 1231 activity manually in desktop tax software.`,
      stepBody: `Enter Form 4797 Section 1231 ${kind} (${formatUsd(s1231Cents)}) manually so it flows to Schedule D / Schedule 1.`,
      amountCents: s1231Cents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  const adj = buildUnexportedAdjustmentsAndWithholding(input, includesSpouse, result);
  const scheduleF = buildScheduleFUnexported(input, includesSpouse, math);
  const traderMtm = buildTraderMtmUnexported(input, includesSpouse, math);
  const obbb = buildObbbUnexported(input, includesSpouse, math, result);
  items.push(...scheduleF.items, ...traderMtm.items, ...obbb.items, ...adj.items);

  const stateWithholding = collectUnexportedStateWithholding(input, includesSpouse);
  items.push(...stateWithholding.items);

  const totalUnexportedFedWithheldCents = sumSafeCents([w2gFed, kFed, adj.capitalLotBackupWithholding.fedWithheldCents]);
  const totalUnexportedStateWithheldCents = sumSafeCents([w2gState, kState, stateWithholding.totalStateWithheldCents]);

  return {
    includesSpouse,
    items,
    w2g: { count: w2gs.length, grossWinningsCents: w2gGross, fedWithheldCents: w2gFed, stateWithheldCents: w2gState },
    gamblingWinnings: { amountCents: gamblingCents },
    form1099K: {
      count: f1099Ks.length,
      grossAmountCents: kGross,
      businessGrossCents: kBusinessGross,
      fedWithheldCents: kFed,
      stateWithheldCents: kState,
    },
    form1099Sa: {
      count: f1099SAs.length,
      grossDistributionCents: saGross,
      form8889GrossDistributionCents: saForm8889Gross,
      taxableIncomeCents: saTaxable,
    },
    form1099Q: {
      count: f1099Qs.length,
      grossDistributionCents: qGross,
      formRoundedGrossDistributionCents: qRoundedGross,
      taxableEarningsCents: qTaxable,
    },
    form4797: { section1231GainCents: s1231Cents },
    scheduleF: scheduleF.summary,
    traderMtm: traderMtm.summary,
    obbbDeductions: obbb.summary,
    seHealthInsurance: adj.seHealthInsurance,
    seRetirement: adj.seRetirement,
    iraDeduction: adj.iraDeduction,
    educatorExpenses: adj.educatorExpenses,
    manualStudentLoanInterest: adj.manualStudentLoanInterest,
    capitalLotBackupWithholding: adj.capitalLotBackupWithholding,
    form1099NecStateWithholding: stateWithholding.form1099NecStateWithholding,
    totalUnexportedFedWithheldCents,
    totalUnexportedStateWithheldCents,
    totalUnexportedAdjustmentsDeductionCents: adj.totalUnexportedAdjustmentsDeductionCents,
    hasMaterialOmissions: items.length > 0,
  };
}
