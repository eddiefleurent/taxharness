import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  buildApportionmentDraftRow,
  buildNcLines,
  collectConfirmedOstcPtetStates,
  customOstcPresentation,
  mergeApportionedStateWarnings,
  runPostOstcAdjustment,
  summarizeMultiStateReturns,
} from "../../src/tax/states/apportionment-summary.ts";

function evaluateDraft(v, math) {
  const { entry, state, base: baseline, statutory, worldwide, module } = v;
  const [num, den] = v.ratio.map(BigInt);
  const ratio = { num, den };
  const recip = { entry, exempt: v.exempt ?? false, localExempt: v.localExempt ?? false };
  const scoped = {
    taxYear: 2025,
    w2s: [{ state: entry.state, box17StateWithheldCents: v.reportedWithholding ?? 0 }],
    form1099Rs: [], form1099Necs: [], form1099Miscs: [], form1099Ints: [], form1099Divs: [], form1099Gs: [],
    form1099Ks: [], formW2Gs: [], capitalLots: [],
  };
  const base = baseline || statutory || worldwide !== undefined
    ? {
        ...baseline,
        nc: baseline?.nc === undefined ? undefined : { ncTaxCents: baseline.nc },
        barsOtherStateCredit: baseline?.bars,
        ostcBaseOmitsBusinessIncome: baseline?.omits,
        otherStateIncomeTaxCents: baseline?.otherTax ? () => 101 : undefined,
        otherStatesIncomeTaxCents: baseline?.otherTaxes ? () => 202 : undefined,
        apportionment: statutory || worldwide !== undefined
          ? {
              worldwideIncomeCents: () => worldwide,
              calculate: () => statutory && { ...statutory, barsOtherStateCredit: statutory.bars },
            }
          : undefined,
      }
    : undefined;
  const {
    entry: _entry, ratio: _ratio, state: _state, reciprocity: _reciprocity,
    otherStateIncomeTaxCents, otherStatesIncomeTaxCents, stateModule, statutory: applied, ...amounts
  } = buildApportionmentDraftRow(recip, ratio, scoped, base, state, module ? {} : undefined, { agiCents: v.agi }, math);
  return {
    ...amounts,
    hasOtherTax: otherStateIncomeTaxCents !== undefined,
    hasOtherTaxes: otherStatesIncomeTaxCents !== undefined,
    hasModule: stateModule !== undefined,
    hasStatutory: applied !== undefined,
  };
}

function confirmedPtet(v, math) {
  const entry = { state: v.state, residency: v.residency };
  const input = {
    taxYear: v.taxYear ?? 2025,
    state: v.inputResident ? v.state : "UT",
    k1s: [{ ptetElections: Object.entries(v.elections).map(([state, entityPtetPaidCents]) => ({ state, entityPtetPaidCents })) }],
  };
  const credits = new Map(v.credits ? [[v.state, v.credits]] : []);
  return [...collectConfirmedOstcPtetStates([{ entry }], credits, input, math)].map(([state, sources]) => [state, [...sources]]);
}

function postAdjustment(v, math) {
  const calls = [];
  const stateModule = v.adjusted && {
    adjustAfterOtherStateCredit(args) {
      const { input, residency, state, statutory, otherStateTaxCreditCents, ostcEligibleTaxCents, math } = args;
      calls.push({
        year: input.taxYear, residency, state, statutory: Object.hasOwn(args, "statutory"),
        statutoryInput: statutory, otherStateTaxCreditCents, ostcEligibleTaxCents, wholeDollar: math.wholeDollar,
      });
      return v.adjusted;
    },
  };
  const row = {
    entry: { state: "IA", residency: v.residency }, state: v.state, statutory: v.statutory,
    stateModule, ostcEligibleTaxCents: v.eligible,
  };
  const result = runPostOstcAdjustment(row, { taxYear: 2025 }, v.credit, math);
  return { result, calls };
}

function customPresentation(v) {
  const calls = [];
  const stateModule = v.formatter && {
    formatOtherStateCreditPresentation(args) {
      calls.push({ ...args, hasLocalTax: Object.hasOwn(args, "localTaxCents") });
      return v.result;
    },
  };
  const presentation = customOstcPresentation(
    { entry: { state: "IA", residency: v.residency }, stateModule }, v.formName, v.lines, v.credit, v.credits, v.localTax,
  );
  return { presentation, calls };
}

export function evalStateApportionmentSummaryRow(v) {
  const math = makeLineMath(v.mode);
  switch (v.kind) {
    case "draft": return evaluateDraft(v, math);
    case "summary": return summarizeMultiStateReturns(v.returns);
    case "ptet": return confirmedPtet(v, math);
    case "post": return postAdjustment(v, math);
    case "custom": return customPresentation(v);
    case "warnings": return mergeApportionedStateWarnings(
      v.entry, v.state, v.statutory, v.ptet, v.credit, v.credits, v.eligible, v.withholding, v.excluded,
    );
    case "nc": return buildNcLines(v.row, v.credit, v.credits, v.tax, v.balance);
  }
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateApportionmentSummaryRow(vector))));
}
