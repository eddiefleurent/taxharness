import type { Form1098Record, Form3921Record, Form3922Record } from "../ai/index.js";
import { miscOwner } from "../tax/core/params.js";
import type { Form1099Div, Form1099Int, Form1099Misc, Form1099Nec, Form1099R, W2 } from "../tax/core/schemas.js";
import { type CopySupersessionWork, normState, reconcileSameDocCopies, sortedAdditionalStates } from "./copy-supersession.js";
import { dedupeW2Records, w2DedupKey, w2TwinKey } from "./dedupe-w2.js";

export { w2DedupKey, w2TwinKey };

import { dedupeBy, dedupeInfoReturnRecords } from "./dedupe-info-returns.js";
import {
  dedupeForm1099DivsWithSummary,
  dedupeForm1099IntsWithSummary,
  derivedDocIds,
  divMoneyBoxes,
  intMoneyBoxes,
  normalizeParty,
} from "./multi-account-summary.js";
import type { SummaryStateWithholdingEvent } from "./multi-account-summary-state.js";
import { dropPartialNativeDivs, dropPartialNativeInts, type NativeRecordSet } from "./partial-reads.js";
import { canonicalIsoDate } from "./statement-scope.js";
import type { ExtractedInfoRecordLists, ReadonlyExtractedInfoRecordLists, SourceFormat } from "./types.js";

export {
  form1098EDedupKey,
  form1098ETwinKey,
  form1099GDedupKey,
  form1099GTwinKey,
  form1099KDedupKey,
  form1099KTwinKey,
  form1099QDedupKey,
  form1099QTwinKey,
  form1099SaDedupKey,
  form1099SaTwinKey,
  formSsa1099DedupKey,
  formSsa1099TwinKey,
  formW2GDedupKey,
  formW2GTwinKey,
} from "./dedupe-info-returns.js";
export {
  canonicalAdjustmentKey,
  capitalLotValueKey,
  effectiveWashSaleCents,
  hasVerifiedAccountId,
  hasVerifiedLotIdentity,
  isMaskedAccountId,
  isTokenizedAccountId,
  normalizeAccountId,
  reconcileTxfLots,
  reconcileVerifiedExtractedLots,
  saleDateKey,
  structuredLotKey,
} from "./dedupe-lots.js";

export {
  type LifecycleReconcileResult,
  type RecordLifecycleMeta,
  type RecordLifecycles,
  reconcileStatementLifecycle,
  type StatementLifecycle,
} from "./statement-lifecycle.js";

import type {
  RecordAccountIds,
  RecordDocIdSets,
  RecordDocIds,
  RecordIdentities,
  RecordLifecycleLike,
  RecordMergeLineage,
  RecordOwners,
  RecordSummaryFlags,
} from "./types.js";

export type { RecordAccountIds, RecordDocIds, RecordIdentities, RecordOwners, RecordSummaryFlags };

const stateSnapshot = (state: string | undefined, stateWithheld: number | undefined, additionalStates: W2["additionalStates"]) => ({
  state: normState(state),
  stateWithheld: stateWithheld ?? 0,
  additionalStates: sortedAdditionalStates(additionalStates),
});

const stateSource = (state: string | undefined, withheldCents: number | undefined, additionalStates: W2["additionalStates"]) => ({
  state: state ?? "",
  withheldCents: withheldCents ?? 0,
  additionalStates,
});

const reconcileStateLocal = <T extends { state?: string | undefined; additionalStates?: W2["additionalStates"] }>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  withheldOf: (record: T) => number | undefined,
  options: Parameters<typeof reconcileSameDocCopies<T>>[4],
): T[] =>
  reconcileSameDocCopies(
    records,
    federalKeyOf,
    (record) => stateSnapshot(record.state, withheldOf(record), record.additionalStates),
    (record) => stateSource(record.state, withheldOf(record), record.additionalStates),
    options,
  );

const form1099IntFederalKey = (f: Form1099Int): string =>
  JSON.stringify([normalizeParty(f.payer), ...intMoneyBoxes(f), f.owner ?? "primary", normState(f.bondIssuerState)]);

export const form1099IntDedupKey = (f: Form1099Int): string =>
  JSON.stringify([
    form1099IntFederalKey(f),
    normState(f.state),
    f.box17StateWithholdingCents ?? 0,
    sortedAdditionalStates(f.additionalStates),
  ]);

