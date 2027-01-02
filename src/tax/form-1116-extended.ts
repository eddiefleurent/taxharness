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
import type {
  basketVintages,
  Form1116BasketKey,
  Section911BranchAllocationInputs,
  Section911BranchAllocationResult,
} from "./form-1116-vintages.js";
import { buildForm1116BasketResolution, passiveBasketWarnings } from "./form-1116-warnings.js";

type BasketMap = Partial<Record<Form1116BasketKey, Form1116PassiveResult>>;

export function allocateSection911AcrossGeneralAndBranch(
  inputs: Section911BranchAllocationInputs,
  math: LineMath,
): Section911BranchAllocationResult {
  const nonNeg = (cents: number) => math.line(Math.max(0, cents));
  const split = (total: number, w0: number, w1: number) => allocateProportionallyExact(total, [w0, w1], math.roundRational);
  const cat = (gross: number, expenses: number, excl: number, disallowedDed: number, housingDed: number): Form1116CategoryIncome => ({
    foreignIncomeCents: Math.max(0, sumSafeCents([gross, Math.max(0, sumSafeCents([disallowedDed, -expenses])), -excl])),
    relatedExpensesCents: sumSafeCents([Math.max(0, sumSafeCents([expenses, -disallowedDed])), housingDed]),
    grossForeignIncomeCents: gross,
  });
  const genGross = nonNeg(inputs.generalGrossCents);
  const genExp = nonNeg(inputs.generalExpensesCents);
  const genTax = nonNeg(inputs.generalTaxPaidCents);
  const branchGross = nonNeg(inputs.branchGrossCents);
  const branchExp = nonNeg(inputs.branchExpensesCents);
  const branchTax = nonNeg(inputs.branchTaxPaidCents);
  const genEarned = nonNeg(inputs.generalEarnedIncomeCents);
  const branchEarned = nonNeg(inputs.branchEarnedIncomeCents);
  const housingExcl = nonNeg(inputs.housingExclusionCents);
  const genHousingExcl = Math.min(housingExcl, genEarned);
  const branchHousingExcl = Math.min(sumSafeCents([housingExcl, -genHousingExcl]), branchEarned);
  const genFeieRoom = sumSafeCents([genEarned, -genHousingExcl]);
  const branchFeieRoom = sumSafeCents([branchEarned, -branchHousingExcl]);
  const [genFeie, branchFeie] = split(
    Math.min(nonNeg(inputs.feieExclusionCents), sumSafeCents([genFeieRoom, branchFeieRoom])),
    genFeieRoom,
    branchFeieRoom,
  );
  const generalExclusionCents = sumSafeCents([genHousingExcl, genFeie]);
  const branchExclusionCents = sumSafeCents([branchHousingExcl, branchFeie]);
  const totalExcl = sumSafeCents([generalExclusionCents, branchExclusionCents]);
  const [generalDisallowedDeductionsCents, branchDisallowedDeductionsCents] = split(
    Math.min(nonNeg(inputs.disallowedDeductionsCents), totalExcl),
    generalExclusionCents,
    branchExclusionCents,
  );
  const genUnexcl = sumSafeCents([genEarned, -generalExclusionCents]);
  const branchUnexcl = sumSafeCents([branchEarned, -branchExclusionCents]);
  const genSeWeight = Math.min(
    genUnexcl,
    inputs.generalSelfEmploymentCents !== undefined ? nonNeg(inputs.generalSelfEmploymentCents) : genUnexcl,
  );
  const branchSeWeight = Math.min(
    branchUnexcl,
    inputs.branchSelfEmploymentCents !== undefined ? nonNeg(inputs.branchSelfEmploymentCents) : branchUnexcl,
  );
  const [generalHousingDeductionCents, branchHousingDeductionCents] = split(
    Math.min(nonNeg(inputs.housingDeductionCents), sumSafeCents([genSeWeight, branchSeWeight])),
    genSeWeight,
    branchSeWeight,
  );
  const totalEarned = sumSafeCents([genEarned, branchEarned]);
  const taxOnEarned = nonNeg(inputs.foreignTaxOnEarnedIncomeCents ?? 0);
  const [rawGenTaxCut, rawBranchTaxCut] =
    totalEarned > 0
      ? split(
          Math.min(taxOnEarned, math.roundRational(BigInt(taxOnEarned) * BigInt(totalExcl), BigInt(totalEarned))),
          generalExclusionCents,
          branchExclusionCents,
        )
      : [0, 0];
  const generalDisallowedForeignTaxCents = Math.min(genTax, rawGenTaxCut);
  const branchDisallowedForeignTaxCents = Math.min(branchTax, rawBranchTaxCut);
  return {
    generalIncome: cat(genGross, genExp, generalExclusionCents, generalDisallowedDeductionsCents, generalHousingDeductionCents),
    branchIncome: cat(branchGross, branchExp, branchExclusionCents, branchDisallowedDeductionsCents, branchHousingDeductionCents),
    generalExclusionCents,
    branchExclusionCents,
    generalHousingDeductionCents,
    branchHousingDeductionCents,
    generalDisallowedDeductionsCents,
    branchDisallowedDeductionsCents,
    generalDisallowedForeignTaxCents,
    branchDisallowedForeignTaxCents,
    generalCreditableTaxCents: sumSafeCents([genTax, -generalDisallowedForeignTaxCents]),
    branchCreditableTaxCents: sumSafeCents([branchTax, -branchDisallowedForeignTaxCents]),
  };
}

