import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { stateLines, taxableAfter } from "./brackets.js";
import type { FilingStateCode, StateFederalContext, StateModule, StateModuleOutput, StatutoryStateApportionment } from "./types.js";

export type StateApportionment = NonNullable<StateModuleOutput["apportionment"]>;
type Prorate = (cents: number) => number;

export const GENERIC_PAYMENT_LINES = { withholding: "Withholding", estimated: "Estimated", refund: "Refund", owed: "Owed" };

const ratioLabel = (ratio: Rational) => (Number(ratio.num) / Number(ratio.den)).toFixed(4);

export function partYearCreditWarning(code: FilingStateCode, basis = "the income ratio"): EngineWarning {
  return {
    code: "STATE_PART_YEAR_CREDIT_PRORATION",
    message: `${code} part-year/nonresident credits are prorated by ${basis}; verify each credit's own residency rules on the nonresident form.`,
  };
}

export function sourcedIncomeCents(entry: StateResidency, totalCents: number, prorate: Prorate, math: LineMath): number {
  if (entry.apportionmentRatio !== undefined || entry.stateSourceIncomeCents === undefined) return prorate(totalCents);
  return Math.max(0, math.line(entry.stateSourceIncomeCents));
}

function settleCredits(
  code: FilingStateCode,
  taxBeforeCreditsCents: number,
  credits: { nonrefundableCents: number; refundableCents: number },
  prorate: Prorate,
  math: LineMath,
  basis?: string,
) {
  const nonrefundableCents = Math.min(taxBeforeCreditsCents, prorate(credits.nonrefundableCents));
  const afterNonrefundableCents = math.line(Math.max(0, taxBeforeCreditsCents - nonrefundableCents));
  const refundableCents = math.line(prorate(credits.refundableCents));
  return {
    nonrefundableCents,
    afterNonrefundableCents,
    totalTaxCents: Math.max(0, afterNonrefundableCents - refundableCents),
    refundableCreditsCents: Math.max(0, refundableCents - afterNonrefundableCents),
    absorbedRefundableCreditsCents: Math.min(afterNonrefundableCents, refundableCents),
    warnings: credits.nonrefundableCents > 0 || credits.refundableCents > 0 ? [partYearCreditWarning(code, basis)] : [],
  };
}

export function outOfStateLossWarning(code: FilingStateCode): EngineWarning {
  return {
    code: "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW",
    message: `${code}-source income exceeds worldwide income because out-of-state losses offset it; verify ${code}'s loss sourcing, carryover and ratio rules on the nonresident/part-year form.`,
  };
}

const ADDITION_LINES: ReadonlySet<string> = new Set(["PTET-ADD", "MUNI-ADD"]);

