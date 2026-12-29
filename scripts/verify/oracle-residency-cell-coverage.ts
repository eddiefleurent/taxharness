import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type RoundingMode, RoundingModeSchema, type TaxYear, TaxYearSchema } from "../../src/tax/core/tax-year.js";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.ts";
import { STATE_RICH_PROFILES } from "../oracles/state-rich.js";
import {
  assembleYearReadinessScorecard,
  type CalculationReadinessDenominator,
  compareLex,
  DEFAULT_EVIDENCE_MAX_AGE_DAYS,
  HOLDOUT_FIXTURES_RELATIVE_DIR,
  type HoldoutRoundingCoverage,
  isEvidenceTimestampStale,
  matchesEvidenceTag,
  normalizeNowMs,
  type OfficialPacketAvailabilityDenominator,
  oldestEvidenceTimestamp,
  type ResidencyRoundingCoverage,
  type VerifiedAccuracyDenominator,
  type YearReadinessScorecard,
  type YearReadinessScorecardOptions,
} from "./evidence-matrix-readiness.ts";

export {
  type CalculationReadinessDenominator,
  DEFAULT_EVIDENCE_MAX_AGE_DAYS,
  HOLDOUT_FIXTURES_RELATIVE_DIR,
  type HoldoutRoundingCoverage,
  isEvidenceTimestampStale,
  type OfficialPacketAvailabilityDenominator,
  type ResidencyRoundingCoverage,
  type VerifiedAccuracyDenominator,
  type YearReadinessScorecard,
  type YearReadinessScorecardOptions,
};

export const ORACLE_FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type OracleFilingStatus = (typeof ORACLE_FILING_STATUSES)[number];
export const ORACLE_RESIDENCY_MODES = ["full_year", "part_year", "nonresident"] as const;
export type OracleResidencyMode = (typeof ORACLE_RESIDENCY_MODES)[number];
export const ORACLE_ROUNDING_MODES = ["cents", "wholeDollar"] as const;
export type OracleSourceKind = "external_state_rich" | "formal_statutory_bigint";
export type OracleCellExecutionStatus = "passed" | "failed" | "missing";

export const EXTERNAL_EXECUTION_MANIFEST_RELATIVE_PATH = "reports/oracle-external/execution-manifest.json";
export const FORMAL_EXECUTION_MANIFEST_RELATIVE_PATH = "reports/formal-states/execution-manifest.json";

export interface OracleCellExecutionRecord {
  readonly id: string;
  readonly state: string;
  readonly filingStatus: OracleFilingStatus;
  readonly residency: OracleResidencyMode;
  readonly source: OracleSourceKind;
  readonly oracleModule: string;
  readonly status: "passed" | "failed";
  readonly checks: number;
  readonly taxYear?: TaxYear;
  readonly taxYears?: readonly TaxYear[];
  readonly roundingMode?: RoundingMode;
  readonly roundingModes?: readonly RoundingMode[];
  readonly failures?: readonly string[];
}

export interface OracleExecutionManifest {
  readonly schemaVersion: "1.0.0";
  readonly source: OracleSourceKind;
  readonly generatedAt: string;
  readonly gitSha?: string;
  readonly taxYear?: TaxYear;
  readonly taxYears?: readonly TaxYear[];
  readonly roundingMode?: RoundingMode;
  readonly roundingModes?: readonly RoundingMode[];
  readonly cells: readonly OracleCellExecutionRecord[];
}

export interface OracleResidencyCell {
  readonly id: string;
  readonly state: FilingStateCode;
  readonly filingStatus: OracleFilingStatus;
  readonly residency: OracleResidencyMode;
  readonly source: OracleSourceKind;
  readonly oracleModule: string;
  readonly executionStatus: OracleCellExecutionStatus;
  readonly checks: number;
  readonly covered: boolean;
  readonly taxYear?: TaxYear;
  readonly roundingMode?: RoundingMode;
  readonly generatedAt?: string;
  readonly stale?: boolean;
}

export interface OracleResidencyCoverageManifest {
  readonly schemaVersion: "1.0.0";
  readonly totalCells: number;
  readonly fullYearExternalCells: number;
  readonly formalStatutoryCells: number;
  readonly coveredCells: number;
  readonly taxYear?: TaxYear;
  readonly roundingMode?: RoundingMode;
  readonly maxAgeDays: number;
  readonly generatedAt?: string;
  readonly externalGeneratedAt?: string;
  readonly formalGeneratedAt?: string;
  readonly externalStale: boolean;
  readonly formalStale: boolean;
  readonly stale: boolean;
  readonly cells: readonly OracleResidencyCell[];
}

export interface OracleResidencyCoverageOptions {
  readonly root?: string;
  readonly externalManifestPath?: string;
  readonly formalManifestPath?: string;
  readonly taxYear?: TaxYear;
  readonly roundingMode?: RoundingMode;
  readonly now?: Date | string | number;
  readonly maxAgeDays?: number;
}

