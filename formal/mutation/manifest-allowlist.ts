import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";

export type AllowlistWave =
  | "wave-2-core-federal"
  | "wave-3-capital-wash"
  | "wave-4-credits-forms"
  | "wave-5-business-specialty"
  | "wave-6-pipeline-pdf";

export interface AllowlistEntry {
  readonly rel: string;
  readonly wave: AllowlistWave;
  readonly targetSlice: string;
}

export const UNCOVERED_ANCHORED_ALLOWLIST: readonly AllowlistEntry[] = [
  { rel: "src/ai/native-pdf/native-pdf-crossfoot.ts", wave: "wave-6-pipeline-pdf", targetSlice: "pipeline.nativePdfCrossfoot" },
  { rel: "src/ai/native-pdf/native-pdf-statement.ts", wave: "wave-6-pipeline-pdf", targetSlice: "pipeline.nativePdfStatement" },
  { rel: "src/pipeline/crossfoot.ts", wave: "wave-6-pipeline-pdf", targetSlice: "pipeline.crossfoot" },
  { rel: "src/pipeline/dedupe-info-returns.ts", wave: "wave-6-pipeline-pdf", targetSlice: "pipeline.dedupeInfoReturns" },
  { rel: "src/pipeline/dedupe-lots.ts", wave: "wave-6-pipeline-pdf", targetSlice: "pipeline.dedupeLots" },
  { rel: "src/pipeline/dedupe.ts", wave: "wave-6-pipeline-pdf", targetSlice: "pipeline.dedupe" },
  { rel: "src/tax/capital-loss-special.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.capitalLossSpecial" },
  { rel: "src/tax/capital-lot-context.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8949" },
  { rel: "src/tax/carryover-credits.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.creditWaterfall" },
  { rel: "src/tax/charitable-gifts.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.scheduleA" },
  { rel: "src/tax/core-engine.ts", wave: "wave-2-core-federal", targetSlice: "federal.coreEngine" },
  { rel: "src/tax/core/eic-params.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.eic" },
  { rel: "src/tax/core/elective-deferrals.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.se" },
  { rel: "src/tax/core/individual-breaks-params.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.obbb" },
  { rel: "src/tax/core/params-years-builders.ts", wave: "wave-2-core-federal", targetSlice: "brackets" },
  { rel: "src/tax/core/schedule-h-form-2210-params.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.scheduleHForm2210" },
  { rel: "src/tax/crypto-1099da-lots.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8949" },
  { rel: "src/tax/deduction-selection.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.scheduleA" },
  { rel: "src/tax/dependent-credits.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.dependent" },
  { rel: "src/tax/equity-comp-reconciler.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8949" },
  { rel: "src/tax/farm-schedule.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.farmSchedule" },
  { rel: "src/tax/federal-income-sources.ts", wave: "wave-2-core-federal", targetSlice: "federal.incomeSources" },
  { rel: "src/tax/filed-values.ts", wave: "wave-2-core-federal", targetSlice: "federal.filedValues" },
  { rel: "src/tax/foreign-tax-credit.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-1099-da-reconcile.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8949" },
  { rel: "src/tax/form-1099q.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1099q" },
  { rel: "src/tax/form-1116-baskets.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-1116-extended.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-1116-warnings.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-2210.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form2210" },
  { rel: "src/tax/form-4137-8919.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form4137_8919" },
  { rel: "src/tax/form-4562-vehicles-costseg.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.form4562" },
  { rel: "src/tax/form-4562.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.form4562" },
  { rel: "src/tax/form-461.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.form461" },
  { rel: "src/tax/form-4684.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form4684" },
  { rel: "src/tax/form-5695.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form5695" },
  { rel: "src/tax/form-6252.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form6252" },
  { rel: "src/tax/form-8582-depreciation.ts", wave: "wave-5-business-specialty", targetSlice: "worksheets.form8582" },
  { rel: "src/tax/form-8606.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8606" },
  { rel: "src/tax/form-8615.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8615Worksheet" },
  { rel: "src/tax/form-8815.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8815" },
  { rel: "src/tax/form-8824-section121.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8824" },
  { rel: "src/tax/form-8824.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8824" },
  { rel: "src/tax/form-8829.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.form8829" },
  { rel: "src/tax/form-8958.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8958" },
  { rel: "src/tax/form-collection-expansion.ts", wave: "wave-2-core-federal", targetSlice: "federal.formCollectionExpansion" },
  { rel: "src/tax/health-exclusions.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.hsa" },
  { rel: "src/tax/home-sale-exclusion.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.homeSale" },
  { rel: "src/tax/involuntary-conversion.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.involuntaryConversion" },
  { rel: "src/tax/ira-deduction.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.iraDeduction" },
  { rel: "src/tax/irc-1341.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.irc1341" },
  { rel: "src/tax/occupation-rules.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.occupationRules" },
  { rel: "src/tax/oil-gas-breaks.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.oilGas" },
  { rel: "src/tax/oil-gas-fixed-point.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.oilGas" },
  { rel: "src/tax/opportunity-zones.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.opportunityZones" },
  { rel: "src/tax/qcd.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.qcd" },
  { rel: "src/tax/qsbs.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.qsbs" },
  { rel: "src/tax/rental-safe-harbors.ts", wave: "wave-5-business-specialty", targetSlice: "worksheets.form8582" },
  { rel: "src/tax/schedule-8812-worksheet-b.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.schedule8812WorksheetB" },
  { rel: "src/tax/schedule-c-breaks.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.scheduleC" },
  { rel: "src/tax/schedule-c-safe-harbors.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.scheduleC" },
  { rel: "src/tax/schedule-h.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.scheduleHForm2210" },
  { rel: "src/tax/se-benefits.ts", wave: "wave-5-business-specialty", targetSlice: "worksheets.se" },
  { rel: "src/tax/section-1045.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.section1045" },
  { rel: "src/tax/section-83i.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.section83i" },
  { rel: "src/tax/special-adjustments.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.specialAdjustments" },
  { rel: "src/tax/state-tax-refund.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.scheduleA" },
  { rel: "src/tax/statutory-exclusions.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.statutoryExclusions" },
  { rel: "src/tax/trader-mtm.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.traderMtm" },
  { rel: "src/tax/wash-sale-chains.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.washSales" },
  { rel: "src/tax/wash-sale-holdings.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.washSales" },
  { rel: "src/tax/wash-sale-ledger.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.washSales" },
];

