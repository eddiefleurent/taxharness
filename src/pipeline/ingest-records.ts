import { type EngineRecords, type Form1098Record, type Form3922Record, sumForm1098Totals } from "../ai/index.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft } from "../tax/core/schemas.js";
import { mergeLineageAncestors } from "./copy-supersession.js";
import {
  capitalLotValueKey,
  form1098DedupKey,
  form1098EDedupKey,
  form1099DivDedupKey,
  form1099GDedupKey,
  form1099IntDedupKey,
  form1099KDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099QDedupKey,
  form1099RDedupKey,
  form1099SaDedupKey,
  form3921DedupKey,
  form3922DedupKey,
  formSsa1099DedupKey,
  formW2GDedupKey,
  type RecordAccountIds,
  w2DedupKey,
} from "./dedupe.js";
import { nativeRecordIdentity } from "./native-pdf/native-pdf-records.js";
import { attachRecordLifecycles, type RecordLifecycles } from "./statement-lifecycle.js";
import type { ExtractedInfoRecordLists, PdfSource, RecordMergeLineage, RecordSources } from "./types.js";

export function pageRecordKeys(
  payload: EngineRecords,
  scheduleCOwner: "primary" | "spouse" = "primary",
): Array<{ record: object; key: string }> {
  switch (payload.kind) {
    case "w2":
      return payload.records.map((record) => ({ record, key: w2DedupKey(record) }));
    case "1099_int":
      return payload.records.map((record) => ({ record, key: form1099IntDedupKey(record) }));
    case "1099_div":
      return payload.records.map((record) => ({ record, key: form1099DivDedupKey(record) }));
    case "1099_b":
    case "crypto":
      return payload.records.map((record) => ({ record, key: capitalLotValueKey(record) }));
    case "1099_r":
      return payload.records.map((record) => ({ record, key: form1099RDedupKey(record) }));
    case "1099_nec":
      return payload.records.map((record) => ({ record, key: form1099NecDedupKey(record) }));
    case "1099_misc":
      return payload.records.map((record) => ({ record, key: form1099MiscDedupKey(record, scheduleCOwner) }));
    case "form_3921":
      return payload.records.map((record) => ({ record, key: form3921DedupKey(record) }));
    case "form_3922":
      return payload.records.map((record) => ({ record, key: form3922DedupKey(record) }));
    case "form_1098":
      return payload.records.map((record) => ({ record, key: form1098DedupKey(record) }));
    case "1099_g":
      return payload.records.map((record) => ({ record, key: form1099GDedupKey(record) }));
    case "1099_k":
      return payload.records.map((record) => ({ record, key: form1099KDedupKey(record) }));
    case "w2_g":
      return payload.records.map((record) => ({ record, key: formW2GDedupKey(record) }));
    case "form_1098e":
      return payload.records.map((record) => ({ record, key: form1098EDedupKey(record) }));
    case "1099_q":
      return payload.records.map((record) => ({ record, key: form1099QDedupKey(record) }));
    case "1099_sa":
      return payload.records.map((record) => ({ record, key: form1099SaDedupKey(record) }));
    case "ssa_1099":
      return payload.records.map((record) => ({ record, key: formSsa1099DedupKey(record) }));
    default: {
      const _exhaustive: never = payload;
      return _exhaustive;
    }
  }
}

export type NativeRecordSinks = ExtractedInfoRecordLists;

export function createNativeRecordSinks(): NativeRecordSinks {
  return {
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    form3921s: [],
    form3922s: [],
    form1098s: [],
    form1099Gs: [],
    form1099Ks: [],
    formW2Gs: [],
    form1098Es: [],
    form1099Qs: [],
    form1099SAs: [],
    ssa1099s: [],
  };
}

function pushInto<T>(dst: T[], src: readonly T[]): true {
  dst.push(...src);
  return true;
}

