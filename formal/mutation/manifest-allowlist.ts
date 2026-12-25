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
  { rel: "src/tax/form-1099-da-reconcile.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8949" },
  { rel: "src/tax/form-1099q.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1099q" },
  { rel: "src/tax/form-1116-baskets.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-1116-extended.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-1116-warnings.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form1116Baskets" },
  { rel: "src/tax/form-2210.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form2210" },
  { rel: "src/tax/form-4137-8919.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form4137_8919" },
  { rel: "src/tax/form-4562-vehicles-costseg.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.form4562" },
  { rel: "src/tax/form-4684.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form4684" },
  { rel: "src/tax/form-5695.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form5695" },
  { rel: "src/tax/form-6252.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form6252" },
  { rel: "src/tax/form-8582-depreciation.ts", wave: "wave-5-business-specialty", targetSlice: "worksheets.form8582" },
  { rel: "src/tax/form-8606.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8606" },
  { rel: "src/tax/form-8615.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8615Worksheet" },
  { rel: "src/tax/form-8815.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8815" },
  { rel: "src/tax/form-8824.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.form8824" },
  { rel: "src/tax/form-8829.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.form8829" },
  { rel: "src/tax/form-8958.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.form8958" },
  { rel: "src/tax/health-exclusions.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.hsa" },
  { rel: "src/tax/home-sale-exclusion.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.homeSale" },
  { rel: "src/tax/involuntary-conversion.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.involuntaryConversion" },
  { rel: "src/tax/irc-1341.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.irc1341" },
  { rel: "src/tax/occupation-rules.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.occupationRules" },
  { rel: "src/tax/oil-gas-breaks.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.oilGas" },
  { rel: "src/tax/oil-gas-fixed-point.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.oilGas" },
  { rel: "src/tax/opportunity-zones.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.opportunityZones" },
  { rel: "src/tax/qcd.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.qcd" },
  { rel: "src/tax/qsbs.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.qsbs" },
  { rel: "src/tax/rental-safe-harbors.ts", wave: "wave-5-business-specialty", targetSlice: "worksheets.form8582" },
  { rel: "src/tax/schedule-c-breaks.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.scheduleC" },
  { rel: "src/tax/schedule-c-safe-harbors.ts", wave: "wave-5-business-specialty", targetSlice: "extraForms.scheduleC" },
  { rel: "src/tax/schedule-h.ts", wave: "wave-4-credits-forms", targetSlice: "extraForms.scheduleHForm2210" },
  { rel: "src/tax/se-benefits.ts", wave: "wave-5-business-specialty", targetSlice: "worksheets.se" },
  { rel: "src/tax/section-1045.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.section1045" },
  { rel: "src/tax/section-83i.ts", wave: "wave-3-capital-wash", targetSlice: "extraForms.section83i" },
  { rel: "src/tax/state-tax-refund.ts", wave: "wave-2-core-federal", targetSlice: "worksheets.scheduleA" },
  { rel: "src/tax/statutory-exclusions.ts", wave: "wave-2-core-federal", targetSlice: "extraForms.statutoryExclusions" },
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
  "src/tax/form-4684.ts",
  "src/tax/form-5695.ts",
  "src/tax/form-6252.ts",
  "src/tax/form-8582-depreciation.ts",
  "src/tax/form-8606.ts",
  "src/tax/form-8615.ts",
  "src/tax/form-8815.ts",
  "src/tax/form-8824.ts",
  "src/tax/form-8829.ts",
  "src/tax/form-8958.ts",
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
  "src/tax/schedule-c-breaks.ts",
  "src/tax/schedule-c-safe-harbors.ts",
  "src/tax/schedule-h.ts",
  "src/tax/se-benefits.ts",
  "src/tax/section-1045.ts",
  "src/tax/section-83i.ts",
  "src/tax/special-adjustments.ts",
  "src/tax/state-tax-refund.ts",
  "src/tax/statutory-exclusions.ts",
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
  discoveredFunctionCount?: number;
  mutatedFunctionCount?: number;
  excludedFunctionCount?: number;
  discoveredConstantCount?: number;
  mutatedConstantCount?: number;
  excludedConstantCount?: number;
  generatedCount: number;
  unparsableCount?: number;
  typeOnlyCount: number;
  liveCount: number;
  equivalentCount: number;
  killableLiveCount: number;
  z3CertifiedKills?: number;
  astCheckKills?: number;
}

export interface DocRatchetBounds {
  readonly minZ3CertifiedKills: number;
  readonly maxAstCheckKills: number;
}

