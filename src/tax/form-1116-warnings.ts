import type { EngineWarning } from "./core/engine-warning.js";
import { makeLineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import {
  amtCategoryIncome,
  buildBasketQdcgInputs,
  FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS,
  type ForeignTaxCreditContext,
  type Form1116BasketSummary,
  type Form1116PassiveResult,
  type Form1116QdcgInputs,
  line3eWorldwideGrossIncomeCents,
  line18TaxableIncomeCents,
  totalForeignQdcgCents,
} from "./foreign-tax-credit.js";
import {
  basketForeignAssetsCents,
  FORM_1116_INTEREST_DE_MINIMIS_CENTS,
  type Form1116InterestBasketKey,
  type Form1116ItemizedInterestContext,
  hasIncompleteLine4bAssetInputs,
} from "./form-1116-interest.js";
import { type AmtBasketCarryoverResult, amtBasketVintages, type ForeignTaxVintage } from "./form-1116-vintages.js";

export function passiveBasketWarnings(
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  form1116: Form1116PassiveResult,
  params?: ReturnTaxParams,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (form1116.carryforwardOutCents > 0) {
    warnings.push({
      code: "FTC_FORM_1116_CARRYFORWARD",
      message: form1116.vintages
        ? `Unused passive Form 1116 credit of ${formatUsd(form1116.carryforwardOutCents)} retains its original tax years. Only current-year excess may qualify for carryback.`
        : `Unused Form 1116 foreign tax credit of ${formatUsd(form1116.carryforwardOutCents)} is eligible for 1-year carryback and 10-year carryforward under IRC section 904(c).`,
      target: { section: "review-section-advanced-forms-form1116" },
    });
  }
  const line18Cents = line18TaxableIncomeCents(ctx);
  const top24CeilingCents = params?.federal.ordinaryBrackets[3]?.upToCents;
  const ordinaryTaxableCents = Math.max(0, sumSafeCents([line18Cents, -ctx.netCapitalGainCents]));
  const hasUnconfirmedRateGain =
    input.scheduleDRateGainConfirmed !== true && (input.form4797Section1231GainCents > 0 || input.k1LongTermCapitalGainCents > 0);
  const noExternalCapGains =
    input.capitalLots.length === 0 && input.k1LongTermCapitalGainCents === 0 && input.form4797Section1231GainCents === 0;
  const foreignQdcgBoundedBelow20k =
    ctx.netCapitalGainCents < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS ||
    (noExternalCapGains && form1116.foreignPassiveIncomeCents < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS);
  const exceptionGuaranteed =
    top24CeilingCents !== undefined && ordinaryTaxableCents <= top24CeilingCents && foreignQdcgBoundedBelow20k && !hasUnconfirmedRateGain;
  if (
    totalForeignQdcgCents(input) === undefined &&
    ctx.netCapitalGainCents > 0 &&
    line18Cents > 0 &&
    form1116.foreignTaxPaidCents > 0 &&
    !exceptionGuaranteed
  ) {
    warnings.push({
      code: "FTC_FORM_1116_QDCG_ADJUSTMENT",
      message:
        "Form 1116 passive limitation requires foreignQualifiedDividendsAndLtcgCents to apply the qualified dividend and capital gain rate differential adjustment when the $20,000 adjustment exception is not guaranteed.",
      target: { section: "review-section-advanced-forms-form1116" },
    });
  }
  return warnings;
}

interface GrossIncomeFacts {
  businessDeductionsCents: number;
  netOnlySources: readonly string[];
}

interface Form1116Categories {
  totalGrossForeignIncomeCents?: number;
  form1116: Form1116PassiveResult | undefined;
  form1116General: Form1116PassiveResult | undefined;
  form1116ForeignBranch: Form1116PassiveResult | undefined;
  form1116Section951a: Form1116PassiveResult | undefined;
}

export function form1116PartOneWarnings(
  input: TaxReturnInput,
  gross: GrossIncomeFacts,
  categories: Form1116Categories,
  itemized?: Form1116ItemizedInterestContext,
): EngineWarning[] {
  const target = { section: "review-section-advanced-forms-form1116" } as const;
  const warnings: EngineWarning[] = [];
  const baskets = [
    { key: "passive" as const, name: "passive", basket: categories.form1116 },
    { key: "general" as const, name: "general", basket: categories.form1116General },
    { key: "foreignBranch" as const, name: "foreign branch", basket: categories.form1116ForeignBranch },
    { key: "section951a" as const, name: "section 951A", basket: categories.form1116Section951a },
  ];
  if (!baskets.some(({ basket }) => basket && sumSafeCents([basket.foreignTaxPaidCents, basket.priorCarryforwardCents]) > 0)) return [];
  const totalGrossForeignIncomeCents =
    categories.totalGrossForeignIncomeCents ??
    sumSafeCents(baskets.map(({ basket }) => (basket ? (basket.grossForeignIncomeCents ?? basket.foreignPassiveIncomeCents) : 0)));
  const activeBasketKeys = baskets.filter(({ basket }) => basket !== undefined).map(({ key }) => key);
  if (
    itemized &&
    itemized.investmentInterestCents > 0 &&
    totalGrossForeignIncomeCents > FORM_1116_INTEREST_DE_MINIMIS_CENTS &&
    hasIncompleteLine4bAssetInputs(input, activeBasketKeys)
  )
    warnings.push({
      code: "FTC_FORM_1116_LINE_4_INTEREST_REVIEW",
      message:
        "Investment interest is excluded from Form 1116 line 3a. Enter foreign category and worldwide total asset values to apportion investment interest on Form 1116 line 4b under the asset method (Treas. Reg. 1.861-9T) before filing; otherwise the credit may be too high.",
      target: { section: "review-section-json-fields" },
    });
  if (itemized && !input.scheduleA && input.itemizedDeductionsCents > 0)
    warnings.push({
      code: "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW",
      message:
        "Form 1116 line 3a uses lump-sum itemizedDeductionsCents because Schedule A detail was not provided. Enter Schedule A components so U.S. charitable contributions, state income taxes, and interest are excluded from line 3a.",
      target,
    });
  if (gross.netOnlySources.length > 0)
    warnings.push({
      code: "FTC_FORM_1116_GROSS_INCOME_REVIEW",
      message: `Form 1116 line 3e needs gross income before expenses, but this return holds only the net amount for: ${gross.netOnlySources.join(", ")}. Line 3e uses the net amount there, so the credit may be too low. Check line 3e before filing. For a pass-through entity, the gross amount is the total gross income on Schedule K-3.`,
      target,
    });
  const lacksExpenses =
    ((input.foreignGeneralIncomeCents ?? 0) > 0 && input.foreignGeneralExpensesCents === undefined) ||
    ((input.foreignBranchIncomeCents ?? 0) > 0 && input.foreignBranchExpensesCents === undefined);
  if (lacksExpenses && gross.businessDeductionsCents > 0)
    warnings.push({
      code: "FTC_FORM_1116_LINE_2_REVIEW",
      message:
        "This return has business expenses, but none are entered against the general or foreign branch income. If part of that income comes from a business, enter its income before expenses and enter the expenses for Form 1116 line 2. Otherwise the credit may be too high. If none of the expenses relate to it, enter 0.",
      target,
    });
  const categoryNetCents = (basket: Form1116PassiveResult) =>
    sumSafeCents([
      basket.adjustedForeignPassiveIncomeCents,
      -basket.relatedExpensesCents,
      -basket.allocatedDeductionCents,
      -(basket.line4aInterestCents ?? 0),
      -(basket.line4bInterestCents ?? 0),
    ]);
  const hasPositiveCategory = baskets.some(({ basket }) => basket !== undefined && categoryNetCents(basket) > 0);
  const lossNames = hasPositiveCategory
    ? baskets
        .filter(
          ({ basket }) =>
            basket && Math.max(basket.foreignPassiveIncomeCents, basket.relatedExpensesCents) > 0 && categoryNetCents(basket) < 0,
        )
        .map(({ name }) => name)
    : [];
  if (lossNames.length > 0)
    warnings.push({
      code: "FTC_FORM_1116_CATEGORY_LOSS",
      message: `Deductions exceed income on Form 1116 for: ${lossNames.join(", ")}. That category gets no credit this year. Its loss can also reduce the other categories on line 16 and be recaptured in later years. Those steps are not modeled, so a credit in another category may be too high. Check line 16 before filing.`,
      target,
    });
  return warnings;
}

interface AmtForm1116BasketCarryoverInput {
  foreignTaxPaidCents: number;
  amtAllowedCreditCents: number;
  priorAmtCarryforwardCents?: number;
}

interface AmtForm1116CarryoverInputs {
  passive?: AmtForm1116BasketCarryoverInput;
  general?: AmtForm1116BasketCarryoverInput;
  foreignBranch?: AmtForm1116BasketCarryoverInput;
  section951a?: Pick<AmtForm1116BasketCarryoverInput, "foreignTaxPaidCents" | "amtAllowedCreditCents">;
  amtVintages?: readonly ForeignTaxVintage[];
}

interface AmtForm1116CarryoverSummary {
  passive?: AmtBasketCarryoverResult;
  general?: AmtBasketCarryoverResult;
  foreignBranch?: AmtBasketCarryoverResult;
  section951aUnusedTaxCents: number;
  amtCarryforwardOutCents: number;
  remainingAmtVintages: ForeignTaxVintage[];
  warnings: EngineWarning[];
}

export function settleAmtForm1116Carryovers(
  taxYear: number,
  roundingMode: TaxReturnInput["roundingMode"],
  inputs: AmtForm1116CarryoverInputs,
): AmtForm1116CarryoverSummary {
  const warnings: EngineWarning[] = [];
  const target = { section: "review-section-advanced-forms-form1116" } as const;
  const settleOne = (
    basket: ForeignTaxVintage["basket"],
    entry: AmtForm1116BasketCarryoverInput | undefined,
    code: "FTC_FORM_1116_CARRYFORWARD" | "FTC_FORM_1116_GENERAL_CARRYFORWARD" | "FTC_FORM_1116_BRANCH_CARRYFORWARD",
  ) => {
    if (!entry) return undefined;
    const ledger = amtBasketVintages(taxYear, roundingMode, basket, inputs.amtVintages, entry.priorAmtCarryforwardCents);
    const settled = ledger.settleAmt(entry.foreignTaxPaidCents, entry.amtAllowedCreditCents, warnings);
    if (settled.amtCarryforwardOutCents > 0)
      warnings.push({
        code,
        message: `Unused AMT Form 1116 ${basket} credit of ${formatUsd(settled.amtCarryforwardOutCents)} carries forward separately for AMT under IRC sections 59(a) and 904(c).`,
        target,
      });
    return settled;
  };
  const passive = settleOne("passive", inputs.passive, "FTC_FORM_1116_CARRYFORWARD");
  const general = settleOne("general", inputs.general, "FTC_FORM_1116_GENERAL_CARRYFORWARD");
  const foreignBranch = settleOne("foreign_branch", inputs.foreignBranch, "FTC_FORM_1116_BRANCH_CARRYFORWARD");
  const math = makeLineMath(roundingMode);
  const s951aPaid = inputs.section951a ? math.line(Math.max(0, inputs.section951a.foreignTaxPaidCents)) : 0;
  const s951aAllowed = inputs.section951a ? Math.min(s951aPaid, math.line(Math.max(0, inputs.section951a.amtAllowedCreditCents))) : 0;
  const section951aUnusedTaxCents = sumSafeCents([s951aPaid, -s951aAllowed]);
  if (section951aUnusedTaxCents > 0)
    warnings.push({
      code: "FTC_FORM_1116_SECTION_951A_NO_CARRYOVER",
      message: `Unused AMT section 951A (GILTI) Form 1116 foreign tax of ${formatUsd(section951aUnusedTaxCents)} cannot be carried back or carried forward under IRC section 904(c).`,
      target,
    });
  const amtCarryforwardOutCents = sumSafeCents([
    passive?.amtCarryforwardOutCents ?? 0,
    general?.amtCarryforwardOutCents ?? 0,
    foreignBranch?.amtCarryforwardOutCents ?? 0,
  ]);
  const remainingAmtVintages = [
    ...(passive?.vintages.remainingVintages ?? []),
    ...(general?.vintages.remainingVintages ?? []),
    ...(foreignBranch?.vintages.remainingVintages ?? []),
  ];
  return {
    ...(passive && { passive }),
    ...(general && { general }),
    ...(foreignBranch && { foreignBranch }),
    section951aUnusedTaxCents,
    amtCarryforwardOutCents,
    remainingAmtVintages,
    warnings,
  };
}

interface Form1116BasketResolutionArgs {
  totalGrossForeignIncomeCents: number;
  input: TaxReturnInput;
  ctx: ForeignTaxCreditContext;
  params?: ReturnTaxParams;
  passive?: Form1116PassiveResult;
  general?: Form1116PassiveResult;
  foreignBranch?: Form1116PassiveResult;
  section951a?: Form1116PassiveResult;
  generalTaxPaidCents?: number;
  generalQdcg?: Form1116QdcgInputs;
  branchTaxPaidCents?: number;
  branchQdcg?: Form1116QdcgInputs;
  s951aTaxPaidCents?: number;
  section951aQdcg?: Form1116QdcgInputs;
  baskets: Form1116BasketSummary;
  warnings: EngineWarning[];
  amtCarryover?: AmtForm1116CarryoverInputs;
}

function amtBasketEntry(
  basketKey: Form1116InterestBasketKey,
  basket: Form1116PassiveResult,
  foreignTaxPaidCents: number,
  priorCarryforwardCents: number,
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  totalGrossForeignIncomeCents: number,
  qdcg?: Form1116QdcgInputs,
) {
  const foreignAssetsCents = basketForeignAssetsCents(input, basketKey);
  return {
    foreignTaxPaidCents,
    priorCarryforwardCents,
    ...amtCategoryIncome(basket),
    worldwideGrossIncomeCents: line3eWorldwideGrossIncomeCents(ctx),
    totalGrossForeignIncomeCents,
    ...(foreignAssetsCents !== undefined && { foreignAssetsCents }),
    ...(input.worldwideTotalAssetsCents !== undefined && { worldwideTotalAssetsCents: input.worldwideTotalAssetsCents }),
    ...(qdcg && { qdcg }),
  };
}

export function buildForm1116BasketResolution(args: Form1116BasketResolutionArgs) {
  const { input, ctx, params, passive, general, foreignBranch, section951a, baskets, warnings } = args;
  if (baskets.regularTaxCapAppliedCents > 0) {
    warnings.push({
      code: "FTC_FORM_1116_REGULAR_TAX_CAP",
      message: `The combined Form 1116 basket credits exceeded regular tax by ${formatUsd(baskets.regularTaxCapAppliedCents)}. The combined reduction is unallocated. Verify Schedule B and carryback eligibility separately for each category.`,
      target: { section: "review-section-advanced-forms-form1116" },
    });
  }
  const totalAllowedCents = sumSafeCents([
    passive?.allowedCreditCents ?? 0,
    general?.allowedCreditCents ?? 0,
    foreignBranch?.allowedCreditCents ?? 0,
    section951a?.allowedCreditCents ?? 0,
  ]);
  const totalCarryforwardCents = sumSafeCents([
    passive?.carryforwardOutCents ?? 0,
    general?.carryforwardOutCents ?? 0,
    foreignBranch?.carryforwardOutCents ?? 0,
  ]);
  const { totalGrossForeignIncomeCents } = args;
  const amtCarryover = args.amtCarryover ? settleAmtForm1116Carryovers(input.taxYear, input.roundingMode, args.amtCarryover) : undefined;
  if (amtCarryover) warnings.push(...amtCarryover.warnings);
  const passiveQdcg = buildBasketQdcgInputs("passive", input, ctx, params);
  return {
    totalGrossForeignIncomeCents,
    allowedCents: totalAllowedCents,
    regularCreditCents: totalAllowedCents,
    amtDirectCreditCents: 0,
    ...(amtCarryover && { amtCarryforwardOutCents: amtCarryover.amtCarryforwardOutCents, amtCarryover }),
    amtForm1116Baskets: {
      ...(passive && {
        passive: amtBasketEntry(
          "passive",
          passive,
          ctx.foreignTaxPaidCents,
          passive.priorCarryforwardCents,
          input,
          ctx,
          totalGrossForeignIncomeCents,
          passiveQdcg,
        ),
      }),
      ...(general && {
        general: amtBasketEntry(
          "general",
          general,
          args.generalTaxPaidCents ?? 0,
          general.priorCarryforwardCents,
          input,
          ctx,
          totalGrossForeignIncomeCents,
          args.generalQdcg,
        ),
      }),
      ...(foreignBranch && {
        foreignBranch: amtBasketEntry(
          "foreignBranch",
          foreignBranch,
          args.branchTaxPaidCents ?? 0,
          foreignBranch.priorCarryforwardCents,
          input,
          ctx,
          totalGrossForeignIncomeCents,
          args.branchQdcg,
        ),
      }),
      ...(section951a && {
        section951a: amtBasketEntry(
          "section951a",
          section951a,
          args.s951aTaxPaidCents ?? 0,
          0,
          input,
          ctx,
          totalGrossForeignIncomeCents,
          args.section951aQdcg,
        ),
      }),
    },
    carryforwardOutCents: totalCarryforwardCents,
    requiresForm1116Review: false,
    form1116: passive,
    form1116General: general,
    form1116ForeignBranch: foreignBranch,
    form1116Section951a: section951a,
    form1116Baskets: baskets,
    warnings,
  };
}
