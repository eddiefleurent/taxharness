import { verifyStatementTotals } from "../../src/ai/native-pdf/native-pdf-statement.ts";

export function run({ pages, deferred, inherit }) {
  const r = verifyStatementTotals(pages, new Set(deferred), inherit);
  const sorted = values => [...values].sort();
  return {
    identities: r.kept.map(row => ["ownerHint", "recipientName"].filter(k => Object.hasOwn(row, k))),
    sales: r.kept.map(row => [row.pageIndex, row.detail ? "detail" : "summary", row.account, row.term, row.covered ?? null,
      row.reportedOn1099B ?? null, row.source ?? null, row.form8949Box ?? null, row.corrected ?? null]),
    verified: sorted(r.verifiedPages), conflicts: sorted(r.mismatches), rounded: sorted(r.rounded),
    confirmed: sorted(r.corroborated), roundedRows: r.roundedRows.size,
    reasons: Object.fromEntries([...r.reasons].map(([i, fields]) => [i, sorted(fields)])),
  };
}
