import type { EngineWarning } from "../core/engine-warning.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { apportionmentInputConflict } from "./apportionment-input-conflict.js";
import { resolveRatio } from "./apportionment-ratio.js";
import {
  type ApportionmentDraftRow,
  buildApportionmentDraftRow,
  buildNcLines,
  collectConfirmedOstcPtetStates,
  customOstcPresentation,
  mergeApportionedStateWarnings,
  runPostOstcAdjustment,
  summarizeMultiStateReturns,
} from "./apportionment-summary.js";
import { stateLines } from "./brackets.js";
import { stateApportionedEstimatedLabel } from "./estimated-payments.js";
import { stateFilingInput } from "./filing-input.js";
import { validatePartYearMoveDates } from "./move-dates.js";
import { ostcDraftRows } from "./ostc-drafts.js";
import { allocationWarnings, otherStateCreditWarnings } from "./other-state-credit-warnings.js";
import { computeOtherStateTaxCredits, isWageOnlyIncome } from "./other-state-tax-credit.js";
import { appliedPtetAddbackFromState, withConfirmedOstcStates } from "./ptet-out-of-state.js";
import { adjustEntryForStatePtet, applyPtetCreditSettlement } from "./ptet-settlement.js";
import { partYearWageShares, reciprocalExemptLines, resolveWageReciprocity, wageReciprocityLines } from "./reciprocity.js";
import { emptyNcD400, uncalculatedStateResult } from "./tier-zero.js";
import type {
  ApportionedStateReturn,
  FilingStateCode,
  OtherStateTaxCreditItem,
  StateFederalContext,
  StateModuleResolver,
  StateReturnLine,
} from "./types.js";

export { roundRatioToFourDecimals } from "./apportionment-ratio.js";
export { summarizeMultiStateReturns };

