import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.ts";
import { STATE_RICH_PROFILES } from "../oracles/state-rich.js";

export const ORACLE_FILING_STATUSES = ["single", "mfj", "mfs", "hoh", "qss"] as const;
export type OracleFilingStatus = (typeof ORACLE_FILING_STATUSES)[number];
export const ORACLE_RESIDENCY_MODES = ["full_year", "part_year", "nonresident"] as const;
export type OracleResidencyMode = (typeof ORACLE_RESIDENCY_MODES)[number];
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
  readonly failures?: readonly string[];
}

export interface OracleExecutionManifest {
  readonly schemaVersion: "1.0.0";
  readonly source: OracleSourceKind;
  readonly generatedAt: string;
  readonly gitSha?: string;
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
}

export interface OracleResidencyCoverageManifest {
  readonly schemaVersion: "1.0.0";
  readonly totalCells: number;
  readonly fullYearExternalCells: number;
  readonly formalStatutoryCells: number;
  readonly coveredCells: number;
  readonly cells: readonly OracleResidencyCell[];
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
  failures: z.array(z.string()).optional(),
});

const ExecutionManifestSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  source: z.enum(["external_state_rich", "formal_statutory_bigint"]),
  generatedAt: z.string().min(1),
  gitSha: z.string().optional(),
  cells: z.array(ExecutionCellSchema),
});

type ManifestLoadResult =
  | {
      readonly state: "ok";
      readonly path: string;
      readonly manifest: OracleExecutionManifest;
      readonly byId: ReadonlyMap<string, OracleCellExecutionRecord>;
    }
  | { readonly state: "missing"; readonly path: string }
  | { readonly state: "invalid"; readonly path: string; readonly error: string };

function compareLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function loadExecutionManifest(root: string, relativePath: string, expectedSource: OracleSourceKind): ManifestLoadResult {
  const fullPath = join(root, relativePath);
  if (!existsSync(fullPath)) return { state: "missing", path: relativePath };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(fullPath, "utf8"));
  } catch (error) {
    return { state: "invalid", path: relativePath, error: error instanceof Error ? error.message : String(error) };
  }
  const parsed = ExecutionManifestSchema.safeParse(raw);
  if (!parsed.success) return { state: "invalid", path: relativePath, error: parsed.error.message };
  if (parsed.data.source !== expectedSource) {
    return { state: "invalid", path: relativePath, error: `expected source ${expectedSource}, got ${parsed.data.source}` };
  }
  const byId = new Map<string, OracleCellExecutionRecord>();
  for (const cell of parsed.data.cells) {
    if (cell.source !== expectedSource || byId.has(cell.id)) {
      return { state: "invalid", path: relativePath, error: `invalid or duplicate cell ${cell.id}` };
    }
    byId.set(cell.id, cell);
  }
  return { state: "ok", path: relativePath, manifest: parsed.data, byId };
}

export function buildOracleResidencyCoverageManifest(
  options: { readonly root?: string; readonly externalManifestPath?: string; readonly formalManifestPath?: string } = {},
): OracleResidencyCoverageManifest {
  const root = options.root ?? process.cwd();
  const externalRel = options.externalManifestPath ?? EXTERNAL_EXECUTION_MANIFEST_RELATIVE_PATH;
  const formalRel = options.formalManifestPath ?? FORMAL_EXECUTION_MANIFEST_RELATIVE_PATH;
  const externalLoaded = loadExecutionManifest(root, externalRel, "external_state_rich");
  const formalLoaded = loadExecutionManifest(root, formalRel, "formal_statutory_bigint");
  const externalById = externalLoaded.state === "ok" ? externalLoaded.byId : new Map<string, OracleCellExecutionRecord>();
  const formalById = formalLoaded.state === "ok" ? formalLoaded.byId : new Map<string, OracleCellExecutionRecord>();
  const sortedStates = [...CALCULATED_STATES].sort(compareLex);
  const cells: OracleResidencyCell[] = [];

  for (const state of sortedStates) {
    for (const filingStatus of ORACLE_FILING_STATUSES) {
      const fullYearId = `${state}:${filingStatus}:full_year`;
      const extRecord = externalById.get(fullYearId);
      const extValid =
        extRecord !== undefined &&
        extRecord.state === state &&
        extRecord.filingStatus === filingStatus &&
        extRecord.residency === "full_year";
      const extCovered =
        extValid && extRecord.status === "passed" && extRecord.checks === STATE_RICH_PROFILES.length && !extRecord.failures?.length;
      cells.push({
        id: fullYearId,
        state,
        filingStatus,
        residency: "full_year",
        source: "external_state_rich",
        oracleModule: extValid ? extRecord.oracleModule : "",
        executionStatus: extValid ? extRecord.status : "missing",
        checks: extValid ? extRecord.checks : 0,
        covered: extCovered,
      });

      for (const residency of ["part_year", "nonresident"] as const) {
        const formalId = `${state}:${filingStatus}:${residency}`;
        const formalRecord = formalById.get(formalId);
        const formalValid =
          formalRecord !== undefined &&
          formalRecord.state === state &&
          formalRecord.filingStatus === filingStatus &&
          formalRecord.residency === residency;
        const formalCovered = formalValid && formalRecord.status === "passed" && formalRecord.checks > 0 && !formalRecord.failures?.length;
        cells.push({
          id: formalId,
          state,
          filingStatus,
          residency,
          source: "formal_statutory_bigint",
          oracleModule: formalValid ? formalRecord.oracleModule : "",
          executionStatus: formalValid ? formalRecord.status : "missing",
          checks: formalValid ? formalRecord.checks : 0,
          covered: formalCovered,
        });
      }
    }
  }

  const fullYearExternalCells = cells.filter((cell) => cell.residency === "full_year").length;
  const formalStatutoryCells = cells.filter((cell) => cell.residency !== "full_year").length;
  const coveredCells = cells.filter((cell) => cell.covered).length;

  return { schemaVersion: "1.0.0", totalCells: cells.length, fullYearExternalCells, formalStatutoryCells, coveredCells, cells };
}
