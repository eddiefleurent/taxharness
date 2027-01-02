import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionallyExact, expectDefined, formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import {
  amtCategoryIncome,
  buildBasketQdcgInputs,
  calculateForm1116PassiveCredit,
  computePassiveBasket,
  directForeignTaxCreditCapCents,
  type ForeignTaxCreditContext,
  type Form1116BasketSummary,
  type Form1116PassiveResult,
  foreignTaxCreditAllowance,
  foreignTaxCreditAllowanceForParams,
  generalCategoryIncome,
  line3eWorldwideGrossIncomeCents,
  line18TaxableIncomeCents,
  totalForeignPassiveIncomeCents,
} from "./foreign-tax-credit.js";
import { resolveExtendedForm1116Baskets } from "./form-1116-extended.js";
import { buildBasketInterestInputs } from "./form-1116-interest.js";
import {
  basketVintages,
  type Form1116BasketKey,
  type Form1116Line16BasketAdjustment,
  type Form1116Line16LossAccounts,
  type Form1116Line16Result,
} from "./form-1116-vintages.js";
import { buildForm1116BasketResolution, passiveBasketWarnings } from "./form-1116-warnings.js";
import { section904jDirectWarnings, section904jForm1116Warnings } from "./section-904j.js";

export type { Form1116BasketKey };

const BASKET_KEYS: readonly Form1116BasketKey[] = ["passive", "general", "foreignBranch", "section951a"];
const pos = (v: number | undefined) => Math.max(0, v ?? 0);
const clampPct = (v: number | undefined) => (v === undefined ? 50 : Math.min(100, Math.max(50, v)));

function recomputeBasketAfterLine16(b: Form1116PassiveResult, postNet: number, allowCarryover: boolean, math: LineMath) {
  const netForeignPassiveIncomeCents = Math.max(0, postNet);
  const wti = b.adjustedWorldwideTaxableIncomeCents;
  const reg = b.regularTaxCents;
  const capped = Math.min(netForeignPassiveIncomeCents, wti);
  const limitationCents = wti > 0 ? Math.min(reg, math.roundRational(BigInt(reg) * BigInt(capped), BigInt(wti))) : 0;
  const available = sumSafeCents([b.foreignTaxPaidCents, b.priorCarryforwardCents]);
  const allowedCreditCents = Math.min(available, limitationCents);
  const carryforwardOutCents = allowCarryover ? sumSafeCents([available, -allowedCreditCents]) : 0;
  return { ...b, netForeignPassiveIncomeCents, limitationCents, allowedCreditCents, carryforwardOutCents };
}

