import type { EngineWarning } from "./core/engine-warning.js";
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
  form1116: Form1116PassiveResult | undefined;
  form1116General: Form1116PassiveResult | undefined;
  form1116ForeignBranch: Form1116PassiveResult | undefined;
  form1116Section951a: Form1116PassiveResult | undefined;
}

interface Form1116ItemizedContext {
  mortgageInterestCents: number;
  investmentInterestCents: number;
}

export function form1116PartOneWarnings(
  input: TaxReturnInput,
  gross: GrossIncomeFacts,
  categories: Form1116Categories,
  itemized?: Form1116ItemizedContext,
): EngineWarning[] {
  const target = { section: "review-section-advanced-forms-form1116" } as const;
  const warnings: EngineWarning[] = [];
  const baskets = [
    { name: "passive", basket: categories.form1116 },
    { name: "general", basket: categories.form1116General },
    { name: "foreign branch", basket: categories.form1116ForeignBranch },
    { name: "section 951A", basket: categories.form1116Section951a },
  ];
  if (!baskets.some(({ basket }) => basket && sumSafeCents([basket.foreignTaxPaidCents, basket.priorCarryforwardCents]) > 0)) return [];
  if (itemized && (itemized.mortgageInterestCents > 0 || itemized.investmentInterestCents > 0))
    warnings.push({
      code: "FTC_FORM_1116_LINE_4_INTEREST_REVIEW",
      message:
        "Home mortgage interest and investment interest are excluded from Form 1116 line 3a. Apportion interest expense on Form 1116 lines 4a and 4b under the asset method (Treas. Reg. 1.861-9T) before filing; otherwise the credit may be too high.",
      target,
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
    sumSafeCents([basket.adjustedForeignPassiveIncomeCents, -basket.relatedExpensesCents, -basket.allocatedDeductionCents]);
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

interface Form1116BasketResolutionArgs {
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
}

function amtBasketEntry(
  basket: Form1116PassiveResult,
  foreignTaxPaidCents: number,
  priorCarryforwardCents: number,
  ctx: ForeignTaxCreditContext,
  qdcg?: Form1116QdcgInputs,
) {
  return {
    foreignTaxPaidCents,
    priorCarryforwardCents,
    ...amtCategoryIncome(basket),
    worldwideGrossIncomeCents: line3eWorldwideGrossIncomeCents(ctx),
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
  const passiveQdcg = buildBasketQdcgInputs("passive", input, ctx, params);
  return {
    allowedCents: totalAllowedCents,
    regularCreditCents: totalAllowedCents,
    amtDirectCreditCents: 0,
    amtForm1116Baskets: {
      ...(passive && { passive: amtBasketEntry(passive, ctx.foreignTaxPaidCents, passive.priorCarryforwardCents, ctx, passiveQdcg) }),
      ...(general && {
        general: amtBasketEntry(general, args.generalTaxPaidCents ?? 0, general.priorCarryforwardCents, ctx, args.generalQdcg),
      }),
      ...(foreignBranch && {
        foreignBranch: amtBasketEntry(
          foreignBranch,
          args.branchTaxPaidCents ?? 0,
          foreignBranch.priorCarryforwardCents,
          ctx,
          args.branchQdcg,
        ),
      }),
      ...(section951a && { section951a: amtBasketEntry(section951a, args.s951aTaxPaidCents ?? 0, 0, ctx, args.section951aQdcg) }),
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
