import { BUSINESS_INVESTOR_PARAMS } from "./business-investor-params.js";
import { EIC_YEAR_PARAMS } from "./eic-params.js";
import { FORM_8962_YEAR_PARAMS } from "./form-8962-params.js";
import { HEALTH_GIVING_PARAMS } from "./health-giving-params.js";
import { INDIVIDUAL_BREAKS_PARAMS } from "./individual-breaks-params.js";
import type { ParamAmendment, ParamIndexingKind, ParamIndexingPolicy } from "./param-policy-types.js";
import { FORM_8615_PARAMS_BY_YEAR, mapTaxYears, TAX_PARAMS } from "./params.js";
import { FORM_2210_QUARTERLY_RATE_BPS, SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS } from "./schedule-h-form-2210-params.js";
import { TAX_YEARS, type TaxYear } from "./schemas.js";
import { FILING_STATUSES } from "./schemas-forms.js";

export type { AmendmentExpectation, ParamAmendment, ParamIndexingKind, ParamIndexingPolicy } from "./param-policy-types.js";

interface ParameterDriftViolation {
  path: string;
  kind: ParamIndexingKind;
  fromYear: TaxYear;
  toYear: TaxYear;
  fromValue: number | undefined;
  toValue: number | undefined;
  reason: "stale_indexed" | "unannotated_frozen_change" | "unannotated_addition" | "unannotated_removal" | "amendment_mismatch";
  message: string;
}
interface ParameterDriftAuditResult {
  ok: boolean;
  coveredPaths: string[];
  unclassifiedPaths: string[];
  violations: ParameterDriftViolation[];
  checkedTransitions: number;
}

export { FEDERAL_PARAM_POLICIES } from "./param-policies.js";

import { FEDERAL_PARAM_POLICIES } from "./param-policies.js";

const STATUS_SET = new Set<string>(FILING_STATUSES);
const FORM_8962_REGION_SET = new Set<string>(["contiguous", "alaska", "hawaii"]);
const FORM_8962_CAP_TIER_SET = new Set<string>(["single", "other"]);

function canonicalPolicyPath(concretePath: string): string {
  const parts = concretePath.split(".");
  if (
    (parts[0] === "agedAdditionalStandardDeductionCents" || parts[0] === "excessBusinessLossThresholdCentsByStatus") &&
    STATUS_SET.has(parts[1] ?? "")
  ) {
    parts[1] = "*";
  } else if ((parts[0] === "salt" || parts[0] === "obbbDeductions") && STATUS_SET.has(parts[1] ?? "")) {
    parts[1] = "*";
  } else if (parts[0] === "form2441" && STATUS_SET.has(parts[1] ?? "")) {
    parts[1] = "*";
    if (parts[2] === "stages" && /^\d+$/.test(parts[3] ?? "")) parts[3] = "*";
  } else if (parts[0] === "byStatus" && STATUS_SET.has(parts[1] ?? "")) {
    parts[1] = "*";
    if (parts[2] === "ordinaryBrackets" && /^\d+$/.test(parts[3] ?? "")) {
      const idx = Number(parts[3]);
      parts[3] = parts[4] === "rate" ? "*" : idx === 6 ? "top" : "indexed";
    } else if (parts[2] === "ltcgBrackets" && /^\d+$/.test(parts[3] ?? "")) {
      const idx = Number(parts[3]);
      parts[3] = parts[4] === "rate" ? "*" : idx === 2 ? "top" : "indexed";
    }
  } else if (parts[0] === "individualBreaks") {
    if (
      (parts[1] === "studentLoanPhaseout" || parts[1] === "saversCredit" || parts[1] === "form8815Phaseout") &&
      STATUS_SET.has(parts[2] ?? "")
    ) {
      parts[2] = "*";
    } else if (parts[1] === "ira" && parts[2] === "byStatus" && STATUS_SET.has(parts[3] ?? "")) {
      parts[3] = parts[3] === "mfs" ? "mfs" : "indexed";
    } else if (parts[1] === "form4562" && parts[2] === "section179" && STATUS_SET.has(parts[3] ?? "")) {
      parts[3] = "*";
    }
  } else if (parts[0] === "healthGiving" && (parts[1] === "ltcAgeCaps" || parts[1] === "ablePovertyLine") && parts[2] !== undefined) {
    parts[2] = "*";
  } else if (parts[0] === "businessInvestor") {
    if ((parts[1] === "pmiPhaseout" || parts[1] === "section1244CapCents") && STATUS_SET.has(parts[2] ?? "")) {
      parts[2] = "*";
    } else if (parts[1] === "form982PrincipalResidence" && parts[2] === "capCents" && STATUS_SET.has(parts[3] ?? "")) {
      parts[3] = "*";
    }
  } else if (parts[0] === "eic" && /^\d+$/.test(parts[2] ?? "")) {
    parts[2] = "*";
  } else if (parts[0] === "form8962") {
    if (parts[1] === "fpl" && FORM_8962_REGION_SET.has(parts[2] ?? "")) parts[2] = "*";
    else if (parts[1] === "tiers" && /^\d+$/.test(parts[2] ?? "")) parts[2] = "*";
    else if (parts[1] === "repaymentCaps" && FORM_8962_CAP_TIER_SET.has(parts[2] ?? "")) parts[2] = "*";
  } else if (parts[0] === "form2210" && parts[1] === "quarterlyRateBps" && /^\d+$/.test(parts[2] ?? "")) {
    parts[2] = "*";
  }
  return parts.join(".");
}

