import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { classifySingle } from "./compare-classify.js";
import {
  type ClassifiedDivergence,
  TAXSIM_TOLERANCE_DOLLARS,
  type TaxHarnessExpectation,
  type TaxsimClassifiedReport,
  type TaxsimComparison,
  type TaxsimDeltaCategory,
  type TaxsimDivergence,
  type TaxsimOutputRow,
} from "./compare-types.js";
import { TAXSIM_REQUIRED_OUTPUT_COLUMNS } from "./mapper.js";
import type { TaxsimVector } from "./vectors.js";

export {
  type ClassifiedDivergence,
  KNOWN_POST_2021_STATE_LAW_DELTAS,
  type Post2021LawDelta,
  STATE_DEFLATION_STATES,
  TAXSIM_AUTO_ITEMIZE_OR_DEDUCT_STATES,
  TAXSIM_LOW_INCOME_CREDIT_STATES,
  TAXSIM_TOLERANCE_DOLLARS,
  type TaxHarnessExpectation,
  type TaxsimClassifiedReport,
  type TaxsimComparison,
  type TaxsimDeltaCategory,
  type TaxsimDivergence,
  type TaxsimOutputRow,
} from "./compare-types.js";
export function parseTaxsimOutput(csv: string): { rows: TaxsimOutputRow[]; errors: string[] } {
  const errors: string[] = [];
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const header = (lines[0] ?? "").split(",").map((name) => name.trim());
  for (const column of TAXSIM_REQUIRED_OUTPUT_COLUMNS) {
    if (!header.includes(column)) errors.push(`missing TAXSIM output column ${column}`);
  }
  if (errors.length > 0) return { rows: [], errors };
  const hasV25 = header.includes("v25");
  const hasV43 = header.includes("v43");
  const hasQbid = header.includes("qbid");
  const rows: TaxsimOutputRow[] = [];
  lines.slice(1).forEach((line, index) => {
    const fields = line.split(",").map((value) => value.trim());
    if (fields.length !== header.length) {
      errors.push(`output row ${index + 1} has ${fields.length} fields, header has ${header.length}`);
      return;
    }
    const byName = Object.fromEntries(header.map((name, i) => [name, fields[i] ?? ""]));
    const numeric = (name: string): number => {
      const value = Number(byName[name]);
      if (byName[name] === "" || !Number.isFinite(value)) errors.push(`output row ${index + 1} ${name}=${byName[name]} is not numeric`);
      return value;
    };
    const row: TaxsimOutputRow = {
      taxsimid: numeric("taxsimid"),
      year: numeric("year"),
      state: numeric("state"),
      fiitax: numeric("fiitax"),
      siitax: numeric("siitax"),
      v10: numeric("v10"),
      v18: numeric("v18"),
    };
    if (hasV25) row.v25 = numeric("v25");
    if (hasV43) row.v43 = numeric("v43");
    if (hasQbid) row.qbid = numeric("qbid");
    rows.push(row);
  });
  return { rows, errors };
}

export function taxHarnessExpectation(taxsimid: number, result: TaxCalculationResult): TaxHarnessExpectation {
  const federal = result.federal;
  const fiitaxCents = sumSafeCents([
    federal.incomeTaxCents,
    federal.form6251?.amtCents ?? 0,
    federal.form8962?.excessAptcRepaymentCents ?? 0,
    federal.niitCents,
    federal.hsa?.additionalTaxesCents ?? 0,
    -federal.foreignTaxCreditCents,
    -(federal.form2441?.creditCents ?? 0),
    -(federal.individualBreaks?.form5695?.totalCreditCents ?? 0),
    -federal.childTaxCreditAndOdcCents,
    -(federal.form6251?.priorYearAmtCreditUsedCents ?? 0),
    -federal.additionalChildTaxCreditCents,
    -(federal.earnedIncomeCredit?.creditCents ?? 0),
    -(federal.form8962?.netPremiumTaxCreditCents ?? 0),
  ]);
  return {
    taxsimid,
    fiitax: fiitaxCents / 100,
    siitax: result.state.status === "calculated" ? result.state.totalTaxCents / 100 : null,
    v10: federal.agiCents / 100,
    v18: federal.taxableIncomeCents / 100,
    niit: federal.niitCents / 100,
    deductibleHalfSeTax: federal.deductibleHalfSeTaxCents / 100,
    qbid: federal.qbiDeductionCents / 100,
  };
}

