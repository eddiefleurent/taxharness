import type { RecordKind } from "../../pipeline/return-merge.js";
import type { PdfSource, RecordSources } from "../../pipeline/types.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { CapitalLot, Form1099Div, Form1099Int, TaxReturnInputDraft, UnreadPage, W2 } from "../../tax/core/schemas.js";
import { isW2Jurisdiction, warningReadinessPolicy } from "../../tax/index.js";
import type { CaseAuditSnapshot } from "../shared/api.js";
import { cleanNonNegativeCents } from "../shared/form-bounds.js";

export type RowGroup = "w2s" | "form1099Ints" | "form1099Divs" | "capitalLots";

const ID_PREFIX: Record<RowGroup, string> = { w2s: "w2", form1099Ints: "int", form1099Divs: "div", capitalLots: "lot" };

function nextId(input: TaxReturnInputDraft, group: RowGroup): string {
  const taken = new Set((input[group] ?? []).map((row) => row.id));
  let n = taken.size + 1;
  while (taken.has(`${ID_PREFIX[group]}-manual-${n}`)) n += 1;
  return `${ID_PREFIX[group]}-manual-${n}`;
}

function blankRow(input: TaxReturnInputDraft, group: RowGroup): W2 | Form1099Int | Form1099Div | CapitalLot {
  const id = nextId(input, group);
  if (group === "w2s") {
    return {
      id,
      owner: "primary",
      employer: "New W-2",
      box1WagesCents: 0,
      box2FedWithheldCents: 0,
      box3SsWagesCents: 0,
      box7SocialSecurityTipsCents: 0,
      socialSecurityTaxWithheldCents: 0,
      box6MedicareWithheldCents: 0,
      state: "",
      box16StateWagesCents: 0,
      box17StateWithheldCents: 0,
    };
  }
  if (group === "form1099Ints") {
    return {
      id,
      payer: "New 1099-INT",
      box1InterestCents: 0,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    };
  }
  if (group === "form1099Divs") {
    return {
      id,
      payer: "New 1099-DIV",
      box1aOrdinaryDividendsCents: 0,
      box1bQualifiedDividendsCents: 0,
      box2aCapitalGainDistCents: 0,
      box4FedWithheldCents: 0,
      section199aDividendsCents: 0,
      box7ForeignTaxPaidCents: 0,
      exemptInterestDividendsCents: 0,
      box13SpecifiedPrivateActivityBondInterestCents: 0,
      usTreasuryDividendCents: 0,
    };
  }
  return {
    id,
    source: "1099-b",
    broker: "Manual entry",
    description: "New lot",
    term: "short",
    covered: true,
    proceedsCents: 0,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
  };
}

export function addRow(input: TaxReturnInputDraft, group: RowGroup): TaxReturnInputDraft {
  return { ...input, [group]: [...(input[group] ?? []), blankRow(input, group)] };
}

export function deleteRow(input: TaxReturnInputDraft, group: RowGroup, index: number): TaxReturnInputDraft {
  const rows = (input[group] ?? []).filter((_, position) => position !== index);
  return { ...input, [group]: rows };
}

export function deleteRowSources(sources: RecordSources, group: RecordKind, index: number): RecordSources {
  if (!Number.isInteger(index) || index < 0) return sources;
  const groupSources = sources[group];
  if (!groupSources) return sources;
  const shifted: Partial<Record<number, PdfSource>> = {};
  for (const [rawKey, value] of Object.entries(groupSources)) {
    if (!value) continue;
    const position = Number(rawKey);
    if (!Number.isInteger(position) || position < 0 || position === index) continue;
    shifted[position > index ? position - 1 : position] = value;
  }
  return { ...sources, [group]: shifted };
}

type RowOf<G extends RowGroup> = NonNullable<TaxReturnInputDraft[G]>[number];

export function updateRowField<G extends RowGroup, K extends keyof RowOf<G>>(
  input: TaxReturnInputDraft,
  group: G,
  index: number,
  field: K,
  value: RowOf<G>[K] | null | undefined,
): TaxReturnInputDraft {
  const currentRows = input[group];
  if (!currentRows) return input;
  const rows: RowOf<G>[] = [...currentRows];
  const current = rows[index];
  if (!current || value === null) return input;
  const nextValue =
    group === "w2s" && field === "box7SocialSecurityTipsCents" && typeof value === "number" ? cleanNonNegativeCents(value) : value;
  if (nextValue === undefined) {
    if (!Object.hasOwn(current, field)) return input;
  } else if (Object.is(current[field], nextValue)) {
    return input;
  }
  const next: RowOf<G> = { ...current };
  if (nextValue === undefined) {
    Reflect.deleteProperty(next, field);
  } else {
    Reflect.set(next, field, nextValue);
  }
  rows[index] = next;
  return { ...input, [group]: rows };
}

