#!/usr/bin/env bun
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AST_CHECK_KILL_CEILINGS, checkGlobalKillRatchets } from "./manifest-allowlist.ts";
import type { ModuleSummaryCounts, MutationShardSummary } from "./report.ts";

export interface AggregateOptions {
  ceilings?: Readonly<Record<string, number>>;
  expectedShards?: number;
  requireFullSweep?: boolean;
  checkGlobalRatchets?: boolean;
}

export interface AggregatedSummaryResult {
  modules: ModuleSummaryCounts[];
  totalLive: number;
  totalZ3Certified: number;
  totalAstCheck: number;
  totalEquiv: number;
  totalSurvived: number;
  totalStaleEquivalents: number;
  fullSweep: boolean;
  shardErrors: string[];
  ceilingViolations: string[];
  globalFloorErrors: string[];
  ok: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNonNegativeInt(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return value;
}

export function parseShardSummary(raw: unknown, sourceLabel: string): MutationShardSummary {
  if (!isRecord(raw)) throw new Error(`${sourceLabel}: expected JSON object`);
  if (raw.version !== 1) throw new Error(`${sourceLabel}: unsupported summary version ${String(raw.version)}`);
  if (typeof raw.fullSweep !== "boolean") throw new Error(`${sourceLabel}: fullSweep must be boolean`);
  const staleEquivalents = requireNonNegativeInt(raw.staleEquivalents, `${sourceLabel}: staleEquivalents`);
  let shard: { index: number; count: number } | undefined;
  if (raw.shard !== undefined) {
    if (!isRecord(raw.shard)) throw new Error(`${sourceLabel}: shard must be an object`);
    const index = requireNonNegativeInt(raw.shard.index, `${sourceLabel}: shard.index`);
    const count = requireNonNegativeInt(raw.shard.count, `${sourceLabel}: shard.count`);
    if (count < 1 || index < 1 || index > count) {
      throw new Error(`${sourceLabel}: invalid shard ${index}/${count}`);
    }
    shard = { index, count };
  }
  if (!Array.isArray(raw.modules)) throw new Error(`${sourceLabel}: modules must be an array`);
  const modules: ModuleSummaryCounts[] = [];
  for (let i = 0; i < raw.modules.length; i += 1) {
    const entry: unknown = raw.modules[i];
    if (!isRecord(entry) || typeof entry.rel !== "string" || entry.rel.length === 0) {
      throw new Error(`${sourceLabel}: modules[${i}].rel must be a non-empty string`);
    }
    modules.push({
      rel: entry.rel,
      live: requireNonNegativeInt(entry.live, `${sourceLabel}: modules[${i}].live`),
      z3Replay: requireNonNegativeInt(entry.z3Replay, `${sourceLabel}: modules[${i}].z3Replay`),
      gapSweep: requireNonNegativeInt(entry.gapSweep, `${sourceLabel}: modules[${i}].gapSweep`),
      astCheck: requireNonNegativeInt(entry.astCheck, `${sourceLabel}: modules[${i}].astCheck`),
      equiv: requireNonNegativeInt(entry.equiv, `${sourceLabel}: modules[${i}].equiv`),
      survived: requireNonNegativeInt(entry.survived, `${sourceLabel}: modules[${i}].survived`),
    });
  }
  return {
    version: 1,
    ...(shard !== undefined ? { shard } : {}),
    fullSweep: raw.fullSweep,
    staleEquivalents,
    modules,
  };
}

export function aggregateShardSummaries(
  summaries: readonly MutationShardSummary[],
  options: AggregateOptions = {},
): AggregatedSummaryResult {
  const ceilings = options.ceilings ?? AST_CHECK_KILL_CEILINGS;
  const shardErrors: string[] = [];

  if (summaries.length === 0) {
    shardErrors.push("no shard summaries provided");
  }

  const expectedCount =
    options.expectedShards ??
    summaries.find((summary) => summary.shard !== undefined)?.shard?.count;

  if (expectedCount !== undefined) {
    if (summaries.length !== expectedCount) {
      shardErrors.push(`expected ${expectedCount} shard summaries, received ${summaries.length}`);
    }
    const seenIndices = new Set<number>();
    for (const summary of summaries) {
      if (summary.shard === undefined) {
        shardErrors.push("missing shard metadata in shard summary");
        continue;
      }
      if (summary.shard.count !== expectedCount) {
        shardErrors.push(`shard ${summary.shard.index}/${summary.shard.count} does not match expected shard count ${expectedCount}`);
      }
      if (seenIndices.has(summary.shard.index)) {
        shardErrors.push(`duplicate shard index ${summary.shard.index}/${expectedCount}`);
      }
      seenIndices.add(summary.shard.index);
    }
    for (let idx = 1; idx <= expectedCount; idx += 1) {
      if (!seenIndices.has(idx)) {
        shardErrors.push(`missing shard summary ${idx}/${expectedCount}`);
      }
    }
  }

  const byRel = new Map<string, ModuleSummaryCounts>();
  let totalStaleEquivalents = 0;
  for (const summary of summaries) {
    totalStaleEquivalents += summary.staleEquivalents;
    for (const mod of summary.modules) {
      const acc = byRel.get(mod.rel) ?? {
        rel: mod.rel,
        live: 0,
        z3Replay: 0,
        gapSweep: 0,
        astCheck: 0,
        equiv: 0,
        survived: 0,
      };
      acc.live += mod.live;
      acc.z3Replay += mod.z3Replay;
      acc.gapSweep += mod.gapSweep;
      acc.astCheck += mod.astCheck;
      acc.equiv += mod.equiv;
      acc.survived += mod.survived;
      byRel.set(mod.rel, acc);
    }
  }

  const modules = [...byRel.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const ceilingViolations: string[] = [];
  let totalLive = 0;
  let totalZ3Certified = 0;
  let totalAstCheck = 0;
  let totalEquiv = 0;
  let totalSurvived = 0;

  for (const mod of modules) {
    totalLive += mod.live;
    totalZ3Certified += mod.z3Replay + mod.gapSweep;
    totalAstCheck += mod.astCheck;
    totalEquiv += mod.equiv;
    totalSurvived += mod.survived;
    const ceiling = ceilings[mod.rel];
    if (ceiling === undefined) {
      ceilingViolations.push(`${mod.rel}: missing ast-check kill ceiling in AST_CHECK_KILL_CEILINGS (observed ${mod.astCheck} ast-check kill(s))`);
    } else if (!Number.isInteger(ceiling) || ceiling < 0) {
      ceilingViolations.push(`${mod.rel}: invalid ast-check ceiling ${String(ceiling)} (must be a non-negative integer)`);
    } else if (mod.astCheck > ceiling) {
      ceilingViolations.push(`${mod.rel}: ast-check kills ${mod.astCheck} exceeded shrink-only ceiling ${ceiling}`);
    }
  }

  const allFullSweep = summaries.length > 0 && summaries.every((summary) => summary.fullSweep);
  if (options.requireFullSweep && !allFullSweep) {
    shardErrors.push("expected all shard summaries to be full sweeps");
  }
  const runGlobalRatchets = options.checkGlobalRatchets ?? (allFullSweep || options.requireFullSweep === true);
  const globalFloorErrors = runGlobalRatchets ? checkGlobalKillRatchets(totalZ3Certified, totalAstCheck) : [];

  const ok =
    shardErrors.length === 0 &&
    ceilingViolations.length === 0 &&
    globalFloorErrors.length === 0 &&
    totalSurvived === 0 &&
    totalStaleEquivalents === 0;

  return {
    modules,
    totalLive,
    totalZ3Certified,
    totalAstCheck,
    totalEquiv,
    totalSurvived,
    totalStaleEquivalents,
    fullSweep: allFullSweep,
    shardErrors,
    ceilingViolations,
    globalFloorErrors,
    ok,
  };
}

function collectJsonFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectJsonFiles(full));
    else if (entry.name.endsWith(".json")) files.push(full);
  }
  return files.sort();
}

