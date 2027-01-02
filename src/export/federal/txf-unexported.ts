import { lotFederalWithheldCents } from "../../tax/core/capital-lot-withholding.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { Form1099Sa, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

type TxfUnexportedItemKey =
  | "form-w2g"
  | "gambling-winnings"
  | "form-1099-k"
  | "form-1099-sa"
  | "form-1099-q"
  | "form-4797-1231"
  | "se-health-insurance"
  | "se-retirement"
  | "ira-deduction"
  | "educator-expenses"
  | "manual-student-loan-interest"
  | "form-1099-b-backup-withholding"
  | "form-1099-nec-state-withholding";

export interface TxfUnexportedDescriptor {
  key: TxfUnexportedItemKey;
  title: string;
  notice: string;
  stepBody: string;
  amountCents: number;
  fedWithheldCents: number;
  stateWithheldCents: number;
  adjustmentDeductionCents: number;
}

interface TxfUnexportedManifest {
  includesSpouse: boolean;
  items: TxfUnexportedDescriptor[];
  w2g: { count: number; grossWinningsCents: number; fedWithheldCents: number; stateWithheldCents: number };
  gamblingWinnings: { amountCents: number };
  form1099K: { count: number; grossAmountCents: number; businessGrossCents: number; fedWithheldCents: number; stateWithheldCents: number };
  form1099Sa: { count: number; grossDistributionCents: number; form8889GrossDistributionCents: number; taxableIncomeCents: number };
  form1099Q: { count: number; grossDistributionCents: number; formRoundedGrossDistributionCents: number; taxableEarningsCents: number };
  form4797: { section1231GainCents: number };
  seHealthInsurance: { active: boolean; inputCents: number; deductionCents: number };
  seRetirement: { active: boolean; inputCents: number; deductionCents: number };
  iraDeduction: { active: boolean; inputCents: number; deductionCents: number };
  educatorExpenses: { active: boolean; inputCents: number; deductionCents: number };
  manualStudentLoanInterest: { active: boolean; inputCents: number; form1098ECents: number; deductionCents: number };
  capitalLotBackupWithholding: { count: number; fedWithheldCents: number };
  form1099NecStateWithholding: { count: number; stateWithheldCents: number };
  totalUnexportedFedWithheldCents: number;
  totalUnexportedStateWithheldCents: number;
  totalUnexportedAdjustmentsDeductionCents: number;
  hasMaterialOmissions: boolean;
}

function isMsa1099Sa(form: Form1099Sa): boolean {
  return form.accountType === "archerMsa" || form.accountType === "maMsa";
}

function withholdingDetail(fedCents: number, stateCents: number): string {
  const parts: string[] = [];
  if (fedCents > 0) parts.push(`${formatUsd(fedCents)} federal withholding`);
  if (stateCents > 0) parts.push(`${formatUsd(stateCents)} state withholding`);
  return parts.length > 0 ? ` and ${parts.join(", ")}` : "";
}

function adjustmentAmountDetail(inputCents: number, deductionCents: number, hasResult: boolean): string {
  if (hasResult && deductionCents > 0) {
    return deductionCents !== inputCents && inputCents > 0
      ? `${formatUsd(deductionCents)} allowed deduction (${formatUsd(inputCents)} entered)`
      : `${formatUsd(deductionCents)} deduction`;
  }
  return `${formatUsd(inputCents)} entered`;
}

