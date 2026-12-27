import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import {
  BASIS_LOSS_CATEGORIES,
  type BasisLossCategory,
  type PartnershipBasisInput,
  SCORP_INCREASE_FIELDS,
  type SCorpBasisInput,
  type ShareholderLoan,
} from "./core/schemas-pass-through.js";
import { zip } from "./core/zip.js";

const OPEN_ACCOUNT_NOTE_THRESHOLD_CENTS = 2_500_000;

export interface BasisLossRow {
  category: BasisLossCategory;
  currentCents: number;
  carryoverInCents: number;
  allowedFromStockCents: number;
  allowedFromDebtCents: number;
  carryoverOutCents: number;
}

interface ShareholderLoanResult {
  id: string;
  kind: ShareholderLoan["kind"];
  line16BeginningBalanceCents: number;
  line17AdditionalLoansCents: number;
  line18BalanceBeforeRepaymentCents: number;
  line19RepaymentCents: number;
  line20EndingBalanceCents: number;
  line21BeginningDebtBasisCents: number;
  line23RestorationCents: number;
  line24DebtBasisBeforeRepaymentCents: number;
  line26NontaxableRepaymentCents: number;
  line27DebtBasisBeforeReductionsCents: number;
  line28NondeductibleInExcessCents: number;
  line29DebtBasisBeforeLossesCents: number;
  line30LossesInExcessCents: number;
  line31EndingDebtBasisCents: number;
  line34RepaymentGainCents: number;
  repaymentGainCharacter: "ordinary" | "capital_long" | "capital_short";
}

export interface Form7203Result {
  id: string;
  entityName: string;
  line1BeginningStockBasisCents: number;
  line2CapitalContributionsCents: number;
  line4IncreasesCents: number;
  line5BeforeDistributionsCents: number;
  line6DistributionsCents: number;
  distributionGainCents: number;
  distributionGainTerm: "long" | "short";
  line7AfterDistributionsCents: number;
  line9NondeductibleCents: number;
  line10BeforeLossesCents: number;
  line11AllowedFromStockCents: number;
  line12DebtRestorationCents: number;
  line13OtherDecreasesCents: number;
  line15EndingStockBasisCents: number;
  netIncreaseCents: number;
  nondeductibleCarryoverOutCents: number;
  losses: BasisLossRow[];
  loans: ShareholderLoanResult[];
  allowedLossCents: number;
  suspendedLossCents: number;
  warnings: EngineWarning[];
}

export interface PartnershipBasisResult {
  id: string;
  entityName: string;
  basisBeforeDistributionsCents: number;
  distributionsCents: number;
  section731GainCents: number;
  section731GainTerm: "long" | "short";
  basisBeforeLossesCents: number;
  losses: BasisLossRow[];
  allowedLossCents: number;
  suspendedLossCents: number;
  endingBasisCents: number;
}