export function ratioOfTaxApportionment(
  code: FilingStateCode,
  formName: string,
  resident: StateModuleOutput,
  worldwideIncomeCents: number,
  math: LineMath,
  methodWarnings: EngineWarning[] = [],
  residentOnSource?: (sourceCents: number) => StateModuleOutput,
): StateApportionment {
  return {
    worldwideIncomeCents: () => worldwideIncomeCents,
    calculate(entry, resolvedRatio): StatutoryStateApportionment {
      const source = entry.apportionmentRatio === undefined ? entry.stateSourceIncomeCents : undefined;
      const outOfStateLoss = source !== undefined && source > 0 && source > worldwideIncomeCents;
      const onSource = outOfStateLoss && residentOnSource ? residentOnSource(source) : undefined;
      const ratio = onSource ? { num: 1n, den: 1n } : resolvedRatio;
      const prorate: Prorate = (cents) => math.applyRationalRate(cents, ratio.num, ratio.den);
      const resolvedResident = onSource ?? resident;
      const { state } = resolvedResident;
      const postCredit = resolvedResident.postApportionmentCreditCents ?? 0;
      const prePostCreditFullTaxCents = sumSafeCents([state.totalTaxCents, postCredit]);
      const prePostCreditApportionedTaxCents = prorate(prePostCreditFullTaxCents);
      const appliedPostCreditCents = Math.min(prePostCreditApportionedTaxCents, postCredit);
      const totalTaxCents = taxableAfter(prePostCreditApportionedTaxCents, postCredit);
      const residentOstcBaseCents = resolvedResident.ostcEligibleTaxCents ?? state.totalTaxCents;
      const ostcEligibleTaxCents = taxableAfter(prorate(sumSafeCents([residentOstcBaseCents, postCredit])), postCredit);
      const ptetCreditEligibleTaxCents =
        resolvedResident.ptetCreditEligibleTaxCents !== undefined
          ? taxableAfter(prorate(sumSafeCents([resolvedResident.ptetCreditEligibleTaxCents, postCredit])), postCredit)
          : undefined;
      const absorbedRefundableCreditsCents =
        resolvedResident.absorbedRefundableCreditsCents !== undefined ? prorate(resolvedResident.absorbedRefundableCreditsCents) : 0;
      const refundableCreditsCents = prorate(state.refundableCreditsCents ?? 0);
      const hasProratedCredits = [resolvedResident.appliedCreditsCents, state.refundableCreditsCents].some(
        (cents) => cents !== undefined && cents > 0,
      );
      const warnings = [
        ...(hasProratedCredits ? [partYearCreditWarning(code)] : []),
        ...(outOfStateLoss ? [outOfStateLossWarning(code)] : []),
        ...methodWarnings,
      ];
      return {
        formName,
        taxableIncomeCents: prorate(state.taxableIncomeCents),
        totalTaxCents,
        ostcEligibleTaxCents,
        ...(ptetCreditEligibleTaxCents !== undefined ? { ptetCreditEligibleTaxCents } : {}),
        ...(absorbedRefundableCreditsCents > 0 ? { absorbedRefundableCreditsCents } : {}),
        refundableCreditsCents,
        paymentLines: GENERIC_PAYMENT_LINES,
        warnings,
        lines: stateLines([
          [
            "Base",
            `${code} taxable income as if a full-year resident${onSource ? ` on the greater ${code}-source income` : ""}`,
            state.taxableIncomeCents,
          ],
          ...(code === "RI" ? [["FullExcess", "Full-year refundable excess", state.refundableCreditsCents ?? 0] as const] : []),
          ...(code === "AR"
            ? [
                [
                  "Gross",
                  "Arkansas tax before credits",
                  state.lines.find((row) => row.line === "6")?.amountCents ?? state.totalTaxCents,
                ] as const,
              ]
            : []),
          ...(code === "KS"
            ? state.lines.filter((row) => row.line === "4n").map((row) => [row.line, row.label, row.amountCents] as const)
            : []),
          ...(code === "MO" || code === "OK"
            ? state.lines.filter((row) => ADDITION_LINES.has(row.line)).map((row) => [row.line, row.label, row.amountCents] as const)
            : []),
          ["Worldwide", `${code} income from all sources`, worldwideIncomeCents],
          ["Full", `${code} tax as if a full-year resident`, postCredit > 0 ? prePostCreditFullTaxCents : state.totalTaxCents],
          ...(postCredit > 0
            ? [
                [
                  "PreCreditTax",
                  `Apportioned ${code} income tax before post-apportionment credit`,
                  prePostCreditApportionedTaxCents,
                ] as const,
                ["PostCredit", `${code} unprorated post-apportionment credit`, appliedPostCreditCents] as const,
              ]
            : []),
          [
            "Ratio",
            `${entry.residency === "part_year" ? "Part-year" : "Nonresident"} income ratio ${ratioLabel(ratio)}`,
            Math.max(0, entry.stateSourceIncomeCents ?? prorate(worldwideIncomeCents)),
          ],
          ["Tax", `Apportioned ${code} income tax (${ratioLabel(ratio)})`, totalTaxCents],
        ]),
      };
    },
  };
}

type MethodWarnings = (input: TaxReturnInput, federal: StateFederalContext) => EngineWarning[];
type WorldwideIncomeResolver = (input: TaxReturnInput, federal: StateFederalContext, math: LineMath, resident: StateModuleOutput) => number;

export function withRatioOfTaxApportionment<C extends FilingStateCode>(
  module: StateModule<C>,
  formName: string,
  worldwideIncome?: WorldwideIncomeResolver,
  methodWarnings?: MethodWarnings,
): StateModule<C> {
  return {
    code: module.code,
    calculate(input, federal, math) {
      const resident = module.calculate(input, federal, math);
      if (resident.apportionment || resident.state.status !== "calculated") return resident;
      const warnings = methodWarnings?.(input, federal);
      const worldwideIncomeCents = worldwideIncome ? worldwideIncome(input, federal, math, resident) : federal.agiCents;
      return { ...resident, apportionment: ratioOfTaxApportionment(module.code, formName, resident, worldwideIncomeCents, math, warnings) };
    },
  };
}

