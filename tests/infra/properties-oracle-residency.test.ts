import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildOracleResidencyCoverageManifest, ORACLE_FILING_STATUSES } from "../../scripts/verify/oracle-residency-cell-coverage.ts";

test("each removed state execution record loses exactly its ten formal cells even with both manifests present", () => {
  const root = mkdtempSync(join(tmpdir(), "oracle-execution-cells-"));
  try {
    const baseline = buildOracleResidencyCoverageManifest({ root });
    const allExternal = baseline.cells
      .filter((cell) => cell.source === "external_state_rich")
      .map((cell) => ({
        id: cell.id,
        state: cell.state,
        filingStatus: cell.filingStatus,
        residency: cell.residency,
        source: cell.source,
        oracleModule: "scripts/oracles/oracle-external.ts",
        status: "passed" as const,
        checks: 12,
      }));
    const allFormal = baseline.cells
      .filter((cell) => cell.source === "formal_statutory_bigint")
      .map((cell) => ({
        id: cell.id,
        state: cell.state,
        filingStatus: cell.filingStatus,
        residency: cell.residency,
        source: cell.source,
        oracleModule: "formal/states/check-state-tax.ts",
        status: "passed" as const,
        checks: 10,
      }));

    mkdirSync(join(root, "reports/oracle-external"), { recursive: true });
    mkdirSync(join(root, "reports/formal-states"), { recursive: true });
    const externalPath = join(root, "reports/oracle-external/execution-manifest.json");
    const writeExternal = (cells: typeof allExternal) =>
      writeFileSync(
        externalPath,
        JSON.stringify({ schemaVersion: "1.0.0", source: "external_state_rich", generatedAt: new Date().toISOString(), cells }),
      );
    writeExternal(allExternal.map((cell) => (cell.id === "NY:qss:full_year" ? { ...cell, checks: 11 } : cell)));
    expect(buildOracleResidencyCoverageManifest({ root }).coveredCells).toBe(209);
    writeExternal([...allExternal, ...allExternal]);
    expect(buildOracleResidencyCoverageManifest({ root }).coveredCells).toBe(0);
    writeExternal(allExternal);

    for (const state of ["AR", "DE", "NC", "WV"]) {
      writeFileSync(
        join(root, "reports/formal-states/execution-manifest.json"),
        JSON.stringify({
          schemaVersion: "1.0.0",
          source: "formal_statutory_bigint",
          generatedAt: "2026-12-18T00:00:00.000Z",
          cells: allFormal.filter((cell) => cell.state !== state),
        }),
      );
      const manifest = buildOracleResidencyCoverageManifest({ root });
      expect(manifest.coveredCells).toBe(620);
      expect(
        manifest.cells
          .filter((cell) => !cell.covered)
          .map((cell) => cell.id)
          .sort(),
      ).toEqual([...ORACLE_FILING_STATUSES].sort().flatMap((status) => [`${state}:${status}:nonresident`, `${state}:${status}:part_year`]));
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