function resolveSection911BranchSplit(
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  math: LineMath,
  params: ReturnTaxParams | undefined,
  rawBranchTaxPaidCents: number,
) {
  const defaultGeneral = generalCategoryIncome(input, ctx);
  const defaultBranch = categoryIncome(input.foreignBranchIncomeCents, input.foreignBranchExpensesCents);
  const f2555 = input.form2555;
  const people = input.foreignEarnedIncome;
  if (!f2555 || !people?.length || !input.foreignBranchIncomeCents) {
    return { generalIncome: defaultGeneral, branchIncome: defaultBranch, branchTaxPaidCents: rawBranchTaxPaidCents };
  }
  const included = people.filter((p) => (params?.includesSpouseWages ?? true) || p.owner === "primary");
  const feiWages = sumSafeCents(included.map((p) => math.line(p.foreignEarnedWagesCents)));
  const feiSe = sumSafeCents(included.map((p) => math.line(p.foreignSelfEmploymentIncomeCents)));
  const rawBranchGross = math.line(input.foreignBranchIncomeCents);
  const rawGenGross = input.foreignGeneralIncomeCents !== undefined ? math.line(input.foreignGeneralIncomeCents) : 0;
  const genSeRoom = Math.max(0, sumSafeCents([rawGenGross, -feiWages]));
  const [genSeEarned, branchSeEarned] = allocateProportionallyExact(
    Math.min(feiSe, sumSafeCents([genSeRoom, rawBranchGross])),
    [genSeRoom, rawBranchGross],
    math.roundRational,
  );
  if (branchSeEarned <= 0) {
    return { generalIncome: defaultGeneral, branchIncome: defaultBranch, branchTaxPaidCents: rawBranchTaxPaidCents };
  }
  const alloc = allocateSection911AcrossGeneralAndBranch(
    {
      generalGrossCents: rawGenGross,
      generalExpensesCents: input.foreignGeneralExpensesCents ?? 0,
      generalTaxPaidCents: input.foreignGeneralTaxPaidCents,
      branchGrossCents: rawBranchGross,
      branchExpensesCents: input.foreignBranchExpensesCents ?? 0,
      branchTaxPaidCents: rawBranchTaxPaidCents,
      feieExclusionCents: f2555.foreignEarnedIncomeExclusionCents,
      housingExclusionCents: f2555.foreignHousingExclusionCents,
      housingDeductionCents: f2555.foreignHousingDeductionCents,
      disallowedDeductionsCents: f2555.disallowedDeductionsCents,
      generalEarnedIncomeCents: sumSafeCents([feiWages, genSeEarned]),
      branchEarnedIncomeCents: branchSeEarned,
      generalSelfEmploymentCents: genSeEarned,
      branchSelfEmploymentCents: branchSeEarned,
      foreignTaxOnEarnedIncomeCents: sumSafeCents(included.map((p) => math.line(p.foreignTaxOnEarnedIncomeCents))),
    },
    math,
  );
  const branchOnlyTax = input.foreignGeneralIncomeCents === undefined && input.foreignGeneralTaxPaidCents === 0;
  return {
    generalIncome: input.foreignGeneralIncomeCents !== undefined ? alloc.generalIncome : defaultGeneral,
    branchIncome: alloc.branchIncome,
    branchTaxPaidCents: branchOnlyTax ? alloc.branchCreditableTaxCents : rawBranchTaxPaidCents,
  };
}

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
): BasketMap & { baskets: Form1116BasketSummary } {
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
  applyLine16?: (baskets: BasketMap) => BasketMap,
) {
  const { generalIncome, branchIncome, branchTaxPaidCents } = resolveSection911BranchSplit(
    input,
    ctx,
    math,
    params,
    math.line(input.foreignBranchTaxPaidCents),
  );
  const totalGrossForeignIncomeCents = sumSafeCents([
    Math.max(0, rawForeignPassive ?? 0),
    Math.max(0, generalIncome.foreignIncomeCents, generalIncome.grossForeignIncomeCents ?? 0),
    Math.max(0, branchIncome.foreignIncomeCents, branchIncome.grossForeignIncomeCents ?? 0),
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
  const branchPriorCents = branchLedger?.priorCents ?? math.line(input.priorForeignBranchTaxCreditCarryforwardCents);
  const hasBranch =
    input.foreignBranchIncomeCents !== undefined || branchTaxPaidCents > 0 || branchPriorCents > 0 || !!branchLedger?.expiredCents;
  const branchQdcg = buildBasketQdcgInputs("foreignBranch", input, ctx, params);
  const foreignBranch = hasBranch
    ? computeCategoryBasket(
        branchIncome,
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

  const adjusted = applyLine16
    ? applyLine16({ passive, general, foreignBranch, section951a })
    : { passive, general, foreignBranch, section951a };
  const combined = combineAllBaskets(
    adjusted.passive,
    adjusted.general,
    adjusted.foreignBranch,
    adjusted.section951a,
    ctx.incomeTaxCents,
    math,
  );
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