interface ProratedDeductionCredits {
  nonrefundableCents: number;
  refundableCents: number;
}

interface ProratedDeductionPlan {
  code: FilingStateCode;
  formName: string;
  totalIncomeCents: number;
  deductionCents: number;
  unproratedDeductionCents?: number;
  partYearWarnings?: EngineWarning[];
  warnings?: EngineWarning[];
  ratioScale?: bigint;
  deductionShare?: (entry: StateResidency, ratio: Rational) => Rational;
  creditShare?: (entry: StateResidency, ratio: Rational) => Rational;
  creditBasis?: string;
  taxBeforeCredits: (taxableCents: number, prorate: Prorate, incomeCents: number, deductionShare: Rational) => number;
  credits:
    | ProratedDeductionCredits
    | ((taxBeforeCreditsCents: number, prorate: Prorate, entry: StateResidency) => ProratedDeductionCredits);
  paymentLines?: StatutoryStateApportionment["paymentLines"];
  lines: { income: string; deduction: string; taxable: string; tax: string };
}

export function proratedDeductionApportionment(plan: ProratedDeductionPlan, math: LineMath): StateApportionment {
  return {
    worldwideIncomeCents: () => plan.totalIncomeCents,
    ...(plan.ratioScale !== undefined && { ratioScale: plan.ratioScale }),
    calculate(entry, ratio): StatutoryStateApportionment {
      const prorate: Prorate = (cents) => math.applyRationalRate(cents, ratio.num, ratio.den);
      const share = plan.deductionShare?.(entry, ratio) ?? ratio;
      const deductionCents = sumSafeCents([
        plan.unproratedDeductionCents ?? 0,
        math.applyRationalRate(plan.deductionCents, share.num, share.den),
      ]);
      const incomeCents = sourcedIncomeCents(entry, plan.totalIncomeCents, prorate, math);
      const taxableCents = taxableAfter(incomeCents, deductionCents);
      const taxableIncomeCents = math.line(taxableCents);
      const taxCents = math.line(plan.taxBeforeCredits(taxableCents, prorate, incomeCents, share));
      const resolvedCredits = typeof plan.credits === "function" ? plan.credits(taxCents, prorate, entry) : plan.credits;
      const creditShare = plan.creditShare?.(entry, ratio) ?? ratio;
      const prorateCredit: Prorate = (cents) => math.applyRationalRate(cents, creditShare.num, creditShare.den);
      const settled = settleCredits(plan.code, taxCents, resolvedCredits, prorateCredit, math, plan.creditBasis);
      return {
        formName: plan.formName,
        taxableIncomeCents,
        totalTaxCents: settled.totalTaxCents,
        ostcEligibleTaxCents: settled.afterNonrefundableCents,
        ...(settled.absorbedRefundableCreditsCents > 0
          ? {
              ptetCreditEligibleTaxCents: settled.afterNonrefundableCents,
              absorbedRefundableCreditsCents: settled.absorbedRefundableCreditsCents,
            }
          : {}),
        refundableCreditsCents: settled.refundableCreditsCents,
        paymentLines: plan.paymentLines ?? GENERIC_PAYMENT_LINES,
        warnings: [
          ...settled.warnings,
          ...(plan.warnings ?? []),
          ...(entry.residency === "part_year" ? (plan.partYearWarnings ?? []) : []),
        ],
        lines: stateLines([
          ...(plan.code === "DE"
            ? [
                ["Worldwide", "Delaware worldwide AGI", plan.totalIncomeCents] as const,
                ["FullDed", "Delaware full-year deduction", plan.deductionCents] as const,
              ]
            : []),
          [plan.lines.income, `${plan.code}-source income`, incomeCents],
          [plan.lines.deduction, `Prorated ${plan.code} deductions and exemptions (${ratioLabel(share)})`, deductionCents],
          [plan.lines.taxable, `${plan.code} taxable income`, taxableIncomeCents],
          [plan.lines.tax, `${plan.code} income tax at resident rates`, taxCents],
          ...(settled.nonrefundableCents > 0
            ? [["Credits", `Prorated ${plan.code} nonrefundable credits`, settled.nonrefundableCents] as const]
            : []),
        ]),
      };
    },
  };
}