export function compareTaxsim(
  outputs: readonly TaxsimOutputRow[],
  expectations: readonly TaxHarnessExpectation[],
  tolerance = TAXSIM_TOLERANCE_DOLLARS,
): TaxsimComparison {
  const byId = new Map(outputs.map((row) => [row.taxsimid, row]));
  const expectedIds = new Set(expectations.map((expectation) => expectation.taxsimid));
  const divergences: TaxsimDivergence[] = [];
  let compared = 0;
  const missing: number[] = [];
  for (const expectation of expectations) {
    const output = byId.get(expectation.taxsimid);
    if (!output) {
      missing.push(expectation.taxsimid);
      continue;
    }
    compared++;
    const pairs: [TaxsimDivergence["field"], number, number | null][] = [
      ["fiitax", expectation.fiitax, output.fiitax],
      ["siitax", expectation.siitax ?? 0, expectation.siitax === null ? null : output.siitax],
      ["v10", expectation.v10, output.v10],
      ["v18", expectation.v18, output.v18],
    ];
    if (expectation.qbid !== undefined && output.qbid !== undefined) pairs.push(["qbid", expectation.qbid, output.qbid]);
    for (const [field, taxharness, taxsim] of pairs) {
      if (taxsim === null) continue;
      const diff = taxsim - taxharness;
      if (Math.abs(diff) > tolerance) {
        divergences.push({ taxsimid: expectation.taxsimid, field, taxharness, taxsim, diff });
      }
    }
  }
  const unexpected = outputs.map((row) => row.taxsimid).filter((id) => !expectedIds.has(id));
  return { compared, divergences, missing, unexpected };
}

export function classifyTaxsimDivergences(
  divergences: readonly TaxsimDivergence[],
  vectors: readonly TaxsimVector[],
  outputs: readonly TaxsimOutputRow[],
  expectations: readonly TaxHarnessExpectation[],
): TaxsimClassifiedReport {
  const vectorById = new Map(vectors.map((vector) => [vector.taxsimid, vector]));
  const outputById = new Map(outputs.map((row) => [row.taxsimid, row]));
  const expectationById = new Map(expectations.map((item) => [item.taxsimid, item]));
  const byCategory: Record<TaxsimDeltaCategory, number> = {
    post_2021_law: 0,
    taxsim_2021_deflation: 0,
    taxsim_model_quirk: 0,
    unclassified: 0,
  };
  const byState: Record<string, { total: number; unclassified: number; maxAbsDiff: number }> = {};
  const classified: ClassifiedDivergence[] = [];
  const unclassified: ClassifiedDivergence[] = [];

  for (const divergence of divergences) {
    const item = classifySingle(
      divergence,
      vectorById.get(divergence.taxsimid),
      outputById.get(divergence.taxsimid),
      expectationById.get(divergence.taxsimid),
    );
    classified.push(item);
    byCategory[item.category]++;
    const entry = byState[item.state] ?? { total: 0, unclassified: 0, maxAbsDiff: 0 };
    entry.total++;
    if (item.category === "unclassified") {
      entry.unclassified++;
      unclassified.push(item);
    }
    entry.maxAbsDiff = Math.max(entry.maxAbsDiff, Math.abs(item.diff));
    byState[item.state] = entry;
  }

  return { totalDivergences: divergences.length, byCategory, byState, classified, unclassified };
}
