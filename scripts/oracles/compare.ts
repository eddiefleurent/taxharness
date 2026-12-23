import { z } from "zod";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { TAXSIM_TOLERANCE_DOLLARS, type TaxsimOutputRow } from "../taxsim/compare.js";
import { stateRichPolicyEngineDivergence } from "./divergences.js";
import type { OracleIdentity } from "./mapper.js";

export interface OracleStratum {
  filingStatus: string;
  state: string;
  taxYear: number;
  profile: string;
}

const dollars = z
  .number()
  .finite()
  .refine((value) => Number.isSafeInteger(Math.round(value * 100)));
const externalRow = z.object({
  taxsimid: z.number().int().positive(),
  year: z.number().int(),
  state: z.number().int().min(0).max(51),
  fiitax: dollars,
  siitax: dollars,
  eitc: dollars.optional(),
});
export type ExternalOutputRow = z.infer<typeof externalRow>;

export function parseExternalOutput(input: string): ExternalOutputRow[] {
  const value = input.trim().replace(/^\uFEFF/, "");
  if (value.startsWith("[")) return z.array(externalRow).parse(JSON.parse(value));

  const [first = "", ...lines] = value.split(/\r?\n/).filter((line) => line.trim());
  const header = first.split(",").map((name) => name.trim());
  const required = ["taxsimid", "year", "state", "fiitax", "siitax"];
  if (new Set(header).size !== header.length || required.some((name) => !header.includes(name))) {
    throw new Error("Invalid external oracle CSV header");
  }
  return lines.map((line, index) => {
    const fields = line.split(",").map((field) => field.trim());
    if (fields.length !== header.length) throw new Error(`Invalid external oracle CSV row ${index + 2}`);
    const record = Object.fromEntries(header.map((name, column) => [name, fields[column] || NaN]));
    return externalRow.parse(Object.fromEntries(Object.entries(record).map(([name, field]) => [name, Number(field)])));
  });
}

export interface TaxHarnessAmounts {
  fiitax: number;
  siitax: number | null;
  eitc: number;
  stateScopeGap?: string;
  alPriorYearSeTaxWarning?: boolean;
}

export function normalizeTaxHarness(result: TaxCalculationResult): TaxHarnessAmounts {
  const { federal, state } = result;
  const uncalculatedTax = state.warnings.find(({ code }) => code === "NH_INTEREST_DIVIDENDS_TAX" || code === "WA_CAPITAL_GAINS_EXCISE_TAX");
  const alPriorYearSeTaxWarning = state.warnings.some(({ code }) => code === "AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX");
  return {
    fiitax:
      sumSafeCents([
        federal.totalTaxCents,
        -federal.seTaxCents,
        -federal.additionalMedicareTaxCents,
        -federal.additionalChildTaxCreditCents,
        -federal.earnedIncomeCreditCents,
      ]) / 100,
    siitax: state.status === "coming_soon" ? null : sumSafeCents([state.totalTaxCents, -(state.refundableCreditsCents ?? 0)]) / 100,
    eitc: federal.earnedIncomeCreditCents / 100,
    stateScopeGap: uncalculatedTax?.message,
    alPriorYearSeTaxWarning,
  };
}

export type TriangulationCategory = "taxharness_outlier" | "oracle_disagreement" | "all_agree" | "known_scope_gap" | "inconclusive";

interface Evidence {
  taxharness: number;
  taxsim: number;
  external_oracle: number;
}

function delta(left: number, right: number): number {
  return (Math.round(left * 100) - Math.round(right * 100)) / 100;
}

export function classifyTriangulation(evidence: Evidence, tolerance = TAXSIM_TOLERANCE_DOLLARS, scopeGap?: string): TriangulationCategory {
  if (scopeGap) return "known_scope_gap";
  const matchesTaxsim = Math.abs(delta(evidence.taxharness, evidence.taxsim)) <= tolerance;
  const matchesExternal = Math.abs(delta(evidence.taxharness, evidence.external_oracle)) <= tolerance;
  const oraclesAgree = Math.abs(delta(evidence.taxsim, evidence.external_oracle)) <= tolerance;
  if (oraclesAgree && matchesTaxsim && matchesExternal) return "all_agree";
  if (oraclesAgree && !matchesTaxsim && !matchesExternal) return "taxharness_outlier";
  if (!oraclesAgree && matchesTaxsim !== matchesExternal) return "oracle_disagreement";
  return "inconclusive";
}

