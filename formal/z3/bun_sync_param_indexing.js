import {
  auditParameterDrift,
  auditSeriesDrift,
  auditStateParameterDrift,
  effectivePolicyKind,
  extractFederalNumericParams,
  FEDERAL_PARAM_POLICIES,
  resolveFederalParamPolicy,
} from "../../src/tax/core/param-indexing.js";
import { TAX_PARAMS } from "../../src/tax/core/params.js";

function policyWithCallbacks(policy) {
  const amendedYears = Object.fromEntries(
    Object.entries(policy.amendedYears ?? {}).map(([year, amendment]) => [
      year,
      amendment.expect === "callback"
        ? { ...amendment, expect: (before, after, path) => before === 2 && after === 5 && path === "subject" }
        : amendment,
    ]),
  );
  return { ...policy, amendedYears };
}

export function evalParamIndexingRow({ kind, path, paths, year, years, toYear, policy, policies, source, specs, registeredPath, federal }) {
  if (kind === "policy") return { kind: resolveFederalParamPolicy(path)?.kind ?? null };
  if (kind === "policyFixture") {
    FEDERAL_PARAM_POLICIES[registeredPath] = { kind: "indexed", citation: "Synthetic policy" };
    try {
      return { kind: resolveFederalParamPolicy(path)?.kind ?? null };
    } finally {
      delete FEDERAL_PARAM_POLICIES[registeredPath];
    }
  }
  if (kind === "effective") return { kind: effectivePolicyKind(policy, toYear) };
  if (kind === "extract" || kind === "extractFixture") {
    const original = TAX_PARAMS[year];
    if (federal !== undefined) TAX_PARAMS[year] = { ...original, federal };
    try {
      const result = extractFederalNumericParams(year);
      return { selected: Object.fromEntries(paths.map((key) => [key, result[key]])) };
    } finally {
      TAX_PARAMS[year] = original;
    }
  }
  if (kind === "federal") {
    const { coveredPaths, ...report } = auditParameterDrift(years);
    return { ...report, covered: paths.filter((key) => coveredPaths.includes(key)) };
  }
  if (kind === "state") {
    return auditStateParameterDrift(
      specs.map((spec) => ({ id: spec.id, policy: policyWithCallbacks(spec.policy), extract: (taxYear) => spec.values[taxYear] })),
      years,
    );
  }
  const resolved = Object.fromEntries(Object.entries(policies).map(([key, entry]) => [key, policyWithCallbacks(entry)]));
  return auditSeriesDrift(source, (key) => resolved[key], years);
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalParamIndexingRow)));