export function applyForm1116Line16LossAdjustments(
  baskets: Partial<Record<Form1116BasketKey, Form1116PassiveResult>>,
  math: LineMath,
  accounts?: Form1116Line16LossAccounts,
): Form1116Line16Result {
  const preNets = BASKET_KEYS.map((key) => {
    const b = baskets[key];
    return b
      ? sumSafeCents([
          b.adjustedForeignPassiveIncomeCents,
          -b.relatedExpensesCents,
          -b.allocatedDeductionCents,
          -b.line4aInterestCents,
          -b.line4bInterestCents,
        ])
      : 0;
  });
  const sllPool = sumSafeCents(preNets.map((v) => Math.max(0, -v)));
  const posWeights = preNets.map((v) => Math.max(0, v));
  const sllCreatedCents = Math.min(sllPool, sumSafeCents(posWeights));
  const sllAlloc = allocateProportionallyExact(sllCreatedCents, posWeights, math.roundRational);
  const afterSll = posWeights.map((w, i) => sumSafeCents([w, -expectDefined(sllAlloc[i])]));
  const sllRecapOut = [0, 0, 0, 0];
  const sllRecapIn = [0, 0, 0, 0];
  for (let from = 0; from < BASKET_KEYS.length; from += 1) {
    const row = accounts?.priorSllMatrix?.[expectDefined(BASKET_KEYS[from])];
    if (!row) continue;
    const owed = BASKET_KEYS.map((toKey, to) => (to === from ? 0 : pos(row[toKey])));
    const out = Math.min(expectDefined(afterSll[from]), sumSafeCents(owed));
    const shares = allocateProportionallyExact(out, owed, math.roundRational);
    sllRecapOut[from] = out;
    for (let to = 0; to < BASKET_KEYS.length; to += 1)
      sllRecapIn[to] = sumSafeCents([expectDefined(sllRecapIn[to]), expectDefined(shares[to])]);
  }
  const afterSllRecap = afterSll.map((v, i) => sumSafeCents([v, -expectDefined(sllRecapOut[i]), expectDefined(sllRecapIn[i])]));
  const oflPct = BigInt(clampPct(accounts?.oflRecapturePercent));
  const priorOfl = BASKET_KEYS.map((k) => pos(accounts?.priorOflByBasket?.[k]));
  const oflRecap = afterSllRecap.map((v, i) => Math.min(expectDefined(priorOfl[i]), math.applyRationalRate(v, oflPct, 100n)));
  const afterOfl = afterSllRecap.map((v, i) => sumSafeCents([v, -expectDefined(oflRecap[i])]));
  const usSource = accounts?.usSourceTaxableIncomeCents ?? 0;
  const oflCreatedCents = Math.min(sumSafeCents([sllPool, -sllCreatedCents]), Math.max(0, usSource));
  const odlPct = BigInt(clampPct(accounts?.odlRecapturePercent));
  const priorOdl = BASKET_KEYS.map((k) => pos(accounts?.priorOdlByBasket?.[k]));
  const odlCap = math.applyRationalRate(Math.max(0, usSource), odlPct, 100n);
  const odlRecap = allocateProportionallyExact(Math.min(sumSafeCents(priorOdl), odlCap), priorOdl, math.roundRational);
  const postNets = afterOfl.map((v, i) => sumSafeCents([v, expectDefined(odlRecap[i])]));
  const odlCreatedCents = Math.min(Math.max(0, -usSource), sumSafeCents(afterOfl));
  const adjustments: Partial<Record<Form1116BasketKey, Form1116Line16BasketAdjustment>> = {};
  const updated: Partial<Record<Form1116BasketKey, Form1116PassiveResult>> = {};
  const remByBasket = (prior: readonly number[], recap: readonly number[]): Record<Form1116BasketKey, number> => {
    const [p0, p1, p2, p3] = prior;
    const [r0, r1, r2, r3] = recap;
    return {
      passive: sumSafeCents([expectDefined(p0), -expectDefined(r0)]),
      general: sumSafeCents([expectDefined(p1), -expectDefined(r1)]),
      foreignBranch: sumSafeCents([expectDefined(p2), -expectDefined(r2)]),
      section951a: sumSafeCents([expectDefined(p3), -expectDefined(r3)]),
    };
  };
  const remainingOflByBasket = remByBasket(priorOfl, oflRecap);
  const remainingOdlByBasket = remByBasket(priorOdl, odlRecap);
  for (let i = 0; i < BASKET_KEYS.length; i += 1) {
    const key = expectDefined(BASKET_KEYS[i]);
    const b = baskets[key];
    if (!b) continue;
    const sllAllocatedInCents = expectDefined(sllAlloc[i]);
    const sllRecapturedOutCents = expectDefined(sllRecapOut[i]);
    const sllRecapturedInCents = expectDefined(sllRecapIn[i]);
    const oflRecapturedCents = expectDefined(oflRecap[i]);
    const odlRecapturedCents = expectDefined(odlRecap[i]);
    const postLine16NetCents = expectDefined(postNets[i]);
    adjustments[key] = {
      preLine16NetCents: expectDefined(preNets[i]),
      sllAllocatedInCents,
      sllRecapturedOutCents,
      sllRecapturedInCents,
      oflRecapturedCents,
      odlRecapturedCents,
      line16AdjustmentCents: sumSafeCents([
        -sllAllocatedInCents,
        -sllRecapturedOutCents,
        sllRecapturedInCents,
        -oflRecapturedCents,
        odlRecapturedCents,
      ]),
      postLine16NetCents,
    };
    updated[key] = recomputeBasketAfterLine16(b, postLine16NetCents, key !== "section951a", math);
  }
  return { ...updated, adjustments, sllCreatedCents, oflCreatedCents, odlCreatedCents, remainingOflByBasket, remainingOdlByBasket };
}

interface CombinedBaskets {
  passive?: Form1116PassiveResult;
  general: Form1116PassiveResult;
  baskets: Form1116BasketSummary;
}

