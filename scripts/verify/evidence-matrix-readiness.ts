import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hasOfficialAcroFormTemplates, SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";
import { type RoundingMode, RoundingModeSchema, type TaxYear, TaxYearSchema } from "../../src/tax/core/tax-year.js";
import { PROVISIONAL_2026_PARAMS, type ProvisionalParamEntry } from "../../src/tax/states/provisional-params.js";
import { CALCULATED_STATES, NO_INCOME_TAX_STATES } from "../../src/tax/states/registry.ts";

export const HOLDOUT_FIXTURES_RELATIVE_DIR = "tests/fixtures/holdout";
export const DEFAULT_EVIDENCE_MAX_AGE_DAYS = 30;
const MS_PER_DAY = 86_400_000;

export interface CalculationReadinessDenominator {
  readonly calculatedStates: number;
  readonly noIncomeTaxStates: number;
  readonly totalJurisdictions: number;
  readonly confirmedProvisionalParams: number;
  readonly blockingProvisionalParams: number;
  readonly blockingProvisionalStates: readonly string[];
  readonly blockingParamCodes: readonly string[];
  readonly hasBlockingProvisionalParams: boolean;
}

export interface HoldoutRoundingCoverage {
  readonly fixtureCount: number;
  readonly statesCovered: readonly string[];
  readonly knownDiscrepancyCount: number;
}

export interface ResidencyRoundingCoverage {
  readonly totalCells: number;
  readonly fullYearExternalCells: number;
  readonly formalStatutoryCells: number;
  readonly coveredCells: number;
  readonly stale: boolean;
  readonly externalGeneratedAt?: string;
  readonly formalGeneratedAt?: string;
}

export interface VerifiedAccuracyDenominator {
  readonly totalResidencyCells: number;
  readonly residencyByRoundingMode: Readonly<Record<RoundingMode, ResidencyRoundingCoverage>>;
  readonly holdoutByRoundingMode: Readonly<Record<RoundingMode, HoldoutRoundingCoverage>>;
  readonly totalHoldoutFixtures: number;
  readonly latestHoldoutFrozenAt?: string;
}

export interface OfficialPacketAvailabilityDenominator {
  readonly supportedAcroFormYears: readonly number[];
  readonly hasOfficialTemplates: boolean;
  readonly status: "official_acroform_supported" | "worksheet_fallback_only";
}

export interface YearReadinessScorecard {
  readonly schemaVersion: "1.0.0";
  readonly taxYear: TaxYear;
  readonly evaluatedAt: string;
  readonly maxAgeDays: number;
  readonly calculationReadiness: CalculationReadinessDenominator;
  readonly verifiedAccuracy: VerifiedAccuracyDenominator;
  readonly officialPacketAvailability: OfficialPacketAvailabilityDenominator;
}

export interface YearReadinessScorecardOptions {
  readonly taxYear: TaxYear;
  readonly root?: string;
  readonly externalManifestPath?: string;
  readonly formalManifestPath?: string;
  readonly holdoutDir?: string;
  readonly now?: Date | string | number;
  readonly maxAgeDays?: number;
  readonly provisionalParams?: Readonly<Record<string, ProvisionalParamEntry>>;
}

const HoldoutSummaryEntrySchema = z.object({
  taxYear: TaxYearSchema,
  frozenAt: z.string().min(1).optional(),
  knownDiscrepancy: z.union([z.unknown(), z.array(z.unknown())]).optional(),
  input: z.object({
    roundingMode: RoundingModeSchema.optional(),
    state: z.string().optional(),
    partYearStates: z.array(z.object({ state: z.string() })).optional(),
  }),
});

export function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function normalizeNowMs(now: Date | string | number | undefined): number {
  if (now === undefined) return Date.now();
  if (now instanceof Date) return now.getTime();
  return typeof now === "number" ? now : Date.parse(now);
}

export function isEvidenceTimestampStale(generatedAt: string | undefined, nowMs: number, maxAgeDays: number): boolean {
  if (!generatedAt || !Number.isFinite(nowMs) || !Number.isFinite(maxAgeDays) || maxAgeDays < 0) return true;
  const parsed = Date.parse(generatedAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed > maxAgeDays * MS_PER_DAY;
}

function listHoldoutJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const fullPath = join(dir, entry.name);
      return entry.isDirectory() ? listHoldoutJsonFiles(fullPath) : entry.isFile() && entry.name.endsWith(".json") ? [fullPath] : [];
    })
    .sort(compareLex);
}