export function resolveUnreadPage(input: TaxReturnInputDraft, index: number): TaxReturnInputDraft {
  const remaining = (input.unreadPages ?? []).filter((_, position) => position !== index);
  const { unreadPages: _dropped, ...rest } = input;
  return remaining.length > 0 ? { ...rest, unreadPages: remaining } : rest;
}

export function normalizeBox15State(text: string): string | null {
  const code = text.trim().toUpperCase();
  if (code === "") return "";
  return isW2Jurisdiction(code) ? code : null;
}

export function confirmW2Owner(input: TaxReturnInputDraft, index: number, owner: "primary" | "spouse"): TaxReturnInputDraft {
  const rows = [...(input.w2s ?? [])];
  const current = rows[index];
  if (!current) return input;
  rows[index] = { ...current, owner, ownerUncertain: false };
  return { ...input, w2s: rows };
}

function retagSpouseOwners<T>(rows: T[] | undefined, retag: (row: T) => T): T[] | undefined {
  if (!rows) return undefined;
  let changed = false;
  const next = rows.map((row) => {
    const retagged = retag(row);
    if (retagged !== row) changed = true;
    return retagged;
  });
  return changed ? next : rows;
}

export function correctSpouseOwnersToPrimary(input: TaxReturnInputDraft): TaxReturnInputDraft {
  const w2sChanged = input.w2s?.some((row) => row.owner === "spouse") ?? false;
  const w2s = w2sChanged
    ? input.w2s?.map((row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const, ownerUncertain: false } : row))
    : input.w2s;
  const ssaChanged = input.ssa1099s?.some((row) => row.recipient === "spouse") ?? false;
  const ssa1099s = ssaChanged
    ? input.ssa1099s?.map((row) => (row.recipient === "spouse" ? { ...row, recipient: "primary" as const } : row))
    : input.ssa1099s;
  const form1099Ints = retagSpouseOwners(input.form1099Ints, (row) =>
    row.owner === "spouse" ? { ...row, owner: "primary" as const } : row,
  );
  const form1099Divs = retagSpouseOwners(input.form1099Divs, (row) =>
    row.owner === "spouse" ? { ...row, owner: "primary" as const } : row,
  );
  const form1099Necs = retagSpouseOwners(input.form1099Necs, (row) =>
    row.owner === "spouse" ? { ...row, owner: "primary" as const } : row,
  );
  const form1099Miscs = retagSpouseOwners(input.form1099Miscs, (row) =>
    row.owner === "spouse" ? { ...row, owner: "primary" as const } : row,
  );
  const form1099Gs = retagSpouseOwners(input.form1099Gs, (row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const } : row));
  const form1099Ks = retagSpouseOwners(input.form1099Ks, (row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const } : row));
  const formW2Gs = retagSpouseOwners(input.formW2Gs, (row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const } : row));
  const capitalLots = retagSpouseOwners(input.capitalLots, (row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const } : row));
  const k1s = retagSpouseOwners(input.k1s, (row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const } : row));
  const scheduleK1s = retagSpouseOwners(input.scheduleK1s, (row) => (row.owner === "spouse" ? { ...row, owner: "primary" as const } : row));
  const scheduleCBusinesses = retagSpouseOwners(input.scheduleCBusinesses, (row) =>
    row.owner === "spouse" ? { ...row, owner: "primary" as const } : row,
  );
  const scheduleCOwner = input.scheduleCOwner === "spouse" ? "primary" : input.scheduleCOwner;
  const spouseScheduleCNetProfitCents = input.spouseScheduleCNetProfitCents ?? 0;
  const hasSpouseScheduleCScalar = spouseScheduleCNetProfitCents !== 0;
  const scheduleCNetProfitCents = hasSpouseScheduleCScalar
    ? sumSafeCents([input.scheduleCNetProfitCents ?? 0, spouseScheduleCNetProfitCents])
    : input.scheduleCNetProfitCents;
  const changed =
    w2sChanged ||
    ssaChanged ||
    form1099Ints !== input.form1099Ints ||
    form1099Divs !== input.form1099Divs ||
    form1099Necs !== input.form1099Necs ||
    form1099Miscs !== input.form1099Miscs ||
    form1099Gs !== input.form1099Gs ||
    form1099Ks !== input.form1099Ks ||
    formW2Gs !== input.formW2Gs ||
    capitalLots !== input.capitalLots ||
    k1s !== input.k1s ||
    scheduleK1s !== input.scheduleK1s ||
    scheduleCBusinesses !== input.scheduleCBusinesses ||
    scheduleCOwner !== input.scheduleCOwner ||
    hasSpouseScheduleCScalar;
  if (!changed) return input;
  return {
    ...input,
    ...(w2sChanged ? { w2s } : {}),
    ...(ssaChanged ? { ssa1099s } : {}),
    ...(form1099Ints !== input.form1099Ints ? { form1099Ints } : {}),
    ...(form1099Divs !== input.form1099Divs ? { form1099Divs } : {}),
    ...(form1099Necs !== input.form1099Necs ? { form1099Necs } : {}),
    ...(form1099Miscs !== input.form1099Miscs ? { form1099Miscs } : {}),
    ...(form1099Gs !== input.form1099Gs ? { form1099Gs } : {}),
    ...(form1099Ks !== input.form1099Ks ? { form1099Ks } : {}),
    ...(formW2Gs !== input.formW2Gs ? { formW2Gs } : {}),
    ...(capitalLots !== input.capitalLots ? { capitalLots } : {}),
    ...(k1s !== input.k1s ? { k1s } : {}),
    ...(scheduleK1s !== input.scheduleK1s ? { scheduleK1s } : {}),
    ...(scheduleCBusinesses !== input.scheduleCBusinesses ? { scheduleCBusinesses } : {}),
    ...(scheduleCOwner !== input.scheduleCOwner ? { scheduleCOwner } : {}),
    ...(hasSpouseScheduleCScalar ? { scheduleCNetProfitCents, spouseScheduleCNetProfitCents: 0 } : {}),
  };
}