const ExecutionCellSchema = z.object({
  id: z.string().min(1),
  state: z.string().length(2),
  filingStatus: z.enum(ORACLE_FILING_STATUSES),
  residency: z.enum(ORACLE_RESIDENCY_MODES),
  source: z.enum(["external_state_rich", "formal_statutory_bigint"]),
  oracleModule: z.string().min(1),
  status: z.enum(["passed", "failed"]),
  checks: z.number().int().nonnegative(),
  taxYear: TaxYearSchema.optional(),
  taxYears: z.array(TaxYearSchema).optional(),
  roundingMode: RoundingModeSchema.optional(),
  roundingModes: z.array(RoundingModeSchema).optional(),
  failures: z.array(z.string()).optional(),
});

const ExecutionManifestSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  source: z.enum(["external_state_rich", "formal_statutory_bigint"]),
  generatedAt: z.string().min(1),
  gitSha: z.string().optional(),
  taxYear: TaxYearSchema.optional(),
  taxYears: z.array(TaxYearSchema).optional(),
  roundingMode: RoundingModeSchema.optional(),
  roundingModes: z.array(RoundingModeSchema).optional(),
  cells: z.array(ExecutionCellSchema),
});

type ManifestLoadResult =
  | { readonly state: "ok"; readonly manifest: OracleExecutionManifest; readonly byId: ReadonlyMap<string, OracleCellExecutionRecord> }
  | { readonly state: "missing" }
  | { readonly state: "invalid" };

function matchesFilters(
  record: OracleCellExecutionRecord,
  manifest: OracleExecutionManifest | undefined,
  taxYear: TaxYear | undefined,
  roundingMode: RoundingMode | undefined,
): boolean {
  return (
    matchesEvidenceTag(taxYear, record.taxYear, record.taxYears, manifest?.taxYear, manifest?.taxYears) &&
    matchesEvidenceTag(roundingMode, record.roundingMode, record.roundingModes, manifest?.roundingMode, manifest?.roundingModes)
  );
}

function loadExecutionManifest(root: string, relativePath: string, expectedSource: OracleSourceKind): ManifestLoadResult {
  const fullPath = join(root, relativePath);
  if (!existsSync(fullPath)) return { state: "missing" };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(fullPath, "utf8"));
  } catch {
    return { state: "invalid" };
  }
  const parsed = ExecutionManifestSchema.safeParse(raw);
  if (!parsed.success || parsed.data.source !== expectedSource) return { state: "invalid" };
  const byId = new Map<string, OracleCellExecutionRecord>();
  for (const cell of parsed.data.cells) {
    if (cell.source !== expectedSource || byId.has(cell.id)) return { state: "invalid" };
    byId.set(cell.id, cell);
  }
  return { state: "ok", manifest: parsed.data, byId };
}

function evaluateCell(
  state: FilingStateCode,
  filingStatus: OracleFilingStatus,
  residency: OracleResidencyMode,
  source: OracleSourceKind,
  record: OracleCellExecutionRecord | undefined,
  manifest: OracleExecutionManifest | undefined,
  options: OracleResidencyCoverageOptions,
  timestampStale: boolean,
  isCheckCountValid: (checks: number) => boolean,
): { readonly cell: OracleResidencyCell; readonly matched: boolean } {
  const valid =
    record !== undefined &&
    record.state === state &&
    record.filingStatus === filingStatus &&
    record.residency === residency &&
    matchesFilters(record, manifest, options.taxYear, options.roundingMode);
  const covered = valid && record.status === "passed" && isCheckCountValid(record.checks) && !record.failures?.length;
  const effectiveYear = options.taxYear ?? (valid ? (record.taxYear ?? manifest?.taxYear) : undefined);
  const effectiveRounding = options.roundingMode ?? (valid ? (record.roundingMode ?? manifest?.roundingMode) : undefined);
  return {
    matched: valid,
    cell: {
      id: `${state}:${filingStatus}:${residency}`,
      state,
      filingStatus,
      residency,
      source,
      oracleModule: valid ? record.oracleModule : "",
      executionStatus: valid ? record.status : "missing",
      checks: valid ? record.checks : 0,
      covered,
      ...(effectiveYear !== undefined ? { taxYear: effectiveYear } : {}),
      ...(effectiveRounding !== undefined ? { roundingMode: effectiveRounding } : {}),
      ...(valid && manifest ? { generatedAt: manifest.generatedAt, stale: timestampStale } : {}),
    },
  };
}

