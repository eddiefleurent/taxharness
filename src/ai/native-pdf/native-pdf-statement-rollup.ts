import { sumSafeCents } from "../../tax/core/money.js";
import { crossfootSales, partitionsConserve } from "./native-pdf-crossfoot.js";
import {
  amountKeys,
  type DetailRow,
  differingAmounts,
  hasAmounts,
  matchesScope,
  preferPrecise,
  printedEvidence,
  type SaleAmounts,
  type SummaryRow,
} from "./native-pdf-statement-scopes.js";

export function verifySummaryRollup(
  parent: SummaryRow,
  children: SummaryRow[],
  details: readonly DetailRow[],
  copies: ReadonlyMap<SummaryRow, SummaryRow>,
) {
  const buckets = children.map((printed) => {
    const child = preferPrecise(printed, copies);
    const rows = details.filter((detail) => matchesScope(child, detail));
    const preciseRows =
      child.summary.wholeDollar === true &&
      rows.length > 0 &&
      child.proceedsCents !== undefined &&
      child.basisCents !== undefined &&
      rows.every((row) => !child.account || child.account === row.account) &&
      crossfootSales(child.summary, rows).issues.length === 0;
    const amounts: SaleAmounts = {};
    for (const key of amountKeys) {
      if (!preciseRows && child[key] !== undefined) {
        amounts[key] = child[key];
        continue;
      }
      const canSum = rows.length > 0 && (key === "washSaleCents" || rows.every((row) => row[key] !== undefined));
      amounts[key] = canSum ? sumSafeCents(rows.map((row) => row[key] ?? 0)) : undefined;
    }
    return { ...amounts, wholeDollar: !preciseRows && child.summary.wholeDollar === true };
  });
  const { issues, rounding }: ReturnType<typeof crossfootSales> = hasAmounts(parent)
    ? crossfootSales({ ...parent.summary, rowCount: undefined }, buckets, false)
    : { issues: [], rounding: [] };
  if (partitionsConserve([printedEvidence(parent)], buckets)) {
    issues.length = 0;
    rounding.length = 0;
    const differences = differingAmounts(parent, buckets);
    if (differences.length) {
      if (parent.summary.wholeDollar) rounding.push(...differences);
      else issues.push("precise subtotal cannot be allocated to rounded buckets");
    }
  }
  if ((parent.washSaleCents ?? 0) !== 0 && buckets.some((bucket) => bucket.washSaleCents === undefined)) issues.push("unknown washSale");
  if (children.some((child, index) => children.slice(index + 1).some((other) => matchesScope(child, other))))
    issues.push("overlapping subtotal scopes");
  return { children, issues, rounding };
}
