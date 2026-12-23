import { crossfootSales } from "./native-pdf-crossfoot.js";
import { type Detail, hasAmounts, matchesScope, type SaleRow, type Summary } from "./native-pdf-statement-scopes.js";

type Evidence = { pageIndex: number; detail: Detail } | { pageIndex: number; summary: Summary };
type Scope = Pick<SaleRow, "account" | "form8949Box" | "term" | "covered" | "source" | "reportedOn1099B">;

export const printedRowOf = (row: Evidence) => ("detail" in row ? row.detail : row.summary);
export const payerKey = (payer: string) => payer.replace(/\s+/g, " ").trim().toLowerCase();
const payerOf = (row: Evidence) => printedRowOf(row).payerOrEmployerName?.trim() || undefined;
const unique = (payers: readonly string[]) => [...new Map(payers.map((payer) => [payerKey(payer), payer])).values()];

function conserves(summary: Summary, details: readonly Detail[]) {
  return (
    summary.proceedsCents !== undefined &&
    summary.basisCents !== undefined &&
    details.length > 0 &&
    !crossfootSales(summary, details).issues.length
  );
}

export function planBrokerPayers(
  rows: readonly Evidence[],
  scopeOf: (row: Evidence) => Scope,
  warn: (pageIndex: number, message: string) => void,
) {
  const scopes = new Map(rows.map((row) => [row, scopeOf(row)]));
  const named = rows.flatMap((row) => {
    const payer = payerOf(row);
    return payer ? [{ row, payer }] : [];
  });
  const known = unique(named.map(({ payer }) => payer));
  const detailRows = rows.filter((row): row is Extract<Evidence, { detail: Detail }> => "detail" in row);
  const matches = (a: Evidence, b: Evidence) => {
    const left = scopes.get(a);
    const right = scopes.get(b);
    return left !== undefined && right !== undefined && matchesScope(left, right);
  };
  const namedSubtotalMatches = new Map<Evidence, boolean>();
  const detailsFor = (summary: Evidence, payer: string, includeUnknown: boolean) =>
    detailRows
      .filter((entry) => {
        const detailPayer = payerOf(entry);
        return (detailPayer ? payerKey(detailPayer) === payerKey(payer) : includeUnknown) && matches(summary, entry);
      })
      .map((entry) => entry.detail);
  const resolution = new Map<Evidence, string | null>();
  let lastPayer = known[0] ?? "";
  for (const row of rows) {
    const explicit = payerOf(row);
    if (explicit) lastPayer = explicit;
    if (explicit || known.length < 2) {
      resolution.set(row, explicit ?? known[0] ?? "");
      continue;
    }
    const scope = scopes.get(row);
    if (!scope) continue;
    const compatible = named.filter((candidate) => matches(row, candidate.row));
    const owners = scope.account ? compatible.filter((candidate) => scopes.get(candidate.row)?.account === scope.account) : [];
    const ownersNamed = unique(owners.map(({ payer }) => payer));
    const onPage = unique(compatible.filter((candidate) => candidate.row.pageIndex === row.pageIndex).map(({ payer }) => payer));
    const plausible = compatible.filter(
      (candidate) => "summary" in row !== "summary" in candidate.row && hasAmounts(printedRowOf(candidate.row)),
    );
    const competing = ownersNamed.length > 1;
    let resolved = ownersNamed.length === 1 ? ownersNamed[0] : undefined;
    if (!competing && !resolved && onPage.length === 1) resolved = onPage[0];
    if (!competing && !resolved) {
      const conserving = plausible.filter(({ row: candidate, payer }) => {
        if ("summary" in row) return conserves(row.summary, detailsFor(row, payer, false));
        if (!("summary" in candidate)) return false;
        if (!namedSubtotalMatches.has(candidate))
          namedSubtotalMatches.set(candidate, conserves(candidate.summary, detailsFor(candidate, payer, true)));
        return conserves(candidate.summary, [row.detail]) || namedSubtotalMatches.get(candidate) === true;
      });
      const proven = unique(conserving.map(({ payer }) => payer));
      if (proven.length === 1) resolved = proven[0];
    }
    if (!competing && !resolved && plausible.length === 0) {
      const local = unique(named.filter((candidate) => candidate.row.pageIndex === row.pageIndex).map(({ payer }) => payer));
      if (local.length < 2) resolved = local[0] ?? lastPayer;
    }
    if (resolved) {
      resolution.set(row, resolved);
      continue;
    }
    const overlapping = competing ? owners : plausible;
    const reason = competing ? "ambiguous broker payer for the reported account" : "ambiguous broker payer for a statement continuation";
    for (const pageIndex of new Set([row.pageIndex, ...overlapping.map((item) => item.row.pageIndex)])) warn(pageIndex, reason);
    resolution.set(
      row,
      overlapping.some((owner) => ("summary" in row || "summary" in owner.row) && hasAmounts(printedRowOf(owner.row))) ? null : "",
    );
  }
  return resolution;
}
