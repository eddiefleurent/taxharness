import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { allocateProportionallyExact, formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import {
  buildBasketQdcgInputs,
  calculateForm1116PassiveCredit,
  categoryIncome,
  computePassiveBasket,
  type ForeignTaxCreditContext,
  type Form1116BasketSummary,
  type Form1116CategoryIncome,
  type Form1116PassiveResult,
  type Form1116QdcgInputs,
  generalCategoryIncome,
  line3eWorldwideGrossIncomeCents,
  line18TaxableIncomeCents,
} from "./foreign-tax-credit.js";
import { buildBasketInterestInputs, type Form1116InterestInputs } from "./form-1116-interest.js";
import type { basketVintages } from "./form-1116-vintages.js";
import { buildForm1116BasketResolution, passiveBasketWarnings } from "./form-1116-warnings.js";

function computeCategoryBasket(
  income: Form1116CategoryIncome,
  taxPaidCents: number,
  priorCents: number,
  hasVintageLedger: boolean,
  ctx: ForeignTaxCreditContext,
  math: LineMath,
  allowCarryover: boolean,
  qdcg: Form1116QdcgInputs | undefined,
  interest: Form1116InterestInputs | undefined,
): Form1116PassiveResult {
  const result = calculateForm1116PassiveCredit(
    {
      foreignTaxPaidCents: taxPaidCents,
      priorCarryforwardCents: allowCarryover ? priorCents : 0,
      ...(hasVintageLedger && allowCarryover && { vintagePriorCents: priorCents }),
      ...income,
      foreignPassiveIncomeCents: income.foreignIncomeCents,
      worldwideGrossIncomeCents: line3eWorldwideGrossIncomeCents(ctx),
      deductionCents: ctx.deductionCents,
      worldwideTaxableIncomeCents: line18TaxableIncomeCents(ctx),
      regularTaxCents: ctx.incomeTaxCents,
      ...(interest && { interest }),
      ...(qdcg && { qdcg }),
    },
    math,
  );
  return allowCarryover ? result : { ...result, carryforwardOutCents: 0 };
}

function combineAllBaskets(
  passive: Form1116PassiveResult | undefined,
  general: Form1116PassiveResult | undefined,
  foreignBranch: Form1116PassiveResult | undefined,
  section951a: Form1116PassiveResult | undefined,
  regularTaxCents: number,
  math: LineMath,
): {
  passive?: Form1116PassiveResult;
  general?: Form1116PassiveResult;
  foreignBranch?: Form1116PassiveResult;
  section951a?: Form1116PassiveResult;
  baskets: Form1116BasketSummary;
} {
  const regularTaxCapCents = Math.max(0, regularTaxCents);
  const weights = [
    passive?.allowedCreditCents ?? 0,
    general?.allowedCreditCents ?? 0,
    foreignBranch?.allowedCreditCents ?? 0,
    section951a?.allowedCreditCents ?? 0,
  ] as const;
  const rawTotal = sumSafeCents(weights);
  const regularTaxCapAppliedCents = Math.max(0, sumSafeCents([rawTotal, -regularTaxCapCents]));
  let passiveRes = passive;
  let generalRes = general;
  let branchRes = foreignBranch;
  let s951aRes = section951a;
  if (regularTaxCapAppliedCents > 0) {
    const [pRed, gRed, bRed, sRed] = allocateProportionallyExact(regularTaxCapAppliedCents, weights, math.roundRational);
    const reduce = (res: Form1116PassiveResult | undefined, red: number, allowCarry: boolean) =>
      res
        ? {
            ...res,
            allowedCreditCents: sumSafeCents([res.allowedCreditCents, -red]),
            carryforwardOutCents: allowCarry ? sumSafeCents([res.carryforwardOutCents, red]) : 0,
          }
        : undefined;
    passiveRes = reduce(passiveRes, pRed, true);
    generalRes = reduce(generalRes, gRed, true);
    branchRes = reduce(branchRes, bRed, true);
    s951aRes = reduce(s951aRes, sRed, false);
  }
  return {
    ...(passiveRes && { passive: passiveRes }),
    ...(generalRes && { general: generalRes }),
    ...(branchRes && { foreignBranch: branchRes }),
    ...(s951aRes && { section951a: s951aRes }),
    baskets: {
      passiveAllowedCreditCents: passiveRes?.allowedCreditCents ?? 0,
      generalAllowedCreditCents: generalRes?.allowedCreditCents ?? 0,
      ...(branchRes && { foreignBranchAllowedCreditCents: branchRes.allowedCreditCents }),
      ...(s951aRes && { section951aAllowedCreditCents: s951aRes.allowedCreditCents }),
      regularTaxCapCents,
      regularTaxCapAppliedCents,
    },
  };
}

export function resolveExtendedForm1116Baskets(
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  math: LineMath,
  params: ReturnTaxParams | undefined,
  rawForeignPassive: number | undefined,
  passiveLedger: ReturnType<typeof basketVintages>,
  generalLedger: ReturnType<typeof basketVintages>,
  branchLedger: ReturnType<typeof basketVintages>,
  allocateCarryback: (input: TaxReturnInput, general: Form1116PassiveResult, math: LineMath) => Form1116PassiveResult,
) {
  const generalIncome = generalCategoryIncome(input, ctx);
  const totalGrossForeignIncomeCents = sumSafeCents([
    Math.max(0, rawForeignPassive ?? 0),
    Math.max(0, generalIncome.foreignIncomeCents, generalIncome.grossForeignIncomeCents ?? 0),
    Math.max(0, input.foreignBranchIncomeCents ?? 0),
    Math.max(0, input.foreignSection951aIncomeCents ?? 0),
  ]);
  const hasPassiveHistory = !!(passiveLedger?.priorCents || passiveLedger?.expiredCents);
  const passive =
    hasPassiveHistory || rawForeignPassive !== undefined || ctx.foreignTaxPaidCents > 0 || (ctx.priorCarryforwardCents ?? 0) > 0
      ? computePassiveBasket(input, ctx, math, params, rawForeignPassive ?? 0, passiveLedger?.priorCents, totalGrossForeignIncomeCents)
      : undefined;
  const generalTaxPaidCents = math.line(input.foreignGeneralTaxPaidCents);
  const generalPriorCents = generalLedger?.priorCents ?? math.line(input.priorForeignGeneralTaxCreditCarryforwardCents);
  const hasGeneral =
    input.foreignGeneralIncomeCents !== undefined || generalTaxPaidCents > 0 || generalPriorCents > 0 || !!generalLedger?.expiredCents;
  const generalQdcg = buildBasketQdcgInputs("general", input, ctx, params);
  const general = hasGeneral
    ? computeCategoryBasket(
        generalIncome,
        generalTaxPaidCents,
        generalPriorCents,
        !!generalLedger,
        ctx,
        math,
        true,
        generalQdcg,
        buildBasketInterestInputs("general", input, ctx.itemizedInterest, totalGrossForeignIncomeCents),
      )
    : undefined;
  const branchTaxPaidCents = math.line(input.foreignBranchTaxPaidCents);
  const branchPriorCents = branchLedger?.priorCents ?? math.line(input.priorForeignBranchTaxCreditCarryforwardCents);
  const hasBranch =
    input.foreignBranchIncomeCents !== undefined || branchTaxPaidCents > 0 || branchPriorCents > 0 || !!branchLedger?.expiredCents;
  const branchQdcg = buildBasketQdcgInputs("foreignBranch", input, ctx, params);
  const foreignBranch = hasBranch
    ? computeCategoryBasket(
        categoryIncome(input.foreignBranchIncomeCents, input.foreignBranchExpensesCents),
        branchTaxPaidCents,
        branchPriorCents,
        !!branchLedger,
        ctx,
        math,
        true,
        branchQdcg,
        buildBasketInterestInputs("foreignBranch", input, ctx.itemizedInterest, totalGrossForeignIncomeCents),
      )
    : undefined;
  const s951aTaxPaidCents = math.line(input.foreignSection951aTaxPaidCents);
  const hasSection951a = input.foreignSection951aIncomeCents !== undefined || s951aTaxPaidCents > 0;
  const section951aQdcg = buildBasketQdcgInputs("section951a", input, ctx, params);
  const section951a = hasSection951a
    ? computeCategoryBasket(
        categoryIncome(input.foreignSection951aIncomeCents, 0),
        s951aTaxPaidCents,
        0,
        false,
        ctx,
        math,
        false,
        section951aQdcg,
        buildBasketInterestInputs("section951a", input, ctx.itemizedInterest, totalGrossForeignIncomeCents),
      )
    : undefined;

  const combined = combineAllBaskets(passive, general, foreignBranch, section951a, ctx.incomeTaxCents, math);
  if (combined.general && combined.baskets.regularTaxCapAppliedCents === 0) {
    combined.general = allocateCarryback(input, combined.general, math);
  }
  const warnings: EngineWarning[] = [];
  if (combined.passive) passiveLedger?.settle(combined.passive, warnings);
  if (combined.general) generalLedger?.settle(combined.general, warnings);
  if (combined.foreignBranch) branchLedger?.settle(combined.foreignBranch, warnings);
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
  if (combined.foreignBranch && combined.foreignBranch.carryforwardOutCents > 0) {
    warnings.push({
      code: "FTC_FORM_1116_BRANCH_CARRYFORWARD",
      message: `Unused foreign-branch Form 1116 credit of ${formatUsd(combined.foreignBranch.carryforwardOutCents)} carries forward under IRC section 904(c).`,
      target: { section: "review-section-advanced-forms-form1116" },
    });
  }
  if (combined.section951a && combined.section951a.foreignTaxPaidCents > combined.section951a.allowedCreditCents) {
    const unused951a = sumSafeCents([combined.section951a.foreignTaxPaidCents, -combined.section951a.allowedCreditCents]);
    warnings.push({
      code: "FTC_FORM_1116_SECTION_951A_NO_CARRYOVER",
      message: `Unused section 951A (GILTI) Form 1116 foreign tax of ${formatUsd(unused951a)} cannot be carried back or carried forward under IRC section 904(c).`,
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
    foreignBranch: combined.foreignBranch,
    section951a: combined.section951a,
    generalTaxPaidCents,
    generalQdcg,
    branchTaxPaidCents,
    branchQdcg,
    s951aTaxPaidCents,
    section951aQdcg,
    baskets: combined.baskets,
    warnings,
  });
}
