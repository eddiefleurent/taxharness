import { sumSafeCents } from "../../tax/core/money.js";
import { form1040BalanceLines, scheduleTwoPartTwoTaxCents } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

const FEDERAL_DIFF_FIELDS = [
  "wagesCents",
  "totalIncomeCents",
  "adjustmentsCents",
  "agiCents",
  "deductionCents",
  "qbiDeductionCents",
  "obbbDeductionsCents",
  "taxableIncomeCents",
  "incomeTaxCents",
  "amtCents",
  "seTaxCents",
  "niitCents",
  "additionalMedicareTaxCents",
  "otherTaxesCents",
  "totalTaxCents",
  "totalWithheldCents",
  "estimatedPaymentsCents",
  "totalPaymentsCents",
  "refundOrOwedCents",
] as const;

const STATE_DIFF_FIELDS = [
  "taxableIncomeCents",
  "totalTaxCents",
  "withholdingCents",
  "estimatedPaymentsCents",
  "refundOrOwedCents",
] as const;

type FederalDiffField = (typeof FEDERAL_DIFF_FIELDS)[number];
type StateDiffField = (typeof STATE_DIFF_FIELDS)[number];

export interface ReturnSnapshot {
  taxYear: number;
  filingStatus: string;
  federal: Record<FederalDiffField, number>;
  states: Record<string, Record<StateDiffField, number>>;
  warningCodes: string[];
}

interface CentsChange {
  field: string;
  beforeCents: number;
  afterCents: number;
  deltaCents: number;
}

interface SnapshotDiff {
  federal: CentsChange[];
  states: Array<{ code: string; presence: "both" | "added" | "removed"; changes: CentsChange[] }>;
  refundOrOwedDeltaCents: number;
  warnings: { added: string[]; resolved: string[] };
}

function calculatedStates(result: TaxCalculationResult) {
  const states = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns : [result.state];
  return states.filter(
    (state) =>
      state.status === "calculated" ||
      state.totalTaxCents !== 0 ||
      state.withholdingCents !== 0 ||
      state.refundCents !== 0 ||
      state.amountOwedCents !== 0,
  );
}

export function snapshotReturn(result: TaxCalculationResult): ReturnSnapshot {
  const f = result.federal;
  const balance = form1040BalanceLines(f);
  const federal = {
    wagesCents: f.wagesCents,
    totalIncomeCents: f.totalIncomeCents,
    adjustmentsCents: f.adjustmentsCents,
    agiCents: f.agiCents,
    deductionCents: f.deductionCents,
    qbiDeductionCents: f.qbiDeductionCents,
    obbbDeductionsCents: f.obbbDeductionsCents,
    taxableIncomeCents: f.taxableIncomeCents,
    incomeTaxCents: f.incomeTaxCents,
    amtCents: f.amtCents,
    seTaxCents: f.seTaxCents,
    niitCents: f.niitCents,
    additionalMedicareTaxCents: f.additionalMedicareTaxCents,
    otherTaxesCents: scheduleTwoPartTwoTaxCents(f),
    totalTaxCents: f.totalTaxCents,
    totalWithheldCents: f.totalWithheldCents,
    estimatedPaymentsCents: f.estimatedPaymentsCents,
    totalPaymentsCents: f.totalPaymentsCents,
    refundOrOwedCents: sumSafeCents([balance.refundCents, -balance.owedCents]),
  } satisfies Record<FederalDiffField, number>;
  const states: ReturnSnapshot["states"] = {};
  for (const state of calculatedStates(result)) {
    states[state.code] = {
      taxableIncomeCents: state.taxableIncomeCents,
      totalTaxCents: state.totalTaxCents,
      withholdingCents: state.withholdingCents,
      estimatedPaymentsCents: state.estimatedPaymentsCents,
      refundOrOwedCents: sumSafeCents([state.refundCents, -state.amountOwedCents]),
    };
  }
  const warningCodes = [...new Set(result.warnings.map((warning) => warning.code))].sort();
  return { taxYear: f.taxYear, filingStatus: result.filingStatus, federal, states, warningCodes };
}

function changeOf(field: string, beforeCents: number, afterCents: number): CentsChange {
  return { field, beforeCents, afterCents, deltaCents: sumSafeCents([afterCents, -beforeCents]) };
}