export function pushNativeRecords(records: EngineRecords, sinks: NativeRecordSinks): boolean {
  switch (records.kind) {
    case "w2":
      return pushInto(sinks.w2s, records.records);
    case "1099_int":
      return pushInto(sinks.form1099Ints, records.records);
    case "1099_div":
      return pushInto(sinks.form1099Divs, records.records);
    case "1099_r":
      return pushInto(sinks.form1099Rs, records.records);
    case "1099_nec":
      return pushInto(sinks.form1099Necs, records.records);
    case "1099_misc":
      return pushInto(sinks.form1099Miscs, records.records);
    case "form_3921":
      return pushInto(sinks.form3921s, records.records);
    case "form_3922":
      return pushInto(sinks.form3922s, records.records);
    case "form_1098":
      return pushInto(sinks.form1098s, records.records);
    case "1099_g":
      return pushInto(sinks.form1099Gs, records.records);
    case "1099_k":
      return pushInto(sinks.form1099Ks, records.records);
    case "w2_g":
      return pushInto(sinks.formW2Gs, records.records);
    case "form_1098e":
      return pushInto(sinks.form1098Es, records.records);
    case "1099_q":
      return pushInto(sinks.form1099Qs, records.records);
    case "1099_sa":
      return pushInto(sinks.form1099SAs, records.records);
    case "ssa_1099":
      return pushInto(sinks.ssa1099s, records.records);
    case "1099_b":
    case "crypto":
      return false;
  }
}

export function normalizeNativeRecipient(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/\s+/g, " ").toLowerCase();
  return trimmed ? trimmed : null;
}

export function normalizeNativeOwnerHint(value: string | undefined): "primary" | "spouse" | "joint" | null {
  const normalized = value?.trim().toLowerCase();
  return normalized === "primary" || normalized === "spouse" || normalized === "joint" ? normalized : null;
}

export function nativeIdentityKey(
  record: object,
  valueKey: string,
  pageIdentity: string,
  accountIds: RecordAccountIds,
  lifecycles: RecordLifecycles,
  item: { documentIndex: number; pageIndex: number; source?: PdfSource },
  kind: EngineRecords["kind"],
): string {
  const native = nativeRecordIdentity(record);
  if (!native) return JSON.stringify([pageIdentity, valueKey]);
  const account = native.accountLast4 ?? null;
  const recipient = normalizeNativeRecipient(native.recipientName);
  const ownerHint = normalizeNativeOwnerHint(native.ownerHint);
  if (account) accountIds.set(record, `****${account}`);
  const statementKey =
    kind === "1099_b" || kind === "crypto"
      ? `native:${item.documentIndex}:${kind}:${account ?? ""}:${recipient ?? ""}:${ownerHint ?? ""}`
      : undefined;
  attachRecordLifecycles(
    [record],
    lifecycles,
    { lifecycle: native.corrected ? "corrected" : "normal", account, uniqueAccount: null, recipient, ownerHint, continuation: false },
    "normal",
    statementKey ? { ...item, statementKey } : item,
    kind,
  );
  return JSON.stringify([pageIdentity, account, recipient, ownerHint, Boolean(native.corrected), valueKey]);
}

export function resolveRecordSource(
  sources: WeakMap<object, PdfSource>,
  record: object,
  mergeLineage?: RecordMergeLineage,
): PdfSource | undefined {
  const direct = sources.get(record);
  if (direct) return direct;
  if (!mergeLineage) return undefined;
  for (const ancestor of mergeLineageAncestors(record, mergeLineage)) {
    const source = sources.get(ancestor);
    if (source) return source;
  }
  return undefined;
}