function main(): number {
  const args = process.argv.slice(2);
  let dir: string | undefined;
  let expectedShards: number | undefined;
  let requireFullSweep = false;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--dir") {
      const next = args[i + 1];
      if (next === undefined || next.length === 0) throw new Error("--dir requires a directory path");
      dir = next;
      i += 1;
    } else if (arg === "--expected-shards") {
      const next = args[i + 1];
      const parsed = Number(next);
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error("--expected-shards requires a positive integer");
      expectedShards = parsed;
      i += 1;
    } else if (arg === "--require-full-sweep") {
      requireFullSweep = true;
    } else if (arg !== undefined) {
      positional.push(arg);
    }
  }

  const inputPaths = [...(dir !== undefined ? collectJsonFiles(path.resolve(dir)) : []), ...positional.map((p) => path.resolve(p))];
  const summaries = inputPaths.map((filePath) => {
    const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return parseShardSummary(parsed, filePath);
  });

  const result = aggregateShardSummaries(summaries, { expectedShards, requireFullSweep });
  console.log(
    `aggregated ${summaries.length} shard summary file(s) across ${result.modules.length} module(s): ` +
      `${result.totalLive} live (${result.totalZ3Certified} Z3-certified, ${result.totalAstCheck} ast-check, ${result.totalEquiv} equiv, ${result.totalSurvived} survived, ${result.totalStaleEquivalents} stale equiv)`,
  );
  for (const err of result.shardErrors) console.log(`SHARD ERROR: ${err}`);
  for (const err of result.ceilingViolations) console.log(`CEILING VIOLATION: ${err}`);
  for (const err of result.globalFloorErrors) console.log(`GLOBAL RATCHET VIOLATION: ${err}`);
  if (!result.ok) {
    console.log(
      `FAIL aggregate: ${result.shardErrors.length} shard error(s), ${result.ceilingViolations.length} probe ceiling violation(s), ` +
        `${result.globalFloorErrors.length} global ratchet violation(s), ${result.totalSurvived} survivor(s), ${result.totalStaleEquivalents} stale equiv(s)`,
    );
    return 2;
  }
  console.log("RESULT ok");
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