function changedFields<K extends string>(
  fields: readonly K[],
  before: Record<K, number> | undefined,
  after: Record<K, number> | undefined,
) {
  return fields
    .map((field) => changeOf(field, before?.[field] ?? 0, after?.[field] ?? 0))
    .filter((change) => change.deltaCents !== 0 || (before === undefined) !== (after === undefined));
}

export function diffSnapshots(before: ReturnSnapshot, after: ReturnSnapshot): SnapshotDiff {
  const federal = changedFields(FEDERAL_DIFF_FIELDS, before.federal, after.federal).filter((change) => change.deltaCents !== 0);
  const codes = [...new Set([...Object.keys(before.states), ...Object.keys(after.states)])].sort();
  const states = codes
    .map((code) => {
      const a = before.states[code];
      const b = after.states[code];
      const presence: "both" | "added" | "removed" = a && b ? "both" : b ? "added" : "removed";
      return { code, presence, changes: changedFields(STATE_DIFF_FIELDS, a, b) };
    })
    .filter((entry) => entry.presence !== "both" || entry.changes.length > 0);
  const stateRefundDelta = (snapshot: ReturnSnapshot) => sumSafeCents(Object.values(snapshot.states).map((s) => s.refundOrOwedCents));
  const refundOrOwedDeltaCents = sumSafeCents([
    after.federal.refundOrOwedCents,
    stateRefundDelta(after),
    -before.federal.refundOrOwedCents,
    -stateRefundDelta(before),
  ]);
  const beforeCodes = new Set(before.warningCodes);
  const afterCodes = new Set(after.warningCodes);
  return {
    federal,
    states,
    refundOrOwedDeltaCents,
    warnings: {
      added: after.warningCodes.filter((code) => !beforeCodes.has(code)),
      resolved: before.warningCodes.filter((code) => !afterCodes.has(code)),
    },
  };
}

export interface LineAmount {
  scope: string;
  form: string;
  line: string;
  label: string;
  amountCents: number;
  canonicalLine?: string;
}

interface LineChange {
  scope: string;
  form: string;
  line: string;
  beforeLine?: string;
  label: string;
  beforeCents: number;
  afterCents: number;
  deltaCents: number;
}

function lineKey(entry: { scope: string; form: string; line: string; canonicalLine?: string }): string {
  return `${entry.scope}\u0000${entry.form}\u0000${entry.canonicalLine ?? entry.line}`;
}

const formCollator = new Intl.Collator("en-US", { numeric: true });

function compareFormIds(a: string, b: string): number {
  return formCollator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

export function diffLines(before: readonly LineAmount[], after: readonly LineAmount[], includeUnchanged = false): LineChange[] {
  const left = new Map(before.map((entry) => [lineKey(entry), entry]));
  const right = new Map(after.map((entry) => [lineKey(entry), entry]));
  const keys = [...new Set([...left.keys(), ...right.keys()])];
  return keys
    .map((key) => {
      const a = left.get(key);
      const b = right.get(key);
      const base = b ?? a;
      if (base === undefined) throw new Error("diff key has no entry");
      const beforeCents = a?.amountCents ?? 0;
      const afterCents = b?.amountCents ?? 0;
      return {
        scope: base.scope,
        form: base.form,
        line: base.line,
        ...(a !== undefined && b !== undefined && a.line !== b.line ? { beforeLine: a.line } : {}),
        label: base.label,
        beforeCents,
        afterCents,
        deltaCents: sumSafeCents([afterCents, -beforeCents]),
      };
    })
    .filter((change) => includeUnchanged || change.deltaCents !== 0)
    .sort(
      (a, b) =>
        Number(b.scope === "federal") - Number(a.scope === "federal") ||
        compareFormIds(a.scope, b.scope) ||
        compareFormIds(a.form, b.form) ||
        compareFormIds(a.line, b.line) ||
        compareFormIds(a.label, b.label),
    );
}

export function effectiveRateBasisPoints(totalTaxCents: number, agiCents: number): number | null {
  if (agiCents <= 0) return null;
  const scaled = BigInt(totalTaxCents) * 10_000n * 2n + BigInt(agiCents);
  const denominator = BigInt(agiCents) * 2n;
  const quotient = scaled / denominator;
  return Number(scaled < 0n && scaled % denominator !== 0n ? quotient - 1n : quotient);
}