export function resolveFederalParamPolicy(concretePath: string): ParamIndexingPolicy | undefined {
  return FEDERAL_PARAM_POLICIES[concretePath] ?? FEDERAL_PARAM_POLICIES[canonicalPolicyPath(concretePath)];
}

function collectNumericLeaves(value: unknown, prefix: string, out: Record<string, number>): void {
  if (typeof value === "number") {
    out[prefix] = value;
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      collectNumericLeaves(value[i], `${prefix}.${i}`, out);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, child] of Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) {
      const nextPrefix = prefix.length > 0 ? `${prefix}.${key}` : key;
      collectNumericLeaves(child, nextPrefix, out);
    }
  }
}

export function extractFederalNumericParams(year: TaxYear): Record<string, number> {
  const out: Record<string, number> = {};
  collectNumericLeaves(TAX_PARAMS[year].federal, "", out);
  collectNumericLeaves(INDIVIDUAL_BREAKS_PARAMS[year], "individualBreaks", out);
  collectNumericLeaves(HEALTH_GIVING_PARAMS[year], "healthGiving", out);
  collectNumericLeaves(BUSINESS_INVESTOR_PARAMS[year], "businessInvestor", out);
  collectNumericLeaves(EIC_YEAR_PARAMS[year], "eic", out);
  collectNumericLeaves(FORM_8962_YEAR_PARAMS[year], "form8962", out);
  collectNumericLeaves(FORM_8615_PARAMS_BY_YEAR[year], "form8615", out);
  collectNumericLeaves(SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS[year], "scheduleH.ssMedicareThresholdCents", out);
  collectNumericLeaves(FORM_2210_QUARTERLY_RATE_BPS[year], "form2210.quarterlyRateBps", out);
  return out;
}

function matchesAmendment(amendment: ParamAmendment, fromValue: number | undefined, toValue: number | undefined, path: string): boolean {
  if (typeof amendment.expect === "number") return toValue === amendment.expect;
  if (amendment.expect === "added") return fromValue === undefined && toValue !== undefined;
  if (amendment.expect === "removed") return fromValue !== undefined && toValue === undefined;
  if (amendment.expect === "unchanged") return fromValue !== undefined && fromValue === toValue;
  return amendment.expect(fromValue, toValue, path);
}

export function effectivePolicyKind(policy: ParamIndexingPolicy, toYear: number): ParamIndexingKind {
  if (policy.indexedAfterYear !== undefined && toYear > policy.indexedAfterYear) return "indexed";
  return policy.kind;
}