export const ALLOWLIST_CEILING_RELS: ReadonlySet<string> = new Set([
  "src/ai/native-pdf/native-pdf-crossfoot.ts",
  "src/ai/native-pdf/native-pdf-statement.ts",
  "src/pipeline/crossfoot.ts",
  "src/pipeline/dedupe-info-returns.ts",
  "src/pipeline/dedupe-lots.ts",
  "src/pipeline/dedupe.ts",
  "src/tax/capital-loss-special.ts",
  "src/tax/capital-lot-context.ts",
  "src/tax/carryover-credits.ts",
  "src/tax/charitable-gifts.ts",
  "src/tax/core-engine.ts",
  "src/tax/core/eic-params.ts",
  "src/tax/core/elective-deferrals.ts",
  "src/tax/core/individual-breaks-params.ts",
  "src/tax/core/params-years-builders.ts",
  "src/tax/core/schedule-h-form-2210-params.ts",
  "src/tax/crypto-1099da-lots.ts",
  "src/tax/deduction-selection.ts",
  "src/tax/dependent-credits.ts",
  "src/tax/equity-comp-reconciler.ts",
  "src/tax/farm-schedule.ts",
  "src/tax/federal-income-sources.ts",
  "src/tax/filed-values.ts",
  "src/tax/foreign-tax-credit.ts",
  "src/tax/form-1099-da-reconcile.ts",
  "src/tax/form-1099q.ts",
  "src/tax/form-1116-baskets.ts",
  "src/tax/form-1116-extended.ts",
  "src/tax/form-1116-warnings.ts",
  "src/tax/form-2210.ts",
  "src/tax/form-4137-8919.ts",
  "src/tax/form-4562-vehicles-costseg.ts",
  "src/tax/form-4562.ts",
  "src/tax/form-461.ts",
  "src/tax/form-4684.ts",
  "src/tax/form-5695.ts",
  "src/tax/form-6252.ts",
  "src/tax/form-8582-depreciation.ts",
  "src/tax/form-8606.ts",
  "src/tax/form-8615.ts",
  "src/tax/form-8815.ts",
  "src/tax/form-8824-section121.ts",
  "src/tax/form-8824.ts",
  "src/tax/form-8829.ts",
  "src/tax/form-8958.ts",
  "src/tax/form-collection-expansion.ts",
  "src/tax/health-exclusions.ts",
  "src/tax/home-sale-exclusion.ts",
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
  "src/tax/schedule-8812-worksheet-b.ts",
  "src/tax/schedule-c-breaks.ts",
  "src/tax/schedule-c-safe-harbors.ts",
  "src/tax/schedule-h.ts",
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
]);