export function buildOracleResidencyCoverageManifest(options: OracleResidencyCoverageOptions = {}): OracleResidencyCoverageManifest {
  const root = options.root ?? process.cwd();
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_EVIDENCE_MAX_AGE_DAYS;
  const nowMs = normalizeNowMs(options.now);
  const extLoaded = loadExecutionManifest(
    root,
    options.externalManifestPath ?? EXTERNAL_EXECUTION_MANIFEST_RELATIVE_PATH,
    "external_state_rich",
  );
  const formalLoaded = loadExecutionManifest(
    root,
    options.formalManifestPath ?? FORMAL_EXECUTION_MANIFEST_RELATIVE_PATH,
    "formal_statutory_bigint",
  );
  const extManifest = extLoaded.state === "ok" ? extLoaded.manifest : undefined;
  const formalManifest = formalLoaded.state === "ok" ? formalLoaded.manifest : undefined;
  const extById = extLoaded.state === "ok" ? extLoaded.byId : new Map<string, OracleCellExecutionRecord>();
  const formalById = formalLoaded.state === "ok" ? formalLoaded.byId : new Map<string, OracleCellExecutionRecord>();
  const extTsStale = isEvidenceTimestampStale(extManifest?.generatedAt, nowMs, maxAgeDays);
  const formalTsStale = isEvidenceTimestampStale(formalManifest?.generatedAt, nowMs, maxAgeDays);
  const hasFilter = options.taxYear !== undefined || options.roundingMode !== undefined;
  let extMatched = 0;
  let formalMatched = 0;
  const cells: OracleResidencyCell[] = [];

  for (const state of [...CALCULATED_STATES].sort(compareLex)) {
    for (const filingStatus of ORACLE_FILING_STATUSES) {
      const ext = evaluateCell(
        state,
        filingStatus,
        "full_year",
        "external_state_rich",
        extById.get(`${state}:${filingStatus}:full_year`),
        extManifest,
        options,
        extTsStale,
        (c) => c === STATE_RICH_PROFILES.length,
      );
      if (ext.matched) extMatched += 1;
      cells.push(ext.cell);
      for (const residency of ["part_year", "nonresident"] as const) {
        const formal = evaluateCell(
          state,
          filingStatus,
          residency,
          "formal_statutory_bigint",
          formalById.get(`${state}:${filingStatus}:${residency}`),
          formalManifest,
          options,
          formalTsStale,
          (c) => c > 0,
        );
        if (formal.matched) formalMatched += 1;
        cells.push(formal.cell);
      }
    }
  }

  const externalStale = extTsStale || (hasFilter && extMatched === 0);
  const formalStale = formalTsStale || (hasFilter && formalMatched === 0);
  const generatedAt = oldestEvidenceTimestamp(extManifest?.generatedAt, formalManifest?.generatedAt);

  return {
    schemaVersion: "1.0.0",
    totalCells: cells.length,
    fullYearExternalCells: cells.filter((cell) => cell.residency === "full_year").length,
    formalStatutoryCells: cells.filter((cell) => cell.residency !== "full_year").length,
    coveredCells: cells.filter((cell) => cell.covered).length,
    ...(options.taxYear !== undefined ? { taxYear: options.taxYear } : {}),
    ...(options.roundingMode !== undefined ? { roundingMode: options.roundingMode } : {}),
    maxAgeDays,
    ...(generatedAt !== undefined ? { generatedAt } : {}),
    ...(extManifest ? { externalGeneratedAt: extManifest.generatedAt } : {}),
    ...(formalManifest ? { formalGeneratedAt: formalManifest.generatedAt } : {}),
    externalStale,
    formalStale,
    stale: externalStale || formalStale,
    cells,
  };
}

function summarizeResidency(manifest: OracleResidencyCoverageManifest): ResidencyRoundingCoverage {
  return {
    totalCells: manifest.totalCells,
    fullYearExternalCells: manifest.fullYearExternalCells,
    formalStatutoryCells: manifest.formalStatutoryCells,
    coveredCells: manifest.coveredCells,
    stale: manifest.stale,
    ...(manifest.externalGeneratedAt !== undefined ? { externalGeneratedAt: manifest.externalGeneratedAt } : {}),
    ...(manifest.formalGeneratedAt !== undefined ? { formalGeneratedAt: manifest.formalGeneratedAt } : {}),
  };
}

export function buildYearReadinessScorecard(options: YearReadinessScorecardOptions): YearReadinessScorecard {
  const root = options.root ?? process.cwd();
  const maxAgeDays = options.maxAgeDays ?? DEFAULT_EVIDENCE_MAX_AGE_DAYS;
  const nowMs = normalizeNowMs(options.now);
  const base = {
    root,
    taxYear: options.taxYear,
    now: nowMs,
    maxAgeDays,
    ...(options.externalManifestPath !== undefined ? { externalManifestPath: options.externalManifestPath } : {}),
    ...(options.formalManifestPath !== undefined ? { formalManifestPath: options.formalManifestPath } : {}),
  };
  return assembleYearReadinessScorecard({
    taxYear: options.taxYear,
    root,
    holdoutDir: options.holdoutDir ?? HOLDOUT_FIXTURES_RELATIVE_DIR,
    nowMs,
    maxAgeDays,
    provisionalParams: options.provisionalParams,
    centsResidency: summarizeResidency(buildOracleResidencyCoverageManifest({ ...base, roundingMode: "cents" })),
    wholeResidency: summarizeResidency(buildOracleResidencyCoverageManifest({ ...base, roundingMode: "wholeDollar" })),
  });
}