export function buildTxfUnexportedManifest(input: TaxReturnInput, result?: TaxCalculationResult): TxfUnexportedManifest {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const mode = result?.federal.roundingMode ?? input.roundingMode;
  const { line } = makeLineMath(mode);
  const byOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((f) => f.owner !== "spouse");
  const hasResult = result !== undefined;
  const breaks = result?.federal.individualBreaks;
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

  const seHealthOwner = input.seHealthInsurance?.owner ?? input.scheduleCOwner;
  const seHealthIncluded = Boolean(input.seHealthInsurance && (includesSpouse || seHealthOwner !== "spouse"));
  const seHealthInputCents = seHealthIncluded
    ? sumSafeCents([input.seHealthInsurance?.premiumsPaidCents ?? 0, input.seHealthInsurance?.ltcPremiumsPaidCents ?? 0])
    : 0;
  const seHealthDedCents = seHealthIncluded ? (breaks?.seHealthInsurance?.deductionCents ?? 0) : 0;
  const seHealthActive = seHealthIncluded && (seHealthInputCents > 0 || seHealthDedCents > 0);
  if (seHealthActive) {
    const detail = adjustmentAmountDetail(seHealthInputCents, seHealthDedCents, hasResult);
    items.push({
      key: "se-health-insurance",
      title: `Self-employed health insurance deduction (${formatUsd(hasResult && seHealthDedCents > 0 ? seHealthDedCents : seHealthInputCents)})`,
      notice: `Self-employed health insurance deduction (${detail}, Schedule 1 line 17 / Form 7206) is not supported by TXF V042; enter premiums manually in desktop tax software.`,
      stepBody: `Enter self-employed health insurance (${detail}) manually on Schedule 1, line 17 (Form 7206).`,
      amountCents: seHealthInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: seHealthDedCents,
    });
  }

  const bizSepCents = sumSafeCents(byOwner(input.scheduleCBusinesses).map((b) => b.sepContributionCents ?? 0));
  const topPlan = input.seRetirement;
  const topPlanOwner = topPlan?.owner ?? input.scheduleCOwner;
  const topPlanIncluded = Boolean(topPlan && (includesSpouse || topPlanOwner !== "spouse"));
  const seRetInputCents =
    bizSepCents > 0
      ? bizSepCents
      : topPlanIncluded && topPlan
        ? sumSafeCents([topPlan.employerContributionCents, topPlan.employeeDeferralCents])
        : 0;
  const seRetDedCents = breaks?.seRetirement?.deductionCents ?? 0;
  const seRetActive = seRetInputCents > 0 || seRetDedCents > 0;
  if (seRetActive) {
    const detail = adjustmentAmountDetail(seRetInputCents, seRetDedCents, hasResult);
    items.push({
      key: "se-retirement",
      title: `Self-employed retirement plan deduction (${formatUsd(hasResult && seRetDedCents > 0 ? seRetDedCents : seRetInputCents)})`,
      notice: `Self-employed SEP/SIMPLE/Solo 401(k) retirement deduction (${detail}, Schedule 1 line 16) is not supported by TXF V042; enter contributions manually in desktop tax software.`,
      stepBody: `Enter self-employed retirement plan contributions (${detail}) manually on Schedule 1, line 16.`,
      amountCents: seRetInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: seRetDedCents,
    });
  }

  const iraInputCents = sumSafeCents([
    input.iraDeduction?.primary?.traditionalContributionCents ?? 0,
    includesSpouse ? (input.iraDeduction?.spouse?.traditionalContributionCents ?? 0) : 0,
  ]);
  const iraDedCents = breaks?.iraDeduction?.deductionCents ?? 0;
  const iraActive = iraInputCents > 0 || iraDedCents > 0;
  if (iraActive) {
    const detail = adjustmentAmountDetail(iraInputCents, iraDedCents, hasResult);
    items.push({
      key: "ira-deduction",
      title: `Traditional IRA deduction (${formatUsd(hasResult && iraDedCents > 0 ? iraDedCents : iraInputCents)})`,
      notice: `Traditional IRA deduction (${detail}, Schedule 1 line 20) is not supported by TXF V042; enter traditional IRA contributions manually in desktop tax software.`,
      stepBody: `Enter traditional IRA contributions (${detail}) manually on Schedule 1, line 20.`,
      amountCents: iraInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: iraDedCents,
    });
  }

  const ed = input.educatorExpenses;
  const edInputCents = ed
    ? sumSafeCents([
        ed.primaryEligibleEducator ? ed.primaryExpensesCents : 0,
        includesSpouse && ed.spouseEligibleEducator ? ed.spouseExpensesCents : 0,
      ])
    : 0;
  const edDedCents = breaks?.educatorExpenses?.deductionCents ?? 0;
  const edActive = edInputCents > 0 || edDedCents > 0;
  if (edActive) {
    const detail = adjustmentAmountDetail(edInputCents, edDedCents, hasResult);
    items.push({
      key: "educator-expenses",
      title: `Educator expenses deduction (${formatUsd(hasResult && edDedCents > 0 ? edDedCents : edInputCents)})`,
      notice: `Educator expenses deduction (${detail}, Schedule 1 line 11) is not supported by TXF V042; enter qualified educator expenses manually in desktop tax software.`,
      stepBody: `Enter qualified educator expenses (${detail}) manually on Schedule 1, line 11.`,
      amountCents: edInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0 + edDedCents,
    });
  }

  const form1098ECents = sumSafeCents(byOwner(input.form1098Es).map((f) => f.box1StudentLoanInterestCents));
  const sli = input.studentLoanInterest;
  const manualSliInputCents = sli
    ? includesSpouse
      ? sumSafeCents([sli.interestPaidCents, sli.spouseInterestPaidCents ?? 0])
      : sli.owner === "spouse"
        ? 0
        : sli.interestPaidCents
    : 0;
  const sliDedCents = breaks?.studentLoanInterest?.deductionCents ?? 0;
  const manualSliActive = manualSliInputCents > 0;
  if (manualSliActive) {
    const dedNote = hasResult && form1098ECents === 0 && sliDedCents > 0 ? ` (${formatUsd(sliDedCents)} allowed deduction)` : "";
    items.push({
      key: "manual-student-loan-interest",
      title: `Manual student loan interest (${formatUsd(manualSliInputCents)})`,
      notice: `Manual student loan interest (${formatUsd(manualSliInputCents)}${dedNote}, Schedule 1 line 21) is not exported on TXF N636; enter it manually in desktop tax software.`,
      stepBody: `Enter manual student loan interest of ${formatUsd(manualSliInputCents)}${dedNote} on Schedule 1, line 21.`,
      amountCents: manualSliInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: form1098ECents === 0 ? sliDedCents : 0,
    });
  }

  const includedLots = byOwner(input.capitalLots);
  const lotsWithFed = includedLots.filter((lot) => (lot.box4FedWithheldCents ?? 0) > 0);
  const lotFedWithheld = lotFederalWithheldCents(includedLots);
  if (lotFedWithheld > 0) {
    items.push({
      key: "form-1099-b-backup-withholding",
      title: `1099-B / 1099-DA Box 4 backup withholding (${formatUsd(lotFedWithheld)})`,
      notice: `1099-B / 1099-DA Box 4 federal backup withholding (${formatUsd(lotFedWithheld)}) is not carried by TXF Form 8949 records; enter Box 4 backup withholding manually in desktop tax software so Form 1040 line 25b matches.`,
      stepBody: `Enter 1099-B / 1099-DA Box 4 federal backup withholding (${formatUsd(lotFedWithheld)}) manually on the brokerage / withholding screen.`,
      amountCents: lotFedWithheld,
      fedWithheldCents: lotFedWithheld,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  const includedNecs = byOwner(input.form1099Necs);
  const necsWithState = includedNecs.filter(
    (f) => (f.stateWithheldCents ?? 0) > 0 || (f.additionalStates ?? []).some((r) => r.withheldCents > 0),
  );
  const necStateWithheld = sumSafeCents(
    includedNecs.flatMap((f) => [f.stateWithheldCents ?? 0, ...(f.additionalStates ?? []).map((r) => r.withheldCents)]),
  );
  if (necStateWithheld > 0) {
    items.push({
      key: "form-1099-nec-state-withholding",
      title: `1099-NEC state tax withholding (${formatUsd(necStateWithheld)})`,
      notice: `1099-NEC Box 5 state tax withholding (${formatUsd(necStateWithheld)}) is not supported by TXF V042; enter 1099-NEC state withholding manually in desktop tax software.`,
      stepBody: `Enter 1099-NEC state tax withholding (${formatUsd(necStateWithheld)}) manually on the 1099-NEC / state withholding screen.`,
      amountCents: necStateWithheld,
      fedWithheldCents: 0,
      stateWithheldCents: necStateWithheld,
      adjustmentDeductionCents: 0,
    });
  }

  const totalUnexportedFedWithheldCents = sumSafeCents([w2gFed, kFed, lotFedWithheld]);
  const totalUnexportedStateWithheldCents = sumSafeCents([w2gState, kState, necStateWithheld]);
  const totalUnexportedAdjustmentsDeductionCents = sumSafeCents([seHealthDedCents, seRetDedCents, iraDedCents, edDedCents]);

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
    seHealthInsurance: { active: seHealthActive, inputCents: seHealthInputCents, deductionCents: seHealthDedCents },
    seRetirement: { active: seRetActive, inputCents: seRetInputCents, deductionCents: seRetDedCents },
    iraDeduction: { active: iraActive, inputCents: iraInputCents, deductionCents: iraDedCents },
    educatorExpenses: { active: edActive, inputCents: edInputCents, deductionCents: edDedCents },
    manualStudentLoanInterest: { active: manualSliActive, inputCents: manualSliInputCents, form1098ECents, deductionCents: sliDedCents },
    capitalLotBackupWithholding: { count: lotsWithFed.length, fedWithheldCents: lotFedWithheld },
    form1099NecStateWithholding: { count: necsWithState.length, stateWithheldCents: necStateWithheld },
    totalUnexportedFedWithheldCents,
    totalUnexportedStateWithheldCents,
    totalUnexportedAdjustmentsDeductionCents,
    hasMaterialOmissions: items.length > 0,
  };
}
