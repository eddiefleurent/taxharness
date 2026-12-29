import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { StateCode, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form1040Line38PenaltyCents, form1040NetBalanceCents } from "../../tax/index.js";
import { evaluateExportReadiness } from "../export-readiness.js";

interface ExternalFederalTotals {
  wagesCents?: number;
  totalIncomeCents?: number;
  agiCents?: number;
  deductionCents?: number;
  taxableIncomeCents?: number;
  totalTaxCents?: number;
  totalWithheldCents?: number;
  totalPaymentsCents?: number;
  refundOrOwedCents?: number;
}

interface ExternalStateTotals {
  code: StateCode;
  taxableIncomeCents?: number;
  totalTaxCents?: number;
  withholdingCents?: number;
  refundOrOwedCents?: number;
}

interface ExternalReturnTotals {
  federal?: ExternalFederalTotals;
  states?: ExternalStateTotals[];
}

interface ExternalReconcileDiff {
  scope: "federal" | StateCode;
  field: string;
  taxHarnessCents: number;
  externalCents: number;
  diffCents: number;
  taxHarnessUsd: string;
  externalUsd: string;
  diffUsd: string;
  exactMatch: boolean;
  withinTolerance: boolean;
}

interface ExternalReconcileResult {
  matched: boolean;
  exactMatched: boolean;
  readyToSubmit: boolean;
  toleranceCents: number;
  federalDiffs: ExternalReconcileDiff[];
  stateDiffs: ExternalReconcileDiff[];
  likelyCauses: string[];
}

const REQUIRED_FEDERAL_FIELDS: ReadonlyArray<keyof ExternalFederalTotals> = [
  "agiCents",
  "taxableIncomeCents",
  "totalTaxCents",
  "refundOrOwedCents",
];

const FEDERAL_FIELDS: ReadonlyArray<readonly [keyof ExternalFederalTotals, string]> = [
  ["wagesCents", "wagesCents"],
  ["totalIncomeCents", "totalIncomeCents"],
  ["agiCents", "agiCents"],
  ["deductionCents", "deductionCents"],
  ["taxableIncomeCents", "taxableIncomeCents"],
  ["totalTaxCents", "totalTaxCents"],
  ["totalWithheldCents", "totalWithheldCents"],
  ["totalPaymentsCents", "totalPaymentsCents"],
  ["refundOrOwedCents", "refundOrOwedCents"],
];

const STATE_FIELDS: ReadonlyArray<readonly [Exclude<keyof ExternalStateTotals, "code">, string]> = [
  ["taxableIncomeCents", "taxableIncomeCents"],
  ["totalTaxCents", "totalTaxCents"],
  ["withholdingCents", "withholdingCents"],
  ["refundOrOwedCents", "refundOrOwedCents"],
];

export const EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS = 0;
export const DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS = 100;
export const MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS = 100;
const REQUIRED_STATE_FIELDS = ["totalTaxCents", "refundOrOwedCents"] as const;

interface ExternalAmountComparison {
  diffCents: number;
  exactMatch: boolean;
  withinTolerance: boolean;
  signReversed: boolean;
}

export function compareExternalAmount(
  taxHarnessCents: number,
  externalCents: number,
  toleranceCents: number,
  isBalance: boolean,
): ExternalAmountComparison {
  const diffCents = sumSafeCents([externalCents, -taxHarnessCents]);
  const signReversed = isBalance && ((taxHarnessCents > 0 && externalCents < 0) || (taxHarnessCents < 0 && externalCents > 0));
  const exactMatch = !signReversed && diffCents === 0;
  const withinTolerance = !signReversed && Math.abs(diffCents) <= toleranceCents;
  return { diffCents, exactMatch, withinTolerance, signReversed };
}

interface MissingExternalCheckpoints {
  federal: string[];
  states: Array<{ code: StateCode; missing: string[] }>;
  missingStates: StateCode[];
}

function expectedStateCodes(input: TaxReturnInputDraft, result: TaxCalculationResult): StateCode[] {
  if (result.stateReturns && result.stateReturns.length > 0) {
    return result.stateReturns.filter((s) => s.status !== "no_income_tax").map((s) => s.code);
  }
  return input.state && input.state !== "none" && result.state.status !== "no_income_tax" ? [input.state] : [];
}

