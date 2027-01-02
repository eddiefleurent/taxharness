import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildOracleResidencyCoverageManifest,
  buildYearReadinessScorecard,
  isEvidenceTimestampStale,
  ORACLE_FILING_STATUSES,
  type OracleCellExecutionRecord,
} from "../../scripts/verify/oracle-residency-cell-coverage.ts";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";
import { PROVISIONAL_2026_PARAMS } from "../../src/tax/states/provisional-params.js";
import { CALCULATED_STATES, NO_INCOME_TAX_STATES } from "../../src/tax/states/registry.ts";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "evidence-matrix-"));
  tempDirs.push(dir);
  return dir;
}

function writeManifests(
  root: string,
  options: { readonly external?: Record<string, unknown>; readonly formal?: Record<string, unknown> },
): void {
  if (options.external) {
    mkdirSync(join(root, "reports/oracle-external"), { recursive: true });
    writeFileSync(join(root, "reports/oracle-external/execution-manifest.json"), JSON.stringify(options.external));
  }
  if (options.formal) {
    mkdirSync(join(root, "reports/formal-states"), { recursive: true });
    writeFileSync(join(root, "reports/formal-states/execution-manifest.json"), JSON.stringify(options.formal));
  }
}

function makeAllRecords(
  source: "external_state_rich" | "formal_statutory_bigint",
  overrides: Partial<OracleCellExecutionRecord> = {},
): OracleCellExecutionRecord[] {
  const residencies = source === "external_state_rich" ? (["full_year"] as const) : (["part_year", "nonresident"] as const);
  const oracleModule = source === "external_state_rich" ? "scripts/oracles/state-rich.ts" : "formal/states/check-state-tax.ts";
  const checks = source === "external_state_rich" ? 12 : 10;
  const rows: OracleCellExecutionRecord[] = [];
  for (const state of CALCULATED_STATES) {
    for (const filingStatus of ORACLE_FILING_STATUSES) {
      for (const residency of residencies) {
        rows.push({
          id: `${state}:${filingStatus}:${residency}`,
          state,
          filingStatus,
          residency,
          source,
          oracleModule,
          status: "passed",
          checks,
          ...overrides,
        });
      }
    }
  }
  return rows;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("evidence matrix residency coverage and freshness", () => {
  it("preserves backwards compatibility with untagged v1.0.0 manifests", () => {
    const root = makeTempRoot();
    const generatedAt = "2026-12-20T00:00:00.000Z";
    writeManifests(root, {
      external: { schemaVersion: "1.0.0", source: "external_state_rich", generatedAt, cells: makeAllRecords("external_state_rich") },
      formal: { schemaVersion: "1.0.0", source: "formal_statutory_bigint", generatedAt, cells: makeAllRecords("formal_statutory_bigint") },
    });
    const manifest = buildOracleResidencyCoverageManifest({ root, now: "2026-12-28T00:00:00.000Z", maxAgeDays: 14 });
    expect(manifest.schemaVersion).toBe("1.0.0");
    expect(manifest.totalCells).toBe(CALCULATED_STATES.length * ORACLE_FILING_STATUSES.length * 3);
    expect(manifest.fullYearExternalCells).toBe(CALCULATED_STATES.length * ORACLE_FILING_STATUSES.length);
    expect(manifest.formalStatutoryCells).toBe(CALCULATED_STATES.length * ORACLE_FILING_STATUSES.length * 2);
    expect(manifest.coveredCells).toBe(manifest.totalCells);
    expect(manifest.externalStale).toBe(false);
    expect(manifest.formalStale).toBe(false);
    expect(manifest.stale).toBe(false);
    expect(manifest.generatedAt).toBe(generatedAt);
  });

  it("detects missing, expired, boundary, and malformed evidence timestamps", () => {
    const nowMs = Date.parse("2026-12-28T12:00:00.000Z");
    const dayMs = 86_400_000;
    expect(isEvidenceTimestampStale(undefined, nowMs, 7)).toBe(true);
    expect(isEvidenceTimestampStale("not-a-date", nowMs, 7)).toBe(true);
    expect(isEvidenceTimestampStale(new Date(nowMs - 7 * dayMs).toISOString(), nowMs, -1)).toBe(true);
    expect(isEvidenceTimestampStale(new Date(nowMs - 7 * dayMs).toISOString(), nowMs, 7)).toBe(false);
    expect(isEvidenceTimestampStale(new Date(nowMs - 7 * dayMs - 1).toISOString(), nowMs, 7)).toBe(true);

    const missingRoot = makeTempRoot();
    const missing = buildOracleResidencyCoverageManifest({ root: missingRoot, now: nowMs, maxAgeDays: 7 });
    expect(missing.coveredCells).toBe(0);
    expect(missing.externalStale).toBe(true);
    expect(missing.formalStale).toBe(true);
    expect(missing.stale).toBe(true);
    expect(missing.generatedAt).toBeUndefined();

    const mixedRoot = makeTempRoot();
    const freshTs = "2026-12-27T12:00:00.000Z";
    const oldTs = "2026-11-01T12:00:00.000Z";
    writeManifests(mixedRoot, {
      external: {
        schemaVersion: "1.0.0",
        source: "external_state_rich",
        generatedAt: freshTs,
        cells: makeAllRecords("external_state_rich"),
      },
      formal: {
        schemaVersion: "1.0.0",
        source: "formal_statutory_bigint",
        generatedAt: oldTs,
        cells: makeAllRecords("formal_statutory_bigint"),
      },
    });
    const mixed = buildOracleResidencyCoverageManifest({ root: mixedRoot, now: nowMs, maxAgeDays: 14 });
    expect(mixed.externalStale).toBe(false);
    expect(mixed.formalStale).toBe(true);
    expect(mixed.stale).toBe(true);
    expect(mixed.generatedAt).toBe(oldTs);
  });

  it("filters coverage by taxYear and roundingMode without accepting untagged manifests", () => {
    const root = makeTempRoot();
    const now = "2026-12-28T00:00:00.000Z";
    writeManifests(root, {
      external: { schemaVersion: "1.0.0", source: "external_state_rich", generatedAt: now, cells: makeAllRecords("external_state_rich") },
      formal: {
        schemaVersion: "1.0.0",
        source: "formal_statutory_bigint",
        generatedAt: now,
        cells: makeAllRecords("formal_statutory_bigint"),
      },
    });
    const untaggedFiltered = buildOracleResidencyCoverageManifest({ root, taxYear: 2025, roundingMode: "wholeDollar", now });
    expect(untaggedFiltered.coveredCells).toBe(0);
    expect(untaggedFiltered.stale).toBe(true);

    const taggedRoot = makeTempRoot();
    writeManifests(taggedRoot, {
      external: {
        schemaVersion: "1.0.0",
        source: "external_state_rich",
        generatedAt: now,
        taxYear: 2025,
        roundingMode: "wholeDollar",
        cells: makeAllRecords("external_state_rich").map((cell) =>
          cell.state === "CA" ? { ...cell, taxYear: 2026, roundingMode: "cents" as const } : cell,
        ),
      },
      formal: {
        schemaVersion: "1.0.0",
        source: "formal_statutory_bigint",
        generatedAt: now,
        taxYear: 2025,
        roundingMode: "wholeDollar",
        cells: makeAllRecords("formal_statutory_bigint"),
      },
    });

    const y2025Whole = buildOracleResidencyCoverageManifest({ root: taggedRoot, taxYear: 2025, roundingMode: "wholeDollar", now });
    expect(y2025Whole.taxYear).toBe(2025);
    expect(y2025Whole.roundingMode).toBe("wholeDollar");
    expect(y2025Whole.coveredCells).toBe(y2025Whole.totalCells - ORACLE_FILING_STATUSES.length);
    expect(y2025Whole.stale).toBe(false);

    const y2026Cents = buildOracleResidencyCoverageManifest({ root: taggedRoot, taxYear: 2026, roundingMode: "cents", now });
    expect(y2026Cents.coveredCells).toBe(ORACLE_FILING_STATUSES.length);
    expect(y2026Cents.externalStale).toBe(false);
    expect(y2026Cents.formalStale).toBe(true);
    expect(y2026Cents.stale).toBe(true);
  });
});

describe("year readiness scorecard", () => {
  it("separates calculation readiness, verified accuracy, and official packet availability for 2025 vs 2026", () => {
    const now = "2026-12-28T12:00:00.000Z";
    const s2025 = buildYearReadinessScorecard({ taxYear: 2025, now });
    const s2026 = buildYearReadinessScorecard({ taxYear: 2026, now });

    const expectedBlocking2026 = Object.values(PROVISIONAL_2026_PARAMS).filter(
      (entry) => entry.taxYear === 2026 && entry.status !== "confirmed",
    );
    const expectedConfirmed2026 = Object.values(PROVISIONAL_2026_PARAMS).filter(
      (entry) => entry.taxYear === 2026 && entry.status === "confirmed",
    );

    expect(s2025.calculationReadiness.calculatedStates).toBe(CALCULATED_STATES.length);
    expect(s2025.calculationReadiness.noIncomeTaxStates).toBe(NO_INCOME_TAX_STATES.length);
    expect(s2025.calculationReadiness.totalJurisdictions).toBe(CALCULATED_STATES.length + NO_INCOME_TAX_STATES.length);
    expect(s2025.calculationReadiness.blockingProvisionalParams).toBe(0);
    expect(s2025.calculationReadiness.blockingProvisionalStates).toEqual([]);
    expect(s2025.calculationReadiness.hasBlockingProvisionalParams).toBe(false);

    expect(s2026.calculationReadiness.calculatedStates).toBe(CALCULATED_STATES.length);
    expect(s2026.calculationReadiness.confirmedProvisionalParams).toBe(expectedConfirmed2026.length);
    expect(s2026.calculationReadiness.blockingProvisionalParams).toBe(expectedBlocking2026.length);
    expect(s2026.calculationReadiness.blockingProvisionalStates).toEqual(
      [...new Set(expectedBlocking2026.map((entry) => entry.state))].sort(),
    );
    expect(s2026.calculationReadiness.hasBlockingProvisionalParams).toBe(expectedBlocking2026.length > 0);

    expect(s2025.verifiedAccuracy.totalResidencyCells).toBe(CALCULATED_STATES.length * ORACLE_FILING_STATUSES.length * 3);
    expect(s2025.verifiedAccuracy.holdoutByRoundingMode.wholeDollar.fixtureCount).toBeGreaterThan(0);
    expect(s2025.verifiedAccuracy.holdoutByRoundingMode.cents.fixtureCount).toBe(0);
    expect(s2026.verifiedAccuracy.holdoutByRoundingMode.wholeDollar.fixtureCount).toBeGreaterThan(0);
    expect(s2026.verifiedAccuracy.holdoutByRoundingMode.cents.fixtureCount).toBe(0);
    expect(s2025.verifiedAccuracy.totalHoldoutFixtures).toBeGreaterThan(s2026.verifiedAccuracy.totalHoldoutFixtures);

    expect(s2025.officialPacketAvailability.supportedAcroFormYears).toEqual([...SUPPORTED_ACROFORM_YEARS]);
    expect(s2025.officialPacketAvailability.hasOfficialTemplates).toBe(true);
    expect(s2025.officialPacketAvailability.status).toBe("official_acroform_supported");

    expect(s2026.officialPacketAvailability.hasOfficialTemplates).toBe(false);
    expect(s2026.officialPacketAvailability.status).toBe("worksheet_fallback_only");
  });

  it("tracks rounding-mode residency coverage and provisional params dynamically", () => {
    const root = makeTempRoot();
    const now = "2026-12-28T12:00:00.000Z";
    writeManifests(root, {
      external: {
        schemaVersion: "1.0.0",
        source: "external_state_rich",
        generatedAt: now,
        taxYear: 2026,
        roundingMode: "wholeDollar",
        cells: makeAllRecords("external_state_rich"),
      },
      formal: {
        schemaVersion: "1.0.0",
        source: "formal_statutory_bigint",
        generatedAt: now,
        taxYear: 2026,
        roundingMode: "wholeDollar",
        cells: makeAllRecords("formal_statutory_bigint"),
      },
    });
    const holdoutDir = "holdout";
    mkdirSync(join(root, holdoutDir), { recursive: true });
    writeFileSync(
      join(root, holdoutDir, "sample.json"),
      JSON.stringify([
        { taxYear: 2026, frozenAt: "2026-12-20", input: { roundingMode: "wholeDollar", state: "NC" } },
        { taxYear: 2026, frozenAt: "2026-12-25", input: { state: "CA" } },
        { taxYear: 2025, frozenAt: "2026-12-26", input: { roundingMode: "cents", state: "NY" } },
      ]),
    );

    const allConfirmed = Object.fromEntries(
      Object.entries(PROVISIONAL_2026_PARAMS).map(([key, entry]) => [key, { ...entry, status: "confirmed" as const }]),
    );

    const scorecard = buildYearReadinessScorecard({ taxYear: 2026, root, holdoutDir, now, maxAgeDays: 7, provisionalParams: allConfirmed });
    expect(scorecard.calculationReadiness.blockingProvisionalParams).toBe(0);
    expect(scorecard.calculationReadiness.hasBlockingProvisionalParams).toBe(false);
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.wholeDollar.coveredCells).toBe(
      scorecard.verifiedAccuracy.totalResidencyCells,
    );
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.wholeDollar.stale).toBe(false);
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.cents.coveredCells).toBe(0);
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.cents.stale).toBe(true);
    expect(scorecard.verifiedAccuracy.holdoutByRoundingMode.wholeDollar.fixtureCount).toBe(1);
    expect(scorecard.verifiedAccuracy.holdoutByRoundingMode.wholeDollar.statesCovered).toEqual(["NC"]);
    expect(scorecard.verifiedAccuracy.holdoutByRoundingMode.cents.fixtureCount).toBe(1);
    expect(scorecard.verifiedAccuracy.holdoutByRoundingMode.cents.statesCovered).toEqual(["CA"]);
    expect(scorecard.verifiedAccuracy.latestHoldoutFrozenAt).toBe("2026-12-25");
  });

  it("credits multi-year/multi-rounding formal manifests alongside single-mode external sweeps without crediting unchecked modes", () => {
    const root = makeTempRoot();
    const now = "2026-12-28T12:00:00.000Z";
    writeManifests(root, {
      external: {
        schemaVersion: "1.0.0",
        source: "external_state_rich",
        generatedAt: now,
        taxYear: 2025,
        roundingMode: "cents",
        cells: makeAllRecords("external_state_rich"),
      },
      formal: {
        schemaVersion: "1.0.0",
        source: "formal_statutory_bigint",
        generatedAt: now,
        taxYears: [2022, 2023, 2024, 2025, 2026],
        roundingModes: ["cents", "wholeDollar"],
        cells: makeAllRecords("formal_statutory_bigint"),
      },
    });
    const scorecard = buildYearReadinessScorecard({ taxYear: 2025, root, now, maxAgeDays: 7 });
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.cents.coveredCells).toBe(scorecard.verifiedAccuracy.totalResidencyCells);
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.cents.stale).toBe(false);
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.wholeDollar.coveredCells).toBe(
      scorecard.verifiedAccuracy.residencyByRoundingMode.wholeDollar.formalStatutoryCells,
    );
    expect(scorecard.verifiedAccuracy.residencyByRoundingMode.wholeDollar.stale).toBe(true);
  });
});
