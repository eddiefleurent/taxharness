import type { z } from "zod";
import { type Form982Input, Form982InputSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../tax/core/schemas.js";
import { type AcceleratedDeathBenefitsInput, AcceleratedDeathBenefitsInputSchema } from "../tax/core/schemas-individual-breaks.js";
import { demotePriorCorrectedLifecycles, type LifecycleDemotionEntry } from "./corrected-supersession.js";
import type { MergeWarningEntry } from "./iso-merge.js";
import {
  assemble1099Cs,
  assemble1099Ltcs,
  dedupe1099CKey,
  dedupe1099LtcKey,
  form1099CKey,
  form1099LtcKey,
  type Native1099C,
  type Native1099Ltc,
  unionRecords,
} from "./special-forms-assembly.js";
import { type RecordLifecycles, reconcileStatementLifecycle } from "./statement-lifecycle.js";
import { normalizeLifecycleParty } from "./statement-scope.js";

type AcceleratedDeathBenefitsDraft = z.input<typeof AcceleratedDeathBenefitsInputSchema>;
type Form982Draft = z.input<typeof Form982InputSchema>;
type Draft1099Ltcs = TaxReturnInputDraft["form1099Ltcs"];
type Draft1099Cs = TaxReturnInputDraft["form1099Cs"];

interface AggregateMergeOptions {
  distinctFile?: boolean;
}

interface SpecialFormMergeOutcome<TValue, TRecord> {
  value: TValue | undefined;
  records: TRecord[] | undefined;
  applied: boolean;
  conflict: boolean;
  added: number;
  skipped: number;
  warnings: MergeWarningEntry[];
}

interface DraftSpecialFormMergeArgs<TDraft, TRecords> {
  existing: TDraft | undefined;
  existingRecords: TRecords;
  incoming: TDraft | undefined;
  incomingRecords: TRecords;
  distinctFile?: boolean;
  onConflict?: (message: string) => void;
}

const EMPTY_RECONCILE = { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] };
const normalizeAdb = (v: AcceleratedDeathBenefitsDraft | undefined) =>
  v ? AcceleratedDeathBenefitsInputSchema.safeParse(v).data : undefined;
const normalizeForm982 = (v: Form982Draft | undefined) => (v ? Form982InputSchema.safeParse(v).data : undefined);
const normalize1099Ltcs = (r: Draft1099Ltcs): Native1099Ltc[] =>
  r?.length ? (TaxReturnInputSchema.shape.form1099Ltcs.safeParse(r).data ?? []) : [];
const normalize1099Cs = (r: Draft1099Cs): Native1099C[] =>
  r?.length ? (TaxReturnInputSchema.shape.form1099Cs.safeParse(r).data ?? []) : [];

export function isAcceleratedDeathBenefitsPopulated(value: AcceleratedDeathBenefitsDraft | undefined): boolean {
  const normalized = normalizeAdb(value);
  if (!normalized) return false;
  return (
    normalized.grossBenefitsReceivedCents > 0 ||
    (normalized.grossLtcPaymentsCents ?? 0) > 0 ||
    (normalized.qualifiedLtcPaymentsCents ?? 0) > 0 ||
    (normalized.acceleratedDeathBenefitsCents ?? 0) > 0 ||
    normalized.illnessStatus !== "none" ||
    normalized.qualifiedLongTermCareCostsCents > 0 ||
    normalized.reimbursementsCents > 0 ||
    normalized.certifiedDays > 0 ||
    normalized.form1099LtcReceived
  );
}

export function isForm982Populated(value: Form982Draft | undefined): boolean {
  const normalized = normalizeForm982(value);
  if (!normalized) return false;
  return (
    normalized.canceledDebtCents > 0 ||
    normalized.liabilitiesBeforeDischargeCents > 0 ||
    normalized.assetsFmvBeforeDischargeCents > 0 ||
    normalized.title11Bankruptcy ||
    normalized.qualifiedFarmIndebtedness ||
    normalized.qualifiedRealPropertyBusiness ||
    normalized.qualifiedPrincipalResidence ||
    normalized.studentLoanDeathOrDisability ||
    normalized.nolReductionCents > 0 ||
    normalized.generalBusinessCreditReductionCents > 0 ||
    normalized.minimumTaxCreditReductionCents > 0 ||
    normalized.capitalLossCarryoverReductionCents > 0 ||
    normalized.basisReductionCents > 0 ||
    normalized.principalResidenceBasisReductionCents > 0 ||
    normalized.passiveActivityLossReductionCents > 0 ||
    normalized.foreignTaxCreditReductionCents > 0
  );
}