export function findMissingExternalCheckpoints(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  external: ExternalReturnTotals,
): MissingExternalCheckpoints | null {
  const federal = REQUIRED_FEDERAL_FIELDS.filter((field) => external.federal?.[field] === undefined);
  const provided = new Map((external.states ?? []).map((state) => [state.code, state]));
  const expected = expectedStateCodes(input, result);
  const states = expected.flatMap((code) => {
    const entry = provided.get(code);
    const missing = entry ? REQUIRED_STATE_FIELDS.filter((field) => entry[field] === undefined) : [];
    return missing.length > 0 ? [{ code, missing }] : [];
  });
  const missingStates = expected.filter((code) => !provided.has(code));
  return federal.length + states.length + missingStates.length === 0 ? null : { federal, states, missingStates };
}

function makeDiff(
  scope: "federal" | StateCode,
  field: string,
  taxHarnessCents: number,
  externalCents: number,
  toleranceCents: number,
): ExternalReconcileDiff {
  const { diffCents, exactMatch, withinTolerance } = compareExternalAmount(
    taxHarnessCents,
    externalCents,
    toleranceCents,
    field === "refundOrOwedCents",
  );
  return {
    scope,
    field,
    taxHarnessCents,
    externalCents,
    diffCents,
    taxHarnessUsd: formatUsd(taxHarnessCents),
    externalUsd: formatUsd(externalCents),
    diffUsd: formatUsd(diffCents),
    exactMatch,
    withinTolerance,
  };
}

function impliedDeductionCause(
  federal: TaxCalculationResult["federal"],
  agiDiff: ExternalReconcileDiff,
  taxableDiff: ExternalReconcileDiff,
  toleranceCents: number,
): string | null {
  if (taxableDiff.taxHarnessCents <= 0 || taxableDiff.externalCents <= 0) return null;
  const thImplied = sumSafeCents([agiDiff.taxHarnessCents, -taxableDiff.taxHarnessCents]);
  const extImplied = sumSafeCents([agiDiff.externalCents, -taxableDiff.externalCents]);
  const gapCents = sumSafeCents([extImplied, -thImplied]);
  if (Math.abs(gapCents) <= toleranceCents) return null;
  const active = [`${federal.deductionUsed} deductionCents (${formatUsd(federal.deductionCents)})`];
  if (federal.obbbDeductionsCents > 0) {
    const obbb = federal.obbbDeductions;
    const parts = [
      ...(obbb && obbb.seniorDeductionCents > 0 ? [`Senior 65+ deduction ${formatUsd(obbb.seniorDeductionCents)}`] : []),
      ...(obbb && obbb.tipsDeductionCents > 0 ? [`tips ${formatUsd(obbb.tipsDeductionCents)}`] : []),
      ...(obbb && obbb.overtimeDeductionCents > 0 ? [`overtime ${formatUsd(obbb.overtimeDeductionCents)}`] : []),
      ...(obbb && obbb.autoLoanInterestDeductionCents > 0 ? [`auto loan interest ${formatUsd(obbb.autoLoanInterestDeductionCents)}`] : []),
      ...(obbb && obbb.nonItemizerCharitableDeductionCents > 0
        ? [`non-itemizer charitable ${formatUsd(obbb.nonItemizerCharitableDeductionCents)}`]
        : []),
    ];
    active.push(
      `obbbDeductionsCents / Schedule 1-A (${formatUsd(federal.obbbDeductionsCents)}${parts.length ? `: ${parts.join(", ")}` : ""})`,
    );
  }
  if (federal.qbiDeductionCents > 0) active.push(`qbiDeductionCents / Form 8995 (${formatUsd(federal.qbiDeductionCents)})`);
  return `Implied total deductions (agiCents - taxableIncomeCents) differ by ${formatUsd(gapCents)} (TaxHarness ${formatUsd(thImplied)} vs external ${formatUsd(extImplied)}). Check active TaxHarness deductions: ${active.join("; ")}.`;
}

