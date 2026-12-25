import type { EngineWarning } from "../core/engine-warning.js";
import type { NcD400Result } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { resolveRatio } from "./apportionment-ratio.js";
import { buildNcLines, customOstcPresentation, runPostOstcAdjustment, summarizeMultiStateReturns } from "./apportionment-summary.js";
import { stateLines, w2WithholdingForState } from "./brackets.js";
import { stateApportionedEstimatedLabel } from "./estimated-payments.js";
import { stateFilingInput } from "./filing-input.js";
import { validatePartYearMoveDates } from "./move-dates.js";
import { ostcDraftRows } from "./ostc-drafts.js";
import { allocationWarnings, otherStateCreditWarnings } from "./other-state-credit-warnings.js";
import { computeOtherStateTaxCredits, isWageOnlyIncome } from "./other-state-tax-credit.js";
import { appliedPtetAddbackFromState } from "./ptet-out-of-state.js";
import { adjustEntryForStatePtet, applyPtetCreditSettlement } from "./ptet-settlement.js";
import { reciprocalExemptLines, resolveWageReciprocity, type WageReciprocity, wageReciprocityLines } from "./reciprocity.js";
import { emptyNcD400, uncalculatedStateResult } from "./tier-zero.js";
import type {
  ApportionedStateReturn,
  FilingStateCode,
  OtherStateTaxCreditItem,
  StateFederalContext,
  StateModule,
  StateModuleResolver,
  StateReturnLine,
  StateReturnResult,
  StatutoryStateApportionment,
} from "./types.js";

export { roundRatioToFourDecimals } from "./apportionment-ratio.js";
export { summarizeMultiStateReturns };