export function confirmReviewedWarning(input: TaxReturnInputDraft, code: string): TaxReturnInputDraft {
  if (warningReadinessPolicy(code)?.disposition !== "confirmable") return input;
  const current = input.reviewedWarnings ?? [];
  const next = Array.from(new Set([...current, code]));
  if (next.length === current.length && next.every((item, index) => item === current[index])) return input;
  return { ...input, reviewedWarnings: next };
}

export function unconfirmReviewedWarning(input: TaxReturnInputDraft, code: string): TaxReturnInputDraft {
  const current = input.reviewedWarnings;
  if (!current || current.length === 0) return input;
  const next = Array.from(new Set(current.filter((item) => item !== code)));
  if (next.length === current.length && next.every((item, index) => item === current[index])) return input;
  if (next.length === 0) {
    const { reviewedWarnings: _dropped, ...rest } = input;
    return rest;
  }
  return { ...input, reviewedWarnings: next };
}

export function toggleReviewedWarning(input: TaxReturnInputDraft, code: string, confirmed: boolean): TaxReturnInputDraft {
  return confirmed ? confirmReviewedWarning(input, code) : unconfirmReviewedWarning(input, code);
}

const unreadKey = (page: UnreadPage): string => `${page.document}:${page.page}:${page.reason}`;

export function mapUnreadPagesForAudit(
  pages: readonly UnreadPage[],
  unreadDocs: Readonly<Record<string, number>> | undefined,
): UnreadPage[] {
  if (!unreadDocs) return [...pages];
  return pages.map((page) => {
    const originalDoc = unreadDocs[unreadKey(page)];
    return originalDoc === undefined ? page : { ...page, document: originalDoc };
  });
}

export function reconcileCaseAudit(
  input: TaxReturnInputDraft,
  audit: CaseAuditSnapshot,
  unreadDocs?: Readonly<Record<string, number>>,
): TaxReturnInputDraft {
  const seen = new Set<string>();
  for (const page of input.unreadPages ?? []) {
    const key = unreadKey(page);
    seen.add(key);
    const originalDoc = unreadDocs?.[key];
    if (originalDoc !== undefined) seen.add(unreadKey({ ...page, document: originalDoc }));
  }
  const restored = audit.unreadPages.filter((page) => !seen.has(unreadKey(page)));
  const unconfirmed = new Set(audit.ownerUnconfirmedW2Ids);
  const w2s = (input.w2s ?? []).map((row) => (unconfirmed.has(row.id) && !row.ownerUncertain ? { ...row, ownerUncertain: true } : row));
  const w2sChanged = w2s.some((row, position) => row !== (input.w2s ?? [])[position]);
  if (restored.length === 0 && !w2sChanged) return input;
  return {
    ...input,
    ...(w2sChanged ? { w2s } : {}),
    ...(restored.length > 0 ? { unreadPages: [...(input.unreadPages ?? []), ...restored] } : {}),
  };
}
