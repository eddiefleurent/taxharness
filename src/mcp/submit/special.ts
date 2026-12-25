import type { z } from "zod";
import type { NativeScheduleK1 } from "../../pipeline/native-pdf/native-schedule-k1.js";
import {
  assembleSpecialForms,
  type Native1099C,
  type Native1099Ltc,
  type NativeSpecialForms,
} from "../../pipeline/native-pdf/native-special-forms.js";
import { mergeScheduleK1Records } from "../../pipeline/schedule-k1-merge.js";
import {
  isAcceleratedDeathBenefitsPopulated,
  isForm982Populated,
  mergeAcceleratedDeathBenefits,
  mergeDraftAcceleratedDeathBenefits,
  mergeDraftForm982,
  mergeForm982,
} from "../../pipeline/special-forms-merge.js";
import { type Form982Input, Form982InputSchema, type TaxReturnInput } from "../../tax/core/schemas.js";
import { type AcceleratedDeathBenefitsInput, AcceleratedDeathBenefitsInputSchema } from "../../tax/core/schemas-individual-breaks.js";
import { type ScheduleK1Detail, ScheduleK1DetailSchema } from "../../tax/core/schemas-k1.js";

export type SpecialContrib = {
  form1099Ltc: boolean;
  form1099C: boolean;
  scheduleK1?: boolean;
  scheduleK1Records?: readonly NativeScheduleK1[];
};

export type EngineSpecialForms = {
  form1099Ltcs: AcceleratedDeathBenefitsInput[];
  form1099Cs: Form982Input[];
  scheduleK1s?: Array<{ record: ScheduleK1Detail; docIndex: number }>;
};

const NATIVE_SPECIAL_KEYS = new Set<string>([
  "box1GrossLtcBenefits",
  "box1GrossLtcBenefitsCents",
  "box2AcceleratedDeathBenefits",
  "box2AcceleratedDeathBenefitsCents",
  "box3PerDiem",
  "box3ReimbursedAmount",
  "box4QualifiedContract",
  "box5ChronicallyIll",
  "box5TerminallyIll",
  "dateCertified",
  "box1DateOfIdentifiableEvent",
  "box2AmountOfDebtDischarged",
  "box2AmountOfDebtDischargedCents",
  "box3InterestIncluded",
  "box3InterestIncludedCents",
  "box4DebtDescription",
  "box5PersonallyLiable",
  "box6IdentifiableEventCode",
  "box7FairMarketValueOfProperty",
  "box7FairMarketValueOfPropertyCents",
]);

export function isNativeSpecialRow(row: Record<string, unknown>): boolean {
  return Object.keys(row).some((key) => NATIVE_SPECIAL_KEYS.has(key) || key.startsWith("k1"));
}

const StrictEngine1099LtcSchema = AcceleratedDeathBenefitsInputSchema.strict();
const StrictEngine1099CSchema = Form982InputSchema.strict();

type SpecialParseOutcome<T extends object = object> = { ok: true; record: T } | { ok: false; issues: readonly z.core.$ZodIssue[] };

function parseEngine1099Ltc(prepared: Record<string, unknown>): SpecialParseOutcome<AcceleratedDeathBenefitsInput> {
  const { id: _id, payer: _payer, ...rest } = prepared;
  const candidate = { isPerDiem: false, viaticalSettlementProviderLicensed: false, form1099LtcReceived: true, ...rest };
  const parsed = StrictEngine1099LtcSchema.safeParse(candidate);
  return parsed.success ? { ok: true, record: parsed.data } : { ok: false, issues: parsed.error.issues };
}

function parseEngine1099C(prepared: Record<string, unknown>): SpecialParseOutcome<Form982Input> {
  const { id: _id, payer: _payer, ...rest } = prepared;
  const parsed = StrictEngine1099CSchema.safeParse(rest);
  return parsed.success ? { ok: true, record: parsed.data } : { ok: false, issues: parsed.error.issues };
}