function roundHalfUp(numerator: bigint, denominator: bigint): number {
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

export function proRataShares<const W extends readonly number[]>(total: number, weights: W): { -readonly [K in keyof W]: number };
export function proRataShares(total: number, weights: readonly number[]): number[] {
  const whole = sumSafeCents(weights);
  if (whole === 0) return weights.map(() => 0);
  const capped = Math.max(0, Math.min(total, whole));
  let cumulative = 0;
  let allocated = 0;
  return weights.map((weight) => {
    cumulative = sumSafeCents([cumulative, weight]);
    const next = roundHalfUp(BigInt(capped) * BigInt(cumulative), BigInt(whole));
    const share = sumSafeCents([next, -allocated]);
    allocated = next;
    return share;
  });
}

function nontaxableRepayment(repayment: number, basis: number, balance: number): number {
  if (balance <= 0) return 0;
  return Math.min(repayment, roundHalfUp(BigInt(repayment) * BigInt(basis), BigInt(balance)));
}

function lossAmounts(losses: SCorpBasisInput["losses"]) {
  return BASIS_LOSS_CATEGORIES.map((category) => ({
    category,
    currentCents: losses[category]?.currentCents ?? 0,
    carryoverInCents: losses[category]?.carryoverCents ?? 0,
  }));
}

function allocateLosses(losses: SCorpBasisInput["losses"], stockAvailable: number, debtAvailable: number): BasisLossRow[] {
  const rows = lossAmounts(losses);
  const totals = rows.map((row) => sumSafeCents([row.currentCents, row.carryoverInCents]));
  const remaining = zip(totals, proRataShares(stockAvailable, totals)).map(([total, stock]) => ({ total, stock }));
  const fromDebt = proRataShares(
    debtAvailable,
    remaining.map((r) => sumSafeCents([r.total, -r.stock])),
  );
  return zip(zip(rows, remaining), fromDebt).map(([[row, r], debt]) => ({
    ...row,
    allowedFromStockCents: r.stock,
    allowedFromDebtCents: debt,
    carryoverOutCents: sumSafeCents([r.total, -r.stock, -debt]),
  }));
}

function repaymentCharacter(loan: ShareholderLoan, endingBalance: number): ShareholderLoanResult["repaymentGainCharacter"] {
  const note = loan.kind === "formal_note" || endingBalance > OPEN_ACCOUNT_NOTE_THRESHOLD_CENTS;
  if (!note) return "ordinary";
  return loan.heldOverOneYear ? "capital_long" : "capital_short";
}

export function calculateForm7203(input: SCorpBasisInput): Form7203Result {
  const warnings: EngineWarning[] = [];
  const line4 = sumSafeCents(SCORP_INCREASE_FIELDS.map((field) => input.increases[field] ?? 0));
  const line5 = sumSafeCents([input.beginningStockBasisCents, input.capitalContributionsCents, line4]);
  const line6 = input.distributionsCents;
  const distributionGainCents = Math.max(0, sumSafeCents([line6, -line5]));
  const line7 = Math.max(0, sumSafeCents([line5, -line6]));
  const line9 = sumSafeCents([
    input.nondeductibleExpensesCents,
    input.oilGasDepletionCents,
    input.businessCreditBasisReductionCents,
    input.nondeductibleCarryoverCents,
  ]);
  const lossTotal = sumSafeCents(lossAmounts(input.losses).flatMap((row) => [row.currentCents, row.carryoverInCents]));
  const netIncreaseCents = sumSafeCents([line4, -line6, -line9, -lossTotal]);
  const loansIn = input.loans.map((loan) => ({ loan, direct: loan.kind !== "guarantee" }));
  if (loansIn.some((l) => !l.direct))
    warnings.push({
      code: "FORM_7203_GUARANTEED_DEBT_EXCLUDED",
      message: `${input.entityName}: guaranteed entity debt gives no debt basis (IRC 1366(d)(1)(B)); it was left out.`,
    });
  const priorReduction = loansIn.map((l) =>
    l.direct ? Math.max(0, sumSafeCents([l.loan.beginningBalanceCents, -l.loan.beginningDebtBasisCents])) : 0,
  );
  const priorityLoan = loansIn.map((l) => {
    const balance = sumSafeCents([l.loan.beginningBalanceCents, l.loan.additionalLoansCents]);
    const basisBefore = sumSafeCents([l.loan.beginningDebtBasisCents, l.loan.additionalLoansCents]);
    return nontaxableRepayment(l.loan.repaymentCents, basisBefore, balance) < l.loan.repaymentCents;
  });
  const availableIncrease = Math.max(0, netIncreaseCents);
  const repaidReduction = zip(priorityLoan, priorReduction).map(([priority, red]) => (priority ? red : 0));
  const repaidRestoration = proRataShares(availableIncrease, repaidReduction);
  const remainingIncrease = sumSafeCents([availableIncrease, -sumSafeCents(repaidRestoration)]);
  const unrepaidReduction = zip(priorityLoan, priorReduction).map(([priority, red]) => (priority ? 0 : red));
  const unrepaidRestoration = proRataShares(remainingIncrease, unrepaidReduction);
  const restoration = zip(repaidRestoration, unrepaidRestoration).map(([a, b]) => sumSafeCents([a, b]));
  const line12 = sumSafeCents(restoration);
  const elect = input.electLossesBeforeNondeductible;
  const nondedFromStock = elect ? 0 : Math.min(line7, line9);
  const line10 = sumSafeCents([line7, -nondedFromStock]);
  const stockForLosses = Math.max(0, sumSafeCents([line10, -line12]));
  const staged = zip(loansIn, restoration).map(([{ loan, direct }, restored]) => {
    const basis = direct ? loan.beginningDebtBasisCents : 0;
    const balance = sumSafeCents([loan.beginningBalanceCents, loan.additionalLoansCents]);
    const before = sumSafeCents([basis, direct ? loan.additionalLoansCents : 0, restored]);
    const nontaxable = direct ? nontaxableRepayment(loan.repaymentCents, before, balance) : loan.repaymentCents;
    return { loan, basis, balance, restored, before, nontaxable, line27: sumSafeCents([before, -nontaxable]) };
  });
  const nondedExcess = elect ? 0 : sumSafeCents([line9, -nondedFromStock]);
  const withNonded = zip(
    staged,
    proRataShares(
      nondedExcess,
      staged.map((s) => s.line27),
    ),
  ).map(([s, nonded]) => ({ ...s, nonded, line29: Math.max(0, sumSafeCents([s.line27, -nonded])) }));
  const losses = allocateLosses(input.losses, stockForLosses, sumSafeCents(withNonded.map((s) => s.line29)));
  const line11 = sumSafeCents(losses.map((row) => row.allowedFromStockCents));
  const debtLoss = proRataShares(
    sumSafeCents(losses.map((row) => row.allowedFromDebtCents)),
    withNonded.map((s) => s.line29),
  );
  const afterLoss = zip(withNonded, debtLoss).map(([s, loss]) => ({ ...s, loss, afterLoss: sumSafeCents([s.line29, -loss]) }));
  const stockAfterLosses = sumSafeCents([stockForLosses, -line11]);
  const electStock = elect ? Math.min(stockAfterLosses, line9) : 0;
  const electDebt = proRataShares(
    sumSafeCents([elect ? line9 : 0, -electStock]),
    afterLoss.map((s) => s.afterLoss),
  );
  const nondeductibleCarryoverOutCents = elect ? sumSafeCents([line9, -electStock, -sumSafeCents(electDebt)]) : 0;
  const line15 = Math.max(0, sumSafeCents([stockAfterLosses, -electStock, -input.otherDecreasesCents]));
  const loans = zip(afterLoss, electDebt).map(([s, extra]): ShareholderLoanResult => {
    const ending = sumSafeCents([s.balance, -s.loan.repaymentCents]);
    if (s.loan.kind === "open_account" && ending > OPEN_ACCOUNT_NOTE_THRESHOLD_CENTS)
      warnings.push({
        code: "FORM_7203_OPEN_ACCOUNT_AS_NOTE",
        message: `${input.entityName}: open-account debt ${s.loan.id} is over $25,000 at year end and is treated as a written note (Reg. 1.1367-2(a)(2)(iii)).`,
      });
    return {
      id: s.loan.id,
      kind: s.loan.kind,
      line16BeginningBalanceCents: s.loan.beginningBalanceCents,
      line17AdditionalLoansCents: s.loan.additionalLoansCents,
      line18BalanceBeforeRepaymentCents: s.balance,
      line19RepaymentCents: s.loan.repaymentCents,
      line20EndingBalanceCents: ending,
      line21BeginningDebtBasisCents: s.basis,
      line23RestorationCents: s.restored,
      line24DebtBasisBeforeRepaymentCents: s.before,
      line26NontaxableRepaymentCents: s.nontaxable,
      line27DebtBasisBeforeReductionsCents: s.line27,
      line28NondeductibleInExcessCents: sumSafeCents([s.nonded, extra]),
      line29DebtBasisBeforeLossesCents: s.line29,
      line30LossesInExcessCents: s.loss,
      line31EndingDebtBasisCents: sumSafeCents([s.afterLoss, -extra]),
      line34RepaymentGainCents: Math.max(0, sumSafeCents([s.loan.repaymentCents, -s.nontaxable])),
      repaymentGainCharacter: repaymentCharacter(s.loan, ending),
    };
  });
  const allowedLossCents = sumSafeCents(losses.map((row) => sumSafeCents([row.allowedFromStockCents, row.allowedFromDebtCents])));
  return {
    id: input.id,
    entityName: input.entityName,
    line1BeginningStockBasisCents: input.beginningStockBasisCents,
    line2CapitalContributionsCents: input.capitalContributionsCents,
    line4IncreasesCents: line4,
    line5BeforeDistributionsCents: line5,
    line6DistributionsCents: line6,
    distributionGainCents,
    distributionGainTerm: input.stockHeldOverOneYear ? "long" : "short",
    line7AfterDistributionsCents: line7,
    line9NondeductibleCents: line9,
    line10BeforeLossesCents: line10,
    line11AllowedFromStockCents: line11,
    line12DebtRestorationCents: line12,
    line13OtherDecreasesCents: input.otherDecreasesCents,
    line15EndingStockBasisCents: line15,
    netIncreaseCents,
    nondeductibleCarryoverOutCents,
    losses,
    loans,
    allowedLossCents,
    suspendedLossCents: sumSafeCents(losses.map((row) => row.carryoverOutCents)),
    warnings,
  };
}

export function calculatePartnershipBasis(input: PartnershipBasisInput): PartnershipBasisResult {
  const before = sumSafeCents([input.beginningBasisCents, input.contributionsCents, input.liabilityIncreaseCents, input.incomeCents]);
  const distributions = sumSafeCents([input.distributionsCents, input.liabilityDecreaseCents]);
  const section731GainCents = Math.max(0, sumSafeCents([distributions, -before]));
  const afterDistributions = Math.max(0, sumSafeCents([before, -distributions]));
  const basisBeforeLossesCents = Math.max(0, sumSafeCents([afterDistributions, -input.nondeductibleExpensesCents]));
  const losses = allocateLosses(input.losses, basisBeforeLossesCents, 0);
  const allowedLossCents = sumSafeCents(losses.map((row) => row.allowedFromStockCents));
  return {
    id: input.id,
    entityName: input.entityName,
    basisBeforeDistributionsCents: before,
    distributionsCents: distributions,
    section731GainCents,
    section731GainTerm: input.interestHeldOverOneYear ? "long" : "short",
    basisBeforeLossesCents,
    losses,
    allowedLossCents,
    suspendedLossCents: sumSafeCents(losses.map((row) => row.carryoverOutCents)),
    endingBasisCents: sumSafeCents([basisBeforeLossesCents, -allowedLossCents]),
  };
}
