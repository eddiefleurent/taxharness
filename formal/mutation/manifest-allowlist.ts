import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";

export const UNCOVERED_ANCHORED_ALLOWLIST: readonly string[] = [
  "src/ai/native-pdf/native-pdf-crossfoot.ts",
  "src/ai/native-pdf/native-pdf-statement.ts",
  "src/pipeline/crossfoot.ts",
  "src/pipeline/dedupe-info-returns.ts",
  "src/pipeline/dedupe-lots.ts",
  "src/pipeline/dedupe.ts",
  "src/tax/additional-medicare.ts",
  "src/tax/capital-loss-special.ts",
  "src/tax/capital-lot-context.ts",
  "src/tax/carryover-credits.ts",
  "src/tax/charitable-gifts.ts",
  "src/tax/core-engine.ts",
  "src/tax/core/capital-adjustments.ts",
  "src/tax/core/eic-params.ts",
  "src/tax/core/elective-deferrals.ts",
  "src/tax/core/form-2441.ts",
  "src/tax/core/form-8962.ts",
  "src/tax/core/individual-adjustments.ts",
  "src/tax/core/individual-breaks-params.ts",
  "src/tax/core/line-math.ts",
  "src/tax/core/money.ts",
  "src/tax/core/params-years-builders.ts",
  "src/tax/core/params.ts",
  "src/tax/core/schedule-h-form-2210-params.ts",
  "src/tax/crypto-1099da-lots.ts",
  "src/tax/deduction-selection.ts",
  "src/tax/dependent-credits-special.ts",
  "src/tax/dependent-credits.ts",
  "src/tax/disability-retirement.ts",
  "src/tax/equity-comp-reconciler.ts",
  "src/tax/farm-schedule.ts",
  "src/tax/federal-income-sources.ts",
  "src/tax/federal-other-taxes.ts",
  "src/tax/filed-values.ts",
  "src/tax/foreign-tax-credit.ts",
  "src/tax/form-1099-da-reconcile.ts",
  "src/tax/form-1099q.ts",
  "src/tax/form-1116-baskets.ts",
  "src/tax/form-1116-extended.ts",
  "src/tax/form-1116-vintages.ts",
  "src/tax/form-1116-warnings.ts",
  "src/tax/form-2210.ts",
  "src/tax/form-4137-8919.ts",
  "src/tax/form-4562-vehicles-costseg.ts",
  "src/tax/form-4562.ts",
  "src/tax/form-4684.ts",
  "src/tax/form-4952.ts",
  "src/tax/form-5695.ts",
  "src/tax/form-6252.ts",
  "src/tax/form-8396.ts",
  "src/tax/form-8582-depreciation.ts",
  "src/tax/form-8606.ts",
  "src/tax/form-8615.ts",
  "src/tax/form-8815.ts",
  "src/tax/form-8824-section121.ts",
  "src/tax/form-8824.ts",
  "src/tax/form-8829.ts",
  "src/tax/form-8863-merge.ts",
  "src/tax/form-8949-allocation.ts",
  "src/tax/form-8949-boxes.ts",
  "src/tax/form-8958.ts",
  "src/tax/health-exclusions.ts",
  "src/tax/home-sale-exclusion.ts",
  "src/tax/individual-credits.ts",
  "src/tax/involuntary-conversion.ts",
  "src/tax/ira-deduction.ts",
  "src/tax/irc-1341.ts",
  "src/tax/occupation-rules.ts",
  "src/tax/oil-gas-breaks.ts",
  "src/tax/oil-gas-fixed-point.ts",
  "src/tax/opportunity-zones.ts",
  "src/tax/qcd.ts",
  "src/tax/qsbs.ts",
  "src/tax/rental-safe-harbors.ts",
  "src/tax/schedule-c-breaks.ts",
  "src/tax/schedule-c-safe-harbors.ts",
  "src/tax/schedule-d.ts",
  "src/tax/schedule-h.ts",
  "src/tax/schedule-r.ts",
  "src/tax/se-benefits.ts",
  "src/tax/section-1045.ts",
  "src/tax/section-83i.ts",
  "src/tax/special-adjustments.ts",
  "src/tax/state-tax-refund.ts",
  "src/tax/statutory-exclusions.ts",
  "src/tax/trader-mtm.ts",
  "src/tax/wash-sale-chains.ts",
  "src/tax/wash-sale-holdings.ts",
  "src/tax/wash-sale-ledger.ts",
];

export interface ManifestEvaluation {
  anchoredCount: number;
  coveredAnchoredCount: number;
  targetCount: number;
  allowlistedCount: number;
  missingFromManifest: string[];
  redundantAllowlist: string[];
  staleAllowlist: string[];
  duplicateAllowlist: string[];
  ok: boolean;
}