const creditStatesLabel = (credits: readonly OtherStateTaxCreditItem[]): string => credits.map((item) => item.otherState).join(", ");
function buildStatePresentation(
  row: ApportionmentDraftRow,
  creditCents: number,
  credits: readonly OtherStateTaxCreditItem[],
  totalTaxCents: number,
  balanceCents: number,
): { formName: string | null; lines: StateReturnLine[]; localTaxCents?: number } {
  const { entry, state, nc, apportionmentRatio, taxableIncomeCents, apportionedTaxBeforeCreditsCents, totalPaymentsCents } = row;
  if (
    state.formName === null ||
    (state.status !== "calculated" &&
      !(row.statutory !== undefined && (apportionedTaxBeforeCreditsCents > 0 || totalPaymentsCents > 0 || balanceCents > 0)))
  ) {
    return { formName: null, lines: [] };
  }
  if (entry.residency === "full_year" && creditCents === 0) return { formName: state.formName, lines: state.lines };
  const refund = balanceCents >= 0;
  const residencyLabel = entry.residency === "part_year" ? "Part-Year" : "Nonresident";
  if (nc) {
    return {
      formName: row.statutory?.formName ?? state.formName,
      lines: buildNcLines(row, creditCents, credits, totalTaxCents, balanceCents),
    };
  }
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
    const useExemptLines = row.reciprocity.exempt && (row.reciprocity.localExempt || !row.statutory.preservesReciprocityLines);
    const bodyLines = useExemptLines ? reciprocalExemptLines(entry.state) : lines;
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
  const wageShares = wageOnly ? partYearWageShares(entries, input, federal, math) : undefined;
  const ptetEntries = entries.map((entry) => adjustEntryForStatePtet(entry, input, math));
  const reciprocity = ptetEntries.map((entry, index) =>
    resolveWageReciprocity(entry, ptetEntries, input, federal, wageOnly, math, bases[index]),
  );
  const ratios = reciprocity.map((recip, index) => resolveRatio(recip.entry, federal, bases[index]));
  const draftWarnings: EngineWarning[] = [];
  const invalidDateStates = new Set(Object.keys(validatePartYearMoveDates(entries, input.taxYear).byState));
  if (invalidDateStates.size > 0) {
    draftWarnings.push({
      code: "STATE_APPORTIONMENT_INCOMPLETE",
      message: `Part-year move dates are invalid for ${[...invalidDateStates].sort((a, b) => a.localeCompare(b)).join(", ")}. Fix overlapping, out-of-year, or inverted date ranges before filing.`,
    });
  }
  const drafts: ApportionmentDraftRow[] = [];
  const draftEntryIndices: number[] = [];
  for (const [index, recip] of reciprocity.entries()) {
    const { entry } = recip;
    if (invalidDateStates.has(entry.state)) continue;
    const ratio = ratios[index];
    if (!ratio) {
      draftWarnings.push({
        code: "STATE_APPORTIONMENT_INCOMPLETE",
        message: `Enter an explicit apportionment ratio for ${entry.state} or provide state-source income with usable worldwide income.`,
      });
      continue;
    }
    const scoped = { ...input, state: entry.state };
    const base = bases[index];
    const state = base?.state ?? uncalculatedStateResult(scoped, federal, math);
    if (state.status !== "calculated" && state.status !== "no_income_tax") {
      draftWarnings.push({ code: "STATE_APPORTIONMENT_INCOMPLETE", message: `A state tax calculation is unavailable for ${entry.state}.` });
      continue;
    }
    if (state.status === "no_income_tax" && state.formName === null && (input.stateEstimatedPaymentsCents?.[entry.state] ?? 0) > 0) {
      draftWarnings.push({
        code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
        message: `No ${entry.state} income tax return is calculated, so state estimated payments were not applied to a refund or balance due.`,
      });
    }
    draftWarnings.push(...apportionmentInputConflict(entry, ratio, federal, base));
    drafts.push(buildApportionmentDraftRow(recip, ratio, scoped, base, state, modules[index], federal, math));
    draftEntryIndices.push(index);
  }
  const recalculateDraftWithOstc = (draftIdx: number, confirmedSources: ReadonlySet<FilingStateCode>) => {
    const existingRow = drafts[draftIdx];
    const entryIndex = draftEntryIndices[draftIdx];
    if (!existingRow || entryIndex === undefined) return;
    const recip = reciprocity[entryIndex];
    const mod = modules[entryIndex];
    if (!recip || !mod) return;
    const calcInput = withConfirmedOstcStates(
      input.state === "none" ? { ...input, state: existingRow.entry.state } : input,
      confirmedSources,
    );
    const nextBase = mod.calculate(calcInput, federal, math);
    const nextRatio = resolveRatio(recip.entry, federal, nextBase) ?? existingRow.ratio;
    ratios[entryIndex] = nextRatio;
    const scoped = { ...input, state: existingRow.entry.state };
    drafts[draftIdx] = buildApportionmentDraftRow(recip, nextRatio, scoped, nextBase, nextBase.state, mod, federal, math);
  };
  let ptetOstcWarnings = new Map<FilingStateCode, EngineWarning[]>();
  const computeCredits = () => {
    const credits = computeOtherStateTaxCredits(
      ostcDraftRows(drafts, input, math, federal),
      input,
      federal,
      math,
      ptetOstcWarnings,
      wageShares,
    );
    for (const row of drafts) if (row.barsOtherStateCredit) credits.delete(row.entry.state);
    return credits;
  };
  let creditsByState = computeCredits();
  const confirmedOstcByState = collectConfirmedOstcPtetStates(drafts, creditsByState, input, math);
  if (confirmedOstcByState.size > 0) {
    const pass1Drafts = [...drafts];
    const pass1Ratios = [...ratios];
    for (let draftIdx = 0; draftIdx < drafts.length; draftIdx++) {
      const stateCode = drafts[draftIdx]?.entry.state;
      const confirmedSources = stateCode ? confirmedOstcByState.get(stateCode) : undefined;
      if (confirmedSources) recalculateDraftWithOstc(draftIdx, confirmedSources);
    }
    ptetOstcWarnings = new Map<FilingStateCode, EngineWarning[]>();
    creditsByState = computeCredits();
    const postPass2Confirmed = collectConfirmedOstcPtetStates(drafts, creditsByState, input, math);
    for (let draftIdx = 0; draftIdx < drafts.length; draftIdx++) {
      const stateCode = drafts[draftIdx]?.entry.state;
      const entryIndex = draftEntryIndices[draftIdx];
      const priorSources = stateCode ? confirmedOstcByState.get(stateCode) : undefined;
      if (!stateCode || entryIndex === undefined || !priorSources) continue;
      const remaining = postPass2Confirmed.get(stateCode);
      if (!remaining) {
        const priorDraft = pass1Drafts[draftIdx];
        if (priorDraft) drafts[draftIdx] = priorDraft;
        ratios[entryIndex] = pass1Ratios[entryIndex];
        confirmedOstcByState.delete(stateCode);
      } else if (remaining.size < priorSources.size || [...priorSources].some((s) => !remaining.has(s))) {
        confirmedOstcByState.set(stateCode, remaining);
        recalculateDraftWithOstc(draftIdx, remaining);
      }
    }
  }
  const allocationRatios = entries.map((entry, index) => wageShares?.get(entry.state) ?? ratios[index]);
  const multiStateWarnings = [
    ...allocationWarnings(entries, allocationRatios),
    ...otherStateCreditWarnings(entries, { wageOnly }),
    ...draftWarnings,
  ];
  const warnings: EngineWarning[] = [...multiStateWarnings];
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
    const stateWarnings = mergeApportionedStateWarnings(
      entry,
      state,
      row.statutory?.warnings,
      ptetOstcWarnings.get(entry.state),
      otherStateTaxCreditCents,
      otherStateTaxCredits,
      sumSafeCents([row.ostcEligibleTaxCents, -otherStateTaxCreditCents]),
      withholdingCents,
      row.statutory?.excludeResidentWarningCodes,
    );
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
    const reciprocalFullExempt = row.reciprocity.exempt && row.reciprocity.localExempt;
    const resolvedLocalTax =
      postOstc.localTaxCents ??
      presentation.localTaxCents ??
      (isFull ? fullLocalTax : reciprocalFullExempt ? 0 : postOstc.statutory?.localTaxCents);
    const nrLocalWh =
      !reciprocalFullExempt && (postOstc.statutory?.localWithholdingCents ?? 0) > 0 ? postOstc.statutory?.localWithholdingCents : undefined;
    const resolvedLocalWh = isFull ? (statutoryPaymentsAdjustmentCents === undefined ? fullLocalWh : undefined) : nrLocalWh;
    const wiredAddback = postOstc.statutory?.ptetAddbackCents ?? appliedPtetAddbackFromState(state);
    const wiredExclusion = state.ptetExclusionCents ?? state.lines.find((line) => line.line === "PTET-EXCL")?.amountCents ?? 0;
    const eligibleTaxCents =
      row.ptetCreditEligibleTaxCents !== undefined
        ? Math.max(0, sumSafeCents([row.ptetCreditEligibleTaxCents, -otherStateTaxCreditCents]))
        : undefined;
    const remainingAbsorbedRefundableCents = Math.max(0, sumSafeCents([row.absorbedRefundableCreditsCents, -freedRefundableCents]));
    const adjPayments = statutoryPaymentsAdjustmentCents ?? state.paymentsAdjustmentCents;
    const confirmedOstcStates = confirmedOstcByState.get(entry.state);
    const settlementOptions =
      eligibleTaxCents !== undefined || confirmedOstcStates !== undefined
        ? {
            ...(eligibleTaxCents !== undefined
              ? { eligibleTaxCents, absorbedRefundableCreditsCents: remainingAbsorbedRefundableCents }
              : {}),
            ...(confirmedOstcStates !== undefined ? { confirmedOstcStates } : {}),
          }
        : undefined;
    const settledReturn = applyPtetCreditSettlement(
      {
        ...baseState,
        status:
          postOstc.state.status === "no_income_tax" &&
          (totalTaxCents > 0 || otherStateTaxCreditCents > 0 || (presentation.formName !== null && totalPaymentsCents > 0))
            ? "calculated"
            : postOstc.state.status,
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
        ...(postOstc.statutory?.deductionUsed !== undefined && { deductionUsed: postOstc.statutory.deductionUsed }),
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
      settlementOptions,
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
