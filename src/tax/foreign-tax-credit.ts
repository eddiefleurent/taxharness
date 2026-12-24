import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { type ReturnTaxParams, STATUTORY_PARAMS_BY_STATUS, type TaxBracket, taxParamsFor } from "./core/params.js";
import type { FilingStatus, TaxReturnInput } from "./core/schemas.js";
import { resolveRegularForm1116RateGroups } from "./form-1116-gross-income.js";
import type { VintageLedger } from "./form-1116-vintage-ledger.js";

export const DIRECT_FOREIGN_TAX_CREDIT_CAP_MFJ_CENTS = STATUTORY_PARAMS_BY_STATUS.mfj.directForeignTaxCreditCapCents;
export const DIRECT_FOREIGN_TAX_CREDIT_CAP_OTHER_CENTS = STATUTORY_PARAMS_BY_STATUS.single.directForeignTaxCreditCapCents;
export const FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS = 2_000_000;

interface ForeignTaxCreditAllowance {
  capCents: number;
  allowedCents: number;
  exceedsCap: boolean;
}

export interface Form1116QdcgInputs {
  foreignQdcgCents: number;
  worldwideNetCapitalGainCents: number;
  ltcgBrackets: readonly TaxBracket[];
  exception?: {
    regularOrdinaryIncomeCents: number;
    ordinaryTop24CeilingCents: number;
    allBasketForeignQdcgCents: number;
    amtOrdinaryCeilingCents: number;
  };
  topRatePercent?: 37 | 28;
  stackingBaseCents?: number;
  worldwide25Cents?: number;
  worldwide28Cents?: number;
  amtRateGroups?: { line17: number; line30: number; line33: number };
}

interface Form1116PassiveInputs {
  vintagePriorCents?: number;
  foreignTaxPaidCents: number;
  priorCarryforwardCents?: number;
  foreignPassiveIncomeCents: number;
  relatedExpensesCents?: number | undefined;
  grossForeignIncomeCents?: number | undefined;
  worldwideGrossIncomeCents?: number;
  deductionCents?: number;
  worldwideTaxableIncomeCents: number;
  regularTaxCents: number;
  qdcg?: Form1116QdcgInputs;
}

export interface Form1116PassiveResult {
  vintages?: VintageLedger;
  foreignTaxPaidCents: number;
  priorCarryforwardCents: number;
  foreignPassiveIncomeCents: number;
  relatedExpensesCents: number;
  grossForeignIncomeCents: number;
  worldwideGrossIncomeCents: number;
  line3aDeductionCents: number;
  allocatedDeductionCents: number;
  netForeignPassiveIncomeCents: number;
  worldwideTaxableIncomeCents: number;
  regularTaxCents: number;
  limitationCents: number;
  allowedCreditCents: number;
  carryforwardOutCents: number;
  generalCarryback?: {
    priorTaxYear: number;
    priorExcessLimitationCents: number;
    currentYearExcessCents: number;
    carrybackCents: number;
    currentYearCarryforwardCents: number;
    priorCarryforwardRemainingCents: number;
  };
  qdcgAdjustmentApplied: boolean;
  foreignQdcgCents: number;
  adjustedForeignPassiveIncomeCents: number;
  adjustedWorldwideTaxableIncomeCents: number;
}

export interface Form1116CategoryIncome {
  foreignIncomeCents: number;
  relatedExpensesCents?: number;
  grossForeignIncomeCents?: number;
}

export interface AmtForm1116BasketInputs extends Form1116CategoryIncome {
  foreignTaxPaidCents: number;
  priorCarryforwardCents?: number;
  worldwideGrossIncomeCents: number;
  qdcg?: Form1116QdcgInputs;
}

export interface AmtForm1116BasketsInputs {
  passive?: AmtForm1116BasketInputs;
  general?: AmtForm1116BasketInputs;
  foreignBranch?: AmtForm1116BasketInputs;
  section951a?: AmtForm1116BasketInputs;
}

export interface ForeignTaxCreditContext {
  foreignTaxPaidCents: number;
  priorCarryforwardCents?: number;
  totalIncomeCents: number;
  worldwideGrossIncomeCents?: number;
  deductionCents: number;
  taxableIncomeBeforeFloorCents: number;
  seniorDeductionCents: number;
  netCapitalGainCents: number;
  unrecapturedSection1250GainCents?: number;
  rate28GainCents?: number;
  scheduleDLine10Cents?: number;
  incomeTaxCents: number;
  ltcgBrackets?: readonly TaxBracket[];
  generalIncome?: Form1116CategoryIncome;
}

