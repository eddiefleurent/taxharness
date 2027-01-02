import { sumSafeCents } from "../tax/core/money.js";
import type { W2 } from "../tax/core/schemas.js";
import {
  type CopySupersessionOptions,
  type CopySupersessionWork,
  mergeAdditionalStates,
  mergeSameDocDisjointStates,
  normState,
  sortedAdditionalStates,
  stateLocalWeight,
  supersedeSameDocCopies,
} from "./copy-supersession.js";
import { identityKey, normalizeParty } from "./multi-account-summary.js";
import type { RecordIdentities } from "./types.js";

const sortedBox12 = (box12: W2["box12"]) =>
  (box12 ?? []).map((e) => [e.code.trim().toUpperCase(), e.amountCents] as const).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
const sortedBox14 = (box14: W2["box14Items"]) =>
  (box14 ?? []).map((e) => [e.code.trim().toUpperCase(), e.amountCents] as const).sort((a, b) => a[0].localeCompare(b[0]) || a[1] - b[1]);
const normalizedBox13 = (box13: W2["box13"]) => [
  Boolean(box13?.statutoryEmployee),
  Boolean(box13?.retirementPlan),
  Boolean(box13?.thirdPartySickPay),
];

const w2FederalKey = (w: W2): string =>
  JSON.stringify([
    normalizeParty(w.employer),
    w.owner,
    w.box1WagesCents,
    w.box2FedWithheldCents,
    w.box3SsWagesCents,
    w.box7SocialSecurityTipsCents ?? 0,
    w.socialSecurityTaxWithheldCents,
    w.box5MedicareWagesCents ?? null,
    w.box6MedicareWithheldCents,
    w.box10DependentCareBenefitsCents ?? 0,
    sortedBox12(w.box12),
    normalizedBox13(w.box13),
    w.box14NyPretaxCents ?? null,
    sortedBox14(w.box14Items),
    w.qualifiedOvertimeCents ?? 0,
    w.rrtaCompensationCents ?? 0,
    w.rrtaTier1TaxCents ?? 0,
    w.rrtaAdditionalMedicareWithheldCents ?? 0,
    w.dependentCareBenefitsIncludedInBox1Cents ?? 0,
  ]);

const w2StateLocal = (w: W2) => ({
  state: normState(w.state),
  stateWages: w.box16StateWagesCents,
  stateWithheld: w.box17StateWithheldCents,
  additionalStates: sortedAdditionalStates(w.additionalStates),
  locals: [
    w.box19NycWithheldCents ?? 0,
    w.box19YonkersWithheldCents ?? 0,
    comparableLocalAmount(w),
    w.unallocatedLocalWithheldCents ?? 0,
    w.box18LocalWagesCents ?? 0,
  ],
  locality: (w.box20LocalityName ?? "").trim().toUpperCase(),
});

const w2Source = (w: W2) => ({
  state: w.state,
  withheldCents: w.box17StateWithheldCents,
  incomeCents: w.box16StateWagesCents,
  additionalStates: w.additionalStates,
});

const nonZero = (a: number | undefined, b: number | undefined): number | undefined => (a ? a : b);

function localRows(w: W2) {
  if (w.localWithholdingRows) return w.localWithholdingRows;
  if (!w.box19LocalWithheldCents) return [];
  return [
    {
      state: w.state,
      locality: w.box20LocalityName?.trim().toLowerCase() ?? "",
      withheldCents: w.box19LocalWithheldCents,
      wagesCents: w.box18LocalWagesCents,
    },
  ];
}

function comparableLocalAmount(w: W2): number {
  const rows = localRows(w);
  const first = rows[0]?.withheldCents;
  return first !== undefined && rows.every((row) => row.withheldCents === first) ? first : (w.box19LocalWithheldCents ?? 0);
}

function mergeLocalRows(primary: W2, secondary: W2) {
  const rows = [...localRows(primary)];
  const remaining = [...rows];
  for (const row of localRows(secondary)) {
    const index = remaining.findIndex((item) => item.locality === row.locality && item.withheldCents === row.withheldCents);
    if (index < 0) rows.push(row);
    else remaining.splice(index, 1);
  }
  if (!rows.length) return {};
  return {
    localWithholdingRows: rows,
    box19LocalWithheldCents: sumSafeCents(rows.map((row) => row.withheldCents)),
    box20LocalityName: rows.length === 1 ? (primary.box20LocalityName ?? secondary.box20LocalityName) : undefined,
    box18LocalWagesCents: rows.length === 1 ? rows[0]?.wagesCents : undefined,
  };
}

function mergeW2States(first: W2, second: W2): W2 {
  const weight = (w: W2): number => stateLocalWeight(w2StateLocal(w));
  const [primary, secondary] = weight(second) > weight(first) ? [second, first] : [first, second];
  const merged = mergeAdditionalStates(w2Source(primary), w2Source(secondary));
  const mergedLocals = mergeLocalRows(primary, secondary);
  const localWages = nonZero(primary.box18LocalWagesCents, secondary.box18LocalWagesCents);
  const localityName = primary.box20LocalityName || secondary.box20LocalityName;
  return {
    ...primary,
    additionalStates: merged,
    box19NycWithheldCents: nonZero(primary.box19NycWithheldCents, secondary.box19NycWithheldCents),
    box19YonkersWithheldCents: nonZero(primary.box19YonkersWithheldCents, secondary.box19YonkersWithheldCents),
    ...mergedLocals,
    ...(!("box18LocalWagesCents" in mergedLocals) && localWages != null ? { box18LocalWagesCents: localWages } : {}),
    ...(!("box20LocalityName" in mergedLocals) && localityName ? { box20LocalityName: localityName } : {}),
    unallocatedLocalWithheldCents: nonZero(primary.unallocatedLocalWithheldCents, secondary.unallocatedLocalWithheldCents),
  };
}

export const w2DedupKey = (w: W2): string =>
  JSON.stringify([
    w2FederalKey(w),
    localRows(w),
    w.box18LocalWagesCents ?? 0,
    (w.box20LocalityName ?? "").trim().toUpperCase(),
    w.box19NycWithheldCents ?? null,
    w.box19YonkersWithheldCents ?? null,
    normState(w.state),
    w.box16StateWagesCents,
    w.box17StateWithheldCents,
    w.box19LocalWithheldCents ?? 0,
    w.unallocatedLocalWithheldCents ?? 0,
    sortedAdditionalStates(w.additionalStates),
  ]);

export const w2TwinKey = (w: W2): string => w2DedupKey({ ...w, owner: "primary" });

function dedupeW2Exact(records: readonly W2[], identities?: RecordIdentities, work?: CopySupersessionWork): W2[] {
  const at = new Map<string, number>();
  const out: W2[] = [];
  for (const record of records) {
    if (work) work.entriesIndexed += 1;
    const key = identityKey(identities?.get(record), w2DedupKey(record));
    const existing = at.get(key);
    if (existing === undefined) {
      at.set(key, out.length);
      out.push(record);
    } else if (out[existing]?.ownerUncertain && !record.ownerUncertain) {
      out[existing] = record;
    }
  }
  return out;
}

export function dedupeW2Records(
  records: readonly W2[],
  identities: RecordIdentities | undefined,
  options: CopySupersessionOptions<W2>,
): W2[] {
  const w2Options = { ...options, ownerOf: (w: W2) => w.owner };
  return mergeSameDocDisjointStates(
    supersedeSameDocCopies(dedupeW2Exact(records, identities, options.work), w2FederalKey, w2StateLocal, w2Options),
    w2FederalKey,
    w2StateLocal,
    mergeW2States,
    w2Options,
  );
}
