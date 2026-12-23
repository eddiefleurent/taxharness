import { createHash } from "node:crypto";
import { rollForward } from "../tax/carryover-ledger.js";
import { sumSafeCents } from "../tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../tax/core/schemas.js";
import { calculateReturn } from "../tax/engine.js";
import type { StoreResult } from "./fs-safe.js";

export const ROLLOVER_CATEGORIES = [
  "capital_loss",
  "wash_sale",
  "foreign_tax_credit",
  "pass_through_basis",
  "at_risk",
  "amt_credit",
  "foreign_housing",
  "other",
] as const;
type RolloverCategory = (typeof ROLLOVER_CATEGORIES)[number];

export interface RolloverRow {
  category: RolloverCategory;
  kind: string;
  amountCents: number;
  originYear?: number;
  source?: string;
  owner?: string;
}

export interface RolloverPreview {
  sourceYear: number;
  targetYear: number;
  rows: RolloverRow[];
  totals: Record<RolloverCategory, number>;
  warnings: string[];
  digest: string;
  seed: TaxReturnInputDraft;
}

const CATEGORY_OF: Record<string, RolloverCategory> = {
  shortTerm: "capital_loss",
  longTerm: "capital_loss",
  wash: "wash_sale",
  ftcPassive: "foreign_tax_credit",
  ftcGeneral: "foreign_tax_credit",
  ftcForeignBranch: "foreign_tax_credit",
  basis: "pass_through_basis",
  at_risk: "at_risk",
  amt: "amt_credit",
};

function compareRows(a: RolloverRow, b: RolloverRow): number {
  const key = (row: RolloverRow) =>
    [
      String(ROLLOVER_CATEGORIES.indexOf(row.category)).padStart(2, "0"),
      row.kind,
      row.owner ?? "",
      row.source ?? "",
      String(row.originYear ?? 0).padStart(4, "0"),
      String(row.amountCents).padStart(16, "0"),
    ].join("\u0001");
  const left = key(a);
  const right = key(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

export function rolloverDigest(rows: readonly RolloverRow[]): string {
  const canonical = rows.map((row) => [
    row.category,
    row.kind,
    row.amountCents,
    row.originYear ?? null,
    row.source ?? null,
    row.owner ?? null,
  ]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function rolloverPreview(parentInput: Record<string, unknown>): StoreResult<RolloverPreview> {
  const parsed = TaxReturnInputSchema.safeParse(parentInput);
  if (!parsed.success) return { ok: false, error: "The prior-year return is not complete enough to roll forward." };
  const result = calculateReturn(parsed.data);
  if (result.invariants.length > 0) return { ok: false, error: "The prior-year return has calculation invariant failures." };
  let seed: ReturnType<typeof rollForward>;
  try {
    seed = rollForward(result, parsed.data);
  } catch {
    return { ok: false, error: "The prior-year return cannot be rolled forward." };
  }
  const ledgerEntries = seed.carryoverLedger.entries.filter((entry) => entry.kind !== "form2555HousingDeduction");
  const rows: RolloverRow[] = ledgerEntries.map((entry) => {
    const row: RolloverRow = { category: CATEGORY_OF[entry.kind] ?? "other", kind: entry.kind, amountCents: entry.amountCents };
    if (entry.originYear !== undefined) row.originYear = entry.originYear;
    if (entry.source !== undefined) row.source = entry.source;
    return row;
  });
  for (const [index, person] of (result.federal.form2555?.people ?? []).entries()) {
    if (person.housingDeductionCarryforwardOutCents <= 0) continue;
    rows.push({
      category: "foreign_housing",
      kind: "form2555HousingDeduction",
      amountCents: person.housingDeductionCarryforwardOutCents,
      originYear: parsed.data.taxYear,
      owner: person.owner,
      source: `form2555:${index}`,
    });
  }
  rows.sort(compareRows);
  const totals: Record<RolloverCategory, number> = {
    capital_loss: 0,
    wash_sale: 0,
    foreign_tax_credit: 0,
    pass_through_basis: 0,
    at_risk: 0,
    amt_credit: 0,
    foreign_housing: 0,
    other: 0,
  };
  for (const category of ROLLOVER_CATEGORIES) {
    totals[category] = sumSafeCents(rows.filter((row) => row.category === category).map((row) => row.amountCents));
  }
  const warnings = [...seed.carryoverLedger.warnings];
  return {
    ok: true,
    value: {
      sourceYear: parsed.data.taxYear,
      targetYear: parsed.data.taxYear + 1,
      rows,
      totals,
      warnings,
      digest: rolloverDigest(rows),
      seed,
    },
  };
}