function mergeAggregateSpecialForm<TValue>(
  cur: TValue | undefined,
  inc: TValue | undefined,
  isPopulated: (value: TValue | undefined) => boolean,
  fieldName: string,
  formLabel: string,
  onConflict?: (message: string) => void,
  options?: AggregateMergeOptions,
): { value: TValue | undefined; applied: boolean; conflict: boolean } {
  if (!inc || !isPopulated(inc)) return { value: cur, applied: false, conflict: false };
  if (!isPopulated(cur)) return { value: inc, applied: true, conflict: false };
  if (JSON.stringify(cur) === JSON.stringify(inc)) {
    if (options?.distinctFile) {
      onConflict?.(
        `The draft ${fieldName} already has un-itemized ${formLabel} values matching a distinct incoming document, so the incoming ${formLabel} was not auto-summed or overwritten. Review and reconcile ${fieldName} before filing.`,
      );
      return { value: cur, applied: false, conflict: true };
    }
    return { value: cur, applied: false, conflict: false };
  }
  onConflict?.(
    `The draft ${fieldName} already has conflicting ${formLabel} values, so the incoming ${formLabel} was not overwritten. Review and reconcile ${fieldName} before filing.`,
  );
  return { value: cur, applied: false, conflict: true };
}

export function mergeAcceleratedDeathBenefits(
  existing: AcceleratedDeathBenefitsDraft | undefined,
  incoming: AcceleratedDeathBenefitsDraft | undefined,
  onConflict?: (message: string) => void,
  options?: AggregateMergeOptions,
): { value: AcceleratedDeathBenefitsInput | undefined; applied: boolean; conflict: boolean } {
  return mergeAggregateSpecialForm(
    normalizeAdb(existing),
    normalizeAdb(incoming),
    isAcceleratedDeathBenefitsPopulated,
    "acceleratedDeathBenefits",
    "Form 1099-LTC",
    onConflict,
    options,
  );
}

export function mergeForm982(
  existing: Form982Draft | undefined,
  incoming: Form982Draft | undefined,
  onConflict?: (message: string) => void,
  options?: AggregateMergeOptions,
): { value: Form982Input | undefined; applied: boolean; conflict: boolean } {
  return mergeAggregateSpecialForm(
    normalizeForm982(existing),
    normalizeForm982(incoming),
    isForm982Populated,
    "form982",
    "Form 1099-C",
    onConflict,
    options,
  );
}

type SpecialFormLifecycleRecord = {
  corrected?: boolean;
  accountLast4?: string | undefined;
  recipientName?: string | undefined;
  documentIndex?: number;
  pageIndex?: number;
};

function preserveField<T, K extends keyof T>(cur: T | undefined, baseline: T | undefined, rebuilt: T, key: K): T[K] {
  return cur && baseline && cur[key] !== baseline[key] && rebuilt[key] === baseline[key] ? cur[key] : rebuilt[key];
}

function buildSpecialFormLifecycles<T extends SpecialFormLifecycleRecord>(
  existing: readonly T[],
  added: readonly T[],
  partyOf: (record: T) => string,
): RecordLifecycles {
  const lifecycles: RecordLifecycles = new WeakMap();
  const register = (records: readonly T[], batch: "existing" | "incoming"): LifecycleDemotionEntry<T>[] =>
    records.map((record, index) => {
      const recipient = record.recipientName?.trim().replace(/\s+/g, " ").toLowerCase() || null;
      const meta = {
        lifecycle: (record.corrected ? "corrected" : "normal") as "corrected" | "normal",
        account: record.accountLast4?.trim() || null,
        recipient,
        documentIndex: record.documentIndex ?? 0,
        pageIndex: record.pageIndex ?? 0,
        statementKey: `${batch}:${record.documentIndex ?? 0}:${record.pageIndex ?? 0}:${index}`,
      };
      lifecycles.set(record, meta);
      return { data: record, meta };
    });
  demotePriorCorrectedLifecycles(register(existing, "existing"), register(added, "incoming"), {
    scopeOf: (record, meta) => ({ party: normalizeLifecycleParty(partyOf(record)), account: meta.account, recipient: meta.recipient }),
  });
  return lifecycles;
}