export function reconcileExternalTotals(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  external: ExternalReturnTotals,
  toleranceCents = DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
): ExternalReconcileResult {
  const invalidFields: string[] = [];
  if (!Number.isSafeInteger(toleranceCents) || toleranceCents < 0 || toleranceCents > MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS) {
    invalidFields.push("toleranceCents");
  }
  const tol =
    Number.isSafeInteger(toleranceCents) && toleranceCents >= 0 && toleranceCents <= MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS
      ? toleranceCents
      : 0;
  const federalDiffs: ExternalReconcileDiff[] = [];
  const stateDiffs: ExternalReconcileDiff[] = [];
  const missingFederalFields: string[] = [];

  for (const reqField of REQUIRED_FEDERAL_FIELDS) {
    const val = external.federal?.[reqField];
    if (val === undefined) {
      missingFederalFields.push(reqField);
    }
  }

  if (external.federal) {
    for (const [key, field] of FEDERAL_FIELDS) {
      const extVal = external.federal[key];
      if (extVal === undefined) continue;
      if (typeof extVal !== "number" || !Number.isSafeInteger(extVal)) {
        invalidFields.push(`federal.${field}`);
        continue;
      }
      const formVal = key === "refundOrOwedCents" ? form1040NetBalanceCents(result.federal) : result.federal[key];
      federalDiffs.push(makeDiff("federal", field, formVal, extVal, tol));
    }
  }

  const expectedStates = new Map<
    StateCode,
    { taxableIncomeCents: number; totalTaxCents: number; withholdingCents: number; refundCents: number; amountOwedCents: number }
  >();
  if (result.stateReturns && result.stateReturns.length > 0) {
    for (const s of result.stateReturns) {
      if (s.status !== "no_income_tax") expectedStates.set(s.code, s);
    }
  } else if (input.state && input.state !== "none" && result.state.status !== "no_income_tax") {
    expectedStates.set(input.state, result.state);
  }

  const seenStates = new Set<StateCode>();
  const duplicateStates: StateCode[] = [];
  const unexpectedStates: StateCode[] = [];
  const emptyStates: StateCode[] = [];

  for (const extState of external.states ?? []) {
    if (seenStates.has(extState.code)) {
      duplicateStates.push(extState.code);
      continue;
    }
    seenStates.add(extState.code);
    const matchedState = expectedStates.get(extState.code);
    if (!matchedState) {
      unexpectedStates.push(extState.code);
      continue;
    }
    let stateFieldCount = 0;
    for (const reqField of REQUIRED_STATE_FIELDS) {
      if (extState[reqField] === undefined) {
        invalidFields.push(`${extState.code}.${reqField}`);
      }
    }
    for (const [key, field] of STATE_FIELDS) {
      const extVal = extState[key];
      if (extVal === undefined) continue;
      if (typeof extVal !== "number" || !Number.isSafeInteger(extVal)) {
        invalidFields.push(`${extState.code}.${field}`);
        continue;
      }
      stateFieldCount += 1;
      const formVal =
        key === "refundOrOwedCents" ? sumSafeCents([matchedState.refundCents, -matchedState.amountOwedCents]) : matchedState[key];
      stateDiffs.push(makeDiff(extState.code, field, formVal, extVal, tol));
    }
    if (stateFieldCount === 0) emptyStates.push(extState.code);
  }

  const missingStates = [...expectedStates.keys()].filter((code) => !seenStates.has(code));
  const hasCoverageErrors =
    missingFederalFields.length > 0 ||
    missingStates.length > 0 ||
    unexpectedStates.length > 0 ||
    duplicateStates.length > 0 ||
    emptyStates.length > 0 ||
    invalidFields.length > 0;
  const hasAnyChecked = federalDiffs.length > 0 || stateDiffs.length > 0;
  const allMatched = !hasCoverageErrors && hasAnyChecked && [...federalDiffs, ...stateDiffs].every((d) => d.withinTolerance);
  const exactMatched = allMatched && [...federalDiffs, ...stateDiffs].every((d) => d.exactMatch);
  const gate = evaluateExportReadiness(input, result);
  const readyToSubmit = allMatched && result.invariants.length === 0 && gate.ok;

  const likelyCauses: string[] = [];
  if (missingFederalFields.length > 0) {
    likelyCauses.push(`Missing required federal checkpoints: ${missingFederalFields.join(", ")}.`);
  }
  if (missingStates.length > 0) {
    likelyCauses.push(`Missing expected state totals for: ${missingStates.join(", ")}.`);
  }
  if (unexpectedStates.length > 0) {
    likelyCauses.push(`Unexpected state code(s) not in calculated return: ${unexpectedStates.join(", ")}.`);
  }
  if (duplicateStates.length > 0) {
    likelyCauses.push(`Duplicate state code(s) provided: ${duplicateStates.join(", ")}.`);
  }
  if (emptyStates.length > 0) {
    likelyCauses.push(`No numeric checkpoints provided for state(s): ${emptyStates.join(", ")}.`);
  }
  if (invalidFields.length > 0) {
    likelyCauses.push(`Invalid non-integer or unsafe cents value(s): ${invalidFields.join(", ")}.`);
  }
  if (!hasAnyChecked && !hasCoverageErrors) {
    likelyCauses.push("No external summary totals were provided to reconcile.");
  }
  if (hasAnyChecked) {
    const badFed = new Set(federalDiffs.filter((d) => !d.withinTolerance).map((d) => d.field));
    const agiDiff = federalDiffs.find((d) => d.field === "agiCents");
    if (badFed.has("wagesCents")) {
      likelyCauses.push("Wages differ: check W-2 Box 1 vs. Box 12/14 pre-tax items or missing W-2 entries.");
    }
    if (badFed.has("agiCents") || badFed.has("totalIncomeCents")) {
      likelyCauses.push(
        "AGI/total income differs: check U.S. Treasury interest (1099-INT Box 3), wash-sale disallowed losses (1099-B), taxable Social Security, or Schedule 1 adjustments.",
      );
    }
    if (badFed.has("deductionCents")) {
      likelyCauses.push(
        "Deduction differs: check standard vs. itemized deduction selection, age 65+/blind additional standard deduction, or SALT cap.",
      );
    }
    const taxableDiff = federalDiffs.find((d) => d.field === "taxableIncomeCents");
    if (agiDiff && taxableDiff) {
      const cause = impliedDeductionCause(result.federal, agiDiff, taxableDiff, tol);
      if (cause) likelyCauses.push(cause);
    }
    const penaltyCents = form1040Line38PenaltyCents(result.federal);
    const balanceDiffCents = federalDiffs.find((d) => d.field === "refundOrOwedCents")?.diffCents ?? 0;
    const omitsPenalty =
      penaltyCents > 0 && badFed.has("refundOrOwedCents") && Math.abs(sumSafeCents([balanceDiffCents, -penaltyCents])) <= tol;
    if (omitsPenalty) {
      likelyCauses.push(
        `Refund/owed differs by the ${formatUsd(penaltyCents)} estimated tax penalty (Form 1040 line 38, Form 2210): check whether the provider calculated it or left it for the IRS to bill.`,
      );
    }
    if ((!agiDiff || agiDiff.withinTolerance) && (badFed.has("totalTaxCents") || (badFed.has("refundOrOwedCents") && !omitsPenalty))) {
      likelyCauses.push(
        "AGI matches (or was not flagged) while total tax/refund differs: check QDCG worksheet, AMT (Form 6251), NIIT (Form 8960), Additional Medicare Tax (Form 8959), QBI (Form 8995), or credits.",
      );
    }
    if (badFed.has("totalWithheldCents")) {
      likelyCauses.push("Withholding differs: check W-2 Box 2, 1099-INT/DIV/R/NEC/B/DA Box 4 federal withholding, or estimated payments.");
    }
    if (stateDiffs.some((d) => !d.withinTolerance)) {
      likelyCauses.push(
        "State totals differ: check state residency status (full-year vs. part-year/nonresident), U.S. Treasury interest exemption, state-specific credits, or other-state tax credit (OSTC).",
      );
      const treasuryDividendCents = (input.form1099Divs ?? []).reduce(
        (total, form) => sumSafeCents([total, form.usTreasuryDividendCents ?? 0]),
        0,
      );
      const treasuryInterestCents = (input.form1099Ints ?? []).reduce(
        (total, form) => sumSafeCents([total, form.box3UsTreasuryInterestCents ?? 0]),
        0,
      );
      const treasuryTotalCents = sumSafeCents([treasuryDividendCents, treasuryInterestCents]);
      if (treasuryTotalCents > 0) {
        const sources = [
          ...(treasuryDividendCents > 0 ? [`1099-DIV U.S. Treasury dividends (${formatUsd(treasuryDividendCents)})`] : []),
          ...(treasuryInterestCents > 0 ? [`1099-INT Box 3 U.S. Treasury interest (${formatUsd(treasuryInterestCents)})`] : []),
        ].join(" and ");
        for (const diff of stateDiffs) {
          if (diff.field !== "totalTaxCents" || diff.withinTolerance || diff.scope === "federal") continue;
          const matched = expectedStates.get(diff.scope);
          if (!matched || matched.taxableIncomeCents <= 0 || matched.totalTaxCents <= 0) continue;
          const stateRate = matched.totalTaxCents / matched.taxableIncomeCents;
          const expectedDeltaCents = stateRate * treasuryTotalCents;
          if (Math.abs(Math.abs(diff.diffCents) - Math.abs(expectedDeltaCents)) > Math.max(tol, 100)) continue;
          likelyCauses.push(
            `${diff.scope} total tax differs by ${diff.diffUsd} — close to ${(stateRate * 100).toFixed(2)}% × U.S. Treasury amount ${formatUsd(treasuryTotalCents)}. Check whether the external provider omitted the state subtraction for ${sources}.`,
          );
        }
      }
    }
    if (allMatched && !readyToSubmit) {
      likelyCauses.push("Totals matched within tolerance, but TaxHarness readiness is still draft or has unresolved invariants.");
    }
  }

  return { matched: allMatched, exactMatched, readyToSubmit, toleranceCents: tol, federalDiffs, stateDiffs, likelyCauses };
}