interface DraftRow {
  entry: StateResidency;
  ratio: Rational;
  apportionmentRatio: number;
  state: StateReturnResult;
  nc: NcD400Result | null;
  taxableIncomeCents: number;
  stateIncomeCents: number;
  ostcIncomeBaseCents: number;
  ostcEligibleTaxCents: number;
  ptetCreditEligibleTaxCents?: number;
  absorbedRefundableCreditsCents: number;
  apportionedTaxBeforeCreditsCents: number;
  withholdingCents: number;
  estimatedPaymentsCents: number;
  refundableCreditsCents: number;
  totalPaymentsCents: number;
  statutory?: StatutoryStateApportionment;
  stateModule?: StateModule;
  reciprocity: WageReciprocity;
}
const creditStatesLabel = (credits: readonly OtherStateTaxCreditItem[]): string => credits.map((item) => item.otherState).join(", ");
function buildStatePresentation(
  row: DraftRow,
  creditCents: number,
  credits: readonly OtherStateTaxCreditItem[],
  totalTaxCents: number,
  balanceCents: number,
): { formName: string | null; lines: StateReturnLine[]; localTaxCents?: number } {
  const { entry, state, nc, apportionmentRatio, taxableIncomeCents, apportionedTaxBeforeCreditsCents, totalPaymentsCents } = row;
  if (state.status !== "calculated" || state.formName === null) return { formName: null, lines: [] };
  if (entry.residency === "full_year" && creditCents === 0) return { formName: state.formName, lines: state.lines };
  const refund = balanceCents >= 0;
  const residencyLabel = entry.residency === "part_year" ? "Part-Year" : "Nonresident";
  if (nc)
    return {
      formName: row.statutory?.formName ?? state.formName,
      lines: buildNcLines(row, creditCents, credits, totalTaxCents, balanceCents),
    };
  const ratioLabel = apportionmentRatio.toFixed(4);
  const creditLines: StateReturnLine[] =
    creditCents > 0
      ? stateLines([
          ["Credit", `Other-state tax credit (${creditStatesLabel(credits)})`, creditCents],
          ["Net Tax", `Net ${entry.state} income tax after credits`, totalTaxCents],
        ])
      : [];
  const cpLines = state.lines.filter((line) => line.line === "CP");
  const reciprocityLines = wageReciprocityLines(entry.state, row.reciprocity);
  if (row.statutory) {
    const { formName, lines, paymentLines: numbers } = row.statutory;
    const bodyLines = row.reciprocity.exempt ? reciprocalExemptLines(entry.state) : lines;
    const custom = row.reciprocity.exempt
      ? undefined
      : customOstcPresentation(row, formName, bodyLines, creditCents, credits, row.statutory.localTaxCents);
    const extraCpLines = cpLines.filter((cp) => !bodyLines.some((line) => line.line === cp.line));
    return {
      formName,
      ...(custom?.localTaxCents !== undefined ? { localTaxCents: custom.localTaxCents } : {}),
      lines: [
        ...reciprocityLines,
        ...(custom ? custom.lines : [...bodyLines, ...creditLines]),
        ...extraCpLines,
        ...stateLines([
          [numbers.withholding, `${entry.state} withholding`, row.withholdingCents],
          [numbers.estimated, stateApportionedEstimatedLabel(entry.state), state.estimatedPaymentsCents],
          [refund ? numbers.refund : numbers.owed, `${entry.state} ${refund ? "refund" : "amount owed"}`, Math.abs(balanceCents)],
        ]),
      ],
    };
  }
  const paymentLines = stateLines([
    ["Payments", `${entry.state} withholding & estimated payments`, sumSafeCents([totalPaymentsCents, state.paymentsAdjustmentCents ?? 0])],
    [refund ? "Refund" : "Owed", `${entry.state} ${refund ? "refund" : "amount owed"}`, Math.abs(balanceCents)],
  ]);
  if (entry.residency === "full_year") {
    const baseLines = state.lines.filter((row, index) => index < state.lines.length - 2 || ["21", "22", "33", "76"].includes(row.line));
    const custom = customOstcPresentation(row, state.formName, baseLines, creditCents, credits, state.localTaxCents);
    const fmt = row.stateModule?.formatFullYearOtherStateCreditLines;
    const body = custom
      ? custom.lines
      : creditCents > 0 && fmt
        ? fmt({
            state,
            baseLines,
            creditCents,
            creditStatesLabel: creditStatesLabel(credits),
            apportionedTaxBeforeCreditsCents,
            totalPaymentsCents,
          })
        : [...baseLines, ...creditLines];
    return {
      formName: state.formName,
      lines: [...body, ...paymentLines],
      ...(custom?.localTaxCents !== undefined ? { localTaxCents: custom.localTaxCents } : {}),
    };
  }
  return {
    formName: `${state.formName.startsWith(entry.state) ? state.formName : `${entry.state} ${state.formName}`} (${residencyLabel})`,
    lines: [
      ...stateLines([["Base", `Full-year ${entry.state} taxable income`, state.taxableIncomeCents]]),
      ...reciprocityLines,
      ...stateLines([
        ["Apportioned", `Prorated ${entry.state} taxable income (${ratioLabel})`, taxableIncomeCents],
        ["Tax", `Prorated ${entry.state} income tax (${ratioLabel})`, apportionedTaxBeforeCreditsCents],
      ]),
      ...creditLines,
      ...cpLines,
      ...paymentLines,
    ],
  };
}
export function calculateApportionedStateReturns(
  source: TaxReturnInput,
  entries: StateResidency[],
  federal: StateFederalContext,
  math: LineMath,
  resolveStateModule: StateModuleResolver,
) {
  const input = stateFilingInput(source);
  const modules = entries.map((entry) => resolveStateModule(entry.state));
  const bases = entries.map((entry, index) =>
    modules[index]?.calculate(input.state === "none" ? { ...input, state: entry.state } : input, federal, math),
  );
  const wageOnly = isWageOnlyIncome(input, federal);
  const ptetEntries = entries.map((entry) => adjustEntryForStatePtet(entry, input, math));
  const reciprocity = ptetEntries.map((entry, index) => {
    const base = bases[index];
    const worldwide = base?.apportionment?.worldwideIncomeCents(entry) ?? federal.agiCents;
    return resolveWageReciprocity(entry, ptetEntries, input, federal, wageOnly, math, resolveRatio(entry, federal, base), worldwide);
  });
  const ratios = reciprocity.map((recip, index) => resolveRatio(recip.entry, federal, bases[index]));
  const multiStateWarnings = [...allocationWarnings(entries, ratios), ...otherStateCreditWarnings(entries, { wageOnly })];
  const invalidDateStates = new Set(Object.keys(validatePartYearMoveDates(entries, input.taxYear).byState));
  if (invalidDateStates.size > 0) {
    multiStateWarnings.push({
      code: "STATE_APPORTIONMENT_INCOMPLETE",
      message: `Part-year move dates are invalid for ${[...invalidDateStates].sort((a, b) => a.localeCompare(b)).join(", ")}. Fix overlapping, out-of-year, or inverted date ranges before filing.`,
    });
  }
  const drafts: DraftRow[] = [];
  for (const [index, recip] of reciprocity.entries()) {
    const { entry } = recip;
    if (invalidDateStates.has(entry.state)) continue;
    const ratio = ratios[index];
    if (!ratio) {
      multiStateWarnings.push({
        code: "STATE_APPORTIONMENT_INCOMPLETE",
        message: `Enter an explicit apportionment ratio for ${entry.state} or provide state-source income with usable worldwide income.`,
      });
      continue;
    }
    const scoped = { ...input, state: entry.state };
    const base = bases[index];
    const state = base?.state ?? uncalculatedStateResult(scoped, federal, math);
    if (state.status !== "calculated" && state.status !== "no_income_tax") {
      multiStateWarnings.push({
        code: "STATE_APPORTIONMENT_INCOMPLETE",
        message: `A state tax calculation is unavailable for ${entry.state}.`,
      });
      continue;
    }
    const reciprocalWageExempt = recip.exempt;
    const statutory = entry.residency === "full_year" ? undefined : base?.apportionment?.calculate(entry, ratio);
    const taxableIncomeCents = reciprocalWageExempt
      ? 0
      : (statutory?.taxableIncomeCents ?? math.applyRationalRate(state.taxableIncomeCents, ratio.num, ratio.den));
    const apportionedTaxBeforeCreditsCents = reciprocalWageExempt
      ? 0
      : (statutory?.totalTaxCents ?? math.applyRationalRate(state.totalTaxCents, ratio.num, ratio.den));
    const withholdingCents = state.status === "no_income_tax" ? w2WithholdingForState(scoped, entry.state, math) : state.withholdingCents;
    if (state.status === "no_income_tax" && (input.stateEstimatedPaymentsCents?.[entry.state] ?? 0) > 0) {
      multiStateWarnings.push({
        code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
        message: `No ${entry.state} income tax return is calculated, so state estimated payments were not applied to a refund or balance due.`,
      });
    }
    const isFull = entry.residency === "full_year";
    const estimatedPaymentsCents = state.status === "calculated" ? state.estimatedPaymentsCents : 0;
    const refundableCreditsCents = reciprocalWageExempt
      ? 0
      : isFull
        ? (state.refundableCreditsCents ?? 0)
        : statutory
          ? (statutory.refundableCreditsCents ?? 0)
          : math.applyRationalRate(state.refundableCreditsCents ?? 0, ratio.num, ratio.den);
    const localWithholdingCents = isFull
      ? (state.localWithholdingCents ?? 0)
      : reciprocalWageExempt
        ? 0
        : (statutory?.localWithholdingCents ?? 0);
    const ostcEligibleTaxCents = reciprocalWageExempt
      ? 0
      : isFull
        ? (base?.ostcEligibleTaxCents ?? apportionedTaxBeforeCreditsCents)
        : statutory
          ? (statutory.ostcEligibleTaxCents ?? apportionedTaxBeforeCreditsCents)
          : base?.ostcEligibleTaxCents !== undefined
            ? math.applyRationalRate(base.ostcEligibleTaxCents, ratio.num, ratio.den)
            : apportionedTaxBeforeCreditsCents;
    const fullYearOstcIncome =
      base?.ostcIncomeBaseCents ?? base?.stateIncomeCents ?? base?.apportionment?.worldwideIncomeCents(entry) ?? federal.agiCents;
    const ostcIncomeBaseCents = isFull
      ? fullYearOstcIncome
      : (statutory?.ostcIncomeBaseCents ??
        (entry.stateSourceIncomeCents !== undefined
          ? Math.max(0, entry.stateSourceIncomeCents)
          : math.applyRationalRate(fullYearOstcIncome, ratio.num, ratio.den)));
    const ptetCreditEligibleTaxCents = reciprocalWageExempt
      ? 0
      : isFull
        ? base?.ptetCreditEligibleTaxCents
        : statutory
          ? statutory.ptetCreditEligibleTaxCents
          : base?.ptetCreditEligibleTaxCents !== undefined
            ? math.applyRationalRate(base.ptetCreditEligibleTaxCents, ratio.num, ratio.den)
            : undefined;
    const absorbedRefundableCreditsCents = reciprocalWageExempt
      ? 0
      : isFull
        ? (base?.absorbedRefundableCreditsCents ?? 0)
        : statutory
          ? (statutory.absorbedRefundableCreditsCents ?? 0)
          : math.applyRationalRate(base?.absorbedRefundableCreditsCents ?? 0, ratio.num, ratio.den);
    drafts.push({
      entry,
      ratio,
      apportionmentRatio: Number(ratio.num) / Number(ratio.den),
      statutory,
      ...(modules[index] ? { stateModule: modules[index] } : {}),
      reciprocity: recip,
      state,
      nc: base?.nc ?? null,
      taxableIncomeCents,
      stateIncomeCents: base?.stateIncomeCents ?? taxableIncomeCents,
      ostcIncomeBaseCents,
      ostcEligibleTaxCents,
      ...(ptetCreditEligibleTaxCents !== undefined ? { ptetCreditEligibleTaxCents } : {}),
      absorbedRefundableCreditsCents,
      apportionedTaxBeforeCreditsCents,
      withholdingCents,
      estimatedPaymentsCents,
      refundableCreditsCents,
      totalPaymentsCents: sumSafeCents([withholdingCents, localWithholdingCents, estimatedPaymentsCents, refundableCreditsCents]),
    });
  }
  const warnings: EngineWarning[] = [...multiStateWarnings];
  const ptetOstcWarnings = new Map<FilingStateCode, EngineWarning[]>();
  const creditsByState = computeOtherStateTaxCredits(ostcDraftRows(drafts, input, math), input, federal, math, ptetOstcWarnings);
  const stateReturns: ApportionedStateReturn[] = [];
  let nc = emptyNcD400();
  for (const row of drafts) {
    const { entry, state, apportionmentRatio, taxableIncomeCents, apportionedTaxBeforeCreditsCents, withholdingCents } = row;
    const otherStateTaxCredits = creditsByState.get(entry.state) ?? [];
    const otherStateTaxCreditCents = sumSafeCents(otherStateTaxCredits.map((item) => item.creditCents));
    const postOstc = runPostOstcAdjustment(row, input, otherStateTaxCreditCents, math);
    const rawTotalTaxCents = sumSafeCents([apportionedTaxBeforeCreditsCents, -otherStateTaxCreditCents, -postOstc.deltaCents]);
    const freedRefundableCents = rawTotalTaxCents < 0 ? -rawTotalTaxCents : 0;
    const totalTaxCents = Math.max(0, rawTotalTaxCents);
    const refundableCreditsCents = sumSafeCents([row.refundableCreditsCents, freedRefundableCents]);
    const totalPaymentsCents = sumSafeCents([row.totalPaymentsCents, freedRefundableCents]);
    const balanceCents = sumSafeCents([
      totalPaymentsCents,
      -totalTaxCents,
      row.statutory?.paymentsAdjustmentCents ?? state.paymentsAdjustmentCents ?? 0,
    ]);
    const stateWarnings = state.warnings.filter(({ code }) => code !== "STATE_W2_STATE_MISMATCH");
    stateWarnings.push(...(row.statutory?.warnings ?? []), ...(ptetOstcWarnings.get(entry.state) ?? []));
    if (state.status === "no_income_tax" && withholdingCents > 0) {
      stateWarnings.push({
        code: "STATE_WITHHOLDING_NO_INCOME_TAX",
        message: `Verify ${entry.state} W-2 Box 17 withholding and confirm how to recover it.`,
      });
    }
    if (otherStateTaxCreditCents > 0) {
      const rev = otherStateTaxCredits.some((item) => item.reverseCredit);
      stateWarnings.push({
        code: "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE",
        message: rev
          ? `Estimated ${entry.state} reverse credit for income tax paid to ${creditStatesLabel(otherStateTaxCredits)}. Verify nonresident reverse-credit forms before filing.`
          : `Estimated ${entry.state} credit for income tax paid to ${creditStatesLabel(otherStateTaxCredits)}. Verify resident-credit forms and state reciprocity rules before filing.`,
      });
    }
    const presentation = buildStatePresentation(
      { ...row, state: postOstc.state, ...(postOstc.statutory ? { statutory: postOstc.statutory } : {}) },
      otherStateTaxCreditCents,
      otherStateTaxCredits,
      totalTaxCents,
      balanceCents,
    );
    const {
      refundableCreditsCents: _r,
      absorbedRefundableCreditsCents: _a,
      localTaxCents: fullLocalTax,
      localWithholdingCents: fullLocalWh,
      ...baseState
    } = postOstc.state;
    const statutoryPaymentsAdjustmentCents = postOstc.statutory?.paymentsAdjustmentCents;
    const isFull = entry.residency === "full_year";
    const resolvedLocalTax =
      postOstc.localTaxCents ??
      presentation.localTaxCents ??
      (isFull ? fullLocalTax : row.reciprocity.exempt ? 0 : (postOstc.statutory?.localTaxCents ?? 0));
    const nrLocalWh =
      !row.reciprocity.exempt && (postOstc.statutory?.localWithholdingCents ?? 0) > 0
        ? postOstc.statutory?.localWithholdingCents
        : undefined;
    const resolvedLocalWh = isFull ? (statutoryPaymentsAdjustmentCents === undefined ? fullLocalWh : undefined) : nrLocalWh;
    const wiredAddback = appliedPtetAddbackFromState(state);
    const wiredExclusion = state.ptetExclusionCents ?? state.lines.find((line) => line.line === "PTET-EXCL")?.amountCents ?? 0;
    const eligibleTaxCents =
      row.ptetCreditEligibleTaxCents !== undefined
        ? Math.max(0, sumSafeCents([row.ptetCreditEligibleTaxCents, -otherStateTaxCreditCents]))
        : undefined;
    const remainingAbsorbedRefundableCents = Math.max(0, sumSafeCents([row.absorbedRefundableCreditsCents, -freedRefundableCents]));
    const adjPayments = statutoryPaymentsAdjustmentCents ?? state.paymentsAdjustmentCents;
    const settledReturn = applyPtetCreditSettlement(
      {
        ...baseState,
        ...(wiredAddback > 0 && { ptetAddbackCents: wiredAddback }),
        ...(wiredExclusion > 0 && { ptetExclusionCents: wiredExclusion }),
        ...(resolvedLocalTax !== undefined && { localTaxCents: resolvedLocalTax }),
        ...(resolvedLocalWh !== undefined && { localWithholdingCents: resolvedLocalWh }),
        ...(postOstc.deltaCents > 0 && { localSurtaxOstcAdjustmentCents: postOstc.deltaCents }),
        ...(postOstc.deltaCents > 0 && entry.state === "NY" && { yonkersOstcAdjustmentCents: postOstc.deltaCents }),
        ...(refundableCreditsCents > 0 && { refundableCreditsCents }),
        ...(remainingAbsorbedRefundableCents > 0 && { absorbedRefundableCreditsCents: remainingAbsorbedRefundableCents }),
        ...(row.absorbedRefundableCreditsCents > 0 && { preCreditAbsorbedRefundableCreditsCents: row.absorbedRefundableCreditsCents }),
        ...(adjPayments && { paymentsAdjustmentCents: adjPayments }),
        code: entry.state,
        residency: entry.residency,
        apportionmentRatio,
        apportionedTaxBeforeCreditsCents,
        ostcEligibleTaxCents: row.ostcEligibleTaxCents,
        otherStateTaxCreditCents,
        otherStateTaxCredits,
        taxableIncomeCents,
        totalTaxCents,
        withholdingCents,
        estimatedPaymentsCents: row.estimatedPaymentsCents,
        refundCents: Math.max(0, balanceCents),
        amountOwedCents: Math.max(0, -balanceCents),
        formName: presentation.formName,
        lines: presentation.lines,
        warnings: stateWarnings,
      },
      input,
      math,
      eligibleTaxCents !== undefined ? { eligibleTaxCents, absorbedRefundableCreditsCents: remainingAbsorbedRefundableCents } : undefined,
    );
    stateReturns.push(settledReturn);
    for (const w of settledReturn.warnings) {
      if (!warnings.some(({ code, message }) => code === w.code && message === w.message)) warnings.push(w);
    }
    if (row.nc) {
      nc = {
        ...row.nc,
        ncTaxableIncomeCents: settledReturn.taxableIncomeCents,
        ncTaxCents: settledReturn.totalTaxCents,
        refundOrOwedCents: sumSafeCents([settledReturn.refundCents, -settledReturn.amountOwedCents]),
      };
    }
  }
  const state =
    stateReturns.find((r) => r.code === input.state) ?? stateReturns[0] ?? uncalculatedStateResult({ ...input, state: "none" }, federal);
  return { state, stateReturns, summary: summarizeMultiStateReturns(stateReturns), nc, warnings, multiStateWarnings };
}