function mergeDraftSpecialForm<TValue, TRecord extends SpecialFormLifecycleRecord>(args: {
  cur: TValue | undefined;
  inc: TValue | undefined;
  existingRecs: TRecord[];
  incomingRecs: TRecord[];
  distinctFile?: boolean;
  onConflict?: (message: string) => void;
  fieldName: string;
  formLabel: string;
  pluralLabel: string;
  isPopulated: (value: TValue | undefined) => boolean;
  keyOf: (record: TRecord) => string;
  batchKeyOf: (record: TRecord) => string;
  partyOf: (record: TRecord) => string;
  reconcile: (merged: readonly TRecord[], lifecycles: RecordLifecycles) => { kept: TRecord[]; warnings: readonly MergeWarningEntry[] };
  assemble: (records: readonly TRecord[]) => { value: TValue | undefined; warnings: MergeWarningEntry[] };
  combineValue: (seed: TValue | undefined, cur: TValue | undefined, baseline: TValue | undefined, rebuilt: TValue) => TValue;
}): SpecialFormMergeOutcome<TValue, TRecord> {
  const { cur, inc, existingRecs, incomingRecs } = args;
  if (incomingRecs.length === 0) {
    const merged = mergeAggregateSpecialForm(cur, inc, args.isPopulated, args.fieldName, args.formLabel, args.onConflict, {
      distinctFile: args.distinctFile,
    });
    return {
      value: merged.value,
      records: existingRecs.length > 0 ? existingRecs : undefined,
      applied: merged.applied,
      conflict: merged.conflict,
      added: 0,
      skipped: 0,
      warnings: [],
    };
  }
  if (existingRecs.length === 0 && args.isPopulated(cur)) {
    args.onConflict?.(
      `The draft ${args.fieldName} already has un-itemized ${args.formLabel} values without per-form source records, so the incoming ${args.formLabel} was not auto-summed or overwritten. Review and reconcile ${args.fieldName} before filing.`,
    );
    return { value: cur, records: undefined, applied: false, conflict: true, added: 0, skipped: 0, warnings: [] };
  }
  const { merged, addedRecords, added, skipped } = unionRecords(existingRecs, incomingRecs, args.keyOf, args.batchKeyOf);
  const warnings: MergeWarningEntry[] =
    skipped > 0
      ? [
          {
            filename: args.formLabel,
            message: `Skipped ${skipped} duplicate ${args.formLabel} record(s) already present in the draft. If these are distinct ${args.pluralLabel} with identical amounts, verify recipient names or account numbers before filing.`,
          },
        ]
      : [];
  if (added === 0) return { value: cur, records: existingRecs, applied: false, conflict: false, added: 0, skipped, warnings };
  const lifecycleResult = args.reconcile(merged, buildSpecialFormLifecycles(existingRecs, addedRecords, args.partyOf));
  for (const warning of lifecycleResult.warnings) warnings.push({ filename: warning.filename, message: warning.message });
  const reconciled = lifecycleResult.kept;
  const reconciledSet = new Set(reconciled);
  const addedSet = new Set(addedRecords);
  const keptAddedCount = reconciled.filter((record) => addedSet.has(record)).length;
  const supersededExistingCount = existingRecs.filter((record) => !reconciledSet.has(record)).length;
  if (keptAddedCount === 0 && supersededExistingCount === 0) {
    return { value: cur, records: existingRecs, applied: false, conflict: false, added: 0, skipped, warnings };
  }
  const rebuilt = args.assemble(reconciled);
  if (!rebuilt.value) {
    return {
      value: cur,
      records: existingRecs.length > 0 ? existingRecs : undefined,
      applied: false,
      conflict: false,
      added: 0,
      skipped,
      warnings,
    };
  }
  const baseline = existingRecs.length > 0 ? args.assemble(existingRecs).value : undefined;
  const seed = cur && existingRecs.length > 0 ? cur : inc;
  const value = args.combineValue(seed, cur, baseline, rebuilt.value);
  const assemblyWarnings = existingRecs.length > 0 ? rebuilt.warnings.filter((w) => !w.message.startsWith("Imported ")) : [];
  return {
    value,
    records: reconciled,
    applied: true,
    conflict: false,
    added: keptAddedCount,
    skipped,
    warnings: [...warnings, ...assemblyWarnings],
  };
}

