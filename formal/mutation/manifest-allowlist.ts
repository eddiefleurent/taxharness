import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";
import { AST_CHECK_KILL_CEILINGS, MUTATION_COVERAGE_FLOORS } from "./mutation-limits.ts";
import { STATE_PENDING_ANCHORS } from "./state-mutation-roster.ts";

export { AST_CHECK_KILL_CEILINGS, MUTATION_COVERAGE_FLOORS };

export type AllowlistDomain =
  | "core-federal"
  | "capital-wash"
  | "credits-forms"
  | "business-specialty"
  | "pipeline-pdf";

export interface AllowlistEntry {
  readonly rel: string;
  readonly domain: AllowlistDomain;
  readonly targetSlice: string;
}

export const UNCOVERED_ANCHORED_ALLOWLIST: readonly AllowlistEntry[] = [];

export const ALLOWLIST_CEILING_RELS: ReadonlySet<string> = new Set();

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
    if (typeof item !== "string" && (!item.domain.trim() || !item.targetSlice.trim())) {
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

export const STATE_PENDING_CEILING_RELS: ReadonlySet<string> = new Set([
  "src/tax/states/apportionment-ratio.ts",
  "src/tax/states/brackets.ts",
  "src/tax/states/casualty-loss.ts",
  "src/tax/states/community-property.ts",
  "src/tax/states/dependent-care-benefits.ts",
  "src/tax/states/itemized-deductions.ts",
  "src/tax/states/move-dates.ts",
  "src/tax/states/muni-interest.ts",
  "src/tax/states/ostc-drafts.ts",
  "src/tax/states/ostc-eligibility.ts",
  "src/tax/states/ostc-income-share.ts",
  "src/tax/states/other-state-tax-credit.ts",
  "src/tax/states/own-state-refund.ts",
  "src/tax/states/ptet-out-of-state.ts",
  "src/tax/states/ptet-settlement.ts",
  "src/tax/states/treasury-dividends.ts",
]);

const STATE_PREFIX = "src/tax/states/";

export function evaluateStateRoster(
  stateAnchoredFiles: readonly string[],
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
  pending: readonly string[] = STATE_PENDING_ANCHORS,
  ceiling: ReadonlySet<string> = STATE_PENDING_CEILING_RELS,
): string[] {
  const anchored = new Set(stateAnchoredFiles);
  const graduated = new Set(targets.map((target) => target.rel).filter((rel) => rel.startsWith(STATE_PREFIX)));
  const listed = new Set(pending);
  const errors: string[] = [];
  for (const rel of stateAnchoredFiles) {
    if (!graduated.has(rel) && !listed.has(rel)) {
      errors.push(`${rel} is state-anchored but neither a mutation target nor listed in STATE_PENDING_ANCHORS`);
    }
  }
  for (const rel of graduated) {
    if (!anchored.has(rel)) errors.push(`${rel} is a state mutation target without a state_anchors() entry`);
  }
  for (const rel of listed) {
    if (!ceiling.has(rel)) errors.push(`${rel} may not join STATE_PENDING_ANCHORS; newly anchored state files require mutation coverage`);
    if (graduated.has(rel)) errors.push(`${rel} is graduated; remove it from STATE_PENDING_ANCHORS`);
    if (!anchored.has(rel)) errors.push(`${rel} is in STATE_PENDING_ANCHORS but not in state_anchors()`);
  }
  if (listed.size !== pending.length) errors.push("STATE_PENDING_ANCHORS lists a file more than once");
  return errors;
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