const form1099DivFederalKey = (f: Form1099Div): string =>
  JSON.stringify([
    normalizeParty(f.payer),
    ...divMoneyBoxes(f),
    f.owner ?? "primary",
    f.inStateExemptInterestDividendsCents ?? null,
    f.usTerritoryExemptInterestDividendsCents ?? null,
    f.inStateMuniAssetPercent ?? null,
    f.usTreasuryFundAssetPercent ?? null,
  ]);

export const form1099DivDedupKey = (f: Form1099Div): string =>
  JSON.stringify([
    form1099DivFederalKey(f),
    normState(f.state),
    f.box16StateWithholdingCents ?? 0,
    sortedAdditionalStates(f.additionalStates),
  ]);

const form1099RFederalKey = (f: Form1099R): string =>
  JSON.stringify([
    normalizeParty(f.payer),
    f.owner ?? "primary",
    f.box1GrossDistributionCents,
    f.box2aTaxableAmountCents ?? null,
    f.box2bTaxableAmountNotDetermined,
    f.box2bTotalDistribution ?? false,
    f.box4FedWithheldCents,
    f.box7DistributionCode.trim().toUpperCase(),
    f.iraSepSimple,
    f.isRothConversion,
    f.earlyDistributionException,
    f.earlyDistributionExceptionCode ?? null,
    f.distributionDate,
    f.isPublicSafetyEmployee ?? null,
    f.publicSafetyYearsOfService ?? null,
    f.retiredPublicSafetyOfficer ?? null,
    f.publicSafetyHealthInsurancePremiumsCents ?? null,
    f.priorHomebuyerExclusionUsedCents ?? null,
    f.birthOrAdoptionChildCount ?? null,
    f.qualifiedDisasterRecoveryDistribution ?? null,
    f.disasterId?.trim() ?? null,
    f.priorDisasterExclusionUsedCents ?? null,
    f.electOutOfThreeYearDisasterSpread ?? null,
    f.vestedPlanBalanceCents ?? null,
    f.longTermCarePremiumsPaidCents ?? null,
    f.recipientUnderAge59Half ?? null,
    f.disabilityBeforeMinimumRetirementAge ?? null,
  ]);

export const form1099RDedupKey = (f: Form1099R): string =>
  JSON.stringify([form1099RFederalKey(f), normState(f.state), f.stateWithheldCents ?? 0, sortedAdditionalStates(f.additionalStates)]);

const form1099NecFederalKey = (f: Form1099Nec): string =>
  JSON.stringify([normalizeParty(f.payer), f.owner, f.box1NonemployeeCompensationCents, f.box4FedWithheldCents]);

export const form1099NecDedupKey = (f: Form1099Nec): string =>
  JSON.stringify([form1099NecFederalKey(f), normState(f.state), f.stateWithheldCents ?? 0, sortedAdditionalStates(f.additionalStates)]);

const form1099MiscFederalKey = (f: Form1099Misc, scheduleCOwner: "primary" | "spouse" = "primary"): string =>
  JSON.stringify([
    normalizeParty(f.payer),
    miscOwner(f, { scheduleCOwner }),
    f.box1RentsCents,
    f.box2RoyaltiesCents,
    f.box3OtherIncomeCents,
    f.box4FedWithheldCents,
    f.box5FishingBoatProceedsCents,
    f.box6MedicalHealthCarePaymentsCents,
    f.box6SubjectToSeTax ?? null,
    f.box8SubstitutePaymentsCents,
    f.subjectToSeTax,
  ]);

export const form1099MiscDedupKey = (f: Form1099Misc, scheduleCOwner: "primary" | "spouse" = "primary"): string =>
  JSON.stringify([
    form1099MiscFederalKey(f, scheduleCOwner),
    normState(f.state),
    f.stateWithheldCents ?? 0,
    sortedAdditionalStates(f.additionalStates),
  ]);