function combineBaskets(
  passive: Form1116PassiveResult | undefined,
  general: Form1116PassiveResult,
  regularTaxCents: number,
  math: LineMath,
): CombinedBaskets {
  const regularTaxCapCents = Math.max(0, regularTaxCents);
  const weights = [passive?.allowedCreditCents ?? 0, general.allowedCreditCents] as const;
  const rawTotal = sumSafeCents(weights);
  const regularTaxCapAppliedCents = Math.max(0, sumSafeCents([rawTotal, -regularTaxCapCents]));
  let passiveResult = passive;
  let generalResult = general;
  if (regularTaxCapAppliedCents > 0) {
    const [passiveReduction, generalReduction] = allocateProportionallyExact(regularTaxCapAppliedCents, weights, math.roundRational);
    if (passiveResult) {
      passiveResult = {
        ...passiveResult,
        allowedCreditCents: sumSafeCents([passiveResult.allowedCreditCents, -passiveReduction]),
        carryforwardOutCents: sumSafeCents([passiveResult.carryforwardOutCents, passiveReduction]),
      };
    }
    generalResult = {
      ...generalResult,
      allowedCreditCents: sumSafeCents([generalResult.allowedCreditCents, -generalReduction]),
      carryforwardOutCents: sumSafeCents([generalResult.carryforwardOutCents, generalReduction]),
    };
  }
  return {
    ...(passiveResult && { passive: passiveResult }),
    general: generalResult,
    baskets: {
      passiveAllowedCreditCents: passiveResult?.allowedCreditCents ?? 0,
      generalAllowedCreditCents: generalResult.allowedCreditCents,
      regularTaxCapCents,
      regularTaxCapAppliedCents,
    },
  };
}

function allocateGeneralCarryback(input: TaxReturnInput, general: Form1116PassiveResult, math: LineMath): Form1116PassiveResult {
  const evidence = input.foreignGeneralCarryback;
  if (!evidence?.eligible || evidence.priorTaxYear !== input.taxYear - 1 || input.foreignGeneralIncomeCents === undefined) return general;
  const priorExcessLimitationCents = math.line(evidence.priorExcessLimitationCents);
  const currentYearExcessCents = Math.max(0, general.foreignTaxPaidCents - general.limitationCents);
  const carrybackCents = Math.min(currentYearExcessCents, priorExcessLimitationCents);
  return {
    ...general,
    generalCarryback: {
      priorTaxYear: evidence.priorTaxYear,
      priorExcessLimitationCents,
      currentYearExcessCents,
      carrybackCents,
      currentYearCarryforwardCents: currentYearExcessCents - carrybackCents,
      priorCarryforwardRemainingCents: general.carryforwardOutCents - currentYearExcessCents,
    },
  };
}