export function mergeDraftAcceleratedDeathBenefits(
  args: DraftSpecialFormMergeArgs<AcceleratedDeathBenefitsDraft, Draft1099Ltcs>,
): SpecialFormMergeOutcome<AcceleratedDeathBenefitsInput, Native1099Ltc> {
  return mergeDraftSpecialForm({
    cur: normalizeAdb(args.existing),
    inc: normalizeAdb(args.incoming),
    existingRecs: normalize1099Ltcs(args.existingRecords),
    incomingRecs: normalize1099Ltcs(args.incomingRecords),
    distinctFile: args.distinctFile,
    onConflict: args.onConflict,
    fieldName: "acceleratedDeathBenefits",
    formLabel: "Form 1099-LTC",
    pluralLabel: "Form 1099-LTCs",
    isPopulated: isAcceleratedDeathBenefitsPopulated,
    keyOf: form1099LtcKey,
    batchKeyOf: dedupe1099LtcKey,
    partyOf: (record) => record.payer,
    reconcile: (merged, lifecycles) => {
      const res = reconcileStatementLifecycle({ ...EMPTY_RECONCILE, form1099Ltcs: merged }, lifecycles);
      return { kept: res.form1099Ltcs, warnings: res.warnings };
    },
    assemble: (records) => {
      const res = assemble1099Ltcs(records);
      return { value: res.acceleratedDeathBenefits, warnings: res.warnings };
    },
    combineValue: (seed, cur, baselineAdb, rebuiltAdb) =>
      seed
        ? {
            ...seed,
            grossBenefitsReceivedCents: rebuiltAdb.grossBenefitsReceivedCents,
            grossLtcPaymentsCents: rebuiltAdb.grossLtcPaymentsCents,
            qualifiedLtcPaymentsCents: rebuiltAdb.qualifiedLtcPaymentsCents,
            acceleratedDeathBenefitsCents: rebuiltAdb.acceleratedDeathBenefitsCents,
            illnessStatus: preserveField(cur, baselineAdb, rebuiltAdb, "illnessStatus"),
            isPerDiem: preserveField(cur, baselineAdb, rebuiltAdb, "isPerDiem"),
            form1099LtcReceived: true,
          }
        : rebuiltAdb,
  });
}

export function mergeDraftForm982(
  args: DraftSpecialFormMergeArgs<Form982Draft, Draft1099Cs>,
): SpecialFormMergeOutcome<Form982Input, Native1099C> {
  return mergeDraftSpecialForm({
    cur: normalizeForm982(args.existing),
    inc: normalizeForm982(args.incoming),
    existingRecs: normalize1099Cs(args.existingRecords),
    incomingRecs: normalize1099Cs(args.incomingRecords),
    distinctFile: args.distinctFile,
    onConflict: args.onConflict,
    fieldName: "form982",
    formLabel: "Form 1099-C",
    pluralLabel: "Form 1099-Cs",
    isPopulated: isForm982Populated,
    keyOf: form1099CKey,
    batchKeyOf: dedupe1099CKey,
    partyOf: (record) => record.creditor,
    reconcile: (merged, lifecycles) => {
      const res = reconcileStatementLifecycle({ ...EMPTY_RECONCILE, form1099Cs: merged }, lifecycles);
      return { kept: res.form1099Cs, warnings: res.warnings };
    },
    assemble: (records) => {
      const res = assemble1099Cs(records);
      return { value: res.form982, warnings: res.warnings };
    },
    combineValue: (seed, cur, baseline982, rebuilt982) =>
      seed
        ? {
            ...seed,
            canceledDebtCents: rebuilt982.canceledDebtCents,
            title11Bankruptcy: preserveField(cur, baseline982, rebuilt982, "title11Bankruptcy"),
            insolvency: preserveField(cur, baseline982, rebuilt982, "insolvency"),
          }
        : rebuilt982,
  });
}

export function mergeSpecialFormFields(
  base: TaxReturnInputDraft,
  incoming: TaxReturnInputDraft,
  target: TaxReturnInputDraft,
  warnings: MergeWarningEntry[],
  options?: AggregateMergeOptions,
): { added: number; skipped: number } {
  const adb = mergeDraftAcceleratedDeathBenefits({
    existing: base.acceleratedDeathBenefits,
    existingRecords: base.form1099Ltcs,
    incoming: incoming.acceleratedDeathBenefits,
    incomingRecords: incoming.form1099Ltcs,
    distinctFile: options?.distinctFile,
    onConflict: (message) => warnings.push({ filename: "Form 1099-LTC", message }),
  });
  warnings.push(...adb.warnings);
  if (adb.applied && adb.value) target.acceleratedDeathBenefits = adb.value;
  if (adb.records !== undefined && adb.applied) target.form1099Ltcs = adb.records;

  const f982 = mergeDraftForm982({
    existing: base.form982,
    existingRecords: base.form1099Cs,
    incoming: incoming.form982,
    incomingRecords: incoming.form1099Cs,
    distinctFile: options?.distinctFile,
    onConflict: (message) => warnings.push({ filename: "Form 1099-C", message }),
  });
  warnings.push(...f982.warnings);
  if (f982.applied && f982.value) target.form982 = f982.value;
  if (f982.records !== undefined && f982.applied) target.form1099Cs = f982.records;

  return { added: adb.added + f982.added, skipped: adb.skipped + f982.skipped };
}