export const form1099IntTwinKey = (f: Form1099Int): string => form1099IntDedupKey({ ...f, owner: "primary" });
export const form1099DivTwinKey = (f: Form1099Div): string => form1099DivDedupKey({ ...f, owner: "primary" });
export const form1099RTwinKey = (f: Form1099R): string => form1099RDedupKey({ ...f, owner: "primary" });
export const form1099NecTwinKey = (f: Form1099Nec): string => form1099NecDedupKey({ ...f, owner: "primary" });
export const form1099MiscTwinKey = (f: Form1099Misc): string => form1099MiscDedupKey({ ...f, owner: "primary" }, "primary");

export const form3921DedupKey = (f: Form3921Record): string =>
  JSON.stringify([
    normalizeParty(f.corporation),
    canonicalIsoDate(f.dateGranted) ?? null,
    canonicalIsoDate(f.dateExercised) ?? null,
    f.exercisePricePerShareMicros,
    f.fmvPerShareAtExerciseMicros,
    f.sharesTransferred,
  ]);

const form3921IdentityKey = (f: Form3921Record): string =>
  JSON.stringify([
    normalizeParty(f.corporation),
    f.accountLast4?.trim().toLowerCase() ?? "",
    f.recipientName?.trim().toLowerCase() ?? "",
    f.ownerHint ?? "",
  ]);

export const form3921RecordKey = (f: Form3921Record): string =>
  JSON.stringify([form3921DedupKey(f), form3921IdentityKey(f), f.corrected === true]);

export const form3922DedupKey = (f: Form3922Record): string =>
  JSON.stringify([
    normalizeParty(f.corporation),
    f.dateGranted,
    f.datePurchased,
    f.fmvAtGrantMicros,
    f.fmvAtPurchaseMicros,
    f.purchasePricePerShareMicros,
    f.sharesTransferred,
    f.dateTitleTransferred,
  ]);

export const form1098DedupKey = (f: Form1098Record): string =>
  JSON.stringify([
    normalizeParty(f.lender),
    f.box1MortgageInterestCents,
    f.box2OutstandingPrincipalCents ?? 0,
    f.box5MortgageInsurancePremiumsCents ?? 0,
    f.box6PointsPaidCents,
    f.box10PropertyTaxesCents,
  ]);

const form1098IdentityKey = (f: Form1098Record): string =>
  JSON.stringify([
    normalizeParty(f.lender),
    f.accountLast4?.trim().toLowerCase() ?? "",
    f.recipientName?.trim().toLowerCase() ?? "",
    f.ownerHint ?? "",
  ]);

export const form1098RecordKey = (f: Form1098Record): string =>
  JSON.stringify([form1098DedupKey(f), form1098IdentityKey(f), f.corrected === true]);

export interface DedupeResult extends ExtractedInfoRecordLists {
  duplicatesDropped: number;
  summaryStateWithholdingEvents: SummaryStateWithholdingEvent[];
  ambiguityWarnings: Array<{ filename: string; message: string }>;
}