export const AST_CHECK_KILL_CEILINGS: Readonly<Record<string, number>> = {
  "src/tax/core/schemas-info-returns.ts": 0,
  "src/tax/core/tapers.ts": 0,
  "src/tax/core/salt-limit.ts": 0,
  "src/tax/core/printed-tariff.ts": 0,
  "src/tax/form-8995a.ts": 11,
  "src/tax/qbi-shared-deductions.ts": 1,
  "src/tax/core/social-security.ts": 11,
  "src/tax/brackets.ts": 75,
  "src/tax/core/self-employment.ts": 102,
  "src/tax/core/eic.ts": 2,
  "src/tax/core/form-8863.ts": 0,
  "src/tax/core/form-8889.ts": 2,
  "src/tax/form-6251.ts": 58,
  "src/tax/form-8582.ts": 4,
  "src/tax/federal-household-credits.ts": 10,
  "src/tax/form-982.ts": 0,
  "src/tax/form-5329.ts": 68,
  "src/tax/form-5329-ira-excess.ts": 79,
  "src/tax/form-5329-part1.ts": 15,
  "src/tax/form-5329-part9.ts": 0,
  "src/tax/form-1040x.ts": 37,
  "src/tax/form-6781.ts": 0,
  "src/tax/section-1244.ts": 2,
  "src/tax/wash-sale-rollover.ts": 54,
  "src/tax/prior-packet-rollover.ts": 0,
  "src/tax/form-7203.ts": 4,
  "src/tax/form-6198.ts": 0,
  "src/tax/form-8801.ts": 4,
  "src/tax/schedule-k1.ts": 1,
  "src/tax/k1-self-employment.ts": 1,
  "src/tax/k1-qbi.ts": 4,
  "src/tax/pass-through-gains.ts": 0,
  "src/tax/foreign-assets.ts": 11,
  "src/tax/form-2555.ts": 31,
  "src/tax/section-904j.ts": 0,
  "src/tax/schedule-k1-routing.ts": 3,
  "src/tax/pre-nol-deductions.ts": 1,
  "src/tax/nol-carryforward.ts": 0,
  "src/tax/form-8615-worksheet.ts": 3,
  "src/tax/obbb-deductions.ts": 4,
  "src/tax/schedule-a.ts": 16,
  "src/tax/additional-medicare.ts": 0,
  "src/tax/federal-other-taxes.ts": 34,
  "src/tax/individual-credits.ts": 6,
  "src/tax/core/form-8962.ts": 1,
  "src/tax/core/capital-adjustments.ts": 2,
  "src/tax/schedule-d.ts": 118,
  "src/tax/core/line-math.ts": 0,
  "src/tax/core/money.ts": 59,
  "src/tax/core/params.ts": 115,
  "src/tax/core/individual-adjustments.ts": 13,
  "src/tax/core/form-2441.ts": 0,
  "src/tax/dependent-credits-special.ts": 1,
  "src/tax/form-4952.ts": 3,
  "src/tax/form-8396.ts": 3,
  "src/tax/schedule-r.ts": 1,
  "src/tax/form-8863-merge.ts": 15,
  "src/tax/disability-retirement.ts": 3,
  "src/tax/form-8949-allocation.ts": 3,
  "src/tax/form-8949-boxes.ts": 0,
  "src/tax/non-joint-spouse-guards.ts": 4,
  "src/tax/form-1116-vintages.ts": 0,
  "src/tax/form-461.ts": 4,
  "src/tax/form-8824-section121.ts": 22,
  "src/tax/trader-mtm.ts": 22,
  "src/tax/core/eic-params.ts": 24,
  "src/tax/schedule-8812-worksheet-b.ts": 5,
  "src/tax/se-benefits-businesses.ts": 0,
  "src/tax/foreign-tax-credit.ts": 112,
  "src/tax/form-4562.ts": 279,
  "src/tax/ira-deduction.ts": 190,
  "src/tax/core/elective-deferrals.ts": 177,
  "src/tax/special-adjustments.ts": 179,
  "src/tax/form-collection-expansion.ts": 0,
};

export const MUTATION_COVERAGE_FLOORS = {
  targetCount: 74,
  coveredAnchoredCount: 74,
  killableLiveCount: 7680,
  maxAllowlistedCount: 61,
  maxAstCheckKills: 2009,
  minZ3CertifiedKills: 5671,
} as const;

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function parseCount(raw: string): number {
  return Number.parseInt(raw.replaceAll(",", ""), 10);
}