export function buildRecordSources(
  sources: WeakMap<object, PdfSource>,
  groups: {
    w2s: readonly object[];
    form1099Ints: readonly object[];
    form1099Divs: readonly object[];
    form1099Rs: readonly object[];
    form1099Necs: readonly object[];
    form1099Miscs: readonly object[];
    capitalLots: readonly object[];
    form1099Gs?: readonly object[];
    form1099Ks?: readonly object[];
    formW2Gs?: readonly object[];
    form1098Es?: readonly object[];
    form1098s?: readonly object[];
    form1099Qs?: readonly object[];
    form1099SAs?: readonly object[];
    ssa1099s?: readonly object[];
    scheduleK1s?: readonly object[];
  },
  mergeLineage?: RecordMergeLineage,
): RecordSources {
  const sourcesFor = (records: readonly object[]) => {
    const entries: [number, PdfSource][] = [];
    for (const [index, record] of records.entries()) {
      const source = resolveRecordSource(sources, record, mergeLineage);
      if (source) entries.push([index, source]);
    }
    return Object.fromEntries(entries);
  };
  const optionalKinds = [
    "form1099Rs",
    "form1099Necs",
    "form1099Miscs",
    "form1099Gs",
    "form1099Ks",
    "formW2Gs",
    "form1098Es",
    "form1098s",
    "form1099Qs",
    "form1099SAs",
    "ssa1099s",
    "scheduleK1s",
  ] as const;
  const out: RecordSources = {
    w2s: sourcesFor(groups.w2s),
    form1099Ints: sourcesFor(groups.form1099Ints),
    form1099Divs: sourcesFor(groups.form1099Divs),
    capitalLots: sourcesFor(groups.capitalLots),
  };
  for (const kind of optionalKinds) {
    const mapped = sourcesFor(groups[kind] ?? []);
    if (Object.keys(mapped).length > 0) out[kind] = mapped;
  }
  return out;
}

export function nativeDuplicateWarnings(
  sources: ReadonlyMap<object, { documentIndex: number; pageIndex: number; kind: string }>,
  deduped: {
    w2s: readonly object[];
    form1099Ints: readonly object[];
    form1099Divs: readonly object[];
    form1099Rs: readonly object[];
    form1099Necs: readonly object[];
    form1099Miscs: readonly object[];
    form3921s: readonly object[];
    form3922s: readonly object[];
    form1098s: readonly object[];
    form1099Gs?: readonly object[];
    form1099Ks?: readonly object[];
    formW2Gs?: readonly object[];
    form1098Es?: readonly object[];
    form1099Qs?: readonly object[];
    form1099SAs?: readonly object[];
    ssa1099s?: readonly object[];
  },
  mergeLineage?: RecordMergeLineage,
): Array<{ filename: string; message: string }> {
  const kept = new Set<object>();
  for (const list of [
    deduped.w2s,
    deduped.form1099Ints,
    deduped.form1099Divs,
    deduped.form1099Rs,
    deduped.form1099Necs,
    deduped.form1099Miscs,
    deduped.form3921s,
    deduped.form3922s,
    deduped.form1098s,
    deduped.form1099Gs ?? [],
    deduped.form1099Ks ?? [],
    deduped.formW2Gs ?? [],
    deduped.form1098Es ?? [],
    deduped.form1099Qs ?? [],
    deduped.form1099SAs ?? [],
    deduped.ssa1099s ?? [],
  ]) {
    for (const record of list) {
      kept.add(record);
      for (const ancestor of mergeLineageAncestors(record, mergeLineage)) kept.add(ancestor);
    }
  }
  return [...sources].flatMap(([record, source]) =>
    kept.has(record)
      ? []
      : [
          {
            filename: `Document ${source.documentIndex}`,
            message:
              `Page ${source.pageIndex + 1} of document ${source.documentIndex}: a duplicate ${source.kind} record from native PDF extraction ` +
              "was collapsed as an identical duplicate and not imported twice. Verify totals on the source page before filing.",
          },
        ],
  );
}

export function ambiguousVerifiedWarnings(count: number): Array<{ filename: string; message: string }> {
  return count <= 0
    ? []
    : [
        {
          filename: "Import",
          message: `${count} AI-extracted lot(s) match a structured lot except for account identity. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`,
        },
      ];
}

export function equityImportWarnings(
  form3922s: readonly Form3922Record[],
  form1098s: readonly Form1098Record[],
  filingStatus?: FilingStatus,
): Array<{ filename: string; message: string }> {
  return [esppImportWarning(form3922s.length), form1098ImportWarning(form1098s, filingStatus)].filter(
    (w): w is { filename: string; message: string } => w !== null,
  );
}