export interface Form1116BasketSummary {
  passiveAllowedCreditCents: number;
  generalAllowedCreditCents: number;
  foreignBranchAllowedCreditCents?: number;
  section951aAllowedCreditCents?: number;
  regularTaxCapCents: number;
  regularTaxCapAppliedCents: number;
}

export function directForeignTaxCreditCapCents(filingStatus: FilingStatus): number {
  return STATUTORY_PARAMS_BY_STATUS[filingStatus].directForeignTaxCreditCapCents;
}

export function foreignTaxCreditAllowance(foreignTaxPaidCents: number, filingStatus: FilingStatus): ForeignTaxCreditAllowance {
  const capCents = directForeignTaxCreditCapCents(filingStatus);
  return { capCents, allowedCents: Math.min(foreignTaxPaidCents, capCents), exceedsCap: foreignTaxPaidCents > capCents };
}

export function foreignTaxCreditAllowanceForParams(foreignTaxPaidCents: number, params: ReturnTaxParams): ForeignTaxCreditAllowance {
  const capCents = params.federal.directForeignTaxCreditCapCents;
  return { capCents, allowedCents: Math.min(foreignTaxPaidCents, capCents), exceedsCap: foreignTaxPaidCents > capCents };
}

function includedForeignDivs(input: TaxReturnInput) {
  return taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages
    ? input.form1099Divs
    : input.form1099Divs.filter((f) => f.owner !== "spouse");
}

function includedForeignInts(input: TaxReturnInput) {
  return taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages
    ? input.form1099Ints
    : input.form1099Ints.filter((f) => f.owner !== "spouse");
}

function hasCompleteForeignPassiveIncome(input: TaxReturnInput): boolean {
  if ((input.foreignPassiveIncomeCents ?? 0) > 0) return true;
  if (includedForeignInts(input).some((f) => (f.box6ForeignTaxPaidCents ?? 0) > 0) && input.foreignPassiveIncomeCents === undefined) {
    return false;
  }
  const divs = includedForeignDivs(input);
  const taxSlips = divs.filter((f) => f.box7ForeignTaxPaidCents > 0);
  if (taxSlips.length > 0) {
    return taxSlips.every((f) => f.foreignPassiveIncomeCents !== undefined);
  }
  return input.foreignPassiveIncomeCents !== undefined || divs.some((f) => f.foreignPassiveIncomeCents !== undefined);
}

export function totalForeignPassiveIncomeCents(input: TaxReturnInput): number | undefined {
  if (!hasCompleteForeignPassiveIncome(input)) return undefined;
  return sumSafeCents([input.foreignPassiveIncomeCents ?? 0, ...includedForeignDivs(input).map((f) => f.foreignPassiveIncomeCents ?? 0)]);
}

export function totalForeignQdcgCents(input: TaxReturnInput): number | undefined {
  const divs = includedForeignDivs(input);
  const hasAny =
    input.foreignQualifiedDividendsAndLtcgCents !== undefined || divs.some((f) => f.foreignQualifiedDividendsAndLtcgCents !== undefined);
  if (!hasAny) return undefined;
  return sumSafeCents([input.foreignQualifiedDividendsAndLtcgCents ?? 0, ...divs.map((f) => f.foreignQualifiedDividendsAndLtcgCents ?? 0)]);
}