export function dedupeExtractedRecords(
  records: ReadonlyExtractedInfoRecordLists & {
    w2s: readonly W2[];
    form1099Ints: readonly Form1099Int[];
    form1099Divs: readonly Form1099Div[];
    scheduleCOwner?: "primary" | "spouse";
  },
  identities?: RecordIdentities,
  accountIds?: RecordAccountIds,
  nativeRecords?: NativeRecordSet,
  docIds?: RecordDocIds,
  recordOwners?: RecordOwners,
  summaryFlags?: RecordSummaryFlags,
  lifecycles?: RecordLifecycleLike,
  mergeLineage?: RecordMergeLineage,
  work?: CopySupersessionWork,
): DedupeResult {
  const effDocs = docIds ?? derivedDocIds(nativeRecords);
  const { form1099Rs: inputRs = [], form1099Necs: inputNecs = [], form1099Miscs: inputMiscs = [] } = records;
  const { form3921s: input3921s = [], form3922s: input3922s = [], form1098s: input1098s = [] } = records;
  const baseSupersession = { identities, docIds: effDocs, accountIds, recordOwners, lifecycles, summaryFlags, mergeLineage, work };
  const w2s = dedupeW2Records(records.w2s, identities, baseSupersession);
  const docSets: RecordDocIdSets = new WeakMap();
  const summaryStateWithholdingEvents: SummaryStateWithholdingEvent[] = [];
  const ambiguityWarnings: Array<{ filename: string; message: string }> = [];
  const payers = [...records.form1099Ints, ...records.form1099Divs, ...inputRs, ...inputNecs, ...inputMiscs];
  const args = [
    identities,
    accountIds,
    effDocs,
    recordOwners,
    summaryFlags,
    docSets,
    payers,
    summaryStateWithholdingEvents,
    lifecycles,
    ambiguityWarnings,
  ] as const;
  const exactInts = dedupeForm1099IntsWithSummary(records.form1099Ints, form1099IntDedupKey, ...args);
  const partialInts = dropPartialNativeInts(
    exactInts,
    nativeRecords,
    accountIds,
    identities,
    effDocs,
    recordOwners,
    docSets,
    lifecycles,
    ambiguityWarnings,
  );
  const form1099Ints = reconcileStateLocal(partialInts, form1099IntFederalKey, (f) => f.box17StateWithholdingCents, {
    ...baseSupersession,
    docIdSets: docSets,
    ownerOf: (f) => f.owner ?? "primary",
  });
  const exactDivs = dedupeForm1099DivsWithSummary(records.form1099Divs, form1099DivDedupKey, ...args);
  const partialDivs = dropPartialNativeDivs(
    exactDivs,
    nativeRecords,
    accountIds,
    identities,
    effDocs,
    recordOwners,
    docSets,
    lifecycles,
    ambiguityWarnings,
  );
  const form1099Divs = reconcileStateLocal(partialDivs, form1099DivFederalKey, (f) => f.box16StateWithholdingCents, {
    ...baseSupersession,
    docIdSets: docSets,
    ownerOf: (f) => f.owner ?? "primary",
  });
  const form1099Rs = reconcileStateLocal(
    dedupeBy(inputRs, form1099RDedupKey, identities),
    form1099RFederalKey,
    (f) => f.stateWithheldCents,
    { ...baseSupersession, ownerOf: (f) => f.owner ?? "primary" },
  );
  const form1099Necs = reconcileStateLocal(
    dedupeBy(inputNecs, form1099NecDedupKey, identities),
    form1099NecFederalKey,
    (f) => f.stateWithheldCents,
    { ...baseSupersession, ownerOf: (f) => f.owner },
  );
  const scheduleCOwner = records.scheduleCOwner ?? "primary";
  const form1099Miscs = reconcileStateLocal(
    dedupeBy(inputMiscs, (record) => form1099MiscDedupKey(record, scheduleCOwner), identities),
    (record) => form1099MiscFederalKey(record, scheduleCOwner),
    (f) => f.stateWithheldCents,
    { ...baseSupersession, ownerOf: (f) => miscOwner(f, { scheduleCOwner }) },
  );
  const form3921s = dedupeBy(input3921s, (f) => (identities?.has(f) ? form3921DedupKey(f) : form3921RecordKey(f)), identities);
  const form3922s = dedupeBy(input3922s, form3922DedupKey, identities);
  const form1098s = dedupeBy(input1098s, (f) => (identities?.has(f) ? form1098DedupKey(f) : form1098RecordKey(f)), identities);
  const info = dedupeInfoReturnRecords(records, identities, baseSupersession);
  const sumLen = (lists: readonly (readonly unknown[])[]) => lists.reduce((n, list) => n + list.length, 0);
  const duplicatesDropped =
    sumLen([records.w2s, records.form1099Ints, records.form1099Divs, inputRs, inputNecs, inputMiscs, input3921s, input3922s, input1098s]) -
    sumLen([w2s, form1099Ints, form1099Divs, form1099Rs, form1099Necs, form1099Miscs, form3921s, form3922s, form1098s]) +
    info.duplicatesDropped;
  return {
    w2s,
    form1099Ints,
    form1099Divs,
    form1099Rs,
    form1099Necs,
    form1099Miscs,
    form3921s,
    form3922s,
    form1098s,
    form1099Gs: info.form1099Gs,
    form1099Ks: info.form1099Ks,
    formW2Gs: info.formW2Gs,
    form1098Es: info.form1098Es,
    form1099Qs: info.form1099Qs,
    form1099SAs: info.form1099SAs,
    ssa1099s: info.ssa1099s,
    duplicatesDropped,
    summaryStateWithholdingEvents,
    ambiguityWarnings,
  };
}

export type { SourceFormat };

export interface StructuredSource {
  filename: string;
  documentIndex: number;
  format?: SourceFormat;
}
