import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.js";
import type { Comparison, OracleStratum } from "./compare.js";
import { buildProfileDraft, STATE_RICH_PROFILES, type StateRichProfile } from "./state-rich-profiles.js";

export { STATE_RICH_PROFILES, type StateRichProfile } from "./state-rich-profiles.js";

export const STATE_RICH_FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type StateRichFilingStatus = (typeof STATE_RICH_FILING_STATUSES)[number];

export const STATE_RICH_YEARS = [2024, 2025, 2026] as const;
export type StateRichYear = (typeof STATE_RICH_YEARS)[number];

export interface StateRichStratum extends OracleStratum {
  filingStatus: StateRichFilingStatus;
  state: FilingStateCode;
  taxYear: StateRichYear;
  profile: StateRichProfile;
}

export interface StateRichVector {
  taxsimid: number;
  draft: TaxReturnInputDraft;
  stratum: StateRichStratum;
}

export interface StateRichGeneratorOptions {
  states?: readonly FilingStateCode[];
  year?: StateRichYear;
  years?: readonly StateRichYear[];
}

export function parseStateFilter(raw?: string): FilingStateCode[] {
  if (!raw) return [...CALCULATED_STATES];
  const allowed = new Set<string>(CALCULATED_STATES);
  const parsed = raw
    .split(",")
    .map((part) => part.trim().toUpperCase())
    .filter(Boolean);
  if (parsed.length === 0) throw new Error("--states expects a comma-separated list of calculated state codes");
  const invalid = parsed.filter((code) => !allowed.has(code));
  if (invalid.length > 0) throw new Error(`Unsupported --states codes: ${invalid.join(", ")}`);
  return [...new Set(parsed)].filter((code): code is FilingStateCode => allowed.has(code));
}

export function generateStateRichVectors(options: StateRichGeneratorOptions = {}): StateRichVector[] {
  const states = options.states ?? CALCULATED_STATES;
  const years: readonly StateRichYear[] = options.years ?? (options.year ? [options.year] : [2025]);
  const vectors: StateRichVector[] = [];
  let taxsimid = 1;
  for (const taxYear of years) {
    for (const state of states) {
      for (const filingStatus of STATE_RICH_FILING_STATUSES) {
        for (const profile of STATE_RICH_PROFILES) {
          vectors.push({
            taxsimid: taxsimid++,
            draft: buildProfileDraft(state, taxYear, filingStatus, profile),
            stratum: { filingStatus, state, taxYear, profile },
          });
        }
      }
    }
  }
  return vectors;
}

export interface ProfileDiscrepancyStats {
  compared: number;
  outliers: number;
  maxAbsDiff: number;
}

export interface StateLeaderboardEntry {
  state: string;
  total: number;
  compared: number;
  scopeGaps: number;
  outliers: number;
  withinTolerance: number;
  maxAbsDiff: number;
  meanAbsDiff: number;
  profiles: Record<string, ProfileDiscrepancyStats>;
}

export interface StateRichLeaderboard {
  tolerance: number;
  stateCount: number;
  totalCompared: number;
  totalOutliers: number;
  totalScopeGaps: number;
  states: StateLeaderboardEntry[];
}

const roundDollars = (value: number) => Math.round(value * 100) / 100;

type StateBucket = Omit<StateLeaderboardEntry, "state" | "meanAbsDiff"> & { sumAbsDiff: number };

const emptyBucket = (): StateBucket => ({
  total: 0,
  compared: 0,
  scopeGaps: 0,
  outliers: 0,
  withinTolerance: 0,
  sumAbsDiff: 0,
  maxAbsDiff: 0,
  profiles: {},
});

export function buildStateLeaderboard(comparisons: readonly Comparison[], tolerance: number): StateRichLeaderboard {
  const byState = new Map<string, StateBucket>();

  for (const row of comparisons) {
    if (row.field !== "siitax" && row.field !== "return") continue;
    const state = row.stratum.state;
    const bucket = byState.get(state) ?? emptyBucket();
    byState.set(state, bucket);
    bucket.total++;

    if (row.category === "known_scope_gap" || row.externalDelta === undefined) {
      bucket.scopeGaps++;
      continue;
    }

    const absDiff = roundDollars(Math.abs(row.externalDelta));
    const isOutlier = absDiff > tolerance;
    bucket.compared++;
    bucket.sumAbsDiff += absDiff;
    if (absDiff > bucket.maxAbsDiff) bucket.maxAbsDiff = absDiff;
    if (isOutlier) bucket.outliers++;
    else bucket.withinTolerance++;

    const profile = row.stratum.profile;
    const profileStats = bucket.profiles[profile] ?? { compared: 0, outliers: 0, maxAbsDiff: 0 };
    profileStats.compared++;
    if (isOutlier) profileStats.outliers++;
    if (absDiff > profileStats.maxAbsDiff) profileStats.maxAbsDiff = absDiff;
    bucket.profiles[profile] = profileStats;
  }

  const states: StateLeaderboardEntry[] = [...byState.entries()]
    .map(([state, { sumAbsDiff, ...rest }]) => ({
      state,
      ...rest,
      maxAbsDiff: roundDollars(rest.maxAbsDiff),
      meanAbsDiff: rest.compared > 0 ? roundDollars(sumAbsDiff / rest.compared) : 0,
    }))
    .sort((left, right) => right.outliers - left.outliers || right.maxAbsDiff - left.maxAbsDiff || left.state.localeCompare(right.state));

  return {
    tolerance,
    stateCount: states.length,
    totalCompared: states.reduce((acc, entry) => acc + entry.compared, 0),
    totalOutliers: states.reduce((acc, entry) => acc + entry.outliers, 0),
    totalScopeGaps: states.reduce((acc, entry) => acc + entry.scopeGaps, 0),
    states,
  };
}

export function formatStateLeaderboard(leaderboard: StateRichLeaderboard, limit?: number): string {
  const rows = limit === undefined ? leaderboard.states : leaderboard.states.slice(0, limit);
  const header = "RANK  STATE  OUTLIERS  MAX_DIFF($)  MEAN_DIFF($)  TOP_PROFILES";
  const lines = [
    `State-Rich Discrepancy Leaderboard (${leaderboard.stateCount} states, ${leaderboard.totalCompared} compared, ${leaderboard.totalOutliers} outliers, tolerance=$${leaderboard.tolerance})`,
    header,
    "-".repeat(header.length),
  ];
  rows.forEach((entry, index) => {
    const topProfiles = Object.entries(entry.profiles)
      .filter(([, stats]) => stats.outliers > 0)
      .sort((left, right) => right[1].maxAbsDiff - left[1].maxAbsDiff)
      .slice(0, 3)
      .map(([name, stats]) => `${name}(${stats.outliers},$${stats.maxAbsDiff.toFixed(0)})`)
      .join(" ");
    lines.push(
      `${String(index + 1).padStart(4)}  ${entry.state.padEnd(5)}  ${`${entry.outliers}/${entry.compared}`.padStart(8)}  ${entry.maxAbsDiff.toFixed(2).padStart(11)}  ${entry.meanAbsDiff.toFixed(2).padStart(12)}  ${topProfiles || "-"}`,
    );
  });
  return lines.join("\n");
}
