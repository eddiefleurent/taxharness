import type { Form1098E, Form1099G, Form1099K, Form1099Sa, FormSSA1099, FormW2G, W2 } from "../tax/core/schemas.js";
import type { Form1099Q } from "../tax/core/schemas-forms.js";
import { normState, reconcileSameDocCopies, sortedAdditionalStates } from "./copy-supersession.js";
import { identityKey, normalizeParty } from "./multi-account-summary.js";
import type { RecordAccountIds, RecordDocIds, RecordLifecycleLike, RecordMergeLineage, RecordOwners } from "./types.js";

const partyOf = (name: string | undefined) => normalizeParty(name ?? "");

const form1099GFederalKey = (f: Form1099G): string =>
  JSON.stringify([
    partyOf(f.payerName),
    f.owner,
    f.box1UnemploymentCents,
    f.box2StateLocalRefundCents ?? 0,
    f.box3RefundYear ?? "",
    f.box4FederalWithholdingCents,
  ]);

export const form1099GDedupKey = (f: Form1099G): string =>
  JSON.stringify([form1099GFederalKey(f), f.box11StateWithholdingCents, normState(f.state), sortedAdditionalStates(f.additionalStates)]);

const form1099KFederalKey = (f: Form1099K): string =>
  JSON.stringify([partyOf(f.payerName), f.owner, f.box1aGrossAmountCents, f.box4FederalWithholdingCents, f.isPersonalOrNonBusiness]);

export const form1099KDedupKey = (f: Form1099K): string =>
  JSON.stringify([form1099KFederalKey(f), f.box8StateWithholdingCents, normState(f.state), sortedAdditionalStates(f.additionalStates)]);

const formW2GFederalKey = (f: FormW2G): string =>
  JSON.stringify([
    partyOf(f.payerName),
    f.owner,
    f.box1GrossWinningsCents,
    f.box2DateWon ?? "",
    f.box5Transaction ?? "",
    f.box4FederalWithholdingCents,
  ]);

export const formW2GDedupKey = (f: FormW2G): string =>
  JSON.stringify([formW2GFederalKey(f), f.box15StateWithholdingCents, normState(f.state), sortedAdditionalStates(f.additionalStates)]);

export const form1098EDedupKey = (f: Form1098E): string => JSON.stringify([partyOf(f.lenderName), f.owner, f.box1StudentLoanInterestCents]);

export const form1099QDedupKey = (f: Form1099Q): string =>
  JSON.stringify([
    partyOf(f.payerName),
    f.owner ?? "primary",
    f.accountType,
    f.box1GrossDistributionCents,
    f.box2EarningsCents,
    f.box3BasisCents,
    f.qualifiedEducationExpensesCents,
    f.educationCreditClaimedExpensesCents,
    f.penaltyExceptionAmountCents,
    f.rothRolloverCents,
    f.priorRothRolloverCents,
    f.beneficiaryIraContributionsCents ?? null,
    f.beneficiaryTaxableCompensationCents ?? null,
    f.beneficiaryAge ?? null,
    f.accountMaintainedAtLeast15Years ?? true,
    f.unseasonedRolloverCents ?? 0,
  ]);

export const form1099SaDedupKey = (f: Form1099Sa): string =>
  JSON.stringify([
    partyOf(f.payerName),
    f.owner,
    f.box1GrossDistributionCents,
    f.box2EarningsOnExcessCents,
    f.distributionCode ?? "",
    f.box4FmvOnDateOfDeathCents ?? null,
    f.accountType ?? "",
  ]);

export const formSsa1099DedupKey = (f: FormSSA1099): string =>
  JSON.stringify([f.recipient ?? "primary", f.box5NetBenefitsCents, f.box6FederalTaxWithheldCents]);

export const form1099GTwinKey = (f: Form1099G): string => form1099GDedupKey({ ...f, owner: "primary" });
export const form1099KTwinKey = (f: Form1099K): string => form1099KDedupKey({ ...f, owner: "primary" });
export const formW2GTwinKey = (f: FormW2G): string => formW2GDedupKey({ ...f, owner: "primary" });
export const form1098ETwinKey = (f: Form1098E): string => form1098EDedupKey({ ...f, owner: "primary" });
export const form1099QTwinKey = (f: Form1099Q): string => form1099QDedupKey({ ...f, owner: "primary" });
export const form1099SaTwinKey = (f: Form1099Sa): string => form1099SaDedupKey({ ...f, owner: "primary" });
export const formSsa1099TwinKey = (f: FormSSA1099): string => formSsa1099DedupKey({ ...f, recipient: "primary" });