export function storeEngineSpecial(
  key: "form1099Ltcs" | "form1099Cs" | "scheduleK1s",
  prepared: Record<string, unknown>,
  engineSpecial: EngineSpecialForms | undefined,
  docIndex = 0,
): SpecialParseOutcome {
  if (!engineSpecial) return { ok: false, issues: [] };
  if (key === "form1099Ltcs") {
    const parsed = parseEngine1099Ltc(prepared);
    if (!parsed.ok) return parsed;
    engineSpecial.form1099Ltcs.push(parsed.record);
    return parsed;
  }
  if (key === "scheduleK1s") {
    const parsed = ScheduleK1DetailSchema.safeParse(prepared);
    if (!parsed.success) return { ok: false, issues: parsed.error.issues };
    engineSpecial.scheduleK1s ??= [];
    engineSpecial.scheduleK1s.push({ record: parsed.data, docIndex });
    return { ok: true, record: parsed.data };
  }
  const parsed = parseEngine1099C(prepared);
  if (!parsed.ok) return parsed;
  engineSpecial.form1099Cs.push(parsed.record);
  return parsed;
}

type FindingLike = { pageNumber?: number; code: string; message: string; path?: string; pathDigest?: string | null };

export function applySpecialFormAssemblies(args: {
  draft: TaxReturnInput;
  native: NativeSpecialForms;
  engineSpecial: EngineSpecialForms;
  docStates: readonly { pathDigest: string | null; findings: FindingLike[] }[];
  specialContrib: readonly SpecialContrib[];
  allFindings: FindingLike[];
  warningsList: FindingLike[];
}): {
  specialFields: {
    acceleratedDeathBenefits?: AcceleratedDeathBenefitsInput;
    form1099Ltcs?: Native1099Ltc[];
    form982?: Form982Input;
    form1099Cs?: Native1099C[];
    scheduleK1s?: ScheduleK1Detail[];
  };
  appliedCount: number;
  deduplicatedCount: number;
  docApplied: boolean[];
  docDuplicate: boolean[];
} {
  const { draft, native, engineSpecial, docStates, specialContrib, allFindings, warningsList } = args;
  const pushFinding = (index: number, finding: FindingLike) => {
    docStates[index]?.findings.push(finding);
    allFindings.push(finding);
  };
  const nativeAssembled = assembleSpecialForms([native]);
  for (const warning of nativeAssembled.warnings) warningsList.push({ code: "special_form", message: warning.message });

  const nativeAdb = mergeDraftAcceleratedDeathBenefits({
    existing: draft.acceleratedDeathBenefits,
    existingRecords: draft.form1099Ltcs,
    incoming: nativeAssembled.acceleratedDeathBenefits,
    incomingRecords: nativeAssembled.form1099Ltcs,
    distinctFile: true,
    onConflict: (message) => {
      docStates.forEach((state, index) => {
        if (specialContrib[index]?.form1099Ltc) {
          pushFinding(index, { code: "accelerated_death_benefits_already_populated", message, pathDigest: state.pathDigest });
        }
      });
    },
  });
  for (const warning of nativeAdb.warnings) warningsList.push({ code: "special_form", message: warning.message });

  let adbValue = nativeAdb.value;
  let applyAdb = nativeAdb.applied;
  let adbConflict = nativeAdb.conflict;
  const adbRecords = nativeAdb.applied ? nativeAdb.records : undefined;
  const draftHadAdb = isAcceleratedDeathBenefitsPopulated(draft.acceleratedDeathBenefits);
  for (const record of engineSpecial.form1099Ltcs) {
    const merged = mergeAcceleratedDeathBenefits(
      adbValue,
      record,
      (message) => {
        docStates.forEach((state, index) => {
          if (specialContrib[index]?.form1099Ltc) {
            pushFinding(index, {
              code: draftHadAdb ? "accelerated_death_benefits_already_populated" : "accelerated_death_benefits_conflict",
              message,
              pathDigest: state.pathDigest,
            });
          }
        });
      },
      { distinctFile: true },
    );
    if (merged.conflict) adbConflict = true;
    if (merged.applied) {
      adbValue = merged.value;
      applyAdb = true;
    }
  }

  const native982 = mergeDraftForm982({
    existing: draft.form982,
    existingRecords: draft.form1099Cs,
    incoming: nativeAssembled.form982,
    incomingRecords: nativeAssembled.form1099Cs,
    distinctFile: true,
    onConflict: (message) => {
      docStates.forEach((state, index) => {
        if (specialContrib[index]?.form1099C) {
          pushFinding(index, { code: "form_982_already_populated", message, pathDigest: state.pathDigest });
        }
      });
    },
  });
  for (const warning of native982.warnings) warningsList.push({ code: "special_form", message: warning.message });

  let form982Value = native982.value;
  let applyForm982 = native982.applied;
  let form982Conflict = native982.conflict;
  const form982Records = native982.applied ? native982.records : undefined;
  const draftHad982 = isForm982Populated(draft.form982);
  for (const record of engineSpecial.form1099Cs) {
    const merged = mergeForm982(
      form982Value,
      record,
      (message) => {
        docStates.forEach((state, index) => {
          if (specialContrib[index]?.form1099C) {
            pushFinding(index, {
              code: draftHad982 ? "form_982_already_populated" : "form_982_conflict",
              message,
              pathDigest: state.pathDigest,
            });
          }
        });
      },
      { distinctFile: true },
    );
    if (merged.conflict) form982Conflict = true;
    if (merged.applied) {
      form982Value = merged.value;
      applyForm982 = true;
    }
  }

  const engineK1s = engineSpecial.scheduleK1s ?? [];
  const incomingK1s = [...(nativeAssembled.scheduleK1s ?? []), ...engineK1s.map((entry) => entry.record)];
  const k1Merged = mergeScheduleK1Records(draft.scheduleK1s, incomingK1s);
  for (const warning of k1Merged.warnings) warningsList.push({ code: "statement_lifecycle", message: warning.message });
  const applyK1s = k1Merged.added > 0 || k1Merged.supersededExisting.length > 0;
  if (k1Merged.skipped > 0) {
    warningsList.push({
      code: "special_form",
      message: `Skipped ${k1Merged.skipped} duplicate Schedule K-1 record(s) already present in the draft. If these are distinct K-1s with identical amounts, verify recipient names or account numbers before filing.`,
    });
  }
  const keptK1Set = new Set<object>(k1Merged.keptIncoming);
  const keptOrigins = new Set<NativeScheduleK1>();
  const keptDocIndices = new Set<number>();
  nativeAssembled.scheduleK1s?.forEach((detail, i) => {
    if (!keptK1Set.has(detail)) return;
    const origin = nativeAssembled.scheduleK1Origins?.[i];
    if (!origin) return;
    keptOrigins.add(origin);
    if (origin.documentIndex !== undefined) keptDocIndices.add(origin.documentIndex);
  });
  const keptEngineK1Docs = new Set<number>();
  for (const entry of engineK1s) {
    if (keptK1Set.has(entry.record)) keptEngineK1Docs.add(entry.docIndex);
  }
  const k1DocApplied = (index: number): boolean => {
    const contrib = specialContrib[index];
    if (!contrib?.scheduleK1 || !applyK1s) return false;
    if (keptEngineK1Docs.has(index)) return true;
    if (contrib.scheduleK1Records?.length) return contrib.scheduleK1Records.some((record) => keptOrigins.has(record));
    if (keptDocIndices.size > 0) return keptDocIndices.has(index + 1);
    return engineK1s.every((entry) => entry.docIndex !== index);
  };
  const docApplied = docStates.map((_, index) =>
    Boolean((specialContrib[index]?.form1099Ltc && applyAdb) || (specialContrib[index]?.form1099C && applyForm982) || k1DocApplied(index)),
  );
  const docDuplicate = docStates.map((_, index) => {
    if (docApplied[index]) return false;
    const contrib = specialContrib[index];
    if (!contrib) return false;
    const ltcDup = Boolean(
      contrib.form1099Ltc && !applyAdb && !adbConflict && (nativeAdb.skipped > 0 || nativeAssembled.duplicatesDropped > 0),
    );
    const f982Dup = Boolean(
      contrib.form1099C && !applyForm982 && !form982Conflict && (native982.skipped > 0 || nativeAssembled.duplicatesDropped > 0),
    );
    const k1Dup = Boolean(contrib.scheduleK1 && !k1DocApplied(index) && (k1Merged.skipped > 0 || nativeAssembled.duplicatesDropped > 0));
    return ltcDup || f982Dup || k1Dup;
  });
  const deduplicatedCount = nativeAdb.skipped + native982.skipped + k1Merged.skipped + nativeAssembled.duplicatesDropped;
  return {
    specialFields: {
      ...(applyAdb && adbValue ? { acceleratedDeathBenefits: adbValue } : {}),
      ...(adbRecords ? { form1099Ltcs: adbRecords } : {}),
      ...(applyForm982 && form982Value ? { form982: form982Value } : {}),
      ...(form982Records ? { form1099Cs: form982Records } : {}),
      ...(applyK1s ? { scheduleK1s: k1Merged.records } : {}),
    },
    appliedCount: (applyAdb ? 1 : 0) + (applyForm982 ? 1 : 0) + k1Merged.added,
    deduplicatedCount,
    docApplied,
    docDuplicate,
  };
}