export function auditSeriesDrift(
  seriesByYear: Record<TaxYear, Record<string, number>>,
  resolvePolicy: (path: string) => ParamIndexingPolicy | undefined,
  years: readonly TaxYear[] = TAX_YEARS,
): ParameterDriftAuditResult {
  const allPaths = new Set<string>();
  for (const year of years) {
    for (const path of Object.keys(seriesByYear[year])) allPaths.add(path);
  }
  const coveredPaths: string[] = [];
  const unclassifiedPaths: string[] = [];
  const violations: ParameterDriftViolation[] = [];
  const sortedPaths = [...allPaths].sort();

  for (const path of sortedPaths) {
    const policy = resolvePolicy(path);
    if (!policy) {
      unclassifiedPaths.push(path);
      continue;
    }
    coveredPaths.push(path);
    for (let i = 0; i + 1 < years.length; i++) {
      const fromYear = years[i];
      const toYear = years[i + 1];
      if (fromYear === undefined || toYear === undefined) continue;
      const fromValue = seriesByYear[fromYear][path];
      const toValue = seriesByYear[toYear][path];
      const kind = effectivePolicyKind(policy, toYear);
      const amendment = policy.amendedYears?.[toYear];
      if (fromValue === undefined && toValue === undefined) continue;
      if (amendment) {
        if (!matchesAmendment(amendment, fromValue, toValue, path)) {
          violations.push({
            path,
            kind,
            fromYear,
            toYear,
            fromValue,
            toValue,
            reason: "amendment_mismatch",
            message: `${path} in ${toYear} (${fromValue} -> ${toValue}) did not match expected amendment (${amendment.citation})`,
          });
        }
        continue;
      }
      if (fromValue === undefined && toValue !== undefined) {
        violations.push({
          path,
          kind,
          fromYear,
          toYear,
          fromValue,
          toValue,
          reason: "unannotated_addition",
          message: `${kind} ${path} introduced in ${toYear} (${toValue}) without amendedYears citation`,
        });
        continue;
      }
      if (fromValue !== undefined && toValue === undefined) {
        violations.push({
          path,
          kind,
          fromYear,
          toYear,
          fromValue,
          toValue,
          reason: "unannotated_removal",
          message: `${kind} ${path} removed in ${toYear} without amendedYears citation`,
        });
        continue;
      }
      if (kind === "indexed" && fromValue === toValue) {
        violations.push({
          path,
          kind,
          fromYear,
          toYear,
          fromValue,
          toValue,
          reason: "stale_indexed",
          message: `indexed ${path} unchanged from ${fromYear} to ${toYear} (${toValue}) without amendedYears note`,
        });
      } else if (kind === "statutory_frozen" && fromValue !== toValue) {
        violations.push({
          path,
          kind,
          fromYear,
          toYear,
          fromValue,
          toValue,
          reason: "unannotated_frozen_change",
          message: `statutory_frozen ${path} changed ${fromValue} -> ${toValue} in ${toYear} without amendedYears citation`,
        });
      }
    }
  }

  return {
    ok: unclassifiedPaths.length === 0 && violations.length === 0,
    coveredPaths,
    unclassifiedPaths,
    violations,
    checkedTransitions: Math.max(0, years.length - 1),
  };
}

export function auditParameterDrift(years: readonly TaxYear[] = TAX_YEARS): ParameterDriftAuditResult {
  const byYear = mapTaxYears((year) => extractFederalNumericParams(year));
  return auditSeriesDrift(byYear, resolveFederalParamPolicy, years);
}

export interface StateParamAuditSpec {
  id: string;
  policy: ParamIndexingPolicy;
  extract: (year: TaxYear) => number;
}

export function auditStateParameterDrift(
  specs: readonly StateParamAuditSpec[],
  years: readonly TaxYear[] = TAX_YEARS,
): ParameterDriftAuditResult {
  const policyMap = new Map<string, ParamIndexingPolicy>(specs.map((s) => [s.id, s.policy]));
  const byYear = mapTaxYears((year) => {
    const row: Record<string, number> = {};
    for (const spec of specs) row[spec.id] = spec.extract(year);
    return row;
  });
  return auditSeriesDrift(byYear, (path) => policyMap.get(path), years);
}
