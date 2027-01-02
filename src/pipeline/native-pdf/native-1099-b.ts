import { type NormalizedPage, verifyStatementTotals } from "../../ai/index.js";
import type { CapitalLot } from "../../tax/core/schemas.js";
import type { W2OwnerHints } from "../types.js";
import { nativeIdentities, recipientOwner } from "./native-record-map.js";
import { reportedStates, withStateRows } from "./native-state-rows.js";

type Sale = ReturnType<typeof verifyStatementTotals>["kept"][number];
function saleLot(row: Sale, id: string, hints?: W2OwnerHints): CapitalLot {
  const detail = "detail" in row ? row.detail : undefined;
  const summary = "summary" in row ? row.summary : undefined;
  const sourceRow = detail ?? summary;
  const quantity = Number(detail?.quantity?.replaceAll(",", ""));
  const box = row.form8949Box;
  const owner = recipientOwner(row, hints) ?? (row.ownerHint === "joint" ? "joint" : undefined);
  const fedWithheldCents = sourceRow?.fedWithheldCents;
  const st = sourceRow ? reportedStates(sourceRow)[0] : undefined;
  const baseLot: CapitalLot = {
    id,
    ...(owner ? { owner } : {}),
    source: row.source ?? "1099-b",
    broker: row.payer || "Unknown broker",
    description: detail?.description ?? (detail ? "1099-B transaction" : "1099-B statement summary"),
    ...(row.account ? { accountId: `****${row.account}` } : {}),
    term: row.term === "long" ? "long" : "short",
    covered: row.covered ?? (row.source !== "crypto" && row.basisCents !== undefined),
    ...(row.reportedOn1099B === false || (box && /^[CFIL]$/.test(box)) ? { reportedOn1099B: false } : {}),
    ...(detail?.dateAcquired ? { dateAcquired: detail.dateAcquired.toUpperCase() } : {}),
    ...(detail?.dateSold ? { dateSold: detail.dateSold.toUpperCase() } : {}),
    ...(Number.isFinite(quantity) && quantity > 0 ? { quantity } : {}),
    proceedsCents: row.proceedsCents ?? 0,
    costBasisCents: row.basisCents ?? 0,
    washSaleDisallowedCents: row.washSaleCents ?? 0,
    ...(fedWithheldCents !== undefined && fedWithheldCents > 0 ? { box4FedWithheldCents: fedWithheldCents } : {}),
    ...(st?.state ? { state: st.state } : {}),
    ...(st?.stateTaxWithheldCents !== undefined && st.stateTaxWithheldCents > 0
      ? { box16StateWithholdingCents: st.stateTaxWithheldCents }
      : {}),
  };
  const lot: CapitalLot = sourceRow ? withStateRows(sourceRow, baseLot) : baseLot;
  nativeIdentities.set(lot, {
    ...(row.account ? { accountLast4: row.account } : {}),
    ...(row.corrected === true ? { corrected: true } : {}),
    ...(row.ownerHint ? { ownerHint: row.ownerHint } : {}),
    ...(row.recipientName ? { recipientName: row.recipientName } : {}),
  });
  return lot;
}

export function reconcileNativeBrokerSales(
  pages: readonly { pageIndex: number; page: NormalizedPage; statementOrder?: number }[],
  documentIndex: number,
  inheritAccounts = false,
  hints?: W2OwnerHints,
) {
  const { kept, mismatches, reasons, rounded, roundedRows, corroborated } = verifyStatementTotals(pages, undefined, inheritAccounts);
  const appliedSummaries = new Set<object>(kept.flatMap((row) => ("summary" in row ? [row.summary] : [])));
  return {
    mismatches,
    reasons,
    rounded,
    roundedRows,
    corroborated,
    appliedSummaries,
    kept: kept.map((row, index) => ({
      pageIndex: row.pageIndex,
      covered: row.covered,
      omittedCryptoCoverage: row.source === "crypto" && row.covered === undefined && !row.form8949Box && row.reportedOn1099B !== false,
      detail: "detail" in row ? row.detail : undefined,
      lot: saleLot(row, `native-sale-${documentIndex}-${row.pageIndex}-${index}`, hints),
      needsBasis: row.basisCents === undefined,
      needsTerm: row.term === "unknown",
    })),
  };
}