export type OracleCase = OracleIdentity & { stratum: OracleStratum } & ({ taxharness: TaxHarnessAmounts } | { scopeGap: string });

export interface Comparison {
  taxsimid: number;
  stratum: OracleStratum;
  field: "fiitax" | "siitax" | "return";
  taxharness?: number;
  taxsim?: number;
  external_oracle?: number;
  externalDelta?: number;
  withinTolerance?: boolean;
  category?: TriangulationCategory;
  reason?: string;
}

function indexRows<T extends OracleIdentity>(source: string, rows: readonly T[], cases: ReadonlyMap<number, OracleIdentity>) {
  const indexed = new Map<number, T>();
  const unexpected: number[] = [];
  for (const row of rows) {
    if (indexed.has(row.taxsimid)) throw new Error(`${source} duplicate taxsimid ${row.taxsimid}`);
    const entry = cases.get(row.taxsimid);
    if (!entry) unexpected.push(row.taxsimid);
    else if (entry.year !== row.year || entry.state !== row.state) {
      throw new Error(`${source} year or state mismatch for taxsimid ${row.taxsimid}`);
    }
    indexed.set(row.taxsimid, row);
  }
  return { indexed, unexpected };
}

function differsOnlyByEitc(taxharness: number, oracle: number, credit: number | undefined, tolerance: number) {
  return (
    credit !== undefined &&
    credit > 0 &&
    Math.abs(delta(taxharness, oracle)) > tolerance &&
    Math.abs(delta(taxharness, oracle + credit)) <= tolerance
  );
}

