import type { EngineWarning } from "./core/engine-warning.js";
import { makeLineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { Form1116CategoryIncome, Form1116PassiveResult } from "./foreign-tax-credit.js";
import type { ForeignTaxVintage, VintageLedger } from "./form-1116-vintage-ledger.js";

export type { ForeignTaxVintage, VintageLedger } from "./form-1116-vintage-ledger.js";

export type Form1116BasketKey = "passive" | "general" | "foreignBranch" | "section951a";

export interface Form1116Line16LossAccounts {
  usSourceTaxableIncomeCents?: number;
  priorOflByBasket?: Partial<Record<Form1116BasketKey, number>>;
  priorOdlByBasket?: Partial<Record<Form1116BasketKey, number>>;
  priorSllMatrix?: Partial<Record<Form1116BasketKey, Partial<Record<Form1116BasketKey, number>>>>;
  oflRecapturePercent?: number;
  odlRecapturePercent?: number;
}

export interface Form1116Line16BasketAdjustment {
  preLine16NetCents: number;
  sllAllocatedInCents: number;
  sllRecapturedOutCents: number;
  sllRecapturedInCents: number;
  oflRecapturedCents: number;
  odlRecapturedCents: number;
  line16AdjustmentCents: number;
  postLine16NetCents: number;
}

export interface Form1116Line16Result extends Partial<Record<Form1116BasketKey, Form1116PassiveResult>> {
  adjustments: Partial<Record<Form1116BasketKey, Form1116Line16BasketAdjustment>>;
  sllCreatedCents: number;
  oflCreatedCents: number;
  odlCreatedCents: number;
  remainingOflByBasket: Record<Form1116BasketKey, number>;
  remainingOdlByBasket: Record<Form1116BasketKey, number>;
}

export interface Section911BranchAllocationInputs {
  generalGrossCents: number;
  generalExpensesCents: number;
  generalTaxPaidCents: number;
  branchGrossCents: number;
  branchExpensesCents: number;
  branchTaxPaidCents: number;
  feieExclusionCents: number;
  housingExclusionCents: number;
  housingDeductionCents: number;
  disallowedDeductionsCents: number;
  generalEarnedIncomeCents: number;
  branchEarnedIncomeCents: number;
  generalSelfEmploymentCents?: number;
  branchSelfEmploymentCents?: number;
  foreignTaxOnEarnedIncomeCents?: number;
}

export interface Section911BranchAllocationResult {
  generalIncome: Form1116CategoryIncome;
  branchIncome: Form1116CategoryIncome;
  generalExclusionCents: number;
  branchExclusionCents: number;
  generalHousingDeductionCents: number;
  branchHousingDeductionCents: number;
  generalDisallowedDeductionsCents: number;
  branchDisallowedDeductionsCents: number;
  generalDisallowedForeignTaxCents: number;
  branchDisallowedForeignTaxCents: number;
  generalCreditableTaxCents: number;
  branchCreditableTaxCents: number;
}

export interface AmtBasketCarryoverResult {
  basket: ForeignTaxVintage["basket"];
  foreignTaxPaidCents: number;
  priorAmtCarryforwardCents: number;
  amtAllowedCreditCents: number;
  amtCarryforwardOutCents: number;
  vintages: VintageLedger;
}

function partitionVintages(
  taxYear: number,
  roundingMode: TaxReturnInput["roundingMode"],
  basket: ForeignTaxVintage["basket"],
  entries: readonly ForeignTaxVintage[],
) {
  const active: ForeignTaxVintage[] = [];
  const expiredVintages: ForeignTaxVintage[] = [];
  const math = makeLineMath(roundingMode);
  const totals = new Map<number, number>();
  for (const vintage of entries) {
    if (vintage.taxYear >= taxYear) throw new RangeError("Foreign tax carryforwards require a prior tax year");
    const year = vintage.taxYear;
    totals.set(year, sumSafeCents([totals.get(year) ?? 0, vintage.amountCents]));
  }
  for (const [entryYear, rawAmountCents] of totals) {
    const vintage = { basket, taxYear: entryYear, amountCents: math.line(rawAmountCents) };
    if (vintage.amountCents > 0) (taxYear - vintage.taxYear > 10 ? expiredVintages : active).push(vintage);
  }
  active.sort((a, b) => a.taxYear - b.taxYear);
  const priorCents = sumSafeCents(active.map((v) => v.amountCents));
  const expiredCents = sumSafeCents(expiredVintages.map((v) => v.amountCents));
  return { active, expiredVintages, priorCents, expiredCents };
}

function settleFifoLedger(
  taxYear: number,
  basket: ForeignTaxVintage["basket"],
  active: readonly ForeignTaxVintage[],
  expiredVintages: ForeignTaxVintage[],
  expiredCents: number,
  foreignTaxPaidCents: number,
  allowedCreditCents: number,
  warnings: EngineWarning[],
  labelPrefix: string,
): VintageLedger {
  const net = sumSafeCents([allowedCreditCents, -foreignTaxPaidCents]);
  const appliedCarryforwardCents = Math.max(0, net);
  const currentExcessCents = Math.max(0, -net);
  let unused = appliedCarryforwardCents;
  const remainingVintages: ForeignTaxVintage[] = [];
  for (const vintage of active) {
    const used = Math.min(unused, vintage.amountCents);
    unused = sumSafeCents([unused, -used]);
    const amountCents = sumSafeCents([vintage.amountCents, -used]);
    if (amountCents) remainingVintages.push({ ...vintage, amountCents });
  }
  if (currentExcessCents) remainingVintages.push({ basket, taxYear, amountCents: currentExcessCents });
  if (expiredCents)
    warnings.push({
      code: "FTC_FORM_1116_EXPIRED",
      message: `${labelPrefix} ${basket} carryforwards of ${formatUsd(expiredCents)} expired after 10 years and were excluded.`,
      target: { section: "review-section-advanced-forms-form1116" },
    });
  return { expiredVintages, expiredCents, appliedCarryforwardCents, currentExcessCents, remainingVintages };
}

export function basketVintages(input: TaxReturnInput, basket: ForeignTaxVintage["basket"], scalar: number) {
  const entries = input.foreignTaxCreditVintages?.filter((v) => v.basket === basket);
  if (!entries || (!entries.length && scalar > 0)) return undefined;
  const { active, expiredVintages, priorCents, expiredCents } = partitionVintages(input.taxYear, input.roundingMode, basket, entries);
  function settle(result: Form1116PassiveResult, warnings: EngineWarning[]) {
    result.vintages = settleFifoLedger(
      input.taxYear,
      basket,
      active,
      expiredVintages,
      expiredCents,
      result.foreignTaxPaidCents,
      result.allowedCreditCents,
      warnings,
      "Form 1116",
    );
  }
  return { priorCents, expiredCents, settle };
}

export function amtBasketVintages(
  taxYear: number,
  roundingMode: TaxReturnInput["roundingMode"],
  basket: ForeignTaxVintage["basket"],
  entries: readonly ForeignTaxVintage[] | undefined,
  scalarPriorCents = 0,
) {
  const math = makeLineMath(roundingMode);
  const filtered = entries?.filter((v) => v.basket === basket);
  const partitioned: ReturnType<typeof partitionVintages> = !filtered?.length
    ? { active: [], expiredVintages: [], priorCents: math.line(Math.max(0, scalarPriorCents)), expiredCents: 0 }
    : partitionVintages(taxYear, roundingMode, basket, filtered);
  function settleAmt(foreignTaxPaidCents: number, amtAllowedCreditCents: number, warnings: EngineWarning[]): AmtBasketCarryoverResult {
    const paidCents = math.line(Math.max(0, foreignTaxPaidCents));
    const totalAvailableCents = sumSafeCents([paidCents, partitioned.priorCents]);
    const allowedCents = Math.min(math.line(Math.max(0, amtAllowedCreditCents)), totalAvailableCents);
    const amtCarryforwardOutCents = sumSafeCents([totalAvailableCents, -allowedCents]);
    const vintages = settleFifoLedger(
      taxYear,
      basket,
      partitioned.active,
      partitioned.expiredVintages,
      partitioned.expiredCents,
      paidCents,
      allowedCents,
      warnings,
      "AMT Form 1116",
    );
    return {
      basket,
      foreignTaxPaidCents: paidCents,
      priorAmtCarryforwardCents: partitioned.priorCents,
      amtAllowedCreditCents: allowedCents,
      amtCarryforwardOutCents,
      vintages,
    };
  }
  return { priorCents: partitioned.priorCents, expiredCents: partitioned.expiredCents, settleAmt };
}