export function evaluateCoverageManifest(
  anchoredFiles: readonly string[],
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
  allowlist: readonly string[] = UNCOVERED_ANCHORED_ALLOWLIST,
): ManifestEvaluation {
  const anchoredSet = new Set(anchoredFiles);
  const targetSet = new Set(targets.map((target) => target.rel));
  const seenAllow = new Set<string>();
  const duplicateAllowlist: string[] = [];
  for (const rel of allowlist) {
    if (seenAllow.has(rel)) duplicateAllowlist.push(rel);
    seenAllow.add(rel);
  }
  const missingFromManifest = anchoredFiles.filter((rel) => !targetSet.has(rel) && !seenAllow.has(rel)).sort();
  const redundantAllowlist = [...seenAllow].filter((rel) => targetSet.has(rel)).sort();
  const staleAllowlist = [...seenAllow].filter((rel) => !anchoredSet.has(rel)).sort();
  const coveredAnchoredCount = anchoredFiles.filter((rel) => targetSet.has(rel)).length;
  const ok =
    missingFromManifest.length === 0 &&
    redundantAllowlist.length === 0 &&
    staleAllowlist.length === 0 &&
    duplicateAllowlist.length === 0;
  return {
    anchoredCount: anchoredFiles.length,
    coveredAnchoredCount,
    targetCount: targets.length,
    allowlistedCount: seenAllow.size,
    missingFromManifest,
    redundantAllowlist,
    staleAllowlist,
    duplicateAllowlist,
    ok,
  };
}

export interface MutationSummary {
  targetCount: number;
  anchoredCount: number;
  coveredAnchoredCount: number;
  allowlistedCount: number;
  discoveredFunctionCount?: number;
  mutatedFunctionCount?: number;
  excludedFunctionCount?: number;
  generatedCount: number;
  unparsableCount?: number;
  typeOnlyCount: number;
  liveCount: number;
  equivalentCount: number;
  killableLiveCount: number;
}

export const MUTATION_COVERAGE_FLOORS = {
  targetCount: 40,
  coveredAnchoredCount: 39,
  killableLiveCount: 3587,
} as const;

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function parseCount(raw: string): number {
  return Number.parseInt(raw.replaceAll(",", ""), 10);
}

export function checkMutationFloors(summary: MutationSummary): string[] {
  const errors: string[] = [];
  if (summary.targetCount < MUTATION_COVERAGE_FLOORS.targetCount) {
    errors.push(`targetCount = ${summary.targetCount}, expected >= ${MUTATION_COVERAGE_FLOORS.targetCount}`);
  }
  if (summary.coveredAnchoredCount < MUTATION_COVERAGE_FLOORS.coveredAnchoredCount) {
    errors.push(
      `coveredAnchoredCount = ${summary.coveredAnchoredCount}, expected >= ${MUTATION_COVERAGE_FLOORS.coveredAnchoredCount}`,
    );
  }
  if (summary.killableLiveCount < MUTATION_COVERAGE_FLOORS.killableLiveCount) {
    errors.push(
      `killableLiveCount = ${summary.killableLiveCount}, expected >= ${MUTATION_COVERAGE_FLOORS.killableLiveCount}`,
    );
  }
  return errors;
}

export function checkDocContent(rel: string, content: string, summary: MutationSummary): string[] {
  const errors: string[] = [];
  const fullKillRatios: number[] = [];
  for (const line of content.split(/\r?\n/)) {
    if (!/(?:killable|mutant)/i.test(line)) continue;
    for (const match of line.matchAll(/\b(\d[\d,]*)\/(\d[\d,]*)\b/g)) {
      const left = parseCount(match[1] ?? "0");
      const right = parseCount(match[2] ?? "0");
      if (left > 0 && left === right) fullKillRatios.push(left);
    }
  }
  if (fullKillRatios.length === 0) {
    errors.push(`${rel}: missing 100% killable mutant ratio (N/N)`);
  } else {
    const docKillable = Math.max(...fullKillRatios);
    if (summary.killableLiveCount < docKillable) {
      errors.push(
        `${rel}: live killable mutant count (${formatNumber(summary.killableLiveCount)}) regressed below documented floor (${formatNumber(docKillable)})`,
      );
    }
  }
  const moduleMatches = [...content.matchAll(/\b(\d[\d,]*)\s+(?:modules|targets|files)\b/gi)].map((m) =>
    parseCount(m[1] ?? "0"),
  );
  if (moduleMatches.length === 0) {
    errors.push(`${rel}: missing mutation target count`);
  } else if (!moduleMatches.some((count) => summary.targetCount >= count)) {
    errors.push(`${rel}: live mutation target count (${summary.targetCount}) regressed below documented count`);
  }
  const anchoredMatch = /\b(\d+)\/(\d+)`?\s+anchored/i.exec(content);
  if (!anchoredMatch) {
    errors.push(`${rel}: missing anchored mutation coverage ratio`);
  } else {
    const docCovered = parseCount(anchoredMatch[1] ?? "0");
    if (summary.coveredAnchoredCount < docCovered) {
      errors.push(
        `${rel}: live anchored mutation coverage (${summary.coveredAnchoredCount}) regressed below documented floor (${docCovered})`,
      );
    }
  }
  if (!/0\s+anchor-only/i.test(content)) {
    errors.push(`${rel}: missing 0 anchor-only kill policy statement`);
  }
  return errors;
}