function applyForm1116QdcgAdjustment(
  foreignPassiveIncomeCents: number,
  worldwideTaxableIncomeCents: number,
  qdcg: Form1116QdcgInputs | undefined,
  { line, applyRationalRate }: LineMath,
) {
  if (!qdcg) {
    return {
      qdcgAdjustmentApplied: false,
      foreignQdcgCents: 0,
      adjustedForeignPassiveIncomeCents: foreignPassiveIncomeCents,
      adjustedWorldwideTaxableIncomeCents: worldwideTaxableIncomeCents,
    };
  }
  const uncappedForeignQdcgCents = line(Math.max(0, qdcg.foreignQdcgCents));
  const foreignQdcgCents = Math.min(uncappedForeignQdcgCents, foreignPassiveIncomeCents);
  const stackingBaseCents = Math.min(worldwideTaxableIncomeCents, Math.max(0, qdcg.stackingBaseCents ?? worldwideTaxableIncomeCents));
  const worldwide25Cents = Math.min(stackingBaseCents, Math.max(0, qdcg.worldwide25Cents ?? 0));
  const worldwide28Cents =
    qdcg.topRatePercent === 28
      ? 0
      : Math.min(sumSafeCents([stackingBaseCents, -worldwide25Cents]), Math.max(0, qdcg.worldwide28Cents ?? 0));
  const worldwidePrefCents = Math.min(
    sumSafeCents([stackingBaseCents, -worldwide25Cents, -worldwide28Cents]),
    Math.max(0, qdcg.worldwideNetCapitalGainCents),
  );
  const totalWorldwidePrefCents = sumSafeCents([worldwidePrefCents, worldwide25Cents, worldwide28Cents]);
  const stackingOrdCents = sumSafeCents([stackingBaseCents, -totalWorldwidePrefCents]);
  const qdcgTopCents = sumSafeCents([stackingOrdCents, worldwidePrefCents]);
  const worldwideNonPrefCents = sumSafeCents([worldwideTaxableIncomeCents, -totalWorldwidePrefCents]);
  const zeroTopCents = qdcg.ltcgBrackets[0]?.upToCents ?? 0;
  const fifteenTopCents = qdcg.ltcgBrackets[1]?.upToCents ?? 0;
  const worldwide15Cents =
    qdcg.amtRateGroups?.line30 ?? Math.max(0, Math.min(qdcgTopCents, fifteenTopCents) - Math.max(stackingOrdCents, zeroTopCents));
  const worldwide20Cents = qdcg.amtRateGroups?.line33 ?? Math.max(0, qdcgTopCents - Math.max(stackingOrdCents, fifteenTopCents));
  const { exception } = qdcg;
  const exceptionApplies = exception
    ? exception.regularOrdinaryIncomeCents <= exception.ordinaryTop24CeilingCents &&
      line(exception.allBasketForeignQdcgCents) < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS &&
      (qdcg.stackingBaseCents === undefined || stackingOrdCents <= exception.amtOrdinaryCeilingCents)
    : worldwide20Cents === 0 && uncappedForeignQdcgCents < FORM_1116_QDCG_EXCEPTION_THRESHOLD_CENTS;
  const qdcgAdjustmentApplied = totalWorldwidePrefCents > 0 && !exceptionApplies;
  if (!qdcgAdjustmentApplied) {
    return {
      qdcgAdjustmentApplied: false,
      foreignQdcgCents,
      adjustedForeignPassiveIncomeCents: foreignPassiveIncomeCents,
      adjustedWorldwideTaxableIncomeCents: worldwideTaxableIncomeCents,
    };
  }
  const topRateDenom = BigInt(qdcg.topRatePercent ?? 37);
  const foreign20Cents = Math.min(foreignQdcgCents, worldwide20Cents);
  const foreign15Cents = Math.min(sumSafeCents([foreignQdcgCents, -foreign20Cents]), worldwide15Cents);
  const foreignOrdCents = sumSafeCents([foreignPassiveIncomeCents, -foreignQdcgCents]);
  const adjustedForeignPassiveIncomeCents = Math.min(
    foreignPassiveIncomeCents,
    sumSafeCents([
      foreignOrdCents,
      applyRationalRate(foreign15Cents, 15n, topRateDenom),
      applyRationalRate(foreign20Cents, 20n, topRateDenom),
    ]),
  );
  const adjustedWorldwideTaxableIncomeCents =
    qdcg.amtRateGroups?.line17 === 0
      ? worldwideTaxableIncomeCents
      : Math.min(
          worldwideTaxableIncomeCents,
          sumSafeCents([
            worldwideNonPrefCents,
            applyRationalRate(worldwide15Cents, 15n, topRateDenom),
            applyRationalRate(worldwide20Cents, 20n, topRateDenom),
            applyRationalRate(worldwide25Cents, 25n, topRateDenom),
            applyRationalRate(worldwide28Cents, 28n, topRateDenom),
          ]),
        );
  return { qdcgAdjustmentApplied: true, foreignQdcgCents, adjustedForeignPassiveIncomeCents, adjustedWorldwideTaxableIncomeCents };
}