export function checkAstCheckCeilingManifest(
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
  ceilings: Readonly<Record<string, number>> = AST_CHECK_KILL_CEILINGS,
  maxTotal: number = MUTATION_COVERAGE_FLOORS.maxAstCheckKills,
): string[] {
  const errors: string[] = [];
  const targetSet = new Set(targets.map((target) => target.rel));
  let totalCeiling = 0;
  for (const target of targets) {
    const value = ceilings[target.rel];
    if (value === undefined) {
      errors.push(`${target.rel}: missing from AST_CHECK_KILL_CEILINGS`);
      continue;
    }
    if (!Number.isInteger(value) || value < 0) {
      errors.push(`${target.rel}: invalid ast-check ceiling ${String(value)} (must be a non-negative integer)`);
      continue;
    }
    totalCeiling += value;
  }
  for (const rel of Object.keys(ceilings)) {
    if (!targetSet.has(rel)) {
      errors.push(`${rel}: stale entry in AST_CHECK_KILL_CEILINGS (not in MUTATION_TARGETS)`);
    }
  }
  if (totalCeiling > maxTotal) {
    errors.push(`sum(AST_CHECK_KILL_CEILINGS) = ${totalCeiling}, expected <= maxAstCheckKills (${maxTotal})`);
  }
  return errors;
}

export function checkGlobalKillRatchets(z3CertifiedKills: number, astCheckKills: number): string[] {
  const errors: string[] = [];
  if (astCheckKills > MUTATION_COVERAGE_FLOORS.maxAstCheckKills) {
    errors.push(`astCheckKills = ${astCheckKills}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills}`);
  }
  if (z3CertifiedKills < MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills) {
    errors.push(`z3CertifiedKills = ${z3CertifiedKills}, expected >= ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills}`);
  }
  return errors;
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
  if (summary.astCheckKills !== undefined && summary.astCheckKills > MUTATION_COVERAGE_FLOORS.maxAstCheckKills) {
    errors.push(`astCheckKills = ${summary.astCheckKills}, expected <= ${MUTATION_COVERAGE_FLOORS.maxAstCheckKills}`);
  }
  if (summary.z3CertifiedKills !== undefined && summary.z3CertifiedKills < MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills) {
    errors.push(
      `z3CertifiedKills = ${summary.z3CertifiedKills}, expected >= ${MUTATION_COVERAGE_FLOORS.minZ3CertifiedKills}`,
    );
  }
  return errors;
}

export function checkDocContent(
  rel: string,
  content: string,
  summary: MutationSummary,
  ratchetBounds?: DocRatchetBounds,
): string[] {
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
  let docKillable: number | undefined;
  if (fullKillRatios.length === 0) {
    errors.push(`${rel}: missing 100% killable mutant ratio (N/N)`);
  } else {
    docKillable = Math.max(...fullKillRatios);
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
  const z3Match = /\*{0,2}(\d[\d,]*)\*{0,2}\s+(?:by\s+)?(?:certified\s+Z3(?:\s+replay)?|Z3-certified)\b/i.exec(content);
  const astMatch = /\*{0,2}(\d[\d,]*)\*{0,2}\s+(?:by\s+)?(?:isolated\s+)?`?(?:ast-check|AST\s+contract\s+probe)/i.exec(content);
  if (!z3Match) {
    errors.push(`${rel}: missing separate Z3-certified kill count (combined-only claims are rejected)`);
  }
  if (!astMatch) {
    errors.push(`${rel}: missing separate ast-check probe kill count (combined-only claims are rejected)`);
  }
  if (z3Match && astMatch) {
    const docZ3 = parseCount(z3Match[1] ?? "0");
    const docAst = parseCount(astMatch[1] ?? "0");
    if (docKillable !== undefined && docZ3 + docAst !== docKillable) {
      errors.push(
        `${rel}: documented Z3-certified (${formatNumber(docZ3)}) + ast-check (${formatNumber(docAst)}) counts do not equal documented killable total (${formatNumber(docKillable)})`,
      );
    }
    if (summary.z3CertifiedKills !== undefined && summary.z3CertifiedKills < docZ3) {
      errors.push(
        `${rel}: live Z3-certified kills (${formatNumber(summary.z3CertifiedKills)}) regressed below documented count (${formatNumber(docZ3)})`,
      );
    }
    if (summary.astCheckKills !== undefined && summary.astCheckKills > docAst) {
      errors.push(
        `${rel}: live ast-check kills (${formatNumber(summary.astCheckKills)}) exceeded documented count (${formatNumber(docAst)})`,
      );
    }
    if (ratchetBounds !== undefined) {
      if (docZ3 < ratchetBounds.minZ3CertifiedKills) {
        errors.push(
          `${rel}: documented Z3-certified kills (${formatNumber(docZ3)}) regressed below minZ3CertifiedKills (${formatNumber(ratchetBounds.minZ3CertifiedKills)})`,
        );
      }
      if (docAst > ratchetBounds.maxAstCheckKills) {
        errors.push(
          `${rel}: documented ast-check kills (${formatNumber(docAst)}) exceeded maxAstCheckKills (${formatNumber(ratchetBounds.maxAstCheckKills)})`,
        );
      }
    }
  }
  return errors;
}