export function dedupeBy<T extends object>(
  records: readonly T[] | undefined,
  keyOf: (r: T) => string,
  identities?: WeakMap<object, string>,
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const record of records ?? []) {
    const key = identityKey(identities?.get(record), keyOf(record));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(record);
  }
  return out;
}

interface InfoReturnLists {
  form1099Gs: Form1099G[];
  form1099Ks: Form1099K[];
  formW2Gs: FormW2G[];
  form1098Es: Form1098E[];
  form1099Qs: Form1099Q[];
  form1099SAs: Form1099Sa[];
  ssa1099s: FormSSA1099[];
  duplicatesDropped: number;
}

interface InfoReturnSupersessionContext {
  identities?: WeakMap<object, string>;
  docIds?: RecordDocIds;
  accountIds?: RecordAccountIds;
  recordOwners?: RecordOwners;
  lifecycles?: RecordLifecycleLike;
  mergeLineage?: RecordMergeLineage;
}

const reconcileInfoReturn = <T extends { state?: string | undefined; additionalStates?: W2["additionalStates"] }>(
  records: readonly T[],
  federalKeyOf: (record: T) => string,
  withheldOf: (record: T) => number | undefined,
  options: Parameters<typeof reconcileSameDocCopies<T>>[4],
): T[] =>
  reconcileSameDocCopies(
    records,
    federalKeyOf,
    (f) => ({ state: normState(f.state), stateWithheld: withheldOf(f) ?? 0, additionalStates: sortedAdditionalStates(f.additionalStates) }),
    (f) => ({ state: f.state ?? "", withheldCents: withheldOf(f) ?? 0, additionalStates: f.additionalStates }),
    options,
  );

export function dedupeInfoReturnRecords(
  records: {
    form1099Gs?: readonly Form1099G[];
    form1099Ks?: readonly Form1099K[];
    formW2Gs?: readonly FormW2G[];
    form1098Es?: readonly Form1098E[];
    form1099Qs?: readonly Form1099Q[];
    form1099SAs?: readonly Form1099Sa[];
    ssa1099s?: readonly FormSSA1099[];
  },
  identities?: WeakMap<object, string>,
  supersession?: InfoReturnSupersessionContext,
): InfoReturnLists {
  const context = { ...supersession, identities: supersession?.identities ?? identities };
  const form1099Gs = reconcileInfoReturn(
    dedupeBy(records.form1099Gs, form1099GDedupKey, identities),
    form1099GFederalKey,
    (f) => f.box11StateWithholdingCents,
    { ...context, ownerOf: (f) => f.owner },
  );
  const form1099Ks = reconcileInfoReturn(
    dedupeBy(records.form1099Ks, form1099KDedupKey, identities),
    form1099KFederalKey,
    (f) => f.box8StateWithholdingCents,
    { ...context, ownerOf: (f) => f.owner },
  );
  const formW2Gs = reconcileInfoReturn(
    dedupeBy(records.formW2Gs, formW2GDedupKey, identities),
    formW2GFederalKey,
    (f) => f.box15StateWithholdingCents,
    { ...context, ownerOf: (f) => f.owner },
  );
  const form1098Es = dedupeBy(records.form1098Es, form1098EDedupKey, identities);
  const form1099Qs = dedupeBy(records.form1099Qs, form1099QDedupKey, identities);
  const form1099SAs = dedupeBy(records.form1099SAs, form1099SaDedupKey, identities);
  const ssa1099s = dedupeBy(records.ssa1099s, formSsa1099DedupKey, identities);
  const input =
    (records.form1099Gs?.length ?? 0) +
    (records.form1099Ks?.length ?? 0) +
    (records.formW2Gs?.length ?? 0) +
    (records.form1098Es?.length ?? 0) +
    (records.form1099Qs?.length ?? 0) +
    (records.form1099SAs?.length ?? 0) +
    (records.ssa1099s?.length ?? 0);
  const output =
    form1099Gs.length + form1099Ks.length + formW2Gs.length + form1098Es.length + form1099Qs.length + form1099SAs.length + ssa1099s.length;
  return { form1099Gs, form1099Ks, formW2Gs, form1098Es, form1099Qs, form1099SAs, ssa1099s, duplicatesDropped: input - output };
}