export function calculateForm1116PassiveCredit(inputs: Form1116PassiveInputs, math: LineMath): Form1116PassiveResult {
  const { line, roundRational } = math;
  const currentForeignTaxPaidCents = line(inputs.foreignTaxPaidCents);
  const priorCarryforwardCents = inputs.vintagePriorCents ?? line(Math.max(0, inputs.priorCarryforwardCents ?? 0));
  const foreignTaxPaidCents = sumSafeCents([currentForeignTaxPaidCents, priorCarryforwardCents]);
  const foreignPassiveIncomeCents = line(inputs.foreignPassiveIncomeCents);
  const relatedExpensesCents = line(Math.max(0, inputs.relatedExpensesCents ?? 0));
  const grossForeignIncomeCents = Math.max(foreignPassiveIncomeCents, line(inputs.grossForeignIncomeCents ?? 0));
  const worldwideGrossIncomeCents = Math.max(0, inputs.worldwideGrossIncomeCents ?? 0);
  const deductionCents = line(Math.max(0, inputs.deductionCents ?? 0));
  const effectiveGrossIncomeCents = Math.max(grossForeignIncomeCents, worldwideGrossIncomeCents);
  const allocatedDeductionCents =
    deductionCents > 0 && grossForeignIncomeCents > 0 && effectiveGrossIncomeCents > 0
      ? Math.min(deductionCents, roundRational(BigInt(deductionCents) * BigInt(grossForeignIncomeCents), BigInt(effectiveGrossIncomeCents)))
      : 0;
  const worldwideTaxableIncomeCents = Math.max(0, inputs.worldwideTaxableIncomeCents);
  const { qdcgAdjustmentApplied, foreignQdcgCents, adjustedForeignPassiveIncomeCents, adjustedWorldwideTaxableIncomeCents } =
    applyForm1116QdcgAdjustment(foreignPassiveIncomeCents, worldwideTaxableIncomeCents, inputs.qdcg, math);
  const netForeignPassiveIncomeCents = Math.max(
    0,
    sumSafeCents([adjustedForeignPassiveIncomeCents, -relatedExpensesCents, -allocatedDeductionCents]),
  );
  const regularTaxCents = Math.max(0, inputs.regularTaxCents);
  const cappedForeignIncomeCents = Math.min(netForeignPassiveIncomeCents, adjustedWorldwideTaxableIncomeCents);
  const limitationCents =
    adjustedWorldwideTaxableIncomeCents > 0 && regularTaxCents > 0 && cappedForeignIncomeCents > 0
      ? Math.min(
          regularTaxCents,
          roundRational(BigInt(regularTaxCents) * BigInt(cappedForeignIncomeCents), BigInt(adjustedWorldwideTaxableIncomeCents)),
        )
      : 0;
  const allowedCreditCents = Math.min(foreignTaxPaidCents, limitationCents);
  const carryforwardOutCents = sumSafeCents([foreignTaxPaidCents, -allowedCreditCents]);
  return {
    foreignTaxPaidCents: currentForeignTaxPaidCents,
    priorCarryforwardCents,
    foreignPassiveIncomeCents,
    relatedExpensesCents,
    grossForeignIncomeCents,
    worldwideGrossIncomeCents: effectiveGrossIncomeCents,
    line3aDeductionCents: deductionCents,
    allocatedDeductionCents,
    netForeignPassiveIncomeCents,
    worldwideTaxableIncomeCents,
    regularTaxCents,
    limitationCents,
    allowedCreditCents,
    carryforwardOutCents,
    qdcgAdjustmentApplied,
    foreignQdcgCents,
    adjustedForeignPassiveIncomeCents,
    adjustedWorldwideTaxableIncomeCents,
  };
}