function esppImportWarning(count: number): { filename: string; message: string } | null {
  if (count <= 0) return null;
  return {
    filename: "Form 3922",
    message:
      `Imported ${count} Form 3922 ESPP transfer record(s). ` +
      "Confirm any disqualifying disposition ordinary income adjustment on your Form 1099-B lots before filing.",
  };
}

export function form1098ImportWarning(
  form1098s: readonly Form1098Record[],
  filingStatus?: FilingStatus,
): { filename: string; message: string } | null {
  if (form1098s.length === 0) return null;
  const totals = sumForm1098Totals(form1098s);
  const parts = [
    totals.mortgageInterestCents > 0 ? `mortgage interest/points $${(totals.mortgageInterestCents / 100).toFixed(2)}` : null,
    totals.box2OutstandingPrincipalCents > 0 ? `Box 2 principal $${(totals.box2OutstandingPrincipalCents / 100).toFixed(2)}` : null,
    totals.box5MortgageInsurancePremiumsCents > 0 ? `Box 5 PMI $${(totals.box5MortgageInsurancePremiumsCents / 100).toFixed(2)}` : null,
    totals.propertyTaxesCents > 0 ? `Box 10 Other $${(totals.propertyTaxesCents / 100).toFixed(2)}` : null,
  ].filter(Boolean);
  const summary = parts.length > 0 ? ` (${parts.join(", ")})` : "";
  const debtLimitCents = filingStatus === "mfs" ? 37_500_000 : 75_000_000;
  const balanceReview =
    form1098s.length > 1 || totals.box2OutstandingPrincipalCents > debtLimitCents
      ? " Review the average mortgage balance (especially for mid-year refinances or multiple Form 1098 statements) and confirm whether any loan is grandfathered pre-December 16, 2017."
      : "";
  return {
    filename: "Form 1098",
    message:
      `Imported ${form1098s.length} Form 1098 record(s)${summary}. ` +
      "Verify the $750,000 ($375,000 MFS) acquisition-debt limit, primary-residence eligibility, and whether Box 10 is deductible property tax rather than insurance/PMI, and include state/local tax withholding before itemizing on Schedule A." +
      balanceReview,
  };
}

export function mergeForm1098ScheduleA(
  base: TaxReturnInputDraft["scheduleA"],
  form1098s: readonly Form1098Record[],
  stateTaxWithheldCents = 0,
): TaxReturnInputDraft["scheduleA"] {
  const t = sumForm1098Totals(form1098s);
  if (Object.values(t).every((v) => v === 0) && (stateTaxWithheldCents === 0 || base?.stateAndLocalTaxesCents !== undefined)) return base;
  const opt = (cur: number | undefined, add: number) => (add > 0 || cur !== undefined ? sumSafeCents([cur ?? 0, add]) : undefined);
  const mortgageAverageBalanceCents = opt(base?.mortgageAverageBalanceCents, t.box2OutstandingPrincipalCents);
  const mortgageInsurancePremiumsCents = opt(base?.mortgageInsurancePremiumsCents, t.box5MortgageInsurancePremiumsCents);
  const realEstateTaxesCents = opt(base?.realEstateTaxesCents, t.propertyTaxesCents);
  return {
    ...base,
    mortgageInterestCents: sumSafeCents([base?.mortgageInterestCents ?? 0, t.mortgageInterestCents]),
    stateAndLocalTaxesCents: base?.stateAndLocalTaxesCents ?? stateTaxWithheldCents,
    ...(mortgageAverageBalanceCents !== undefined ? { mortgageAverageBalanceCents } : {}),
    ...(mortgageInsurancePremiumsCents !== undefined ? { mortgageInsurancePremiumsCents } : {}),
    ...(realEstateTaxesCents !== undefined ? { realEstateTaxesCents } : {}),
  };
}