export interface ManifestEvaluation {
  anchoredCount: number;
  coveredAnchoredCount: number;
  targetCount: number;
  allowlistedCount: number;
  missingFromManifest: string[];
  redundantAllowlist: string[];
  staleAllowlist: string[];
  duplicateAllowlist: string[];
  invalidAllowlistMetadata: string[];
  disallowedAllowlistAdditions: string[];
  ok: boolean;
}

export function evaluateCoverageManifest(
  anchoredFiles: readonly string[],
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
  allowlist: readonly (string | AllowlistEntry)[] = UNCOVERED_ANCHORED_ALLOWLIST,
): ManifestEvaluation {
  const anchoredSet = new Set(anchoredFiles);
  const targetSet = new Set(targets.map((target) => target.rel));
  const seenAllow = new Set<string>();
  const duplicateAllowlist: string[] = [];
  const invalidAllowlistMetadata: string[] = [];
  for (const item of allowlist) {
    const rel = typeof item === "string" ? item : item.rel;
    if (seenAllow.has(rel)) duplicateAllowlist.push(rel);
    seenAllow.add(rel);
    if (typeof item !== "string" && (!item.wave.trim() || !item.targetSlice.trim())) {
      invalidAllowlistMetadata.push(rel);
    }
  }
  const disallowedAllowlistAdditions = [...seenAllow].filter((rel) => !ALLOWLIST_CEILING_RELS.has(rel)).sort();
  const frozenAllow = new Set([...seenAllow].filter((rel) => ALLOWLIST_CEILING_RELS.has(rel)));
  const missingFromManifest = anchoredFiles.filter((rel) => !targetSet.has(rel) && !frozenAllow.has(rel)).sort();
  const redundantAllowlist = [...seenAllow].filter((rel) => targetSet.has(rel)).sort();
  const staleAllowlist = [...seenAllow].filter((rel) => !anchoredSet.has(rel)).sort();
  const coveredAnchoredCount = anchoredFiles.filter((rel) => targetSet.has(rel)).length;
  const ok =
    missingFromManifest.length === 0 &&
    redundantAllowlist.length === 0 &&
    staleAllowlist.length === 0 &&
    duplicateAllowlist.length === 0 &&
    invalidAllowlistMetadata.length === 0 &&
    disallowedAllowlistAdditions.length === 0;
  return {
    anchoredCount: anchoredFiles.length,
    coveredAnchoredCount,
    targetCount: targets.length,
    allowlistedCount: seenAllow.size,
    missingFromManifest,
    redundantAllowlist,
    staleAllowlist,
    duplicateAllowlist,
    invalidAllowlistMetadata,
    disallowedAllowlistAdditions,
    ok,
  };
}

export interface MutationSummary {
  targetCount: number;
  anchoredCount: number;
  coveredAnchoredCount: number;
  allowlistedCount: number;
  generatedCount: number;
  typeOnlyCount: number;
  liveCount: number;
  equivalentCount: number;
  killableLiveCount: number;
}

export const MUTATION_COVERAGE_FLOORS = {
  targetCount: 61,
  coveredAnchoredCount: 60,
  killableLiveCount: 2723,
  maxAllowlistedCount: 72,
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
  if (summary.allowlistedCount > MUTATION_COVERAGE_FLOORS.maxAllowlistedCount) {
    errors.push(
      `allowlistedCount = ${summary.allowlistedCount}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAllowlistedCount}`,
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