export function compareOracles(
  cases: readonly OracleCase[],
  externalRows: readonly ExternalOutputRow[],
  taxsimRows?: readonly TaxsimOutputRow[],
  tolerance = TAXSIM_TOLERANCE_DOLLARS,
) {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error("Tolerance must be non-negative and finite");
  const byId = new Map(cases.map((entry) => [entry.taxsimid, entry]));
  const external = indexRows("PolicyEngine", externalRows, byId);
  const taxsim = taxsimRows && indexRows("TAXSIM", taxsimRows, byId);
  const comparisons: Comparison[] = [];
  const missingExternal: number[] = [];
  const missingTaxsim: number[] = [];
  const byCategory: Record<TriangulationCategory, number> = {
    taxharness_outlier: 0,
    oracle_disagreement: 0,
    all_agree: 0,
    known_scope_gap: 0,
    inconclusive: 0,
  };

  const record = (comparison: Comparison) => {
    comparisons.push(comparison);
    if (comparison.category) byCategory[comparison.category]++;
  };

  for (const entry of cases) {
    const { taxsimid, stratum } = entry;
    if ("scopeGap" in entry) {
      record({ taxsimid, stratum, field: "return", category: "known_scope_gap", reason: entry.scopeGap });
      continue;
    }
    const pe = external.indexed.get(taxsimid);
    const ts = taxsim?.indexed.get(taxsimid);
    if (!pe) missingExternal.push(taxsimid);
    if (taxsim && !ts) missingTaxsim.push(taxsimid);
    if (!pe) continue;

    for (const field of ["fiitax", "siitax"] as const) {
      const taxharness = entry.taxharness[field];
      const external_oracle = pe[field];
      const taxsimValue = ts?.[field];
      if (taxharness === null) {
        record({
          taxsimid,
          stratum,
          field,
          external_oracle,
          taxsim: taxsimValue,
          category: "known_scope_gap",
          reason: "TaxHarness has no liability calculation for this state",
        });
        continue;
      }
      const externalDelta = delta(external_oracle, taxharness);
      let reason = field === "siitax" ? entry.taxharness.stateScopeGap : undefined;
      if (field === "fiitax" && entry.taxharness.eitc === 0) {
        const externalEitc = differsOnlyByEitc(taxharness, external_oracle, pe.eitc, tolerance);
        const taxsimEitc = ts ? differsOnlyByEitc(taxharness, ts.fiitax, ts.v25, tolerance) : false;
        const externalExplained = externalEitc || Math.abs(externalDelta) <= tolerance;
        const taxsimExplained = !ts || taxsimEitc || Math.abs(delta(taxharness, ts.fiitax)) <= tolerance;
        if ((externalEitc || taxsimEitc) && externalExplained && taxsimExplained) {
          reason = "Oracle automatically claims EITC without TaxHarness eligibility inputs";
        }
      } else if (field === "siitax" && !reason && entry.taxharness.eitc === 0) {
        const oracleClaimedEitc = (pe.eitc ?? 0) > 0 || (ts?.v25 ?? 0) > 0;
        const externalLower = external_oracle < taxharness - tolerance;
        const taxsimLower = taxsimValue !== undefined && taxsimValue < taxharness - tolerance;
        if (oracleClaimedEitc && (externalLower || taxsimLower)) {
          reason = "Oracle automatically claims federal/state EITC without TaxHarness eligibility inputs";
        } else if (
          stratum.state === "DC" &&
          stratum.taxYear >= 2022 &&
          stratum.profile === "low_income" &&
          externalLower &&
          (taxsimValue === undefined || taxsimLower)
        ) {
          reason =
            "Oracle automatically claims DC independent childless EITC (DC Code § 47-1806.04(f)) without TaxHarness eligibility inputs";
        }
      }
      if (field === "siitax" && !reason && stratum.state === "CO" && stratum.taxYear === 2023) {
        const taborAmount = stratum.filingStatus === "mfj" ? 1600 : 800;
        const externalMatchesTabor = Math.abs(delta(taxharness, external_oracle + taborAmount)) <= tolerance;
        const taxsimMatchesTabor = taxsimValue === undefined || Math.abs(delta(taxharness, taxsimValue + taborAmount)) <= tolerance;
        if (externalMatchesTabor && taxsimMatchesTabor) {
          reason =
            "Oracle includes one-time 2023 Colorado TABOR refund ($800/$1,600) requiring eligibility inputs not modeled by TaxHarness";
        }
      }
      if (field === "siitax" && !reason && stratum.state === "ME" && stratum.taxYear === 2025) {
        const rebateAmount = stratum.filingStatus === "mfj" ? 600 : 300;
        const externalMatchesRebate = Math.abs(delta(taxharness, external_oracle + rebateAmount)) <= tolerance;
        const taxsimMatches = taxsimValue === undefined || Math.abs(delta(taxharness, taxsimValue)) <= tolerance;
        if (externalMatchesRebate && taxsimMatches) {
          reason =
            "PolicyEngine applies Maine's $300/$600 affordability payment rebate (me_income_tax_rebate_adjustment) in TY2025; statute applies to TY2026-2027";
        }
      }
      if (
        field === "siitax" &&
        !reason &&
        stratum.state === "AL" &&
        entry.taxharness.alPriorYearSeTaxWarning &&
        external_oracle < taxharness - tolerance
      ) {
        reason =
          "PolicyEngine deducts current-year SE tax on AL Schedule A; TaxHarness follows AL Form 40 prior-year SE tax paid rule (AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX)";
      }
      if (field === "siitax" && !reason && Math.abs(externalDelta) > tolerance) {
        reason = stateRichPolicyEngineDivergence({
          stratum,
          taxharness,
          externalOracle: external_oracle,
          externalDelta,
          tolerance,
          taxsimValue,
        });
      }
      let category: TriangulationCategory | undefined;
      if (taxsimValue !== undefined) {
        category = classifyTriangulation({ taxharness, taxsim: taxsimValue, external_oracle }, tolerance, reason);
      } else if (reason) {
        category = "known_scope_gap";
      }
      record({
        taxsimid,
        stratum,
        field,
        taxharness,
        external_oracle,
        taxsim: taxsimValue,
        externalDelta,
        withinTolerance: Math.abs(externalDelta) <= tolerance,
        category,
        reason,
      });
    }
  }
  return {
    tolerance,
    byCategory,
    comparisons,
    missingExternal,
    missingTaxsim,
    unexpectedExternal: external.unexpected,
    unexpectedTaxsim: taxsim?.unexpected ?? [],
  };
}
