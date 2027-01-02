import { form1040LineLabels } from "../../tax/core/index.js";
import type { buildCalculationReceipts } from "../../tax/index.js";

type ReceiptBundle = ReturnType<typeof buildCalculationReceipts>;

interface AliasTarget {
  receiptId: string;
  factId: string;
}

interface ReceiptAlias extends AliasTarget {
  requested: string;
  amountCents: number;
}

const NIIT: AliasTarget = { receiptId: "f1040.24", factId: "f8960.tax" };
const PENALTY: AliasTarget = { receiptId: "f1040.34_or_37", factId: "f2210.penalty" };
const QBI: AliasTarget = { receiptId: "f1040.15", factId: "f1040.qbi_deduction" };
const SCHEDULE_1A: AliasTarget = { receiptId: "f1040.15", factId: "f1040.schedule_1a_deductions" };
const NON_ITEMIZER_CHARITABLE: AliasTarget = { receiptId: "f1040.15", factId: "f1040.non_itemizer_charitable" };

const ALIASES: ReadonlyMap<string, AliasTarget> = new Map([
  ...["niit", "niitcents", "f8960", "form8960", "form 8960", "8960"].map((name) => [name, NIIT] as const),
  ...["38", "f1040.38", "f2210", "form2210", "form 2210", "2210", "estimatedtaxpenalty", "estimatedtaxpenaltycents"].map(
    (name) => [name, PENALTY] as const,
  ),
  ...["qbi", "qbideductioncents", "f8995", "form8995", "form 8995"].map((name) => [name, QBI] as const),
]);

function aliasTarget(selector: string, taxYear: number): AliasTarget | undefined {
  const named = ALIASES.get(selector);
  if (named) return named;
  const { qbi, scheduleOneA, nonItemizerCharitable } = form1040LineLabels(taxYear);
  const line = selector.startsWith("f1040.") ? selector.slice("f1040.".length) : selector;
  if (line === qbi) return QBI;
  if (line === scheduleOneA && taxYear >= 2025) return SCHEDULE_1A;
  return nonItemizerCharitable !== null && line === nonItemizerCharitable ? NON_ITEMIZER_CHARITABLE : undefined;
}

export function receiptAliasSelectors(taxYear: number): string[] {
  const { qbi, scheduleOneA, nonItemizerCharitable } = form1040LineLabels(taxYear);
  const lines = [qbi, ...(taxYear >= 2025 ? [scheduleOneA] : []), ...(nonItemizerCharitable !== null ? [nonItemizerCharitable] : [])];
  return [...ALIASES.keys(), ...lines.flatMap((line) => [line, `f1040.${line}`])];
}

export function resolveReceiptAlias(requested: string, selector: string, bundle: ReceiptBundle): ReceiptAlias | undefined {
  const target = aliasTarget(selector, bundle.taxYear);
  const receipt = bundle.receipts.find((entry) => entry.id === target?.receiptId);
  if (!target || !receipt) return undefined;
  const amountCents = receipt.inputs.find((item) => item.factId === target.factId)?.amountCents ?? 0;
  return { requested, ...target, amountCents };
}
