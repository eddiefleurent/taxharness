import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.js";
import type { Comparison, OracleStratum } from "./compare.js";

export const STATE_RICH_PROFILES = [
  "standard_w2",
  "itemized",
  "senior_ss",
  "retiree_1099r",
  "investor_ltcg",
  "self_employed",
  "low_income_family",
  "high_income",
] as const;

export type StateRichProfile = (typeof STATE_RICH_PROFILES)[number];

export const STATE_RICH_FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type StateRichFilingStatus = (typeof STATE_RICH_FILING_STATUSES)[number];

export const STATE_RICH_YEARS = [2024, 2025] as const;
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

function w2(id: string, owner: "primary" | "spouse", box1WagesCents: number) {
  return { id, owner, employer: "Synthetic Corp", box1WagesCents, box2FedWithheldCents: 0 };
}

function hohDependent() {
  return {
    federalDependentCredits: {
      dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
      primaryTin: "work_ssn" as const,
      specialSituations: false,
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    },
  };
}

function buildProfileDraft(
  state: FilingStateCode,
  taxYear: StateRichYear,
  filingStatus: StateRichFilingStatus,
  profile: StateRichProfile,
): TaxReturnInputDraft {
  const joint = filingStatus === "mfj";
  const schemaStatus: FilingStatus = filingStatus === "qss" ? "mfj" : filingStatus;
  const qssExtra = filingStatus === "qss" ? { qualifyingSurvivingSpouse: true, ...hohDependent() } : {};
  const base: TaxReturnInputDraft = { taxYear, state, filingStatus: schemaStatus, ...(filingStatus === "hoh" ? hohDependent() : qssExtra) };

  switch (profile) {
    case "standard_w2":
      return { ...base, w2s: [w2("w2-p", "primary", 6_500_000), ...(joint ? [w2("w2-s", "spouse", 4_500_000)] : [])] };

    case "itemized":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 14_000_000), ...(joint ? [w2("w2-s", "spouse", 8_000_000)] : [])],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 2_200_000,
          realEstateTaxesCents: 900_000,
          charitableCashCents: 600_000,
        },
      };

    case "senior_ss":
      return {
        ...base,
        primaryAge: 67,
        ...(joint ? { spouseAge: 67 } : {}),
        w2s: [w2("w2-p", "primary", 3_000_000), ...(joint ? [w2("w2-s", "spouse", 1_500_000)] : [])],
        ssa1099s: [
          { box5NetBenefitsCents: 2_800_000, recipient: "primary" },
          ...(joint ? [{ box5NetBenefitsCents: 1_800_000, recipient: "spouse" as const }] : []),
        ],
      };

    case "retiree_1099r":
      return {
        ...base,
        primaryAge: 67,
        ...(joint ? { spouseAge: 67 } : {}),
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: 200_000, owner: "primary" }],
        form1099Rs: [
          {
            id: "r-pension",
            payer: "Synthetic Pension Trust",
            box1GrossDistributionCents: 4_500_000,
            box2aTaxableAmountCents: 4_500_000,
            box7DistributionCode: "7",
            iraSepSimple: false,
            owner: "primary",
          },
          {
            id: "r-ira",
            payer: "Synthetic IRA Custodian",
            box1GrossDistributionCents: 1_500_000,
            box2aTaxableAmountCents: 1_500_000,
            box7DistributionCode: "7",
            iraSepSimple: true,
            owner: joint ? "spouse" : "primary",
          },
        ],
      };

    case "investor_ltcg":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 8_500_000), ...(joint ? [w2("w2-s", "spouse", 4_000_000)] : [])],
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: 300_000 }],
        form1099Divs: [
          { id: "div-1", payer: "Synthetic Index Fund", box1aOrdinaryDividendsCents: 1_200_000, box1bQualifiedDividendsCents: 1_000_000 },
        ],
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Index ETF",
            term: "long",
            proceedsCents: 12_000_000,
            costBasisCents: 7_000_000,
          },
        ],
      };

    case "self_employed":
      return {
        ...base,
        scheduleCNetProfitCents: 9_500_000,
        scheduleCOwner: "primary",
        ...(joint ? { w2s: [w2("w2-s", "spouse", 2_500_000)] } : {}),
      };

    case "low_income_family":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 2_800_000), ...(joint ? [w2("w2-s", "spouse", 1_200_000)] : [])],
        federalDependentCredits: {
          dependents: [
            { age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
            { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          ],
          primaryTin: "work_ssn",
          ...(joint ? { spouseTin: "work_ssn" as const } : {}),
          specialSituations: false,
        },
        dependentCareExpensesCents: 400_000,
        dependentCareQualifyingPersons: 2,
        earnedIncomeCredit: {
          qualifyingChildrenCount: 2,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
        },
      };

    case "high_income":
      return {
        ...base,
        w2s: [w2("w2-p", "primary", 65_000_000), ...(joint ? [w2("w2-s", "spouse", 35_000_000)] : [])],
        form1099Divs: [
          { id: "div-hi", payer: "Synthetic Equity Fund", box1aOrdinaryDividendsCents: 4_000_000, box1bQualifiedDividendsCents: 4_000_000 },
        ],
        capitalLots: [
          {
            id: "lot-hi",
            source: "1099-b",
            broker: "Synthetic Broker",
            description: "Growth Equity",
            term: "long",
            proceedsCents: 30_000_000,
            costBasisCents: 10_000_000,
          },
        ],
      };
  }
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