export function resolveForeignTaxCredit(
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  math: LineMath,
  params?: ReturnTaxParams,
  line16Accounts?: Form1116Line16LossAccounts,
) {
  const rawForeignPassive = totalForeignPassiveIncomeCents(input);
  const generalIncomeCents = input.foreignGeneralIncomeCents;
  const generalTaxPaidCents = math.line(input.foreignGeneralTaxPaidCents);
  const passiveLedger = basketVintages(input, "passive", input.priorForeignTaxCreditCarryforwardCents);
  const generalLedger = basketVintages(input, "general", input.priorForeignGeneralTaxCreditCarryforwardCents);
  const branchLedger = basketVintages(input, "foreign_branch", input.priorForeignBranchTaxCreditCarryforwardCents);
  const branchPriorCents = branchLedger?.priorCents ?? math.line(input.priorForeignBranchTaxCreditCarryforwardCents);
  const hasRarerBaskets =
    input.foreignBranchIncomeCents !== undefined ||
    math.line(input.foreignBranchTaxPaidCents) > 0 ||
    branchPriorCents > 0 ||
    !!branchLedger?.expiredCents ||
    input.foreignSection951aIncomeCents !== undefined ||
    math.line(input.foreignSection951aTaxPaidCents) > 0;
  if (hasRarerBaskets) {
    return resolveExtendedForm1116Baskets(
      input,
      ctx,
      math,
      params,
      rawForeignPassive,
      passiveLedger,
      generalLedger,
      branchLedger,
      allocateGeneralCarryback,
      line16Accounts ? (baskets) => applyForm1116Line16LossAdjustments(baskets, math, line16Accounts) : undefined,
    );
  }
  const generalPriorCents = generalLedger?.priorCents ?? math.line(input.priorForeignGeneralTaxCreditCarryforwardCents);
  const hasPassiveHistory = !!(passiveLedger?.priorCents || passiveLedger?.expiredCents);
  const generalActivity = generalIncomeCents !== undefined || generalTaxPaidCents > 0 || generalPriorCents > 0;
  const onlyExpired =
    !generalActivity &&
    rawForeignPassive === undefined &&
    !passiveLedger?.priorCents &&
    !!(passiveLedger?.expiredCents || generalLedger?.expiredCents);
  const hasGeneral = generalActivity || (!!generalLedger?.expiredCents && !onlyExpired);
  const directCapCents = params?.federal.directForeignTaxCreditCapCents ?? directForeignTaxCreditCapCents(input.filingStatus);
  const requiresPassiveBasket =
    hasPassiveHistory || (rawForeignPassive !== undefined && (rawForeignPassive > 0 || ctx.foreignTaxPaidCents > directCapCents));

  if (!hasGeneral && !onlyExpired && requiresPassiveBasket) {
    const form1116 = computePassiveBasket(input, ctx, math, params, rawForeignPassive ?? 0, passiveLedger?.priorCents);
    const warnings: EngineWarning[] = [];
    passiveLedger?.settle(form1116, warnings);
    warnings.push(...passiveBasketWarnings(input, ctx, form1116, params));
    warnings.push(
      ...section904jForm1116Warnings(
        ctx.foreignTaxPaidCents,
        ctx.incomeTaxCents,
        directCapCents,
        form1116.priorCarryforwardCents,
        form1116.allowedCreditCents,
        form1116.carryforwardOutCents,
      ),
    );
    const qdcg = buildBasketQdcgInputs("passive", input, ctx, params);
    return {
      allowedCents: form1116.allowedCreditCents,
      regularCreditCents: form1116.allowedCreditCents,
      amtDirectCreditCents: 0,
      amtForm1116Baskets: {
        passive: {
          foreignTaxPaidCents: ctx.foreignTaxPaidCents,
          priorCarryforwardCents: form1116.priorCarryforwardCents,
          ...amtCategoryIncome(form1116),
          worldwideGrossIncomeCents: line3eWorldwideGrossIncomeCents(ctx),
          totalGrossForeignIncomeCents: form1116.grossForeignIncomeCents,
          ...(input.foreignPassiveAssetsCents !== undefined && { foreignAssetsCents: input.foreignPassiveAssetsCents }),
          ...(input.worldwideTotalAssetsCents !== undefined && { worldwideTotalAssetsCents: input.worldwideTotalAssetsCents }),
          ...(qdcg && { qdcg }),
        },
      },
      carryforwardOutCents: form1116.carryforwardOutCents,
      requiresForm1116Review: rawForeignPassive === undefined,
      form1116,
      form1116General: undefined,
      form1116ForeignBranch: undefined,
      form1116Section951a: undefined,
      form1116Baskets: undefined,
      warnings,
    };
  }

  if (!hasGeneral) {
    const allowance = params
      ? foreignTaxCreditAllowanceForParams(ctx.foreignTaxPaidCents, params)
      : foreignTaxCreditAllowance(ctx.foreignTaxPaidCents, input.filingStatus);
    const priorBlocksDirect = (passiveLedger?.priorCents ?? input.priorForeignTaxCreditCarryforwardCents) > 0;
    const warnings: EngineWarning[] = [];
    const expiredBasket = (ledger: typeof passiveLedger) => {
      if (!ledger?.expiredCents) return undefined;
      const result = calculateForm1116PassiveCredit(
        {
          foreignTaxPaidCents: 0,
          foreignPassiveIncomeCents: 0,
          worldwideTaxableIncomeCents: line18TaxableIncomeCents(ctx),
          regularTaxCents: ctx.incomeTaxCents,
        },
        math,
      );
      ledger.settle(result, warnings);
      return result;
    };
    const requiresForm1116Review = allowance.exceedsCap || priorBlocksDirect;
    const directAllowedCents = priorBlocksDirect ? 0 : allowance.allowedCents;
    warnings.push(...section904jDirectWarnings(ctx.foreignTaxPaidCents, ctx.incomeTaxCents, !requiresForm1116Review));
    return {
      allowedCents: directAllowedCents,
      regularCreditCents: Math.min(directAllowedCents, ctx.incomeTaxCents),
      amtDirectCreditCents: requiresForm1116Review ? 0 : allowance.allowedCents,
      amtForm1116Baskets: undefined,
      carryforwardOutCents: 0,
      requiresForm1116Review,
      form1116: expiredBasket(passiveLedger),
      form1116General: expiredBasket(generalLedger),
      form1116ForeignBranch: undefined,
      form1116Section951a: undefined,
      form1116Baskets: undefined,
      warnings,
    };
  }

  const generalIncome = generalCategoryIncome(input, ctx);
  const totalGrossForeignIncomeCents = sumSafeCents([
    Math.max(0, rawForeignPassive ?? 0),
    Math.max(0, generalIncome.foreignIncomeCents, generalIncome.grossForeignIncomeCents ?? 0),
  ]);
  const passive =
    hasPassiveHistory || rawForeignPassive !== undefined || ctx.foreignTaxPaidCents > 0 || (ctx.priorCarryforwardCents ?? 0) > 0
      ? computePassiveBasket(input, ctx, math, params, rawForeignPassive ?? 0, passiveLedger?.priorCents, totalGrossForeignIncomeCents)
      : undefined;
  const generalQdcg = buildBasketQdcgInputs("general", input, ctx, params);
  const generalInterest = buildBasketInterestInputs("general", input, ctx.itemizedInterest, totalGrossForeignIncomeCents);
  const general = calculateForm1116PassiveCredit(
    {
      foreignTaxPaidCents: generalTaxPaidCents,
      priorCarryforwardCents: generalPriorCents,
      ...(generalLedger && { vintagePriorCents: generalPriorCents }),
      ...generalIncome,
      foreignPassiveIncomeCents: generalIncome.foreignIncomeCents,
      worldwideGrossIncomeCents: line3eWorldwideGrossIncomeCents(ctx),
      deductionCents: ctx.deductionCents,
      worldwideTaxableIncomeCents: line18TaxableIncomeCents(ctx),
      regularTaxCents: ctx.incomeTaxCents,
      ...(generalInterest && { interest: generalInterest }),
      ...(generalQdcg && { qdcg: generalQdcg }),
    },
    math,
  );
  const adjusted = line16Accounts ? applyForm1116Line16LossAdjustments({ passive, general }, math, line16Accounts) : { passive, general };
  const combined = combineBaskets(adjusted.passive, expectDefined(adjusted.general), ctx.incomeTaxCents, math);
  if (combined.general && combined.baskets.regularTaxCapAppliedCents === 0) {
    combined.general = allocateGeneralCarryback(input, combined.general, math);
  }
  const warnings: EngineWarning[] = [];
  if (combined.passive) passiveLedger?.settle(combined.passive, warnings);
  if (combined.general) generalLedger?.settle(combined.general, warnings);
  if (combined.passive) warnings.push(...passiveBasketWarnings(input, ctx, combined.passive, params));
  if (combined.general && (combined.general.carryforwardOutCents > 0 || combined.general.generalCarryback?.carrybackCents)) {
    warnings.push({
      code: "FTC_FORM_1116_GENERAL_CARRYFORWARD",
      message: combined.general.generalCarryback
        ? `General-category Form 1116: ${formatUsd(combined.general.generalCarryback.carrybackCents)} estimated for prior-year carryback, ${formatUsd(sumSafeCents([combined.general.generalCarryback.currentYearCarryforwardCents, combined.general.generalCarryback.priorCarryforwardRemainingCents]))} estimated remaining before expiration review. This estimate does not amend a prior-year return or change current filing amounts.`
        : `Unused general-category Form 1116 credit of ${formatUsd(combined.general.carryforwardOutCents)} before carryback and expiration review. Only new excess may qualify for a one-year carryback. Verify prior-year eligibility and limitation.`,
      target: { section: "review-section-advanced-forms-form1116" },
    });
  }
  return buildForm1116BasketResolution({
    totalGrossForeignIncomeCents: math.line(totalGrossForeignIncomeCents),
    input,
    ctx,
    params,
    passive: combined.passive,
    general: combined.general,
    generalTaxPaidCents,
    generalQdcg,
    baskets: combined.baskets,
    warnings,
  });
}