export function buildBasketQdcgInputs(
  basket: "passive" | "general" | "foreignBranch" | "section951a",
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  params: ReturnTaxParams | undefined,
): Form1116QdcgInputs | undefined {
  if (ctx.netCapitalGainCents <= 0) return undefined;
  const passiveQdcgCents = totalForeignQdcgCents(input);
  const foreignQdcgByBasket = {
    passive: passiveQdcgCents,
    general: input.foreignGeneralQdcgCents ?? 0,
    foreignBranch: input.foreignBranchQdcgCents ?? 0,
    section951a: input.foreignSection951aQdcgCents ?? 0,
  };
  const foreignQdcgCents = foreignQdcgByBasket[basket];
  if (foreignQdcgCents === undefined) return undefined;
  const resolvedParams = params ?? taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const ordinaryTop24CeilingCents = resolvedParams.federal.ordinaryBrackets[3]?.upToCents;
  const line18Cents = line18TaxableIncomeCents(ctx);
  const rateGroups = resolveRegularForm1116RateGroups(
    line18Cents,
    ctx.netCapitalGainCents,
    ctx.unrecapturedSection1250GainCents ?? 0,
    ctx.rate28GainCents ?? 0,
    ctx.scheduleDLine10Cents ?? ctx.netCapitalGainCents,
    ordinaryTop24CeilingCents ?? 0,
  );
  return {
    foreignQdcgCents,
    worldwideNetCapitalGainCents: rateGroups.worldwideNetCapitalGainCents,
    ...(rateGroups.worldwide25Cents > 0 && { worldwide25Cents: rateGroups.worldwide25Cents }),
    ...(rateGroups.worldwide28Cents > 0 && { worldwide28Cents: rateGroups.worldwide28Cents }),
    ltcgBrackets: ctx.ltcgBrackets ?? resolvedParams.federal.ltcgBrackets,
    ...(ordinaryTop24CeilingCents !== undefined && {
      exception: {
        regularOrdinaryIncomeCents: Math.max(0, sumSafeCents([line18Cents, -ctx.netCapitalGainCents])),
        ordinaryTop24CeilingCents,
        amtOrdinaryCeilingCents: resolvedParams.federal.amt.rate28ThresholdCents,
        allBasketForeignQdcgCents: sumSafeCents(Object.values(foreignQdcgByBasket).map((cents) => cents ?? 0)),
      },
    }),
    topRatePercent: 37,
  };
}

export function generalCategoryIncome(input: TaxReturnInput, ctx: ForeignTaxCreditContext): Form1116CategoryIncome {
  return ctx.generalIncome ?? categoryIncome(input.foreignGeneralIncomeCents, input.foreignGeneralExpensesCents);
}

export function categoryIncome(incomeCents: number | undefined, expensesCents: number | undefined): Form1116CategoryIncome {
  return { foreignIncomeCents: incomeCents ?? 0, relatedExpensesCents: expensesCents ?? 0 };
}

export function amtCategoryIncome(form1116: Form1116PassiveResult): Form1116CategoryIncome {
  const { foreignPassiveIncomeCents: foreignIncomeCents, relatedExpensesCents, grossForeignIncomeCents } = form1116;
  return { foreignIncomeCents, relatedExpensesCents, grossForeignIncomeCents };
}

export function line18TaxableIncomeCents(ctx: ForeignTaxCreditContext): number {
  return Math.max(0, sumSafeCents([ctx.taxableIncomeBeforeFloorCents, ctx.seniorDeductionCents]));
}

export function line3eWorldwideGrossIncomeCents(ctx: ForeignTaxCreditContext): number {
  return ctx.worldwideGrossIncomeCents ?? ctx.totalIncomeCents;
}

export function computePassiveBasket(
  input: TaxReturnInput,
  ctx: ForeignTaxCreditContext,
  math: LineMath,
  params: ReturnTaxParams | undefined,
  foreignPassiveIncomeCents: number,
  vintagePriorCents?: number,
): Form1116PassiveResult {
  const qdcg = buildBasketQdcgInputs("passive", input, ctx, params);
  return calculateForm1116PassiveCredit(
    {
      ...(vintagePriorCents !== undefined && { vintagePriorCents }),
      foreignTaxPaidCents: ctx.foreignTaxPaidCents,
      priorCarryforwardCents: ctx.priorCarryforwardCents ?? 0,
      foreignPassiveIncomeCents,
      relatedExpensesCents: input.foreignPassiveExpensesCents ?? 0,
      worldwideGrossIncomeCents: line3eWorldwideGrossIncomeCents(ctx),
      deductionCents: ctx.deductionCents,
      worldwideTaxableIncomeCents: line18TaxableIncomeCents(ctx),
      regularTaxCents: ctx.incomeTaxCents,
      ...(qdcg && { qdcg }),
    },
    math,
  );
}