export function summarizeHoldoutCoverage(
  root: string,
  holdoutDir: string,
  taxYear: TaxYear,
): {
  readonly byRoundingMode: Record<RoundingMode, HoldoutRoundingCoverage>;
  readonly totalFixtures: number;
  readonly latestFrozenAt?: string;
} {
  const buckets: Record<RoundingMode, { fixtures: number; states: Set<string>; discrepancies: number }> = {
    cents: { fixtures: 0, states: new Set(), discrepancies: 0 },
    wholeDollar: { fixtures: 0, states: new Set(), discrepancies: 0 },
  };
  let latestFrozenAt: string | undefined;
  let totalFixtures = 0;

  for (const file of listHoldoutJsonFiles(join(root, holdoutDir))) {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const parsed = z.array(HoldoutSummaryEntrySchema).safeParse(raw);
    if (!parsed.success) continue;
    for (const entry of parsed.data) {
      if (entry.taxYear !== taxYear) continue;
      totalFixtures += 1;
      const mode: RoundingMode = entry.input.roundingMode ?? "cents";
      const bucket = buckets[mode];
      bucket.fixtures += 1;
      if (entry.input.state && entry.input.state !== "none") bucket.states.add(entry.input.state);
      for (const py of entry.input.partYearStates ?? []) {
        if (py.state && py.state !== "none") bucket.states.add(py.state);
      }
      if (entry.knownDiscrepancy !== undefined) {
        bucket.discrepancies += Array.isArray(entry.knownDiscrepancy) ? entry.knownDiscrepancy.length : 1;
      }
      if (entry.frozenAt && (!latestFrozenAt || compareLex(entry.frozenAt, latestFrozenAt) > 0)) {
        latestFrozenAt = entry.frozenAt;
      }
    }
  }

  return {
    byRoundingMode: {
      cents: {
        fixtureCount: buckets.cents.fixtures,
        statesCovered: [...buckets.cents.states].sort(compareLex),
        knownDiscrepancyCount: buckets.cents.discrepancies,
      },
      wholeDollar: {
        fixtureCount: buckets.wholeDollar.fixtures,
        statesCovered: [...buckets.wholeDollar.states].sort(compareLex),
        knownDiscrepancyCount: buckets.wholeDollar.discrepancies,
      },
    },
    totalFixtures,
    ...(latestFrozenAt !== undefined ? { latestFrozenAt } : {}),
  };
}

export function summarizeCalculationReadiness(
  taxYear: TaxYear,
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>> = PROVISIONAL_2026_PARAMS,
): CalculationReadinessDenominator {
  const entries = Object.values(provisionalParams).filter((entry) => entry.taxYear === taxYear);
  const blocking = entries.filter((entry) => entry.status !== "confirmed");
  const confirmed = entries.filter((entry) => entry.status === "confirmed");
  return {
    calculatedStates: CALCULATED_STATES.length,
    noIncomeTaxStates: NO_INCOME_TAX_STATES.length,
    totalJurisdictions: CALCULATED_STATES.length + NO_INCOME_TAX_STATES.length,
    confirmedProvisionalParams: confirmed.length,
    blockingProvisionalParams: blocking.length,
    blockingProvisionalStates: [...new Set(blocking.map((entry) => entry.state))].sort(compareLex),
    blockingParamCodes: blocking.map((entry) => entry.code).sort(compareLex),
    hasBlockingProvisionalParams: blocking.length > 0,
  };
}

export function summarizeOfficialPacketAvailability(taxYear: TaxYear): OfficialPacketAvailabilityDenominator {
  const hasOfficialTemplates = hasOfficialAcroFormTemplates(taxYear);
  return {
    supportedAcroFormYears: [...SUPPORTED_ACROFORM_YEARS],
    hasOfficialTemplates,
    status: hasOfficialTemplates ? "official_acroform_supported" : "worksheet_fallback_only",
  };
}

export function assembleYearReadinessScorecard(params: {
  readonly taxYear: TaxYear;
  readonly root: string;
  readonly holdoutDir: string;
  readonly nowMs: number;
  readonly maxAgeDays: number;
  readonly provisionalParams?: Readonly<Record<string, ProvisionalParamEntry>>;
  readonly centsResidency: ResidencyRoundingCoverage;
  readonly wholeResidency: ResidencyRoundingCoverage;
}): YearReadinessScorecard {
  const holdout = summarizeHoldoutCoverage(params.root, params.holdoutDir, params.taxYear);
  return {
    schemaVersion: "1.0.0",
    taxYear: params.taxYear,
    evaluatedAt: new Date(params.nowMs).toISOString(),
    maxAgeDays: params.maxAgeDays,
    calculationReadiness: summarizeCalculationReadiness(params.taxYear, params.provisionalParams),
    verifiedAccuracy: {
      totalResidencyCells: params.wholeResidency.totalCells,
      residencyByRoundingMode: { cents: params.centsResidency, wholeDollar: params.wholeResidency },
      holdoutByRoundingMode: holdout.byRoundingMode,
      totalHoldoutFixtures: holdout.totalFixtures,
      ...(holdout.latestFrozenAt !== undefined ? { latestHoldoutFrozenAt: holdout.latestFrozenAt } : {}),
    },
    officialPacketAvailability: summarizeOfficialPacketAvailability(params.taxYear),
  };
}

export function matchesEvidenceTag<T>(
  filter: T | undefined,
  recSingle: T | undefined,
  recList: readonly T[] | undefined,
  manSingle: T | undefined,
  manList: readonly T[] | undefined,
): boolean {
  if (filter === undefined) return true;
  if (recSingle !== undefined || recList !== undefined) {
    return recSingle === filter || (recList?.includes(filter) ?? false);
  }
  return manSingle === filter || (manList?.includes(filter) ?? false);
}

export function oldestEvidenceTimestamp(a: string | undefined, b: string | undefined): string | undefined {
  if (!a || !b) return undefined;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (!Number.isFinite(aMs) || !Number.isFinite(bMs)) return undefined;
  return aMs <= bMs ? a : b;
}
