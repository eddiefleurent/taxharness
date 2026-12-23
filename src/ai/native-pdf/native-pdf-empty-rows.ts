import { accountOf } from "./native-pdf-lock.js";
import { contradictsZero, moneySignature, type NormalizedPage } from "./native-pdf-money.js";
import type { RECORD_ARRAY_KEYS } from "./native-pdf-schema.js";
import { overlapsLot } from "./native-pdf-verifier.js";

export type Rows = NonNullable<NormalizedPage[(typeof RECORD_ARRAY_KEYS)[number]]>[number][];
type RecordArrayKey = (typeof RECORD_ARRAY_KEYS)[number];

const STRIPPABLE_KEYS: readonly string[] = ["form1099Ints", "form1099Divs", "form1099BSummaries"];
const PLACEHOLDER_FIELDS: readonly string[] = [
  "payerOrEmployerName",
  "accountLast4",
  "copyLabel",
  "ownerHint",
  "label",
  "term",
  "covered",
  "form8949Box",
  "isSummary",
];

export function accountCompatible(l: Rows[number], r: Rows[number]): boolean {
  const a = accountOf(l);
  const b = accountOf(r);
  return !a || !b || a === b;
}

function isPlaceholder(row: object): boolean {
  return Object.entries(row).every(
    ([field, value]) =>
      value == null ||
      value === false ||
      ((field.endsWith("Cents") || field.endsWith("Micros")) && value === 0) ||
      (field === "states" && Array.isArray(value) && !value.length) ||
      PLACEHOLDER_FIELDS.includes(field),
  );
}

type LotRow = NonNullable<NormalizedPage["capitalLots"]>[number];
type SummaryRow = NonNullable<NormalizedPage["form1099BSummaries"]>[number];

function hasNonZeroAmount(row: object): boolean {
  return Object.entries(row).some(
    ([field, value]) => (field.endsWith("Cents") || field.endsWith("Micros")) && typeof value === "number" && value !== 0,
  );
}

function contestedByLot(row: SummaryRow, lots: readonly LotRow[]): boolean {
  return lots.some((lot) => overlapsLot(row, lot));
}

function maxMatch(left: Rows, right: Rows): number {
  const owner = new Map<number, number>();
  const tryAssign = (l: number, seen: Set<number>): boolean => {
    for (let r = 0; r < right.length; r++) {
      const leftRow = left[l];
      const rightRow = right[r];
      if (
        seen.has(r) ||
        !leftRow ||
        !rightRow ||
        moneySignature(rightRow) !== moneySignature(leftRow) ||
        !accountCompatible(leftRow, rightRow)
      ) {
        continue;
      }
      seen.add(r);
      const holder = owner.get(r);
      if (holder === undefined || tryAssign(holder, seen)) {
        owner.set(r, l);
        return true;
      }
    }
    return false;
  };
  let matched = 0;
  for (let l = 0; l < left.length; l++) {
    if (tryAssign(l, new Set())) matched++;
  }
  return matched;
}

export function retained(key: RecordArrayKey, page: NormalizedPage, other: NormalizedPage) {
  const rows: Rows = page[key] ?? [];
  const peers: Rows = other[key] ?? [];
  if (rows.length <= peers.length || !STRIPPABLE_KEYS.includes(key)) return { rows };
  const indices = rows.map((_, i) => i);
  const placeholders = new Set(
    indices.filter((i) => {
      const row = rows[i];
      return row !== undefined && isPlaceholder(row);
    }),
  );
  const substantive = rows.filter((_, i) => !placeholders.has(i));
  const full = maxMatch(substantive, peers);
  const possiblyOpen = peers.filter(
    (_, r) =>
      maxMatch(
        substantive,
        peers.filter((_, j) => j !== r),
      ) === full,
  );
  const contradicts = (row: Rows[number], peer: Rows[number]) => accountCompatible(row, peer) && contradictsZero(row, peer);
  const sameAccount = (row: Rows[number], peer: Rows[number]) => !!accountOf(row) && accountOf(row) === accountOf(peer);
  const lots =
    key === "form1099BSummaries"
      ? [...(page.capitalLots ?? []), ...(other.capitalLots ?? [])].filter((lot) => !lot.voided && hasNonZeroAmount(lot))
      : [];
  const kept = indices.filter((i) => {
    const row = rows[i];
    if (!row) return false;
    if (!placeholders.has(i)) return true;
    const summary = page.form1099BSummaries?.[i];
    if (lots.length && summary && contestedByLot(summary, lots)) return true;
    return possiblyOpen.some((peer) => contradicts(row, peer)) || peers.some((peer) => sameAccount(row, peer) && contradicts(row, peer));
  });
  if (kept.length < peers.length) return { rows };
  return { rows: rows.filter((_, i) => kept.includes(i)), indices: kept };
}
